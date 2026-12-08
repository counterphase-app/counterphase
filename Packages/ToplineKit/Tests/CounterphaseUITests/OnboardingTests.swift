// Onboarding's state machine (five steps: the four of 3 December 2026 and Interests, 4 December 2026): the order and its conditions, "Use recommended", Outlook's
// one-click sign-in and its client id (built-in, override, missing), the model and its download (on Continue, or
// "Download later"), the key test, the silent defaults (you and where files go), the Ready step, the app-password help,
// and a replay that saves nothing until it is finished. Then consent on every cloud route, local server detection and
// the prototype import. On fakes only: nothing reaches a server, the Keychain, EventKit or a real data folder.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

// MARK: - Fakes

final class MemorySecrets: SecretWriting, SecretWiping, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String]
    init(_ values: [String: String] = [:]) { self.values = values }
    func get(_ account: String) throws -> String? { lock.withLock { values[account] } }
    func set(_ value: String, for account: String) throws { lock.withLock { values[account] = value } }
    func delete(_ account: String) throws { lock.withLock { values[account] = nil } }
    func deleteAll() throws { lock.withLock { values = [:] } }
    var all: [String: String] { lock.withLock { values } }
}

/// Accepts one password; lists a fixed set of folders.
struct FakeConnection: ConnectionTesting {
    var password = "good-app-password"
    func test(_ account: MailAccount, password: String) async -> ConnectionTestResult {
        password == self.password
            ? ConnectionTestResult(ok: true, found: ["INBOX"], missing: [], serverFolders: ["Archive", "INBOX", "Projects"])
            : ConnectionTestResult(ok: false, error: "the server refused the login")
    }
}

/// Answers on the ports it was given.
struct FakeProber: LocalServerProbing {
    var answers: [Int: [String]]
    func models(at base: URL) async -> [String]? { base.port.flatMap { answers[$0] } }
}

/// The keys a fake provider was asked about. Any key with "bad" in it is refused.
final class KeyChecks: @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [String] = []
    func check(_ route: ModelRoute, _ key: String) -> String? {
        lock.withLock { seen.append(key) }
        return key.contains("bad") ? "\(route.providerName) did not accept that key. Check that it was copied whole." : nil
    }
    var keys: [String] { lock.withLock { seen } }
}

@MainActor final class OnboardingHarness {
    let store: CounterphaseStore
    let secrets = MemorySecrets()
    let keyChecks = KeyChecks()
    var pulls = 0
    var finished = 0
    var modelsChanged = 0
    var profileChanges = 0
    var settingsOpened = 0
    /// Every sources-changed signal the flow posted, in order.
    var changes: [SourceChange] = []
    var pull = PullStatus(running: true, messages: 0)
    var reminders: EventKitPermission = .notDetermined
    var calendar: EventKitPermission = .notDetermined
    var asked: [String] = []
    var folderRuns: [FolderSetupChoice] = []
    var owner = OwnerIdentity()
    var look = FirstLook()
    /// The Microsoft sign-ins asked for: each account's address and the client id it carried.
    var signIns: [(address: String, clientID: String?)] = []
    var flow: OnboardingFlow!

    init(servers: [Int: [String]] = [8080: ["qwen-9b"]], apple: Bool = false, gliner: Bool = false,
         mode: OnboardingMode = .firstRun, store existing: CounterphaseStore? = nil, folders: FolderSetupChoice? = nil,
         languages: [String] = ["en-GB"], region: String = "GB", systemName: String = "Sam Reader",
         onDevice: OnDeviceSetup.Services? = nil, outlookOverride: String? = nil,
         configure: (inout OnboardingServices) -> Void = { _ in }) throws {
        store = try existing ?? CounterphaseStore.inMemory()
        let store = store, secrets = secrets, keyChecks = keyChecks
        var services = OnboardingServices(
            store: store, secrets: secrets, connection: FakeConnection(),
            saveAccount: { account, password in
                try MailAccounts.save(((try? MailAccounts.load(from: store)) ?? []) + [account], to: store)
                if !password.isEmpty { try secrets.set(password, for: "imap:\(account.username)") }
            },
            glinerInstalled: { gliner },
            installGLiNER: { progress in progress(0.5); progress(1) },
            detector: LocalServerDetector(prober: FakeProber(answers: servers)),
            appleAvailable: { apple },
            reminders: { [unowned self] ask in await MainActor.run { if ask { self.asked.append("reminders"); self.reminders = .granted }; return self.reminders } },
            calendar: { [unowned self] ask in await MainActor.run { if ask { self.asked.append("calendar"); self.calendar = .granted }; return self.calendar } },
            modelsChanged: { [unowned self] in self.modelsChanged += 1 },
            startPull: { [unowned self] in self.pulls += 1 },
            pullStatus: { [unowned self] in self.pull },
            finish: { [unowned self] in self.finished += 1 },
            now: { Date(timeIntervalSince1970: 1_780_000_000) })
        services.setUpFolders = { [unowned self] choice in
            self.folderRuns.append(choice)
            return choice == .useDefault ? (true, "Files go to Documents/Counterphase.") : (false, "No folder chosen.")
        }
        services.currentFolders = { folders }
        services.testKey = { route, key in keyChecks.check(route, key) }
        services.owner = { [unowned self] in self.owner }
        services.systemName = { systemName }
        services.languages = { languages }
        services.region = { region }
        services.sourcesChanged = { [weak self] in self?.changes.append($0) }
        services.profileChanged = { [unowned self] in self.profileChanges += 1 }
        services.firstLook = { [unowned self] in self.look }
        services.openSettings = { [unowned self] in self.settingsOpened += 1 }
        services.outlookOverride = { outlookOverride }
        services.signInOutlook = { [unowned self] account in
            self.signIns.append((account.username, account.oauthClientID))
            return ConnectionTestResult(ok: true, found: ["INBOX"], missing: [], serverFolders: ["INBOX", "Archive"])
        }
        if let onDevice { services.onDevice = OnDeviceSetup(services: onDevice) }
        configure(&services)
        flow = OnboardingFlow(services: services, mode: mode)
    }

