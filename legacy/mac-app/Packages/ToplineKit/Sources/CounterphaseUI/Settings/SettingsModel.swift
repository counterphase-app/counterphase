// Settings (⌘,): eleven sidebar panes (SettingsPane.sidebarPanes), nothing in them required after onboarding. Preferences save as they change; the model
// choices save on "Save" because a cloud choice needs its consent box first. Everything outside the store goes through
// `SettingsServices`, so the tests run the panes' logic on fakes.

import Foundation
import Observation
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import CounterphaseConfig
import ToplineSecrets

public enum SettingsPane: String, CaseIterable, Identifiable, Sendable {
    case general, accounts, models, usage, mail, brief, upcoming, appearance, reading, agents, social, favourites, knowledge, tasks, you, taught, privacy, storage
    public var id: String { rawValue }

    /// Panes shown in the Settings sidebar (consolidated from 15 to 10 on 7 December 2026; Favourites added after
    /// Feeds & Podcasts on 9 December 2026, so Favourite people can be found).
    /// Deep-link cases (`.reading`, `.tasks`, `.knowledge`, `.usage`, `.upcoming`, `.you`, `.storage`)
    /// stay in the enum and route cleanly to their host pane via `sidebarPane`.
    public static let sidebarPanes: [SettingsPane] = [
        .general, .appearance, .accounts, .models, .brief,
        .mail, .social, .favourites, .agents, .taught, .privacy
    ]

    /// The visible sidebar pane that hosts this case.
    public var sidebarPane: SettingsPane {
        switch self {
        case .reading: .general
        case .tasks, .knowledge: .accounts
        case .usage: .models
        case .upcoming: .brief
        case .you: .taught
        case .storage: .privacy
        default: self
        }
    }

    public var title: String {
        switch self {
        case .general: "General"
        case .accounts: "Accounts"
        case .models: "AI & Usage"
        case .usage: "Usage"
        case .mail: "Mail"
        case .brief: "Brief & Agenda"
        case .upcoming: "Agenda"
        case .appearance: "Appearance"
        case .reading: "Reading"
        case .agents: "Agents"
        case .social: "Feeds & Podcasts"
        case .favourites: "Favourites"
        case .knowledge: "Notes & export"
        case .tasks: "Task apps"
        case .you: "You"
        case .taught: "Learning & You"
        case .privacy: "Privacy & Storage"
        case .storage: "Storage"
        }
    }

    // Search: `matches(_:)` and the per-setting index are in Settings/SettingsIndex.swift.

    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .accounts: "person.crop.circle"
        case .models: "cpu"
        case .usage: "chart.bar"
        case .mail: "envelope"
        case .brief: "waveform"
        case .upcoming: "calendar"
        case .appearance: "circle.lefthalf.filled"
        case .reading: "book"
        case .agents: "sparkles"
        case .social: "globe"
        case .favourites: "star"
        case .knowledge: "books.vertical"
        case .tasks: "checklist"
        case .you: "heart"
        case .taught: "hand.thumbsup"
        case .privacy: "lock.shield"
        case .storage: "internaldrive"
        }
    }

    func tint(_ p: APPalette) -> Color {
        switch self {
        case .general: p.voice
        case .accounts: p.mail
        case .models: p.agents
        case .usage: p.agents
        case .mail: p.mail
        case .brief: p.voice
        case .upcoming: p.today
        case .appearance: p.agents
        case .reading: p.world
        case .agents: p.agents
        case .social: p.world
        case .favourites: ChipHue.amber.color(p)
        case .knowledge: p.voice
        case .tasks: p.today
        case .you: p.world
        case .taught: p.voice
        case .privacy: p.today
        case .storage: p.today
        }
    }
}

