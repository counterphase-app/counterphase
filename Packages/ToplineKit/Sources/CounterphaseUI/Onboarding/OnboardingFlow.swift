// First launch in five steps (owner, 3 December 2026; docs/proposals/2026-12-03-onboarding-fable.md): welcome →
// connect (mail, Calendar, Reminders) → interests (4 December 2026, skippable) → the model → ready (the first pull) →
// the Brief. "Use recommended" moves on at every step; only connecting mail needs real input.
//
// Filled in silently, with no step: you (name, addresses, language and region, from the accounts and macOS) and where
// files go (the default folder). Feeds, task apps and agents live in Settings and are offered where they are first
// used; the prototype's teaching is under Help. The on-device models start downloading when the Model step is left,
// unless the reader chose "Download later".
//
// The flow owns the drafts and the order; everything it touches outside itself goes through `OnboardingServices`, so
// the tests run it on fakes. In `replay` mode (a developer's run over existing data) every save is kept back and runs
// only when the last step is finished; closing the replay drops them all.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

public enum OnboardingStep: Int, CaseIterable, Sendable, Hashable {
    case welcome, connect, interests, models, agents, ready

    public var title: String {
        switch self {
        case .welcome: "Welcome"
        case .connect: "Connect"
        case .interests: "Interests"
        case .models: "Model"
        case .agents: "Agents"
        case .ready: "Ready"
        }
    }
}

public enum OnboardingMode: Sendable, Hashable {
    /// A new install: each step saves as it is left.
    case firstRun
    /// A developer's run over existing data: nothing is saved until the last step is finished.
    case replay
}

/// The first pull as onboarding shows it.
public struct PullStatus: Sendable, Hashable {
    public var running: Bool
    public var messages: Int
    /// The last sync problem, as fixed text.
    public var error: String?
    public init(running: Bool, messages: Int, error: String? = nil) { self.running = running; self.messages = messages; self.error = error }
}

/// What onboarding reaches outside itself. `live(runtime:)` is the app; tests fill it with fakes.
@MainActor
public struct OnboardingServices {
    public var store: CounterphaseStore
    public var secrets: any SecretWriting
    public var connection: any ConnectionTesting
    public var saveAccount: @MainActor (MailAccount, String) throws -> Void
    public var glinerInstalled: @Sendable () -> Bool
    public var installGLiNER: @Sendable (_ progress: @escaping @Sendable (Double) -> Void) async throws -> Void
    public var detector: LocalServerDetector
    public var appleAvailable: @Sendable () -> Bool
    public var reminders: @Sendable (_ ask: Bool) async -> EventKitPermission
    public var calendar: @Sendable (_ ask: Bool) async -> EventKitPermission
    public var modelsChanged: @MainActor () -> Void
    public var startPull: @MainActor () async -> Void
    public var pullStatus: @MainActor () -> PullStatus
    public var finish: @MainActor () -> Void
    public var now: @Sendable () -> Date
    /// Sets up where files go (the runtime sets it; nil in tests that skip it). Onboarding only ever asks for the
    /// default folder, silently.
    public var setUpFolders: (@MainActor (FolderSetupChoice) -> (ok: Bool, message: String))?
    /// The folders already set up, as one of the three choices; nil when nothing is chosen yet.
    public var currentFolders: @MainActor () -> FolderSetupChoice? = { nil }
    /// Asks the provider whether a pasted key works. Nil: it does; otherwise why not, in plain words. Only the key is
    /// sent, never anything of the reader's.
    public var testKey: @Sendable (ModelRoute, String) async -> String? = { _, _ in nil }
    /// The owner's names and addresses as the app knows them now (Sent mail, account sign-in names).
    public var owner: @MainActor () -> OwnerIdentity = { .unknown }
    /// The Mac account's full name, for a first guess at the owner's name.
    public var systemName: @Sendable () -> String = { "" }
    /// macOS's preferred languages, first one first ("en-GB", "fr-CH"), and its region ("CH").
    public var languages: @Sendable () -> [String] = { ["en-GB"] }
    public var region: @Sendable () -> String = { "GB" }
    /// Sources changed (3 December 2026): Reminders or Calendar allowed. The app reads them at once and rebuilds the
    /// Brief (Runtime/SourceSync.swift).
    public var sourcesChanged: @MainActor (SourceChange) -> Void = { _ in }
    public var profileChanged: @MainActor () -> Void = {}
    /// Hand to agent opt-in changed in onboarding's Agents step.
    public var handoverChanged: @MainActor () -> Void = {}
    /// What the sorted inbox holds, for the Ready step's three counts.
    public var firstLook: @MainActor () -> FirstLook = { FirstLook() }
    /// "Sign in with Microsoft": the system's sign-in sheet, then the read-only IMAP test (nil where it cannot run).
    public var signInOutlook: (@MainActor (MailAccount) async throws -> ConnectionTestResult)? = nil
    /// The reader's own Microsoft client id, when one is set (counterphase.toml, or the last one used in Settings).
    public var outlookOverride: @MainActor () -> String? = { nil }
    /// Settings, from the Ready step's last line.
    public var openSettings: @MainActor () -> Void = {}
    /// Apple Intelligence's status and the built-in model's download. The app passes `OnDeviceSetup.shared`; the
    /// default is a fixed Mac that answers `appleAvailable` and never downloads.
    public var onDevice: OnDeviceSetup

