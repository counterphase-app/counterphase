// The app on live data. One object owns the store, the read sync, the guarded actions, the classifiers, the summary
// engine, EventKit and the three screens' models, and runs the prototype's loop (tools/nc/nc.py
// `decide_and_summarise`, pipeline.run, matters.items, brief.build, shadow.run):
//
//   launch: paint from the store (no network) → sync
//   when: `MailScheduler` alone decides (IDLE changes → the inbox; every 15 minutes and on activation → everything;
//   accounts without IDLE polled; wake and network changes → one catch-up), plus Sync Now and account changes
//   full cycle: sync → pipeline when the store changed (refit, decisions, favourites)
//     → classifier tags for inbox mail without them → matters rules + freshness → Mail and the Brief
//     → summaries queued (opened, then New, then Recent) when a summary route is configured, each updating its item
//     → the shadow classifier, when one is configured, on the same mail
//
// Store and model work runs off the main actor; the main actor only swaps finished results into the views.
// Nothing here writes to a mailbox: writes happen only in `LiveMailActions`, on a key or a click.

import Foundation
import Observation
import CounterphaseConfig
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

@MainActor @Observable
public final class CounterphaseRuntime {
    public let shell: ShellModel
    public let store: CounterphaseStore
    public let accountSaver: any AccountSaving
    /// counterphase.toml: the folder, the watcher and the snapshot in use (file > Settings > defaults).
    public let config: ConfigCenter

    public private(set) var accounts: [MailAccount] = [] {
        didSet { syncAccountDirectory() }
    }

    private func syncAccountDirectory() {
        shell.mail.hasAccount = !accounts.isEmpty
        let directory = MailAccountDirectory(mailAccounts: accounts)
        shell.mail.setAccounts(directory)
        shell.brief.mailAccounts = directory
    }
    public private(set) var syncing = false
    public private(set) var lastSynced: Date?
    /// The last sync or model problem, as fixed text (never server text or mail content).
    public private(set) var lastError: String?
    public private(set) var faults: [String] = []
    public private(set) var classifierName = ""
    /// "none", "local model", "<provider>", or why the configured route could not be built.
    public private(set) var summariesName = "none"
    /// The last failed summary request, shown beside the summaries line until one succeeds.
    public private(set) var summaryError: String?
    /// First run: no account and onboarding never finished. The window shows onboarding instead of the shell.
    public private(set) var needsOnboarding = false
    /// True from a refresh until its cycle (sync, sorting, tags) has finished. Onboarding's first pull watches it.
    public private(set) var cycling = false
    /// The Settings pane to show next; the menu and the shell set it before opening Settings.
    public var settingsPane: SettingsPane = .accounts
    /// The Agents page asked for "Add an agent…": Settings starts the set-up and clears this.
    public var addAgentRequested = false
    /// Software updates (Sparkle, set by the app in Release builds with an update key) and, when there are none, why:
    /// Settings → General shows one or the other (Settings/UpdatesSettings.swift).
    @ObservationIgnored public var updates: SoftwareUpdates?
    @ObservationIgnored public var updatesOffReason = "This build does not check for updates."
    /// Opens the Settings window (set by the app's view, which has `openSettings`).
    @ObservationIgnored public var openSettings: (@MainActor () -> Void)?
    /// Help → Report a Problem…: the open report sheet on the main window (Support/ReportProblemLive.swift).
    public var reporting: ReportProblemModel?
    public internal(set) var mailPreferences = MailPreferences()
    public private(set) var briefPreferences = BriefPreferences()
    public private(set) var appearance = AppearancePreferences()

    // R2-D: Compare, the GLiNER download from the sidebar chip, feeds.
    @ObservationIgnored public var compare: CompareSession!
    public internal(set) var glinerProgress: Double?
    public internal(set) var glinerError: String?
    @ObservationIgnored public var glinerStore: @Sendable () -> GLiNERModelStore? = { try? GLiNERModelStore.applicationSupport() }
    @ObservationIgnored public var installGLiNER: @Sendable (@escaping @Sendable (Double) -> Void) async throws -> Void = { progress in
        try await GLiNERModelStore.applicationSupport().install(progress: progress)
    }
    @ObservationIgnored public var feedFetcher: any FeedFetching = URLSessionFeedFetcher()
    /// R4: `[[personal_agents]]` for the engine.
    @ObservationIgnored let personalSpecs = PersonalSpecsBox()
    /// Send to agent: reconcile the outbox on wake.
    @ObservationIgnored var dispatchWakeObserver: (any NSObjectProtocol)?
    // R3-C: Telegram messages and the built-in connections' HTTP (tests pass fakes).
    @ObservationIgnored public lazy var telegram: TelegramConnection = CounterphaseRuntime.liveTelegram(store: store, now: deps.now)
    @ObservationIgnored public var connectionHTTP: any ConnectionHTTP = URLSessionConnectionHTTP()
    /// Grok research (RuntimeGrok.swift): xAI's Responses API through the pinned model session; tests pass a fake.
    @ObservationIgnored public var grokHTTP: any GrokHTTP = LiveGrokHTTP()
    @ObservationIgnored var grokAvailabilityRefresh: Task<Void, Never>?
    @ObservationIgnored var quickRecipientsRefresh: Task<Void, Never>?
    @ObservationIgnored var grokRunning = false

    /// The last attribution pass (RuntimeAttribution.swift).
    @ObservationIgnored let attributionCache = AttributionCache()
    /// Filing agent exchanges into the Counterphase folder: one pass at a time, failed copies retried later.
    @ObservationIgnored let agentMailFiling = AgentMailFilingState()
    /// Message text for the reader, loaded when a mail opens.
    var bodies: [Int64: String] = [:]
    /// Mail beyond the inbox whose live copy is being read for the reader now (RuntimeR4Personal.swift).
    var liveReads: Set<Int64> = []
    /// Per mail, remote pictures hidden by Remote images → Ask first (the reader's "Images hidden · Load").
    var hiddenImages: [Int64: Int] = [:]
    /// Senders whose images always load, and mails whose images were loaded this session (RuntimeRemoteImages.swift).
    @ObservationIgnored var imageSenders = MailImageSenders()
    @ObservationIgnored var imagesLoaded: Set<Int64> = []

