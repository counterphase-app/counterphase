// Agent updates by email on the runtime (Agents/AgentMailUpdates.swift). On each rebuild of Mail, before Mail and the
// Brief take the items: inbox mail that may be an agent's update is read in full from the store, valid updates become
// agent updates (as the inbox folder's do), and their mail is filed: hidden from Mail's lists, Held back, its cue and
// the Brief. Since 7 December 2026 every agent exchange (updates, replies, the owner's own messages to agents) then goes
// into each account's Counterphase folder through the guarded writer (`keepAgentMailOut`, AgentMailFolder.swift), not to
// Archive. The owner's Undo is left as it was, so Z never brings an agent's email back instead of the owner's own action.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

extension CounterphaseRuntime {
    /// Reads agent updates out of synced mail and files their mail. Cheap when no agent emails: one check.
    func fileAgentMail(_ items: [MailItem]) async {
        guard let push = shell.agents.push else { return }
        // Counterphase's own messages to an agent (a copy can arrive in an inbox the owner reads) are never its update.
        let own = ownAgentMessageIDs
        let wanted = push.mailToRead(items).filter { NewMessageRequest.cleanID($0.mid).map { !own.contains($0) } ?? true }
        if !wanted.isEmpty {
            let store = self.store
            let sent = Set(own.map { $0.lowercased() })
            let own = Set(shell.mail.owner.addresses)
            let hostsByAccount = Dictionary(((try? MailAccounts.load(from: store)) ?? []).map { ($0.id, $0.host) },
                                            uniquingKeysWith: { a, _ in a })
            // The stored plain text and the raw header section (the provider's Authentication-Results); bodies not
            // synced yet are left for the next pass.
            let ready = await Task.detached(priority: .userInitiated) { () -> [AgentMail] in
                wanted.compactMap { m in
                    guard let b = (try? store.body(msgID: m.id)) ?? nil else { return nil }
                    let sender = MailAssistants.address(m.addr)
                    var mail = AgentMail(id: m.id, messageID: m.mid, subject: m.subject, sender: sender, text: b.text, headers: AgentMail.headerSection(b.raw),
                                         fromOwnAddress: own.contains(sender), accountHost: hostsByAccount[m.account])
                    mail.answersOwner = !mail.threadIDs.isDisjoint(with: sent)
                    mail.answers = mail.ownerMessage(in: sent)
                    return mail
                }
            }.value
            let report = await push.receive(ready)
            if report?.drain.failure != nil {
                // Commit failed: leave the mail visible and never archive it until a later sync commits cleanly (S5).
                let committed = push.filedMail
                if shell.mail.hiddenIDs != committed { shell.mail.hiddenIDs = committed }
                return
            }
        }
        let filed = push.filedMail
        if shell.mail.hiddenIDs != filed { shell.mail.hiddenIDs = filed }
    }

    /// Files agent exchanges into each account's Counterphase folder (AgentMailFolder.swift), quietly: no status line,
    /// no Undo of its own (the writer leaves the owner's Undo as it was). A few copies per pass; a copy that failed is
    /// tried again after `AgentMailFilingState.retry`. With the 30-day option on, old agent mail in the folder goes to
    /// Trash. Then Mail is read again so moved copies leave the lists.
    func keepAgentMailOut() {
        let state = agentMailFiling, now = deps.now()
        guard !state.running, state.lastPass.map({ now.timeIntervalSince($0) >= AgentMailFilingState.spacing }) ?? true else { return }
        let extra = shell.agents.push?.filedMail ?? []
        let store = self.store, actions = deps.mailActions
        state.running = true
        state.lastPass = now
        track { [weak self] in
            defer { state.running = false }
            let (copies, gmail, deletes) = await Task.detached(priority: .utility) { () -> ([AgentMailCopy], Set<String>, Bool) in
                let gmail = Set(((try? MailAccounts.load(from: store)) ?? []).filter { $0.provider == .gmail }.map(\.id))
                return ((try? store.agentExchangeCopies(extra: extra)) ?? [], gmail, AgentMailKeep.deletesOld(store))
            }.value
            let file = state.due(AgentMailPlan.toFile(copies, gmail: gmail), now: now)
            let delete = state.due(AgentMailPlan.toDelete(copies, gmail: gmail, deletesOld: deletes, now: Int(now.timeIntervalSince1970)), now: now)
            guard !file.isEmpty || !delete.isEmpty else { return }
            // The owner's own changes come first (7 December 2026): the writer refuses filing with `.busy` while one
            // runs or waits. The pass then stops, and the copies it did not get to are due again on the next pass
            // (a minute on), not after the 10-minute failure wait.
            var changed = false
            var yielded = false
            for c in file.prefix(AgentMailPlan.perPass) {
                if yielded { state.untried(c); continue }
                do {
                    if try await actions.fileAgentMail(c) != .skipped { changed = true; state.done(c) }
                } catch MailWriteError.busy {
                    yielded = true; state.untried(c)
                } catch {}
            }
            for c in delete.prefix(AgentMailPlan.perPass) {
                if yielded { state.untried(c); continue }
                do {
                    try await actions.deleteAgentMail(c); changed = true; state.done(c)
                } catch MailWriteError.busy {
                    yielded = true; state.untried(c)
                } catch {}
            }
            if changed { await self?.reload() }
        }
    }
}

