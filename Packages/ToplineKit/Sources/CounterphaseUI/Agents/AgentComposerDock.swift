// The foot and the route of a personal agent's chat (9 December 2026;
// docs/proposals/2026-12-09-agents-pane-redesign-fable.md §1.2 and §4.2).
//
// AgentComposerDock pins the composer under the scrolling thread, after a hairline, so it never moves with the thread's
// height. Anything that belongs to the message being written (an attachment strip, say) goes in its `above` slot, so
// the dock's layout does not change for it.
//
// AgentRouteLine replaces the three generic "email is slow" notices with one line of facts:
// "You ada@example.org → Muse muse@agents.example · Last heard 11:53".

import SwiftUI
import CounterphaseCore

/// The composer pinned at the foot of a chat: a hairline across the pane, then the bar in the conversation's column.
struct AgentComposerDock<Above: View>: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow
    var cols: AgentsPageLayout.Columns
    /// Strips that sit right above the field (attachments, for instance); empty by default.
    @ViewBuilder var above: () -> Above

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(p.line).frame(height: 1)
            VStack(alignment: .leading, spacing: 6) {
                above()
                if let cli = model.cliRunner, let cliAgent = model.cliAgent(for: row.key) {
                    AgentCLIComposerControls(model: model, row: row, agent: cliAgent, cli: cli)
                }
                // Keyed by agent: a switch starts this agent's own draft (kept in the model), never the last one's.
                AgentQuickDispatchBar(model: model, row: row).id(row.key)
            }
            .frame(width: cols.conversation, alignment: .leading)
            .padding(.horizontal, cols.padding)
            .padding(.top, 12).padding(.bottom, 14)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .background(p.background)
    }
}

extension AgentComposerDock where Above == EmptyView {
    init(model: AgentsModel, row: AgentListRow, cols: AgentsPageLayout.Columns) {
        self.init(model: model, row: row, cols: cols) { EmptyView() }
    }
}

// MARK: - The route

/// How a message reaches an email agent, as facts: who it goes from and to, how often the agent checks (when known),
/// and when it was last heard from. Pure.
public struct AgentEmailRoute: Sendable, Hashable {
    public var from: String?
    public var agent: String
    public var to: String
    /// How often it checks its mail, in minutes, when the agent said so or the owner set it; nil when not known.
    public var cadenceMinutes: Int?
    public var lastHeard: Date?

    public init(from: String?, agent: String, to: String, cadenceMinutes: Int? = nil, lastHeard: Date? = nil) {
        self.from = from; self.agent = agent; self.to = to; self.cadenceMinutes = cadenceMinutes; self.lastHeard = lastHeard
    }

    /// "You ada@example.org → Muse muse@agents.example"; "You → Muse …" while no sending account is known.
    public var route: String {
        let you = from.map { "You \($0)" } ?? "You"
        return "\(you) → \(agent) \(to)"
    }

    /// "Checks every 30 min · Last heard 11:53"; nil when neither is known.
    @MainActor public func facts(now: Date, calendar: Calendar) -> String? {
        let parts = [cadenceMinutes.flatMap(Self.cadence), lastHeard.map { "Last heard " + AgentsModel.clock($0, now: now, calendar: calendar) }]
            .compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The whole line.
    @MainActor public func line(now: Date, calendar: Calendar) -> String {
        [route, facts(now: now, calendar: calendar)].compactMap { $0 }.joined(separator: " · ")
    }

    /// "Checks every 30 min", "Checks every hour", "Checks every 2 h", "Checks once a day"; nil outside 1…1440 minutes.
    public static func cadence(_ minutes: Int) -> String? {
        guard (1...1440).contains(minutes) else { return nil }
        switch minutes {
        case 1440: return "Checks once a day"
        case 60: return "Checks every hour"
        case let m where m % 60 == 0: return "Checks every \(m / 60) h"
        default: return "Checks every \(minutes) min"
        }
    }

    /// The hover: where each fact comes from, and what Counterphase does and does not promise.
    public func help(name: String) -> String {
        var text = "Counterphase emails \(name) from \(from ?? "your account") and shows its replies here. "
        text += cadenceMinutes == nil
            ? "\(name) runs on its own server and answers when it next checks its mail; how often is up to \(name)."
            : "\(name) said how often it checks its mail."
        return text + " Last heard is the newest mail, update or receipt from it."
    }
}

/// The one line under an email agent's name. From is a menu when there is more than one account that can send.
struct AgentRouteLine: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow

    var body: some View {
        if let route = model.emailRoute(row) {
            let options = (model.email?.accountOptions ?? []).filter(\.canSend)
            HStack(spacing: 5) {
                Image(systemName: "envelope").font(.system(size: 10.5)).foregroundStyle(p.faint)
                if options.count > 1, let from = route.from {
                    Menu {
                        ForEach(options) { o in Button(o.address) { model.page.emailFrom[row.key] = o } }
                    } label: {
                        // The small up-down chevron says this is a menu: there is more than one account to send from.
                        HStack(spacing: 3) {
                            Text("You \(from)").font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                            Image(systemName: "chevron.up.chevron.down").font(.system(size: 7.5, weight: .semibold)).foregroundStyle(p.faint)
                        }
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .apHelp("The account your messages to \(row.name) go from. By default, the one its updates arrive in.")
                    Text("→ \(route.agent) \(route.to)").font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                } else {
                    Text(route.route).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                }
                if let facts = route.facts(now: model.now(), calendar: model.calendar) {
                    Text("· " + facts).font(.system(size: 12).monospacedDigit()).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                }
            }
            .apHelp(route.help(name: row.name))
            .accessibilityElement(children: .combine)
        }
    }
}

extension AgentsModel {
    /// The route of an email agent's row: the From it goes from (the owner's choice, else its updates' account), the
    /// agent's confirmed address and when it was last heard from. Nil for any other agent.
    func emailRoute(_ row: AgentListRow) -> AgentEmailRoute? {
        guard let id = emailTarget(row.key), let recipient = emailRecipient(id) else { return nil }
        let from = page.emailFrom[row.key] ?? email?.defaultFrom(for: recipient)
        return AgentEmailRoute(from: from?.address, agent: row.name, to: recipient.address, lastHeard: row.latest)
    }
}
