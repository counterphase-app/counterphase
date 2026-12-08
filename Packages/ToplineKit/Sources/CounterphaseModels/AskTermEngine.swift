// Ask's search by meaning (8 December 2026; CounterphaseCore/Ask/AskSearchTerms.swift): one small call on the
// "Summaries and drafts" route turns a question into a few search terms. Only the question goes (no mail text); the
// reply is at most a short JSON list. A failure, a refusal or a slow model returns nil and Ask searches with the
// question's own words. Answers are cached by question for the session. Usage is recorded as for every call.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public actor AskTermEngine {
    /// How long Ask waits for the terms before searching without them.
    public static let timeout: Duration = .seconds(6)
    static let cacheCap = 64

    private let model: @Sendable () -> ConfiguredModel?
    private let ledger: UsageLedger?
    private let timeout: Duration
    private var cache: [String: [String]] = [:]
    private var order: [String] = []

    /// `model` is read at each call so a model changed in Settings applies at once.
    public init(model: @escaping @Sendable () -> ConfiguredModel?, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }, timeout: Duration = AskTermEngine.timeout) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
        self.timeout = timeout
    }

    public static func request(question: String, languages: [String], model: ConfiguredModel) -> ModelRequest {
        ModelRequest(tier: .fast, model: model.route.model, system: AskSearchTerms.system(languages: languages),
                     messages: [ChatMessage(.user, AskSearchTerms.user(question: question))],
                     maxTokens: model.route.isLocal ? 160 : 300, format: .jsonSchema(Data(AskSearchTerms.schemaJSON.utf8)))
    }

    /// The terms for `question`, or nil (no model, a failure, or no answer within `timeout`). Never throws.
    public func terms(for question: String, languages: [String]) async -> [String]? {
        let key = AskSearchTerms.key(question)
        guard !key.isEmpty else { return nil }
        if let hit = cache[key] { return hit }
        guard let m = model() else { return nil }
        let request = Self.request(question: question, languages: languages, model: m)
        let ledger = ledger, limit = timeout
        let text: String? = await withTaskGroup(of: String?.self) { group in
            group.addTask {
                do {
                    let r = try await MLXGate.$currentPriority.withValue(.interactive) {
                        try await m.complete(request, purpose: .other, ledger: ledger)
                    }
                    return r.stopReason == .refusal ? nil : r.text
                } catch {
                    return nil
                }
            }
            group.addTask {
                try? await Task.sleep(for: limit)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        guard let text, let terms = AskSearchTerms.parse(text) else { return nil }
        remember(key, terms)
        return terms
    }

    private func remember(_ key: String, _ terms: [String]) {
        cache[key] = terms
        order.removeAll { $0 == key }
        order.append(key)
        while order.count > Self.cacheCap { cache[order.removeFirst()] = nil }
    }
}