@MainActor
public struct SettingsServices {
    public var store: CounterphaseStore
    public var secrets: any SecretWriting
    public var wiper: any SecretWiping
    public var connection: any ConnectionTesting
    public var storedPassword: @MainActor (MailAccount) -> String?
    /// The login for a read-only check: an OAuth account's current token (Look up on Outlook). Nil: none saved.
    public var mailLogin: @MainActor (MailAccount) async throws -> MailLogin? = { try await KeychainMailCredentials().login(for: $0) }
    public var saveAccount: @MainActor (MailAccount, String) throws -> Void
    public var removeAccount: @MainActor (String) throws -> Void
    public var modelsChanged: @MainActor () -> Void
    public var grokAvailabilityChanged: @MainActor () -> Void = {}
    public var preferencesChanged: @MainActor () -> Void
    public var profileChanged: @MainActor () -> Void
    /// Storage → Clear… removed these kinds from the store and the disk: the runtime drops what it holds in memory from
    /// them and reads the affected screens again (`CounterphaseRuntime.storageCleared`). Nil (tests, previews): the
    /// pane falls back to `preferencesChanged`.
    public var storageCleared: (@MainActor ([StorageKind]) -> Void)? = nil
    /// Cancels and awaits active sync cycles and writers before wiping the store (S3).
    public var beforeWipe: @MainActor () async -> Void = {}
    public var afterWipe: @MainActor () -> Void
    public var models: @Sendable () -> GLiNERModelStore?
    public var installGLiNER: @Sendable (_ progress: @escaping @Sendable (Double) -> Void) async throws -> Void
    public var detector: LocalServerDetector
    public var appleAvailable: @Sendable () -> Bool
    public var readPrototype: @Sendable (URL) throws -> PrototypeData
    public var now: @Sendable () -> Date
    /// R3-C: Telegram messages (sign-in lives in Settings → Out there). Nil in previews and tests that do not set it.
    public var telegram: TelegramConnection? = nil
    /// What "Delete everything" removes besides the store and the Keychain (DataControls.swift). None in tests.
    public var wipeFiles: WipeFiles = .none
    /// Sources changed (3 December 2026): the one signal for every change to what the Brief reads (mail accounts and
    /// folders, feeds, sites, topics, imports, agent folders, personal agents). The runtime fetches what is new at once
    /// and rebuilds the Brief (Runtime/SourceSync.swift).
    public var sourcesChanged: @MainActor (SourceChange) -> Void = { _ in }
    /// Settings → General: Sparkle updates (Settings/UpdatesSettings.swift). Nil in Debug builds, builds without an update
    /// key, tests and previews; the pane then shows `updatesOffReason`.
    public var updates: SoftwareUpdates? = nil
    public var updatesOffReason = "This build does not check for updates."
    /// Send to agents: connections (address, key, Connect). Nil leaves requests out of Settings → Agents.
    public var dispatch: AgentSendModel? = nil
    /// Which agents are on this Mac (folder presence and app links only). Nil finds none (tests and previews).
    public var agentDetection: AgentDetection? = nil
    /// "Show activity…": the folder panel at the agent's hidden folder. Nil when cancelled. Tests pass a fake.
    public var chooseAgentFolder: @MainActor (_ message: String, _ start: URL) -> URL? = SettingsServices.openPanel
    /// An agent was added, connected or disconnected: the shell shows or hides its Agents tab.
    public var agentsChanged: @MainActor () -> Void = {}
    /// T3 Code → Allow replies: checks a pasted key with T3 Code (a ticket only; nothing is sent to a chat). Nil saves
    /// without a check (tests and previews).
    public var checkT3ReplyKey: (@Sendable (GrantedPath, String) async -> T3ReplyOutcome)? = nil
    /// The shell's Knowledge coordinator, for "Show Hand to agent" and its cached detection. Nil in tests and previews:
    /// the switch is then saved to the store alone.
    public var handover: KnowledgeCenter? = nil
    /// Agents that push through counterphase-agent: requests to allow, Set up, Disconnect. Nil leaves pushing out.
    public var push: PushAgentsModel? = nil
    /// Writing to email agents (AgentEmailSend.swift): Set up emails the agent its instructions. Nil: Copy request only.
    public var agentEmail: AgentEmailOutbox? = nil
    /// "Set up for me": the panel at the agent's folder, asking to write its hooks or skill there. Tests pass a fake.
    public var chooseAgentSetupFolder: @MainActor (_ message: String, _ start: URL) -> URL? = SettingsServices.setupPanel
    /// Copy: text onto the clipboard. Tests record it instead, so they never touch the real clipboard.
    public var copy: @MainActor (String) -> Void = { text in
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
    /// Task apps: Todoist and Things (token, Test, what the Brief shows). Nil shows a short note instead.
    public var taskApps: TaskAppsModel? = nil
    /// Readwise Reader for the Reading list (token, Test & Connect, sync). Nil hides the card.
    public var readwise: ReadwiseSync? = nil
    /// Quick add in Upcoming: Settings → Upcoming (default calendar, list or task app, rough times). Nil: a short note.
    public var quickAdd: QuickAddModel? = nil
    /// R3-D: one-off lookups in Settings → Out there (a website's feed, a YouTube @handle, who an account follows).
    /// Addresses come from the reader, so redirects stay on public hosts (never this Mac or the LAN) and a body is capped;
    /// the cap is above the 2 MB used for posts because a podcast's feed, added by address here, often runs to megabytes.
    public var sourcesHTTP: any ConnectionHTTP = URLSessionConnectionHTTP(maxBytes: 16 * 1024 * 1024, redirects: .publicHosts)
    /// Settings → General → About → Report a Problem…: a new report sheet. Nil in tests and previews (no link).
    public var reportProblem: @MainActor () -> ReportProblemModel? = { nil }
    /// Grok research's Run now (Settings → Out there → Grok research). Tests pass a fake.
    public var grokHTTP: any GrokHTTP = LiveGrokHTTP()
    public var compare: CompareSession?
    /// counterphase.toml's values in use (travel times in Privacy and data). Defaults in previews and tests.
    public var config: @MainActor () -> ConfigValues = { .defaults }
    /// The stray-copy check and clean-up (Settings → Mail). Nil hides it.
    public var mailMaintenance: (any MailMaintenance)? = nil
    /// Apple Intelligence and the built-in model (Settings → Models). Nil hides the on-device panel.
    public var onDevice: OnDeviceSetup? = nil
    /// Outlook: sign in with Microsoft (system browser sheet, PKCE), then test the IMAP login. Nil: not offered.
    public var signInOutlook: (@MainActor (MailAccount) async throws -> ConnectionTestResult)? = nil
    /// The system's browser sheet for "Sign in with Mastodon" (nil in tests and previews).
    public var mastodonWebAuth: MastodonWebAuth? = nil
    /// Settings → Storage: the folders measured and cleared besides the store. `.none` in tests and previews.
    public var storage: StorageLocations = .none
    /// What you've taught: the shell's rules (one center for every area). Nil: a short note.
    public var taught: FeedbackCenter? = nil
    /// Learned behaviour for What you've taught → Noticed (Keep makes a rule, Forget drops it). Nil: no section.
    public var noticed: TaughtNoticing? = nil
    /// The Learning card's counts beyond the rules (Feeds, Writing, Agents), read when the page opens. Nil: rules only.
    public var learning: (@MainActor () async -> LearningCounts)? = nil
    /// The assistant model chain's cooldowns and status (Settings → Models and Usage). The app's is `.shared`; tests
    /// pass their own.
    public var modelHealth: ModelHealth = .shared

    public init(store: CounterphaseStore, secrets: any SecretWriting, wiper: any SecretWiping, connection: any ConnectionTesting,
                storedPassword: @escaping @MainActor (MailAccount) -> String?,
                saveAccount: @escaping @MainActor (MailAccount, String) throws -> Void,
                removeAccount: @escaping @MainActor (String) throws -> Void,
                modelsChanged: @escaping @MainActor () -> Void,
                preferencesChanged: @escaping @MainActor () -> Void, profileChanged: @escaping @MainActor () -> Void,
                afterWipe: @escaping @MainActor () -> Void, models: @escaping @Sendable () -> GLiNERModelStore?,
                installGLiNER: @escaping @Sendable (@escaping @Sendable (Double) -> Void) async throws -> Void,
                detector: LocalServerDetector, appleAvailable: @escaping @Sendable () -> Bool,
                readPrototype: @escaping @Sendable (URL) throws -> PrototypeData, now: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store; self.secrets = secrets; self.wiper = wiper; self.connection = connection; self.storedPassword = storedPassword
        self.saveAccount = saveAccount; self.removeAccount = removeAccount
        self.modelsChanged = modelsChanged; self.preferencesChanged = preferencesChanged; self.profileChanged = profileChanged
        self.afterWipe = afterWipe; self.models = models; self.installGLiNER = installGLiNER; self.detector = detector
        self.appleAvailable = appleAvailable; self.readPrototype = readPrototype; self.now = now
    }
}

@MainActor @Observable
public final class SettingsModel {
    /// Switching panes clears the last notice, so a message never outlives the pane it was about. The pane is reported
    /// to `paneChanged`, so the runtime remembers it and Settings opens again where the reader left it.
    public var pane: SettingsPane = .accounts {
        didSet { if pane != oldValue { notice = nil; paneChanged?(pane) } }
    }
    /// Settings search's jump target: the row to scroll to and tint, with a fresh token each time (SettingsIndex.swift).
    public internal(set) var focus: SettingsFocus?
    /// Closed groups ("models.compare", "privacy.config") opened, by the reader or by a jump to a row inside them.
    public var revealed: Set<String> = []
    /// Told the pane the reader moved to (set by the Settings scene).
    @ObservationIgnored public var paneChanged: (@MainActor (SettingsPane) -> Void)?
    /// Where Feeds' hidden categories are remembered (the same defaults the Feeds list reads). Tests pass their own.
    @ObservationIgnored public var feedListDefaults: UserDefaults = .standard
    /// The last thing that happened, shown under the pane ("Saved", "Removed …"), or a failure in plain words.
    public internal(set) var notice: String?

    /// Clears the notice if it is still the one shown (it fades after a few seconds).
    public func dismissNotice(_ text: String) { if notice == text { notice = nil } }