extension CounterphaseRuntime {
    /// New instructions in this version (`AgentMailSetup.revision`): each paired email agent with an address gets them
    /// once, by email, in the thread of its set-up (AgentSetupMail.swift). Checked once per launch, once Mail can send.
    func resendAgentSetups() {
        let state = agentMailFiling
        guard !state.setupsChecked, shell.mail.storeLoaded, let push = shell.agents.push, let outbox = shell.agents.email,
              !outbox.fromOptions().filter(\.canSend).isEmpty else { return }
        state.setupsChecked = true
        let accounts = (try? MailAccounts.load(from: store)) ?? []
        let unreadable = AgentSetupMail.unreadable(shell.agents.personal?.assistants.assistants ?? [], accounts: accounts)
        let due = AgentSetupMail.due(Array(push.email.pairings.values), unreadable: unreadable)
        guard !due.isEmpty else { return }
        let hermes = Set((shell.dispatch?.connections ?? []).filter { $0.kind == .hermes }.map { AgentConnections.key($0.name) })
        for p in due {
            let text = AgentSetupMail.text(for: p, accounts: accounts, hermes: p.agent == "hermes" || hermes.contains(AgentConnections.key(p.name)))
            AgentSetupMail.send(text, pairing: p, outbox: outbox, push: push, update: true)
        }
    }
}

/// One filing pass at a time; when each copy was last tried, so a failure (offline, busy) waits before the next try.
final class AgentMailFilingState: @unchecked Sendable {
    static let retry: TimeInterval = 10 * 60
    /// Passes start at most this often (each reads the store once).
    static let spacing: TimeInterval = 60
    var running = false
    var lastPass: Date?
    /// Updated set-up instructions were checked this launch.
    var setupsChecked = false
    private var tried: [String: Date] = [:]

    static func key(_ c: AgentMailCopy) -> String { "\(c.msgID)|\(c.key.account)|\(c.key.folder)|\(c.key.uid)" }

    /// The copies not tried within `retry`; marks them tried.
    func due(_ copies: [AgentMailCopy], now: Date) -> [AgentMailCopy] {
        let out = copies.filter { tried[Self.key($0)].map { now.timeIntervalSince($0) >= Self.retry } ?? true }
        for c in out.prefix(AgentMailPlan.perPass) { tried[Self.key(c)] = now }
        return out
    }

    func done(_ c: AgentMailCopy) { tried[Self.key(c)] = nil }

    /// Not tried after all (the owner's change came first): due again on the next pass.
    func untried(_ c: AgentMailCopy) { tried[Self.key(c)] = nil }
}

enum AgentMailFiling {
    /// Puts the owner's Undo back when the last undoable change is now one of these archives.
    static func restoreUndo(_ store: CounterphaseStore, before: String?, ours: Set<Int64>, now: Timestamp) {
        guard !ours.isEmpty, let current = (try? store.undoToken()) ?? nil, current != before,
              let token = try? JSONDecoder().decode(UndoToken.self, from: Data(current.utf8)), ours.contains(token.msgID) else { return }
        if let before { try? store.setUndoToken(before, now: now) } else { try? store.clearUndoToken() }
    }
}
