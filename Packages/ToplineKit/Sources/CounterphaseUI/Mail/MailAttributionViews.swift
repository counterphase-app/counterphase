// Whose mail it is, in Mail's views (7 December 2026; CounterphaseCore/MailAttribution.swift). A quiet chip on mail that
// an agent touches ("Shared with Muse", "Maybe Muse's", "On Muse's account", and "Muse's" in search results), the
// reason on hover, and one-click correction in the chip, the reader's `…` and the right-click menu: "This is Muse's" /
// "This is mine", for the whole thread, optionally always for the sender, with Undo in the toast and on Z. Also the
// escape hatch to the owner's mail app: Open in Mail, for Junk, Trash, Drafts and anything older than Counterphase keeps.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

extension MailViewModel {
    /// What attribution says about this mail, if anything.
    func attribution(_ item: MailItem) -> Attribution? {
        let a = attributions[item.id]
        guard let only = agentOnlyAccounts[item.account], a == nil || a?.owner == .me else { return a }
        var mine = a ?? Attribution(owner: .me)
        if mine.source == nil { mine.agentAccount = only }
        return mine
    }

    /// The agents this mail could be given to: those its account carries mail for.
    func agentChoices(_ item: MailItem) -> [AttributionAgent] { agentsForAccount(item.account) }

    /// The chip's words, or nil for plain owner's mail.
    func attributionLabel(_ item: MailItem) -> String? {
        guard let a = attribution(item) else { return nil }
        switch a.owner {
        case .agent: return a.agent.map { "\(agentName($0))'s" }
        case .shared: return a.agent.map { "Shared with \(agentName($0))" }
        case .me:
            if a.source == .manual || a.source == .sender { return nil }
            if let maybe = a.maybe { return "Maybe \(agentName(maybe))'s" }
            if let agent = a.agentAccount { return "On \(agentName(agent))'s account" }
            return nil
        }
    }

    /// The chip's hover: why ("Muse's: replied to a mail Muse sent").
    func attributionHelp(_ item: MailItem) -> String {
        guard let a = attribution(item) else { return "" }
        return MailAttribution.help(a, name: agentName) + ". Click to change"
    }

    /// The corrections for this mail: "This is Muse's" for each agent of its account (unless it already is), and "This
    /// is mine" when an agent has it. Each also offers "always for <sender>". Empty on accounts no agent uses.
    func attributionMenu(_ item: MailItem) -> [PillSpec] {
        guard correctAttribution != nil else { return [] }
        let agents = agentChoices(item)
        guard !agents.isEmpty else { return [] }
        let a = attribution(item)
        let sender = MailAssistants.address(item.addr)
        var out: [PillSpec] = []
        let currentAgent = a.flatMap { $0.owner == .me ? nil : $0.agent }
        for agent in agents where agent.id != currentAgent || a?.owner == .shared {
            out.append(PillSpec("This is \(agent.name)'s", symbol: "person.crop.circle.badge.checkmark",
                                help: "Moves this thread to \(agent.name) under Agents, out of Mail", group: .counterphase) { [weak self] in
                self?.correctAttribution?(item, agent.id, false)
            })
            if !sender.isEmpty, !item.mine {
                out.append(PillSpec("Always \(agent.name)'s from \(sender)", symbol: "person.2.badge.gearshape",
                                    help: "This thread and future mail from \(sender) on this account go to \(agent.name)",
                                    group: .counterphase) { [weak self] in
                    self?.correctAttribution?(item, agent.id, true)
                })
            }
        }
        if a.map({ $0.owner != .me }) ?? false {
            out.append(PillSpec("This is mine", symbol: "person.crop.circle", help: "Brings this thread back into your Mail",
                                group: .counterphase) { [weak self] in
                self?.correctAttribution?(item, nil, false)
            })
            if !sender.isEmpty, !item.mine {
                out.append(PillSpec("Always mine from \(sender)", symbol: "person.crop.circle.badge.plus",
                                    help: "This thread and future mail from \(sender) stay in your Mail", group: .counterphase) { [weak self] in
                    self?.correctAttribution?(item, nil, true)
                })
            }
        }
        return out
    }
}

/// Opens one message in Apple Mail (`message://`), on a click only. Nil when the mail has no usable Message-ID.
enum OpenInMail {
    static let title = "Open in Mail"
    static let help = "Shows this message in Apple Mail, where Junk, Trash, Drafts and older mail live"

    static func url(_ item: MailItem) -> URL? { item.id > 0 ? MailIDs.openInMailURL(item.mid) : nil }

    @MainActor static func pill(_ item: MailItem) -> PillSpec? {
        guard let url = url(item) else { return nil }
        return PillSpec(title, symbol: "envelope.open", help: help) { SafeOpen.open(url, provenance: .appBuilt) }
    }
}

/// The quiet chip on a row, a card or the reader's sender line. Click: the corrections.
struct AttributionChip: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var model: MailViewModel

    var body: some View {
        if let label = model.attributionLabel(item) {
            let hue: ChipHue = model.attribution(item)?.owner == .me ? .grey : .violet
            let menu = model.attributionMenu(item)
            let chip = HStack(spacing: 3) {
                Image(systemName: "person.crop.circle").font(.system(size: 9, weight: .semibold))
                Text(label).font(.system(size: 11, weight: .medium)).lineLimit(1)
            }
            .foregroundStyle(hue.color(p))
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(Capsule().fill(hue.color(p).opacity(0.12)))
            .fixedSize()
            if menu.isEmpty {
                chip.help(model.attributionHelp(item)).accessibilityLabel(Text(label))
            } else {
                Menu {
                    ForEach(menu) { spec in Button(spec.title, action: spec.action) }
                } label: { chip }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help(model.attributionHelp(item))
                .accessibilityLabel(Text("\(label). Change whose mail this is"))
            }
        }
    }
}

/// The right-click entries.
struct AttributionMenuItems: View {
    var item: MailItem
    var model: MailViewModel

    var body: some View {
        let menu = model.attributionMenu(item)
        if !menu.isEmpty {
            Divider()
            ForEach(menu) { spec in Button(spec.title, action: spec.action) }
        }
        if let url = OpenInMail.url(item) {
            Button(OpenInMail.title) { SafeOpen.open(url, provenance: .appBuilt) }
        }
    }
}