    public init(store: CounterphaseStore, secrets: any SecretWriting, connection: any ConnectionTesting,
                saveAccount: @escaping @MainActor (MailAccount, String) throws -> Void,
                glinerInstalled: @escaping @Sendable () -> Bool,
                installGLiNER: @escaping @Sendable (@escaping @Sendable (Double) -> Void) async throws -> Void,
                detector: LocalServerDetector, appleAvailable: @escaping @Sendable () -> Bool,
                reminders: @escaping @Sendable (Bool) async -> EventKitPermission, calendar: @escaping @Sendable (Bool) async -> EventKitPermission,
                modelsChanged: @escaping @MainActor () -> Void, startPull: @escaping @MainActor () async -> Void,
                pullStatus: @escaping @MainActor () -> PullStatus, finish: @escaping @MainActor () -> Void,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store; self.secrets = secrets; self.connection = connection; self.saveAccount = saveAccount
        self.glinerInstalled = glinerInstalled; self.installGLiNER = installGLiNER; self.detector = detector
        self.appleAvailable = appleAvailable; self.reminders = reminders; self.calendar = calendar
        self.modelsChanged = modelsChanged
        self.startPull = startPull; self.pullStatus = pullStatus; self.finish = finish; self.now = now
        self.onDevice = OnDeviceSetup(services: .fixed(apple: { appleAvailable() ? .ready : .unsupported }))
    }
}

/// The two local downloads: the sorting model (GLiNER) and the built-in assistant model.
public enum LocalModelPart: Sendable, Hashable { case gliner, builtIn }

/// The account being typed in.
public struct AccountForm: Sendable, Hashable {
    public enum Test: Sendable, Hashable {
        case idle, testing
        case passed(ConnectionTestResult)
        case failed(String)
    }

    public var provider: MailAccount.Provider = .icloud
    public var address = ""
    public var password = ""
    /// Outlook: the reader's own Microsoft Entra application (client) id, an advanced override. Empty uses the app's.
    public var clientID = ""
    /// Outlook: the app's built-in client id (Info.plist), nil when this build has none.
    public var builtInClientID: String? = OutlookClientID.builtIn
    public var test: Test = .idle

    public init() {}

    public var canTest: Bool {
        let a = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard a.contains("@"), a.split(separator: "@").count == 2, test != .testing else { return false }
        return provider == .outlook ? outlookClientID != nil : !cleanPassword.isEmpty
    }

    public var cleanClientID: String { clientID.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The client id Outlook signs in with: the reader's own when it is usable, else the app's; nil means Outlook
    /// needs setup first (docs/outlook-oauth.md).
    public var outlookClientID: (id: String, source: OutlookClientID.Source)? {
        OutlookClientID.resolve(override: cleanClientID, builtIn: builtInClientID)
    }

    /// Outlook can sign in with no setup: the app has its own client id.
    public var outlookIsOneClick: Bool { OutlookClientID.usable(builtInClientID) != nil }

    /// App passwords are shown in groups ("abcd efgh …"); the spaces are not part of them.
    public var cleanPassword: String { password.replacingOccurrences(of: " ", with: "").trimmingCharacters(in: .whitespacesAndNewlines) }

    /// A link beside the line under the fields.
    public struct HelpLink: Sendable, Hashable {
        public var title: String
        public var url: URL
    }

    /// One short line under the fields, and for an app password the provider's page to get one. Outlook has no link:
    /// the help pages it pointed at were taken down on 4 December 2026.
    public var passwordHelp: (text: String, link: HelpLink?) {
        switch provider {
        case .outlook:
            let text = outlookClientID != nil
                ? "Sign in on Microsoft's page. No password is kept."
                : "Outlook needs a one-time setup on this build."
            return (text, nil)
        case .gmail:
            return ("Needs a Google app password (2-Step Verification on).",
                    HelpLink(title: "Get one", url: URL(string: "https://myaccount.google.com/apppasswords")!))
        case .icloud, .other:
            return ("Needs an Apple app-specific password.",
                    HelpLink(title: "Get one", url: URL(string: "https://account.apple.com/account/manage")!))
        }
    }

    /// The account to save, with an id not yet taken ("icloud", "icloud2", …).
    public func account(taken: Set<String>) -> MailAccount {
        let user = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = provider == .gmail ? "gmail" : provider == .outlook ? "outlook" : "icloud"
        var id = base, n = 2
        while taken.contains(id) { id = "\(base)\(n)"; n += 1 }
        switch provider {
        case .gmail: return .gmail(username: user, id: id)
        case .outlook: return .outlook(username: user, clientID: outlookClientID?.id ?? "", id: id)
        case .icloud, .other: return .iCloud(username: user, id: id)
        }
    }
}

@MainActor @Observable
public final class OnboardingFlow {
    public let mode: OnboardingMode
    public private(set) var step: OnboardingStep = .welcome

