import Foundation
import ToplineCore

/// OpenAI-compatible Chat Completions: the OpenAI API itself (`Configuration.openAI`), and the local
/// endpoints that Ollama (`http://localhost:11434/v1`) and LM Studio (`http://localhost:1234/v1`) expose.
/// Also used for embeddings. Not used for Claude: Claude always goes through `AnthropicProvider`.
public struct OpenAICompatibleProvider: ModelProvider {
    public struct Configuration: Sendable {
        public var baseURL: URL
        public var models: [ModelTier: String]
        public var embeddingModel: String?
        public var isLocal: Bool
        /// The body key for the output limit. OpenAI's current models reject `max_tokens` and require
        /// `max_completion_tokens` (checked 26 November 2026); local servers still use `max_tokens`.
        public var tokenLimitParameter: String
        /// `reasoning_effort` per tier, sent only when set. OpenAI only; local servers ignore or reject it.
        public var reasoningEffort: [ModelTier: String]
        /// Send tool definitions for the agent chat. A server that rejects them still gets chat without tools.
        public var toolCalling: Bool = true
        public init(baseURL: URL, models: [ModelTier: String], embeddingModel: String? = nil, isLocal: Bool = true,
                    tokenLimitParameter: String = "max_tokens", reasoningEffort: [ModelTier: String] = [:]) {
            self.baseURL = baseURL
            self.models = models
            self.embeddingModel = embeddingModel
            self.isLocal = isLocal
            self.tokenLimitParameter = tokenLimitParameter
            self.reasoningEffort = reasoningEffort
        }

        public static let openAIFastModel = "gpt-6-luna"
        public static let openAISmartModel = "gpt-6.2-sol"

        /// The OpenAI API. Reasoning tokens count against `max_completion_tokens`, so effort stays low on the
        /// fast tier (triage) to leave room for the JSON answer.
        public static func openAI(fast: String = openAIFastModel, smart: String = openAISmartModel) -> Configuration {
            Configuration(baseURL: URL(string: "https://api.openai.com/v1")!,
                          models: [.fast: fast, .smart: smart], isLocal: false,
                          tokenLimitParameter: "max_completion_tokens",
                          reasoningEffort: [.fast: "low", .smart: "medium"])
        }

        public static func ollama(model: String, embeddingModel: String? = "nomic-embed-text") -> Configuration {
            Configuration(baseURL: URL(string: "http://localhost:11434/v1")!,
                          models: [.fast: model, .smart: model], embeddingModel: embeddingModel)
        }

        public static func lmStudio(model: String) -> Configuration {
            Configuration(baseURL: URL(string: "http://localhost:1234/v1")!, models: [.fast: model, .smart: model])
        }
    }

    public let id: ProviderID = .openAICompatible
    public let displayName: String
    public var capabilities: ProviderCapabilities {
        ProviderCapabilities(streaming: true, embeddings: configuration.embeddingModel != nil,
                             structuredOutput: true, isLocal: configuration.isLocal)
    }

    let configuration: Configuration
    let session: URLSession
    let apiKey: @Sendable () throws -> String?

