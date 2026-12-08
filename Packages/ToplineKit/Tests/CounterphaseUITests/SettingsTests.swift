// M9: Settings persistence, the Compare numbers, what leaves the Mac, export and wipe, on fakes and in-memory stores.

import Testing
import Foundation
import GRDB
import CounterphaseCore
@testable import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@MainActor final class SettingsHarness {
    let store: CounterphaseStore
    let secrets: MemorySecrets
    var calls: [String] = []
    /// Every sources-changed signal the model posted, in order.
    var changes: [SourceChange] = []
    var models: GLiNERModelStore?
    lazy var model = SettingsModel(services: services)
    let now = Date(timeIntervalSince1970: 1_780_000_000)

    init(store: CounterphaseStore? = nil, secrets: MemorySecrets = MemorySecrets(), models: GLiNERModelStore? = nil) throws {
        self.store = try store ?? CounterphaseStore.inMemory()
        self.secrets = secrets
        self.models = models
    }

    var services: SettingsServices {
        let store = store, secrets = secrets, now = now, models = models
        var services = SettingsServices(
            store: store, secrets: secrets, wiper: secrets, connection: FakeConnection(),
            storedPassword: { secrets.all["imap:" + $0.username] },
            saveAccount: { [unowned self] a, password in
                try secrets.set(password, for: "imap:" + a.username)
                try MailAccounts.save(((try? MailAccounts.load(from: store)) ?? []) + [a], to: store)
                self.calls.append("save")
            },
            removeAccount: { [unowned self] id in
                try MailAccounts.save(try MailAccounts.load(from: store).filter { $0.id != id }, to: store)
                self.calls.append("remove")
            },
            modelsChanged: { [unowned self] in self.calls.append("models") },
            preferencesChanged: { [unowned self] in self.calls.append("prefs") },
            profileChanged: { [unowned self] in self.calls.append("profile") },
            afterWipe: { [unowned self] in self.calls.append("wiped") },
            models: { models }, installGLiNER: { _ in },
            detector: LocalServerDetector(prober: FakeProber(answers: [11434: ["llama3:8b"]])), appleAvailable: { false },
            readPrototype: { try PrototypeImport.read(folder: $0) }, now: { now })
        // Weak: a test may keep only the model, and Swift may end the harness's lifetime at its last use.
        services.sourcesChanged = { [weak self] change in
            self?.changes.append(change)
            if change.kind == .mail { self?.calls.append("accounts") }
        }
        return services
    }

    /// A second model on the same store, as when Settings opens again.
    func reopened() -> SettingsModel { SettingsModel(services: services) }
}

