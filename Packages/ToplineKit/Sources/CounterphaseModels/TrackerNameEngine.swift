// The item name on a Tracking card when the mail has no ParcelDelivery markup (docs/briefs/counterphase-side-panel.md).
// One short call on the "Summaries and drafts" route; the answer is only a proposal: `Trackers.checkedItemName` keeps it
// only when every word is in the mail. A failed call never moves to another model.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct TrackerNameEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    func request(for m: TrackerMail) -> ModelRequest {
        let fence = UntrustedFence(name: "EMAIL")
        return ModelRequest(tier: .fast, model: model.route.model, system: Trackers.NamePrompt.system(fence),
                     messages: [ChatMessage(.user, Trackers.NamePrompt.user(m, fence: fence))], maxTokens: model.route.isLocal ? 40 : 400)
    }

    /// The model's proposal (unchecked), "" when it answered none or declined, nil when the call failed.
    public func propose(_ m: TrackerMail) async -> String? {
        guard let response = try? await model.complete(request(for: m), purpose: .tracker, ledger: ledger) else { return nil }
        if response.stopReason == .refusal { return "" }
        let text = response.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.lowercased().hasPrefix("none") ? "" : text
    }
}