    // Accounts
    public private(set) var accounts: [MailAccount] = [] { didSet { refreshConnections() } }
    /// Removed accounts whose Keychain entries could not be deleted yet (S9).
    public private(set) var pendingKeychainCleanups: [PendingCredentialCleanup] = [] { didSet { refreshConnections() } }
    /// How each account's last sync went (the dot on its card), by account id.
    public private(set) var connections: [String: AccountConnection] = [:]
    /// The recent sync history. The connection dots are read from it, so they follow it: the history arrives after the
    /// accounts (off the main actor when the window opens), and dots computed before it said "Not synced yet" for every
    /// account until the window was reopened (6 December 2026).
    private var syncRuns: [SyncRun] = [] { didSet { refreshConnections() } }
    /// When a re-sign-in or new password last succeeded, by account id. The login test just passed, so the card says
    /// Connected from then until a sync run newer than it arrives; the older failed run no longer flips it back.
    @ObservationIgnored private var optimisticConnectedAt: [String: Timestamp] = [:]
    private var unavailableGmailAllMail: Set<String> = []

    func gmailAllMailNote(_ account: MailAccount) -> String? {
        guard account.provider == .gmail, unavailableGmailAllMail.contains(account.id) else { return nil }
        return "Gmail’s All Mail folder is unavailable. Archived messages may be missing."
    }

    private nonisolated static func missingGmailFolders(_ accounts: [MailAccount], _ store: CounterphaseStore) -> Set<String> {
        Set(accounts.filter { $0.provider == .gmail && GmailAllMailHealth.load(account: $0.id, from: store) == .unavailable }.map(\.id))
    }

    public var form = AccountForm()
    public var addingAccount = false
    /// Folder names read from each account's server ("Read folders"), for the folder lists.
    public private(set) var serverFolders: [String: [String]] = [:]

    // Models
    public var classifier = ClassifierDraft()
    public var summary = SummaryDraft()
    public private(set) var savedClassifier = ClassifierSetting()
    public private(set) var savedSummary: ModelRouteSetting?
    /// Backups for the assistant model (Settings → Models → Backups); used only with a cloud assistant model.
    public var fallback = FallbackDraft()
    public private(set) var savedFallback: ModelFallbackSetting?
    /// Which backup is answering, or that nothing is; nil while the assistant model answers.
    public internal(set) var fallbackStatus: ModelFallbackStatus?
    public private(set) var glinerInstalled = false
    /// The downloaded sorting model is being checked (hashed) in the background; Download waits for the answer.
    public private(set) var glinerChecking = false
    public private(set) var glinerProgress: Double?
    public private(set) var servers: [DetectedServer] = []
    public private(set) var appleAvailable = false
    public private(set) var detecting = false
    public private(set) var compare: [CompareRow] = []

    // Mail, Brief, You
    public var mail = MailPreferences() { didSet { if mail != oldValue { save(MailPreferences.key, mail) } } }
    /// Senders whose images always load (the reader's "Always for this sender"), read on each reload.
    public private(set) var imageSenders = MailImageSenders()
    public var brief = BriefPreferences() { didSet { if brief != oldValue { save(BriefPreferences.key, brief) } } }
    /// Settings → Upcoming: weather on each day, holiday regions and categories.
    public var upcoming = UpcomingPreferences() { didSet { if upcoming != oldValue { save(UpcomingPreferences.key, upcoming) } } }
    public var appearance = AppearancePreferences() { didSet { if appearance != oldValue { save(AppearancePreferences.key, appearance) } } }
    /// Settings → Appearance → Side panel → Bonsai: which plant, and planting one. The panel writes the same record
    /// (its plant picker, the tree's menu), so only what changed here is laid over what is stored.
    public var bonsai = BonsaiPreferences() {
        didSet {
            guard bonsai != oldValue, !loading else { return }
            var stored = store.preference(BonsaiPreferences.key, default: BonsaiPreferences())
            if bonsai.enabled != oldValue.enabled { stored.enabled = bonsai.enabled }
            if bonsai.style != oldValue.style { stored.style = bonsai.style }
            stored.offerAnswered = true
            save(BonsaiPreferences.key, stored)
        }
    }
    /// Settings → Appearance → Side panel → Focus timer, and Settings → Brief → Greeting's encouraging lines. The
    /// panel writes the same record (the timer's ⋯), so only what changed here is laid over what is stored.
    public var focusTools = FocusToolPreferences() {
        didSet {
            guard focusTools != oldValue, !loading else { return }
            let stored = store.preference(FocusToolPreferences.key, default: FocusToolPreferences())
            save(FocusToolPreferences.key, stored.merging(from: oldValue, to: focusTools))
        }
    }
    /// Settings → Appearance → Side panel: which sections show. The panel writes the same record (its folds and its ⋯
    /// menu), so a change here is laid over what is stored.
    public var extras = ExtrasPreferences() {
        didSet {
            guard extras.hidden != oldValue.hidden || extras.order != oldValue.order, !loading else { return }
            var stored = store.preference(ExtrasPreferences.key, default: ExtrasPreferences())
            if extras.hidden != oldValue.hidden {
                stored.hidden = extras.hidden
                // Switched on here: shown open, as from the panel's ⋯, so you see what you added.
                let added = Set(oldValue.hidden).subtracting(extras.hidden)
                stored.folded.removeAll(where: added.contains)
            }
            if extras.order != oldValue.order { stored.order = extras.order }
            save(ExtrasPreferences.key, stored)
        }
    }
    /// Settings → Appearance → Sidebar: the left menu's order. The menu moves tabs too (drag, right-click), so a move
    /// here starts from what is stored, not from what this pane last read.
    public private(set) var sidebar = SidebarPreferences()

    public func moveSidebarTab(_ tab: ShellTab, _ move: ExtrasModel.Move) {
        var p = store.preference(SidebarPreferences.key, default: SidebarPreferences())
        p.order = Reorder.moved(p.ordered, tab, move)
        if p.order == ShellTab.allCases { p.order = [] }
        sidebar = p
        save(SidebarPreferences.key, p)
    }

    public func resetSidebar() {
        sidebar = SidebarPreferences()
        save(SidebarPreferences.key, sidebar)
    }
    /// Where videos open from the Reading list (Settings → Feeds → Videos).
    public var reading = ReadingPreferences() { didSet { if reading != oldValue { save(ReadingPreferences.key, reading) } } }
    public var context = ReaderContext()
    /// Settings → You: your name (the owner profile's), which the Brief greets you by.
    public var ownerName = ""
    public var favourites = Favourites()
    /// R2-B: languages that need no Translate pill, as codes ("en, fr"). Saved into `SmartPreferences`, keeping its
    /// consents and folder.
    public var favouriteLanguages = "en" {
        didSet {
            guard favouriteLanguages != oldValue, !loading else { return }
            var smart = store.preference(SmartPreferences.key, default: SmartPreferences())
            let codes = favouriteLanguages.split(whereSeparator: { $0 == "," || $0 == " " }).map { $0.lowercased() }.filter { !$0.isEmpty }
            smart.favouriteLanguages = codes.isEmpty ? ["en"] : codes
            save(SmartPreferences.key, smart)
        }
    }