@MainActor @Suite struct SettingsPersistenceTests {
    @Test func mailAndBriefPreferencesSaveAsTheyChange() throws {
        let h = try SettingsHarness()
        let m = h.model
        #expect(!m.mail.markReadOnOpen && m.brief.sidePanel && !m.brief.weatherOn, "defaults: nothing changes the mailbox, weather off")
        m.mail.markReadOnOpen = true
        m.brief.clocks.append(WorldClockPreference(name: "New York", timeZone: "America/New_York"))
        m.brief.weatherOn = true
        m.brief.weatherPlace = "Lisbon"
        m.brief.sidePanel = false
        #expect(h.calls.filter { $0 == "prefs" }.count == 5)

        let again = h.reopened()
        #expect(again.mail.markReadOnOpen)
        #expect(again.brief == BriefPreferences(clocks: [WorldClockPreference(name: "New York", timeZone: "America/New_York")],
                                                weatherOn: true, weatherPlace: "Lisbon", sidePanel: false))
        #expect(again.brief.briefSettings(weather: BriefWeather(place: "Lisbon", temperature: 18, sky: "clear")).weather?.temperature == 18)
        again.brief.weatherOn = false
        #expect(h.reopened().brief.briefSettings(weather: BriefWeather(place: "Lisbon", temperature: 18, sky: "clear")).weather == nil)
    }

    @Test func olderOrPartialPreferencesDecodeToDefaults() throws {
        let h = try SettingsHarness()
        try h.store.setSetting(BriefPreferences.key, #"{"clocks":[{"name":"A","timeZone":"Bad/Zone"},{"name":"B","timeZone":"Europe/Paris"}]}"#)
        let b = h.model.brief
        #expect(b.sidePanel && !b.weatherOn)
        #expect(b.briefSettings(weather: nil).clocks.map(\.name) == ["B"], "an unknown zone is not shown")
    }

    @Test func cityNamesSuggestTheirZone() {
        #expect(WorldClockPreference.guessZone("New York") == "America/New_York")
        #expect(WorldClockPreference.guessZone("lisbon") == "Europe/Lisbon")
        #expect(WorldClockPreference.guessZone("xx") == nil)
    }

    @Test func youAndFavouriteWritersPersist() throws {
        let h = try SettingsHarness()
        try FavouritePreferences.save(Favourites(creators: [Creator(match: "found@example.test", name: "Found", source: "derived", on: true)]), to: h.store)
        let m = h.model
        m.context.about = ["  Has two children ", "", "Has two children"]
        m.context.names = ["Ana"]
        m.saveYou()
        m.addWriter(match: "letters@example.test", name: "The Letter")
        m.addWriter(match: "LETTERS@example.test", name: "dup")
        m.removeWriter("found@example.test")
        #expect(m.favourites.creators.first { $0.match == "found@example.test" }?.on == false, "a found writer is switched off, not deleted")
        m.setWriter("found@example.test", on: true)
        m.removeWriter("letters@example.test")
        m.addWriter(match: "kept@example.test", name: "")

        let again = h.reopened()
        #expect(again.context.about == ["Has two children"] && again.context.names == ["Ana"])
        #expect(again.favourites.creators.map(\.match) == ["found@example.test", "kept@example.test"])
        #expect(again.favourites.creators.map(\.on) == [true, true])
        #expect(again.favourites.creators.last?.source == "manual")
        #expect(h.calls.contains("profile"))
        // What the summary engine is given.
        #expect(ProfilePreferences.load(from: h.store).about == ["Has two children"])
    }

    @Test func manualWritersSurviveTheFavouritesRefresh() throws {
        let h = try SettingsHarness()
        h.model.addWriter(match: "kept@example.test", name: "Kept")
        try RuntimeStore(h.store).runPipeline(now: 1_780_000_000)
        #expect(FavouritePreferences.load(from: h.store).creators.map(\.match) == ["kept@example.test"])
    }

    @Test func accountsFoldersArchiveAndDrafts() async throws {
        let h = try SettingsHarness()
        let m = h.model
        m.addingAccount = true
        m.form.address = "reader@example.test"
        m.form.password = "good-app-password"
        await m.testAndAdd()
        #expect(m.accounts.map(\.id) == ["icloud"] && !m.addingAccount)
        #expect(m.serverFolders["icloud"] == ["Archive", "INBOX", "Projects"])

        m.setSync(false, folder: "Archive", account: "icloud")
        m.setSync(true, folder: "Projects", account: "icloud")
        m.setArchiveFolder("Archive/2026", account: "icloud")
        m.setDraftsFolder("Projects/Drafts", account: "icloud")
        let a = try #require(try MailAccounts.load(from: h.store).first)
        #expect(a.folders.first { $0.name == "Archive" }?.sync == false)
        #expect(!a.folders.contains { $0.name == "Junk" || $0.name == "Archive/2025" }, "only folders the server listed are kept")
        #expect(a.folders.first { $0.name == "Projects" }?.role == .filed, "an unknown folder is a filed folder, not archive (3 December 2026)")
        #expect(a.folder(.archive)?.name == "Archive/2026", "the chosen folder is where Archive moves mail")
        #expect(a.folder(.drafts)?.name == "Projects/Drafts" && a.folders.filter { $0.role == .drafts }.count == 1)
        #expect(a.folder(.drafts)?.sync == false, "drafts are written to, never read")
        #expect(h.calls.filter { $0 == "accounts" }.count == 4)

        await m.readFolders("icloud")
        #expect(m.notice == nil)
        m.removeAccount("icloud")
        #expect(m.accounts.isEmpty && h.calls.contains("remove"))
        #expect(m.notice?.contains("mailbox was not touched") == true)
    }

    @Test func modelChoicesSaveOnlyWithConsentAndKeepTheFirstConsentDate() throws {
        let h = try SettingsHarness()
        let m = h.model
        #expect(!m.modelsDirty)
        m.summary.place = .withAPIKey
        m.summary.choose(provider: .openAI)
        m.summary.apiKey = "sk-synthetic"
        #expect(m.modelsDirty && m.modelsMissing != nil)
        m.saveModels()
        #expect(try ModelRouteSetting.load(from: h.store) == nil, "nothing saved without the box ticked")
        #expect(h.secrets.all.isEmpty)
        m.summary.consentTicked = true
        m.saveModels()
        let saved = try #require(try ModelRouteSetting.load(from: h.store))
        #expect(saved.route.kind == .openAI && saved.consent?.acceptedAt == h.now)
        #expect(h.secrets.all[saved.route.keychainAccount] == "sk-synthetic")
        #expect(m.summary.keySaved && m.summary.apiKey.isEmpty && !m.modelsDirty)

        // Changing only the model later keeps the consent given the first time.
        let later = try SettingsHarness(store: h.store, secrets: h.secrets)
        let m2 = later.model
        m2.summary.providerModel = "gpt-6.2-sol"
        #expect(m2.modelsDirty && m2.modelsMissing == nil)
        m2.saveModels()
        let resaved = try #require(try ModelRouteSetting.load(from: h.store))
        #expect(resaved.route.model == "gpt-6.2-sol" && resaved.consent?.acceptedAt == h.now)
        #expect(later.calls.contains("models"))
    }

    @Test func aShadowChoiceIsSavedWithTheModels() throws {
        let h = try SettingsHarness()
        let m = h.model
        m.classifier.shadow = .rules
        m.saveModels()
        #expect(ClassifierSetting.load(from: h.store) == ClassifierSetting(primary: .gliner, shadow: .rules))
        #expect(h.reopened().classifier.shadow == .rules)
    }
}

