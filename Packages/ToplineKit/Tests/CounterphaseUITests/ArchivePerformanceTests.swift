// Archive and move on (3 December 2026: "archiving an email and moving to the next one is laggy"). Timings on a
// synthetic store of about 500 inbox mails, with stored summaries and opens, a fake mailbox that takes 250 ms to
// archive, and the Mail tab hosted in a real window. Measurement only: it runs when COUNTERPHASE_PERF is set and prints
// names and milliseconds, never mail content. `swift test --filter ArchivePerformanceTests` with COUNTERPHASE_PERF=1.

import Testing
import SwiftUI
import AppKit
import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

/// Synthetic mail and a runtime on it, shared by the timing runs and the archive tests.
@MainActor
struct ArchiveFixture {
    nonisolated static let now = MailFixtures.now
    nonisolated static var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }
    static let account = MailAccount.iCloud(username: "reader@example.test", id: "icloud")

    /// `count` inbox mails from 60 made-up senders; every seventh asks a question, every fifth is a list.
    static func messages(_ count: Int) -> [FetchedMessage] {
        (1...count).map { n in
            let uid = Int64(n)
            let sender = n % 60
            let list = n % 5 == 0
            let subject = n % 7 == 0 ? "Can you look at item \(n)?" : "Update number \(n)"
            let header = MessageHeader(mid: "p\(n)@example.test", account: "icloud", ts: stamp - n * 600,
                                       fromName: "Sender \(sender)", fromAddr: list ? "news\(sender)@letters.example.test" : "person\(sender)@example.test",
                                       toAddrs: "reader@example.test", subject: subject, listUnsub: list,
                                       listID: list ? "letters\(sender).example.test" : "", snippet: "About: " + subject)
            return FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: uid),
                                  role: .inbox, flags: n % 3 == 0 ? ["\\Seen"] : [])
        }
    }

    /// A store with `count` inbox mails decided by the pipeline, summaries for most and opens for some.
    static func store(_ count: Int) throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([account], to: store)
        _ = try store.record(messages(count), now: stamp)
        try RuntimeStore(store).runPipeline(now: stamp)
        let summaries = SummaryStore(store.db)
        for id in try store.inboxLocations().keys where id % 3 != 0 {
            try summaries.save(MailSummary(summary: "A short synthetic gist.", schema: 3), messageID: id, model: "fake", ms: 1, now: stamp)
            // An older version too, as a long-running store keeps them.
            try summaries.save(MailSummary(summary: "An older gist."), messageID: id, version: "v2", model: "fake", ms: 1, now: stamp - 86_400)
        }
        for id in try store.inboxLocations().keys where id % 4 == 0 {
            try store.appendFeedback(kind: "open", msgID: id, sender: nil, now: stamp)
        }
        return store
    }

    /// The runtime over `store` with `actions` as its mailbox; nothing reaches a server, Reminders or the Calendar.
    static func runtime(_ store: CounterphaseStore, actions: any MailActions) -> CounterphaseRuntime {
        let calendar = MailFixtures.clock.calendar
        let deps = RuntimeDependencies(
            store: store, sync: NoSync(), mailActions: actions,
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(), timeZone: calendar.timeZone, clock: { now }),
            events: EventsSource(store: InMemoryEventStore([], permission: .notDetermined), timeZone: calendar.timeZone, clock: { now }),
            classifiers: { ClassifierSet(primary: ClassifierSet.rules($0), shadow: nil, name: "rules") },
            summaries: { _ in nil },
            now: { now }, calendar: calendar, interval: .seconds(3600))
        return CounterphaseRuntime(deps, accountSaver: NoSaver())
    }

    struct NoSync: MailSyncing {
        func syncAll() async -> [AccountSyncReport] { [] }
        func syncInbox(accounts: Set<String>?) async -> [AccountSyncReport] { [] }
    }

    struct NoSaver: AccountSaving {
        func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws {}
    }
}

/// A mailbox that takes `delay` to archive, then moves the mail out of the inbox in the store (as the guarded writer
/// does), or refuses. Counts calls.
actor SlowMailbox: MailActions {
    let store: CounterphaseStore
    let delay: Duration
    var refuse = false
    private(set) var archived: [Int64] = []

    init(store: CounterphaseStore, delay: Duration = .milliseconds(250)) { self.store = store; self.delay = delay }

    func refuseNext(_ on: Bool) { refuse = on }

    func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
        try? await Task.sleep(for: delay)
        if refuse { refuse = false; throw MailActionError("The server did not answer") }
        guard action == .archive else { return MailActionOutcome(message: "Done", undoable: false) }
        _ = try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [item.id], now: ArchiveFixture.stamp)
        archived.append(item.id)
        return MailActionOutcome(message: "Archived", undoable: true)
    }

    func undo() async throws -> MailActionOutcome { MailActionOutcome(message: "Nothing to undo", undoable: false) }
    func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome { DraftOutcome(message: "", openInMail: nil) }
}

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_PERF"] != nil))
struct ArchivePerformanceTests {
    static func ms(_ d: Duration) -> Double {
        let c = d.components
        return Double(c.seconds) * 1000 + Double(c.attoseconds) / 1e15
    }

