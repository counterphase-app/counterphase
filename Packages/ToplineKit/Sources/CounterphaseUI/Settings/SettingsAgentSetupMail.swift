// Settings → Agents, with no step left for the owner (7 December 2026): Set up emails the agent its instructions at
// its own address (AgentSetupMail.swift), Copy request only when there is no address; and when an agent writes from one
// of the connected accounts, "Who uses this account?" is suggested with one click (Me and an agent).

import SwiftUI
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

extension SettingsModel {
    /// The agent's own address, when its set-up can be emailed there: the address it writes from (confirmed, or typed
    /// in Sends from), never a ChatGPT dot's.
    func setupMailAddress(_ row: AgentConnection) -> String? {
        guard services.agentEmail != nil else { return nil }
        let unreadable = AgentSetupMail.unreadable(MailAssistantBook.load(from: store).assistants, accounts: accounts)
        let address = row.mail.flatMap { AgentEmailRecipient.addresses($0.senders).first } ?? emailFromAddress
        guard let address, ReplyBuilder.isAddress(address), !unreadable.contains(address.lowercased()) else { return nil }
        return address
    }

    public func canMailSetup(_ row: AgentConnection) -> Bool { setupMailAddress(row) != nil }

    /// Set up by email: saves the agent (when new) and emails it the full instructions, threaded under any earlier
    /// set-up, after the undo pause. Without an address it says to copy the request.
    public func mailEmailSetup(_ row: AgentConnection) {
        guard let outbox = services.agentEmail, let push = services.push else { return }       // the finish step offers Copy request
        guard setupMailAddress(row) != nil else {
            say(row, "\(row.name) has no address to write to yet: copy the request and give it to \(row.name).")
            return
        }
        if row.mail == nil {
            guard let to = updateAddress else { say(row, "Add a mail account first: \(row.name) emails its updates to you."); return }
            let id = emailAgentID(row)
            guard push.pairEmail(agent: id, name: row.name, address: to.address, account: to.account, via: .copied, from: emailFromAddress) else {
                say(row, push.notice ?? "Couldn't set up \(row.name).")
                return
            }
        }
        guard let pairing = push.emailPairing(rowKey: row.key), let text = emailRequest(row) else {
            say(row, "Couldn't set up \(row.name).")
            return
        }
        switch AgentSetupMail.send(text, pairing: pairing, outbox: outbox, push: push, update: false) {
        case .success(let s):
            let wait = s.until.map { max(1, Int($0.timeIntervalSince(services.now()).rounded())) }
            say(row, "Emailing \(row.name) its set-up\(wait.map { " in \($0) s" } ?? ""). Undo is on its page in Agents. Its first update completes it.")
            if row.mail?.trust == .sender || pairing.trust == .sender { agentsState.settingUpEmail = nil }
        case .failure(let e):
            say(row, e.message)
        }
        services.agentsChanged()
    }

    // MARK: Who uses this account? — suggested

    static let dismissedUsageKey = "accounts.usage.suggestions.dismissed"

    /// An account the owner hasn't described yet ("Me") that an agent writes from: offered as "Me and <agent>".
    public var usageSuggestions: [(account: MailAccount, agent: AttributionAgent)] {
        let dismissed = Set(((try? store.setting(Self.dismissedUsageKey, as: [String].self)) ?? nil) ?? [])
        let pairings = services.push.map { Array($0.email.pairings.values) } ?? Array(EmailPairingBook.load(from: store).pairings.values)
        var out: [(MailAccount, AttributionAgent)] = []
        for a in accounts where a.usage == .me {
            let user = a.username.trimmingCharacters(in: .whitespaces).lowercased()
            guard user.contains("@"), let p = pairings.sorted(by: { $0.agent < $1.agent }).first(where: { $0.senders.contains(user) }),
                  !dismissed.contains("\(a.id)|\(p.agent)") else { continue }
            out.append((a, AttributionAgent(id: p.agent, name: p.name)))
        }
        return out
    }

    /// One click: the account is shared with that agent. Its address is then the agent's, so a set-up not yet sent goes.
    public func acceptUsageSuggestion(account id: String, agent: AttributionAgent) {
        updateAccount(id) { a in
            a.usage = .shared
            if !a.agents.contains(where: { $0.id == agent.id }) { a.agents.append(agent) }
        }
        if let p = services.push?.email.pairings[agent.id], p.setupMailed == nil, p.lastUpdate == nil,
           let row = agentRows.first(where: { $0.mail?.agent == agent.id }), canMailSetup(row) {
            mailEmailSetup(row)
        }
        services.agentsChanged()
    }

    /// Not now: never suggested again for this account and agent. The per-message rules still apply either way.
    public func dismissUsageSuggestion(account id: String, agent: String) {
        var list = ((try? store.setting(Self.dismissedUsageKey, as: [String].self)) ?? nil) ?? []
        list.append("\(id)|\(agent)")
        try? store.setSetting(Self.dismissedUsageKey, json: list)
        services.agentsChanged()
        agentsState.modeVersion += 1
    }
}

/// "Muse writes from alex@example.test. Who uses this account?  [Me and Muse]  Not now".
struct UsageSuggestionCards: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        let _ = model.agentsState.modeVersion
        ForEach(model.usageSuggestions, id: \.account.id) { s in
            GuidedCard(tint: tint) {
                HStack(spacing: 10) {
                    Text("\(s.agent.name) writes from \(s.account.username). Who uses this account?")
                        .font(.system(size: 13)).foregroundStyle(p.text).lineLimit(2)
                    Spacer(minLength: 8)
                    PillButton("Me and \(s.agent.name)", primary: tint, compact: true) {
                        model.acceptUsageSuggestion(account: s.account.id, agent: s.agent)
                    }
                    .apHelp(AccountUsageCopy.help(.shared) + ". You can change it in Settings → Accounts → Folders & use.")
                    QuietButton(title: "Not now") { model.dismissUsageSuggestion(account: s.account.id, agent: s.agent.id) }
                        .help("Leaves it as yours. Counterphase still decides mail by mail.")
                }
            }
        }
    }
}