    // Agents and Out there (R2-D, SettingsR2D.swift)
    public internal(set) var agentSources = AgentSourceSettings()
    public internal(set) var feeds: [FeedSource] = []
    public internal(set) var allowedHosts: [String] = []
    public var feedDraft = "" { didSet { if feedDraft != oldValue { feedConsentTicked = false; podcastFinder.update(feedDraft) } } }
    /// A show's name or a podcast app's link in the Add field: found in Apple's podcast directory (Podcast/PodcastFinder.swift).
    public let podcastFinder = PodcastFinder()
    /// Import podcasts… (Podcast/PodcastImportSheet.swift), open as a sheet over Settings → Feeds & Podcasts.
    public var podcastImport: PodcastImportModel?
    public var feedConsentTicked = false
    // R3-B (SettingsR3B.swift)
    public internal(set) var feedMutes = FeedMutes()
    public internal(set) var newsletterSenders: [NewsletterMail.Sender] = []
    public internal(set) var opmlPreview: OPMLPreview?
    public internal(set) var opmlProblem: String?
    public var muteDraft = ""
    // R3-D Sources (SettingsSources.swift)
    public var outThere = OutThereSourcesState()
    // R4 Personal agents (SettingsPersonalAgents.swift)
    public var personal = PersonalSettingsState()
    // One agent, one row (SettingsAgents.swift)
    public var agentsState = AgentsSettingsState()

    // Privacy and data
    public private(set) var writeLog: [WriteLogEntry] = []
    public private(set) var securityAudit: [SecurityAuditEntry] = []
    public private(set) var importResult: String?

    @ObservationIgnored let services: SettingsServices
    @ObservationIgnored private var loading = false

    /// "Sign in or type your handle", shared with onboarding.
    public let social: SocialSignIn

    /// - Parameter staged: the Settings window opening (Runtime/SetupSheets.swift): what the first frame needs is read
    ///   now, the Keychain, histories and Out there just after (`reload(staged:)`). Tests read everything at once.
    public init(services: SettingsServices, staged: Bool = false) {
        self.services = services
        social = SocialSignIn(SocialSignInEnvironment(http: services.sourcesHTTP, secrets: services.secrets, store: services.store,
                                                      webAuth: services.mastodonWebAuth, now: services.now))
        let store = services.store, changed = services.profileChanged
        social.learntHandle = { handle in if OwnerProfile.learn(handle: handle, in: store) { changed() } }
        podcastFinder.use(services.sourcesHTTP)
        podcastFinder.isFollowing = { FeedStore(store.db).follows($0) }
        podcastFinder.add = { [weak self] show in self?.addPodcast(show) ?? false }
        reload(staged: staged)
    }

    var store: CounterphaseStore { services.store }

    /// Reads every pane from the store.
    ///
    /// - Parameter staged: for the window opening (final review, 3 December 2026: Settings read the Keychain, 300
    ///   sync runs, the whole write log, agent discovery and could hash the sorting model before its first frame).
    ///   Preferences are read now; whether API keys are saved is read off the main actor; the sync history and write
    ///   log off the main actor; Out there (folders, agent discovery) just after the first frame. The sorting model's
    ///   check never runs on the main actor, staged or not.
    public func reload(staged: Bool = false) {
        loading = true
        defer { loading = false }
        reloadGeneration += 1
        accounts = (try? MailAccounts.load(from: store)) ?? []
        pendingKeychainCleanups = CredentialCleanupStore.load(from: store)
        savedClassifier = ClassifierSetting.load(from: store)
        savedSummary = try? ModelRouteSetting.load(from: store)
        savedFallback = ModelFallbackSetting.load(from: store)
        let secrets = services.secrets
        if staged {
            classifier = ClassifierDraft(savedClassifier)
            summary = SummaryDraft(savedSummary)
            fallback = FallbackDraft(savedFallback)
            loadKeyFlags()
        } else {
            classifier = ClassifierDraft(savedClassifier) { c in c.keychainAccount.flatMap { try? secrets.get($0) }.map { !$0.isEmpty } ?? false }
            summary = SummaryDraft(savedSummary) { r in (try? secrets.get(r.keychainAccount)).map { !$0.isEmpty } ?? false }
            fallback = FallbackDraft(savedFallback) { r in (try? secrets.get(r.keychainAccount)).map { !$0.isEmpty } ?? false }
        }
        refreshFallbackStatus()
        refreshGLiNER()
        mail = store.preference(MailPreferences.key, default: MailPreferences())
        imageSenders = store.preference(MailImageSenders.key, default: MailImageSenders())
        brief = store.preference(BriefPreferences.key, default: BriefPreferences())
        upcoming = store.preference(UpcomingPreferences.key, default: UpcomingPreferences())
        appearance = store.preference(AppearancePreferences.key, default: AppearancePreferences())
        bonsai = store.preference(BonsaiPreferences.key, default: BonsaiPreferences())
        focusTools = store.preference(FocusToolPreferences.key, default: FocusToolPreferences())
        extras = store.preference(ExtrasPreferences.key, default: ExtrasPreferences())
        sidebar = store.preference(SidebarPreferences.key, default: SidebarPreferences())
        reading = store.preference(ReadingPreferences.key, default: ReadingPreferences())
        context = ProfilePreferences.load(from: store)
        ownerName = OwnerProfile.load(from: store)?.name ?? ""
        favourites = FavouritePreferences.load(from: store)
        favouriteLanguages = store.preference(SmartPreferences.key, default: SmartPreferences()).favouriteLanguages.joined(separator: ", ")
        if staged {
            loadHistories()
            let generation = reloadGeneration
            Task { @MainActor [weak self] in
                // A timer's turn of the run loop: after the window's first frame is committed.
                try? await Task.sleep(for: .milliseconds(1))
                guard let self, self.reloadGeneration == generation else { return }
                self.loading = true
                self.reloadOutThere()
                self.loading = false
            }
        } else {
            syncRuns = (try? store.syncRuns(limit: 300)) ?? []
            unavailableGmailAllMail = Self.missingGmailFolders(accounts, store)
            writeLog = (try? store.writeLog()) ?? []
            securityAudit = (try? store.securityAuditLog()) ?? []
            reloadOutThere()
        }
    }

    /// Bumped by each reload, so a slower staged read never overwrites a newer one.
    @ObservationIgnored private var reloadGeneration = 0

    /// Whether the hosted keys are saved, read off the main actor (the Keychain can be slow, or ask).
    private func loadKeyFlags() {
        let secrets = services.secrets
        let hosted = classifier.hosted
        let classifierAccount = hosted.keychainAccount
        let summaryAccount = savedSummary?.route.keychainAccount
        let fallbackAccount = savedFallback?.backup?.keychainAccount
        let generation = reloadGeneration
        Task.detached(priority: .userInitiated) { [weak self] in
            func has(_ account: String?) -> Bool {
                guard let account, let value = (try? secrets.get(account)) ?? nil else { return false }
                return !value.isEmpty
            }
            let c = has(classifierAccount), s = has(summaryAccount), f = has(fallbackAccount)
            await MainActor.run { [weak self] in
                guard let self, self.reloadGeneration == generation else { return }
                if self.classifier.hosted == hosted { self.classifier.keySaved = c }
                if self.savedSummary?.route.keychainAccount == summaryAccount { self.summary.keySaved = s }
                if let fallbackAccount, self.fallback.backupRoute?.keychainAccount == fallbackAccount { self.fallback.keySaved = f }
            }
        }
    }

