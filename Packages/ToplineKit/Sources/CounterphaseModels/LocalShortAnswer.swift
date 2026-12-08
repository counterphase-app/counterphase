// One short JSON answer from the model on this Mac (the hand-over composer's chip order; Agents/Dispatch/
// HandoverSuggestions.swift in CounterphaseUI). Local only, like AgentPushEngine: a hosted route is refused and no
// request is built for it. Usage is recorded as Sorting. A failed call returns nil; it never moves to another model.

import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct LocalShortAnswer: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    /// Throws `AgentPushEngine.NotOnThisMac` for any route or provider that is not local.
    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) throws {
        guard model.isLocal else { throw AgentPushEngine.NotOnThisMac(provider: model.route.providerName) }
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    public func request(system: String, user: String, schemaJSON: String, maxTokens: Int = 80) -> ModelRequest {
        ModelRequest(tier: .fast, model: model.route.model, system: system, messages: [ChatMessage(.user, user)],
                     maxTokens: maxTokens, format: .jsonSchema(Data(schemaJSON.utf8)))
    }

    /// The answer's text, or nil when the model could not be reached or refused.
    public func answer(system: String, user: String, schemaJSON: String, maxTokens: Int = 80) async -> String? {
        guard model.isLocal else { return nil }
        let request = request(system: system, user: user, schemaJSON: schemaJSON, maxTokens: maxTokens)
        guard let r = try? await model.complete(request, purpose: .triage, ledger: ledger), r.stopReason != .refusal else { return nil }
        return r.text
    }
}
