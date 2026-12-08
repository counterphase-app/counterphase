// The Brief's overview on a model (8 December 2026): one call per new fingerprint to the "Summaries and drafts"
// model with its backups (`ConfiguredModel`, so per-origin consent and failover apply). No tools: the model can only
// write. No new network destination. Usage is recorded as "Brief overview".
//
// Prompt safety: sign-in codes are redacted from every entry, then everything third-party travels inside one
// per-request nonce fence (BriefOverviewPrompt); text InjectionDetector flags adds a line telling the model so; the
// answer is thrown away when it holds a link, an address or a fence marker, or runs long (BriefOverviewPrompt.clean).

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct BriefOverviewEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?
    let inspect: @Sendable (_ text: String) async -> Bool

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() },
                inspect: @escaping @Sendable (_ text: String) async -> Bool = { text in
                    await InjectionDetector.inspectAsync(text: text, html: nil, subject: "").isFlagged
                }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
        self.inspect = inspect
    }

    /// Every entry's text with sign-in codes redacted, before anything is built from it.
    public static func redacted(_ input: BriefOverviewInput) -> BriefOverviewInput {
        func r(_ list: [BriefOverviewEntry]) -> [BriefOverviewEntry] {
            list.map { e in
                BriefOverviewEntry(key: e.key, title: SignInCodes.redact(e.title), who: SignInCodes.redact(e.who),
                                   detail: SignInCodes.redact(e.detail), when: e.when)
            }
        }
        var out = input
        out.agenda = r(input.agenda); out.mail = r(input.mail); out.agents = r(input.agents); out.picks = r(input.picks)
        out.preferences = input.preferences.map(SignInCodes.redact)
        return out
    }

    public func request(_ input: BriefOverviewInput, flagged: Bool = false, nonce: String = UntrustedFence.randomNonce()) -> ModelRequest {
        Self.request(input, isLocal: model.route.isLocal || model.isLocal, model: model.route.model, flagged: flagged, nonce: nonce)
    }

    /// The system rules, then one user message with the fenced items. Plain text back.
    public static func request(_ input: BriefOverviewInput, isLocal: Bool, model: String? = nil, flagged: Bool = false,
                               nonce: String = UntrustedFence.randomNonce()) -> ModelRequest {
        let fence = UntrustedFence(name: BriefOverviewPrompt.fenceName, nonce: nonce)
        let safe = redacted(input)
        return ModelRequest(tier: .smart, model: model,
                            system: BriefOverviewPrompt.system(fence: fence, flagged: flagged),
                            messages: [ChatMessage(.user, BriefOverviewPrompt.user(safe, fence: fence))],
                            maxTokens: isLocal ? 220 : 320)
    }

    /// The overview, or nil when there is nothing to sum up, the model could not be reached or refused, or its answer
    /// failed the checks (the Brief then keeps what it showed, or nothing).
    public func write(_ input: BriefOverviewInput) async -> String? {
        guard !input.isEmpty else { return nil }
        let flagged = await inspect(input.untrustedText)
        guard let r = try? await model.complete(request(input, flagged: flagged), purpose: .briefOverview, ledger: ledger),
              r.stopReason != .refusal else { return nil }
        return BriefOverviewPrompt.clean(output: r.text, titles: input.titles)
    }
}
