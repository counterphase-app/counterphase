// Writing to email agents on the runtime (Agents/AgentEmailSend.swift): the outbox sends through Mail's own actions
// (the guarded writer, its journal and Sent copy), with Mail's undo pause and From options. After a send, Mail is read
// again so attribution files the thread under the agent. Bodies never reach a log.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseMail

extension CounterphaseRuntime {
    func configureAgentEmail() {
        let outbox = AgentEmailOutbox(store: store, now: deps.now)
        let actions = shell.mail.actions
        outbox.transport = { request, account, session in
            try await actions.sendNewMessage(request, accountID: account, session: session)
        }
        outbox.undoSeconds = { [weak self] in self?.shell.mail.undoSendSeconds ?? UndoSendDelay.defaultSeconds }
        outbox.fromOptions = { [weak self] in self?.shell.mail.availableFromOptions() ?? [] }
        outbox.didSend = { [weak self] in
            guard let self else { return }
            attributionCache.fingerprint = ""
            track { [weak self] in await self?.reload() }
        }
        outbox.receiptMails = { [weak self] in Set(self?.shell.agents.push?.email.receipts?.keys.map { $0 } ?? []) }
        shell.agents.email = outbox
    }

    /// Agent icons (Agents/AgentIcons.swift): the owner's choices from the store, images in the data folder. Which apps
    /// are installed is looked up again each time the app comes forward, so an uninstalled app falls back to initials.
    func configureAgentIcons() {
        let icons = AgentIcons.shared
        icons.folder = AgentIcons.defaultFolder
        icons.load(from: store)
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { AgentIcons.shared.refreshApps() }
        }
    }

    /// Message-IDs Counterphase sent to agents, without brackets: never read as an agent's update.
    var ownAgentMessageIDs: Set<String> { Set((shell.agents.email?.agentMessageIDs ?? [:]).keys) }

    /// Every agent that can be written to by email: its confirmed addresses → its attribution id, and its name.
    var emailAgentAddresses: (addresses: [String: String], names: [String: String]) {
        var addresses: [String: String] = [:], names: [String: String] = [:]
        for p in (shell.agents.push?.email.pairings.values.map { $0 } ?? []).sorted(by: { $0.agent < $1.agent }) {
            for a in AgentEmailRecipient.addresses(p.senders) where addresses[a] == nil { addresses[a] = p.agent.lowercased() }
            names[p.agent.lowercased()] = p.name
        }
        for a in shell.agents.personal?.assistants.assistants ?? [] {
            let id = (AgentEmailRecipient.assistantPrefix + a.id).lowercased()
            for s in AgentEmailRecipient.addresses(a.senders) where addresses[s] == nil { addresses[s] = id }
            names[id] = a.name
        }
        return (addresses, names)
    }
}