    // Model
    public var classifier = ClassifierDraft()
    public var summary = SummaryDraft() {
        didSet {
            // A test belongs to one key at one provider.
            if summary.apiKey != oldValue.apiKey || summary.provider != oldValue.provider || summary.place != oldValue.place { keyTest = .idle }
        }
    }
    public private(set) var keyTest: KeyTest = .idle
    public private(set) var glinerInstalled = false
    public private(set) var glinerProgress: Double?
    public private(set) var glinerError: String?
    public private(set) var detecting = false
    public private(set) var servers: [DetectedServer] = []
    public private(set) var appleAvailable = false
    /// "Download later" was chosen: rules sort and summaries wait until Settings → Models downloads.
    public private(set) var downloadDeferred = false
    /// What this run started downloading.
    public private(set) var downloadParts: Set<LocalModelPart> = []

    // Connect
    public var sources = SourcesDraft()
    public internal(set) var accounts: [MailAccount] = []
    /// Accounts added in this run (a replay saves them at the end).
    public internal(set) var addedAccounts: Set<String> = []
    public var form = AccountForm()
    public private(set) var reminders: EventKitPermission?
    public private(set) var calendar: EventKitPermission?
    /// The add-account form, once an account is connected ("Add another").
    public var addingAccount = false

    // Interests: the topics and keywords, preselected from Settings → You.
    public var interests = InterestsDraft()

    // Agents: Hand to agent opt-in (off by default on a new install).
    public private(set) var handoverEnabled = false
    @ObservationIgnored private let handoverAtStart: Bool

    // Filled in silently on the way to Ready
    public internal(set) var profile = OwnerProfile()
    public private(set) var folderChoice: FolderSetupChoice?

    // Ready
    public private(set) var pull = PullStatus(running: false, messages: 0)
    public private(set) var pullStarted = false
    public private(set) var look: FirstLook?

    /// A save that failed or a step that is not complete, in plain words.
    public internal(set) var error: String?

    /// A save a replay keeps back until it is finished.
    struct Pending {
        var key: String
        var label: String
        var run: @MainActor () async throws -> Void
    }

    /// Why a step cannot be left, or a deferred save did not work.
    struct Stop: Error { var why: String }

    var pending: [Pending] = []

    @ObservationIgnored let services: OnboardingServices
    @ObservationIgnored private var detection: Task<Void, Never>?
    @ObservationIgnored private let foldersAtStart: FolderSetupChoice?
    @ObservationIgnored private var languages: [String] = []

    public init(services: OnboardingServices, mode: OnboardingMode = .firstRun) {
        self.services = services
        self.mode = mode
        let savedHandover = mode == .replay ? StoreKnowledgeServices.loadSettings(services.store).handoverEnabled : false
        handoverAtStart = savedHandover
        foldersAtStart = services.currentFolders()
        glinerInstalled = services.glinerInstalled()
        accounts = (try? MailAccounts.load(from: services.store)) ?? []
        folderChoice = foldersAtStart
        form.clientID = services.outlookOverride() ?? ""
        interests = InterestsDraft(saved: ProfilePreferences.load(from: services.store).interests)
        handoverEnabled = savedHandover
        if mode == .firstRun, !accounts.isEmpty {
            // Resumed after the app quit with mail connected: on from the step after Connect. Reminders and Calendar
            // are asked when the Brief first needs them if Connect did not get to ask.
            step = .interests
            sources.mail = true
        }
        if mode == .replay {
            // A replay starts from what is set up now, so finishing it untouched changes nothing.
            let secrets = services.secrets
            classifier = ClassifierDraft(ClassifierSetting.load(from: services.store)) { choice in
                choice.keychainAccount.map { ((try? secrets.get($0)) ?? nil)?.isEmpty == false } ?? false
            }
            summary = SummaryDraft(try? ModelRouteSetting.load(from: services.store)) { route in
                ((try? secrets.get(route.keychainAccount)) ?? nil)?.isEmpty == false
            }
        }
    }

