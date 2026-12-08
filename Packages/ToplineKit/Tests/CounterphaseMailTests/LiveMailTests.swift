import CounterphaseStore
import Foundation
import NIOCore
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Live mail: IDLE through the read guard, the watcher against the fake server, and the timing rules. Synthetic only.
@Suite struct LiveMailTests {
    // MARK: Guard

    @Test func guardAllowsExactlyIdle() throws {
        #expect(try ReadGuard.check("IDLE") == "IDLE")
        for bad in ["IDLE ", "IDLE x", "IDLE\r\nT2 UID STORE 1 +FLAGS (\\Seen)", "DONE", "idle", "NOOP", "SELECT \"INBOX\""] {
            #expect(throws: ReadGuard.Refusal.self) { try ReadGuard.check(bad) }
        }
    }

    @Test func wireLetsDoneFollowIdleOnlyAndNothingElseMeanwhile() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.capabilities = "IMAP4rev1 IDLE" }
        let wire = GuardedWire(await server.connection())
        // DONE before the session is armed, or without an IDLE, never passes.
        await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "DONE\r\n")) }
        try await wire.write(ByteBuffer(string: "T0 LOGIN \"reader@example.test\" \"synthetic-app-password\"\r\n"))
        await wire.arm()
        await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "DONE\r\n")) }
        try await wire.write(ByteBuffer(string: "T1 IDLE\r\n"))
        // While idling only DONE may go: not a read, not a write, not a second command smuggled after DONE.
        for bad in ["T2 UID FETCH 1 (FLAGS)\r\n", "T3 UID STORE 1 +FLAGS (\\Seen)\r\n", "DONE\r\nT4 EXPUNGE\r\n", "DONE"] {
            await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: bad)) }
        }
        try await wire.write(ByteBuffer(string: "DONE\r\n"))
        await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "DONE\r\n")) }
        await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "T5 UID STORE 1 +FLAGS (\\Seen)\r\n")) }
        #expect(await server.commands.dropFirst().elementsEqual(["IDLE", "DONE"]))
    }

    // MARK: Events

    @Test func onlyNewOrRemovedMailCounts() {
        var count: Int? = 3
        #expect(!MailIdle.changes([.exists(3)], count: &count), "a repeated count is a keep-alive")
        #expect(!MailIdle.changes([.other], count: &count), "flag changes wait for the next sync")
        #expect(MailIdle.changes([.exists(4)], count: &count))
        #expect(count == 4)
        #expect(MailIdle.changes([.expunge], count: &count))
        #expect(count == 3)
        var unknown: Int?
        #expect(MailIdle.changes([.exists(0)], count: &unknown), "without a count from EXAMINE, EXISTS is a change")
    }

    // MARK: Watcher

    actor Signals {
        private(set) var all: [IdleSignal] = []
        func add(_ s: IdleSignal) { all.append(s) }
        func count(_ s: IdleSignal) -> Int { all.filter { $0 == s }.count }
    }

    static func waitFor(_ signals: Signals, _ s: IdleSignal, count n: Int = 1, timeout: Duration = .seconds(5)) async -> Bool {
        let clock = ContinuousClock()
        let end = clock.now.advanced(by: timeout)
        while clock.now < end {
            if await signals.count(s) >= n { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return false
    }

    static func fastTiming(reissue: Duration = .seconds(5), done: Duration = .milliseconds(300)) -> MailIdle.Timing {
        var t = MailIdle.Timing()
        t.reissue = reissue
        t.doneTimeout = done
        t.backoff = ReconnectBackoff(base: .milliseconds(20), cap: .milliseconds(100), jitter: 0.2)
        return t
    }

    static func idle(_ server: FakeIMAPServer, timing: MailIdle.Timing = fastTiming()) -> MailIdle {
        MailIdle(credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password"]), timing: timing) { _ in
            await server.connection()
        }
    }

    @Test func newMailWhileIdlingIsReportedAndNothingIsMarkedRead() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.capabilities = "IMAP4rev1 IDLE" }
        await MailSyncTests.seed(server)
        let unseen = await server.unseen()
        let signals = Signals()
        let idle = Self.idle(server)
        await idle.start([MailSyncTests.account]) { await signals.add($0) }
        #expect(await Self.waitFor(signals, .watching("icloud")))
        await server.add(MailSyncTests.mail(9, daysAgo: 0))
        await server.announceInbox()
        #expect(await Self.waitFor(signals, .changed("icloud")))
        await idle.stop()
        let commands = await server.commands
        #expect(commands.contains("IDLE"))
        #expect(commands.contains("EXAMINE \"INBOX\""))
        MailSyncTests.expectSilent(commands.filter { $0 != "IDLE" && $0 != "DONE" })
        #expect(await server.unseen().isSuperset(of: unseen), "nothing became read")
    }

    @Test func idleIsReissuedOnItsTimer() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.capabilities = "IMAP4rev1 IDLE" }
        await server.addFolder("INBOX", validity: 1)
        let signals = Signals()
        let idle = Self.idle(server, timing: Self.fastTiming(reissue: .milliseconds(80)))
        await idle.start([MailSyncTests.account]) { await signals.add($0) }
        #expect(await Self.waitFor(signals, .watching("icloud")))
        try await Task.sleep(for: .milliseconds(400))
        await idle.stop()
        #expect(await server.idleCount >= 3, "IDLE, DONE, IDLE again …")
        #expect(await server.commands.filter { $0 == "DONE" }.count >= 2)
        #expect(await signals.count(.lost("icloud")) == 0, "a clean re-issue is not a loss")
    }

    @Test func aServerWithoutIdleIsLeftToPolling() async throws {
        let server = FakeIMAPServer()
        await server.addFolder("INBOX", validity: 1)
        let signals = Signals()
        let idle = Self.idle(server)
        await idle.start([MailSyncTests.account]) { await signals.add($0) }
        #expect(await Self.waitFor(signals, .unsupported("icloud")))
        try await Task.sleep(for: .milliseconds(100))
        #expect(!(await server.commands).contains("IDLE"))
        #expect(await server.connections == 1, "no retrying a server that cannot idle")
    }

    @Test func doneWithoutAnAnswerReconnects() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.capabilities = "IMAP4rev1 IDLE"; $0.ignoresDone = true }
        await server.addFolder("INBOX", validity: 1)
        let signals = Signals()
        let idle = Self.idle(server, timing: Self.fastTiming(reissue: .milliseconds(50), done: .milliseconds(100)))
        await idle.start([MailSyncTests.account]) { await signals.add($0) }
        #expect(await Self.waitFor(signals, .lost("icloud")))
        #expect(await Self.waitFor(signals, .watching("icloud"), count: 2), "a fresh session after the silent DONE")
        #expect(await Self.waitFor(signals, .changed("icloud")), "back after a gap: one catch-up")
        await idle.stop()
        #expect(await server.connections >= 2)
    }

    @Test func aDroppedSessionComesBackWithACatchUp() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.capabilities = "IMAP4rev1 IDLE" }
        await server.addFolder("INBOX", validity: 1)
        let signals = Signals()
        let idle = Self.idle(server)
        await idle.start([MailSyncTests.account]) { await signals.add($0) }
        #expect(await Self.waitFor(signals, .watching("icloud")))
        await server.dropIdlers()
        #expect(await Self.waitFor(signals, .lost("icloud")))
        #expect(await Self.waitFor(signals, .watching("icloud"), count: 2))
        #expect(await Self.waitFor(signals, .changed("icloud")))
        await idle.stop()
    }

    @Test func reconnectReopensEverySession() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.capabilities = "IMAP4rev1 IDLE" }
        await server.addFolder("INBOX", validity: 1)
        let signals = Signals()
        let idle = Self.idle(server)
        await idle.start([MailSyncTests.account]) { await signals.add($0) }
        #expect(await Self.waitFor(signals, .watching("icloud")))
        await idle.reconnect()
        #expect(await Self.waitFor(signals, .watching("icloud"), count: 2))
        await idle.stop()
        #expect(await server.connections == 2)
    }

    // MARK: Light sync

    @Test func inboxSyncReadsTheInboxOnly() async throws {
        let f = try MailSyncTests.Fixture()
        await MailSyncTests.seed(f.server)
        try MailAccounts.save([MailSyncTests.account], to: f.store)
        let reports = await f.sync.syncInbox(accounts: ["icloud"])
        try #require(reports.count == 1)
        #expect(reports[0].folders.map(\.folder) == ["INBOX"])
        let commands = await f.server.commands
        #expect(commands.contains("EXAMINE \"INBOX\""))
        #expect(!commands.contains { $0.hasPrefix("EXAMINE ") && $0 != "EXAMINE \"INBOX\"" }, "no other folder")
        MailSyncTests.expectSilent(commands)
        #expect(await f.sync.syncInbox(accounts: ["someone-else"]).isEmpty)
    }

    @Test func lightInboxSyncSkipsRedundantListAndPagesThroughAllFlags() async throws {
        let server = FakeIMAPServer()
        let store = try CounterphaseStore.inMemory()
        for i in 1...5 {
            await server.add(MailSyncTests.mail(i, daysAgo: Double(6 - i)))
        }
        try MailAccounts.save([MailSyncTests.account], to: store)
        var opts = MailSync.Options()
        opts.firstPullDays = 90
        opts.lightFlagBatch = 2
        let sync = MailSync(store: store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password"]),
                            options: opts, clock: { MailSyncTests.now }) { _ in await server.connection() }

        // Initial full sync runs LIST once and stores all 5 UIDs.
        _ = await sync.syncAll()
        let afterFull = await server.commands
        let listsAfterFull = afterFull.filter { $0 == ReadGuard.listAll }.count
        #expect(listsAfterFull == 1)

        // A change to the oldest UID is read in the first of three bounded requests.
        await server.setFlags(["\\Seen"], uid: 1)
        let beforeLightCount = afterFull.count
        let reports = await sync.syncInbox(accounts: ["icloud"])
        #expect(reports.first?.folders.first?.flagUpdates == 1)
        #expect(try store.inboxRows().first(where: { $0.mid == "m1@example.test" })?.unread == false)
        let lightCommands = Array((await server.commands).dropFirst(beforeLightCount))
        #expect(!lightCommands.contains(ReadGuard.listAll), "light sync reuses cached inbox plan without LIST")
        let flagFetches = lightCommands.filter { $0.hasPrefix("UID FETCH ") && $0.contains("FLAGS") }
        #expect(flagFetches == ["UID FETCH 1,2 (UID FLAGS)", "UID FETCH 3,4 (UID FLAGS)", "UID FETCH 5 (UID FLAGS)"])
        MailSyncTests.expectSilent(lightCommands)
    }

    // MARK: Timing

    @Test func pollIntervalFollowsActivityAndPower() {
        #expect(LiveMailTiming.pollInterval(needsPolling: false, active: true, lowPower: false) == nil)
        #expect(LiveMailTiming.pollInterval(needsPolling: true, active: true, lowPower: false) == .seconds(120))
        #expect(LiveMailTiming.pollInterval(needsPolling: true, active: false, lowPower: false) == .seconds(420))
        #expect(LiveMailTiming.pollInterval(needsPolling: true, active: true, lowPower: true) == .seconds(900))
        #expect(LiveMailTiming.pollInterval(needsPolling: true, active: false, lowPower: true) == .seconds(900))
        // A longer configured interval (tests, a slow setting) is never shortened.
        #expect(LiveMailTiming.pollInterval(needsPolling: true, active: false, lowPower: false, activeInterval: .seconds(3600)) == .seconds(3600))
        #expect(LiveMailTiming.reissue == .seconds(540))
        #expect(LiveMailTiming.doneTimeout == .seconds(10))
        #expect(LiveMailTiming.fullSync == .seconds(900))
        #expect(LiveMailTiming.fullSyncInterval(active: true, lowPower: false) == .seconds(900))
        #expect(LiveMailTiming.fullSyncInterval(active: false, lowPower: false) == .seconds(1800))
        #expect(LiveMailTiming.fullSyncInterval(active: true, lowPower: true) == .seconds(3600))
        #expect(LiveMailTiming.fullSyncInterval(active: false, lowPower: true) == .seconds(3600))
        #expect(LiveMailTiming.fullSyncInterval(active: false, lowPower: false, activeInterval: .seconds(7200)) == .seconds(7200))
    }

    @Test func backoffDoublesWithJitterAndACap() {
        let b = ReconnectBackoff()
        #expect(b.delay(attempt: 1, unit: 0.5) == .seconds(2))
        #expect(b.delay(attempt: 2, unit: 0.5) == .seconds(4))
        #expect(b.delay(attempt: 3, unit: 0.5) == .seconds(8))
        #expect(b.delay(attempt: 1, unit: 0) == .milliseconds(1600))
        #expect(b.delay(attempt: 1, unit: 1) == .milliseconds(2400))
        #expect(b.delay(attempt: 30, unit: 0.5) == .seconds(300))
        for _ in 0..<50 {
            let d = b.delay(attempt: 2)
            #expect(d >= .milliseconds(3200) && d <= .milliseconds(4800))
        }
    }

    actor Fired {
        private(set) var batches: [Set<String>] = []
        func add(_ b: Set<String>) { batches.append(b) }
    }

    @Test func changesCoalesceIntoOneSyncPerBurst() async throws {
        let fired = Fired()
        let c = ChangeCoalescer(window: .milliseconds(60)) { await fired.add($0) }
        await c.note("icloud")
        await c.note("icloud")
        await c.note("work")
        try await Task.sleep(for: .milliseconds(20))
        await c.note("icloud")
        #expect(await fired.batches.isEmpty, "nothing before the window ends")
        try await Task.sleep(for: .milliseconds(200))
        #expect(await fired.batches == [["icloud", "work"]])
        await c.note("work")
        try await Task.sleep(for: .milliseconds(200))
        #expect(await fired.batches == [["icloud", "work"], ["work"]])
    }
}
