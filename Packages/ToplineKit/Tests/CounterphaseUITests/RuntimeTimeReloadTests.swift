import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Synchronization
import Testing
@testable import CounterphaseUI

@MainActor @Suite struct RuntimeTimeReloadTests {
    @Test func expiryReloadsWithoutSyncAndRearmsForMidnight() async throws {
        let store = try CounterphaseStore.inMemory()
        let start = MailFixtures.now
        let clock = Mutex(start)
        let (wake, signal) = AsyncStream<Void>.makeStream()
        let runtime = try lifecycleRuntime(store, now: { clock.withLock { $0 } })
        runtime.waitForTimeReload = { delay in
            if delay > .seconds(3) {
                try await Task.sleep(for: delay)
                return
            }
            var pending = wake.makeAsyncIterator()
            _ = await pending.next()
        }
        defer {
            signal.finish()
            runtime.stop()
        }
        try await store.db.write { db in
            try seedStoredMail(db, 781, subject: "Synthetic snoozed mail", daysAgo: 0, folder: "INBOX", role: "inbox", account: "icloud")
            try db.execute(sql: """
                INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                VALUES (781, 'other', 0, 'quiet', '{}', 0, '', 0)
                """)
        }
        await runtime.start()
        await runtime.waitUntilIdle()
        let stamp = runtime.nowStamp
        let until = stamp + 3
        let expiry = Date(timeIntervalSince1970: TimeInterval(until))
        try store.setSnooze(kind: "mail", key: "781", until: until, now: stamp)
        try store.setSnooze(kind: "reminder", key: "tomorrow", until: stamp + 2 * 86_400, now: stamp)
        await runtime.reload()
        #expect(runtime.timeReloadDeadline == expiry)
        #expect(runtime.shell.mail.storeItems.first { $0.id == 781 }?.later == until)
        let count = runtime.reloadCount
        let pending = try #require(runtime.timeReload)
        clock.withLock { $0 = expiry }
        signal.yield()
        await pending.value
        await runtime.waitUntilIdle()
        #expect(runtime.reloadCount == count + 1)
        let mail = try #require(runtime.shell.mail.storeItems.first { $0.id == 781 })
        #expect(mail.later == nil)
        #expect(runtime.timeReloadDeadline == MailFixtures.clock.calendar.dateInterval(of: .day, for: start)?.end)
        runtime.stop()
        #expect(runtime.timeReloadDeadline == nil)
    }
}
