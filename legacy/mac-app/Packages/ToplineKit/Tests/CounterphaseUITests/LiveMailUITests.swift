// Live mail on screen: how arrivals appear (in place, held, behind the "N new" pill), selection stability, remote
// removal, the owner's in-flight actions over server pushes, the scheduler's choices, and the processing indicator.
// Snapshots of the pill, the reader's note and the sidebar indicator, light and dark, are written only when
// COUNTERPHASE_SNAPSHOTS names a folder. Synthetic fixtures only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@MainActor enum LiveFixtures {
    static let base = Timestamp(MailFixtures.now.timeIntervalSince1970)

    /// A new synthetic mail, a minute old.
    static func arrival(_ id: Int64, from: String = "Ana Ruiz", subject: String = "Room booked for Thursday") -> MailItem {
        MailItem(id: id, mid: "new\(id)@example.test", account: "icloud", from: from, addr: "ana@example.test", subject: subject,
                 ts: base - 60, unread: true, matters: true, why: "Asks you something", needs: .reply, tier: .new)
    }

    static func model(_ actions: any MailActions = PreviewMailActions()) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock)
        m.wallClock = { MailFixtures.now }
        return m
    }
}

@MainActor @Suite struct LiveMailUITests {
    // MARK: The arrival rule

    @Test func insertsInPlaceOnlyAtTheTopWithNothingOpenInAnActiveWindow() {
        #expect(MailArrivals.insertsInPlace(atTop: true, readerOpen: false, windowActive: true))
        #expect(!MailArrivals.insertsInPlace(atTop: false, readerOpen: false, windowActive: true))
        #expect(!MailArrivals.insertsInPlace(atTop: true, readerOpen: true, windowActive: true))
        #expect(!MailArrivals.insertsInPlace(atTop: true, readerOpen: false, windowActive: false))
    }

    @Test func aNewRowWaitsForItsFirstDecisionUpToFiveSeconds() {
        let t0 = MailFixtures.now
        var a = MailArrivals()
        a.receive(MailFixtures.items, awaiting: [], now: t0, inPlace: true)      // the first fill primes
        #expect(a.hidden.isEmpty)
        let items = MailFixtures.items + [LiveFixtures.arrival(900)]
        a.receive(items, awaiting: [900], now: t0, inPlace: true)
        #expect(a.hidden == [900], "held while undecided")
        #expect(a.nextRelease == t0.addingTimeInterval(5))
        a.receive(items, awaiting: [900], now: t0.addingTimeInterval(4.9), inPlace: true)
        #expect(a.hidden == [900])
        a.receive(items, awaiting: [900], now: t0.addingTimeInterval(5), inPlace: true)
        #expect(a.hidden.isEmpty && a.inserted == [900], "shown after five seconds even without a decision")
    }

    @Test func aDecidedRowIsInsertedOrBuffered() {
        let t0 = MailFixtures.now
        var a = MailArrivals()
        a.receive(MailFixtures.items, awaiting: [], now: t0, inPlace: true)
        a.receive(MailFixtures.items + [LiveFixtures.arrival(900)], awaiting: [], now: t0, inPlace: true)
        #expect(a.inserted == [900] && a.buffered.isEmpty)
        a.receive(MailFixtures.items + [LiveFixtures.arrival(900), LiveFixtures.arrival(901)], awaiting: [], now: t0, inPlace: false)
        #expect(a.buffered == [901] && a.inserted.isEmpty)
        // With a pill showing, later arrivals join it even when the rule would insert, so the list never shifts.
        let three = MailFixtures.items + [LiveFixtures.arrival(900), LiveFixtures.arrival(901), LiveFixtures.arrival(902)]
        a.receive(three, awaiting: [], now: t0, inPlace: true)
        #expect(a.buffered == [901, 902])
        a.merge()
        #expect(a.buffered.isEmpty && a.inserted == [901, 902] && a.hidden.isEmpty)
    }

