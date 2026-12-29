// A first pull that stops half way (the app quits, the Mac sleeps, the connection drops) and the next launch's sync.
// What arrived is kept, nothing is read twice, and the folder ends complete. Synthetic data on the in-process server.

import CounterphaseCore
import CounterphaseStore
import Foundation
import NIOCore
import Testing
import ToplineCore
@testable import CounterphaseMail
import ToplineSources

@Suite struct InterruptedSyncTests {
    /// Loses the connection when the Nth UID FETCH is written.
    final class Budget: @unchecked Sendable {
        private let lock = NSLock()
        private var left: Int
        init(_ fetches: Int) { left = fetches }
        /// True once the budget is spent.
        func spend() -> Bool { lock.withLock { left -= 1; return left < 0 } }
    }

    struct DroppingWire: MailWire {
        let inner: any MailWire
        let budget: Budget

        func read() async throws -> ByteBuffer { try await inner.read() }
        func close() async { await inner.close() }
        func write(_ bytes: ByteBuffer) async throws {
            if String(buffer: bytes).contains(" UID FETCH "), budget.spend() {
                await inner.close()
                throw SourceError.transient("The connection to the mail service closed or timed out.")
            }
            try await inner.write(bytes)
        }
    }

    static func sync(_ store: CounterphaseStore, _ server: FakeIMAPServer, dropAfterFetches: Int? = nil) -> MailSync {
        var options = MailSync.Options()
        options.headerBatch = 2
        let budget = dropAfterFetches.map(Budget.init)
        return MailSync(store: store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password"]), options: options,
                        clock: { MailSyncTests.now }) { _ in
            let wire = await server.connection()
            return budget.map { DroppingWire(inner: wire, budget: $0) } ?? wire
        }
    }

    /// The UID sets of the header fetches, in order.
    static func headerFetches(_ commands: [String]) -> [String] {
        commands.filter { $0.hasPrefix("UID FETCH ") && $0.contains("HEADER.FIELDS") }.map { String($0.split(separator: " ")[2]) }
    }

    @Test func aFirstPullCutShortKeepsWhatArrivedAndTheNextSyncFinishesIt() async throws {
        let server = FakeIMAPServer()
        for n in 1...7 { await server.add(MailSyncTests.mail(n, daysAgo: Double(n))) }      // UIDs 1…7, all in the window
        let store = try CounterphaseStore.inMemory()
        let account = MailSyncTests.account
        let inbox = try #require(account.folder(.inbox))

        // The first batch of headers (two fetches: headers, then their snippets) lands; the second batch never does.
        let cut = await Self.sync(store, server, dropAfterFetches: 2).sync(account)
        #expect(!cut.succeeded)
        #expect(try store.messageCount() == 2, "the batch that arrived is recorded")
        #expect(try store.meta(MailSync.cursorKey(account, inbox), as: MailSync.FolderCursor.self) == nil,
                "a folder that did not finish has no cursor, so it still counts as a first pull")
        #expect(try store.bodyIDs().isEmpty)
        let before = await server.commands.count

        // A new launch: a new MailSync on the same store, a healthy connection.
        let report = await Self.sync(store, server).sync(account)
        #expect(report.succeeded && report.faults.isEmpty)
        let run = try #require(report.folders.first { $0.folder == "INBOX" })
        #expect(run.firstPull && run.inWindow == 7 && run.newMessages == 5 && run.bodies == 7)
        #expect(try store.messageCount() == 7, "no message twice")
        #expect(try store.inboxRows().count == 7 && store.inboxRows().allSatisfy(\.hasBody))
        // Only the five that were missing are asked for again, newest first.
        let again = Self.headerFetches(Array(await server.commands.dropFirst(before)))
        #expect(again == ["5,4", "3,2", "1"])
        #expect(await server.unseen().count == 7, "nothing was marked read on the way")
        MailSyncTests.expectSilent(await server.commands)
    }

    @Test func aSyncThatLosesItsConnectionDuringBodiesKeepsHeadersAndFetchesTheBodiesNextTime() async throws {
        let server = FakeIMAPServer()
        for n in 1...3 { await server.add(MailSyncTests.mail(n, daysAgo: Double(n))) }
        let store = try CounterphaseStore.inMemory()
        let account = MailSyncTests.account

        // Headers and snippets for three mails take four fetches (two batches); the body fetches after that fail.
        let cut = await Self.sync(store, server, dropAfterFetches: 4).sync(account)
        #expect(try store.messageCount() == 3)
        #expect(try store.bodyIDs().isEmpty)
        // The mail shows (headers and snippets are there) even though the bodies are not yet.
        #expect(try store.inboxRows().count == 3)
        _ = cut

        let report = await Self.sync(store, server).sync(account)
        #expect(report.succeeded)
        #expect(try store.inboxRows().allSatisfy(\.hasBody))
        #expect(try store.messageCount() == 3)
    }
}
