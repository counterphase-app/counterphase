// Feeds' For you, model-ranked (3 December 2026): one call per batch of up to eight new items on the assistant route
// ("Summaries and drafts", the built-in MLX model by default, which runs inside MLXGate), asking how relevant each is
// to this reader, 0–3, with a short plain reason and a topic. Prompt and parsing are in CounterphaseCore
// (FeedRelevance.swift); titles and summaries are fenced as untrusted there. Usage is recorded as Sorting.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct FeedRelevanceEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// About 45 tokens an item for the answer, plus room for the JSON around it.
    public func request(_ items: [FeedRelevanceInput], profile: FeedRelevanceProfile) -> ModelRequest {
        let fence = UntrustedFence(name: FeedRelevancePrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: FeedRelevancePrompt.system(fence: fence),
                     messages: [ChatMessage(.user, FeedRelevancePrompt.user(items, profile: profile, fence: fence))],
                     maxTokens: 80 + 45 * items.count, format: .jsonSchema(Data(FeedRelevancePrompt.schemaJSON.utf8)))
    }

    /// Scores for the items, or nil when the model could not be reached or its answer could not be read.
    public func score(_ items: [FeedRelevanceInput], profile: FeedRelevanceProfile) async -> [Int64: FeedRelevanceScore]? {
        guard !items.isEmpty else { return [:] }
        guard let r = try? await model.complete(request(items, profile: profile), purpose: .triage, ledger: ledger),
              r.stopReason != .refusal else { return nil }
        return FeedRelevancePrompt.parse(r.text, items: items)
    }
}