    /// Always the same five steps, in every run.
    public var steps: [OnboardingStep] { OnboardingStep.allCases }
    public var index: Int { steps.firstIndex(of: step) ?? 0 }
    public var isReplay: Bool { mode == .replay }

    /// What a replay will do when it is finished ("Save your models", "Add ada@example.org"), in the order it was decided.
    public var pendingChanges: [String] { pending.map(\.label) }

    // MARK: The footer

    public var canContinue: Bool {
        switch step {
        case .welcome, .interests, .agents: true
        case .connect: !sources.mail || !accounts.isEmpty
        case .models: classifier.canSave && summary.canSave && keyTest != .testing
        case .ready: mode == .replay || (pullStarted && !pull.running)
        }
    }

    /// Why Continue is off, or nil.
    public var hint: String? {
        switch step {
        case .models: classifier.missing ?? summary.missing
        case .connect: canContinue ? nil : "Connect your mail, or choose Later."
        default: nil
        }
    }

    /// The step's choices are the recommended ones, so the main button says so.
    public var isRecommended: Bool { step == .models && modelsAreRecommended }

    public var primaryTitle: String {
        switch step {
        case .welcome: "Get started"
        case .connect, .interests, .agents: "Continue"
        case .models: isRecommended ? "Use recommended" : "Continue"
        case .ready: mode == .replay ? (pending.isEmpty ? "Close" : "Save and close") : "Open the Brief"
        }
    }

    /// A quiet "Use recommended" beside Continue, once the choices differ from the recommended ones.
    public var offersRecommended: Bool {
        switch step {
        case .models: !isRecommended
        case .connect: !sources.isRecommended
        default: false
        }
    }

    /// The main button.
    public func primary() async {
        if isRecommended { await useRecommended() } else { await next() }
    }

    // MARK: Moving

    /// Saves what this step decided, then moves on. A step that cannot be saved stays, with the reason in `error`.
    public func next() async {
        error = nil
        do {
            switch step {
            case .welcome: break
            case .connect: try await saveConnect()
            case .interests: try await saveInterests()
            case .models: try await saveModels()
            case .agents: try await saveAgents()
            case .ready:
                await finish()
                return
            }
        } catch let stop as Stop {
            error = stop.why
            return
        } catch ModelChoiceError.consentRequired(let why), ModelChoiceError.incomplete(let why) {
            error = why
            return
        } catch {
            self.error = "That could not be saved. Try again."
            return
        }
        await go(to: steps[min(index + 1, steps.count - 1)])
    }

    /// Takes the recommended choices for this step and moves on. Mail is the one thing it cannot fill in.
    public func useRecommended() async {
        switch step {
        case .models:
            await detectServers()
            classifier.place = .onThisMac
            classifier.local = .gliner
            summary = recommendedSummary
        case .connect:
            sources.mail = true; sources.reminders = true; sources.calendar = true
        default: break
        }
        await next()
    }

    public func back() {
        guard index > 0 else { return }
        if step == .ready && mode == .firstRun { return }   // the first pull has started
        error = nil
        step = steps[index - 1]
    }

    /// "Later": no account; the Brief opens with Reminders and Calendar only.
    public func skipAccounts() async {
        guard step == .connect else { return }
        sources.mail = false
        await next()
    }

    /// "Open the Brief now" before the first pull finishes: it carries on in the background.
    public func finishNow() { services.finish() }

    /// "Feeds, task apps, agents and more are in Settings."
    public func openSettings() { services.openSettings() }

    /// Closes a replay without saving anything.
    public func cancel() {
        pending = []
        services.finish()
    }

    private func go(to next: OnboardingStep) async {
        step = next
        switch next {
        case .connect: await readPermissions()
        case .models: await detectServers()
        case .ready:
            await fillInSilently()
            await startFirstLook()
        case .welcome, .interests, .agents: break
        }
    }

    /// Runs a save now, or keeps it for the end of a replay (a later save under the same key replaces it).
    func commit(_ key: String, _ label: String, _ run: @escaping @MainActor () async throws -> Void) async throws {
        if mode == .replay {
            pending.removeAll { $0.key == key }
            pending.append(Pending(key: key, label: label, run: run))
        } else {
            try await run()
        }
    }

    private func finish() async {
        if mode == .replay, !pending.isEmpty {
            var problems: [String] = []
            for p in pending {
                do { try await p.run() }
                catch let stop as Stop { problems.append(stop.why) }
                catch { problems.append("This did not work: \(p.label).") }
            }
            pending = []
            if !problems.isEmpty {
                error = problems.joined(separator: " ")
                return   // the rest is saved; the button now reads "Close"
            }
        }
        services.finish()
    }