    /// Continues until `step` shows, or a step refuses to be left. Connect is left with "Later" when no mail is
    /// connected.
    func reach(_ step: OnboardingStep) async {
        var tries = 0
        while flow.step != step, tries < 8 {
            let before = flow.step
            if before == .connect && flow.accounts.isEmpty { await flow.skipAccounts() } else { await flow.next() }
            if flow.step == before { return }
            tries += 1
        }
    }

    /// Adds a mail account through the form on Connect.
    func addAccount(_ address: String = "reader@example.test", provider: MailAccount.Provider = .icloud) async {
        flow.form.provider = provider
        flow.form.address = address
        flow.form.password = "good-app-password"
        await flow.connect()
    }

    /// A store that has been through onboarding once: one account, both models on this Mac, a profile.
    static func setUpStore() throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        try ClassifierSetting(primary: .gliner).save(to: store)
        try ModelRouteSetting(route: .llamaCpp(model: "old-model")).save(to: store)
        try OwnerProfile(name: "Sam Reader", addresses: ["reader@example.test"], language: "en-GB", region: "GB").save(to: store)
        try ProfilePreferences.save(ReaderContext(about: ["Grows tomatoes"], interests: ["Science", "local history"]), to: store)
        return store
    }
}

// MARK: - State machine

@MainActor @Suite struct OnboardingFlowTests {
    @Test func sixStepsInOneOrderInEveryRun() throws {
        #expect(OnboardingStep.allCases == [.welcome, .connect, .interests, .models, .agents, .ready])
        #expect(try OnboardingHarness().flow.steps == [.welcome, .connect, .interests, .models, .agents, .ready])
        #expect(try OnboardingHarness(mode: .replay, store: OnboardingHarness.setUpStore()).flow.steps == OnboardingStep.allCases,
                "a replay walks the same six steps")
        #expect(OnboardingStep.allCases.map(\.title) == ["Welcome", "Connect", "Interests", "Model", "Agents", "Ready"])
    }

    @Test func aFreshInstallWalksToTheBriefOnRecommendedChoices() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        #expect(f.step == .welcome && f.primaryTitle == "Get started" && f.canContinue && f.index == 0)
        await f.primary()

        #expect(f.step == .connect && !f.canContinue && f.hint == "Connect your mail, or choose Later.")
        #expect(f.reminders == .notDetermined && h.asked.isEmpty, "reading the state does not show a prompt")
        await f.primary()
        #expect(f.step == .connect && f.error != nil, "mail is the one thing that needs input")
        f.form.provider = .gmail
        f.form.address = "reader@example.test"
        f.form.password = "wrong"
        await f.connect()
        #expect(f.accounts.isEmpty)
        guard case .failed = f.form.test else { Issue.record("a refused login is a failure"); return }
        f.form.password = "good-app- password "   // spaces as Google shows them are dropped
        await f.connect()
        #expect(f.accounts.map(\.id) == ["gmail"])
        #expect(try MailAccounts.load(from: h.store).first?.host == "imap.gmail.com")
        #expect(f.form.provider == .icloud, "the form resets and offers the other provider")
        #expect(f.canContinue && f.primaryTitle == "Continue")
        await f.primary()
        #expect(h.asked == ["reminders", "calendar"], "the switches that are on ask macOS")

        #expect(f.step == .interests && f.canContinue && f.primaryTitle == "Continue" && !f.offersRecommended)
        await f.primary()
        #expect(ProfilePreferences.load(from: h.store).interests.isEmpty && h.profileChanges == 0, "nothing chosen, nothing saved")

        #expect(f.step == .models)
        #expect(f.servers.map(\.name) == ["llama.cpp"] && f.summary.serverModel == "qwen-9b", "the found model is suggested")
        #expect(f.place == .onThisMac && f.isRecommended && f.primaryTitle == "Use recommended" && !f.offersRecommended)
        await f.primary()
        #expect(ClassifierSetting.load(from: h.store).primary == .gliner)
        let route = try #require(try ModelRouteSetting.load(from: h.store))
        #expect(route.route.isLocal && route.consent == nil && route.route.model == "qwen-9b")
        #expect(h.secrets.all.keys.sorted() == ["imap:reader@example.test"] && h.modelsChanged >= 1)

        #expect(f.step == .agents && !f.handoverEnabled && f.canContinue && f.primaryTitle == "Continue")
        await f.primary()
        #expect(!StoreKnowledgeServices.loadSettings(h.store).handoverEnabled, "Hand to agent stays off by default")

        #expect(f.step == .ready && h.pulls == 1)
        #expect(OwnerProfile.load(from: h.store) == OwnerProfile(name: "Sam Reader", addresses: ["reader@example.test"], language: "en-GB", region: "GB"),
                "you is filled in silently before the pull")
        #expect(h.folderRuns == [.useDefault] && f.folderChoice == .useDefault, "and the default folder")
        #expect(!f.canContinue && f.pull.running && f.look == nil)
        f.back()
        #expect(f.step == .ready, "no going back once the pull started")
        f.openSettings()
        #expect(h.settingsOpened == 1)
        h.look.needsYou = 3; h.look.held = 40
        h.pull = PullStatus(running: false, messages: 412)
        f.poll()
        #expect(f.canContinue && f.pull.messages == 412 && f.look?.held == 40 && f.primaryTitle == "Open the Brief")
        await f.primary()
        #expect(h.finished == 1)
    }

    @Test func theBriefCanOpenWhileThePullRuns() async throws {
        let h = try OnboardingHarness()
        await h.reach(.ready)
        #expect(!h.flow.canContinue && h.flow.pull.running)
        h.flow.finishNow()
        #expect(h.finished == 1)
    }

    @Test func useRecommendedPutsAChangedStepBackAndMovesOn() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        await h.addAccount()
        f.sources.reminders = false
        #expect(f.offersRecommended)
        await f.useRecommended()
        #expect(f.step == .interests && f.sources.isRecommended && h.asked == ["reminders", "calendar"])
        await h.reach(.models)

        f.choose(.cloud)
        #expect(f.offersRecommended && f.primaryTitle == "Continue" && !f.canContinue)
        await f.useRecommended()
        #expect(f.step == .agents && f.place == .onThisMac)
        #expect(try ModelRouteSetting.load(from: h.store)?.route.isLocal == true)
        #expect(h.secrets.all.keys.allSatisfy { $0.hasPrefix("imap:") }, "no model key was stored")
    }

    @Test func mailCanBeSetUpLater() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        await f.skipAccounts()
        #expect(f.step == .interests && !f.sources.mail && f.accounts.isEmpty)
        f.back()
        #expect(f.step == .connect)
        await h.reach(.ready)
        #expect(f.step == .ready, "every later step can be left without input")
        #expect(OwnerProfile.load(from: h.store)?.addresses == [], "no account, no address")
    }

    @Test func aSwitchedOffSourceIsNotAskedFor() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        await h.addAccount()
        await f.setCalendar(false)
        await f.setReminders(true)
        #expect(h.asked == ["reminders"], "switching one on asks at once")
        await f.next()
        #expect(f.step == .interests && h.asked == ["reminders"] && f.calendar == .notDetermined)
    }

    @Test func aResumedFirstRunStartsAfterConnect() async throws {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        let h = try OnboardingHarness(store: store)
        #expect(h.flow.step == .interests && h.flow.canContinue, "mail is already connected")
        h.flow.back()
        #expect(h.flow.step == .connect && h.flow.accounts.count == 1, "Back shows the account as connected")
    }

    @Test func aConnectedAccountKeepsOnlyTheFoldersItsServerListed() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        f.form.address = "reader@example.test"
        f.form.password = "good-app-password"
        await f.connect()
        let saved = try #require(try MailAccounts.load(from: h.store).first)
        #expect(saved.folders.map(\.name) == ["INBOX", "Archive"], "no default folders the mailbox does not have")
    }

    @Test func addAnywayAfterAFailedTest() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        f.form.address = "reader@example.test"
        f.form.password = "unknown"
        await f.connect()
        f.addWithoutTest()
        #expect(f.accounts.map(\.id) == ["icloud"])
        await h.addAccount("second@example.test")
        #expect(f.accounts.map(\.id) == ["icloud", "icloud2"], "ids stay unique")
        f.form.address = "Second@example.test"
        #expect(f.formIsConnected, "an account is never added twice")
    }

    @Test func appPasswordHelpLinksToTheProviderAndOutlookHasNoLink() {
        var form = AccountForm()
        form.provider = .gmail
        #expect(form.passwordHelp.link?.url.host == "myaccount.google.com")
        form.provider = .icloud
        #expect(form.passwordHelp.link?.url.host == "account.apple.com")
        form.provider = .outlook
        #expect(form.passwordHelp.link == nil, "the help pages are gone; nothing links to them")
    }
}

