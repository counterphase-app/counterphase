// Pushed agent posts (AgentPushBrief.swift in CounterphaseCore): one short call per post on the assistant route
// ("Summaries and drafts", the built-in MLX model by default, which runs inside MLXGate) for the Brief's one-line
// title and whether the post belongs on the Brief. Usage is recorded as Sorting. A failed call leaves the post to the
// rules; it never moves to another model.
//
// Local only (final review, 3 December 2026, Astra #1): agents' posts are their owners' work in progress, and the Allow
// prompt promises they are sorted on this Mac. The engine refuses any route that is not on this Mac (Apple's model, the
// built-in model, or a server on a loopback address) even when the owner consented to a hosted assistant for mail; the
// rules and the agent's own title then decide. No request is ever built for a hosted provider.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct AgentPushEngine: Sendable {
    /// The assistant route is hosted: pushed posts are never sent to it.
    public struct NotOnThisMac: Error, Equatable, Sendable {
        public var provider: String
    }

    public let model: ConfiguredModel
    let ledger: UsageLedger?

    /// Throws `NotOnThisMac` for any route or provider that is not local.
    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) throws {
        guard model.isLocal else { throw NotOnThisMac(provider: model.route.providerName) }
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    public func request(_ input: AgentPushInput) -> ModelRequest {
        let fence = UntrustedFence(name: AgentPushPrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: AgentPushPrompt.system(fence: fence),
                     messages: [ChatMessage(.user, AgentPushPrompt.user(input, fence: fence))],
                     maxTokens: 120, format: .jsonSchema(Data(AgentPushPrompt.schemaJSON.utf8)))
    }

    /// The title and verdict, or nil when the model could not be reached or its answer could not be read.
    public func judge(_ input: AgentPushInput) async -> AgentPushJudgement? {
        guard model.isLocal else { return nil }
        guard let r = try? await model.complete(request(input), purpose: .triage, ledger: ledger), r.stopReason != .refusal else { return nil }
        return AgentPushPrompt.parse(r.text, fallbackTitle: AgentUpdateLine.fallback(title: input.title, kind: input.kind, agent: ""))
    }
}