    @ObservationIgnored let deps: RuntimeDependencies
    /// The stray-copy check and clean-up, when the live writer is wired (Settings → Mail).
    public var mailMaintenance: (any MailMaintenance)? { deps.mailActions as? any MailMaintenance }
    @ObservationIgnored let data: RuntimeStore
    @ObservationIgnored private var classifiers: ClassifierSet
    @ObservationIgnored var summaries: CounterphaseModels.SummaryEngine?
    /// The reader's attachments, invitations and reply recipients, until the next reload.
    @ObservationIgnored let readerCache = ReaderExtrasCache()
    @ObservationIgnored private var started = false
    @ObservationIgnored private(set) var cycle: Task<Void, Never>?
    /// What to run once the current cycle ends (requests that meet while one runs merge into one).
    @ObservationIgnored private var again: SyncScope?
    /// Live mail: the one owner of sync timing (MailScheduler.swift).
    @ObservationIgnored private(set) var scheduler: MailScheduler!
    /// Mail shown while a sync still runs (RuntimeLanding.swift).
    @ObservationIgnored let landing = MailLanding()
    /// Set by Sync Now: the next cycle also fetches feeds that are not yet due (connections keep their own pace).
    @ObservationIgnored private var forceFeeds = false
    @ObservationIgnored private var work: [UUID: Task<Void, Never>] = [:]
    /// Follows Calendar changes (RuntimeEventKit.swift).
    @ObservationIgnored var calendarWatch: Task<Void, Never>?
    /// The iPhone companion's bridge, only while its setting is on (RuntimeCompanion.swift).
    @ObservationIgnored var companion: CompanionBridge?
    @ObservationIgnored var companionObserver: (any NSObjectProtocol)?
    /// Follows the assistant model's backups for Needs a hand (RuntimeExtras.swift).
    @ObservationIgnored var modelHealthObserver: (any NSObjectProtocol)?
    @ObservationIgnored private var summarising: Set<Int64> = []
    /// R2-B: the summary model's cache key, and the messages it has already summarised (so others' rows show but
    /// this model still gets its turn).
    @ObservationIgnored private var summaryModelKey: String?
    @ObservationIgnored private var summarisedByModel: Set<Int64> = []
    @ObservationIgnored private var smartRunner: SmartActionRunner?
    @ObservationIgnored private var shadowRunning = false
    /// Reply style: one learning run at a time (RuntimeReplyStyle.swift).
    @ObservationIgnored var styleLearning = false
    @ObservationIgnored private var reloading = false
    @ObservationIgnored private var reloadAgain = false
    @ObservationIgnored private var reloadWaiters: [CheckedContinuation<Void, Never>] = []
    /// Full rebuilds from the store so far (each pass of `reload`). Tests count them: one archive makes none.
    @ObservationIgnored private(set) var reloadCount = 0
    /// Single-mail rebuilds so far (`refreshItems`).
    @ObservationIgnored private(set) var refreshCount = 0
    /// A full rebuild asked for after a pin, a read or a later: requests within `reloadDelay` merge into one.
    @ObservationIgnored private var reloadSoon: Task<Void, Never>?
    @ObservationIgnored private var timeReloadEnabled = false
    @ObservationIgnored private(set) var timeReload: Task<Void, Never>?
    @ObservationIgnored var waitForTimeReload: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    @ObservationIgnored private(set) var timeReloadDeadline: Date?
    @ObservationIgnored var reloadDelay: Duration = .milliseconds(400)
    @ObservationIgnored private var trackerMail: [TrackerMail] = []
    @ObservationIgnored private var calendarState: BriefCalendar = .events([])
    /// "Calendar access is off" while Counterphase's own (local) events still show in `calendarState`.
    @ObservationIgnored private var calendarNote: String?
    @ObservationIgnored let weather: (any WeatherFetching)?
    /// Upcoming's per-day weather and public holidays (Upcoming/UpcomingExtras.swift). Nil fetchers: cached values only.
    @ObservationIgnored let forecastFetcher: (any ForecastFetching)?
    @ObservationIgnored let holidayFetcher: (any HolidayFetching)?
    @ObservationIgnored public internal(set) var upcomingExtras: UpcomingExtrasService?
    @ObservationIgnored var upcomingPreferences = UpcomingPreferences()
    @ObservationIgnored private var weatherReading: (place: String, at: Date, value: BriefWeather)?
    /// Travel times on the Brief's events (opt-in; Apple Maps). Without an estimator nothing is routed.
    @ObservationIgnored public let travel: TravelCoordinator
    /// The top bar's networked chips (RuntimeChips.swift); the "+" chip's one-off hint, remembered on this Mac.
    @ObservationIgnored public let chipBoard: ChipBoard
    @ObservationIgnored let chipNudge: any ChipNudgeStoring
    /// The one-time "moved to the side panel" line (4 December 2026).
    @ObservationIgnored let sideMove: any SideMoveStoring
    /// Sources changed (RuntimeSources.swift): the one signal Settings and onboarding post when what the Brief reads
    /// changes; the new source is fetched at once and the Brief rebuilt, debounced. Also the refresh on activation and wake.
    @ObservationIgnored public let sources: SourceSync
    /// Items arrived (ItemArrivals.swift): new feed items or agent posts reach the Brief within about a second, without
    /// a reload; the agent folders are watched for it (live app only).
    @ObservationIgnored public let arrivals = ItemArrivals()
    @ObservationIgnored var folderEvents: FolderEvents?
    /// When agents were last read for an arrival; agents that write constantly are read at most every `agentsGap`.
    @ObservationIgnored var agentsReadAt: ContinuousClock.Instant?
    @ObservationIgnored var agentsDeferred: Task<Void, Never>?
    /// Only agents not yet set up to push are read this way (a fallback); a busy one is read every few minutes.
    @ObservationIgnored var agentsGap: Duration = .seconds(180)
    /// Activation and wake, for `sources` (live app only).
    @ObservationIgnored var sourceObservers: [(NotificationCenter, any NSObjectProtocol)] = []
    /// Feeds, built-in connections: one pass at a time; requests during a pass become one more (RuntimeSources.swift).
    @ObservationIgnored let feedsPass = CoalescedPass()
    @ObservationIgnored let connectionsPass = CoalescedPass()
    @ObservationIgnored var feedsForce = false
    /// What the last feeds pass did (a refresh by hand names the sites that asked to wait).
    @ObservationIgnored var lastFeedReport = FeedRefreshReport()
    /// A mail cycle ran for a sources change and rebuilt Mail and the Brief itself; the debounced rebuild skips its reload.
    @ObservationIgnored var mailFreshFromCycle = false