    /// The sync history, write log and security audit log, read off the main actor.
    private func loadHistories() {
        let store = store, accounts = accounts
        let generation = reloadGeneration
        Task.detached(priority: .userInitiated) { [weak self] in
            let runs = (try? store.syncRuns(limit: 300)) ?? []
            let missingGmail = Self.missingGmailFolders(accounts, store)
            let log = (try? store.writeLog()) ?? []
            let audit = (try? store.securityAuditLog()) ?? []
            await MainActor.run { [weak self] in
                guard let self, self.reloadGeneration == generation else { return }
                self.syncRuns = runs
                self.unavailableGmailAllMail = missingGmail
                self.writeLog = log
                self.securityAudit = audit
            }
        }
    }

    /// Clears the content-free security audit log in Settings → Privacy.
    public func clearSecurityAudit() {
        try? store.clearSecurityAuditLog()
        securityAudit = []
    }

    /// Whether the sorting model is downloaded. Its marker answers at once; when the files must be hashed again (a
    /// new build, or an install from before the marker) that runs in the background, shared with the runtime's chip.
    func refreshGLiNER() {
        guard let models = services.models() else { glinerInstalled = false; return }
        switch models.readiness {
        case .installed: glinerInstalled = true
        case .missing: glinerInstalled = false
        case .needsCheck:
            glinerChecking = true
            Task { [weak self] in
                let ok = await models.checkInstalled()
                self?.glinerInstalled = ok
                self?.glinerChecking = false
            }
        }
    }

    // MARK: Upcoming

    /// Weather on each day: on follows the Brief's Open-Meteo OK until switched here; switching on here is the OK.
    public var upcomingWeatherOn: Bool {
        get { upcoming.weatherAllowed(brief: brief) }
        set {
            upcoming.weather = newValue
            if newValue && upcoming.weatherConsentAt == nil { upcoming.weatherConsentAt = services.now() }
        }
    }

    /// The regions in force, home first (the Mac's region until some are chosen).
    public var upcomingRegions: [HolidayRegion] { upcoming.holidayRegions() }

    public func addHolidayCountry(_ code: String) {
        var list = upcomingRegions.map(\.code)
        guard !list.contains(where: { HolidayRegion(code: $0)?.country == code }), list.count < UpcomingPreferences.maxRegions else { return }
        list.append(code)
        upcoming.regions = list
    }

    /// The last region stays (switch Public holidays off to have none).
    public func removeHolidayRegion(_ region: HolidayRegion) {
        let left = upcomingRegions.map(\.code).filter { $0 != region.code }
        guard !left.isEmpty else { return }
        upcoming.regions = left
    }

    public func setHolidaySubdivision(_ region: HolidayRegion, to subdivision: String?) {
        upcoming.regions = upcomingRegions.map { $0.code == region.code ? HolidayRegion(country: $0.country, subdivision: subdivision).code : $0.code }
    }

    /// A country's regions: those in fetched holidays, and the ones with a known name.
    public func holidaySubdivisions(_ country: String) -> [String] {
        UpcomingExtrasCache.subdivisions(country, store: store)
    }

    /// Forgets every "Always for this sender": with Ask first, their images wait for Load again.
    public func forgetImageSenders() {
        imageSenders = MailImageSenders()
        save(MailImageSenders.key, imageSenders)
    }

    private func save(_ key: String, _ value: some Encodable) {
        guard !loading else { return }
        do {
            try store.setSetting(key, json: value)
            services.preferencesChanged()
            notice = nil
        } catch {
            notice = "That could not be saved."
        }
    }

    // MARK: Accounts

    public func testAndAdd() async {
        guard form.canTest else { return }
        let account = form.account(taken: Set(accounts.map(\.id)))
        form.test = .testing
        let result = await services.connection.test(account, password: form.cleanPassword)
        guard result.ok else { form.test = .failed(result.error ?? "The login did not work."); return }
        form.test = .passed(result)
        serverFolders[account.id] = result.serverFolders
        result.remember(account: account.id, in: store)
        addAccount(account.keepingFolders(onServer: result.serverFolders))
    }

    /// Outlook: sign in with Microsoft, test the login with the new token, then add the account (no password kept).
    public func signInAndAdd() async {
        guard form.canTest, form.provider == .outlook else { return }
        guard let signIn = services.signInOutlook else { form.test = .failed("Outlook sign-in is not available here"); return }
        let account = form.account(taken: Set(accounts.map(\.id)))
        try? store.setSetting(Self.outlookClientIDKey, form.cleanClientID)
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
        serverFolders[account.id] = result.serverFolders
        result.remember(account: account.id, in: store)
        addAccount(account.keepingFolders(onServer: result.serverFolders))
    }

    /// Account currently retrying sync or re-authenticating (shown as a spinner on its card).
    public var reconnectingAccountID: String?
    /// Per-account inline feedback after a retry, re-sign-in or password update.
    public var accountFeedback: [String: (text: String, failed: Bool)] = [:]

    /// Re-reads recent sync runs from SQLite and updates each account's connection badge.
    public func reloadConnections() {
        syncRuns = (try? store.syncRuns(limit: 300)) ?? []
    }

    /// Trigger an immediate mail sync retry for an existing account.
    public func retryAccountSync(_ id: String) {
        guard let account = accounts.first(where: { $0.id == id }) else { return }
        let started = Timestamp(Date().timeIntervalSince1970)
        let retrying = "Retrying sync for \(account.username)…"
        accountFeedback[id] = (retrying, false)
        services.sourcesChanged(.mail())
        Task { [weak self] in
            for delay in [Duration.seconds(4), .seconds(6), .seconds(10)] {
                try? await Task.sleep(for: delay)
                guard let self else { return }
                // Another action (a re-sign-in, a password) took over the line: leave it.
                guard self.accountFeedback[id]?.text == retrying else { return }
                self.reloadConnections()
                switch self.connections[id] {
                case .connected?:
                    self.accountFeedback[id] = nil
                    return
                case .failed(let lastSync)? where lastSync >= started:
                    self.accountFeedback[id] = ("Sync still failed.", true)
                    return
                default: continue
                }
            }
            // No answer yet: never leave "Retrying sync…" up for good; the dot shows how the next sync goes.
            if self?.accountFeedback[id]?.text == retrying { self?.accountFeedback[id] = nil }
        }
    }

