// Removing an account takes its mail off every screen (5 December 2026): this Mac's record of the account's copies is
// retired, so Mail, the Brief, Spending and Search stop finding it; the other account's mail is untouched; the server
// is never contacted (the test writer throws on any connection); adding the account again brings the mail back.
// Synthetic fixtures only; nothing is printed.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseMail
@testable import CounterphaseUI

private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

@MainActor @Suite struct AccountRemovalMailTests {
    static let icloud = MailAccount.iCloud(username: "reader@example.test", id: "icloud")
    static let gmail = MailAccount.gmail(username: "reader.work@example.org", id: "gmail")

    /// Two accounts, each with one inbox mail; the Gmail account also has an archived order with its text.
    func seeded() async throws -> (CounterphaseRuntime, CounterphaseStore) {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try seedStoredMail(db, 81_001, subject: "Lunch on Thursday", daysAgo: 1, folder: "INBOX", role: "inbox",
                               from: "Sam Example", addr: "sam@example.com", snippet: "Are you free on Thursday?", account: "icloud")
            try seedStoredMail(db, 81_002, subject: "Quarterly figures", daysAgo: 1, folder: "INBOX", role: "inbox",
                               from: "Kim Example", addr: "kim@example.org", snippet: "The figures are attached.", account: "gmail")
            try seedStoredMail(db, 81_003, subject: "Your order ZZ-40404 is confirmed", daysAgo: 2, folder: "Archive", role: "archive",
                               snippet: "Thank you for your order.", account: "gmail")
            try db.execute(sql: """
                INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                VALUES (81003, 'receipt', 0.5, 'quiet', '{}', 0, '', ?)
                """, arguments: [stamp])
            try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (81003, 'Order total: £12.00', 1)")
            try db.execute(sql: "INSERT INTO feed_folder(account, folder) VALUES ('gmail', 'Projects')")
        }
        let runtime = try lifecycleRuntime(store)
        try MailAccounts.save([Self.icloud, Self.gmail], to: store)
        runtime.accountsChanged()
        await runtime.waitUntilIdle()
        return (runtime, store)
    }

    func live(_ store: CounterphaseStore, _ account: String) throws -> Int {
        try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM location WHERE account = ? AND gone_at IS NULL", arguments: [account]) ?? 0 }
    }

    @Test func removingAnAccountTakesItsMailOffEveryScreenAndLeavesTheOtherAlone() async throws {
        let (runtime, store) = try await seeded()
        let since = stamp - 30 * 86_400
        #expect(Set(try store.inboxLocations().keys) == [81_001, 81_002])
        #expect(try RuntimeStore(store).spendingOrders(since: since, cache: OrderAmountCache()).map(\.msgId) == [81_003])
        #expect(try store.searchStored(StoredMailQuery(terms: ["figures"]), limit: 5).map(\.id) == [81_002])

        try runtime.removeAccount("gmail", credentials: nil, deleter: nil)
        await runtime.waitUntilIdle()

        #expect(try live(store, "gmail") == 0)
        #expect(try live(store, "icloud") == 1, "the other account's mail is untouched")
        #expect(Set(try store.inboxLocations().keys) == [81_001])
        #expect(try RuntimeStore(store).spendingOrders(since: since, cache: OrderAmountCache()).isEmpty)
        #expect(try store.searchStored(StoredMailQuery(terms: ["figures"]), limit: 5).isEmpty)
        #expect(try store.searchStored(StoredMailQuery(terms: ["lunch"]), limit: 5).map(\.id) == [81_001])
        #expect(try store.feedFolders()["gmail"] == nil)
        #expect(!runtime.shell.mail.items.contains { $0.id == 81_002 || $0.id == 81_003 })
        #expect(!runtime.shell.extras.orders.contains { $0.msgId == 81_003 })
        // The rows other tables refer to stay; only where the copies were is forgotten.
        #expect(try store.message(id: 81_002) != nil)
    }

    @Test func mailLeftByAnAccountRemovedEarlierIsRetiredAtLaunchAndComesBackWhenItIsAddedAgain() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try seedStoredMail(db, 81_010, subject: "Lunch on Friday", daysAgo: 1, folder: "INBOX", role: "inbox", account: "icloud")
            try seedStoredMail(db, 81_011, subject: "Old account mail", daysAgo: 1, folder: "INBOX", role: "inbox", account: "gone")
        }
        let runtime = try lifecycleRuntime(store)       // only "icloud" is set up
        await runtime.start()
        await runtime.waitUntilIdle()
        #expect(Set(try store.inboxLocations().keys) == [81_010])
        runtime.stop()

        // The account is set up again and a sync records the same copy: it is live again.
        let header = try #require(try store.message(id: 81_011))
        try store.record([FetchedMessage(header: header, location: LocationKey(account: "gone", folder: "INBOX", uidvalidity: 1, uid: 81_011),
                                         role: .inbox, flags: [], labels: [])], now: stamp)
        #expect(Set(try store.inboxLocations().keys) == [81_010, 81_011])
    }

    @Test func nothingIsRetiredWhenEveryAccountIsStillSetUp() throws {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { db in try seedStoredMail(db, 81_020, subject: "Hello", folder: "INBOX", role: "inbox", account: "icloud") }
        #expect(try store.retireMail(exceptAccounts: ["icloud", "gmail"], now: stamp) == 0)
        #expect(try store.retireMail(exceptAccounts: ["gmail"], now: stamp) == 1)
        #expect(try store.retireMail(exceptAccounts: ["gmail"], now: stamp) == 0, "already retired copies are not written again")
    }
}