    public init(_ deps: RuntimeDependencies, accountSaver: any AccountSaving = KeychainAccountSaver(),
                weather: (any WeatherFetching)? = nil, travelEstimator: (any TravelEstimator)? = nil,
                travelLocator: any TravelLocating = NoTravelLocator(), chipHTTP: (any ConnectionHTTP)? = nil,
                chipKeys: any ChipKeyReading = NoChipKeys(), chipNudge: any ChipNudgeStoring = DefaultsChipNudge(),
                sideMove: any SideMoveStoring = DefaultsSideMove(),
                forecasts: (any ForecastFetching)? = nil, holidays: (any HolidayFetching)? = nil) {
        self.weather = weather
        self.forecastFetcher = forecasts
        self.holidayFetcher = holidays
        self.chipNudge = chipNudge
        self.sideMove = sideMove
        self.deps = deps
        self.store = deps.store
        self.accountSaver = accountSaver
        config = ConfigCenter(store: deps.store)
        data = RuntimeStore(deps.store)
        classifiers = deps.classifiers(deps.store)

        let link = RuntimeLink()
        let mailActions = RefreshingMailActions(deps.mailActions, changed: { await link.runtime?.afterAction() },
                                                settled: { action, item in await link.runtime?.settled(action, on: item) })
        let reminderCompletion = LiveReminderCompletion(source: deps.reminders) { await link.runtime?.afterAction() }
        let calendar = deps.calendar
        let now = deps.now
        let mail = MailViewModel(items: [], actions: mailActions, clock: MailClock(now: now(), calendar: calendar), storeLoaded: false)
        mail.laterNow = { now() }       // Later's times from now, not from the last reload
        let reminders = RemindersViewModel(source: deps.reminders, now: now, calendar: calendar)
        let brief = BriefModel(inputs: BriefInputs(), mailActions: mailActions, reminderActions: reminderCompletion,
                               feedback: StoreBriefFeedback(store: deps.store), calendar: calendar, now: { now() })
        let doneStore = deps.store
        brief.saveDoneEvents = { try? doneStore.setSetting("brief.doneEvents", json: $0) }
        brief.loadDoneEvents(doneStore.preference("brief.doneEvents", default: [String: Timestamp]()))
        brief.saveHiddenHere = { try? doneStore.setSetting("brief.hiddenHere", json: $0) }     // cleared from the Brief only
        brief.loadHiddenHere(doneStore.preference("brief.hiddenHere", default: [String: Timestamp]()))
        let tracking = TrackingModel(store: TrackerStateStore(deps.store.db), calendar: calendar, now: { now() })
        shell = ShellModel(mail: mail, reminders: reminders, brief: brief, tracking: tracking)
        shell.readingStats = ReadingStatsModel(store: deps.store)
        travel = TravelCoordinator(store: deps.store, brief: brief, estimator: travelEstimator, locator: travelLocator, now: { now() })
        // Without an HTTP client (tests, previews) networked chips stay on their cached values and never fetch.
        chipBoard = ChipBoard.stored(in: deps.store, http: chipHTTP, keys: chipKeys, calendar: calendar, now: { now() })
        sources = SourceSync(now: { now() })

        link.runtime = self
        scheduler = MailScheduler(timing: MailScheduler.Timing(activePoll: deps.interval), live: deps.liveMail) { [weak self] scope in
            self?.refresh(scope)
        }
        config.onChange = { [weak self] old, new in self?.configChanged(from: old.values, to: new.values) }
        config.start()
        APType.scale = config.values.textScale
        brief.caps = config.values.briefCaps
        if deps.liveMail != nil { brief.visitDefaults = .standard }      // the greeting knows a return after a break across launches
        if deps.liveMail != nil { mail.heldCue.use(.standard) }          // held back since you last looked, per Mac
        applyOwnerToBrief()
        classifierName = classifiers.name
        configureSummaries()
        mail.body = { [weak self] item in self?.bodies[item.id] }
        let runner = SmartActionRunner(store: deps.store, mail: mail, now: now)
        smartRunner = runner
        mail.runSmart = { [weak runner] action, item in runner?.run(action, on: item) }
        configureTracking(runner: runner, primary: classifiers.primary)     // Tracking panel (RuntimeTracking.swift)
        configureFollowUps()                    // Track (W): follow-up tracking for mail (RuntimeFollowUps.swift)
        configureUpcoming()                     // Agenda: Calendar five weeks ahead and further (RuntimeUpcoming.swift)
        configureKnowledge(runner: runner)      // R4: Summary panel, knowledge saves, agent hand-over (RuntimeKnowledge.swift)
        brief.runSmart = { [weak runner, weak brief] action, item in
            // Reading and translating happen in the Mail tab's reader: go there first.
            switch action.kind {
            case .read, .translate: brief?.navigate(.mail(item))
            default: break
            }
            runner?.run(action, on: item)
        }
        mail.onOpen = { [weak self] item in self?.opened(item) }
        wireRemoteImages()          // Settings → Mail → Remote images (RuntimeRemoteImages.swift)
        wireMailPolish(cache: readerCache)
        // R2-A: quick feedback on the teaching path, search on the store's index, the stored reasons for Why here.
        mail.feedbackSink = StoreMailFeedback(store: deps.store, clock: { now() })
        mail.onFeedback = { [weak self] in await self?.reload() }
        mail.searchIndex = StoreMailSearchIndex(store: deps.store)
        let data = RuntimeStore(deps.store)
        mail.reasons = { item in (try? await Task.detached { try data.reasons(item.id) }.value) ?? [] }
        shell.focus.services = StoreFocusServices(store: deps.store)
        brief.onRefreshed = { [weak self] in self?.travel.briefRefreshed() }
        shell.focus.documentLoader = { id in try? await Task.detached { try data.readerDocument(id) }.value }
        brief.load = { [weak self] in await self?.briefInputs(fetchCalendar: true) ?? BriefInputs() }
        // A reminder added from an event or a mail shows in Today and Reminders at once.
        brief.changed = { [weak self] in await self?.afterAction() }
        runner.changed = { [weak self] in await self?.afterAction() }
        brief.handoffs = LiveEventHandoffs(store: deps.store)      // R2-A: Remind me…, Run shortcut…
        shell.addAccount = { [weak self] in self?.showSettings(.accounts) }
        shell.chooseModels = { [weak self] in self?.showSettings(.models) }
        shell.syncNow = { [weak self] in self?.syncNow() }
        // ⌘R and the ↻ in Mail: mail now (feeds that are due follow, as on every full sync).
        shell.mail.syncNow = { [weak self] in self?.refresh() }
        shell.mail.openAccounts = { [weak self] in self?.showSettings(.accounts) }
        shell.mail.correctAttribution = { [weak self] item, agent, always in self?.correctAttribution(item, agent: agent, always: always) }
        shell.mail.agentsForAccount = { [weak self] id in
            guard let self else { return [] }
            return ((try? MailAccounts.load(from: self.store)) ?? []).first { $0.id == id }?.agents ?? []
        }

        accounts = (try? MailAccounts.load(from: deps.store)) ?? []
        syncAccountDirectory()     // observers do not run in an initialiser
        if !OnboardingRecord.isComplete(deps.store) {
            // No account, or an onboarding that was cut short (quit after Connect): onboarding, resumed after Connect
            // when an account is there (OnboardingFlow). Accounts with no started record predate onboarding.
            if accounts.isEmpty || OnboardingRecord.isStarted(deps.store) {
                needsOnboarding = true
                try? OnboardingRecord.markStarted(deps.store, at: deps.now())
            } else {
                try? OnboardingRecord.markComplete(deps.store, at: deps.now())
            }
        }
        loadPreferences(launch: true)
        configureR2D()
        configureR3B()
        configureFeedInsights()     // Trending and Ask in Feeds (RuntimeFeedInsights.swift)
        configureAsk()              // Shared Ask in Mail, Agenda and the Brief (RuntimeAsk.swift)
        configureItemAsk()          // Ask about this item, in the reader (RuntimeItemAsk.swift)
        configureBriefFavourites()  // From your favourites on the Brief (RuntimeBriefFavourites.swift)
        configureBriefOverview()    // The PA's note under Ask on the Brief (RuntimeBriefOverview.swift)
        configureReadingList()      // Read later from Mail and Feeds (RuntimeReadingList.swift)
        configurePodcast()          // the podcast player: store, Now Playing, restore (RuntimePodcast.swift)
        configurePodcastFind()      // find a show by name, a show's page (RuntimePodcastFind.swift)
        configureHighlights()       // organised highlights (RuntimeHighlights.swift)
        configureR3C()
        configurePersonalAgents()   // R4
        configureTaught()           // What you've taught: rules, the bar's words, the migration (RuntimeTaught.swift)
        configureDispatch()         // Send to agent (RuntimeDispatch.swift)
        configurePush()             // agents that push through counterphase-agent (RuntimePush.swift)
        configureAgentEmail()       // writing to email agents (RuntimeAgentEmail.swift)
        configureAgentIcons()       // agent faces: custom, app icon or monogram (AgentIcons.swift)
        configureTaskApps()         // Todoist and Things (RuntimeTasks.swift)
        configureQuickAdd()         // Quick add in Agenda, ⌘N (RuntimeQuickAdd.swift)
        configureScreenshotAgenda() // Screenshot to Agenda: drop, paste or pick an image (RuntimeScreenshot.swift)
        configureShare()            // Share… (⇧S) by email from your own account (RuntimeShare.swift)
        configureTeaching()         // Tell Counterphase… and What Counterphase knows (Knowledge/TeachShell.swift)
        configureChips()
        configureSources()          // sources changed → fetch now, rebuild the Brief (RuntimeSources.swift)
        configureArrivals()         // items arrived → the Brief re-picks within a second (RuntimeArrivals.swift)
        configureCompanion()        // iPhone companion, off unless a developer flag and the setting (RuntimeCompanion.swift)
        updateFooter()
    }

    /// The app's runtime on the real store and services.
    public static func live() throws -> CounterphaseRuntime {
        let runtime = CounterphaseRuntime(try .live(), weather: OpenMeteoWeather(), travelEstimator: MapKitTravelEstimator(),
                                          travelLocator: CoreLocationTravelLocator(), chipHTTP: URLSessionConnectionHTTP(),
                                          chipKeys: KeychainChipKeys(), forecasts: OpenMeteoWeather(),
                                          holidays: NagerHolidays())
        // The reader's "Preparing on-device model…" only while that model really is on its way: the built-in model
        // downloading, or Apple preparing its own. After "Download later", a paused or failed download, or with Apple
        // Intelligence off, it says what to do instead of showing working dots for ever.
        runtime.shell.mail.onDeviceComing = {
            let setup = OnDeviceSetup.shared
            return setup.isDownloading || setup.apple == .preparing
        }
        // Needs a hand: an on-device model that was put off, paused or failed, and its download (RuntimeOnDevice.swift).
        runtime.shell.extras.onDeviceWait = { OnDeviceSetup.shared.waitsOn }
        runtime.shell.extras.downloadOnDevice = { [weak runtime] in runtime?.onDevice.downloadBuiltIn() }
        return runtime
    }

    // MARK: Onboarding and Settings

    public func showSettings(_ pane: SettingsPane) {
        settingsPane = pane
        openSettings?()
    }

    /// "Add an agent…" from the Agents page: Settings opens on Agents with the set-up sheet up. The Settings scene
    /// takes the request when it appears, or at once when it is already open (Runtime/SetupSheets.swift).
    public func showAddAgent() {
        addAgentRequested = true
        showSettings(.agents)
    }

    /// Onboarding is done: remembered in the store, the Brief shows.
    public func finishOnboarding() {
        try? OnboardingRecord.markComplete(store, at: deps.now())
        needsOnboarding = false
        shell.select(.brief)
    }

    /// Reads the Mail and Brief preferences into the screens. At launch the side panel takes its saved state; later
    /// the `]` key's state stands unless the preference itself changed.
    public func loadPreferences(launch: Bool = false) {
        let oldSide = briefPreferences.sidePanel
        mailPreferences = store.preference(MailPreferences.key, default: MailPreferences())
        shell.mail.frame = mailPreferences.frame
        shell.mail.signature = mailPreferences.signature
        shell.mail.replyInstructions = mailPreferences.replyInstructions.trimmingCharacters(in: .whitespacesAndNewlines)
        shell.mail.undoSendSeconds = mailPreferences.undoSendSeconds
        shell.mail.composeFont = mailPreferences.composeFont
        shell.mail.composeFontSize = mailPreferences.composeFontSize
        shell.mail.confirmBulkArchive = mailPreferences.confirmBulkArchive
        shell.mail.archiveAfterReply = mailPreferences.archiveAfterReply
        if shell.mail.checkmark != mailPreferences.checkmark { shell.mail.checkmark = mailPreferences.checkmark }
        if !launch { refreshQuickRecipients() }
        shell.mail.availableFromOptions = { [weak self] in self?.data.allFromOptions() ?? [] }
        imageSenders = store.preference(MailImageSenders.key, default: MailImageSenders())
        briefPreferences = store.preference(BriefPreferences.key, default: BriefPreferences())
        appearance = store.preference(AppearancePreferences.key, default: AppearancePreferences()).overridden(by: config.values)
        appearance.applyToApp()
        if launch || oldSide != briefPreferences.sidePanel { shell.sideOpen = briefPreferences.sidePanel }
        applyBriefSettings()
        applyRetention(launch: launch)      // RuntimeRetention.swift
        refreshWeather()
        applyTravel()
        upcomingPreferences = store.preference(UpcomingPreferences.key, default: UpcomingPreferences())
        upcomingExtras?.refresh()
        loadBonsai()
        loadFocusTools()           // the side panel's focus timer and sound (RuntimeFocusTools.swift)
        loadExtras()               // the side panel's sections (RuntimeExtras.swift)
        readerCache.clear()
        shell.mail.invalidateReaderConversation()
    }