// MARK: - Compare

@Suite struct CompareReportTests {
    static let now: Timestamp = 1_780_000_000

    static func row(_ id: Int64, _ classifier: String, needs: String, shadow: Bool = false, ms: Int = 50, abstain: Bool = false) -> ClassificationStore.Row {
        let answers = ["needs": ["reply": needs == "reply" ? 0.8 : 0.1, "action": needs == "action" ? 0.8 : 0.1, "none": needs == "none" ? 0.8 : 0.1]]
        return ClassificationStore.Row(messageID: id, classification: Classification(
            classifier: ClassifierID(classifier), questionSet: "v1", modelRevision: "r", answers: answers,
            abstained: abstain ? ["sender": "refused"] : [:], latencyMs: ms), shadow: shadow, created: 0)
    }

    @Test func measuresEachClassifierAgainstBehaviour() {
        // Mail 1 replied, 2 opened, 3 and 4 ignored and old, 5 new.
        let ts: [Int64: Timestamp] = [1: Self.now - 5 * 86_400, 2: Self.now - 4 * 86_400, 3: Self.now - 3 * 86_400, 4: Self.now - 3 * 86_400, 5: Self.now - 3_600]
        let b = CompareReport.Behaviour(replied: [1], engaged: [2], ts: ts)
        let rows = [
            Self.row(1, "gliner/x", needs: "reply", ms: 70), Self.row(2, "gliner/x", needs: "none", ms: 80),
            Self.row(3, "gliner/x", needs: "action", ms: 60), Self.row(4, "gliner/x", needs: "none", ms: 90),
            Self.row(5, "gliner/x", needs: "reply", ms: 100, abstain: true),
            Self.row(1, "openAIDecisions/gpt", needs: "none", shadow: true, ms: 400), Self.row(2, "openAIDecisions/gpt", needs: "reply", shadow: true, ms: 500),
        ]
        let report = CompareReport.compute(rows, behaviour: b, now: Self.now)
        #expect(report.map(\.classifier) == ["gliner/x", "openAIDecisions/gpt"])
        let g = report[0], o = report[1]
        #expect(g.labelled == 5 && g.replied == 1 && g.repliedCaught == 1 && g.repliedMissed == 0)
        #expect(g.engaged == 2 && g.surfacedEngaged == 50)
        #expect(g.ignored == 2 && g.flaggedIgnored == 50)
        #expect(g.medianLatencyMs == 80 && g.abstentions == 1 && g.isLocal && !g.shadow)
        #expect(abs(g.flaggedPerDay - 3.0 / 5.0) < 1e-9)
        #expect(o.shadow && !o.isLocal && o.repliedCaught == 0 && o.repliedMissed == 1 && o.surfacedEngaged == 50)
        #expect(o.ignored == 0 && o.flaggedIgnored == nil)
    }

    @Test @MainActor func readsBehaviourFromTheStore() async throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([PrototypeImportTests.message("a@example.test", from: "x@example.test", uid: 1)], now: Self.now)
        let id = try #require(try store.message(mid: "a@example.test")?.id)
        try store.appendFeedback(kind: "open", msgID: id, now: Self.now)
        try await ClassificationStore(store.db).save(Self.row(id, "rules/1", needs: "reply").classification, messageID: id, shadow: false)
        let report = try await CompareReport.load(store, now: Self.now)
        #expect(report.count == 1 && report[0].engaged == 1 && report[0].surfacedEngaged == 100)
    }
}

// MARK: - Privacy, export, wipe