    // MARK: Connect

    /// Logs in read-only and lists the folders; on success the account is saved (password to the Keychain).
    public func testAndAdd() async {
        guard form.provider != .outlook, form.canTest, !formIsConnected else { return }
        let account = form.account(taken: Set(accounts.map(\.id)))
        form.test = .testing
        let result = await services.connection.test(account, password: form.cleanPassword)
        if result.ok {
            form.test = .passed(result)
            save(account.keepingFolders(onServer: result.serverFolders))
        } else {
            form.test = .failed(result.error ?? "The login did not work.")
        }
    }

    /// Outlook / Hotmail: Microsoft's sign-in sheet, then the read-only test with the new token; no password is kept.
    public func signInAndAdd() async {
        guard form.provider == .outlook, form.canTest, !formIsConnected else { return }
        guard let signIn = services.signInOutlook else { form.test = .failed("Outlook sign-in is not available here"); return }
        let account = form.account(taken: Set(accounts.map(\.id)))
        form.test = .testing
        let result: ConnectionTestResult
        do { result = try await signIn(account) } catch is CancellationError {
            form.test = .failed("the Microsoft sign-in did not finish")
            return
        } catch {
            let msg = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            form.test = .failed(msg.isEmpty ? "the Microsoft sign-in did not finish" : msg)
            return
        }
        guard result.ok else { form.test = .failed(result.error ?? "the login did not work"); return }
        form.test = .passed(result)
        save(account.keepingFolders(onServer: result.serverFolders))
    }

    /// The form's main button: Connect for a password, Sign in with Microsoft for Outlook.
    public func connect() async {
        if form.provider == .outlook { await signInAndAdd() } else { await testAndAdd() }
    }

    /// After a failed test: save anyway (the next sync reports the problem plainly). Not for Outlook, whose sign-in
    /// is the test.
    public func addWithoutTest() {
        guard form.provider != .outlook, form.canTest, !formIsConnected else { return }
        save(form.account(taken: Set(accounts.map(\.id))))
    }

    /// The typed address is an account already connected: it is never added twice.
    public var formIsConnected: Bool {
        let typed = form.address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return !typed.isEmpty && accounts.contains { $0.username.lowercased() == typed }
    }

    private func save(_ account: MailAccount) {
        let password = account.provider == .outlook ? "" : form.cleanPassword, save = services.saveAccount
        if mode == .replay {
            accounts.append(account)
            pending.append(Pending(key: "account:\(account.id)", label: "Add \(account.username)") { try save(account, password) })
        } else {
            do {
                try save(account, password)
                accounts = (try? MailAccounts.load(from: services.store)) ?? accounts + [account]
            } catch {
                form.test = .failed("The password could not be saved in the Keychain.")
                return
            }
        }
        addedAccounts.insert(account.id)
        sources.mail = true
        addingAccount = false
        error = nil
        let provider = form.provider, override = form.clientID
        form = AccountForm()
        form.clientID = override
        form.provider = provider == .icloud ? .gmail : .icloud     // the likely second account
    }

    private func readPermissions() async {
        reminders = await services.reminders(false)
        calendar = await services.calendar(false)
    }

    /// The Reminders switch: on asks macOS at once (a replay asks at the end).
    public func setReminders(_ on: Bool) async {
        sources.reminders = on
        if on, mode == .firstRun, reminders != .granted { await askReminders() }
    }

    public func setCalendar(_ on: Bool) async {
        sources.calendar = on
        if on, mode == .firstRun, calendar != .granted { await askCalendar() }
    }

    /// Asks macOS; once allowed, the Brief reads Reminders (or Calendar) at once and follows its changes.
    public func askReminders() async {
        reminders = await services.reminders(true)
        if reminders == .granted { services.sourcesChanged(.reminders) }
    }

    public func askCalendar() async {
        calendar = await services.calendar(true)
        if calendar == .granted { services.sourcesChanged(.calendar) }
    }

    private func saveConnect() async throws {
        guard canContinue else { throw Stop(why: hint ?? "Connect your mail, or choose Later.") }
        let askReminders = sources.reminders && reminders != .granted && reminders != .denied
        let askCalendar = sources.calendar && calendar != .granted && calendar != .denied
        if askReminders || askCalendar {
            try await commit("permissions", "Ask macOS for \(askReminders && askCalendar ? "Reminders and Calendar" : askReminders ? "Reminders" : "Calendar")") { [weak self] in
                if askReminders { await self?.askReminders() }
                if askCalendar { await self?.askCalendar() }
            }
        } else if mode == .replay {
            pending.removeAll { $0.key == "permissions" }
        }
    }