    static func report(_ name: String, _ values: [Double]) {
        let sorted = values.sorted()
        let median = sorted[sorted.count / 2]
        print(String(format: "PERF %@: median %.1f ms, max %.1f ms (n=%d)", name, median, sorted.last ?? 0, values.count))
    }

    private func spin(_ seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
    }

    /// Lets SwiftUI apply a model change and lay the window out; returns the time it took.
    private func settle(_ host: NSView) {
        for _ in 0..<3 { RunLoop.main.run(mode: .default, before: Date()) }
        host.layoutSubtreeIfNeeded()
        host.displayIfNeeded()
    }

    /// The longest the main actor went without running a 1 ms ticker while `body` ran: what a key press would wait.
    private func longestStall(_ body: () async throws -> Void) async rethrows -> Double {
        final class Box { var last = ContinuousClock.now; var worst: Duration = .zero; var on = true }
        let box = Box()
        let ticker = Task { @MainActor in
            while box.on {
                try? await Task.sleep(for: .milliseconds(1))
                let now = ContinuousClock.now
                box.worst = max(box.worst, now - box.last)
                box.last = now
            }
        }
        try await body()
        box.on = false
        await ticker.value
        return Self.ms(box.worst)
    }

    @Test(arguments: [(50, false), (500, false), (500, true)]) func archiveAndMoveOn(count: Int, expand: Bool) async throws {
        let clock = ContinuousClock()
        let tag = "[\(count)\(expand ? ", groups open" : "")]"
        let store = try ArchiveFixture.store(count)
        let mailbox = SlowMailbox(store: store)
        let runtime = ArchiveFixture.runtime(store, actions: mailbox)
        await runtime.reload()
        let mail = runtime.shell.mail
        if expand { for g in mail.rows.compactMap(\.group) { mail.toggleGroup(g.cat, open: true) } }
        print("PERF \(tag) items shown: \(mail.items.count), rows: \(mail.rows.count)")

        // A full rebuild from the store, and its main-actor part alone (the feed rebuilt from the items).
        var reloads: [Double] = [], swaps: [Double] = []
        for _ in 0..<5 { let t = clock.now; await runtime.reload(); reloads.append(Self.ms(clock.now - t)) }
        for _ in 0..<5 { let t = clock.now; mail.update(items: mail.storeItems); swaps.append(Self.ms(clock.now - t)) }
        Self.report("\(tag) reload()", reloads)
        Self.report("\(tag) reload's feed rebuild on the main actor", swaps)

        // The Mail tab in a real window.
        let host = NSHostingView(rootView: AnyView(MailTab(model: mail).counterphaseTheme()))
        let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 1200, height: 800), styleMask: [.titled, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        spin(0.3)
        settle(host)

        // Arrow keys: selection only.
        var moves: [Double] = []
        for n in 0..<20 {
            let t = clock.now
            mail.move(n % 2 == 0 ? 1 : -1)
            settle(host)
            moves.append(Self.ms(clock.now - t))
        }
        Self.report("\(tag) select next row, model + SwiftUI", moves)

        for reader in [false, true] {
            let place = reader ? "E in reader" : "E in list"
            if reader {
                let first = try #require(mail.items.first)
                mail.open(first)
                await runtime.waitUntilIdle()
                settle(host)
                // For comparison: the reader moving to the next mail with no archive (j / ↓ while reading).
                var opens: [Double] = []
                for n in 0..<6 {
                    let t = clock.now
                    mail.move(n % 2 == 0 ? 1 : -1)
                    settle(host)
                    opens.append(Self.ms(clock.now - t))
                    await runtime.waitUntilIdle()
                }
                Self.report("\(tag) next mail in reader, no archive: model + SwiftUI frame", opens)
            }
            var model: [Double] = [], screen: [Double] = [], done: [Double] = [], stalls: [Double] = []
            let before = runtime.reloadCount
            for _ in 0..<5 {
                guard let item = reader ? mail.openItem : (mail.selectedRow?.item ?? mail.items.first) else { break }
                let t = clock.now
                mail.perform(.archive, on: item)
                model.append(Self.ms(clock.now - t))
                #expect(!mail.items.contains { $0.id == item.id })
                if reader { #expect(mail.openID != item.id) }
                settle(host)
                screen.append(Self.ms(clock.now - t))
                stalls.append(await longestStall {
                    await mail.pending?.value
                    await runtime.waitUntilIdle()
                    settle(host)
                })
                done.append(Self.ms(clock.now - t))
            }
            Self.report("\(tag) \(place): model (row gone, selection moved)", model)
            Self.report("\(tag) \(place): model + SwiftUI frame", screen)
            Self.report("\(tag) \(place): longest main-actor stall afterwards", stalls)
            Self.report("\(tag) \(place): through mailbox (250 ms) and refresh", done)
            print("PERF \(tag) \(place): full reloads per archive: \(Double(runtime.reloadCount - before) / 5)")
        }
        mail.closeReader()
        window.close()
    }
}
