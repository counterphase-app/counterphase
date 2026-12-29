import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Mail folders, Sent and accounts shared with agents (7 December 2026), end to end against the scripted fake server:
/// the headers attribution reads are stored by the sync, attribution decides per message on what was synced,
/// duplicates and UIDVALIDITY changes are handled per folder, and the Sent section and `in:` search read the store.
/// Synthetic data only.
@Suite struct MailFoldersAgentTests {
    typealias F = FiledFolderTests
    static let me = F.me
    static let muse = AttributionAgent(id: "muse", name: "Muse")

    func attribute(_ f: F.Fixture, _ account: MailAccount, overrides: [AttributionOverride] = []) throws -> [String: Attribution] {
        let inputs = try f.store.attributionInputs(accounts: [account.id], agentFolders: Set(account.agentFolders.keys))
        let out = MailAttribution.attribute(inputs, accounts: [account.attribution], overrides: overrides)
        try f.store.saveAttributions(out, accounts: [account.id], now: 1)
        let mids = Dictionary(uniqueKeysWithValues: inputs.map { ($0.id, $0.mid) })
        return Dictionary(uniqueKeysWithValues: out.compactMap { id, a in mids[id].map { ($0, a) } })
    }

    static func agentAccount(_ usage: AccountUsage = .shared) -> MailAccount {
        var a = MailAccount.iCloud(username: me)
        a.usage = usage
        a.agents = [muse]
        a.agentFolders = ["Muse": "muse"]
        return a
    }

    @Test func stampsPlusAddressesFoldersAndRepliesAttributeSyncedMail() async throws {
        let f = try F.Fixture()
        let account = Self.agentAccount()
        // Muse wrote to a restaurant from the account, with its stamp; the restaurant replied.
        var sent = F.mail("muse-out", daysAgo: 3, from: Self.me)
        sent.to = "table@bistro.example.test"
        sent.extraHeaders = ["X-Counterphase-Agent: muse"]
        await f.server.add(sent, to: "Sent Messages", flags: ["\\Seen"])
        var reply = F.mail("bistro-reply", daysAgo: 2, from: "table@bistro.example.test")
        reply.inReplyTo = "muse-out@example.test"
        await f.server.add(reply)
        // A shop wrote to Muse's plus-address.
        var shop = F.mail("shop", daysAgo: 1, from: "orders@shop.example.test")
        shop.to = "reader+muse@example.test"
        await f.server.add(shop)
        // A delivery header naming it, on iCloud (which does not prepend its own): only a weak sign.
        var delivered = F.mail("delivered", daysAgo: 1, from: "orders@shop.example.test")
        delivered.extraHeaders = ["Delivered-To: reader+muse@example.test", "Delivered-To: reader@example.test"]
        await f.server.add(delivered)
        // A newsletter filed in Muse's folder.
        await f.server.add(F.mail("filed", daysAgo: 1), to: "Muse")
        // An outsider's mail carrying the stamp header: stays the owner's.
        var forged = F.mail("forged", daysAgo: 1, from: "someone@elsewhere.example.test")
        forged.extraHeaders = ["X-Counterphase-Agent: muse"]
        await f.server.add(forged)
        // A friend's plain mail.
        await f.server.add(F.mail("friend", daysAgo: 1, from: "friend@example.test"))

        #expect(await f.sync.sync(account).succeeded)
        #expect(try f.store.message(mid: "muse-out@example.test")?.header.agentStamp == "muse")
        #expect(try f.store.message(mid: "delivered@example.test")?.header.deliveredTo == "reader+muse@example.test", "the topmost")

        let out = try attribute(f, account)
        #expect(out["muse-out@example.test"]?.source == .stamp)
        #expect(out["bistro-reply@example.test"]?.owner == .agent && out["bistro-reply@example.test"]?.source == .thread)
        #expect(out["shop@example.test"]?.source == .plus)
        #expect(out["delivered@example.test"]?.owner == .me && out["delivered@example.test"]?.maybe == "muse")
        #expect(out["filed@example.test"]?.source == .folder)
        #expect(out["forged@example.test"]?.hidden != true, "an outsider's stamp is ignored")
        #expect(out["friend@example.test"] == nil)

        // Listed under Muse; never in the Sent section.
        let listed = Set(try f.store.agentMail(agent: "muse", limit: 10).map(\.mid))
        #expect(listed.isSuperset(of: ["muse-out@example.test", "bistro-reply@example.test", "shop@example.test"]))
        #expect(!listed.contains("forged@example.test"))
        let since = Int(F.now.timeIntervalSince1970) - 14 * 86_400
        #expect(!(try f.store.sentRows(since: since, limit: 30)).contains { $0.mid == "muse-out@example.test" })
    }