    /// Travel times in force: counterphase.toml over Settings → Brief.
    private func applyTravel() {
        travel.apply(TravelSettings.resolve(briefPreferences, file: config.values))
    }

    func applyBriefSettings() {
        let file = config.values.briefChips
        let place = BriefChipResolution.weatherPlace(briefPreferences, file: file)
        let reading = weatherReading.flatMap { $0.place == place ? $0.value : nil }
        var settings = briefPreferences.briefSettings(weather: reading)
        if let file, !file.isEmpty {
            settings.chips = file
            settings.fromFile = true
        }
        settings.weather = place == nil ? nil : reading
        settings.readings = chipBoard.readings
        settings.nudge = ChipNudge.shows(done: chipNudge.done, chips: settings.chips)
        settings.movedLine = SideMoveNotice.line(chips: settings.chips, shownAt: sideMove.shownAt, done: sideMove.done, now: deps.now())
        if let extras = upcomingExtras?.extras {
            settings.elsewhere = extras.elsewhere
            settings.days = extras.weather
        }
        shell.brief.settings = settings
        chipBoard.update(specs: settings.chips, consented: settings.consented)
    }

    /// The weather for the bar's weather chip, at most once an hour, only while Open-Meteo has your OK.
    private func refreshWeather() {
        guard let weather, let place = BriefChipResolution.weatherPlace(briefPreferences, file: config.values.briefChips) else { return }
        if let r = weatherReading, r.place == place, deps.now().timeIntervalSince(r.at) < 3600 { return }
        // Settings saves on every keystroke: wait until the place has settled, and drop an answer for a place that is no
        // longer the setting (typing "London" must not leave "Lond"'s answer, or none, behind).
        func current(_ r: CounterphaseRuntime) -> String? { BriefChipResolution.weatherPlace(r.briefPreferences, file: r.config.values.briefChips) }
        track { [weak self] in
            try? await Task.sleep(for: .milliseconds(800))
            guard let self, current(self) == place else { return }
            if let r = self.weatherReading, r.place == place, self.deps.now().timeIntervalSince(r.at) < 3600 { return }
            guard let value = try? await weather.weather(for: place), current(self) == place else { return }
            self.weatherReading = (place, self.deps.now(), value)
            self.applyBriefSettings()
        }
    }

    /// counterphase.toml changed: the theme repaints at once; caps re-pick and windows re-tier without model calls;
    /// new interests rebuild the summary engine (new summaries only).
    private func configChanged(from old: ConfigValues, to new: ConfigValues) {
        APType.scale = new.textScale
        if old.appearance != new.appearance || old.darkStyle != new.darkStyle {
            appearance = store.preference(AppearancePreferences.key, default: AppearancePreferences()).overridden(by: new)
            appearance.applyToApp()
        }
        shell.brief.caps = new.briefCaps
        if old.travelEnabled != new.travelEnabled || old.travelModes != new.travelModes || old.travelFrom != new.travelFrom { applyTravel() }
        if old.feeds != new.feeds || old.interests != new.interests || old.writers != new.writers { feedsFileChanged(new.feeds) }
        if old.personalAgents != new.personalAgents { personalAgentsChanged() }   // R4
        if old.briefChips != new.briefChips { applyBriefSettings(); refreshWeather(); upcomingExtras?.refresh() }
        if old.grok != new.grok { grokFileChanged() }
        if old.interests != new.interests { configureSummaries(); updateFooter() }
        if old.freshness != new.freshness || old.writers != new.writers || old.interests != new.interests {
            track { [weak self] in await self?.reload() }
        }
    }

    /// Settings changed what the summaries know about the reader (Settings → You): the engine is rebuilt.
    public func profileChanged() {
        shell.favouriteSenders.reload()                  // Settings → You → Favourite people: the stars follow
        shell.brief.favourites.forgetSettings()
        shell.brief.overview.forgetSettings()
        applyOwnerToBrief()
        configureSummaries()
        updateFooter()
        track { [weak self] in await self?.reload() }      // names and interests also lift held mail (RuntimeTeaching.swift)
    }

    /// The greeting's first name and hemisphere, from the owner profile (Settings → You, onboarding's Your accounts).
    func applyOwnerToBrief() {
        let owner = OwnerProfile.load(from: store)?.cleaned
        shell.brief.ownerName = owner?.firstName
        shell.brief.southern = BriefGreeting.southernRegions.contains((owner?.region ?? "").uppercased())
    }

    /// Accounts were added, removed or edited (folders, archive or drafts folder): read again now; the sync and the
    /// Brief follow through the sources signal (RuntimeSources.swift).
    public func accountsChanged(adding: String? = nil) {
        loadAccounts()
        readerCache.clear()
        shell.mail.invalidateReaderConversation()
        try? FeedFolders.applyAll(accounts, in: store)
        scheduler.accountsChanged(accounts)
        updateFooter()
        sources.post(.mail(adding: adding))
    }

    /// Reads the accounts that are set up and retires the mail of any that no longer is (`retireMail`): at launch,
    /// when accounts change, and after a sync (one that was running when its account was removed can still record a
    /// few copies). When the accounts cannot be read nothing is retired: an unreadable setting is not "no accounts".
    /// Returns false when they could not be read.
    @discardableResult
    func loadAccounts() -> Bool {
        guard let loaded = try? MailAccounts.load(from: store) else { return false }
        accounts = loaded
        let retired = (try? store.retireMail(exceptAccounts: Set(loaded.map(\.id)), now: Timestamp(deps.now().timeIntervalSince1970))) ?? 0
        if retired > 0 {
            // The text of mail that left goes with it (a saved Reading list item and a recent order keep theirs).
            _ = try? store.pruneBodies(now: Timestamp(deps.now().timeIntervalSince1970))
        }
        return true
    }

    /// Removes an account: attempts each Keychain deletion independently, removes the account from settings, and if
    /// any Keychain entry failed to delete, records it for retry and throws `CredentialRemovalError.leftInKeychain`
    /// so the UI tells the owner plainly (S9, 5 December 2026). Its mail leaves every screen here (`loadAccounts`
    /// retires this Mac's record of its copies; the mailbox on the server is never touched) and the screens are read
    /// again through `accountsChanged`. The message rows stay until a wipe, since other tables refer to them.
    public func removeAccount(_ id: String, credentials: KeychainMailCredentials? = KeychainMailCredentials(),
                              deleter: (any MailCredentialDeleting)? = nil) throws {
        let all = try MailAccounts.load(from: store)
        var failedKeys: [String] = []
        let target = all.first(where: { $0.id == id })
        if let a = target, let effectiveDeleter = deleter ?? credentials?.keychain {
            failedKeys = CredentialCleanupStore.removeCredentials(for: a, using: effectiveDeleter)
        }
        var remaining = all.filter { $0.id != id }
        for i in remaining.indices where remaining[i].defaultReplyAccountID == id {
            remaining[i].defaultReplyAccountID = nil
        }
        try MailAccounts.save(remaining, to: store)
        if let a = target, !failedKeys.isEmpty {
            try? CredentialCleanupStore.record(failedKeys, accountID: a.id, username: a.username, in: store)
        }
        accountsChanged()
        if !failedKeys.isEmpty {
            throw CredentialRemovalError.leftInKeychain(failedKeys)
        }
    }

    /// After "Wipe all data": the screens empty, onboarding shows again. The caller has already wiped the store.
    public func afterWipe() {
        stop()
        started = false
        accounts = []
        lastSynced = nil
        lastError = nil
        faults = []
        shell.faults = []
        shell.brief.ask.canSearchX = false
        shell.social.insights.canSearchX = false
        shell.mail.quickRecipients = []
        shell.mail.contactsAuthorized = false
        bodies = [:]
        hiddenImages = [:]
        imagesLoaded = []
        weatherReading = nil
        upcomingExtras?.clear()
        chipBoard.reset()
        needsOnboarding = true
        try? OnboardingRecord.markStarted(store, at: deps.now())
        classifiers = deps.classifiers(store)
        classifierName = classifiers.name
        updateTrackingReferee(classifiers.primary)
        shell.tracking.reloadMarks()
        configureSummaries()
        loadPreferences(launch: true)
        updateFooter()
        track { [weak self] in await self?.reload() }
    }

