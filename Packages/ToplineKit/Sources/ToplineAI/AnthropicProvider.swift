import Foundation
import ToplineCore

/// Claude via the Messages API over raw HTTP (there is no official Anthropic Swift SDK).
///
/// Defaults: smart tier `claude-opus-5-5`, fast tier `claude-haiku-5-5`. Thinking is left at the
/// model default (adaptive); depth is controlled with `output_config.effort`, set explicitly per tier.
/// Opus 5.5 requests opt into server-side refusal fallbacks (`fallbacks: "default"`).
public struct AnthropicProvider: ModelProvider {
    public struct Configuration: Sendable {
        public var baseURL: URL
        public var apiVersion: String
        public var models: [ModelTier: String]
        public var effort: [ModelTier: String]
        public init(baseURL: URL = URL(string: "https://api.anthropic.com")!,
                    apiVersion: String = "2026-10-21",
                    models: [ModelTier: String] = [.smart: "claude-opus-5-5", .fast: "claude-haiku-5-5"],
                    effort: [ModelTier: String] = [.smart: "medium", .fast: "low"]) {
            self.baseURL = baseURL
            self.apiVersion = apiVersion
            self.models = models
            self.effort = effort
        }
    }

    /// Models that accept the server-side `fallbacks` parameter (claude-api reference, 2026-11).
    static let fallbackModels: Set<String> = ["claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2", "claude-sonnet-5-5"]
    static let fallbackBeta = "server-side-fallback-2026-07-01"

    public let id: ProviderID = .anthropic
    public let displayName = "Anthropic"
    public let capabilities = ProviderCapabilities(streaming: true, embeddings: false, structuredOutput: true, isLocal: false)

    let apiKey: @Sendable () throws -> String?
    let configuration: Configuration
    let session: URLSession