// MARK: - Outlook / Hotmail

@MainActor @Suite struct OnboardingOutlookTests {
    static let builtIn = "11111111-2222-3333-4444-555555555555"
    static let own = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

    @Test func theClientIDIsTheOverrideThenTheBuiltInOne() {
        #expect(OutlookClientID.resolve(override: nil, builtIn: Self.builtIn)! == (Self.builtIn, .builtIn))
        #expect(OutlookClientID.resolve(override: Self.own, builtIn: Self.builtIn)! == (Self.own, .override))
        #expect(OutlookClientID.resolve(override: "  \(Self.own) ", builtIn: nil)! == (Self.own, .override))
        #expect(OutlookClientID.resolve(override: "not-a-guid", builtIn: Self.builtIn)! == (Self.builtIn, .builtIn), "a typo falls back")
        #expect(OutlookClientID.resolve(override: nil, builtIn: nil) == nil)
        #expect(OutlookClientID.resolve(override: "", builtIn: "$(COUNTERPHASE_MS_CLIENT_ID)") == nil, "an unexpanded build setting")
        #expect(OutlookClientID.resolve(override: nil, builtIn: "00000000-0000-0000-0000-000000000000") == nil, "the example file's zero GUID")
        #expect(OutlookClientID.builtIn == nil, "the test runner has no Info.plist id")
    }

    @Test func outlookSignsInWithOneClickOnTheBuiltInID() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        f.form.provider = .outlook
        f.form.builtInClientID = Self.builtIn
        f.form.address = "reader@hotmail.example"
        #expect(f.form.outlookIsOneClick && f.form.canTest && f.form.clientID.isEmpty, "no password, no client id to type")
        #expect(f.form.passwordHelp.link == nil)
        await f.connect()
        #expect(h.signIns.map(\.address) == ["reader@hotmail.example"] && h.signIns.first?.clientID == Self.builtIn)
        let saved = try #require(try MailAccounts.load(from: h.store).first)
        #expect(saved.provider == .outlook && saved.oauthClientID == Self.builtIn && saved.id == "outlook")
        #expect(h.secrets.all.isEmpty, "no password is kept")
        #expect(f.canContinue)
    }

    @Test func theReadersOwnIDOverridesTheBuiltInOne() async throws {
        let h = try OnboardingHarness(outlookOverride: Self.own)
        let f = h.flow!
        await h.reach(.connect)
        f.form.provider = .outlook
        f.form.builtInClientID = Self.builtIn
        f.form.address = "reader@outlook.example"
        #expect(f.form.outlookClientID! == (Self.own, .override))
        await f.connect()
        #expect(h.signIns.first?.clientID == Self.own)
    }

    @Test func withoutAnyIDOutlookExplainsTheSetupAndNothingBreaks() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.connect)
        f.form.provider = .outlook
        f.form.builtInClientID = nil
        f.form.address = "reader@hotmail.example"
        #expect(!f.form.canTest && !f.form.outlookIsOneClick && f.form.outlookClientID == nil)
        #expect(f.form.passwordHelp.text.contains("needs a one-time setup") && f.form.passwordHelp.link == nil)
        await f.connect()
        f.addWithoutTest()
        #expect(h.signIns.isEmpty && f.accounts.isEmpty && f.form.test == .idle, "nothing is tried")
        await f.skipAccounts()
        #expect(f.step == .interests, "Later still works")
    }

    @Test func aFailedSignInIsSaidPlainlyAndAddsNothing() async throws {
        let h = try OnboardingHarness(configure: { s in
            s.signInOutlook = { _ in throw CancellationError() }
        })
        let f = h.flow!
        await h.reach(.connect)
        f.form.provider = .outlook
        f.form.builtInClientID = Self.builtIn
        f.form.address = "reader@hotmail.example"
        await f.connect()
        #expect(f.form.test == .failed("the Microsoft sign-in did not finish") && f.accounts.isEmpty)
    }
}

