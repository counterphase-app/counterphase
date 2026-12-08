// Settings → Accounts → Folders & use: "Who uses this account?" (7 December 2026). Me, Me and an agent, or Agent only.
// A prior only: every message is still attributed on its own (CounterphaseCore/MailAttribution.swift), and mail without
// evidence stays the owner's. Here the owner picks the agents the account carries mail for, sees each agent's
// plus-address to give it (with Copy), and may mark a folder or label as the agent's.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

public enum AccountUsageCopy {
    public static let title = "Who uses this account?"

    public static func label(_ u: AccountUsage) -> String {
        switch u {
        case .me: "Me"
        case .shared: "Me and an agent"
        case .agentOnly: "Agent only"
        }
    }

    public static func help(_ u: AccountUsage) -> String {
        switch u {
        case .me: "Only you. Every mail here is yours"
        case .shared: "You and an agent. Each mail is checked on its own: only mail with clear signs of the agent moves under Agents"
        case .agentOnly: "Meant for an agent. Mail with no sign of the agent still shows in Mail (Held back at most), never hidden"
        }
    }

    public static let note = "Counterphase decides mail by mail. Mail that is not clearly the agent's stays in your Mail."
    public static let plusHelp = "Ask the agent to send from this address, or set it as its Reply-To, and to add the header X-Counterphase-Agent. Replies to it then go to the agent too"
    public static let junkNote = "Junk, Trash and Drafts stay in your mail app. Counterphase uses Drafts and Trash only when you act."

    /// "Inbox and 3 folders · Shared with Muse", the account card's second half.
    public static func summary(_ a: MailAccount) -> String? {
        let names = a.agents.map(\.name)
        guard a.usage != .me, !names.isEmpty else { return nil }
        let list = ListFormatter.localizedString(byJoining: names)
        return a.usage == .shared ? "Shared with \(list)" : "Agent only · \(list)"
    }
}

extension SettingsModel {
    /// Agents that can be given an account: those set up to email updates, those connected to push, and any already
    /// chosen. By name.
    public var attributionAgents: [AttributionAgent] {
        var out: [String: AttributionAgent] = [:]
        for p in EmailPairingBook.load(from: store).pairings.values { out[p.agent] = AttributionAgent(id: p.agent, name: p.name) }
        for r in PushRegistry.load(from: store).agents.values where out[r.id] == nil && r.agentKind != .coding {
            out[r.id] = AttributionAgent(id: r.id, name: r.name)
        }
        for a in accounts { for agent in a.agents { out[agent.id] = agent } }
        return out.values.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    public func setUsage(_ usage: AccountUsage, account id: String) {
        updateAccountUsage(id) { a in
            a.usage = usage
            if usage != .me, a.agents.isEmpty, let only = attributionAgents.first, attributionAgents.count == 1 { a.agents = [only] }
        }
    }

    /// Adds or removes an agent from the account's list.
    public func toggleAgent(_ agent: AttributionAgent, account id: String) {
        updateAccountUsage(id) { a in
            if a.agents.contains(where: { $0.id == agent.id }) {
                a.agents.removeAll { $0.id == agent.id }
                a.agentFolders = a.agentFolders.filter { $0.value != agent.id }
            } else {
                a.agents.append(agent)
            }
        }
    }

    /// "Another agent…": a name typed by the owner, its id a slug of it.
    public func addAgent(named name: String, account id: String) {
        let clean = name.trimmingCharacters(in: .whitespaces)
        let slug = PersonalAgent.slug(clean)
        guard !clean.isEmpty, !slug.isEmpty else { return }
        toggleAgent(AttributionAgent(id: slug, name: clean), account: id)
    }

    /// Marks a folder (or Gmail label) as the agent's, or none (nil).
    public func setAgentFolder(_ folder: String?, agent: String, account id: String) {
        updateAccountUsage(id) { a in
            a.agentFolders = a.agentFolders.filter { $0.value != agent }
            if let folder { a.agentFolders[folder] = agent }
        }
    }

    public func copyText(_ text: String) { services.copy(text) }

    private func updateAccountUsage(_ id: String, _ change: (inout MailAccount) -> Void) {
        updateAccount(id, change)
    }
}

/// The top of the Folders & use sheet.
struct AccountUsageSection: View {
    @Environment(\.apPalette) private var p
    var model: SettingsModel
    var accountID: String
    var tint: Color
    @State private var newAgent = ""