    // MARK: Interests

    /// "Skip": Settings → You keeps what it had; nothing typed or tapped here is saved.
    public func skipInterests() async {
        guard step == .interests else { return }
        error = nil
        interests.reset()
        pending.removeAll { $0.key == "interests" }
        await go(to: steps[index + 1])
    }

    /// Writes the chosen topics and keywords into Settings → You's interests, merged with what is there.
    private func saveInterests() async throws {
        interests.submit()     // a keyword still in the field counts
        guard interests.changed else {
            pending.removeAll { $0.key == "interests" }
            return
        }
        let draft = interests, services = services
        try await commit("interests", "Save your interests") {
            var context = ProfilePreferences.load(from: services.store)
            context.interests = draft.merged(into: context.interests)
            try ProfilePreferences.save(context, to: services.store)
            services.profileChanged()
        }
    }

    // MARK: Model

    /// The simple question: everything on this Mac, or the assistant model in the cloud.
    public var place: ModelsPlace { summary.place == .withAPIKey ? .cloud : .onThisMac }

    public func choose(_ place: ModelsPlace) {
        guard place != self.place else { return }
        var s = summary
        switch place {
        case .cloud:
            s.place = .withAPIKey
        case .onThisMac:
            let local = recommendedSummary
            s.place = local.place; s.local = local.local; s.serverURL = local.serverURL; s.serverModel = local.serverModel
        }
        summary = s
    }

    /// The first found server with a model that can write, and that model.
    public var suggestion: (server: DetectedServer, model: String)? {
        for s in servers { if let m = Self.suggestedModel(s.models) { return (s, m) } }
        return nil
    }

    /// The first model that is not an embedding, reranking or speech model.
    public static func suggestedModel(_ models: [String]) -> String? {
        let skip = ["embed", "rerank", "whisper", "bge-", "tts"]
        return models.first { name in !skip.contains { name.lowercased().contains($0) } }
    }

    /// True when the built-in model is the only on-device assistant option and this Mac has under 16 GB of memory (P3).
    public var lowMemoryForBuiltIn: Bool {
        onDevice.builtInSupported && !onDevice.builtInRecommended && !onDevice.apple.isComing && suggestion == nil
    }

    /// The assistant model "On this Mac" would use (AssistantResolver): a found server's model, else Apple
    /// Intelligence (ready, or once it is turned on or prepared), else the built-in model when the Mac has at least
    /// 16 GB of memory. Falls back to "Not now" when neither can run or RAM is below 16 GB.
    public var recommendedSummary: SummaryDraft {
        var s = SummaryDraft()
        if let found = suggestion {
            s.use(found.server, model: found.model)
            return s
        }
        switch AssistantResolver.recommended(apple: onDevice.apple, server: nil, builtInRecommended: onDevice.builtInRecommended) {
        case .server, .apple: s.local = .apple
        case .builtIn:
            if onDevice.builtInSupported { s.local = .builtIn } else { s.place = .notNow }
        case nil:
            s.place = .notNow
        }
        return s
    }

    public var onDevice: OnDeviceSetup { services.onDevice }

    /// The assistant a summary choice would use on this Mac, as the resolver names it (nil for a server, the cloud or none).
    private static func onDeviceChoice(_ s: SummaryDraft) -> OnDeviceAssistant? {
        guard s.place == .onThisMac else { return nil }
        switch s.local {
        case .apple: return .apple
        case .builtIn: return .builtIn
        case .server: return nil
        }
    }

    /// The sorting model is still to download.
    public var needsGLiNER: Bool { classifier.primary == .gliner && !glinerInstalled }

    /// The built-in model is still to download for this choice: it is chosen, or Apple's is chosen but not ready.
    public var needsBuiltIn: Bool { needsBuiltIn(for: summary) }

    private func needsBuiltIn(for s: SummaryDraft) -> Bool {
        onDevice.builtInSupported
            && AssistantResolver.needsBuiltIn(Self.onDeviceChoice(s), apple: onDevice.apple, builtInInstalled: onDevice.builtInReady,
                                              builtInRecommended: onDevice.builtInRecommended)
    }

    /// What Continue downloads for the current choice.
    public var downloadBytes: Int64 { downloadBytes(for: place) }

    /// What Continue would download with this card chosen: the sorting model either way, and the built-in model when
    /// it is the assistant on this Mac.
    public func downloadBytes(for place: ModelsPlace) -> Int64 {
        let s = place == self.place ? summary : (place == .onThisMac ? recommendedSummary : { var c = summary; c.place = .withAPIKey; return c }())
        return (needsGLiNER ? Int64(GLiNERModelSpec.decide4bit.totalBytes) : 0) + (needsBuiltIn(for: s) ? onDevice.builtInBytes : 0)
    }

