// Any chat model with a JSON schema constrained to the QuestionSet labels (as tools/nc/eval/qwen_run.py). Uncalibrated:
// one label per question at probability 1. A loopback endpoint (llama.cpp, Ollama, LM Studio) is local; anything else
// needs the user's consent for its host before the classifier can be built.

import CounterphaseCore
import Foundation
import ToplineAI
import ToplineCore

public struct LLMClassifier: Classifier {
    public let id: ClassifierID
    public let isLocal: Bool
    let provider: any ModelProvider
    let model: String?

    /// An OpenAI-compatible endpoint such as `http://127.0.0.1:18085/v1`. Throws `insecureEndpoint` for plain http
    /// off this Mac and `consentRequired` for a non-loopback endpoint without consent for its exact origin. Requests
    /// go through a pinned ephemeral session (`ModelSessions`) unless a test passes one.
    public init(endpoint: URL, model: String, consent: CloudConsent? = nil, session: URLSession? = nil,
                apiKey: @escaping @Sendable () throws -> String? = { nil }) throws {
        let local = Endpoint.isLoopback(endpoint)
        guard Endpoint.isAllowed(endpoint) else {
            throw ClassifierError.insecureEndpoint(endpoint.host(percentEncoded: false) ?? endpoint.absoluteString)
        }
        let session = session ?? ModelSessions.session(for: endpoint)
        if !local {
            guard let consent, consent.covers(endpoint) else {
                throw ClassifierError.consentRequired(host: endpoint.host(percentEncoded: false) ?? endpoint.absoluteString)
            }
        }
        let config = OpenAICompatibleProvider.Configuration(
            baseURL: endpoint, models: [.fast: model, .smart: model], isLocal: local,
            tokenLimitParameter: local ? "max_tokens" : "max_completion_tokens")
        let provider = OpenAICompatibleProvider(displayName: local ? "Local model" : endpoint.host() ?? "Hosted model",
                                                configuration: config, session: session, apiKey: apiKey)
        self.init(validated: provider, model: model, isLocal: local)
    }

    /// Any `ModelProvider` (Anthropic, a metered provider…). A provider that is not local needs consent.
    public init(provider: any ModelProvider, model: String? = nil, consent: CloudConsent? = nil) throws {
        let local = provider.capabilities.isLocal
        if !local, consent == nil { throw ClassifierError.consentRequired(host: provider.displayName) }
        self.init(validated: provider, model: model, isLocal: local)
    }

    private init(validated provider: any ModelProvider, model: String?, isLocal: Bool) {
        self.provider = provider
        self.model = model
        self.isLocal = isLocal
        self.id = ClassifierID("llm/\(model ?? provider.id.rawValue)")
    }

    /// JSON schema: every question required, each an enum of its labels.
    static func schema(_ set: QuestionSet) throws -> Data {
        let properties = set.questions.mapValues { ["type": "string", "enum": $0] as [String: Any] }
        let schema: [String: Any] = ["type": "object", "additionalProperties": false,
                                     "required": set.questions.keys.sorted(), "properties": properties]
        return try JSONSerialization.data(withJSONObject: schema, options: [.sortedKeys])
    }

    static func system(_ set: QuestionSet, fence: UntrustedFence? = nil) -> String {
        (fence.map(ClassifierPrompt.instructions) ?? ClassifierPrompt.instructions) + " Reply with JSON only.\n"
            + ClassifierPrompt.guidance(for: set)
    }

    public func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        let fence = UntrustedFence(name: "EMAIL")
        let request = ModelRequest(tier: .fast, model: model, system: Self.system(questions, fence: fence),
                                   messages: [ChatMessage(.user, ClassifierPrompt.message(input, fence: fence))], maxTokens: 200,
                                   format: .jsonSchema(try Self.schema(questions)))
        let (response, ms) = try await Elapsed.measure { try await provider.complete(request) }
        UsageProbe.report(response)
        let revision = response.model.isEmpty ? (model ?? "") : response.model
        if response.stopReason == .refusal {
            return .abstaining(id, questions, revision: revision, reason: "refused", latencyMs: ms)
        }
        guard let object = try? JSONSerialization.jsonObject(with: Data(Self.stripFences(response.text).utf8)) as? [String: Any] else {
            return .abstaining(id, questions, revision: revision, reason: "unreadable answer", latencyMs: ms)
        }
        return .oneHot(id, questions, revision: revision, picks: object.compactMapValues { $0 as? String }, latencyMs: ms)
    }

    /// Some local servers wrap JSON in a Markdown fence despite the schema.
    static func stripFences(_ text: String) -> String {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasPrefix("```") {
            t = String(t.drop(while: { $0 != "\n" }).dropFirst())
            if t.hasSuffix("```") { t = String(t.dropLast(3)) }
        }
        return t.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