    var body: some View {
        if let account = model.accounts.first(where: { $0.id == accountID }) {
            VStack(alignment: .leading, spacing: 10) {
                Text(AccountUsageCopy.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                    .padding(.leading, 4).accessibilityAddTraits(.isHeader)
                ChipPicker(options: AccountUsage.allCases.map { ($0, AccountUsageCopy.label($0)) },
                           selection: Binding(get: { account.usage }, set: { model.setUsage($0, account: accountID) }),
                           tint: tint, help: AccountUsageCopy.help)
                    .accessibilityLabel(AccountUsageCopy.title)
                if account.usage != .me { agents(account) }
            }
        }
    }

    @ViewBuilder private func agents(_ account: MailAccount) -> some View {
        let all = model.attributionAgents
        let folders = model.folderRows(accountID).filter { $0.group == .filed || $0.group == .other }.map(\.name)
        let shape = RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(all.enumerated()), id: \.element.id) { i, agent in
                let on = account.agents.contains { $0.id == agent.id }
                if i > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 12) }
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(agent.name).font(.system(size: 13.5)).foregroundStyle(p.ink)
                        Spacer(minLength: 8)
                        GuidedSwitch(tint: tint, on: Binding(get: { on }, set: { _ in model.toggleAgent(agent, account: accountID) }))
                            .accessibilityLabel("\(agent.name) uses this account")
                    }
                    if on { details(agent, account: account, folders: folders) }
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
            }
            if !all.isEmpty { Rectangle().fill(p.line).frame(height: 1) }
            HStack(spacing: 8) {
                TextField("Another agent…", text: $newAgent).textFieldStyle(.plain).font(.system(size: 13))
                    .onSubmit { model.addAgent(named: newAgent, account: accountID); newAgent = "" }
                QuietButton(title: "Add", color: tint) { model.addAgent(named: newAgent, account: accountID); newAgent = "" }
                    .disabled(newAgent.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
        }
        .background(shape.fill(p.card))
        .overlay(shape.strokeBorder(p.line, lineWidth: 1))
        GuidedNote(AccountUsageCopy.note)
    }

    @ViewBuilder private func details(_ agent: AttributionAgent, account: MailAccount, folders: [String]) -> some View {
        if let plus = account.attribution.plusAddress(agent) {
            HStack(spacing: 6) {
                Text("Its address").font(.system(size: 12)).foregroundStyle(p.faint)
                Text(plus).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                    .textSelection(.enabled)
                QuietButton(title: "Copy", color: tint) { model.copyText(plus) }
                    .help("Copies \(plus)")
            }
            .help(AccountUsageCopy.plusHelp)
        }
        let current = account.agentFolders.first { $0.value == agent.id }?.key
        HStack(spacing: 6) {
            Text("Its folder").font(.system(size: 12)).foregroundStyle(p.faint)
            Menu {
                Button("None") { model.setAgentFolder(nil, agent: agent.id, account: accountID) }
                ForEach(folders, id: \.self) { f in
                    Button(AccountFolders.friendlyName(f)) { model.setAgentFolder(f, agent: agent.id, account: accountID) }
                }
            } label: {
                Text(current.map(AccountFolders.friendlyName) ?? "None").font(.system(size: 12, weight: .medium)).foregroundStyle(tint)
            }
            .menuStyle(.borderlessButton).menuIndicator(.visible).fixedSize()
            .help("Mail filed in this folder or label is \(agent.name)'s. Its mail stays out of your Mail")
        }
    }
}
