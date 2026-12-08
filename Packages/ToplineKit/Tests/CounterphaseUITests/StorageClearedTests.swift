// Storage → Clear caches / Empty Reading list / Forget knowledge reach the running app (5 December 2026): the runtime
// drops what it held in memory from the cleared rows and reads the affected screens again, where it used to hear only
// "preferences changed" and went on showing the cleared things until the next launch.
// Synthetic fixtures only; nothing is printed.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseMail
@testable import CounterphaseUI

private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

@MainActor @Suite struct StorageClearedTests {
    func seeded() async throws -> (CounterphaseRuntime, CounterphaseStore) {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try seedStoredMail(db, 82_001, subject: "Notes from the workshop", daysAgo: 1, folder: "INBOX", role: "inbox",
                               from: "Sam Example", addr: "sam@example.com", snippet: "Here are the notes.", account: "icloud")
        }
        _ = try store.saveForLater(SavedItem(ref: "feed:1:synthetic", kind: .article, title: "A synthetic article",
                                             text: "Synthetic text.", saved: MailFixtures.now), now: MailFixtures.now)
        let rule = KnowledgeRecord(id: "r-82", kind: .rule, says: "Example Weekly: held.",
                                   scope: KnowledgeScope(.list, key: "weekly.example.com", label: "Example Weekly"), created: stamp,
                                   rule: RuleBody(condition: .always, effect: .held))
        try KnowledgeStore(store.db).save([rule], now: stamp)
        let runtime = try lifecycleRuntime(store)
        runtime.shell.readingList.reload()
        runtime.shell.taught.reload()
        await runtime.reload()
        await runtime.waitUntilIdle()
        return (runtime, store)
    }

    @Test func emptyingTheReadingListEmptiesItOnScreen() async throws {
        let (runtime, store) = try await seeded()
        #expect(runtime.shell.readingList.items.count == 1 && runtime.shell.readingList.savedRefs == ["feed:1:synthetic"])
        try StorageCleaner.clear(.readingList, store: store, locations: .none, now: MailFixtures.now)
        runtime.storageCleared([.readingList])
        await runtime.waitUntilIdle()
        #expect(runtime.shell.readingList.items.isEmpty && runtime.shell.readingList.savedRefs.isEmpty)
        #expect(runtime.shell.taught.rules.count == 1, "what was not cleared stays")
    }

    @Test func forgettingKnowledgeEmptiesWhatYouHaveTaught() async throws {
        let (runtime, store) = try await seeded()
        #expect(runtime.shell.taught.rules.map(\.id) == ["r-82"])
        try StorageCleaner.clear(.knowledge, store: store, locations: .none, now: MailFixtures.now)
        runtime.storageCleared([.knowledge])
        await runtime.waitUntilIdle()
        #expect(runtime.shell.taught.rules.isEmpty)
        #expect(runtime.shell.readingList.items.count == 1)
    }

    @Test func clearingCachesDropsTheCopiesHeldInMemoryAndReadsMailAgain() async throws {
        let (runtime, store) = try await seeded()
        runtime.bodies[82_001] = "<p>Synthetic</p>"
        runtime.hiddenImages[82_001] = 2
        ParsedBodyCache.shared.put(82_001, .init(html: "<p>Synthetic</p>", hasCalendar: false))
        TrackerExtrasCache.shared.put(82_001, .init(link: nil, markup: nil))
        OrderAmountCache.shared.put(82_001, nil)
        let reloads = runtime.reloadCount
        for kind in StorageCleaner.caches { try StorageCleaner.clear(kind, store: store, locations: .none, now: MailFixtures.now) }
        runtime.storageCleared(StorageCleaner.caches)
        await runtime.waitUntilIdle()
        #expect(runtime.bodies.isEmpty && runtime.hiddenImages.isEmpty)
        #expect(ParsedBodyCache.shared.get(82_001) == nil && TrackerExtrasCache.shared.get(82_001) == nil)
        #expect(OrderAmountCache.shared.get(82_001) == nil)
        #expect(runtime.reloadCount > reloads, "Mail and the Brief are read again")
        #expect(runtime.shell.readingList.items.count == 1 && runtime.shell.taught.rules.count == 1, "yours are not caches")
    }

    /// The pane tells the runtime which kinds it cleared; without a runtime it still says "preferences changed".
    @Test func thePaneReportsTheKindsItCleared() async throws {
        let store = try CounterphaseStore.inMemory()
        var cleared: [[StorageKind]] = [], prefs = 0
        func services(reporting: Bool) -> SettingsServices {
            var s = SettingsServices(
                store: store, secrets: AccountCredentialCleanupTests.NoopSecrets(), wiper: AccountCredentialCleanupTests.NoopSecrets(), connection: FakeConnection(),
                storedPassword: { _ in nil }, saveAccount: { _, _ in }, removeAccount: { _ in }, modelsChanged: {},
                preferencesChanged: { prefs += 1 }, profileChanged: {}, afterWipe: {}, models: { nil }, installGLiNER: { _ in },
                detector: LocalServerDetector(), appleAvailable: { false }, readPrototype: { try PrototypeImport.read(folder: $0) },
                now: { MailFixtures.now })
            if reporting { s.storageCleared = { cleared.append($0) } }
            return s
        }
        let storage = StorageModel()
        await storage.clear([.readingList], settings: SettingsModel(services: services(reporting: true)))
        await storage.clear(StorageCleaner.caches, settings: SettingsModel(services: services(reporting: true)))
        #expect(cleared == [[.readingList], StorageCleaner.caches] && prefs == 0)
        await storage.clear([.knowledge], settings: SettingsModel(services: services(reporting: false)))
        #expect(prefs == 1)
    }
}