// MARK: - Your models

@MainActor @Suite struct OnboardingModelTests {
    @Test func appleIsRecommendedWhenNoServerRuns() async throws {
        let h = try OnboardingHarness(servers: [:], apple: true)
        let f = h.flow!
        await h.reach(.models)
        #expect(f.servers.isEmpty && f.summary.local == .apple && f.isRecommended)
        await f.primary()
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .appleOnDevice)
    }

    @Test func withNothingOnThisMacTheBuiltInModelIsRecommended() async throws {
        let h = try OnboardingHarness(servers: [:])
        try ModelRouteSetting(route: .llamaCpp(model: "old")).save(to: h.store)
        let f = h.flow!
        await h.reach(.models)
        #expect(f.summary.local == .builtIn && f.isRecommended && f.canContinue)
        await f.primary()
        #expect(f.step == .agents)
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .builtIn)
        #expect(ClassifierSetting.load(from: h.store).primary == .gliner)
    }

    @Test func whereNeitherCanRunTheAssistantWaitsAndSortingStillWorks() async throws {
        let h = try OnboardingHarness(servers: [:], onDevice: .fixed(apple: { .unsupported }, supported: false))
        try ModelRouteSetting(route: .llamaCpp(model: "old")).save(to: h.store)
        let f = h.flow!
        await h.reach(.models)
        #expect(f.summary.place == .notNow && f.isRecommended && f.canContinue && f.downloadBytes == 358_769_061)
        await f.primary()
        #expect(f.step == .agents)
        #expect(try ModelRouteSetting.load(from: h.store) == nil)
        #expect(ClassifierSetting.load(from: h.store).primary == .gliner)
    }

    @Test func theSuggestedModelIsOneThatCanWrite() async throws {
        #expect(OnboardingFlow.suggestedModel(["nomic-embed-text", "bge-m3", "qwen-9b", "llama3.1:8b"]) == "qwen-9b")
        #expect(OnboardingFlow.suggestedModel(["nomic-embed-text", "whisper-large"]) == nil)
        let h = try OnboardingHarness(servers: [11434: ["nomic-embed-text"], 1234: ["writer-7b"]])
        await h.reach(.models)
        #expect(h.flow.suggestion?.server.name == "LM Studio" && h.flow.summary.serverModel == "writer-7b")
    }

    @Test func theSortingModelDownloadsByItself() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.ready)
        for _ in 0..<200 where !f.glinerInstalled { await Task.yield() }
        #expect(f.glinerInstalled && f.glinerError == nil)
    }

    @Test func aCloudKeyIsTestedBeforeItIsSaved() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.models)
        f.choose(.cloud)
        #expect(f.place == .cloud && f.classifier.primary == .gliner, "sorting stays on this Mac")
        #expect(!f.canContinue && f.hint == "Paste the API key.")
        f.summary.apiKey = "sk-bad-synthetic"
        #expect(f.hint?.hasPrefix("Tick the box") == true)
        await f.next()
        #expect(f.step == .models && f.error != nil && h.keyChecks.keys.isEmpty, "nothing is sent before the box is ticked")

        f.summary.consentTicked = true
        await f.testKey()
        guard case .failed(let why) = f.keyTest else { Issue.record("a refused key fails the test"); return }
        #expect(why.hasPrefix("Anthropic did not accept that key."))
        await f.next()
        #expect(f.step == .models && f.error == why)
        #expect(try ModelRouteSetting.load(from: h.store) == nil && h.secrets.all.isEmpty, "a refused key is never stored")

        f.summary.apiKey = "sk-synthetic"
        #expect(f.keyTest == .idle, "a test belongs to one key")
        await f.next()     // Continue tests the key itself
        #expect(f.step == .agents && h.keyChecks.keys.last == "sk-synthetic")
        let saved = try #require(try ModelRouteSetting.load(from: h.store))
        #expect(saved.route == .anthropic() && saved.consent?.host == saved.route.host)
        #expect(saved.consent?.provider == "Anthropic")
        #expect(h.secrets.all[saved.route.keychainAccount] == "sk-synthetic")
        #expect(ClassifierSetting.load(from: h.store).primary == .gliner)
    }

    @Test func aKeyThatCouldNotBeCheckedCanBeKeptAnyway() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.models)
        f.choose(.cloud)
        f.summary.choose(provider: .openAI)
        f.summary.apiKey = "sk-bad-but-mine"
        f.summary.consentTicked = true
        await f.testKey()
        f.useKeyAnyway()
        #expect(f.keyTest == .accepted && f.canContinue)
        await f.next()
        #expect(f.step == .agents && h.keyChecks.keys.count == 1, "it is not tested again")
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .openAI())
    }

    @Test func goingBackToThisMacRestoresTheLocalModel() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.models)
        f.choose(.cloud)
        f.summary.apiKey = "sk-synthetic"
        f.choose(.onThisMac)
        #expect(f.place == .onThisMac && f.summary.route == .llamaCpp(model: "qwen-9b") && f.isRecommended)
    }

    @Test func theKeyCheckAsksOnlyForTheModelList() throws {
        let anthropic = try #require(CloudKeyCheck.request(for: .anthropic(), key: "sk-synthetic"))
        #expect(anthropic.url?.absoluteString == "https://api.anthropic.com/v1/models" && anthropic.httpMethod == "GET" && anthropic.httpBody == nil)
        #expect(anthropic.value(forHTTPHeaderField: "x-api-key") == "sk-synthetic" && anthropic.value(forHTTPHeaderField: "anthropic-version") != nil)
        let openAI = try #require(CloudKeyCheck.request(for: .openAI(), key: "sk-synthetic"))
        #expect(openAI.url?.absoluteString == "https://api.openai.com/v1/models")
        #expect(openAI.value(forHTTPHeaderField: "Authorization") == "Bearer sk-synthetic")
        #expect(CloudKeyCheck.request(for: .openRouter(model: "m"), key: "k")?.url?.path.hasSuffix("/key") == true)
        #expect(CloudKeyCheck.request(for: .appleOnDevice, key: "k") == nil)
        #expect(CloudKeyCheck.problem(status: 200, provider: "OpenAI") == nil)
        #expect(CloudKeyCheck.problem(status: 401, provider: "OpenAI")?.contains("did not accept") == true)
        #expect(CloudKeyCheck.problem(status: 503, provider: "OpenAI")?.contains("503") == true)
    }

    @Test func theDownloadStartsOnContinueAndTheCardSaysSo() async throws {
        let h = try OnboardingHarness(servers: [:], onDevice: FakeOnDeviceMac(apple: .unsupported).services)
        let f = h.flow!
        await h.reach(.models)
        #expect(f.downloadBytes > 0 && f.offersDownloadLater)
        #expect(f.downloadLine(for: .onThisMac) == "\(ByteSize.text(f.downloadBytes)) download on Continue")
        #expect(f.downloadLine(for: .cloud) == "\(ByteSize.text(358_769_061)) download on Continue",
                "the cloud card still downloads the sorting model")
        #expect(f.glinerProgress == nil && f.downloadParts.isEmpty, "nothing starts before Continue")
        await f.primary()
        #expect(f.step == .agents && f.downloadParts == [.gliner, .builtIn] && !f.downloadDeferred)
        await settle { f.glinerInstalled && f.onDevice.builtInReady }
        #expect(f.glinerInstalled && f.onDevice.builtInReady)
    }

    @Test func downloadLaterMovesOnWithoutDownloading() async throws {
        let mac = FakeOnDeviceMac(apple: .unsupported)
        let h = try OnboardingHarness(servers: [:], onDevice: mac.services)
        let f = h.flow!
        await h.reach(.models)
        await f.downloadLater()
        #expect(f.step == .agents && f.downloadDeferred && f.downloadParts.isEmpty)
        try await Task.sleep(for: .milliseconds(30))
        #expect(!f.glinerInstalled && f.glinerProgress == nil && mac.calls.isEmpty, "Download later: nothing starts")
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .builtIn, "the choice is saved; it waits for the model")
    }

    @Test func downloadLaterThatCannotLeaveTheStepIsForgotten() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.models)
        f.choose(.cloud)     // no key yet: the step cannot be left
        await f.downloadLater()
        #expect(f.step == .models && !f.downloadDeferred, "Continue downloads again")
    }

    @Test func withEverythingHereTheCardSaysReadyAndNothingIsOffered() async throws {
        let h = try OnboardingHarness(gliner: true)
        await h.reach(.models)
        #expect(h.flow.downloadLine(for: .onThisMac) == "Ready" && !h.flow.offersDownloadLater, "a found server needs no download")
    }
}

