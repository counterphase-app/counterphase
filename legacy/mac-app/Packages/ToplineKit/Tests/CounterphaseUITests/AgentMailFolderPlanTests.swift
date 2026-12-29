// Which copies of agent exchanges move into the Counterphase folder, and which are deleted (AgentMailFolder.swift), on
// an iCloud-like account and a Gmail one at once. Only mail attributed to an agent as an exchange moves; the owner's
// mail never does; deletion happens only when switched on, only for agent mail in that folder. Synthetic data only.

import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@Suite struct AgentMailFolderPlanTests {
    static let now = 1_800_000_000

    struct Copy { var account: String; var folder: String; var role: FolderRole; var uid: Int64; var labels: [String] = [] }

    func put(_ store: CounterphaseStore, mid: String, subject: String, daysAgo: Int = 0, _ copies: [Copy]) throws -> Int64 {
        let ts = Self.now - daysAgo * 86_400
        for c in copies {
            let header = MessageHeader(mid: mid, account: copies[0].account, ts: ts, fromName: "Synthetic", fromAddr: "someone@example.test",
                                       toAddrs: "reader@example.test", subject: subject, inReplyTo: "", snippet: "A synthetic line.",
                                       replyLine: "A synthetic line.")
            try store.record([FetchedMessage(header: header, location: LocationKey(account: c.account, folder: c.folder, uidvalidity: 7, uid: c.uid),
                                             role: c.role, flags: ["\\Seen"], labels: c.labels)], now: ts)
        }
        return try #require(try store.message(mid: mid)?.id)
    }

    /// iCloud receives the updates and sends the owner's messages; Gmail is the agent's mailbox, also synced.
    func fixture() throws -> (CounterphaseStore, [String: Int64]) {
        let store = try CounterphaseStore.inMemory()
        var id: [String: Int64] = [:]
        id["update"] = try put(store, mid: "u1@agents.example", subject: "[Counterphase] Booked", [Copy(account: "icloud", folder: "INBOX", role: .inbox, uid: 1)])
        id["send"] = try put(store, mid: "s1@example.test", subject: "[Counterphase] Book a table", [
            Copy(account: "icloud", folder: "Sent Messages", role: .sent, uid: 1),
            Copy(account: "gmail", folder: "INBOX", role: .inbox, uid: 1),
            Copy(account: "gmail", folder: "[Gmail]/All Mail", role: .all, uid: 1, labels: ["\\Inbox"]),
        ])
        id["reply"] = try put(store, mid: "r1@agents.example", subject: "Re: [Counterphase] Book a table", [
            Copy(account: "icloud", folder: "INBOX", role: .inbox, uid: 2),
            Copy(account: "gmail", folder: "[Gmail]/Sent Mail", role: .sent, uid: 1),
            Copy(account: "gmail", folder: "[Gmail]/All Mail", role: .all, uid: 2),
        ])
        id["mine"] = try put(store, mid: "o1@example.test", subject: "Dinner on Friday?", [Copy(account: "icloud", folder: "INBOX", role: .inbox, uid: 3)])
        id["agentOther"] = try put(store, mid: "a1@agents.example", subject: "Table for two", [Copy(account: "gmail", folder: "INBOX", role: .inbox, uid: 3)])
        id["corrected"] = try put(store, mid: "c1@agents.example", subject: "[Counterphase] Note", [Copy(account: "icloud", folder: "INBOX", role: .inbox, uid: 4)])
        id["stamped"] = try put(store, mid: "st@example.test", subject: "Your booking", [Copy(account: "gmail", folder: "INBOX", role: .inbox, uid: 4)])
        _ = try store.saveAttributions([
            id["update"]!: Attribution(owner: .agent, agent: "muse", source: .update),
            id["send"]!: Attribution(owner: .agent, agent: "muse", source: .toAgent),
            id["reply"]!: Attribution(owner: .agent, agent: "muse", source: .thread),
            id["agentOther"]!: Attribution(owner: .agent, agent: "muse", source: .thread),
            id["corrected"]!: Attribution(owner: .me, source: .manual),
            id["stamped"]!: Attribution(owner: .agent, agent: "muse", source: .stamp),
        ], accounts: ["icloud", "gmail"], now: Self.now)
        return (store, id)
    }

    @Test func exchangesMoveOnBothAccountsAndNothingOfTheOwnersDoes() throws {
        let (store, id) = try fixture()
        // The intake filed the update and once read the corrected message as one: the owner's word wins.
        let copies = try store.agentExchangeCopies(extra: [id["update"]!, id["corrected"]!])
        let plan = AgentMailPlan.toFile(copies, gmail: ["gmail"])
        let got = Set(plan.map { "\($0.msgID)|\($0.key.account)|\($0.key.folder)" })
        #expect(got == [
            "\(id["update"]!)|icloud|INBOX",
            "\(id["send"]!)|icloud|Sent Messages",
            "\(id["send"]!)|gmail|[Gmail]/All Mail",
            "\(id["reply"]!)|icloud|INBOX",
            "\(id["reply"]!)|gmail|[Gmail]/All Mail",
        ])
        for owners in ["mine", "agentOther", "corrected", "stamped"] {
            #expect(!plan.contains { $0.msgID == id[owners]! }, "\(owners) stays where it is")
        }
    }

    @Test func alreadyFiledCopiesAreLeftAlone() throws {
        let store = try CounterphaseStore.inMemory()
        let a = try put(store, mid: "u1@agents.example", subject: "[Counterphase] Done", [Copy(account: "icloud", folder: AgentMailbox.name, role: .archive, uid: 1)])
        let b = try put(store, mid: "u2@agents.example", subject: "[Counterphase] Done", [
            Copy(account: "gmail", folder: "[Gmail]/All Mail", role: .all, uid: 1, labels: [AgentMailbox.name]),
        ])
        _ = try store.saveAttributions([a: Attribution(owner: .agent, agent: "muse", source: .update),
                                        b: Attribution(owner: .agent, agent: "muse", source: .update)], accounts: ["icloud", "gmail"], now: Self.now)
        #expect(AgentMailPlan.toFile(try store.agentExchangeCopies(), gmail: ["gmail"]).isEmpty)
    }

    @Test func deletionOnlyWhenSwitchedOnOnlyAgentMailOnlyOld() throws {
        let store = try CounterphaseStore.inMemory()
        let old = try put(store, mid: "old@agents.example", subject: "[Counterphase] Old", daysAgo: 31,
                          [Copy(account: "icloud", folder: AgentMailbox.name, role: .archive, uid: 1)])
        let fresh = try put(store, mid: "new@agents.example", subject: "[Counterphase] New", daysAgo: 2,
                            [Copy(account: "icloud", folder: AgentMailbox.name, role: .archive, uid: 2)])
        let gmailOld = try put(store, mid: "g@agents.example", subject: "[Counterphase] Old", daysAgo: 40,
                               [Copy(account: "gmail", folder: "[Gmail]/All Mail", role: .all, uid: 1, labels: [AgentMailbox.name])])
        // The owner's own old mail that happens to sit in the folder (moved by hand) is never touched.
        let mine = try put(store, mid: "mine@example.test", subject: "Kept by hand", daysAgo: 90,
                           [Copy(account: "icloud", folder: AgentMailbox.name, role: .archive, uid: 3)])
        let archived = try put(store, mid: "arch@agents.example", subject: "[Counterphase] Archived", daysAgo: 60,
                               [Copy(account: "icloud", folder: "Archive", role: .archive, uid: 1)])
        _ = try store.saveAttributions([old: Attribution(owner: .agent, agent: "muse", source: .update),
                                        fresh: Attribution(owner: .agent, agent: "muse", source: .update),
                                        gmailOld: Attribution(owner: .agent, agent: "muse", source: .update),
                                        archived: Attribution(owner: .agent, agent: "muse", source: .update)],
                                       accounts: ["icloud", "gmail"], now: Self.now)
        let copies = try store.agentExchangeCopies()
        #expect(!copies.contains { $0.msgID == mine })
        #expect(AgentMailPlan.toDelete(copies, gmail: ["gmail"], deletesOld: false, now: Self.now).isEmpty, "off by default")
        #expect(AgentMailPlan.toDelete(copies, gmail: ["gmail"], deletesOld: true, now: Self.now).map(\.msgID) == [old])

        #expect(!AgentMailKeep.deletesOld(store))
        try AgentMailKeep.setDeletesOld(true, store)
        #expect(AgentMailKeep.deletesOld(store))
    }

    @Test func theSetUpTextAsksAgentsToFileTheirSideToo() {
        #expect(AgentMailSetup.filingLine.contains("'Counterphase' label or folder"))
        #expect(AgentMailSetup.filingLine.contains("skip the inbox"))
        #expect(AgentMailSetup.filingLine.hasPrefix("If you can,"), "optional: Counterphase files the copies on accounts it is connected to")
    }

    @Test func aGmailCopyBackInTheInboxIsFiledAgain() {
        let key = LocationKey(account: "gmail", folder: "[Gmail]/All Mail", uidvalidity: 1, uid: 4)
        let back = AgentMailCopy(msgID: 4, key: key, role: .all, labels: ["\\Inbox", AgentMailbox.name], ts: 0)
        let done = AgentMailCopy(msgID: 5, key: LocationKey(account: "gmail", folder: "[Gmail]/All Mail", uidvalidity: 1, uid: 5),
                                 role: .all, labels: [AgentMailbox.name], ts: 0)
        #expect(AgentMailPlan.toFile([back, done], gmail: ["gmail"]).map(\.msgID) == [4],
                "labelled but in the inbox again: the Inbox label goes again; labelled and out: left")
    }
}
