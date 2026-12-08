// The feed's two model calls (3 December 2026), on the "Summaries and drafts" route (the assistant model the reader set
// up and consented to, on this Mac or remote): naming the trending groups (one call per change, cached by the caller),
// "Find new" (emerging topics beyond those shown, only on a click),
// and answering "Ask about your feed" (streamed when the provider streams). Prompts and parsing are in CounterphaseCore
// (FeedInsightPrompts.swift); feed text is fenced as untrusted there. Usage is recorded as for every other call.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct FeedTrendEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    public func request(_ clusters: [FeedTrendCluster], items: [Int64: FeedDigestItem]) -> ModelRequest {
        let fence = FeedFence.make()
        return ModelRequest(tier: .fast, model: model.route.model, system: FeedTrendPrompt.system(fence: fence),
                     messages: [ChatMessage(.user, FeedTrendPrompt.user(clusters, items: items, fence: fence))],
                     maxTokens: model.route.isLocal ? 500 : 1200, format: .jsonSchema(Data(FeedTrendPrompt.schemaJSON.utf8)))
    }

    /// Cluster id → naming, or nil when the model could not be reached or its answer could not be read.
    public func name(_ clusters: [FeedTrendCluster], items: [Int64: FeedDigestItem]) async -> [String: FeedTrendNaming]? {
        guard !clusters.isEmpty else { return [:] }
        guard let r = try? await model.complete(request(clusters, items: items), purpose: .summary, ledger: ledger),
              r.stopReason != .refusal, let parsed = FeedTrendPrompt.parse(r.text, count: clusters.count) else { return nil }
        var out: [String: FeedTrendNaming] = [:]
        for (n, c) in clusters.enumerated() { if let naming = parsed[n + 1] { out[c.id] = naming } }
        return out
    }

    /// "Find new": the last day's items (newest first) and the names already shown.
    public func emergingRequest(_ items: [FeedDigestItem], shown: [String]) -> ModelRequest {
        let fence = FeedFence.make()
        return ModelRequest(tier: .fast, model: model.route.model, system: FeedEmergingPrompt.system(fence: fence),
                     messages: [ChatMessage(.user, FeedEmergingPrompt.user(items, shown: shown, fence: fence))],
                     maxTokens: model.route.isLocal ? 500 : 1200, format: .jsonSchema(Data(FeedEmergingPrompt.schemaJSON.utf8)))
    }

    /// Up to three emerging topics, or nil when the model could not be reached or its answer could not be read.
    public func emerging(_ items: [FeedDigestItem], shown: [String]) async -> [FeedEmergingTopic]? {
        let list = Array(items.prefix(FeedEmergingPrompt.maxItems))
        guard list.count >= 2 else { return [] }
        guard let r = try? await model.complete(emergingRequest(list, shown: shown), purpose: .summary, ledger: ledger),
              r.stopReason != .refusal else { return nil }
        return FeedEmergingPrompt.parse(r.text, order: list.map(\.id))
    }
}

public struct FeedAskEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// One turn of the conversation: earlier turns and the items travel in one user message (the items fenced).
    public func request(_ turn: FeedAskRequest) -> ModelRequest {
        let budget = AskBudget.forRoute(isLocal: model.route.isLocal)
        let fence = FeedFence.make()
        return ModelRequest(tier: .smart, model: model.route.model, system: FeedAskPrompt.system(fence: fence),
                            messages: [ChatMessage(.user, FeedAskPrompt.user(turn, budget: budget, fence: fence))],
                            maxTokens: model.route.isLocal ? 500 : 1500)
    }

    /// The answer so far, growing as it arrives (one value when the provider does not stream). Throws what the provider
    /// throws; the caller words it.
    public func answer(_ turn: FeedAskRequest) -> AsyncThrowingStream<String, any Error> {
        AskEngine.stream(request(turn), model: model, ledger: ledger)
    }

    /// A failed answer in the reader's words.
    public static func describe(_ error: any Error) -> String { AskEngine.describe(error) }
}