    public init(displayName: String = "Local model", configuration: Configuration, session: URLSession = .shared,
                apiKey: @escaping @Sendable () throws -> String? = { nil }) {
        self.displayName = displayName
        self.configuration = configuration
        self.session = session
        self.apiKey = apiKey
    }

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        let (data, response) = try await send(path: "chat/completions", body: chatBody(request, stream: false))
        try HTTP.check(response, body: data)
        let object = try HTTP.object(data)
        let choice = (object["choices"] as? [[String: Any]])?.first ?? [:]
        let message = choice["message"] as? [String: Any] ?? [:]
        let usage = object["usage"] as? [String: Any] ?? [:]
        return ModelResponse(
            text: message["content"] as? String ?? "",
            stopReason: Self.stopReason(choice["finish_reason"] as? String),
            usage: Self.usage(usage),
            model: object["model"] as? String ?? "")
    }

    public func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let urlRequest = try makeURLRequest(path: "chat/completions", body: chatBody(request, stream: true))
                    let (bytes, response) = try await session.bytes(for: urlRequest)
                    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                        try HTTP.check(response, body: await HTTP.errorBody(bytes))
                    }
                    var text = ""
                    var model = ""
                    var stop = StopReason.other
                    var usage = TokenUsage()
                    for try await payload in HTTP.serverSentEvents(bytes) {
                        if payload == "[DONE]" { break }
                        let object = try HTTP.object(Data(payload.utf8))
                        model = object["model"] as? String ?? model
                        if let u = object["usage"] as? [String: Any] {
                            usage = Self.usage(u)
                        }
                        guard let choice = (object["choices"] as? [[String: Any]])?.first else { continue }
                        if let piece = (choice["delta"] as? [String: Any])?["content"] as? String, !piece.isEmpty {
                            text += piece
                            continuation.yield(.textDelta(piece))
                        }
                        if let finish = choice["finish_reason"] as? String { stop = Self.stopReason(finish) }
                    }
                    continuation.yield(.completed(ModelResponse(text: text, stopReason: stop, usage: usage, model: model)))
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func embed(_ texts: [String]) async throws -> [[Float]] {
        guard let model = configuration.embeddingModel else { throw ModelError.unsupported("No embedding model configured") }
        let (data, response) = try await send(path: "embeddings", body: ["model": model, "input": texts])
        try HTTP.check(response, body: data)
        let rows = try HTTP.object(data)["data"] as? [[String: Any]] ?? []
        let sorted = rows.sorted { ($0["index"] as? Int ?? 0) < ($1["index"] as? Int ?? 0) }
        return sorted.map { ($0["embedding"] as? [NSNumber] ?? []).map(\.floatValue) }
    }

    // MARK: Helpers

    func chatBody(_ request: ModelRequest, stream: Bool) throws -> [String: Any] {
        var messages: [[String: Any]] = []
        if let system = request.system { messages.append(["role": "system", "content": system]) }
        messages += request.messages.map(Self.message)
        var body: [String: Any] = [
            "model": request.model ?? configuration.models[request.tier] ?? "",
            "messages": messages,
            configuration.tokenLimitParameter: request.maxTokens,
            "stream": stream,
        ]
        if let effort = configuration.reasoningEffort[request.tier] { body["reasoning_effort"] = effort }
        // Usage arrives in a final chunk only when asked for.
        if stream, !configuration.isLocal { body["stream_options"] = ["include_usage": true] }
        if case .jsonSchema(let schemaData) = request.format {
            body["response_format"] = [
                "type": "json_schema",
                "json_schema": ["name": "response", "schema": try JSONSerialization.jsonObject(with: schemaData)],
            ]
        }
        return body
    }

    /// A text message as a string; with images, content parts with data URLs (Chat Completions vision, which
    /// Google's, OpenRouter's, xAI's and local vision servers accept too).
    static func message(_ m: ChatMessage) -> [String: Any] {
        guard !m.images.isEmpty else { return ["role": m.role.rawValue, "content": m.text] }
        var parts: [[String: Any]] = [["type": "text", "text": m.text]]
        parts += m.images.map {
            ["type": "image_url", "image_url": ["url": "data:\($0.mediaType);base64,\($0.data.base64EncodedString())"]]
        }
        return ["role": m.role.rawValue, "content": parts]
    }

    private func send(path: String, body: [String: Any]) async throws -> (Data, URLResponse) {
        do { return try await session.data(for: makeURLRequest(path: path, body: body)) }
        catch let error as ModelError { throw error }
        catch { throw ModelError.transport(error.localizedDescription) }
    }

    func makeURLRequest(path: String, body: [String: Any]) throws -> URLRequest {
        var request = URLRequest(url: configuration.baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = 300
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        if let key = try apiKey(), !key.isEmpty { request.setValue("Bearer \(key)", forHTTPHeaderField: "authorization") }
        request.httpBody = try HTTP.json(body)
        return request
    }

    /// Chat Completions usage. Cached prompt tokens are counted inside `prompt_tokens`; they move to
    /// `cacheReadTokens` so they are priced at the cached rate.
    static func usage(_ object: [String: Any]) -> TokenUsage {
        let prompt = object["prompt_tokens"] as? Int ?? 0
        let cached = min((object["prompt_tokens_details"] as? [String: Any])?["cached_tokens"] as? Int ?? 0, prompt)
        return TokenUsage(inputTokens: prompt - cached, outputTokens: object["completion_tokens"] as? Int ?? 0,
                          cacheReadTokens: cached)
    }

    static func stopReason(_ raw: String?) -> StopReason {
        switch raw {
        case "stop": .endTurn
        case "length": .maxTokens
        case "tool_calls": .toolUse
        case "content_filter": .refusal
        default: .other
        }
    }
}