// MARK: - Filled in silently: you and where files go; the Ready step

@MainActor @Suite struct OnboardingProfileTests {
    @Test func youIsFilledInSilentlyFromTheAccountsAndTheMacsLanguage() async throws {
        let h = try OnboardingHarness(languages: ["fr-CH", "en-GB", "en-US"], region: "CH", systemName: "Mac Account")
        h.owner = OwnerIdentity(names: ["Sam Reader"], addresses: ["Sam@Example.test"])
        let f = h.flow!
        await h.reach(.connect)
        await h.addAccount()
        await h.reach(.ready)
        let saved = try #require(OwnerProfile.load(from: h.store))
        #expect(saved == OwnerProfile(name: "Sam Reader", addresses: ["reader@example.test", "sam@example.test"], language: "fr-CH", region: "CH"))
        #expect(f.profile == saved && h.profileChanges == 1)
        #expect(h.store.preference(SmartPreferences.key, default: SmartPreferences()).favouriteLanguages == ["fr", "en"],
                "mail in a language you read never offers Translate")
        let me = try RuntimeStore(h.store).ownerIdentity()
        #expect(me.names.first == "Sam Reader" && me.addresses.prefix(2) == ["reader@example.test", "sam@example.test"])
    }

    @Test func theMacAccountNameIsTheFallbackAndAnEditedLanguageListIsLeftAlone() async throws {
        let h = try OnboardingHarness(systemName: "Mac Account")
        try h.store.setSetting(SmartPreferences.key, json: SmartPreferences(favouriteLanguages: ["de"]))
        await h.reach(.ready)
        let saved = try #require(OwnerProfile.load(from: h.store))
        #expect(saved.name == "Mac Account" && saved.addresses.isEmpty && saved.language == "en-GB" && saved.region == "GB")
        #expect(h.store.preference(SmartPreferences.key, default: SmartPreferences()).favouriteLanguages == ["de"],
                "a languages list already edited is left alone")
    }

    @Test func aSavedProfileIsKeptAndOnlyNewAddressesAreAdded() async throws {
        let store = try CounterphaseStore.inMemory()
        try OwnerProfile(name: "Sam R", addresses: ["old@example.test"], language: "de-CH", region: "CH").save(to: store)
        let h = try OnboardingHarness(store: store, systemName: "Mac Account")
        await h.reach(.connect)
        await h.addAccount()
        await h.reach(.ready)
        #expect(OwnerProfile.load(from: h.store) == OwnerProfile(name: "Sam R", addresses: ["old@example.test", "reader@example.test"],
                                                                  language: "de-CH", region: "CH"))
    }

    @Test func theDefaultFolderIsSetSilentlyOnlyWhenNoneIsChosen() async throws {
        let fresh = try OnboardingHarness()
        await fresh.reach(.ready)
        #expect(fresh.folderRuns == [.useDefault] && fresh.flow.folderChoice == .useDefault)

        let chosen = try OnboardingHarness(folders: .obsidian)
        await chosen.reach(.ready)
        #expect(chosen.folderRuns.isEmpty && chosen.flow.folderChoice == .obsidian, "a folder already chosen is left alone")

        let refused = try OnboardingHarness(configure: { s in s.setUpFolders = { _ in (false, "macOS said no.") } })
        await refused.reach(.ready)
        #expect(refused.flow.step == .ready && refused.flow.error == nil && refused.flow.folderChoice == nil,
                "a refusal is not shown: the first save asks")
    }

    @Test func languageHelpers() {
        #expect(OwnerProfile.baseCode("en-GB") == "en" && OwnerProfile.baseCode("pt_BR") == "pt")
        #expect(OwnerProfile.readingCodes(["en-GB", "fr-CH", "en-US"]) == ["en", "fr"])
        #expect(OwnerProfile.languageName("fr-CH").contains("French") && OwnerProfile.regionName("CH") == "Switzerland")
        #expect(OwnerProfile.languageName("") == "Not set")
    }

    @Test func theFirstLookCountsWhatWasHeldAndWhy() {
        func item(_ id: Int64, _ category: MailCategory = .other, lane: Lane = .held, inbox: Bool = true) -> MailItem {
            MailItem(id: id, from: "Sender \(id)", subject: "Synthetic", ts: 1_780_000_000, inbox: inbox, category: category, lane: lane)
        }
        let look = FirstLook.make(from: [
            item(1, lane: .needsYou), item(2, .newsletter, lane: .worthReading),
            item(3, .newsletter), item(4, .newsletter), item(5, .receipt), item(6, .promotion, inbox: false),
        ])
        #expect(look.needsYou == 1 && look.worthReading == 1 && look.held == 3 && look.total == 5)
        #expect(look.groups.map(\.title) == ["Newsletters", "Receipts"] && look.groups.map(\.count) == [2, 1])
        #expect(look.groups.allSatisfy { !$0.why.isEmpty })
    }
}

