// Per-message attribution on the runtime (CounterphaseCore/MailAttribution.swift, 7 December 2026). On each rebuild of
// Mail, after agent updates are filed and before Mail and the Brief take the items: one pass over the messages of the
// accounts shared with agents (none when every account is the owner's alone), skipped when nothing it reads changed.
// The outcome is kept in the store (Agents, Search and Sent read it there) and handed to Mail, which keeps an agent's
// mail out of its lists, Held back, arrivals, the Brief and the phone's Triage. Corrections are per thread, with Undo.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// The last pass, so an unchanged store is not read again.
final class AttributionCache: @unchecked Sendable {
    var fingerprint = ""
    var result: [Int64: Attribution]?
    /// The messages read last time: the next pass reads only new or changed ones.
    let inputs = AttributionInputCache()
    /// The first pass after launch runs behind the stored outcome, so it never holds up the first screen.
    var warming = false
    var stored: [Int64: Attribution]?
}

extension CounterphaseRuntime {
    /// Agent updates filed by email, by the agent that sent them (its pairing, by sender address).
    func filedUpdates(_ items: [MailItem]) -> [Int64: String] {
        guard let push = shell.agents.push else { return [:] }
        let filed = push.filedMail
        guard !filed.isEmpty else { return [:] }
        let book = push.email
        var out: [Int64: String] = [:]
        for item in items where filed.contains(item.id) {
            if let agent = book.owner(ofSender: MailAssistants.address(item.addr)) { out[item.id] = agent }
        }
        return out
    }

    /// What one rebuild needs from attribution, read in a single background hop (no disk on the main actor).
    struct AttributionRead: Sendable {
        var result: [Int64: Attribution] = [:]
        var names: [String: String] = [:]
        var only: [String: String] = [:]
        var agentMail: [String: [AttributedMailRow]] = [:]
        var sent: [AttributedMailRow] = []
        /// The first pass after launch still has to run (in the background).
        var warm: (accounts: [AttributionAccount], owner: Set<String>)?
    }

    /// One attribution pass. Returns the outcome (cached when nothing changed).
    @discardableResult
    func attributeMail(_ items: [MailItem]) async -> [Int64: Attribution] {
        let store = self.store, cache = attributionCache, now = nowStamp
        let updates = filedUpdates(items)
        let since = now - MailFeed.sentDays * 86_400
        // The owner writing to email agents (AgentEmailSend.swift): their addresses and what Counterphase sent them.
        let emailAgents = emailAgentAddresses
        let agentSends = shell.agents.email?.agentMessageIDs ?? [:]
        let read = await Task.detached(priority: .userInitiated) { () -> AttributionRead in
            var out = AttributionRead()
            let all = (try? MailAccounts.load(from: store)) ?? []
            let accounts = all.map { a in
                var x = a.attribution
                x.agentAddresses = emailAgents.addresses
                x.agentSends = agentSends
                return x
            }.filter(\.considered)
            // The owner's verified addresses: every connected account. A message from one of them is the owner speaking.
            let owner = Set(all.map { $0.username.lowercased() }.filter { $0.contains("@") })
            if accounts.isEmpty {
                if cache.result == nil || !(cache.result ?? [:]).isEmpty {
                    out.result = Self.attributionPass(store: store, cache: cache, accounts: [], owner: owner, updates: [:], now: now)
                }
            } else if cache.result == nil {
                // After launch: the outcome the last run saved, at once; the full pass (a few hundred ms on a very large
                // account) follows in the background and rebuilds when it is done.
                if cache.stored == nil { cache.stored = (try? store.attributions()) ?? [:] }
                out.result = cache.stored ?? [:]
                out.warm = (accounts, owner)
            } else {
                out.result = Self.attributionPass(store: store, cache: cache, accounts: accounts, owner: owner, updates: updates, now: now)
            }
            out.names = Dictionary(all.flatMap(\.agents).map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
                .merging(emailAgents.names, uniquingKeysWith: { a, _ in a })
            out.only = Dictionary(accounts.compactMap { a in a.onlyAgent.map { (a.id, $0) } }, uniquingKeysWith: { a, _ in a })
            for (id, name) in out.names {
                let rows = (try? store.agentMail(agent: id, limit: 40)) ?? []
                if !rows.isEmpty { out.agentMail[AgentConnections.key(name), default: []] += rows }
            }
            // Only what each agent wrote, each message once (never the owner's own message to it, in any copy).
            for (key, rows) in out.agentMail {
                let addresses = Set(emailAgents.addresses.filter { AgentConnections.key(out.names[$0.value] ?? $0.value) == key }.keys)
                out.agentMail[key] = AgentMailList.whatItSent(rows, owner: owner, agentAddresses: addresses)
            }
            out.sent = AgentMailList.unique((try? store.sentRows(since: since, limit: MailFeed.sentLimit)) ?? [])
            return out
        }.value
        if let warm = read.warm, !cache.warming {
            cache.warming = true
            Task { [weak self] in
                _ = await Task.detached(priority: .utility) {
                    Self.attributionPass(store: store, cache: cache, accounts: warm.accounts, owner: warm.owner, updates: updates, now: now)
                }.value
                cache.warming = false
                await self?.reload()
            }
        }
        if shell.mail.agentNames != read.names { shell.mail.agentNames = read.names }
        if shell.mail.agentOnlyAccounts != read.only { shell.mail.agentOnlyAccounts = read.only }
        if shell.mail.attributions != read.result { shell.mail.attributions = read.result }
        if shell.agents.agentMail != read.agentMail { shell.agents.agentMail = read.agentMail }
        let sent = read.sent.map(MailFeed.sentItem)
        if shell.mail.sentItems != sent { shell.mail.sentItems = sent }
        return read.result
    }

    /// The pass itself, off the main actor: skipped when the fingerprint of what it reads is unchanged.
    nonisolated static func attributionPass(store: CounterphaseStore, cache: AttributionCache, accounts: [AttributionAccount],
                                            owner: Set<String>, updates: [Int64: String], now: Int) -> [Int64: Attribution] {
        let ids = accounts.map(\.id).sorted()
        let config = accounts.map { "\($0.id):\($0.usage.rawValue):\($0.address):\($0.trustsDeliveredTo):\($0.agents.map { "\($0.id)/\($0.tag)" }):\($0.agentFolders.sorted { $0.key < $1.key }):\($0.agentAddresses.sorted { $0.key < $1.key }):\($0.agentSends.sorted { $0.key < $1.key })" }
        let marks = (try? store.attributionMarks(accounts: ids)) ?? AttributionMarks()
        let print = marks.description + "#" + config.joined(separator: ";")
            + "#" + owner.sorted().joined(separator: ",")
            + "#" + updates.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",")
        if print == cache.fingerprint, let last = cache.result { return last }
        let folders = Set(accounts.flatMap(\.agentFolders.keys))
        let inputs = (try? cache.inputs.read(store, accounts: ids, agentFolders: folders, marks: marks, clock: now)) ?? []
        let overrides = (try? store.attributionOverrides()) ?? []
        let out = MailAttribution.attribute(inputs, accounts: accounts, updates: updates, overrides: overrides, owner: owner)
        _ = try? store.saveAttributions(out, accounts: ids, now: now)
        cache.fingerprint = print
        cache.result = out
        return out
    }

