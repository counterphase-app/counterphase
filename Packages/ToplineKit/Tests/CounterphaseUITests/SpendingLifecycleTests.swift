// Spending follows the mail it was read from (5 December 2026): an archived order stays, a deleted or trashed one
// leaves at once (not at the next sync), and an order whose body has not arrived yet is read again when it does.
// Synthetic fixtures only; nothing is printed.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseMail
@testable import CounterphaseUI

private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

private struct QuietSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
}
private struct NoServer: Error {}
private struct FixedCreds: MailCredentials {
    func password(for account: MailAccount) throws -> String? { "synthetic-app-password" }
}
private struct NoKeychain: AccountSaving {
    func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws {
        try MailAccounts.save([account], to: store)
    }
}

/// A runtime on an in-memory store with no server: what the lifecycle tests drive `settled` and `reload` on.
@MainActor func lifecycleRuntime(_ store: CounterphaseStore, now: @escaping @Sendable () -> Date = { MailFixtures.now }) throws -> CounterphaseRuntime {
    try MailAccounts.save([MailAccount.iCloud(username: "reader@example.test", id: "icloud")], to: store)
    let calendar = MailFixtures.clock.calendar
    let writer = MailboxWriter(store: store, credentials: FixedCreds(), clock: now,
                               timeZone: calendar.timeZone) { _ in throw NoServer() }
    let deps = RuntimeDependencies(
        store: store, sync: QuietSync(),
        mailActions: LiveMailActions(writer: writer, store: store, clock: now),
        reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: store,
                                   timeZone: calendar.timeZone, clock: now),
        events: EventsSource(store: InMemoryEventStore([], permission: .notDetermined),
                             timeZone: calendar.timeZone, clock: now),
        classifiers: { _ in ClassifierSet(primary: RulesClassifier(), shadow: nil, name: "rules") },
        summaries: { _ in nil },
        now: now, calendar: calendar, interval: .seconds(3600))
    return CounterphaseRuntime(deps, accountSaver: NoKeychain())
}

