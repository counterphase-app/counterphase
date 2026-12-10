// What an agent needs on its own side (owner, 7 December 2026): a short checklist, one line each, detail on hover,
// shown where an agent is added (the finish step), on its Settings card ("What Muse needs") and in onboarding's
// agents step. These are set in the agent's own service, never in Counterphase, and the list says so. Email agents
// (Muse, Hermes by email, any mail assistant): read its mailbox, send from it, optionally manage labels, run on a
// schedule. Coding agents only where it applies: hooks for Claude Code, Codex and Antigravity CLI, Allow replies for T3 Code.

import SwiftUI
import CounterphaseCore

public struct AgentNeeds: Sendable, Hashable {
    public struct Item: Sendable, Hashable, Identifiable {
        public var id: String { line }
        public var line: String
        public var help: String
        /// Nice to have; Counterphase works without it.
        public var optional = false
    }

    /// "What Muse needs"
    public var title: String
    /// Where these are set: the agent's own service, never Counterphase.
    public var whereSet: String
    public var items: [Item]

    /// An agent that works by email (`address`: the mailbox it uses, when known).
    public static func email(_ name: String, address: String? = nil) -> AgentNeeds {
        let mailbox = address.map { "the mailbox it uses (\($0))" } ?? "the mailbox it uses"
        return AgentNeeds(
            title: "What \(name) needs", whereSet: "Set these in \(name)'s own service, not in Counterphase.",
            items: [
                Item(line: "Read its mailbox, with the Counterphase label or folder",
                     help: "Your messages reach \(name) by email in \(mailbox). Counterphase files them under a Counterphase label or folder, unread, so \(name) should read that as well as the inbox."),
                Item(line: "Send from it, replying in the same thread",
                     help: "\(name)'s updates and answers are emails to you. Answering in the thread of your message keeps each answer with what you asked."),
                Item(line: "Manage labels or folders",
                     help: "Not required. Counterphase files agent mail out of the inbox in the accounts it is connected to.", optional: true),
                Item(line: "Run on a schedule, about every 15 minutes",
                     help: "Nothing tells \(name) a message arrived. It picks them up when it checks its mail, so whether and when it answers is up to \(name)."),
            ])
    }

    /// What a row's agent needs, where something applies; nil when nothing does.
    public static func of(_ row: AgentConnection) -> AgentNeeds? {
        if let m = row.mail { return email(row.name, address: m.senders.first) }
        switch row.known {
        case .claudeCode?, .codex?, .antigravity?:
            return AgentNeeds(title: "What \(row.name) needs", whereSet: "Set in \(row.name) on this Mac, not in Counterphase.",
                              items: [Item(line: "Counterphase's hooks in \(row.name)",
                                           help: "So \(row.name) tells Counterphase when it is working, waiting or done. Set up (or Edit → Copy hooks) adds them; nothing else in its settings changes.")])
        case .t3Code?:
            return AgentNeeds(title: "What T3 Code needs", whereSet: "Set in Counterphase's T3 Code settings and in T3 Code.",
                              items: [Item(line: "Allow replies, to answer its questions here",
                                           help: "Optional. With Allow replies on and T3 Code's key pasted, Counterphase answers T3 Code's questions; without it, Open takes you there.",
                                           optional: true)])
        case .hermes?:
            return row.remote ? email(row.name) : nil
        case nil:
            return row.remote ? email(row.name) : nil
        }
    }

    /// Onboarding: the same list, for an agent not named yet.
    public static let onboarding = email("your agent")
}

/// The checklist: one line each, the detail on hover, and where these are set.
struct AgentNeedsList: View {
    @Environment(\.apPalette) private var p
    var needs: AgentNeeds
    var showTitle = true

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if showTitle {
                Text(needs.title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
            }
            ForEach(needs.items) { item in
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Image(systemName: item.optional ? "circle.dashed" : "checkmark.circle")
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(item.optional ? p.faint : p.agents)
                    Text(item.line + (item.optional ? " (optional)" : "")).font(.system(size: 12.5)).foregroundStyle(p.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .apHelp(item.help)
                .accessibilityElement(children: .combine)
                .accessibilityHint(Text(item.help))
            }
            Text(needs.whereSet).font(.system(size: 11.5)).foregroundStyle(p.dim)
        }
    }
}

/// On an agent's Settings card: "What Muse needs", folded until asked.
struct AgentNeedsDisclosure: View {
    @Environment(\.apPalette) private var p
    var needs: AgentNeeds
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.easeOut(duration: 0.15)) { open.toggle() } } label: {
                HStack(spacing: 5) {
                    Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 9.5, weight: .semibold))
                    Text(needs.title).font(.system(size: 12.5, weight: .medium))
                }
                .foregroundStyle(p.dim)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp("What it needs on its own side. \(needs.whereSet)")
            .accessibilityLabel(Text("\(needs.title), \(open ? "collapse" : "expand")"))
            if open { AgentNeedsList(needs: needs, showTitle: false).padding(.leading, 15) }
        }
    }
}