    /// Mail on an agent-only account with no evidence either way stays the owner's, but no higher than Held back.
    /// `agentOnly`: account → the agent it is meant for. A correction or a pin is the owner's word and is left alone.
    nonisolated static func capAgentAccountMail(_ items: [MailItem], _ attributions: [Int64: Attribution],
                                                agentOnly: [String: String]) -> [MailItem] {
        guard !agentOnly.isEmpty else { return items }
        return items.map { item in
            guard agentOnly[item.account] != nil, item.lane != .held, !item.pinned else { return item }
            if let a = attributions[item.id], a.owner != .me || a.source != nil { return item }
            var item = item
            item.lane = .held
            item.matters = false
            return item
        }
    }

    // MARK: Corrections

    /// "This is Muse's" (agent) or "This is mine" (nil) for the whole thread of `item`; `always` also for its sender.
    /// The toast says so with Undo, and Z takes it back.
    func correctAttribution(_ item: MailItem, agent: String?, always: Bool) {
        let store = self.store, now = nowStamp
        guard let key = (try? store.threadKey(msgID: item.id)) ?? nil else { return }
        let thread = AttributionOverride(kind: .thread, account: key.account, key: key.key, agent: agent, at: now)
        let before = (try? store.setAttributionOverride(thread)) ?? nil
        var sender: (AttributionOverride, AttributionOverride?)?
        if always, !key.sender.isEmpty {
            let rule = AttributionOverride(kind: .sender, account: key.account, key: key.sender, agent: agent, at: now)
            sender = (rule, (try? store.setAttributionOverride(rule)) ?? nil)
        }
        attributionCache.fingerprint = ""
        let name = agent.map { shell.mail.agentNames[$0] ?? $0 }
        var line = name.map { "Moved to \($0)'s mail" } ?? "Back in your Mail"
        if always { line += ", with future mail from \(key.sender)" }
        shell.mail.noteUndoable(line + ".") { [weak self] in
            if let before { _ = try? store.setAttributionOverride(before) }
            else { _ = try? store.removeAttributionOverride(kind: .thread, account: thread.account, key: thread.key) }
            if let (rule, was) = sender {
                if let was { _ = try? store.setAttributionOverride(was) }
                else { _ = try? store.removeAttributionOverride(kind: .sender, account: rule.account, key: rule.key) }
            }
            self?.attributionCache.fingerprint = ""
            self?.track { [weak self] in await self?.reload() }
            return "Undone."
        }
        track { [weak self] in await self?.reload() }
    }
}
