// The within-source judge (7 December 2026): for a source that posts a lot, one call per batch of up to eight new
// posts on the assistant route ("Summaries and drafts", the built-in model by default), asking whether each is like
// the posts the reader read from that source or like the ones they dismissed. Prompt and parsing are in
// CounterphaseCore (FeedWithinSource.swift); every title is fenced as untrusted there. Usage is recorded as Sorting.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct FeedWithinEngine: FeedWithinJudging {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// About 30 tokens a post for the answer, plus room for the JSON around it.
    public func request(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput]) -> ModelRequest {
        let fence = UntrustedFence(name: FeedWithinPrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: FeedWithinPrompt.system(fence: fence),
                            messages: [ChatMessage(.user, FeedWithinPrompt.user(source: source, examples: examples, posts: posts, fence: fence))],
                            maxTokens: 60 + 30 * posts.count, format: .jsonSchema(Data(FeedWithinPrompt.schemaJSON.utf8)))
    }

    public func judge(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput]) async -> [Int64: FeedWithinVerdict]? {
        guard !posts.isEmpty else { return [:] }
        guard let r = try? await model.complete(request(source: source, examples: examples, posts: posts), purpose: .triage, ledger: ledger),
              r.stopReason != .refusal else { return nil }
        return FeedWithinPrompt.parse(r.text, posts: posts)
    }
}
