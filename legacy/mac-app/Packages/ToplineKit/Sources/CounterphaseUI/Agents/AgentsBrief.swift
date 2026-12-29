// R3-A: the Brief's agents. Attention first (3 December 2026): agents waiting on the owner show near the top of the
// Brief as Needs you cards (the agent's own question, Open, Dismiss), at most three, then a link to the tab. Further
// down, the agents panel keeps only "Allow … to send you updates?"; running, replied and done work stay in the tab.

import SwiftUI

/// Near the top of the Brief: agents waiting for your answer or decision.
struct BriefAgentsNeedYou: View {
    @Environment(\.apPalette) private var p
    @Bindable var agents: AgentsModel
    /// The Brief, for its Clear (requests cleared today stay off it); nil shows every request.
    var brief: BriefModel? = nil
    var openTab: () -> Void

    static let cap = 3

    var body: some View {
        let items = brief?.visibleAgentItems ?? agents.briefItems
        // Questions and approvals from personal agents that email (ChatGPT dots, Claude Duet…), after the coding agents'.
        let asks = agents.personal?.assistants.asks ?? []
        let total = items.count + asks.count
        if total > 0 {
            VStack(alignment: .leading, spacing: 10) {
                let header = SectionHeader(icon: .agents, title: "Agents need you",
                              subtitle: total == 1 ? "One agent is waiting on you" : "\(total) agents are waiting on you",
                              tint: p.agents, link: total > Self.cap ? "\(total - Self.cap) more in Agents" : "Agents",
                              onLink: openTab)
                if let brief, !items.isEmpty { ClearableHeader(model: brief, section: .agents) { header } } else { header }
                VStack(spacing: 8) {
                    ForEach(items.prefix(Self.cap)) { s in
                        let rowID = BriefModel.agentNeedID(s.id)
                        let selected = brief?.selectedID == rowID
                        Group {
                            // A question read in full: its words and Answer, which opens it on the Agents page.
                            // A closing question (the model agreed it asks): the same card, with its words.
                            if let r = s.requests.first ?? agents.guessRequest(s) {
                                AgentQuestionCard(model: agents, status: s, request: r, inBrief: true, openTab: openTab)
                            } else {
                                NeedsYouCard(model: agents, status: s, inBrief: true, openTab: openTab)
                            }
                        }
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(p.agents.opacity(selected ? 0.65 : 0), lineWidth: 1.5)
                                .allowsHitTesting(false)
                        )
                        .contentShape(Rectangle())
                        .onTapGesture { brief?.select(rowID) }
                        .id(rowID)
                    }
                    if let assistants = agents.personal?.assistants, items.count < Self.cap {
                        ForEach(asks.prefix(Self.cap - items.count)) { u in AssistantAskCard(model: assistants, update: u, now: agents.now(), inBrief: true, agents: agents, openTab: openTab) }
                    }
                }
            }
        }
    }

    /// Anything for this section: a coding agent waiting, or a personal agent asking by email.
    static func shows(_ agents: AgentsModel) -> Bool {
        !agents.briefItems.isEmpty || !(agents.personal?.assistants.asks.isEmpty ?? true)
    }
}

/// Lower in the Brief: agents asking to send updates.
struct BriefAgentsPanel: View {
    @Environment(\.apPalette) private var p
    @Bindable var agents: AgentsModel
    var title: String
    var openTab: () -> Void

    var body: some View {
        if let push = agents.push, !push.requests.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(icon: .agents, title: title, subtitle: "An agent asks to send you updates", tint: p.agents, link: "Agents",
                              onLink: openTab)
                // "Allow Claude Code to send you updates?" (push-first agents): first, so nothing it sends waits long.
                PushRequestCards(model: push)
            }
        }
    }
}