    /// After Storage → Clear caches, Empty Reading list or Forget knowledge (StoragePane.swift; the caller has already
    /// cleared the store and the folders). Clearing used to reach only `loadPreferences`, so what the runtime held in
    /// memory from the cleared rows stayed on screen until the next launch: an emptied Reading list still listed its
    /// items, forgotten rules still showed in What you've taught, cleared mail text still opened from memory. Here
    /// each cleared kind drops its in-memory copies and the screens that show it are read again from the store.
    /// Amounts already read from order mail are kept in the store (`order_amount`), so Spending keeps its totals.
    public func storageCleared(_ kinds: [StorageKind]) {
        let kinds = Set(kinds)
        loadPreferences()       // as before: also reads the feed list again and empties the reader's extras
        if !kinds.isDisjoint(with: [.mail, .readingList, .images, .articles]) {
            bodies = [:]
            hiddenImages = [:]
            imagesLoaded = []
            ParsedBodyCache.shared.clear()
            TrackerExtrasCache.shared.clear()
            OrderAmountCache.shared.clear()
        }
        if kinds.contains(.knowledge) {
            KnowledgeContextCache.shared.clear()
            summarisedByModel = []
            shell.taught.reload()
            shell.knowledge.refreshRecent()
        }
        if kinds.contains(.readingList) {
            shell.readingList.reload()
            shell.readingList.highlights.reload()
        }
        if kinds.contains(.transcripts) {
            shell.podcast.transcripts.clearCache()
        }
        guard !kinds.isDisjoint(with: [.mail, .readingList, .knowledge, .feeds]) else { return }
        track { [weak self] in
            guard let self else { return }
            await self.reload()                     // Mail and the Brief, Spending, the agents' mail
            if kinds.contains(.feeds) { await self.shell.social.refresh() }
        }
    }

    // MARK: Lifecycle

    /// First paint from the store, before any network; then the first sync, and the scheduler from there on
    /// (live sessions, the 15-minute full sync, polling for accounts without IDLE, activation, wake and network).
    public func start() async {
        guard !started else { return }
        started = true
        timeReloadEnabled = true
        shell.readingStats.enable()
        if !loadAccounts() { accounts = [] }
        // Filed folders (3 December 2026): the feed shows each account's chosen folders from the first reload.
        try? FeedFolders.applyAll(accounts, in: store)
        await reload()
        guard started else { return }
        refreshGrokAvailability()
        refreshQuickRecipients()
        refresh()
        watchCalendar()
        // Launch reads every source through its own path; activation and wake refresh the stale ones from here on.
        sources.markRefreshed()
        // System observers (activation, wake, network, Low Power) only with live mail: tests and previews pass none.
        scheduler.start(accounts: accounts, observeSystem: deps.liveMail != nil)
        startPush()     // the inbox made, the helper linked, what waits imported
        if deps.liveMail != nil {
            // Files staged for coding agents a week ago or more go now, not only on the next send.
            Task.detached(priority: .utility) { AgentAttachmentStaging.live.cleanup() }
            _ = try? CredentialCleanupStore.retryAll(in: store, using: KeychainMailCredentials().keychain)
            observeSourceRefresh()
            let centre = NotificationCenter.default
            sourceObservers.append((centre, shell.agents.observePendingDeleteOnQuit(in: centre)))
            watchAgentFolders()
        }
    }

    /// Cancels and awaits every active sync cycle, background worker and mailbox writer before "Delete everything"
    /// wipes the store, so nothing in flight can write rows back afterwards (S3, 5 December 2026).
    public func prepareForWipe() async {
        shell.readingStats.disable()
        stop()
        started = false
        again = nil
        cycle?.cancel()
        reloadSoon?.cancel()
        for task in work.values { task.cancel() }
        await shell.readingStats.waitForWrites()
        await landing.finish()
        while true {
            if let c = cycle { await c.value; continue }
            if let t = work.values.first { await t.value; continue }
            if let r = reloadSoon { await r.value; if reloadSoon == r { reloadSoon = nil }; continue }
            if reloading { await Task.yield(); continue }
            if sources.isBusy { await sources.settled(); continue }
            if arrivals.isBusy { await arrivals.settled(); continue }
            break
        }
        await deps.mailActions.waitUntilIdle()
        if let mailSync = deps.sync as? MailSync {
            await mailSync.waitUntilIdle()
        }
    }

    public func stop() {
        grokAvailabilityRefresh?.cancel()
        quickRecipientsRefresh?.cancel()
        timeReloadEnabled = false
        timeReload?.cancel()
        timeReload = nil
        timeReloadDeadline = nil
        scheduler.stop()
        calendarWatch?.cancel()
        calendarWatch = nil
        for (centre, token) in sourceObservers { centre.removeObserver(token) }
        sourceObservers = []
        if let modelHealthObserver { NotificationCenter.default.removeObserver(modelHealthObserver) }
        modelHealthObserver = nil
        folderEvents?.stop()
        folderEvents = nil
        agentsDeferred?.cancel()
        shell.agents.cliRunner?.invalidate()
        arrivals.stop()
    }

    /// Sync and recompute everything. A call while a cycle runs queues one more.
    public func refresh() { refresh(.full) }

    /// Sync `scope` and recompute. Requests that arrive while a cycle runs merge into one follow-up cycle.
    public func refresh(_ scope: SyncScope) {
        guard started else { return }      // the first sync follows the first paint, in start()
        guard cycle == nil else { again = again.map { $0.merged(with: scope) } ?? scope; return }
        cycling = true
        if scope == .full { refreshWeather() }
        scheduler.ran(scope)
        cycle = Task { [weak self] in
            await self?.runCycle(scope)
            guard let self else { return }
            self.cycle = nil
            if let next = self.again { self.again = nil; self.refresh(next) } else { self.cycling = false }
        }
    }

    /// Sync Now (⇧⌘R, or the ↻ in the sidebar foot): mail now, and feeds even when their 30 minutes are not up.
    public func syncNow() {
        shell.dispatch?.reconcile()      // Send to agent: what is due goes, what is too old is held
        shell.tasks?.refreshDue(force: true)      // Task apps: today's and overdue to-dos, now
        forceFeeds = true
        refresh()
    }

    /// True while Mail or Brief has queued/in-flight mailbox writes (archive, bulk archive, delete, flags, send).
    public var hasPendingMailWrites: Bool {
        shell.mail.hasPendingMailWrites || shell.brief.hasPendingMailWrites
    }

    /// Waits for queued mailbox writes to reach the server before app termination, bounded by `timeout` so an offline
    /// server never blocks Quit indefinitely.
    public func flushPendingMailWrites(timeout: Duration = .seconds(25)) async {
        guard hasPendingMailWrites else { return }
        var finished = false
        let drain = Task { @MainActor in
            await self.shell.mail.waitForMailWrites()
            await self.shell.brief.waitForMailWrites()
            await self.deps.mailActions.waitUntilIdle()
            finished = true
        }
        let deadline = ContinuousClock.now.advanced(by: timeout)
        while !finished, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        if !finished { drain.cancel() }
    }

    /// Waits until the cycle, the summaries, the shadow run and any reload have finished. For tests and previews.
    public func waitUntilIdle() async {
        while true {
            if let c = cycle { await c.value; continue }
            if let t = work.values.first { await t.value; continue }
            if let r = reloadSoon { await r.value; if reloadSoon == r { reloadSoon = nil }; continue }
            if reloading { await Task.yield(); continue }
            if sources.isBusy { await sources.settled(); continue }
            if arrivals.isBusy { await arrivals.settled(); continue }
            return
        }
    }

    private func runCycle(_ scope: SyncScope) async {
        syncing = true
        shell.activity.set(.mail, "sync", ActivityText.checkingMail)
        updateFooter()
        let reports: [AccountSyncReport]
        let landed = mailLanded()      // a large pull shows as its batches land (RuntimeLanding.swift)
        switch scope {
        case .full: reports = await deps.sync.syncAll(landed: landed)
        case .inbox(let ids): reports = await deps.sync.syncInbox(accounts: ids, landed: landed)
        }
        await landing.finish()
        syncing = false
        shell.activity.set(.mail, "sync", nil)
        guard !Task.isCancelled else { return }
        note(reports)
        guard scope == .full else {
            // A light sync that found nothing new, gone or changed leaves the screens as they are (no reload).
            if Self.changedAnything(reports) { await processMail() }
            updateFooter()
            return
        }
        await process()
        refreshWeather()      // hourly at most; also retries a fetch that failed earlier
        chipBoard.refresh()   // each chip at its own pace (Refresh now on a chip asks at once)
        upcomingExtras?.refresh()   // a place's forecast every four hours at most, holidays monthly
    }

    /// The reports name new, removed or changed mail, a first pull or a failure (which the footer shows).
    static func changedAnything(_ reports: [AccountSyncReport]) -> Bool {
        reports.contains { r in
            r.error != nil || r.folders.contains { $0.newMessages + $0.gone + $0.flagUpdates > 0 || $0.firstPull || $0.error != nil }
        }
    }