// MARK: - Replay

@MainActor @Suite struct OnboardingReplayTests {
    @Test func aReplayIsOfferedInDebugBuildsOrBehindTheFlag() {
        #expect(OnboardingReplay.isAvailable(debugBuild: true, flag: false))
        #expect(OnboardingReplay.isAvailable(debugBuild: false, flag: true))
        #expect(!OnboardingReplay.isAvailable(debugBuild: false, flag: false))
    }

    /// Changes something at every step of a replay over a set-up store that has no folder yet.
    func changedReplay() async throws -> OnboardingHarness {
        let h = try OnboardingHarness(gliner: true, mode: .replay, store: OnboardingHarness.setUpStore())
        let f = h.flow!
        #expect(f.isReplay && f.summary.serverModel == "old-model" && f.accounts.count == 1, "a replay starts from what is set up")
        await h.reach(.connect)
        await h.addAccount("family@example.test", provider: .gmail)
        #expect(f.accounts.count == 2)
        await f.setReminders(true)
        await f.next()
        #expect(f.step == .interests)
        #expect(f.interests.isOn(InterestTopic.named("Science")!) && f.interests.own == ["local history"], "a replay shows what is saved")
        f.interests.toggle(InterestTopic.named("Climate")!)
        await f.next()
        #expect(f.step == .models)
        f.choose(.cloud)
        f.summary.apiKey = "sk-synthetic"
        f.summary.consentTicked = true
        await f.next()
        #expect(f.step == .agents)
        await f.next()
        #expect(f.step == .ready)
        return h
    }

    func expectUntouched(_ h: OnboardingHarness) throws {
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .llamaCpp(model: "old-model"))
        #expect(try MailAccounts.load(from: h.store).map(\.username) == ["reader@example.test"])
        #expect(OwnerProfile.load(from: h.store)?.addresses == ["reader@example.test"])
        #expect(ProfilePreferences.load(from: h.store).interests == ["Science", "local history"])
        #expect(h.secrets.all.isEmpty && h.asked.isEmpty && h.folderRuns.isEmpty)
        #expect(h.modelsChanged == 0 && h.profileChanges == 0 && h.pulls == 0)
    }

    @Test func aReplaySavesNothingUntilItIsFinished() async throws {
        let h = try await changedReplay()
        let f = h.flow!
        try expectUntouched(h)
        #expect(h.finished == 0 && f.canContinue && f.primaryTitle == "Save and close")
        #expect(f.pendingChanges == ["Add family@example.test", "Ask macOS for Reminders and Calendar", "Save your interests",
                                     "Save your models", "Save your name and addresses", "Use the default folder for files"])
        f.back()
        #expect(f.step == .agents, "a replay can go back from the last step")
        await f.next()
        #expect(f.pendingChanges.count == 6, "coming back replaces, never doubles")

        await f.primary()
        #expect(h.finished == 1 && f.pendingChanges.isEmpty && f.error == nil)
        let route = try #require(try ModelRouteSetting.load(from: h.store))
        #expect(route.route == .anthropic() && route.consent != nil)
        #expect(h.secrets.all[route.route.keychainAccount] == "sk-synthetic" && h.secrets.all["imap:family@example.test"] == "good-app-password")
        #expect(try MailAccounts.load(from: h.store).map(\.username) == ["reader@example.test", "family@example.test"])
        #expect(OwnerProfile.load(from: h.store)?.addresses == ["reader@example.test", "family@example.test"])
        #expect(h.asked == ["reminders", "calendar"] && h.folderRuns == [.useDefault])
        #expect(ProfilePreferences.load(from: h.store).interests == ["Science", "local history", "Climate"])
        #expect(ProfilePreferences.load(from: h.store).about == ["Grows tomatoes"], "the rest of Settings → Learning & You is kept")
        #expect(h.pulls == 0, "a replay never pulls mail")
    }

    @Test func closingAReplaySavesNothing() async throws {
        let h = try await changedReplay()
        h.flow.cancel()
        try expectUntouched(h)
        #expect(h.finished == 1 && h.flow.pendingChanges.isEmpty)
    }

    @Test func anUntouchedReplayHasNothingToSave() async throws {
        let h = try OnboardingHarness(gliner: true, mode: .replay, store: OnboardingHarness.setUpStore(), folders: .useDefault)
        h.reminders = .granted
        h.calendar = .granted
        let f = h.flow!
        for _ in 0..<(f.steps.count - 1) { await f.primary() }
        #expect(f.step == .ready && f.pendingChanges.isEmpty && f.primaryTitle == "Close")
        await f.primary()
        try expectUntouched(h)
        #expect(h.finished == 1)
    }
}

// MARK: - Consent

@MainActor @Suite struct ConsentTests {
    static let date = Date(timeIntervalSince1970: 1_780_000_000)

