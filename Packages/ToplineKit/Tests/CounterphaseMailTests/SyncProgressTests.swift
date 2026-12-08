// A running sync says when feed mail is in the store (MailSyncProgress), batch by batch, before the bodies and the
// other folders are read. Synthetic data on the in-process server.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
import ToplineCore
@testable import CounterphaseMail

@Suite struct SyncProgressTests {
    /// What each call saw: the progress, and the store at that moment.
    final class Seen: @unchecked Sendable {
        struct Entry: Equatable { var progress: MailSyncProgress; var messages: Int; var bodies: Int }
        private let lock = NSLock()
        private var all: [Entry] = []
        var entries: [Entry] { lock.withLock { all } }
        func add(_ e: Entry) { lock.withLock { all.append(e) } }
    }

    static func sync(_ store: CounterphaseStore, _ server: FakeIMAPServer, headerBatch: Int = 2) -> MailSync {
        var options = MailSync.Options()
        options.headerBatch = headerBatch
        return MailSync(store: store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password"]), options: options,
                        clock: { MailSyncTests.now }) { _ in await server.connection() }
    }

    @Test func aFirstPullAnnouncesEachInboxBatchBeforeAnyBodyIsRead() async throws {
        let server = FakeIMAPServer()
        for n in 1...5 { await server.add(MailSyncTests.mail(n, daysAgo: Double(n))) }
        let store = try CounterphaseStore.inMemory()
        let seen = Seen()
        let report = await Self.sync(store, server).sync(MailSyncTests.account) { p in
            seen.add(.init(progress: p, messages: (try? store.messageCount()) ?? -1, bodies: (try? store.bodyIDs().count) ?? -1))
        }
        #expect(report.succeeded)
        let entries = seen.entries
        #expect(entries.map(\.progress.recorded) == [2, 4, 5], "one call per batch of headers")
        #expect(entries.allSatisfy { $0.progress.firstPull && $0.progress.total == 5 && $0.progress.folder == "INBOX"
                                     && $0.progress.account == "icloud" })
        #expect(entries.map(\.messages) == [2, 4, 5], "the batch is in the store when it is announced")
        #expect(entries.allSatisfy { $0.bodies == 0 }, "headers show first; bodies follow")
        #expect(try store.bodyIDs().count == 5)
    }

    @Test func aLaterSyncAnnouncesOnlyNewMailAndNotAFirstPull() async throws {
        let server = FakeIMAPServer()
        for n in 1...3 { await server.add(MailSyncTests.mail(n, daysAgo: Double(n))) }
        let store = try CounterphaseStore.inMemory()
        _ = await Self.sync(store, server).sync(MailSyncTests.account)

        let quiet = Seen()
        _ = await Self.sync(store, server).sync(MailSyncTests.account) { quiet.add(.init(progress: $0, messages: 0, bodies: 0)) }
        #expect(quiet.entries.isEmpty, "nothing new, nothing announced")

        await server.add(MailSyncTests.mail(4, daysAgo: 0.5))
        let seen = Seen()
        _ = await Self.sync(store, server).sync(MailSyncTests.account) { seen.add(.init(progress: $0, messages: 0, bodies: 0)) }
        #expect(seen.entries.map(\.progress) == [MailSyncProgress(account: "icloud", folder: "INBOX", firstPull: false, recorded: 1, total: 1)])
    }
}
