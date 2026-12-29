// Agents attention first (owner, 3 December 2026): one plain line of status per agent session, written from its title,
// the end of its log, its helpers and what it waits for (AgentStatusPrompt v2, the agent's text fenced as untrusted),
// and a short title for a session that has none, written from its opening prompt. Both run on the summaries route
// ("Summaries and drafts", the built-in MLX model by default, inside MLXGate), with the same consent as every other
// summary: no route, no call. Usage is recorded as Sorting. A failed call returns nil and the tab shows the rule-written
// line instead (AgentActivityText); it never moves to another model.

import Foundation
import GRDB
import CounterphaseCore
import ToplineAI
import ToplineCore

/// The title prompt; the status prompt (versioned, fenced) is `CounterphaseCore.AgentStatusPrompt`.
public enum AgentTitlePrompt {
    public static func system(fence: UntrustedFence) -> String {
        """
        You name a coding chat from the first thing its owner asked, like a short email subject.
        At most 6 words, plain English, no quotes, no full stop. Reply with the title only.
        \(fence.rule)
        """
    }

    public static var system: String { system(fence: UntrustedFence(name: "AGENT OPENING")) }
}

public struct AgentStatusEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    public func summaryRequest(_ input: AgentStatusInput) -> ModelRequest {
        let fence = AgentFence.make()
        let hosted = !model.isLocal
        return ModelRequest(tier: .fast, model: model.route.model, system: AgentStatusPrompt.system(fence: fence),
                            messages: [ChatMessage(.user, AgentStatusPrompt.user(input, categoriesOnly: hosted, fence: fence))], maxTokens: 40)
    }

    public func titleRequest(opening: String) -> ModelRequest {
        let fence = UntrustedFence(name: "AGENT OPENING")
        return ModelRequest(tier: .fast, model: model.route.model, system: AgentTitlePrompt.system(fence: fence),
                            messages: [ChatMessage(.user, fence.wrap(UntrustedText.block(opening, max: 1200)))], maxTokens: 24)
    }

    /// The status line, or nil when the model could not be reached or refused.
    public func summarise(_ input: AgentStatusInput) async -> String? {
        guard !input.lines.isEmpty || input.waitingFor != nil,
              let r = try? await model.complete(summaryRequest(input), purpose: .triage, ledger: ledger),
              r.stopReason != .refusal else { return nil }
        return r.text
    }

    public func projectLabel(folder: String, titles: [String]) async -> String? {
        // Never send local folder names or chat titles to a hosted model during background refresh (Slice E).
        guard model.isLocal else { return nil }
        let fence = UntrustedFence(name: "PROJECT TITLES")
        let system = """
            Give this project a short human name and one short line about its work. Plain British English.
            Return exactly two lines, name first, without headings, quotation marks or bullets.
            \(fence.rule)
            """
        let clean = ([folder] + titles.prefix(12)).map { UntrustedText.line($0, max: 160) }
        guard let data = try? JSONEncoder().encode(clean),
              let content = String(data: data, encoding: .utf8) else { return nil }
        let request = ModelRequest(tier: .fast, model: model.route.model, system: system,
                                   messages: [ChatMessage(.user, fence.wrap(content))], maxTokens: 64)
        guard let response = try? await model.complete(request, purpose: .triage, ledger: ledger),
              response.stopReason != .refusal else { return nil }
        return response.text
    }

    public func askRequest(_ message: String) -> ModelRequest {
        let fence = UntrustedFence(name: AgentAskPrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: AgentAskPrompt.system(fence: fence),
                            messages: [ChatMessage(.user, AgentAskPrompt.user(message, fence: fence))], maxTokens: 160)
    }

    /// Whether a finished turn's closing message asks the owner something (AgentClosingAsk.swift), or nil when no
    /// on-Mac model answered. Never sent to a hosted model: it is the agent's own words, read in the background.
    public func asksOwner(_ message: String) async -> AgentAskVerdict? {
        guard model.isLocal, !message.isEmpty,
              let r = try? await model.complete(askRequest(message), purpose: .triage, ledger: ledger), r.stopReason != .refusal else { return nil }
        return AgentAskPrompt.parse(r.text, message: message)
    }

    public func title(opening: String) async -> String? {
        // Never send raw user prompts to a hosted model during background refresh (Slice E).
        guard model.isLocal else { return nil }
        guard let r = try? await model.complete(titleRequest(opening: opening), purpose: .triage, ledger: ledger), r.stopReason != .refusal else { return nil }
        return r.text
    }
}