    @Test(arguments: ClassifierSetting.Choice.hostedChoices)
    func everyHostedClassifierNeedsItsBoxTicked(_ choice: ClassifierSetting.Choice) throws {
        var d = ClassifierDraft()
        d.place = .withAPIKey
        d.hosted = choice
        d.apiKey = "sk-synthetic"
        #expect(!d.canSave)
        #expect(throws: ModelChoiceError.self) { try d.setting(at: Self.date) }
        #expect(d.statement == "Items are sent to \(choice.hosted!.displayName).")
        d.consentTicked = true
        let s = try d.setting(at: Self.date)
        #expect(s.primary == choice)
        #expect(s.consent(for: choice)?.host == choice.hosted!.endpoint.host())
        #expect(ClassifierSet.hosted(choice, setting: s, secrets: MemorySecrets()) != nil)
        #expect(ClassifierSet.hosted(choice, setting: ClassifierSetting(primary: choice), secrets: MemorySecrets()) == nil,
                "a saved choice without consent builds no classifier")
    }

    @Test func aHostedClassifierAlsoNeedsAKey() {
        var d = ClassifierDraft()
        d.place = .withAPIKey
        d.consentTicked = true
        #expect(d.missing == "Paste the API key.")
        d.keySaved = true
        #expect(d.canSave)
    }

    @Test func aHostedShadowNeedsItsOwnConsent() throws {
        var d = ClassifierDraft()
        d.shadow = .openAIDecisions
        #expect(throws: ModelChoiceError.self) { try d.setting(at: Self.date) }
        d.shadowConsentTicked = true
        let s = try d.setting(at: Self.date)
        #expect(s.primary == .gliner && s.shadow == .openAIDecisions && s.isConsented)
    }

    @Test(arguments: SummaryDraft.providers)
    func everyHostedSummaryRouteNeedsItsBoxTicked(_ kind: ModelRoute.Kind) throws {
        var d = SummaryDraft()
        d.place = .withAPIKey
        d.choose(provider: kind)
        d.providerModel = "synthetic-model"
        d.apiKey = "sk-synthetic"
        #expect(d.statement != nil)
        #expect(throws: ModelChoiceError.self) { try d.setting(at: Self.date) }
        d.consentTicked = true
        let saved = try #require(try d.setting(at: Self.date))
        #expect(saved.consent?.host == saved.route.host)
        // The saved choice really builds; without its consent it would not.
        _ = try saved.build(secrets: MemorySecrets([saved.route.keychainAccount: "sk-synthetic"]))
        #expect(throws: ModelRouteError.self) { try ModelRouteSetting(route: saved.route).build(secrets: MemorySecrets()) }
    }

    @Test func switchingProviderUnticksTheBox() {
        var d = SummaryDraft()
        d.place = .withAPIKey
        d.consentTicked = true
        d.choose(provider: .openRouter)
        #expect(!d.consentTicked)
    }

    @Test func aServerOffThisMacIsACloudRoute() throws {
        var d = SummaryDraft()
        d.serverURL = "http://192.168.1.20:8080/v1"
        d.serverModel = "m"
        #expect(d.statement == "Items are sent to 192.168.1.20.")
        #expect(!d.canSave)
        d.consentTicked = true
        // Plain http off this Mac is refused (2 December 2026): mail text and keys go over TLS only.
        #expect(!d.canSave)
        d.serverURL = "https://192.168.1.20:8443/v1"
        d.consentTicked = true
        #expect(try d.setting(at: Self.date)?.consent?.host == "192.168.1.20")
        #expect(try d.setting(at: Self.date)?.consent?.origin == "https://192.168.1.20:8443")

        d.serverURL = "http://127.0.0.1:1234/v1"
        d.consentTicked = false
        #expect(d.statement == nil && d.canSave)
        #expect(try d.setting(at: Self.date)?.consent == nil)
    }

    @Test func onboardingStaysOnTheStepWithoutConsentAndSavesNothing() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.models)
        f.classifier.place = .withAPIKey     // as Settings → Models would choose a hosted sorting model
        f.classifier.apiKey = "sk-synthetic"
        #expect(!f.canContinue)
        await f.next()
        #expect(f.step == .models && f.error != nil)
        #expect(try h.store.setting(ClassifierSetting.key) == nil)
        #expect(h.secrets.all.isEmpty, "no key is stored before consent")
        f.classifier.consentTicked = true
        await f.next()
        #expect(f.step == .agents)
        #expect(ClassifierSetting.load(from: h.store).consent(for: .openAIDecisions) != nil)
        #expect(h.secrets.all[ClassifierSetting.Choice.openAIDecisions.keychainAccount!] == "sk-synthetic")
    }
}

// MARK: - Local servers

@Suite struct LocalServerTests {
    @Test func findsServersOnTheCommonPortsInOrder() async {
        let d = LocalServerDetector(prober: FakeProber(answers: [1234: ["lm-model"], 11434: ["llama3:8b"], 18085: ["qwen"]]))
        let found = await d.detect()
        #expect(found.map(\.name) == ["llama.cpp", "Ollama", "LM Studio"])
        #expect(found.map { $0.endpoint.port } == [18085, 11434, 1234])
        #expect(found.allSatisfy { $0.endpoint.host() == "127.0.0.1" && $0.endpoint.path == "/v1" })
        #expect(found.first?.models == ["qwen"])
    }

    @Test func nothingRunningFindsNothing() async {
        #expect(await LocalServerDetector(prober: FakeProber(answers: [:])).detect().isEmpty)
    }

    @Test func readsBothModelListShapes() {
        #expect(LocalServerDetector.modelNames(Data(#"{"object":"list","data":[{"id":"a"},{"id":"b"},{"id":"a"}]}"#.utf8)) == ["a", "b"])
        #expect(LocalServerDetector.modelNames(Data(#"{"models":[{"name":"llama3:8b","model":"llama3:8b"}]}"#.utf8)) == ["llama3:8b"])
        #expect(LocalServerDetector.modelNames(Data("not json".utf8)).isEmpty)
    }

    @Test func theHTTPProberNeverLeavesLoopback() async {
        #expect(await HTTPLocalServerProber().models(at: URL(string: "https://api.example.test/v1")!) == nil)
    }