    /// Re-run Microsoft OAuth sign-in for an existing Outlook account, then trigger a fresh sync.
    public func resignInOutlook(_ id: String) async {
        guard let account = accounts.first(where: { $0.id == id }), account.provider == .outlook else { return }
        guard reconnectingAccountID == nil else { return }
        guard let signIn = services.signInOutlook else {
            accountFeedback[id] = ("Outlook sign-in is not available here.", true)
            return
        }
        reconnectingAccountID = id
        accountFeedback[id] = nil
        defer { reconnectingAccountID = nil }
        let result: ConnectionTestResult
        do { result = try await signIn(account) } catch is CancellationError {
            accountFeedback[id] = ("Microsoft sign-in was cancelled.", true)
            return
        } catch {
            let msg = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            accountFeedback[id] = (msg.isEmpty ? "Microsoft sign-in did not finish." : msg, true)
            return
        }
        guard result.ok else {
            accountFeedback[id] = (result.error ?? "The sign-in did not work.", true)
            return
        }
        serverFolders[account.id] = result.serverFolders
        result.remember(account: account.id, in: store)
        do {
            try services.saveAccount(account.keepingFolders(onServer: result.serverFolders), "")
            accounts = (try? MailAccounts.load(from: store)) ?? accounts
            // The IMAP test just succeeded with the new token: flip the badge to Connected immediately
            // rather than waiting for the stale sync_run table to refresh.
            optimisticConnectedAt[account.id] = Timestamp(Date().timeIntervalSince1970)
            refreshConnections()
            accountFeedback[id] = ("Signed in again. Syncing now…", false)
            services.sourcesChanged(.mail())
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(5))
                guard let self else { return }
                self.reloadConnections()
                if case .connected = self.connections[id] { self.accountFeedback[id] = nil }
            }
        } catch {
            accountFeedback[id] = ("Could not save the updated account.", true)
        }
    }

    /// Test and save a new app password for an existing IMAP/Gmail account, then trigger a fresh sync.
    @discardableResult
    public func updateAccountPassword(_ id: String, password: String) async -> Bool {
        guard let account = accounts.first(where: { $0.id == id }) else { return false }
        let clean = password.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, reconnectingAccountID == nil else { return false }
        reconnectingAccountID = id
        accountFeedback[id] = nil
        defer { reconnectingAccountID = nil }
        let result = await services.connection.test(account, password: clean)
        guard result.ok else {
            accountFeedback[id] = (result.error ?? "That password did not work.", true)
            return false
        }
        serverFolders[account.id] = result.serverFolders
        result.remember(account: account.id, in: store)
        do {
            try services.saveAccount(account.keepingFolders(onServer: result.serverFolders), clean)
            accounts = (try? MailAccounts.load(from: store)) ?? accounts
            optimisticConnectedAt[account.id] = Timestamp(Date().timeIntervalSince1970)
            refreshConnections()
            accountFeedback[id] = ("Password updated. Syncing now…", false)
            services.sourcesChanged(.mail())
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(5))
                guard let self else { return }
                self.reloadConnections()
                if case .connected = self.connections[id] { self.accountFeedback[id] = nil }
            }
            return true
        } catch {
            accountFeedback[id] = ("Could not save the password in the Keychain.", true)
            return false
        }
    }

    /// The client id last used for Outlook, so a second account needs no retyping. counterphase.toml wins.
    static let outlookClientIDKey = "mail.outlook.clientID"
    public var suggestedOutlookClientID: String {
        services.config().outlookClientID ?? ((try? store.setting(Self.outlookClientIDKey)) ?? nil) ?? ""
    }

    // MARK: Stray copies

    public enum StrayCheck: Equatable, Sendable {
        case checking, removing
        case found(StrayCopyReport)
        case done(String)
        case failed(String)
    }

    public var hasMaintenance: Bool { services.mailMaintenance != nil }

    /// Per account: the last stray-copy check (Settings → Mail).
    public var strays: [String: StrayCheck] = [:]

    /// Read-only: asks the server how many copies the failed archives left. Nothing changes.
    public func checkStrays(_ id: String) async {
        guard let m = services.mailMaintenance else { return }
        strays[id] = .checking
        do { strays[id] = .found(try await m.strayCopies(account: id)) } catch {
            strays[id] = .failed((error as? MailActionError)?.message ?? "The check did not finish")
        }
    }

    /// Explicit: removes the stray copies the last check found, each verified first. Originals stay.
    public func removeStrays(_ id: String) async {
        guard let m = services.mailMaintenance, case .found(let r) = strays[id], r.copies > 0 else { return }
        strays[id] = .removing
        do {
            let n = try await m.removeStrayCopies(account: id)
            strays[id] = .done(n == 1 ? "Removed 1 stray copy. The original is where it was." : "Removed \(n) stray copies. The originals are where they were.")
        } catch {
            strays[id] = .failed((error as? MailActionError)?.message ?? "The clean-up did not finish")
        }
    }

    public func addWithoutTest() { if form.canTest { addAccount(form.account(taken: Set(accounts.map(\.id)))) } }

    private func addAccount(_ account: MailAccount) {
        do {
            try services.saveAccount(account, form.cleanPassword)
            accounts = (try? MailAccounts.load(from: store)) ?? accounts
            form = AccountForm()
            addingAccount = false
            notice = "Added \(account.username)."
        } catch {
            form.test = .failed("The password could not be saved in the Keychain.")
        }
    }

    public func removeAccount(_ id: String) {
        guard let a = accounts.first(where: { $0.id == id }) else { return }
        do {
            try services.removeAccount(id)
            accounts = (try? MailAccounts.load(from: store)) ?? accounts.filter { $0.id != id }
            pendingKeychainCleanups = CredentialCleanupStore.load(from: store)
            serverFolders[id] = nil
            notice = "Removed \(a.username). Its mailbox was not touched."
        } catch CredentialRemovalError.leftInKeychain {
            accounts = (try? MailAccounts.load(from: store)) ?? accounts.filter { $0.id != id }
            pendingKeychainCleanups = CredentialCleanupStore.load(from: store)
            serverFolders[id] = nil
            notice = "Removed \(a.username), but its saved credentials could not be removed from the Keychain. Retry cleanup below or delete them in Keychain Access."
        } catch {
            notice = "The account could not be removed."
        }
    }

    /// Retries deleting any Keychain credentials left behind by earlier account removals (S9).
    public func retryCredentialCleanup(using deleter: (any MailCredentialDeleting)? = nil) {
        let effective = deleter ?? KeychainStore.counterphase
        do {
            let remaining = try CredentialCleanupStore.retryAll(in: store, using: effective)
            pendingKeychainCleanups = remaining
            notice = remaining.isEmpty
                ? "Removed the remaining saved credentials from the Keychain."
                : "Some saved credentials still could not be removed from the Keychain. Try again later or remove them in Keychain Access."
        } catch {
            notice = "Could not update the Keychain cleanup record."
        }
    }

    private func refreshConnections() {
        connections = Dictionary(uniqueKeysWithValues: accounts.map { a in
            (a.id, connection(of: a))
        })
    }

    /// The account's dot: the newest sync run decides, except just after a re-sign-in or new password, which shows
    /// Connected until a sync run at or after it arrives (then that run decides and the optimistic time is dropped).
    private func connection(of a: MailAccount) -> AccountConnection {
        if let at = optimisticConnectedAt[a.id] {
            let newest = syncRuns.lazy.filter { $0.account == a.id }.map(\.ts).max()
            if let newest, newest >= at {
                optimisticConnectedAt[a.id] = nil
            } else {
                return .connected(lastSync: at)
            }
        }
        return AccountConnection.of(a, runs: syncRuns, hasLogin: services.storedPassword(a) != nil)
    }

    /// Reads the server's folder names with the saved password (read-only login, LIST).
    public func readFolders(_ id: String) async {
        guard let a = accounts.first(where: { $0.id == id }) else { return }
        let result: ConnectionTestResult
        if a.usesOAuth {
            // Outlook signs in with OAuth: the saved token (refreshed when due), never a password.
            guard let login = try? await services.mailLogin(a) else { notice = "Sign in to \(a.username) again first."; return }
            result = await services.connection.test(a, login: login)
        } else {
            guard let password = services.storedPassword(a) else { notice = "No app password is saved for \(a.username)."; return }
            result = await services.connection.test(a, password: password)
        }
        if result.ok { serverFolders[id] = result.serverFolders; result.remember(account: id, in: store); notice = nil }
        else { notice = "Could not read the folders: \(result.error ?? "the login did not work")." }
    }

    /// Switches reading one folder on or off; for a filed folder, showing it in the feed (under Choose). Drafts and
    /// Trash stay available to the guarded writes either way.
    public func setSync(_ on: Bool, folder: String, account id: String) {
        updateAccount(id) { a in AccountFolders.setSync(on, folder: folder, in: &a) }
    }

    /// Inbox only, All folders or Choose. Switching to Choose starts from what All folders showed, so nothing
    /// disappears until a switch is turned off.
    public func setFolderChoice(_ choice: FolderChoice, account id: String) {
        let discovered = FeedFolders.discovered(account: id, in: store)
        updateAccount(id) { a in AccountFolders.choose(choice, for: &a, discovered: discovered) }
    }

    /// The filed folders the last sync's listing found for an account.
    public func discoveredFolders(_ id: String) -> [String] { FeedFolders.discovered(account: id, in: store) }

    /// Sets the folder Archive moves mail to (iCloud and other IMAP). Gmail archives by removing the Inbox label.
    public func setArchiveFolder(_ name: String, account id: String) {
        updateAccount(id) { a in
            if let i = a.folders.firstIndex(where: { $0.name == name }) {
                var f = a.folders.remove(at: i)
                f.role = .archive
                let first = a.folders.firstIndex { $0.role == .archive } ?? a.folders.count
                a.folders.insert(f, at: first)
            } else {
                let first = a.folders.firstIndex { $0.role == .archive } ?? a.folders.count
                a.folders.insert(MailFolder(name, .archive), at: first)
            }
        }
    }

    /// Sets the folder reply drafts are saved to.
    public func setDraftsFolder(_ name: String, account id: String) {
        updateAccount(id) { a in
            a.folders.removeAll { $0.role == .drafts || $0.name == name }
            a.folders.append(MailFolder(name, .drafts))
        }
    }

    /// Connected accounts that can send mail via SMTP.
    public var sendableAccounts: [MailAccount] { accounts.filter { $0.submission != nil } }

    /// Sets the default account used when replying to mail received in `accountID` (nil = reply from that account).
    public func setDefaultReplyAccount(_ replyAccountID: String?, for accountID: String) {
        let cleaned: String? = (replyAccountID == nil || replyAccountID == accountID) ? nil : replyAccountID
        if let cleaned, !accounts.contains(where: { $0.id == cleaned && $0.submission != nil }) { return }
        var all = accounts
        guard let i = all.firstIndex(where: { $0.id == accountID }) else { return }
        guard all[i].defaultReplyAccountID != cleaned else { return }
        all[i].defaultReplyAccountID = cleaned
        do {
            try MailAccounts.save(all, to: store)
            accounts = all
            services.preferencesChanged()
            notice = nil
        } catch {
            notice = "That could not be saved."
        }
    }

    func updateAccount(_ id: String, _ change: (inout MailAccount) -> Void) {
        var all = accounts
        guard let i = all.firstIndex(where: { $0.id == id }) else { return }
        change(&all[i])
        do {
            try MailAccounts.save(all, to: store)
            accounts = all
            // The feed shows the new choice at once, before the next sync reads the folders.
            try? FeedFolders.apply(all[i], in: store)
            services.sourcesChanged(.mail())
            notice = nil
        } catch {
            notice = "That could not be saved."
        }
    }

    /// A role for a server folder switched on by name. Since 3 December 2026 an unknown name is a filed folder (shown
    /// in the feed), not archive: only the account's archive, folders under it and folders called Archive are archive.
    nonisolated static func guessRole(_ name: String, archive: String? = nil) -> FolderRole? {
        MailFolder.guessRole(name, archive: archive)
    }

    // MARK: Models

    public var modelsDirty: Bool {
        (try? classifier.setting(at: Date(timeIntervalSince1970: 0)))?.withoutDates != savedClassifier.withoutDates
            || !classifier.apiKey.isEmpty || !summary.apiKey.isEmpty
            || (try? summary.setting(at: Date(timeIntervalSince1970: 0)))?.withoutDates != savedSummary?.withoutDates
            || fallbackDirty
    }

    /// Backups count only with a cloud assistant model; otherwise they are kept as saved and not shown.
    var backupsInUse: Bool { summary.place == .withAPIKey }

    private var fallbackDirty: Bool {
        guard backupsInUse else { return false }
        return !fallback.apiKey.isEmpty || fallback.unchecked.withoutDates != savedFallback?.withoutDates ?? ModelFallbackSetting().withoutDates
    }

    public var modelsMissing: String? { classifier.missing ?? summary.missing ?? (backupsInUse ? fallback.missing : nil) }

    /// Reads which model is answering (cheap: one lock). Called on reload, when the panes appear and when
    /// `ModelHealth.didChange` arrives.
    public func refreshFallbackStatus() {
        let s = services.modelHealth.status
        if fallbackStatus != s { fallbackStatus = s }
    }

    /// Saves the choices. A consent already given for a host is kept with its original date. Backups are saved only
    /// with a cloud assistant model; saving forgets every cooldown, so the new choice is tried at once.
    public func saveModels() {
        do {
            let now = services.now()
            if backupsInUse { _ = try fallback.setting(at: now) }      // nothing is saved when the backups are incomplete
            try classifier.save(to: store, secrets: services.secrets, at: now)
            var c = ClassifierSetting.load(from: store)
            c.consents = c.consents.map { new in savedClassifier.consents.first { $0.sameOrigin(as: new) } ?? new }
            try c.save(to: store)
            try summary.save(to: store, secrets: services.secrets, at: now)
            if var s = try ModelRouteSetting.load(from: store), let old = savedSummary?.consent, s.consent?.sameOrigin(as: old) == true {
                s.consent = old
                try s.save(to: store)
            }
            if backupsInUse {
                try fallback.save(to: store, secrets: services.secrets, at: now)
                if var f = ModelFallbackSetting.load(from: store), let old = savedFallback?.backupConsent,
                   f.backupConsent?.sameOrigin(as: old) == true {
                    f.backupConsent = old
                    try f.save(to: store)
                }
            }
            services.modelHealth.reset()
            services.modelsChanged()
            reload()
            notice = "Saved. New mail uses the new choice; mail already sorted keeps its tags."
        } catch ModelChoiceError.consentRequired(let why), ModelChoiceError.incomplete(let why) {
            notice = why
        } catch {
            notice = "That could not be saved."
        }
    }

    public func revertModels() { reload() }

    public func downloadGLiNER() {
        guard glinerProgress == nil, !glinerInstalled, !glinerChecking else { return }
        glinerProgress = 0
        let install = services.installGLiNER
        let update: @MainActor @Sendable (Double) -> Void = { [weak self] v in
            if self?.glinerProgress != nil { self?.glinerProgress = v }
        }
        Task { [weak self] in
            do {
                try await install { v in Task { @MainActor in update(v) } }
                self?.glinerInstalled = true
                self?.services.modelsChanged()
            } catch {
                self?.notice = "The download did not finish; nothing half-written was kept."
            }
            self?.glinerProgress = nil
        }
    }

    public func removeGLiNER() {
        try? services.models()?.remove()
        glinerInstalled = false
        services.modelsChanged()
        notice = "The downloaded sorting model was removed; rules sort your mail until it is downloaded again."
    }

    public func detectServers() async {
        detecting = true
        services.onDevice?.refresh()
        appleAvailable = services.onDevice.map { $0.apple == .ready } ?? services.appleAvailable()
        servers = await services.detector.detect()
        detecting = false
    }

    /// Rules revision 2: the owner-run replay (counts only), and whether it is running.
    public private(set) var replay: LaneReplayReport?
    public private(set) var replaying = false

    public func runReplay(days: Int = 90) {
        guard !replaying else { return }
        replaying = true
        let data = RuntimeStore(store), now = Int(services.now().timeIntervalSince1970)
        Task { [weak self] in
            let report = try? await Task.detached(priority: .utility) { try data.replay(now: now, days: days) }.value
            self?.replay = report
            self?.replaying = false
            if report == nil { self?.notice = "The replay did not finish; nothing was changed." }
        }
    }

    public func loadCompare() async {
        compare = (try? await CompareReport.load(store, now: Int(services.now().timeIntervalSince1970))) ?? []
    }

    // MARK: You

    public func saveYou() {
        do {
            try ProfilePreferences.save(context, to: store)
            try FavouritePreferences.save(favourites, to: store)
            var owner = OwnerProfile.load(from: store) ?? OwnerProfile()
            if owner.name != ownerName.trimmingCharacters(in: .whitespacesAndNewlines) {
                owner.name = ownerName
                try owner.save(to: store)
            }
            ownerName = OwnerProfile.load(from: store)?.name ?? ""
            context = ProfilePreferences.load(from: store)
            favourites = FavouritePreferences.load(from: store)
            services.profileChanged()
            notice = "Saved."
        } catch {
            notice = "That could not be saved."
        }
    }

    /// Adds a writer by address or part of the name. Kept as your own choice through every refresh.
    public func addWriter(match: String, name: String) {
        let m = match.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !m.isEmpty, !favourites.creators.contains(where: { $0.match.lowercased() == m.lowercased() }) else { return }
        favourites.creators.append(Creator(match: m, name: name.isEmpty ? nil : name, source: "manual", on: true))
        saveYou()
    }

    /// Switches a writer on or off. Off is remembered even for writers Counterphase found itself.
    public func setWriter(_ match: String, on: Bool) {
        guard let i = favourites.creators.firstIndex(where: { $0.match == match }) else { return }
        favourites.creators[i].on = on
        saveYou()
    }

    /// Removes a writer you added. One Counterphase found is switched off instead, or it would come back.
    public func removeWriter(_ match: String) {
        guard let i = favourites.creators.firstIndex(where: { $0.match == match }) else { return }
        if favourites.creators[i].source == "manual" { favourites.creators.remove(at: i) } else { favourites.creators[i].on = false }
        saveYou()
    }

    public func importPrototype(from folder: URL) {
        do {
            let data = try services.readPrototype(folder)
            guard !data.isEmpty else { importResult = "That folder has none of the prototype's files."; return }
            importResult = try PrototypeImport.apply(data, to: store).sentence
            reload()
            services.profileChanged()
            services.modelsChanged()
        } catch {
            importResult = "The folder could not be read. Choose the Topline-NC folder itself."
        }
    }

    // MARK: Privacy and data

    public var privacyLines: [PrivacyLine] {
        PrivacyReport.lines(accounts: accounts, classifier: savedClassifier, summaries: savedSummary, brief: brief,
                            glinerInstalled: glinerInstalled, travel: TravelSettings.resolve(brief, file: services.config()),
                            fallback: savedFallback) + outThereLines + readwiseLines
    }

    /// Readwise Reader, when connected and switched on (Settings → Accounts).
    var readwiseLines: [PrivacyLine] {
        guard services.readwise?.isActive == true else { return [] }
        return [PrivacyLine(title: "Reading list · Readwise Reader",
                            detail: "Reads Reader's Later from readwise.io, and sends the address and title of pages you save, and Done, with your token.",
                            kind: .leaves)]
    }

    public func exportData() throws -> Data { try DataExport.json(store, now: services.now()) }

    /// Wipes everything this app keeps (`DataWiper.removes`). The mailboxes are not touched.
    /// In the live app, call `wipeAllAsync()` so in-flight syncs and writers are cancelled and awaited first (S3).
    public func wipeAll() {
        performWipe()
    }

    /// Cancels and awaits active sync cycles and mailbox writers, wipes the store and verifies it is empty before
    /// reporting success (S3, 5 December 2026).
    public func wipeAllAsync() async {
        await services.beforeWipe()
        performWipe()
    }

    private func performWipe() {
        do {
            let outcome = try DataWiper.wipe(store, secrets: services.wiper, models: services.models(), files: services.wipeFiles)
            services.afterWipe()
            reload()
            notice = outcome.leftovers.isEmpty
                ? "Everything Counterphase kept on this Mac was deleted. Your mailboxes were not touched."
                : "Deleted, except \(outcome.leftovers.joined(separator: ", ")). Delete all data again to retry. Your mailboxes were not touched."
        } catch {
            notice = "The wipe did not finish: \(error.localizedDescription)"
        }
    }
}

extension ClassifierSetting {
    /// For comparing a draft with what is saved: consent dates do not count.
    var withoutDates: [String] {
        [primary.rawValue, shadow?.rawValue ?? "-"] + consents.map(\.boundOrigin.description).sorted()
    }
}

extension ModelRouteSetting {
    var withoutDates: [String] { [route.kind.rawValue, route.model, route.endpoint?.absoluteString ?? "-", consent?.boundOrigin.description ?? "-"] }
}

extension ModelFallbackSetting {
    var withoutDates: [String] {
        [backup?.kind.rawValue ?? "-", backup?.model ?? "-", backup?.endpoint?.absoluteString ?? "-",
         backupConsent?.boundOrigin.description ?? "-", local?.rawValue ?? "-"]
    }
}