    @Test func mailComingBackIsNotAnArrivalAndBulkShowsAtOnce() {
        let t0 = MailFixtures.now
        var a = MailArrivals()
        a.receive(MailFixtures.items, awaiting: [], now: t0, inPlace: false)
        let first = MailFixtures.items[0]
        a.receive(Array(MailFixtures.items.dropFirst()), awaiting: [], now: t0, inPlace: false)     // archived, then Undo
        a.receive(MailFixtures.items, awaiting: [], now: t0, inPlace: false)
        #expect(!a.hidden.contains(first.id), "Undo brings it back in place")
        let many = (0..<(MailArrivals.bulk + 1)).map { LiveFixtures.arrival(5000 + Int64($0)) }
        a.receive(MailFixtures.items + many, awaiting: Set(many.map(\.id)), now: t0, inPlace: false)
        #expect(a.hidden.isEmpty, "a first pull or a long sleep's catch-up is not a pill of 51")
    }

    // MARK: On the Mail model

    @Test func atTheTopTheNewMailSlidesIn() {
        let m = LiveFixtures.model()
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900)])
        #expect(m.items.contains { $0.id == 900 })
        #expect(m.arrivals.inserted == [900])
        #expect(m.bufferedItems.isEmpty)
    }

    @Test func scrolledDownTheSelectionAndRowsStayAndThePillCounts() throws {
        let m = LiveFixtures.model()
        let row = try #require(m.rows.filter { $0.isSelectable && $0.item != nil }.dropFirst(2).first)
        m.select(row.id)
        m.listAtTop = false
        let rowsBefore = m.rows.map(\.id)
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900), LiveFixtures.arrival(901, from: "Ben Ode")])
        #expect(m.selectedID == row.id, "the selected id stays")
        #expect(m.rows.map(\.id) == rowsBefore, "no row moves: the anchor and the scroll offset stay")
        #expect(m.bufferedItems.map(\.id).sorted() == [900, 901])
        #expect(ArrivalsPill.title(m.bufferedItems.count) == "2 new")
        m.mergeArrivals()
        #expect(m.items.contains { $0.id == 900 } && m.items.contains { $0.id == 901 })
        #expect(m.selectedID == row.id, "merging keeps the selection")
        #expect(m.scrollToTopRequest == 1)
        #expect(m.bufferedItems.isEmpty)
    }

    @Test func openingAWaitingMailFromTheBriefBringsItIn() throws {
        let m = LiveFixtures.model()
        m.listAtTop = false
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900), LiveFixtures.arrival(901, from: "Ben Ode")])
        #expect(!m.items.contains { $0.id == 900 }, "behind the pill")
        let waiting = try #require(m.storeItems.first { $0.id == 900 })
        m.openFromElsewhere(waiting)
        #expect(m.items.contains { $0.id == 900 } && m.items.contains { $0.id == 901 }, "it joins the list, with the rest of the pill")
        #expect(m.openItem?.id == 900, "and opens in full")
        #expect(m.bufferedItems.isEmpty)
    }

    @Test func recipientsReadAsToAndCcWithMeFirst() {
        let r = MailRecipients.from(to: "sam@example.com owner@example.com", cc: "alex@example.com", own: ["owner@example.com"])
        #expect(r.line == "To me, sam@example.com · Cc alex@example.com")
        #expect(MailRecipients.from(to: "", cc: nil, own: []).line == nil)
    }

    @Test func withAMailOpenArrivalsWaitBehindThePill() throws {
        let m = LiveFixtures.model()
        let first = try #require(m.rows.first { $0.isSelectable && $0.item != nil }?.item)
        m.open(first)
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900)])
        #expect(m.openID == first.id)
        #expect(!m.items.contains { $0.id == 900 })
        #expect(m.bufferedItems.map(\.id) == [900])
    }

    @Test func inABackgroundWindowArrivalsWait() {
        let m = LiveFixtures.model()
        m.windowActive = false
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900)])
        #expect(m.bufferedItems.map(\.id) == [900])
    }

    @Test func anUndecidedRowShowsOnceSorted() {
        let m = LiveFixtures.model()
        m.awaitingTriage = [900]
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900)])
        #expect(!m.items.contains { $0.id == 900 }, "held, so it does not land in one lane and jump to another")
        #expect(m.bufferedItems.isEmpty, "held rows are not counted on the pill")
        m.awaitingTriage = []
        #expect(m.items.contains { $0.id == 900 })
    }

    @Test func anInFlightArchiveBeatsAServerPush() async throws {
        let held = OptimisticActionsTests.Held()
        let m = LiveFixtures.model(held)
        let target = MailFixtures.items[0]
        m.perform(.archive, on: target)
        await OptimisticActionsTests.waitForCall(held)
        // IDLE brings new mail; the store still has the archived one in the inbox (the move is not done yet).
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900)])
        #expect(!m.items.contains { $0.id == target.id }, "the owner's action wins while in flight")
        #expect(m.items.contains { $0.id == 900 })
        await held.answer(true)
        await m.pending?.value
    }

    @Test func archivingTheOpenMailStillOpensTheNextOne() async throws {
        let held = OptimisticActionsTests.Held()
        let m = LiveFixtures.model(held)
        let first = try #require(m.rows.first { $0.isSelectable && $0.item != nil }?.item)
        m.open(first)
        m.select(try #require(m.rows.first { $0.item?.id == first.id }).id)
        m.perform(.archive)
        #expect(m.openID != nil && m.openID != first.id, "the reader's own action opens the next mail")
        #expect(m.departedNote == nil, "our own archive is not 'another device'")
        await OptimisticActionsTests.waitForCall(held)
        await held.answer(true)
        await m.pending?.value
    }

    @Test func aMailArchivedElsewhereComesBackIntoTheReaderIfItReturns() throws {
        let m = LiveFixtures.model()
        let first = try #require(m.rows.first { $0.isSelectable && $0.item != nil }?.item)
        m.open(first)
        m.update(items: MailFixtures.items.filter { $0.id != first.id })
        #expect(m.departedNote == "Archived on another device")
        m.update(items: MailFixtures.items)
        #expect(m.departedNote == nil && m.openID == first.id)
    }

    @Test func pillHoverNamesTheSenders() {
        #expect(ArrivalsPill.senders([LiveFixtures.arrival(1)]) == "From Ana Ruiz")
        var b = LiveFixtures.arrival(2, from: "Ben Ode"); b.ts += 10
        #expect(ArrivalsPill.senders([LiveFixtures.arrival(1), b]) == "From Ben Ode and Ana Ruiz")
        var c = LiveFixtures.arrival(3, from: "Cleo Park"); c.ts += 20
        var d = LiveFixtures.arrival(4, from: "Dev Shah"); d.ts += 30
        #expect(ArrivalsPill.senders([LiveFixtures.arrival(1), b, c]) == "From Cleo Park, Ben Ode and Ana Ruiz")
        #expect(ArrivalsPill.senders([LiveFixtures.arrival(1), b, c, d]) == "From Dev Shah, Cleo Park and 2 others")
        #expect(ArrivalsPill.senders([LiveFixtures.arrival(1), LiveFixtures.arrival(5)]) == "From Ana Ruiz", "one name once")
    }

    // MARK: The scheduler

    actor FakeLive: MailLiveWatching {
        private(set) var started: [[String]] = []
        private(set) var reconnects = 0
        private var signal: (@Sendable (IdleSignal) async -> Void)?
        func start(_ accounts: [MailAccount], signal: @escaping @Sendable (IdleSignal) async -> Void) {
            started.append(accounts.map(\.id))
            self.signal = signal
        }
        func reconnect() { reconnects += 1 }
        func stop() { signal = nil }
        func send(_ s: IdleSignal) async { await signal?(s) }
    }

    final class Runs: @unchecked Sendable {
        var scopes: [SyncScope] = []
    }

    static let accounts = [MailAccount.iCloud(username: "reader@example.test"), .gmail(username: "reader@gmail.example.test")]

    static func waitUntil(_ condition: @MainActor () -> Bool) async -> Bool {
        for _ in 0..<1000 {      // up to ~10 s: only a failing test waits that long
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return condition()
    }

    @Test func idleChangesBecomeOneInboxSync() async throws {
        let live = FakeLive()
        let runs = Runs()
        var timing = MailScheduler.Timing()
        timing.coalesce = .milliseconds(1500)     // two awaited sends can be 400 ms apart on a loaded machine
        let s = MailScheduler(timing: timing, live: live) { runs.scopes.append($0) }
        s.start(accounts: Self.accounts, observeSystem: false)
        #expect(await Self.waitUntil { runs.scopes.isEmpty && s.accounts.count == 2 })
        while await live.started.isEmpty { await Task.yield() }
        let ids = Self.accounts.map(\.id)
        await live.send(.watching(ids[0]))
        #expect(await Self.waitUntil { s.idling == [ids[0]] })
        #expect(s.polled == [ids[1]], "the account without IDLE is polled")
        await live.send(.changed(ids[0]))
        await live.send(.changed(ids[0]))
        #expect(await Self.waitUntil { !runs.scopes.isEmpty })
        try await Task.sleep(for: .milliseconds(500))
        #expect(runs.scopes == [.inbox([ids[0]])], "coalesced into one light sync")
        await live.send(.watching(ids[1]))
        #expect(await Self.waitUntil { s.pollInterval == nil }, "every account idles: no polling")
        await live.send(.lost(ids[1]))
        #expect(await Self.waitUntil { s.pollInterval == .seconds(120) })
        s.stop()
    }

    @Test func activationSyncsEverythingAtMostEveryThirtySeconds() {
        let runs = Runs()
        let s = MailScheduler(live: nil) { runs.scopes.append($0) }
        s.start(accounts: Self.accounts, observeSystem: false)
        s.ran(.full)                // the launch sync
        s.activated()
        #expect(runs.scopes.isEmpty, "a full sync just ran")
        s.resigned()
        #expect(!s.active)
        #expect(s.pollInterval == .seconds(420), "background polling")
        #expect(s.fullSyncInterval == .seconds(1800), "background full sync backs off to 30 min")
        let now = Date(timeIntervalSince1970: 1_796_083_200)
        #expect(s.nextFullSync(now: now).timeIntervalSince(now) > 1700)
        s.setLowPower(true)
        #expect(s.pollInterval == .seconds(900))
        #expect(s.fullSyncInterval == .seconds(3600), "Low Power Mode full sync backs off to 60 min")
        #expect(s.nextFullSync(now: now).timeIntervalSince(now) > 3500)
        s.stop()

        let fresh = MailScheduler(live: nil) { runs.scopes.append($0) }
        fresh.start(accounts: Self.accounts, observeSystem: false)
        fresh.activated()
        #expect(runs.scopes == [.full])
        fresh.stop()
    }

    @Test func wakeAndNetworkChangesReconnectThenCatchUpOnce() async {
        let live = FakeLive()
        let runs = Runs()
        var timing = MailScheduler.Timing()
        timing.catchUpDelay = .milliseconds(40)
        let s = MailScheduler(timing: timing, live: live) { runs.scopes.append($0) }
        s.start(accounts: Self.accounts, observeSystem: false)
        s.pathChanged(status: .satisfied, interfaces: ["en0"])          // the baseline: nothing
        s.pathChanged(status: .unsatisfied, interfaces: [])
        s.pathChanged(status: .satisfied, interfaces: ["en0"])          // back
        s.pathChanged(status: .satisfied, interfaces: ["en1"])          // moved to another network
        s.reconnect()                                                    // and the Mac woke
        #expect(await Self.waitUntil { !runs.scopes.isEmpty })
        try? await Task.sleep(for: .milliseconds(120))
        #expect(runs.scopes == [.full], "one catch-up for the whole burst")
        #expect(await live.reconnects == 3)
        s.stop()
    }

    @Test func pollingTicksForAccountsWithoutIdle() async {
        let runs = Runs()
        var timing = MailScheduler.Timing()
        timing.activePoll = .milliseconds(60)
        let s = MailScheduler(timing: timing, live: nil) { runs.scopes.append($0) }
        s.start(accounts: Self.accounts, observeSystem: false)
        s.ran(.full)
        #expect(await Self.waitUntil { runs.scopes.count >= 2 })
        #expect(runs.scopes.allSatisfy { $0 == .inbox(Set(Self.accounts.map(\.id))) })
        s.stop()
    }

    @Test func requestsThatMeetMerge() {
        #expect(SyncScope.inbox(["a"]).merged(with: .inbox(["b"])) == .inbox(["a", "b"]))
        #expect(SyncScope.inbox(["a"]).merged(with: .full) == .full)
        #expect(SyncScope.full.merged(with: .inbox(["a"])) == .full)
    }

    @Test func aQuietLightSyncChangesNothing() {
        let quiet = AccountSyncReport(account: "icloud", folders: [SyncRun(ts: 0, account: "icloud", folder: "INBOX")])
        #expect(!CounterphaseRuntime.changedAnything([quiet]))
        var new = quiet
        new.folders[0].newMessages = 1
        #expect(CounterphaseRuntime.changedAnything([new]))
        var gone = quiet
        gone.folders[0].gone = 1
        #expect(CounterphaseRuntime.changedAnything([gone]))
        var failed = quiet
        failed.error = "no connection"
        #expect(CounterphaseRuntime.changedAnything([failed]))
    }

    // MARK: The processing indicator

    @Test func indicatorNamesTheWorkAndLeavesNoTrace() {
        let a = ShellActivity()
        #expect(a.isIdle && a.label(for: .mail) == nil)
        a.set(.mail, "sort", ActivityText.sorting(3))
        #expect(a.label(for: .mail) == "Sorting 3 new emails")
        a.set(.mail, "summaries", ActivityText.summarising(2))
        #expect(a.label(for: .mail) == "Sorting 3 new emails · Summarising 2")
        a.set(.mail, "sort", ActivityText.sorting(1))
        #expect(a.label(for: .mail) == "Sorting 1 new email · Summarising 2")
        a.set(.social, "feeds", ActivityText.fetchingFeeds)
        #expect(a.label(for: .social) == "Fetching feeds")
        #expect(a.label(for: .reminders) == nil)
        a.set(.mail, "sort", nil)
        a.set(.mail, "summaries", nil)
        a.set(.social, "feeds", nil)
        a.set(.social, "feeds", nil)
        #expect(a.isIdle)
    }

    // MARK: Snapshots

    func write(_ name: String, _ view: some View, width: CGFloat, height: CGFloat, scheme: ColorScheme) throws {
        let framed = view.counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func liveMailSnapshots(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        // The pill over a list scrolled away from the top.
        let m = LiveFixtures.model()
        m.listAtTop = false
        m.update(items: MailFixtures.items + [LiveFixtures.arrival(900), LiveFixtures.arrival(901, from: "Ben Ode"),
                                             LiveFixtures.arrival(902, from: "Cleo Park")])
        #expect(m.bufferedItems.count == 3)
        try write("live-mail-pill-\(s)", MailTab(model: m), width: 900, height: 520, scheme: scheme)

        // The reader on a mail archived on another device.
        let r = LiveFixtures.model()
        let first = try #require(r.rows.first { $0.isSelectable && $0.item != nil }?.item)
        r.open(first)
        r.update(items: MailFixtures.items.filter { $0.id != first.id })
        try write("live-mail-departed-\(s)", MailTab(model: r), width: 1100, height: 520, scheme: scheme)

        // The sidebar while mail is sorted and feeds are fetched.
        let shell = ShellModel.fixtures(tab: .mail)
        shell.activity.set(.mail, "sort", ActivityText.sorting(3))
        shell.activity.set(.social, "feeds", ActivityText.fetchingFeeds)
        try write("live-indicator-\(s)", MenuColumn(model: shell), width: 220, height: 300, scheme: scheme)
    }
}
