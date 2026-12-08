// Usage for the mail classifiers ("Sorting"), recorded in one place: `MeteredClassifier` wraps whichever classifier is
// configured and writes a row per call. A classifier that hears token counts from its provider passes them up through
// `UsageProbe`; one that hears none (GLiNER, Apple's on-device model, a quiet local server) gets an estimate from the
// length of the email it read. The rules classifier is not a model and is never wrapped.

import CounterphaseCore
import Foundation
import ToplineCore

/// Where a classifier leaves the counts its provider reported, for the `MeteredClassifier` around it to pick up.
/// Task-local, so concurrent calls never mix.
public final class UsageProbe: @unchecked Sendable {
    public struct Report: Sendable, Hashable {
        public var tokens: UsageTokens
        /// The model that answered, when the provider names it.
        public var model: String?
        /// Characters in the answer, for an estimate when no counts came back.
        public var answerCharacters: Int
    }

    @TaskLocal public static var current: UsageProbe?

    private let lock = NSLock()
    private var stored: Report?

    public init() {}

    public var report: Report? { lock.withLock { stored } }

    func set(_ report: Report) { lock.withLock { stored = report } }

    /// Called by a classifier once its provider has answered. Does nothing outside a metered call.
    public static func report(_ tokens: UsageTokens, model: String? = nil, answerCharacters: Int = 0) {
        current?.set(Report(tokens: tokens, model: model.flatMap { $0.isEmpty ? nil : $0 }, answerCharacters: answerCharacters))
    }

    /// The same from a chat provider's response.
    public static func report(_ response: ModelResponse) {
        let u = response.usage
        report(UsageTokens(input: u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens, output: u.outputTokens,
                           cached: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens),
               model: response.model, answerCharacters: response.text.count)
    }

    /// The same from a raw JSON answer (the hosted decision APIs).
    public static func report(json data: Data) {
        guard current != nil else { return }
        let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        report(root.flatMap(UsageJSON.tokens) ?? UsageTokens(), model: root?["model"] as? String)
    }
}

/// Reads token counts from a provider's JSON answer, whichever of the common spellings it uses: OpenAI's Responses
/// (`input_tokens`, `input_tokens_details.cached_tokens`), chat completions (`prompt_tokens`), Gemini
/// (`usageMetadata.promptTokenCount`). The input count is taken to include cached tokens, as those APIs report it.
public enum UsageJSON {
    public static func tokens(in data: Data) -> UsageTokens? {
        ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]).flatMap(tokens)
    }

    public static func tokens(_ root: [String: Any]) -> UsageTokens? {
        guard let u = (root["usage"] ?? root["usageMetadata"] ?? root["usage_metadata"]) as? [String: Any] else { return nil }
        func int(_ keys: String..., in o: [String: Any]? = nil) -> Int {
            let o = o ?? u
            for k in keys { if let n = (o[k] as? NSNumber)?.intValue { return max(0, n) } }
            return 0
        }
        let details = (u["input_tokens_details"] ?? u["prompt_tokens_details"]) as? [String: Any]
        let input = int("input_tokens", "prompt_tokens", "promptTokenCount", "inputTokens")
        let output = int("output_tokens", "completion_tokens", "candidatesTokenCount", "outputTokens")
        var cached = details.map { int("cached_tokens", in: $0) } ?? 0
        if cached == 0 { cached = int("cached_tokens", "cachedContentTokenCount", "cached_input_tokens") }
        let tokens = UsageTokens(input: input, output: output, cached: min(cached, input))
        return tokens.isEmpty ? nil : tokens
    }
}

/// A classifier with its usage recorded. Same id, same answers; a row per call, purpose "triage" (or "tracker" for the Tracking referee).
public struct MeteredClassifier: Classifier {
    public let base: any Classifier
    let ledger: UsageLedger
    /// The stored provider name ("gliner", "appleOnDevice", "openAIDecisions", "openAICompatible").
    public let provider: String
    /// The model to record when the provider does not name the one that answered.
    public let model: String
    /// True for a chat model, whose answer is tokens too; false for an encoder or a decision API that bills input only.
    let answerIsText: Bool

    public var id: ClassifierID { base.id }
    public var isLocal: Bool { base.isLocal }

    public init(_ base: any Classifier, ledger: UsageLedger, provider: String, model: String, answerIsText: Bool = false) {
        self.base = base; self.ledger = ledger; self.provider = provider; self.model = model; self.answerIsText = answerIsText
    }

    /// Wraps a classifier that runs a model; returns the rules classifier, and one already wrapped, as they are.
    public static func wrap(_ base: any Classifier, ledger: UsageLedger) -> any Classifier {
        switch base {
        case is RulesClassifier, is MeteredClassifier:
            return base
        case let c as HostedDecisionClassifier:
            return MeteredClassifier(c, ledger: ledger, provider: c.provider.kind.rawValue, model: c.provider.model)
        case let c as LLMClassifier:
            let id = c.provider.id == .openAICompatible ? ModelRoute.Kind.openAICompatible.rawValue : c.provider.id.rawValue
            return MeteredClassifier(c, ledger: ledger, provider: id, model: c.model ?? c.provider.id.rawValue, answerIsText: true)
        case is AppleClassifier:
            return MeteredClassifier(base, ledger: ledger, provider: ModelRoute.Kind.appleOnDevice.rawValue,
                                     model: AppleFoundationProvider.modelName, answerIsText: true)
        case is GLiNERClassifier:
            return MeteredClassifier(base, ledger: ledger, provider: "gliner", model: Self.modelName(base.id))
        default:
            return MeteredClassifier(base, ledger: ledger, provider: base.isLocal ? "local" : "other", model: Self.modelName(base.id))
        }
    }

    /// "gliner2.5-decide-4bit/v1" → "gliner2.5-decide-4bit".
    static func modelName(_ id: ClassifierID) -> String {
        String(id.rawValue.split(separator: "/").first ?? Substring(id.rawValue))
    }

    public func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        let probe = UsageProbe()
        do {
            let answer = try await UsageProbe.$current.withValue(probe) { try await base.classify(input, questions) }
            record(probe.report, input, questions, answered: true)
            return answer
        } catch {
            // A call that failed before any answer reported no tokens and writes no row; one whose answer arrived
            // and then could not be read was still billed.
            if let report = probe.report, !report.tokens.isEmpty { record(report, input, questions, answered: false) }
            throw error
        }
    }

    /// Sorting, unless the questions are the Tracking referee's.
    static func purpose(_ questions: QuestionSet) -> UsagePurpose {
        questions.version == Trackers.refereeQuestions.version ? .tracker : .triage
    }

    private func record(_ report: UsageProbe.Report?, _ input: ClassifierInput, _ questions: QuestionSet, answered: Bool) {
        var tokens = report?.tokens ?? UsageTokens()
        var estimated = false
        if tokens.isEmpty {
            let read = ClassifierPrompt.instructions.count + ClassifierPrompt.message(input).count
            tokens = UsageTokens(input: UsageEstimate.tokens(forCharacters: read),
                                 output: answerIsText ? UsageEstimate.tokens(forCharacters: report?.answerCharacters ?? 0) : 0)
            estimated = true
        }
        ledger.record(UsageCall(provider: provider, model: report?.model ?? model, purpose: Self.purpose(questions), tokens: tokens,
                                isLocal: isLocal, estimated: estimated))
    }
}