@MainActor @Suite struct DataControlTests {
    @Test func saysWhatLeavesTheMacPerRoute() throws {
        let consent = try #require(CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI."))
        let lines = PrivacyReport.lines(accounts: [.iCloud(username: "reader@example.test")],
                                        classifier: ClassifierSetting(primary: .openAIDecisions, consents: [consent]),
                                        summaries: ModelRouteSetting(route: .llamaCpp(model: "q")),
                                        brief: BriefPreferences(weatherOn: true, weatherPlace: "Lisbon"), glinerInstalled: false)
        #expect(lines.first { $0.title.hasPrefix("Mail") }?.kind == .provider)
        #expect(lines.first { $0.title.hasPrefix("Sorting model ·") }?.kind == .leaves)
        #expect(lines.first { $0.title.hasPrefix("Sorting model ·") }?.detail.contains("Items are sent to OpenAI") == true)
        #expect(lines.first { $0.title.hasPrefix("Assistant model") }?.kind == .stays)
        #expect(lines.first { $0.title == "Weather" }?.kind == .leaves)

        let quiet = PrivacyReport.lines(accounts: [], classifier: ClassifierSetting(), summaries: nil, brief: BriefPreferences(), glinerInstalled: true)
        #expect(quiet.allSatisfy { $0.kind == .stays }, "the default setup sends nothing anywhere")

        let groups = PrivacyReport.grouped(lines)
        #expect(groups.map(\.kind) == [.leaves, .provider, .stays])
        #expect(groups[0].lines.allSatisfy { $0.kind == .leaves })
        #expect(groups[1].lines.allSatisfy { $0.kind == .provider })
        #expect(groups[2].lines.allSatisfy { $0.kind == .stays })

        let quietGroups = PrivacyReport.grouped(quiet)
        #expect(quietGroups.first?.kind == .leaves && quietGroups.first?.lines.isEmpty == true)
        #expect(quietGroups.last?.kind == .stays && quietGroups.last?.lines.count == quiet.count)
    }

    static func populated() throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try store.record([PrototypeImportTests.message("a@example.test", from: "x@example.test", uid: 1)], now: 1_780_000_000)
        let id = try #require(try store.message(mid: "a@example.test")?.id)
        try store.appendFeedback(kind: "teach_imp", msgID: id, sender: "x@example.test", now: 1_780_000_000)
        try store.appendWriteLog(WriteLogEntry(ts: 1_780_000_000, account: "icloud", folder: "INBOX", uid: 1, action: "+Flagged", result: "ok"))
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        try store.setSetting("sync:icloud:INBOX", "{}")
        try OnboardingRecord.markComplete(store)
        return store
    }

    @Test func exportHasSettingsTeachingAndTheLogButNoMail() throws {
        let store = try Self.populated()
        let json = String(decoding: try DataExport.json(store, now: Date(timeIntervalSince1970: 1_780_000_000)), as: UTF8.self)
        #expect(json.contains("counterphase-export-1") && json.contains("teach_imp") && json.contains("+Flagged"))
        #expect(json.contains("mail.accounts"))
        #expect(!json.contains("sync:icloud"), "no sync cursors")
        #expect(!json.contains("Synthetic"), "no subject or snippet")
    }

    @Test func wipeDeletesEverythingAndBringsOnboardingBack() throws {
        let store = try Self.populated()
        let secrets = MemorySecrets(["imap:reader@example.test@imap.mail.me.com": "pw", "apikey.counterphase.openAI": "sk"])
        let dir = FileManager.default.temporaryDirectory.appending(path: "wipe-models-\(UUID().uuidString)")
        let models = GLiNERModelStore(root: dir)
        try FileManager.default.createDirectory(at: models.directory, withIntermediateDirectories: true)
        try Data("weights".utf8).write(to: models.directory.appending(path: "config.json"))

        let h = try SettingsHarness(store: store, secrets: secrets, models: models)
        h.model.wipeAll()

        let counts = try store.db.read { db in
            // The search index's shadow tables keep their bookkeeping rows; the index itself (search_fts) is counted.
            try String.fetchAll(db, sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'grdb_%' AND name NOT LIKE 'search_fts_%'")
                .map { try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM \"\($0)\"") ?? 0 }
        }
        #expect(counts.allSatisfy { $0 == 0 })
        #expect(secrets.all.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: models.directory.path))
        #expect(!OnboardingRecord.isComplete(store))
        #expect(h.calls.contains("wiped"))
        #expect(h.model.accounts.isEmpty && h.model.notice?.contains("mailboxes were not touched") == true)
        // The store still works afterwards.
        try MailAccounts.save([.gmail(username: "new@example.test")], to: store)
        #expect(try MailAccounts.load(from: store).count == 1)
    }
}