    /// Everything after the sync, from the store only.
    func process() async {
        await processMail()
        let force = forceFeeds
        forceFeeds = false
        refreshOutThere(force: force)
        refreshConnections()
        refreshGrok()
        if let readwise = shell.readwise { track { await readwise.syncIfDue() } }
        updateFooter()
    }

    /// Mail only: pipeline, screens, tags, summaries, the shadow classifier.
    private func processMail() async {
        let data = data, now = nowStamp
        var ruleDecided = Set<Int64>()
        do {
            ruleDecided = try await Task.detached {
                try PrototypeImport.resolvePending(data.store)   // imported teaching meets mail the sync just found
                if try data.needsPipeline() { try data.runPipeline(now: now) }
                // What Counterphase knows: links and bylines read once per mail; mail a rule decides skips the classifier.
                return (try? data.indexKnowledge(now: now)) ?? []
            }.value
        } catch {
            lastError = "Sorting failed: the store could not be read"
        }
        // Live mail: what still needs its first decision is known before the screens read the new rows, so they wait.
        let set = classifiers
        let pending = ((try? await Task.detached(operation: { try data.unclassified(set.primary.id) }).value) ?? [])
            .filter { !ruleDecided.contains($0.id) }
        shell.mail.awaitingTriage = Set(pending.map(\.id))
        await reload()
        await classifyPending(pending)
        queueSummaries()
        runShadow()
        judgeLifts()        // suggestions confirmed or rejected by the assistant model, in the background (RuntimeTeaching.swift)
        learnReplyStyle()   // Sent mail checked, style cards rewritten when due (RuntimeReplyStyle.swift)
    }

    // MARK: Sync status

    private func note(_ reports: [AccountSyncReport]) {
        loadAccounts()
        var errors: [String] = []
        var faults: [String] = []
        for r in reports {
            if let e = r.error { errors.append("\(r.account): \(e)") }
            for f in r.folders {
                if let e = f.error { errors.append("\(r.account) \(f.folder): \(e)") }
                if f.fault != nil {
                    faults.append("Fault in \(r.account) \(f.folder): \(f.unreadLost) unread message(s) became read during a sync. "
                                  + "Counterphase does not mark mail read; please check the mailbox.")
                }
            }
        }
        if !reports.isEmpty, errors.isEmpty { lastSynced = deps.now() }
        noteHealth(reports)         // Needs a hand: each account's run of failures (RuntimeExtras.swift)
        lastError = errors.first.map(MailFailure.plain)      // shown in the sidebar's foot and onboarding's Ready step
        if !faults.isEmpty {
            self.faults = faults
        } else if !reports.isEmpty && errors.isEmpty {
            self.faults = []
        }
        shell.faults = self.faults
    }

    private func updateFooter() {
        let time = DateFormatter()
        time.locale = Locale(identifier: "en_GB")
        time.timeZone = deps.calendar.timeZone
        time.dateFormat = "HH:mm"
        var line: String
        if accounts.isEmpty && lastSynced == nil {
            line = "no mail account yet"
        } else if let e = lastError {
            line = "sync failed · " + e
        } else if let at = lastSynced {
            line = "synced " + time.string(from: at)
        } else {
            line = "not synced yet"
        }
        if syncing { line = "syncing… · " + line }
        shell.syncLine = line      // one quiet line; the models show on the chip (R2-D)
        updateModelChip()
        updateSchedules()
        updateHealth()             // the side panel's Needs a hand (RuntimeExtras.swift)
    }

    /// The status bar's "Updated 2 min ago · next in 13 min" for Mail and Feeds. Feeds are checked on the full sync.
    func updateSchedules() {
        let now = deps.now()
        shell.mail.syncing = syncing
        shell.mail.schedule = RefreshSchedule(updated: lastSynced, next: accounts.isEmpty ? nil : scheduler.nextMailCheck(now: now))
        shell.social.schedule = RefreshSchedule(updated: (try? FeedStore(store.db).lastUpdated()) ?? nil, next: scheduler.nextFullSync(now: now))
    }

    var nowStamp: Timestamp { Timestamp(deps.now().timeIntervalSince1970) }

    // MARK: Items

    /// Rebuilds Mail and the Brief from the store. Calls that arrive during a rebuild coalesce into one more.
    func reload() async {
        scheduleTimeReload()
        // A reload asked for during another one waits for the follow-up pass, so whoever awaits it (an action's
        // refresh) sees the store as it is after its change, never a read started before it.
        if reloading {
            reloadAgain = true
            await withCheckedContinuation { reloadWaiters.append($0) }
            return
        }
        reloading = true
        defer {
            reloading = false
            let waiters = reloadWaiters
            reloadWaiters = []
            for w in waiters { w.resume() }
        }
        repeat {
            reloadAgain = false
            reloadCount += 1
            let signpost = MailSignposts.signposter.beginInterval("mail.reload")
            defer { MailSignposts.signposter.endInterval("mail.reload", signpost) }
            let data = data, now = nowStamp, preferred = classifiers.primary.id, model = summaryModelKey, settings = config.values
            let smart = store.preference(SmartPreferences.key, default: SmartPreferences()), tz = deps.calendar.timeZone
            guard let read = try? await Task.detached(operation: {
                let built = try data.itemsWithInsights(now: now, preferred: preferred, summaryModel: model, smart: smart, timeZone: tz,
                                                       config: settings)
                return (built,
                        try data.trackerMail(now: now),
                        try model.map { try SummaryStore(data.store.db).done(model: $0) } ?? [],
                        (try? data.conversationRoots(built.items.map(\.id))) ?? [:],
                        (try? data.ownerIdentity()) ?? .unknown)
            }).value else {
                lastError = "The store could not be read"
                return
            }
            let (built, trackers, done, roots, owner) = read
            // Only what changed is assigned: an observed property set to an equal value still redraws the feed.
            if shell.mail.owner != owner { shell.mail.owner = owner }
            trackerMail = trackers
            summarisedByModel = done
            let clock = MailClock(now: deps.now(), calendar: deps.calendar)
            if shell.mail.clock != clock { shell.mail.clock = clock }
            if shell.mail.insights != built.insights { shell.mail.insights = built.insights }
            if shell.brief.insights != built.insights { shell.brief.insights = built.insights }
            readerCache.clear()
            shell.mail.invalidateReaderConversation()
            await fileAgentMail(built.items)    // agents' updates by email, filed before Mail sees them (RuntimeAgentMail.swift)
            await shell.agents.email?.readAnswers()   // "Sent · Muse answered" only on a reply in that send's thread
            shell.agents.email?.reloadFromOptions()   // the agent pages' From and route line, read here rather than while drawing
            let attributed = await attributeMail(built.items)   // whose mail it is, per message (RuntimeAttribution.swift)
            keepAgentMailOut()        // agent exchanges into the Counterphase folder, in the background (RuntimeAgentMail.swift)
            resendAgentSetups()       // new instructions for paired email agents, once per version (RuntimeAgentMail.swift)
            var items = Self.capAgentAccountMail(built.items, attributed, agentOnly: shell.mail.agentOnlyAccounts)
            items = await watchFollowUps(items, owner: owner)     // Track (W): a real reply closes its tracker (RuntimeFollowUps.swift)
            assistantMail(items)      // personal agents that email (RuntimeR4Personal.swift)
            let wasLoaded = shell.mail.storeLoaded
            if items != shell.mail.storeItems || roots != shell.mail.conversations {
                shell.mail.conversations = roots
                shell.mail.update(items: items)
            }
            shell.mail.markStoreLoaded()
            if !wasLoaded { companionMailLoaded() }     // the phone's intents deferred until now (RuntimeCompanion.swift)
            shell.brief.update(await briefInputs(fetchCalendar: false))
            consultTracking(trackers)
            refreshSpending()       // the side panel's Spending (RuntimeExtras.swift)
            shell.taught.refreshFired()     // mail the rules decided on this pass
            if moveTaughtReading() { reloadAgain = true }      // Show → Reading list rules (RuntimeReadingRules.swift)
        } while reloadAgain
    }