    @Test func aFoundServerFillsTheDraft() {
        var d = SummaryDraft()
        d.use(DetectedServer(name: "Ollama", endpoint: URL(string: "http://127.0.0.1:11434/v1")!, models: ["m1", "m2"]), model: "m2")
        #expect(d.route == .local(URL(string: "http://127.0.0.1:11434/v1")!, model: "m2"))
        #expect(d.route?.isLocal == true && d.canSave)
    }
}

// MARK: - Prototype import

@Suite struct PrototypeImportTests {
    /// A synthetic Topline-NC folder: favourites.json, context.json and nc.sqlite3 with the prototype's tables.
    static func folder() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: "nc-proto-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data(#"""
            {"creators": [{"match": "news@letters.example.test", "name": "The Weekly Letter", "source": "derived", "on": true},
                          {"match": "noisy@example.test", "name": "Noisy", "source": "derived", "on": false},
                          {"match": "  ", "name": "blank"}, {"name": "no match"}],
             "interests": ["gardening"]}
            """#.utf8).write(to: dir.appending(path: "favourites.json"))
        try Data(#"{"about": ["Has two children at Riverside School"], "names": ["Ana"], "interests": ["local history", 7]}"#.utf8)
            .write(to: dir.appending(path: "context.json"))
        let q = try DatabaseQueue(path: dir.appending(path: "nc.sqlite3").path)
        try q.write { db in
            try db.execute(sql: """
                CREATE TABLE messages(id INTEGER PRIMARY KEY, mid TEXT UNIQUE NOT NULL, subject TEXT, snippet TEXT);
                CREATE TABLE feedback(id INTEGER PRIMARY KEY, ts INTEGER, kind TEXT, msg_id INTEGER, sender TEXT, payload TEXT);
                INSERT INTO messages VALUES (1, 'm1@example.test', 'A private subject', 'private snippet');
                INSERT INTO messages VALUES (2, 'm2@example.test', 'Another private subject', 'private');
                INSERT INTO feedback VALUES (1, 100, 'open', 1, 'ana@example.test', '{}');
                INSERT INTO feedback VALUES (2, 101, 'teach_imp', 1, 'ana@example.test', '{"from":"reader"}');
                INSERT INTO feedback VALUES (3, 102, 'teach_not', 2, 'promo@shop.example.test', '{}');
                INSERT INTO feedback VALUES (4, 103, 'note', NULL, NULL, '{"text":"School mail always matters","scope":""}');
                INSERT INTO feedback VALUES (5, 104, 'refine', 2, 'promo@shop.example.test', '{"text":"less of this","scope":"mail:shop"}');
                """)
        }
        try q.close()
        return dir
    }

    static func message(_ mid: String, from: String, uid: Int64) -> FetchedMessage {
        FetchedMessage(header: MessageHeader(mid: mid, account: "icloud", ts: 1_780_000_000, fromName: "Ana Lima", fromAddr: from,
                                             toAddrs: "reader@example.test", subject: "Synthetic", snippet: "Synthetic"),
                       location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 1, uid: uid), role: .inbox, flags: [])
    }

    @Test func readsTheThreeSourcesAndNoMailContent() throws {
        let data = try PrototypeImport.read(folder: Self.folder())
        #expect(data.favourites?.creators.map(\.match) == ["news@letters.example.test", "noisy@example.test"])
        #expect(data.context?.interests == ["local history", "7"])
        #expect(data.events.map(\.kind) == ["teach_imp", "teach_not", "note", "refine"], "opens are not teaching")
        #expect(data.events.map(\.mid) == ["m1@example.test", "m2@example.test", nil, "m2@example.test"])
        let everything = "\(data)"
        #expect(!everything.contains("private"), "subjects and snippets are never read")
    }

    @Test func mapsTeachingOntoTheNewStoreAndAttachesLaterMail() throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.message("m1@example.test", from: "ana@example.test", uid: 1)], now: 1_780_000_000)
        try FavouritePreferences.save(Favourites(creators: [Creator(match: "NEWS@letters.example.test", source: "manual", on: true)]), to: store)

        let summary = try PrototypeImport.apply(PrototypeImport.read(folder: Self.folder()), to: store)
        #expect(summary.writers == 1, "a writer already there is not added twice")
        #expect(summary.events == 4 && summary.matched == 1)
        #expect(summary.sentence.contains("No mail content was read"))

        let fav = FavouritePreferences.load(from: store)
        #expect(fav.creators.map(\.match) == ["NEWS@letters.example.test", "noisy@example.test"])
        #expect(fav.creators.last?.on == false, "switched off in the prototype stays off")
        #expect(fav.interests == ["gardening"])
        let ctx = ProfilePreferences.load(from: store)
        #expect(ctx.about == ["Has two children at Riverside School"] && ctx.names == ["Ana"])

        let m1 = try #require(try store.message(mid: "m1@example.test")?.id)
        let events = try store.feedback()
        #expect(events.map(\.kind) == ["teach_imp", "teach_not", "note", "refine"])
        #expect(events[0].msgID == m1 && events[0].sender == "ana@example.test" && events[0].ts == 101)
        #expect(events[1].msgID == nil && events[1].payload.contains("m2@example.test"))
        #expect(events[2].payload.contains("School mail always matters"))

        // The first pull finds the second mail: the event attaches to it, and the pipeline keys it on the sender key.
        try store.record([Self.message("m2@example.test", from: "promo@shop.example.test", uid: 2)], now: 1_780_000_000)
        #expect(try PrototypeImport.resolvePending(store) == 2)
        let m2 = try #require(try store.message(mid: "m2@example.test")?.id)
        #expect(try store.feedback(kind: "teach_not").first?.msgID == m2)
        try RuntimeStore(store).runPipeline(now: 1_780_000_100)
        let teaching = try RuntimeStore(store).teachingEvents()
        #expect(teaching.map(\.msgId) == [m1, m2])
        #expect(teaching.map(\.sender) == ["ana@example.test", "promo@shop.example.test"])

        // A second import of the same folder adds no events.
        let again = try PrototypeImport.apply(PrototypeImport.read(folder: Self.folder()), to: store)
        #expect(again.alreadyImported && again.events == 0)
        #expect(try store.feedback().count == 4)
    }

    @Test func anEmptyFolderReadsAsEmpty() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "nc-empty-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        #expect(try PrototypeImport.read(folder: dir).isEmpty)
    }
}
