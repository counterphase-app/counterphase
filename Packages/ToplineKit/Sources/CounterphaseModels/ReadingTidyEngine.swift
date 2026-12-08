// The Reading list's occasional tidy (3 December 2026): one call on the assistant route ("Summaries and drafts"),
// daily or when ten or more items arrived. Prompt and parsing are in CounterphaseCore (ReadingList.swift); titles and
// summaries are fenced as untrusted there. Usage is recorded as for every other call.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct ReadingTidyEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    public func request(_ items: [ReadingTidyInput]) -> ModelRequest {
        let fence = UntrustedFence(name: ReadingTidyPrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: ReadingTidyPrompt.system(fence: fence),
                     messages: [ChatMessage(.user, ReadingTidyPrompt.user(items, fence: fence))],
                     maxTokens: model.route.isLocal ? 900 : 2000, format: .jsonSchema(Data(ReadingTidyPrompt.schemaJSON.utf8)))
    }

    /// Tags and let-go picks, or nil when the model could not be reached or its answer could not be read.
    public func tidy(_ items: [ReadingTidyInput]) async -> ReadingTidyResult? {
        guard !items.isEmpty else { return ReadingTidyResult() }
        guard let r = try? await model.complete(request(items), purpose: .summary, ledger: ledger), r.stopReason != .refusal else { return nil }
        return ReadingTidyPrompt.parse(r.text, items: items)
    }
}