    @Test func theOwnerReplyingInAnAgentsThreadSharesIt() async throws {
        let f = try F.Fixture()
        let account = Self.agentAccount(.agentOnly)
        var sent = F.mail("ask", daysAgo: 3, from: Self.me)
        sent.extraHeaders = ["X-Counterphase-Agent: muse"]
        await f.server.add(sent, to: "Sent Messages", flags: ["\\Seen"])
        var reply = F.mail("answer", daysAgo: 2, from: "host@example.test")
        reply.inReplyTo = "ask@example.test"
        await f.server.add(reply)
        await f.server.add(F.mail("stranger", daysAgo: 1, from: "stranger@example.test"))
        _ = await f.sync.sync(account)
        var out = try attribute(f, account)
        #expect(out["answer@example.test"]?.hidden == true)
        #expect(out["stranger@example.test"] == nil, "a stranger mailing an agent-only account is the owner's, shown in Mail")
        #expect(account.attribution.onlyAgent == "muse", "its chip comes from the account")
        #expect(try f.store.attributions().count == out.count, "no stored row per plain message")

        // The owner writes in the thread (no stamp): shared from now on.
        var mine = F.mail("mine", daysAgo: 1, from: Self.me)
        mine.inReplyTo = "answer@example.test"
        await f.server.add(mine, to: "Sent Messages", flags: ["\\Seen"])
        _ = await f.sync.sync(account)
        out = try attribute(f, account)
        #expect(out["answer@example.test"]?.owner == .shared)
        #expect(out["ask@example.test"]?.owner == .agent)
    }

    @Test func manualCorrectionIsPerThreadAndUndoable() async throws {
        let f = try F.Fixture()
        let account = Self.agentAccount()
        await f.server.add(F.mail("plain", daysAgo: 1, from: "person@example.test"))
        _ = await f.sync.sync(account)
        #expect(try attribute(f, account)["plain@example.test"] == nil)
        let id = try f.id("plain@example.test")
        let key = try #require(try f.store.threadKey(msgID: id))
        let rule = AttributionOverride(kind: .thread, account: key.account, key: key.key, agent: "muse", at: 5)
        #expect(try f.store.setAttributionOverride(rule) == nil)
        #expect(try attribute(f, account, overrides: try f.store.attributionOverrides())["plain@example.test"]?.owner == .agent)
        // "This is mine" replaces it and returns the one it replaced; Undo puts that back, removing it restores the default.
        let back = AttributionOverride(kind: .thread, account: key.account, key: key.key, agent: nil, at: 6)
        #expect(try f.store.setAttributionOverride(back) == rule)
        #expect(try attribute(f, account, overrides: try f.store.attributionOverrides())["plain@example.test"]?.owner == .me)
        try f.store.removeAttributionOverride(kind: .thread, account: key.account, key: key.key)
        #expect(try attribute(f, account, overrides: try f.store.attributionOverrides())["plain@example.test"] == nil)
        #expect(try f.store.attributions().isEmpty, "the stored outcome follows by diff")
    }

    @Test func gmailDuplicatesAcrossLabelsAreOneMessage() async throws {
        let f = try F.Fixture()
        await f.server.configure { $0.gmail = true }
        // No All Mail: INBOX and the label folder are both read; the same Message-ID is one message.
        let mail = F.mail("twice", daysAgo: 1)
        await f.server.add(mail)
        await f.server.add(mail, to: "Receipts")
        await f.server.addFolder("[Gmail]/Sent Mail")
        var account = MailAccount.gmail(username: Self.me)
        account.folderChoice = .all
        _ = await f.sync.sync(account)
        #expect(try f.store.messageCount() == 1)
        #expect(try f.store.inboxRows().count == 1)
        #expect(try f.feed()["twice@example.test"] == "", "the inbox copy wins")
    }