    /// `apiKey` is called per request so a key changed in Settings takes effect immediately.
    public init(configuration: Configuration = .init(), session: URLSession = .shared,
                apiKey: @escaping @Sendable () throws -> String?) {
        self.configuration = configuration
        self.session = session
        self.apiKey = apiKey
    }

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        let urlRequest = try makeRequest(request, stream: false)
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await session.data(for: urlRequest) }
        catch { throw ModelError.transport(error.localizedDescription) }
        try HTTP.check(response, body: data)
        return try Self.parseMessage(HTTP.object(data))
    }

    public func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let urlRequest = try makeRequest(request, stream: true)
                    let (bytes, response) = try await session.bytes(for: urlRequest)
                    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                        try HTTP.check(response, body: await HTTP.errorBody(bytes))
                    }
                    var accumulator = StreamAccumulator()
                    for try await payload in HTTP.serverSentEvents(bytes) {
                        if let delta = try accumulator.consume(HTTP.object(Data(payload.utf8))) {
                            continuation.yield(.textDelta(delta))
                        }
                    }
                    continuation.yield(.completed(try accumulator.response()))
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func embed(_ texts: [String]) async throws -> [[Float]] {
        throw ModelError.unsupported("Anthropic has no embeddings endpoint; use a local embedder")
    }

    // MARK: Request building

    func makeRequest(_ request: ModelRequest, stream: Bool) throws -> URLRequest {
        guard let key = try apiKey(), !key.isEmpty else { throw ModelError.missingAPIKey }
        let model = request.model ?? configuration.models[request.tier] ?? "claude-opus-5-5"

        var body: [String: Any] = [
            "model": model,
            "max_tokens": request.maxTokens,
            "messages": request.messages.map(Self.message),
        ]
        if let system = request.system { body["system"] = system }
        if stream { body["stream"] = true }

        var outputConfig: [String: Any] = [:]
        if let effort = configuration.effort[request.tier] { outputConfig["effort"] = effort }
        if case .jsonSchema(let schemaData) = request.format {
            outputConfig["format"] = ["type": "json_schema", "schema": try JSONSerialization.jsonObject(with: schemaData)]
        }
        if !outputConfig.isEmpty { body["output_config"] = outputConfig }

        var urlRequest = URLRequest(url: configuration.baseURL.appending(path: "v1/messages"))
        urlRequest.httpMethod = "POST"
        urlRequest.timeoutInterval = 600
        urlRequest.setValue(key, forHTTPHeaderField: "x-api-key")
        urlRequest.setValue(configuration.apiVersion, forHTTPHeaderField: "anthropic-version")
        urlRequest.setValue("application/json", forHTTPHeaderField: "content-type")
        if Self.fallbackModels.contains(model) {
            body["fallbacks"] = "default"
            urlRequest.setValue(Self.fallbackBeta, forHTTPHeaderField: "anthropic-beta")
        }
        urlRequest.httpBody = try HTTP.json(body)
        return urlRequest
    }

    /// A text message as a string; with images, content blocks: the images first, then the text (Messages API vision).
    static func message(_ m: ChatMessage) -> [String: Any] {
        guard !m.images.isEmpty else { return ["role": m.role.rawValue, "content": m.text] }
        var blocks: [[String: Any]] = m.images.map {
            ["type": "image", "source": ["type": "base64", "media_type": $0.mediaType, "data": $0.data.base64EncodedString()]]
        }
        blocks.append(["type": "text", "text": m.text])
        return ["role": m.role.rawValue, "content": blocks]
    }

    // MARK: Response parsing

    static func parseMessage(_ object: [String: Any]) throws -> ModelResponse {
        let content = object["content"] as? [[String: Any]] ?? []
        let text = content.filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.joined()
        let stop = stopReason(object["stop_reason"] as? String)
        if stop == .refusal {
            let details = object["stop_details"] as? [String: Any]
            throw ModelError.refused(category: details?["category"] as? String)
        }
        let usage = object["usage"] as? [String: Any] ?? [:]
        return ModelResponse(
            text: text,
            stopReason: stop,
            usage: Self.usage(usage),
            model: object["model"] as? String ?? "")
    }

    /// Messages API usage, cache counts included. Fields missing from `object` keep `base`'s values,
    /// so the stream's `message_delta` (output, sometimes cumulative input) folds onto `message_start`.
    static func usage(_ object: [String: Any], base: TokenUsage = TokenUsage()) -> TokenUsage {
        var usage = base
        if let n = object["input_tokens"] as? Int { usage.inputTokens = n }
        if let n = object["output_tokens"] as? Int { usage.outputTokens = n }
        if let n = object["cache_creation_input_tokens"] as? Int { usage.cacheWriteTokens = n }
        if let n = object["cache_read_input_tokens"] as? Int { usage.cacheReadTokens = n }
        return usage
    }

    static func stopReason(_ raw: String?) -> StopReason {
        switch raw {
        case "end_turn", "stop_sequence": .endTurn
        case "max_tokens": .maxTokens
        case "refusal": .refusal
        case "tool_use": .toolUse
        default: .other
        }
    }

    /// Folds Messages API stream events into deltas and a final response.
    struct StreamAccumulator {
        var text = ""
        var model = ""
        var stop: StopReason = .other
        var refusalCategory: String?
        var usage = TokenUsage()

        mutating func consume(_ event: [String: Any]) throws -> String? {
            switch event["type"] as? String {
            case "message_start":
                let message = event["message"] as? [String: Any] ?? [:]
                model = message["model"] as? String ?? model
                if let u = message["usage"] as? [String: Any] { usage = AnthropicProvider.usage(u, base: usage) }
            case "content_block_delta":
                let delta = event["delta"] as? [String: Any] ?? [:]
                if delta["type"] as? String == "text_delta", let piece = delta["text"] as? String {
                    text += piece
                    return piece
                }
            case "message_delta":
                let delta = event["delta"] as? [String: Any] ?? [:]
                stop = AnthropicProvider.stopReason(delta["stop_reason"] as? String)
                refusalCategory = (delta["stop_details"] as? [String: Any])?["category"] as? String
                if let u = event["usage"] as? [String: Any] { usage = AnthropicProvider.usage(u, base: usage) }
            case "error":
                let error = event["error"] as? [String: Any] ?? [:]
                throw ModelError.http(status: 0, message: error["message"] as? String ?? "Stream error")
            default:
                break
            }
            return nil
        }

        func response() throws -> ModelResponse {
            if stop == .refusal { throw ModelError.refused(category: refusalCategory) }
            return ModelResponse(text: text, stopReason: stop, usage: usage, model: model)
        }
    }
}