    /// The card's one status line: "2.6 GB download on Continue", "Downloading 40%", or "Ready". Short enough for the
    /// card at the default window size (beta test, 5 December 2026).
    public func downloadLine(for place: ModelsPlace) -> String {
        if glinerProgress != nil || onDevice.progress != nil {
            let shown = glinerProgress ?? onDevice.progress ?? 0
            return "Downloading \(Int(shown * 100))%"
        }
        let bytes = downloadBytes(for: place)
        if bytes == 0 { return "Ready" }
        return downloadDeferred ? "\(ByteSize.text(bytes)) download, later in Settings" : "\(ByteSize.text(bytes)) download on Continue"
    }

    /// "Download later" sits in the footer while Continue would start a download.
    public var offersDownloadLater: Bool {
        step == .models && downloadBytes > 0 && glinerProgress == nil && onDevice.progress == nil
    }

    /// "Download later": the same as Continue, without starting the downloads. Rules sort the mail until Settings →
    /// Models downloads the models.
    public func downloadLater() async {
        guard step == .models else { return }
        downloadDeferred = true
        await next()
        if step == .models { downloadDeferred = false }    // the step could not be left; Continue downloads again
    }

    private var modelsAreRecommended: Bool {
        let r = recommendedSummary
        return classifier.primary == .gliner && classifier.shadow == nil && summary.place == r.place && summary.route == r.route
    }

    /// Looks for a model server on this Mac once, and preselects what was found (or Apple's model, or nothing yet).
    public func detectServers(again: Bool = false) async {
        if let detection, !again {
            await detection.value
            return
        }
        let task = Task { [weak self] in
            guard let self else { return }
            detecting = true
            onDevice.refresh()
            appleAvailable = onDevice.apple == .ready
            servers = await services.detector.detect()
            detecting = false
            // Untouched (or still waiting for a server): take what was found.
            let waiting = summary.place == .notNow && mode == .firstRun && again
            guard waiting || (summary.place == .onThisMac && summary.local == .server && summary.serverModel.isEmpty) else { return }
            summary = recommendedSummary
        }
        detection = task
        await task.value
    }

    /// Asks the provider whether the pasted key works. Only the key is sent.
    public func testKey() async {
        guard summary.place == .withAPIKey, let route = summary.route, keyTest != .testing else { return }
        let key = summary.apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return }
        keyTest = .testing
        let problem = await services.testKey(route, key)
        // Still the same key at the same provider?
        guard keyTest == .testing, summary.route == route, summary.apiKey.trimmingCharacters(in: .whitespacesAndNewlines) == key else { return }
        keyTest = problem.map { .failed($0) } ?? .passed
    }

    /// After a test that could not finish (offline, say): keep the key as it is.
    public func useKeyAnyway() {
        if case .failed = keyTest { keyTest = .accepted }
    }

    private func saveModels() async throws {
        let date = services.now()
        _ = try classifier.setting(at: date)
        _ = try summary.setting(at: date)
        if summary.place == .withAPIKey, !summary.apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !keyTest.allowsContinue {
            await testKey()
            if case .failed(let why) = keyTest { throw Stop(why: why) }
        }
        let c = classifier, s = summary, services = services
        if mode == .replay, modelsAreAsSaved {
            pending.removeAll { $0.key == "models" }     // nothing to save: the replay left the models as they are
        } else {
            try await commit("models", "Save your models") {
                try c.save(to: services.store, secrets: services.secrets, at: date)
                try s.save(to: services.store, secrets: services.secrets, at: date)
                services.modelsChanged()
            }
        }
        // The on-device models start downloading now, unless "Download later" was chosen; rules sort the mail and
        // summaries wait ("Preparing on-device model…") until they are there.
        if downloadDeferred {
            pending.removeAll { $0.key == "gliner" || $0.key == "builtin" }
            return
        }
        if c.primary == .gliner, !glinerInstalled {
            downloadParts.insert(.gliner)
            try await commit("gliner", "Download the sorting model") { [weak self] in self?.startGLiNERDownload() }
        }
        if needsBuiltIn {
            downloadParts.insert(.builtIn)
            try await commit("builtin", "Download the built-in model") { [weak self] in self?.onDevice.downloadBuiltIn() }
        }
    }

    /// The drafts say what is saved already, and no new key was typed.
    private var modelsAreAsSaved: Bool {
        let saved = ClassifierSetting.load(from: services.store)
        let route = ((try? ModelRouteSetting.load(from: services.store)) ?? nil)?.route
        let typed = [classifier.apiKey, summary.apiKey].contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return !typed && classifier.primary == saved.primary && classifier.shadow == saved.shadow && summary.route == route
    }