    /// Re-arm after a reload or a Reminders change, for the next expiry or the next local day boundary.
    func scheduleTimeReload() {
        guard timeReloadEnabled else { return }
        let now = deps.now()
        // Leave a due reload queued while changes reported at the same instant re-arm the schedule.
        if let queued = timeReloadDeadline, queued <= now { return }
        guard let midnight = deps.calendar.dateInterval(of: .day, for: now)?.end else { return }
        let expiry = (try? store.nextSnoozeExpiry(after: Timestamp(now.timeIntervalSince1970)))
            .map { Date(timeIntervalSince1970: TimeInterval($0)) }
        let deadline = min(midnight, expiry ?? midnight)
        guard deadline != timeReloadDeadline else { return }
        timeReload?.cancel()
        timeReloadDeadline = deadline
        let wait = waitForTimeReload
        timeReload = Task { [weak self] in
            try? await wait(.seconds(deadline.timeIntervalSince(now)))
            guard !Task.isCancelled, let self else { return }
            self.timeReloadDeadline = nil
            self.timeReload = nil
            self.track { [weak self] in
                guard let self, self.timeReloadEnabled else { return }
                if self.shell.reminders.phase == .ready { await self.shell.reminders.refresh() }
                if !self.deps.calendar.isDate(now, inSameDayAs: self.deps.now()) {
                    await self.readCalendar(await self.deps.events.permission())
                }
                guard self.timeReloadEnabled, !Task.isCancelled else { return }
                await self.reload()
            }
        }
    }