    @Test func aUIDValidityChangeIsHandledPerFolder() async throws {
        let f = try F.Fixture()
        await f.server.add(F.mail("inbox", daysAgo: 1))
        await f.server.add(F.mail("receipt", daysAgo: 1), to: "Receipts")
        var account = MailAccount.iCloud(username: Self.me)
        account.folderChoice = .all
        _ = await f.sync.sync(account)
        let receiptID = try f.id("receipt@example.test")
        let inboxCursor = try f.store.meta("sync:icloud:INBOX", as: MailSync.FolderCursor.self)
        await f.server.resetValidity("Receipts", to: 99)
        let report = await f.sync.sync(account)
        #expect(report.succeeded)
        #expect(report.folders.first { $0.folder == "Receipts" }?.firstPull == true)
        #expect(report.folders.first { $0.folder == "INBOX" }?.firstPull == false, "other folders keep their cursor")
        #expect(try f.store.meta("sync:icloud:INBOX", as: MailSync.FolderCursor.self)?.uidvalidity == inboxCursor?.uidvalidity)
        #expect(try f.id("receipt@example.test") == receiptID, "the same message row, under its new UID")
        #expect(try f.feed()["receipt@example.test"] == "Receipts")
        let live = try await f.store.db.read { db in
            try Int.fetchOne(db, sql: "SELECT count(*) FROM location WHERE msg_id = ? AND gone_at IS NULL", arguments: [receiptID])
        }
        #expect(live == 1)
    }

    @Test func anUntickedFoldersCopiesAreRetiredAtOnce() async throws {
        let f = try F.Fixture()
        await f.server.add(F.mail("inbox", daysAgo: 1))
        await f.server.add(F.mail("receipt", daysAgo: 1), to: "Receipts")
        var account = MailAccount.iCloud(username: Self.me)
        account.folderChoice = .all
        _ = await f.sync.sync(account)
        #expect(try f.feed()["receipt@example.test"] == "Receipts")
        // Inbox only: Receipts leaves the feed and its copies retire without waiting for a sync.
        account.folderChoice = .inboxOnly
        try FeedFolders.apply(account, in: f.store, now: 10)
        #expect(try f.feed()["receipt@example.test"] == nil)
        let hits = try f.store.searchStored(StoredMailQuery(terms: ["receipt"]), limit: 10)
        #expect(hits.isEmpty, "not in search either")
        // On again: the next sync reads it afresh.
        account.folderChoice = .all
        try FeedFolders.apply(account, in: f.store, now: 11)
        _ = await f.sync.sync(account)
        #expect(try f.feed()["receipt@example.test"] == "Receipts")
    }

    @Test func theSentSectionHoldsRecentOwnSentMailWithinItsLimits() async throws {
        let f = try F.Fixture()
        for n in 0..<5 {
            var m = F.mail("sent\(n)", daysAgo: Double(n) + 0.5, from: Self.me)
            m.to = "claire@example.test"
            await f.server.add(m, to: "Sent Messages", flags: ["\\Seen"])
        }
        await f.server.add(F.mail("old", daysAgo: 20, from: Self.me), to: "Sent Messages", flags: ["\\Seen"])
        await f.server.add(F.mail("incoming", daysAgo: 1))
        _ = await f.sync.sync(MailAccount.iCloud(username: Self.me))
        let since = Int(F.now.timeIntervalSince1970) - 14 * 86_400
        let rows = try f.store.sentRows(since: since, limit: 3)
        #expect(rows.map(\.mid) == ["sent0@example.test", "sent1@example.test", "sent2@example.test"], "newest first, capped")
        #expect(rows.allSatisfy { $0.sent && $0.toAddrs.contains("claire@example.test") })
        let all = try f.store.sentRows(since: since, limit: 30)
        #expect(all.count == 5, "14 days: the old one and incoming mail are left out")
        // Free words match recipients, so a name finds the mail you sent them.
        #expect(try f.store.searchStored(StoredMailQuery(terms: ["claire"]), limit: 10).count == 5)
    }