/// An order mail with a receipt decision; `body` nil leaves its text not yet fetched.
private func order(_ db: Database, _ id: Int64, number: String, folder: String = "INBOX", role: String = "inbox",
                   gone: Bool = false, body: String? = "Thank you for your order.\nOrder total: £24.50\n") throws {
    try db.execute(sql: """
        INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, snippet)
        VALUES (?, ?, 'icloud', ?, 'Acme Shop', 'orders@shop.example.com', ?, 'Thank you for your order.')
        """, arguments: [id, "order-\(id)@example.org", stamp - 3600, "Your order \(number) is confirmed"])
    try db.execute(sql: """
        INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, gone_at)
        VALUES (?, 'icloud', ?, ?, 1, ?, '\\Seen', '', ?)
        """, arguments: [id, folder, role, id, gone ? stamp : nil])
    try db.execute(sql: """
        INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
        VALUES (?, 'receipt', 0.5, 'quiet', '{}', 0, '', ?)
        """, arguments: [id, stamp])
    if let body { try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (?, ?, 1)", arguments: [id, body]) }
}

@MainActor @Suite struct SpendingLifecycleTests {
    let since = stamp - 30 * 86_400

    @Test func onlyMailWithALiveCopyOutsideTrashCounts() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try order(db, 71_001, number: "AC-10001")
            try order(db, 71_002, number: "AC-10002", folder: "Archive", role: "archive")
            try order(db, 71_003, number: "AC-10003", folder: "Deleted Messages", role: "trash")
            try order(db, 71_004, number: "AC-10004", gone: true)
        }
        let orders = try RuntimeStore(store).spendingOrders(since: since, cache: OrderAmountCache())
        #expect(Set(orders.map(\.msgId)) == [71_001, 71_002], "archived orders stay; trashed and deleted ones leave")
    }

    @Test func anOrderWhoseBodyHasNotArrivedIsReadAgainWhenItDoes() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in try order(db, 71_010, number: "AC-10010", body: nil) }
        let data = RuntimeStore(store), cache = OrderAmountCache()
        #expect(try data.spendingOrders(since: since, cache: cache).isEmpty)
        #expect(cache.get(71_010) == nil, "no amount is not remembered before the text was read")
        try await store.db.write { db in
            try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (71010, 'Order total: £24.50', 1)")
        }
        let orders = try data.spendingOrders(since: since, cache: cache)
        #expect(orders.map(\.msgId) == [71_010] && orders.first?.amount.minor == 2450)
        // Text that states no amount is remembered, so it is read once.
        try await store.db.write { db in try order(db, 71_011, number: "AC-10011", body: "Thank you. Your order is on its way.") }
        _ = try data.spendingOrders(since: since, cache: cache)
        #expect(cache.get(71_011) != nil)
    }

    /// The audit's case: an order is read, archived, its text pruned, and the app relaunched (a new cache). The amount
    /// was kept in the store when the text was first read, so the total is still there.
    @Test func anArchivedOrderKeepsItsAmountAfterItsTextIsPrunedAndARelaunch() async throws {
        let store = try CounterphaseStore.inMemory()
        let old = stamp - 25 * 86_400          // beyond the trackers' window, so pruning takes its text
        try await store.db.write { db in
            try order(db, 71_030, number: "AC-10030", body: "Thank you.\nOrder number: ZX-55555\nOrder total: £24.50\n")
            try order(db, 71_031, number: "AC-10031", body: "Thank you. Your order is on its way.")
            try db.execute(sql: "UPDATE message SET ts = ? WHERE id IN (71030, 71031)", arguments: [old])
            // Its order number is only in the text, not in the subject.
            try db.execute(sql: "UPDATE message SET subject = 'Your order is confirmed' WHERE id = 71030")
        }
        let data = RuntimeStore(store)
        #expect(try data.spendingOrders(since: since, cache: OrderAmountCache()).map(\.msgId) == [71_030])
        let kept = try store.orderAmounts(ids: [71_030, 71_031])
        #expect(kept[71_030]?.amount == OrderAmount(minor: 2450, currency: "GBP"))
        #expect(kept[71_031] != nil && kept[71_031]?.amount == nil, "text that states no amount is kept as such")

        try await store.db.write { db in
            try db.execute(sql: "UPDATE location SET folder = 'Archive', role = 'archive' WHERE msg_id IN (71030, 71031)")
        }
        #expect(try store.pruneBodies(now: stamp) == 2)
        let after = try data.spendingOrders(since: since, cache: OrderAmountCache())     // a new cache: a relaunch
        #expect(after.map(\.msgId) == [71_030] && after.first?.amount.minor == 2450)

        // A later mail for the same order (its number was only in the pruned text) is still the same order.
        try await store.db.write { db in
            try order(db, 71_032, number: "AC-10032", body: "Dispatched.\nOrder number: ZX-55555\nOrder total: £24.50\n")
            try db.execute(sql: "UPDATE message SET subject = 'Your order has been dispatched' WHERE id = 71032")
        }
        #expect(try data.spendingOrders(since: since, cache: OrderAmountCache()).map(\.msgId) == [71_030])
    }

    /// A mail that goes takes its stored amount with it, and a stored amount for a mail the store no longer has is
    /// not written.
    @Test func aStoredAmountFollowsItsMail() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in try order(db, 71_040, number: "AC-10040") }
        try store.saveOrderAmounts([StoredOrderAmount(msgID: 71_040, amount: OrderAmount(minor: 100, currency: "EUR")),
                                    StoredOrderAmount(msgID: 99_999, amount: nil)])
        #expect(try store.orderAmounts(ids: [71_040, 99_999]).keys.sorted() == [71_040])
        try await store.db.write { db in try db.execute(sql: "DELETE FROM message WHERE id = 71040") }
        #expect(try store.orderAmounts(ids: [71_040]).isEmpty)
    }

    @Test func aSingleDeleteLeavesSpendingWithoutAReload() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in try order(db, 71_020, number: "AC-10020", body: "Order total: £31.75") }
        let runtime = try lifecycleRuntime(store)
        if !runtime.shell.extras.shows(.spending) { runtime.shell.extras.setShown(.spending, true) }
        await runtime.reload()
        await runtime.waitUntilIdle()
        #expect(runtime.shell.extras.orders.map(\.msgId) == [71_020])
        let item = MailItem(id: 71_020, from: "Acme Shop", addr: "orders@shop.example.com", subject: "Your order AC-10020 is confirmed",
                            ts: stamp - 3600, matters: false, why: "", tier: .new)

        // Archived: the order stays.
        try await store.db.write { db in
            try db.execute(sql: "UPDATE location SET folder = 'Archive', role = 'archive' WHERE msg_id = 71020")
        }
        await runtime.settled(.archive, on: item)
        await runtime.waitUntilIdle()
        #expect(runtime.shell.extras.orders.map(\.msgId) == [71_020])

        // Deleted: it leaves now.
        try await store.db.write { db in
            try db.execute(sql: "UPDATE location SET folder = 'Deleted Messages', role = 'trash' WHERE msg_id = 71020")
        }
        await runtime.settled(.delete, on: item)
        await runtime.waitUntilIdle()
        #expect(runtime.shell.extras.orders.isEmpty)
    }
}
