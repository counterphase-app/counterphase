// S3 tests (5 December 2026): "Delete everything" cancels and awaits in-flight sync cycles and writers before wiping,
// and verifies the store is empty before reporting success. Synthetic data only (example.test).

import CounterphaseCore
@testable import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor @Suite struct WipeSafetyTests {
    actor SlowSync: MailSyncing {
        let store: CounterphaseStore
        var started = false
        var cancelled = false
        var finished = false
        private var startWaiter: CheckedContinuation<Void, Never>?

        init(store: CounterphaseStore) { self.store = store }

        func waitForStart() async {
            if started { return }
            await withCheckedContinuation { startWaiter = $0 }
        }

        func syncAll() async -> [AccountSyncReport] { await syncAll(landed: nil) }

        func syncAll(landed: MailLanded?) async -> [AccountSyncReport] {
            started = true
            startWaiter?.resume()
            startWaiter = nil
            do {
                try await Task.sleep(for: .seconds(5))
            } catch {
                cancelled = true
                finished = true
                return []
            }
            // Would write into the store if wipe hadn't cancelled and awaited us first.
            try? store.record([
                FetchedMessage(header: MessageHeader(mid: "late@example.test", account: "acct", ts: 1_780_000_000,
                                                     fromName: "Late", fromAddr: "late@example.test",
                                                     toAddrs: "owner@example.test", subject: "Late write", snippet: "Oops"),
                               location: LocationKey(account: "acct", folder: "INBOX", uidvalidity: 1, uid: 1),
                               role: .inbox, flags: [])
            ], now: 1_780_000_000)
            finished = true
            return [AccountSyncReport(account: "acct", folders: [])]
        }

        func syncInbox(accounts: Set<String>?, landed: MailLanded?) async -> [AccountSyncReport] {
            await syncAll(landed: landed)
        }
    }

    struct NoopWiper: SecretWiping {
        func deleteAll() throws {}
    }

    struct EmptyAccountSaver: AccountSaving {
        func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws {
            var all = try MailAccounts.load(from: store).filter { $0.id != account.id }
            all.append(account)
            try MailAccounts.save(all, to: store)
        }
    }

    @Test func wipeCancelsAndAwaitsInFlightSyncLeavingStoreEmpty() async throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([
            FetchedMessage(header: MessageHeader(mid: "before@example.test", account: "acct", ts: 1_780_000_000,
                                                 fromName: "Sam", fromAddr: "sam@example.test",
                                                 toAddrs: "owner@example.test", subject: "Before wipe", snippet: "Old"),
                           location: LocationKey(account: "acct", folder: "INBOX", uidvalidity: 1, uid: 1),
                           role: .inbox, flags: [])
        ], now: 1_780_000_000)

        let slowSync = SlowSync(store: store)
        let cal = Calendar(identifier: .gregorian)
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        let deps = RuntimeDependencies(
            store: store,
            sync: slowSync,
            mailActions: PreviewMailActions(),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(), timeZone: cal.timeZone, clock: { now }),
            events: EventsSource(store: InMemoryEventStore([], permission: .notDetermined), timeZone: cal.timeZone, clock: { now }),
            classifiers: { _ in ClassifierSet(primary: RulesClassifier(), shadow: nil, name: "rules") },
            summaries: { _ in nil },
            now: { now },
            calendar: cal,
            interval: .seconds(3600))
        let runtime = CounterphaseRuntime(deps, accountSaver: EmptyAccountSaver())

        // Start runtime (kicks off refresh() -> SlowSync.syncAll in flight).
        await runtime.start()
        await slowSync.waitForStart()
        #expect(runtime.cycling)

        // Wire SettingsModel with runtime.prepareForWipe() and run wipeAllAsync().
        var services = SettingsServices.live(runtime: runtime)
        services.wiper = NoopWiper()
        services.wipeFiles = WipeFiles.none
        var tablesRightAfterWipe: [String] = ["not-checked"]
        let originalAfterWipe = services.afterWipe
        services.afterWipe = {
            tablesRightAfterWipe = (try? DataWiper.nonEmptyTables(store)) ?? ["error"]
            originalAfterWipe()
        }
        let settings = SettingsModel(services: services)

        await settings.wipeAllAsync()

        #expect(await slowSync.cancelled, "in-flight sync must be cancelled before wiping")
        #expect(await slowSync.finished, "in-flight sync must finish before wiping proceeds")
        #expect(tablesRightAfterWipe.isEmpty, "every table must be empty right after wipe: \(tablesRightAfterWipe)")
        #expect(try store.messageCount() == 0)
        #expect(settings.notice == "Everything Counterphase kept on this Mac was deleted. Your mailboxes were not touched.")
    }

    @Test func nonEmptyTablesDetectsLeftoverDataAndEmptyAfterWipe() throws {
        let store = try CounterphaseStore.inMemory()
        try store.setSetting("k", "v")
        #expect(try DataWiper.nonEmptyTables(store).contains("setting"))
        let outcome = try DataWiper.wipe(store, secrets: NoopWiper(), models: nil, files: WipeFiles.none)
        #expect(outcome.leftovers.isEmpty)
        #expect(try DataWiper.nonEmptyTables(store).isEmpty)
    }

    @Test func wipeFilesLiveIncludesCompanionFolderAndJournal() throws {
        let live = WipeFiles.live()
        let paths = live.folders.map(\.path)
        #expect(paths.contains { $0.hasSuffix("Application Support/Counterphase/Companion") }, "Companion folder must be wiped: \(paths)")
        #expect(paths.contains { $0.hasSuffix("Application Support/Counterphase/companion-journal.json") }, "companion-journal.json must be wiped: \(paths)")

        // Verify DataWiper actually removes both when present on disk.
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("cp-wipe-companion-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let companionDir = root.appendingPathComponent("Companion", isDirectory: true)
        let journalFile = root.appendingPathComponent("companion-journal.json")
        try FileManager.default.createDirectory(at: companionDir, withIntermediateDirectories: true)
        try Data("sealed".utf8).write(to: companionDir.appendingPathComponent("envelope.json"))
        try Data("{}".utf8).write(to: journalFile)

        let store = try CounterphaseStore.inMemory()
        let outcome = try DataWiper.wipe(store, secrets: NoopWiper(), models: nil, files: WipeFiles(folders: [companionDir, journalFile]))
        #expect(outcome.leftovers.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: companionDir.path))
        #expect(!FileManager.default.fileExists(atPath: journalFile.path))
    }
}