    /// Asks for a full rebuild a moment from now; requests in between merge into one (tracked for `waitUntilIdle`).
    func scheduleReload() {
        reloadSoon?.cancel()
        let delay = reloadDelay
        reloadSoon = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    /// Rebuilds only these mails from the store (after an open or a summary) and swaps them into Mail and the Brief.
    /// While a full rebuild runs, this joins it instead, so an older read never lands on top of the change.
    func refreshItems(_ ids: Set<Int64>) async {
        guard !ids.isEmpty else { return }
        if reloading { await reload(); return }
        refreshCount += 1
        let signpost = MailSignposts.signposter.beginInterval("mail.refreshItems")
        defer { MailSignposts.signposter.endInterval("mail.refreshItems", signpost) }
        let data = data, now = nowStamp, preferred = classifiers.primary.id, model = summaryModel(), settings = config.values
        let smart = store.preference(SmartPreferences.key, default: SmartPreferences()), tz = deps.calendar.timeZone
        guard let read = try? await Task.detached(operation: {
            let built = try data.itemsWithInsights(now: now, preferred: preferred, summaryModel: model, smart: smart, timeZone: tz,
                                                   config: settings, only: ids)
            return (built, (try? data.conversationRoots(Array(ids))) ?? [:])
        }).value else { return }
        let (built, roots) = read
        var insights = shell.mail.insights
        for id in ids { insights[id] = built.insights[id] }
        if shell.mail.insights != insights { shell.mail.insights = insights }
        if shell.brief.insights != insights { shell.brief.insights = insights }
        var conversations = shell.mail.conversations
        for id in ids { conversations[id] = roots[id] }
        let before = shell.mail.storeItems
        let fresh = Self.capAgentAccountMail(built.items, shell.mail.attributions, agentOnly: shell.mail.agentOnlyAccounts)
        let byCapped = Dictionary(fresh.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var items = before.compactMap { ids.contains($0.id) ? byCapped[$0.id] : $0 }
        let known = Set(before.map(\.id))
        items += fresh.filter { !known.contains($0.id) }
        items.sort { a, b in a.pinned != b.pinned ? a.pinned : a.ts != b.ts ? a.ts > b.ts : a.id > b.id }
        guard items != before || conversations != shell.mail.conversations else { return }
        shell.mail.conversations = conversations
        assistantMail(items)
        shell.mail.update(items: items)
        shell.brief.update(await briefInputs(fetchCalendar: false))
    }

    private func summaryModel() -> String? { summaryModelKey }

    /// A single mail action the mailbox confirmed. Archive: the store has moved the mail out of the inbox and changed
    /// nothing else, so it leaves the store's list here too and nothing is rebuilt (tracker mail stays so archived
    /// parcels remain visible; only Delete removes it). Pin and read: the mail takes its new state now (no flicker when
    /// the optimistic change is cleared), and a merged rebuild follows for the tiers. Later and teaching change where
    /// mail sits (teaching, other mail too): a full rebuild before the outcome shows.
    func settled(_ action: MailAction, on item: MailItem) async {
        switch action {
        case .archive:
            shell.mail.invalidateReaderConversation()
            shell.mail.settleInStore(item.id) { _ in nil }
            assistantMail(shell.mail.storeItems)        // an agent's archived answer is history now, not an ask
            shell.brief.update(await briefInputs(fetchCalendar: false))
            refreshSpending()       // nothing is rebuilt, so what is read from the store is asked again here
        case .delete:
            shell.mail.invalidateReaderConversation()
            shell.mail.settleInStore(item.id) { _ in nil }
            trackerMail.removeAll { $0.id == item.id }
            assistantMail(shell.mail.storeItems)        // a deleted answer leaves its agent's conversation now
            shell.brief.update(await briefInputs(fetchCalendar: false))
            refreshSpending()       // a deleted order leaves Spending now, not at the next sync
            if let header = try? store.message(id: item.id), !header.listID.isEmpty {
                await shell.social.refresh()       // a deleted newsletter leaves Feeds and stops covering its links
            }
        case .pin, .unpin, .markRead, .markUnread:
            shell.mail.settleInStore(item.id) { MailOptimism.apply(action, to: $0) }
            shell.brief.update(await briefInputs(fetchCalendar: false))
            scheduleReload()
        case .reply:
            break
        case .later, .teachMatters, .teachNotMatters:
            await reload()
        }
    }

    /// After a mail or reminder action: the views from the store, the Reminders list read again.
    private func afterAction() async {
        shell.activity.set(.reminders, "refresh", ActivityText.checkingReminders)
        await shell.reminders.refresh()
        shell.activity.set(.reminders, "refresh", nil)
        await reload()
    }

    /// The Brief's inputs. Calendar access is asked for the first time the Brief needs events.
    func briefInputs(fetchCalendar: Bool) async -> BriefInputs {
        if fetchCalendar { await readCalendar(await deps.events.requestAccess()) }
        let reminders = shell.reminders
        let remindersError: String? = switch reminders.phase {
        case .ready, .loading: nil
        case .denied: BriefContent.remindersOff
        case .failed(let why): why
        }
        // The store's mail: the Brief lays the shared optimistic changes over it itself, so a rollback shows there too.
        // A personal agent's mail (ChatGPT dots, Claude Duet…) shows under Agents, not in the Brief's mail.
        // An agent's update that came by email is filed under Agents, never in the Brief's mail.
        // An agent's mail on an account shared with it (RuntimeAttribution.swift) is under Agents too.
        let hidden = shell.mail.hiddenSenders, filed = shell.mail.hiddenIDs, agents = shell.mail.agentMailIDs
        let mail = hidden.isEmpty && filed.isEmpty && agents.isEmpty ? shell.mail.storeItems
            : shell.mail.storeItems.filter { !filed.contains($0.id) && !agents.contains($0.id) && !hidden.contains(MailAssistants.address($0.addr)) }
        return BriefInputs(mail: mail, reminders: reminders.phase == .ready ? reminders.items : [], remindersError: remindersError,
                           calendar: calendarState, calendarNote: calendarNote, trackerMail: trackerMail)
    }

    /// Today's and tomorrow's events for the Brief, read only when access is granted (never asks).
    /// With access off, Counterphase's own (local) events still show, with the "Calendar access is off" line beside them.
    func readCalendar(_ permission: EventKitPermission) async {
        calendarNote = nil
        switch permission {
        case .granted:
            if let list = try? await deps.events.upcoming() { calendarState = .events(list.map(BriefEvent.init)) }
            else { calendarState = .unavailable("Calendar could not be read") }
        case .notDetermined:
            calendarState = .events(await deps.events.upcomingLocal().map(BriefEvent.init))
        default:
            calendarState = .events(await deps.events.upcomingLocal().map(BriefEvent.init))
            calendarNote = Self.calendarOffNote
        }
    }

    static let calendarOffNote = "Calendar access is off; allow it in System Settings → Privacy & Security → Calendars"

    // MARK: Opening a mail

    /// Recorded as an `open` event (local; the mail counts as seen here), its text loaded for the reader, its summary
    /// asked for first. The mailbox is not touched, unless Settings → Mail → "Mark read when I open a mail" is on: then
    /// opening is the click that marks it read, through the guarded writer (read back, undoable).
    private func opened(_ item: MailItem) {
        if mailPreferences.markReadOnOpen, item.unread, item.inbox { shell.mail.perform(.markRead, on: item) }
        let data = data, now = nowStamp, id = item.id, remote = remoteImagesLoad(for: item)
        track { [weak self] in
            let doc = try? await Task.detached { () -> BodyDocument? in
                try? data.recordOpen(id, sender: item.addr.isEmpty ? nil : item.addr, now: now)
                return try data.bodyDocument(id, remoteImages: remote)
            }.value
            guard let self else { return }
            if let doc = doc ?? nil { self.bodies[id] = doc.html; self.hiddenImages[id] = doc.hidden }
            // Mail beyond the inbox (an archived order from Spending, an Ask citation, a search result) keeps no text
            // on this Mac: its live copy is read for the reader, once.
            else if !item.inbox { self.loadLiveCopy(item) }
            if MailViewModel.shouldAutoSummariseOnOpen(item: item, composingItemID: self.shell.mail.compose?.itemID,
                                                       hasNewCompose: self.shell.mail.newCompose != nil) {
                self.summarise(id, priority: .opened)
            }
            await self.refreshItems([id])      // seen here: only this mail changes (3 December 2026: no full rebuild)
        }
    }

    // MARK: Classifier

    /// Tags for inbox mail without a primary row from the configured classifier. A mail the classifier cannot do (no
    /// weights, a failure) gets the rules floor's answer instead, so every mail has tags.
    private func classifyPending(_ inputs: [ClassifierInput]) async {
        let store = store, set = classifiers
        let floor = ClassifierSet.rules(store)
        guard !inputs.isEmpty else { shell.mail.awaitingTriage = []; return }
        // An agent's mail (attributed by the reload just before) gets the rules floor's tags, never a model's.
        let agentMail = shell.mail.agentMailIDs
        let rows = ClassificationStore(store.db)
        // Live mail: new rows wait (up to 5 s) for their first decision, so they do not jump lanes on screen.
        var waiting = Set(inputs.map(\.id))
        shell.mail.awaitingTriage = waiting
        defer {
            shell.mail.awaitingTriage = []
            shell.activity.set(.mail, "sort", nil)
        }
        for chunk in stride(from: 0, to: inputs.count, by: 25).map({ Array(inputs[$0..<min($0 + 25, inputs.count)]) }) {
            shell.activity.set(.mail, "sort", ActivityText.sorting(waiting.count))
            await Task.detached {
                for input in chunk {
                    var c = agentMail.contains(input.id) ? nil : try? await set.primary.classify(input, .v1)
                    if c == nil { c = try? await floor.classify(input, .v1) }
                    if let c { try? await rows.save(c, messageID: input.id, shadow: false) }
                }
            }.value
            waiting.subtract(chunk.map(\.id))
            shell.mail.awaitingTriage = waiting
            await reload()      // tags arrive in batches; the screen updates in place
        }
    }

    private func runShadow() {
        guard let shadow = classifiers.shadow, !shadowRunning else { return }
        shadowRunning = true
        let db = store.db
        track { [weak self] in
            _ = try? await Task.detached { try await ShadowRunner(shadow: shadow, db: db).runPending() }.value
            self?.shadowRunning = false
        }
    }

    // MARK: Summaries

    private func configureSummaries() {
        configureReplyStyle()       // the learned style and "Learn from my Sent mail" follow the assistant route
        do {
            if let model = try deps.summaries(store) {
                summaries = CounterphaseModels.SummaryEngine(model: model, database: store.db, context: config.values.readerContext(ProfilePreferences.load(from: store)),
                                                          timeZone: deps.calendar.timeZone, now: deps.now)
                summaryModelKey = model.route.model
                summariesName = model.route.isLocal ? "on this Mac" : model.route.providerName
                let drafts = DraftEngine(model: model, database: store.db, now: deps.now)
                shell.mail.draftReply = makeDraftReply(drafts)
                shell.mail.draftVersion = drafts.cacheVersion
                let polish = DictationPolishEngine(model: model, database: store.db, now: deps.now)
                shell.mail.polishDictation = { text in await polish.polish(text) }
            } else {
                summaries = nil
                summaryModelKey = nil
                summariesName = "none"
                shell.mail.draftReply = nil
                shell.mail.polishDictation = nil
            }
            shell.mail.assistantPreparing = false
        } catch {
            summaries = nil
            summaryModelKey = nil
            summariesName = "not available (" + Self.describe(error) + ")"
            shell.mail.draftReply = nil
            shell.mail.polishDictation = nil
            // An on-device route with nothing to run yet: the built-in model is downloading or Apple's is off.
            shell.mail.assistantPreparing = ((try? ModelRouteSetting.load(from: store)) ?? nil)?.route.isOnDevice ?? false
        }
        // Ask about this item hides with AI off (no assistant model chosen); a route that is not ready still shows it,
        // and the answer says why (command placement, 7 December 2026).
        shell.itemAsk.aiOff = summariesName == "none"
    }

    /// Opened mail first, then New, then Recent; only mail that matters reaches New and Recent. The rows Worth reading
    /// shows (at most five) are summarised after Recent, so each row reads as its gist (rules revision 2).
    /// Deferred in Low Power Mode, high thermal state, or low battery (opened mail still runs directly via `summarise`).
    private func queueSummaries() {
        guard summaries != nil, MLXGate.allowsBackgroundWork,
              shell.mail.compose == nil, shell.mail.newCompose == nil else { return }
        for it in shell.mail.items where !summarisedByModel.contains(it.id) {
            if let p = SummaryPriority(tier: it.tier) { summarise(it.id, priority: p) }
        }
        for it in MailFeed.worthReading(shell.mail.items) where !summarisedByModel.contains(it.id) {
            summarise(it.id, priority: .recent)
        }
        // A personal agent's newest email and its asks: the one line on its card (only with summaries on).
        for id in shell.agents.personal?.assistants.summaryIDs ?? [] where !summarisedByModel.contains(id) {
            summarise(id, priority: .recent)
        }
    }

    private func summarise(_ id: Int64, priority: SummaryPriority) {
        guard let engine = summaries, !summarising.contains(id) else { return }
        if summarisedByModel.contains(id) { return }
        let item = shell.mail.items.first { $0.id == id }
        if let item, !item.summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || item.summarised {
            summarisedByModel.insert(id)
            return
        }
        // A body with no text is read again only when the mail is opened (8 December 2026).
        if priority != .opened, shell.mail.textless.contains(id) { return }
        // An agent's mail is never sent to a model in the background; only when the owner opens it.
        if priority != .opened, shell.mail.agentMailIDs.contains(id) { return }
        summarising.insert(id)
        shell.mail.summarising.insert(id)              // the row shows the working dots, not a blank
        shell.activity.set(.mail, "summaries", ActivityText.summarising(summarising.count))
        let data = data
        track { [weak self] in
            // Never summarised without text to read: no body yet waits for the next pass; a body with no text shows
            // its snippet and no gist (8 December 2026: "The email contains no text about …").
            let outcome = try? await Task.detached(operation: { try data.summaryOutcome(id, item: item) }).value
            if case .noText = outcome { self?.shell.mail.textless.insert(id) } else { self?.shell.mail.textless.remove(id) }
            if case .ready(let input) = outcome {
                do {
                    // Nil: the model only said there was no text. Not stored; asked again when the text changes.
                    if try await engine.summarise(input, priority: priority) != nil { self?.summarisedByModel.insert(id) }
                    self?.noteSummaryOutcome(nil)
                    if self?.summaryError != nil { self?.summaryError = nil; self?.updateFooter() }
                } catch {
                    self?.summaryError = "last request failed: " + Self.describe(error)
                    self?.noteSummaryOutcome(error)      // Needs a hand reads the typed cause (RuntimeExtras.swift)
                    self?.updateFooter()
                }
            }
            self?.summarising.remove(id)
            self?.shell.mail.summarising.remove(id)
            if let self { self.shell.activity.set(.mail, "summaries", self.summarising.isEmpty ? nil : ActivityText.summarising(self.summarising.count)) }
            await self?.refreshItems([id])      // only this mail's row changes
        }
    }

    // MARK: Settings from the sheets

    /// Saves an account (password to the Keychain), then syncs.
    public func addAccount(_ account: MailAccount, password: String) throws {
        try accountSaver.save(account, password: password, in: store)
        accountsChanged(adding: account.username)
    }

    /// Rebuilds the classifiers and the summary engine after the model sheet saved its choices.
    public func modelsChanged() {
        refreshGrokAvailability()
        classifiers = deps.classifiers(store)
        classifierName = classifiers.name
        updateTrackingReferee(classifiers.primary)
        configureSummaries()
        summaryError = nil      // before the footer: the reader's "No summary: …" line follows it (RuntimeExtras.swift)
        updateFooter()
        track { [weak self] in await self?.process() }
    }

    // MARK: Helpers

    /// Runs `body` as tracked work, so `waitUntilIdle` can wait for it.
    func track(_ body: @escaping @MainActor () async -> Void) {
        let key = UUID()
        work[key] = Task { [weak self] in
            await body()
            self?.work[key] = nil
        }
    }

    static func describe(_ error: any Error) -> String {
        switch error {
        case ModelRouteError.consentRequired(let host): "consent needed for \(host)"
        case ModelRouteError.unavailable(let why): why
        case ModelRouteError.missingEndpoint: "no address"
        default: String(String(describing: error).prefix(120))
        }
    }
}

/// Lets the actions call back into the runtime that owns them without a retain cycle.
@MainActor final class RuntimeLink {
    weak var runtime: CounterphaseRuntime?
}
