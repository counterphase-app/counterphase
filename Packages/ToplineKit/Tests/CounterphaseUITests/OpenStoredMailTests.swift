// Opening stored mail from anywhere (5 December 2026): a Spending order, an Ask citation and an agent's reply all open
// through `ShellModel.openMail`, which falls back to the store for mail no longer in the list and opens it beyond the
// list, like a search result. Synthetic fixtures only; nothing is printed.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

/// One stored message with a live copy in `folder` (nil: no copy left on the server).
func seedStoredMail(_ db: Database, _ id: Int64, subject: String, daysAgo: Int = 9, folder: String? = "Archive",
                    role: String = "archive", from: String = "Order Desk", addr: String = "orders@shop.example.com",
                    snippet: String = "", gone: Bool = false, account: String = "acct") throws {
    try db.execute(sql: """
        INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, snippet) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, arguments: [id, "m\(id)@example.org", account, stamp - daysAgo * 86_400, from, addr, subject, snippet])
    if let folder {
        try db.execute(sql: """
            INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, gone_at)
            VALUES (?, ?, ?, ?, 1, ?, '\\Seen', '', ?)
            """, arguments: [id, account, folder, role, id, gone ? stamp : nil])
    }
}

@MainActor @Suite struct OpenStoredMailTests {
    func shell() async throws -> (ShellModel, CounterphaseStore) {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in try seedStoredMail(db, 9040, subject: "Your order 7731 is confirmed") }
        let shell = ShellModel(tab: .brief, mail: MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(),
                                                                clock: MailFixtures.clock))
        shell.mail.searchIndex = StoreMailSearchIndex(store: store)
        return (shell, store)
    }

    @Test func anArchivedMailOpensByIDAndThenRuns() async throws {
        let (shell, _) = try await shell()
        var opened: MailItem?
        shell.openMail(id: 9040) { opened = $0 }
        await shell.openMailTask?.value
        #expect(shell.tab == .mail)
        #expect(shell.mail.openItem?.id == 9040)
        #expect(shell.mail.openItem?.inbox == false)
        #expect(opened?.id == 9040, "the caller hears once the stored mail is open")
        // The completion can start a reply at once: the box and its buttons find the mail.
        shell.mail.closeReader()
        shell.openMail(id: 9040) { shell.mail.startReply($0) }
        await shell.openMailTask?.value
        #expect(shell.mail.compose?.itemID == 9040 && shell.mail.composeItem(9040) != nil)
    }

    @Test func mailInTheListOpensAtOnce() async throws {
        let (shell, _) = try await shell()
        var opened: Int64?
        shell.openMail(id: 1) { opened = $0.id }
        #expect(shell.mail.openItem?.id == 1 && opened == 1 && shell.openMailTask == nil)
    }

    @Test func anAskCitationAndAnAgentKeyOpenArchivedMail() async throws {
        let (shell, _) = try await shell()
        shell.openAskItem(AskItem(id: MailAsk.itemID(9040), area: .mail, source: "Order Desk", title: "Your order 7731 is confirmed",
                                  detail: "", published: MailFixtures.now))
        await shell.openMailTask?.value
        #expect(shell.tab == .mail && shell.mail.openItem?.id == 9040)

        shell.mail.closeReader()
        shell.select(.agents)
        shell.openItem(key: "m9040@example.org")          // an agent's answer names its mail by Message-ID
        await shell.openMailTask?.value
        #expect(shell.tab == .mail && shell.mail.openItem?.id == 9040)

        shell.mail.closeReader()
        shell.openItem(key: "mail:9040")
        await shell.openMailTask?.value
        #expect(shell.mail.openItem?.id == 9040)
    }

    @Test func aMailTheStoreNoLongerHasSaysSo() async throws {
        let (shell, _) = try await shell()
        shell.openMail(id: 4040)
        await shell.openMailTask?.value
        #expect(shell.mail.openItem == nil && shell.mail.status == "That mail is no longer on this Mac")
        shell.select(.agents)
        shell.mail.status = ""
        shell.openItem(key: "unknown@example.org")
        await shell.openMailTask?.value
        #expect(shell.tab == .agents && shell.mail.status.isEmpty, "an unknown key does nothing: not every key is a mail")
    }

    @Test func theStoreFindsAMessageByItsMessageID() async throws {
        let (_, store) = try await shell()
        let hit = try #require(try store.storedHit(mid: "m9040@example.org"))
        #expect(hit.id == 9040 && !hit.inInbox && hit.role == .archive)
        #expect(try store.storedHit(mid: "") == nil && store.storedHit(mid: "nobody@example.org") == nil)
    }
}