    private func startGLiNERDownload() {
        guard glinerProgress == nil, !glinerInstalled else { return }
        glinerProgress = 0
        glinerError = nil
        let install = services.installGLiNER
        let update: @MainActor @Sendable (Double) -> Void = { [weak self] value in
            if self?.glinerProgress != nil { self?.glinerProgress = value }
        }
        Task { [weak self] in
            do {
                try await install { value in Task { @MainActor in update(value) } }
                self?.glinerInstalled = true
                self?.services.modelsChanged()
            } catch {
                self?.glinerError = "The download did not finish; nothing half-written was kept. Rules sort your mail until it is there."
            }
            self?.glinerProgress = nil
        }
    }

    // MARK: Agents (Hand to agent opt-in)

    /// The Agents step's single "Turn on" button: opts into Hand to agent (off by default).
    public func turnOnHandover() { handoverEnabled = true }

    /// Lets the user switch Hand to agent back off before leaving the step.
    public func turnOffHandover() { handoverEnabled = false }

    private func saveAgents() async throws {
        let on = handoverEnabled, services = services
        if mode == .replay, on == handoverAtStart {
            pending.removeAll { $0.key == "agents" }
            return
        }
        try await commit("agents", on ? "Turn on Hand to agent" : "Keep Hand to agent off") {
            var s = StoreKnowledgeServices.loadSettings(services.store)
            s.handoverEnabled = on
            if on { s.handoverWarningSeen = true }
            s.handoverOptInMigrated = true
            StoreKnowledgeServices.saveSettings(services.store, s)
            services.handoverChanged()
        }
    }

    // MARK: Filled in silently

    /// You and where files go, with no step: the name, addresses, language and region from what is known (the
    /// saved profile, the accounts, Sent mail, the Mac account's name, macOS's language settings), and the default
    /// folder when none is set up. Settings → You and Settings → Knowledge change them. A failure here is not shown:
    /// nothing in first run depends on it, and the first save asks for a folder anyway.
    func fillInSilently() async {
        profile = suggestedProfile()
        try? await saveProfile()
        if folderChoice == nil, let run = services.setUpFolders {
            if mode == .replay {
                folderChoice = .useDefault
                pending.removeAll { $0.key == "folders" }
                pending.append(Pending(key: "folders", label: "Use the default folder for files") {
                    let r = run(.useDefault)
                    if !r.ok { throw Stop(why: r.message) }
                })
            } else if run(.useDefault).ok {
                folderChoice = .useDefault
            }
        }
    }

    /// The profile onboarding saves: what is saved already, plus every connected account and what macOS says.
    func suggestedProfile() -> OwnerProfile {
        let known = services.owner()
        languages = services.languages()
        var p = OwnerProfile.load(from: services.store) ?? OwnerProfile()
        if p.name.isEmpty { p.name = known.names.first ?? services.systemName() }
        p.addresses += accounts.map(\.username).filter { $0.contains("@") } + known.addresses
        p.handles += known.handles
        if p.language.isEmpty { p.language = languages.first ?? "en-GB" }
        if p.region.isEmpty { p.region = services.region() }
        return p.cleaned
    }

    private func saveProfile() async throws {
        let p = profile, services = services, tags = [p.language] + languages
        if mode == .replay, OwnerProfile.load(from: services.store) == p {
            pending.removeAll { $0.key == "about" }
            return
        }
        try await commit("about", "Save your name and addresses") {
            try p.save(to: services.store)
            // The languages macOS lists are the ones you read: mail in them never offers Translate. A list you have
            // already edited in Settings is left alone.
            var smart = services.store.preference(SmartPreferences.key, default: SmartPreferences())
            let codes = OwnerProfile.readingCodes(tags)
            if smart.favouriteLanguages == ["en"], !codes.isEmpty, codes != ["en"] {
                smart.favouriteLanguages = codes
                try services.store.setSetting(SmartPreferences.key, json: smart)
            }
            services.profileChanged()
        }
    }

    // MARK: Ready

    private func startFirstLook() async {
        if mode == .replay {
            // Over existing data: nothing is pulled; the mail already sorted is shown.
            pullStarted = true
            pull = PullStatus(running: false, messages: services.pullStatus().messages)
            look = services.firstLook()
            return
        }
        guard !pullStarted else { return }
        pullStarted = true
        await services.startPull()
        poll()
    }

    /// Reads the pull's progress; the view calls it about twice a second.
    public func poll() {
        guard mode == .firstRun else { return }
        let status = services.pullStatus()
        if status != pull { pull = status }
        guard pullStarted, !status.running else { return }
        let fresh = services.firstLook()
        if fresh != look { look = fresh }
    }
}