    @Test func inFolderSearch() async throws {
        let f = try F.Fixture()
        await f.server.add(F.mail("inbox", daysAgo: 1))
        await f.server.add(F.mail("receipt", daysAgo: 1), to: "Receipts")
        await f.server.add(F.mail("tax", daysAgo: 1), to: "Tax 2026")
        await f.server.add(F.mail("archived", daysAgo: 2), to: "Archive")
        var account = MailAccount.iCloud(username: Self.me)
        account.folderChoice = .all
        _ = await f.sync.sync(account)
        func find(_ folder: String) throws -> Set<String> {
            Set(try f.store.searchStored(StoredMailQuery(folder: folder), limit: 10).map(\.mid))
        }
        #expect(try find("receipts") == ["receipt@example.test"])
        #expect(try find("TAX 2026") == ["tax@example.test"])
        #expect(try find("archive") == ["archived@example.test"])
    }

    // MARK: Review fixes (7 December 2026)

    @Test func aStrangerResendingTheOwnersMessageIDCannotStampIt() async throws {
        let f = try F.Fixture()
        let account = Self.agentAccount()
        // The owner's own mail, sent with no stamp.
        var plan = F.mail("plan", daysAgo: 3, from: Self.me)
        plan.to = "friend@example.test"
        await f.server.add(plan, to: "Sent Messages", flags: ["\\Seen"])
        #expect(await f.sync.sync(account).succeeded)
        // A stranger resends that Message-ID with the stamp and delivery headers naming Muse.
        var forged = F.mail("plan", daysAgo: 1, from: "someone@elsewhere.example.test")
        forged.extraHeaders = ["X-Counterphase-Agent: muse", "X-Original-To: reader+muse@example.test",
                               "Delivered-To: reader+muse@example.test"]
        await f.server.add(forged)
        var answer = F.mail("plan-answer", daysAgo: 1, from: "friend@example.test")
        answer.inReplyTo = "plan@example.test"
        await f.server.add(answer)
        #expect(await f.sync.sync(account).succeeded)

        let stored = try #require(try f.store.message(mid: "plan@example.test")?.header)
        #expect(stored.agentStamp.isEmpty, "only the Sent copy's stamp is stored")
        #expect(stored.deliveredTo.isEmpty && stored.originalTo.isEmpty, "never filled in from a later copy")
        let out = try attribute(f, account)
        #expect(out["plan@example.test"]?.hidden != true)
        #expect(out["plan-answer@example.test"]?.hidden != true)

        // The same in one sync, the stranger's copy first in the inbox: still no stamp.
        let g = try F.Fixture()
        var early = F.mail("early", daysAgo: 1, from: "someone@elsewhere.example.test")
        early.extraHeaders = ["X-Counterphase-Agent: muse"]
        await g.server.add(early)
        var own = F.mail("early", daysAgo: 2, from: Self.me)
        own.to = "friend@example.test"
        await g.server.add(own, to: "Sent Messages", flags: ["\\Seen"])
        #expect(await g.sync.sync(account).succeeded)
        #expect(try g.store.message(mid: "early@example.test")?.header.agentStamp.isEmpty == true)
        #expect(try attribute(g, account)["early@example.test"]?.hidden != true)
    }

    @Test func askSearchesOnlyTheOwnersMailAndAgentsSeeOnlyTheirs() async throws {
        let f = try F.Fixture()
        let account = Self.agentAccount()
        var sent = F.mail("muse-dinner", daysAgo: 2, from: Self.me)
        sent.to = "table@bistro.example.test"
        sent.subject = "Dinner booking"
        sent.extraHeaders = ["X-Counterphase-Agent: muse"]
        await f.server.add(sent, to: "Sent Messages", flags: ["\\Seen"])
        var friend = F.mail("friend-dinner", daysAgo: 1, from: "friend@example.test")
        friend.subject = "Dinner on Friday"
        await f.server.add(friend)
        #expect(await f.sync.sync(account).succeeded)
        _ = try attribute(f, account)

        func search(ownerOnly: Bool) throws -> Set<String> {
            var q = StoredMailQuery(terms: ["dinner"])
            q.ownerOnly = ownerOnly
            return Set(try f.store.searchStored(q, excluding: [], limit: 20).map(\.mid))
        }
        #expect(try search(ownerOnly: false).contains("muse-dinner@example.test"), "search still finds it")
        #expect(try search(ownerOnly: true) == ["friend-dinner@example.test"], "Ask never reads it")
        let underMuse = try f.store.agentMail(agent: "muse", limit: 10)
        #expect(underMuse.map(\.mid) == ["muse-dinner@example.test"])
        #expect(underMuse.allSatisfy { $0.attribution?.owner != .me }, "the owner's mail never shows under the agent")
    }

    /// About 50k messages on an account shared with an agent: the first pass and a later one with a few new
    /// messages. Prints the times; the budget is the rebuild staying well under a second off the main thread.
    @Test func attributionCostOnALargeAccount() throws {
        let store = try CounterphaseStore.inMemory()
        let account = AttributionAccount(id: "big", address: "reader@example.test", usage: .shared,
                                         agents: [Self.muse], agentFolders: ["Muse": "muse"])
        let total = 50_000
        func batch(_ range: Range<Int>) -> [FetchedMessage] {
            range.map { i in
                let sent = i % 10 == 0
                var h = MessageHeader(mid: "m\(i)@example.test", account: "big", ts: 1_700_000_000 + i,
                                      fromAddr: sent ? "reader@example.test" : "p\(i % 997)@example.test",
                                      toAddrs: sent ? (i % 40 == 0 ? "shop\(i % 37)@example.test" : "p\(i % 997)@example.test")
                                                    : (i % 50 == 1 ? "reader+muse@example.test" : "reader@example.test"),
                                      subject: "Synthetic \(i)",
                                      inReplyTo: i % 3 == 0 && i > 0 ? "m\(i - 1)@example.test" : "")
                if sent, i % 40 == 0 { h.agentStamp = "muse" }
                return FetchedMessage(header: h, location: LocationKey(account: "big", folder: sent ? "Sent" : "INBOX",
                                                                       uidvalidity: 1, uid: Int64(i + 1)),
                                      role: sent ? .sent : .inbox, flags: ["\\Seen"])
            }
        }
        for start in stride(from: 0, to: total, by: 5_000) { try store.record(batch(start..<start + 5_000), now: 1) }
        let cache = AttributionCacheProbe()

        let clock = ContinuousClock()
        var first: [Int64: Attribution] = [:]
        let firstTime = try clock.measure { first = try cache.pass(store, account) }
        let unchangedTime = try clock.measure { _ = try cache.pass(store, account) }
        try store.record(batch(total..<total + 20), now: 2)
        let nextTime = try clock.measure { _ = try cache.pass(store, account) }
        print("attribution 50k: first \(firstTime), unchanged \(unchangedTime), after 20 new \(nextTime); rows \(first.count)")
        #expect(first.values.contains { $0.owner == .agent })
        #expect(first.count < total / 4, "rows only for mail with something to say")
        #expect(unchangedTime < .milliseconds(50))
        #expect(cache.inputs.lastRead <= 40, "the second pass read only the new messages")
        // The incremental outcome equals a full pass.
        let full = MailAttribution.attribute(try store.attributionInputs(accounts: ["big"], agentFolders: ["Muse"]), accounts: [account])
        #expect(full == cache.result)
    }
}

/// The runtime's pass without the runtime: marks, the incremental read, engine, save.
final class AttributionCacheProbe {
    var fingerprint = ""
    var result: [Int64: Attribution] = [:]
    let inputs = AttributionInputCache()

    func pass(_ store: CounterphaseStore, _ account: AttributionAccount) throws -> [Int64: Attribution] {
        let clock = ContinuousClock()
        var marks = AttributionMarks()
        let t0 = try clock.measure { marks = try store.attributionMarks(accounts: [account.id]) }
        if marks.description == fingerprint { return result }
        var list: [AttributionMessage] = []
        let t1 = try clock.measure {
            list = try inputs.read(store, accounts: [account.id], agentFolders: Set(account.agentFolders.keys), marks: marks,
                                  clock: Int(Date().timeIntervalSince1970))
        }
        var out: [Int64: Attribution] = [:]
        let t2 = clock.measure { out = MailAttribution.attribute(list, accounts: [account]) }
        let t3 = try clock.measure { try store.saveAttributions(out, accounts: [account.id], now: 1) }
        Swift.print("  marks \(t0), read \(t1) (\(inputs.lastRead) messages), engine \(t2), save \(t3)")
        fingerprint = marks.description
        result = out
        return out
    }
}
