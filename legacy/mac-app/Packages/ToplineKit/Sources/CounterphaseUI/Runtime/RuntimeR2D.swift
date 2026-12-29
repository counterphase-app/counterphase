// R2-D wiring on the runtime: Agents and Out there read from the store and the granted sources, the model chip and
// its GLiNER download, Settings from the sidebar, and Compare's live services. Kept apart from CounterphaseRuntime.swift
// so the other round-2 workstreams' edits there stay small.

import AppKit
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

extension CounterphaseRuntime {
    func configureR2D() {
        let store = store, calendar = deps.calendar, now = deps.now
        shell.openSettings = { [weak self] pane in self?.showSettings(pane) }
        shell.brief.openSettings = { [weak self] pane in self?.showSettings(pane) }
        shell.downloadClassifier = { [weak self] in self?.downloadGLiNER() }

        let agents = shell.agents
        agents.now = now
        // Granted folders are read for names, questions and logs; agents that push carry their state (PushInbox.swift).
        agents.load = { PushFallback.read(AgentSourceSettings.load(from: store), pushing: PushRegistry.load(from: store).allowed,
                                          now: now(), calendar: calendar) }
        agents.loadTimeline = { status in
            AgentSnapshot.timeline(for: status, sources: AgentSourceSettings.load(from: store))
        }
        configureAgentSummaries()
        configureT3Replies()
        agents.saveDismissed = { try? store.setSetting(AgentsModel.dismissedKey, json: $0) }
        agents.openSettings = { [weak self] in self?.showSettings(.agents) }
        agents.addAgent = { [weak self] in self?.showAddAgent() }
        if let d = try? store.setting(AgentsModel.dismissedKey, as: [String: Double].self) { agents.restore(dismissed: d) }
        // R3-A: Mark done is kept on this Mac, keyed by source and thread.
        agents.saveDone = { source, thread, at in try? store.markAgentDone(source: source.rawValue, thread: thread, at: at) }
        if let marks = try? store.agentDoneMarks(now: now()) { agents.setDoneMarks(marks) }
        // The page (4 December 2026): one row per agent, as Settings → Agents sees them.
        let detection = AgentDetection.live
        agents.page.loadConnections = { [weak agents] in
            let push = agents?.push
            return AgentConnections.rows(roster: AgentRoster.load(from: store), dispatch: DispatchConnections.load(from: store),
                                         personal: (try? store.personalAgents()) ?? [], sources: AgentSourceSettings.load(from: store),
                                         pushing: push?.allowedRowKeys ?? [], mail: push.map { Array($0.email.pairings.values) } ?? [],
                                         now: now(), onThisMac: { detection.isOnThisMac($0) }, installed: { detection.installed($0) })
        }
        // History: one short line per chat per day, kept 30 days in agent_history; Settings → Agents chooses what shows.
        try? store.pruneAgentHistory(now: now())
        agents.page.loadHistoryShow = { AgentHistoryShow.load(from: store) }
        agents.page.recordHistory = { entries, since in
            let at = now()
            try? store.recordAgentHistory(entries, now: at)
            return (try? store.agentHistory(since: since)) ?? []
        }
        // Archive (polish round, 4 December 2026): local marks by request id or coding turn, kept 30 days; ⋯ Delete
        // removes the answer's History line too.
        agents.page.archived = AgentArchive.load(from: store)
        agents.page.saveArchived = { AgentArchive.save($0, to: store) }
        // Agent questions: guessed questions already read stay read across launches.
        agents.page.seenGuesses = ((try? store.setting(AgentsModel.seenGuessesKey, as: [String: Double].self)) ?? nil) ?? [:]
        agents.page.saveSeenGuesses = { try? store.setSetting(AgentsModel.seenGuessesKey, json: $0) }
        agents.page.deleteHistory = { agent, stream, day in try? store.deleteAgentHistory(agent: agent, stream: stream, day: day) }

        // Headless local CLI runs (Slice 2, 9 December 2026): lazy XPC client (zero XPC spin-up at launch).
        let cliRunner = AgentCLIRunnerClient.live(now: now)
        if let savedFolders = try? store.setting(AgentCLIRunnerClient.foldersKey, as: [String].self) {
            cliRunner.restoreFolders(savedFolders)
        }
        cliRunner.saveFolders = { try? store.setSetting(AgentCLIRunnerClient.foldersKey, json: $0) }
        agents.cliRunner = cliRunner

        let social = shell.social
        social.now = now
        social.load = {
            let feeds = FeedStore(store.db)
            let items = (try? feeds.items(context: ProfilePreferences.load(from: store))) ?? []
            return (items, (try? feeds.feeds().count) ?? 0)
        }
        social.markSeen = { id in try? FeedStore(store.db).markSeen(id) }
        social.markUnseen = { id in try? FeedStore(store.db).markSeen(id, false) }
        social.mute = { [weak self] id in
            try? FeedStore(store.db).setMuted(id, true)
            self?.track { await self?.shell.social.refresh() }
        }
        social.openSettings = { [weak self] in self?.showSettings(.social) }
        // ⌘R and the ↻ in Feeds: every feed now, past the age rule, never past a site's backoff.
        social.fetchNow = { [weak self] in await self?.fetchFeedsNow() ?? FeedRefreshReport() }
        // The list's grouping, open groups and Quiet are remembered on this Mac.
        social.listStore = .standard

        compare = CompareSession(services: .live(runtime: self))
        shell.mail.rerun = { [weak self] item in self?.rerun(item) }
    }

    /// Attention first: each session's status line from its log, and titles for sessions without one, on the summaries
    /// route (asked for at call time, so turning AI off stops them at once). The cache lives in the `setting` table.
    func configureAgentSummaries() {
        let store = store, deps = deps, now = deps.now
        let agents = shell.agents
        if let book = try? store.setting(AgentSummaryBook.key, as: AgentSummaryBook.self) { agents.restore(book: book) }
        agents.saveBook = { try? store.setSetting(AgentSummaryBook.key, json: $0) }
        let engine: @Sendable () -> AgentStatusEngine? = {
            guard let model = (try? deps.summaries(store)) ?? nil else { return nil }
            return AgentStatusEngine(model: model, database: store.db, now: now)
        }
        agents.projectLabels = (try? store.setting("agents.history.labels", as: ProjectLabels.self)) ?? ProjectLabels()
        agents.persistLabels = { try? store.setSetting("agents.history.labels", json: $0) }
        agents.labelProject = { folder, titles in await engine()?.projectLabel(folder: folder, titles: titles) }
        agents.summarise = { input in await engine()?.summarise(input) }
        agents.nameThread = { _, opening in await engine()?.title(opening: opening) }
        agents.checkAsk = { message in await engine()?.asksOwner(message) }
        let activity = shell.activity
        agents.working = { on in activity.set(.agents, "summaries", on ? ActivityText.summarisingAgentWork : nil) }
        // T3 Code on this Mac but its chats not read: the tab offers to allow it.
        agents.t3Installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier: AgentHost.t3CodeBundle) != nil
    }

    /// A mail card's "Re-run with…": Settings → Models with Compare on that mail.
    public func rerun(_ item: MailItem) {
        compare.focus(mail: item.id)
        showSettings(.models)
    }

    /// Agents read again; feeds fetched when due, their floor and gists; Out there read again. After each cycle.
    func refreshOutThere(force: Bool = false) {
        track { [weak self] in
            self?.shell.activity.set(.agents, "posts", ActivityText.readingAgentPosts)
            await self?.shell.agents.refresh()
            self?.shell.activity.set(.agents, "posts", nil)
        }
        track { [weak self] in await self?.fetchFeeds(force: force) }
    }

    /// A refresh by hand: every feed (forced; hosts that asked to wait still wait) and the built-in connections that are
    /// due (they keep their own pace), then the list read again. Returns what the feeds pass did.
    func fetchFeedsNow() async -> FeedRefreshReport {
        async let feeds: Void = fetchFeeds(force: true)
        async let connections: Void = fetchConnections()
        _ = await (feeds, connections)
        return lastFeedReport
    }

    /// Feeds that are due (a feed never fetched, such as one just added, is always due), then Out there read again and
    /// the new posts' gists. One pass at a time: a request during a pass makes one more, and returns when that is done.
    func fetchFeeds(force: Bool = false) async {
        feedsForce = feedsForce || force
        await feedsPass.run { [weak self] in await self?.feedsOnce() }
    }

    private func feedsOnce() async {
        let force = feedsForce
        feedsForce = false
        let store = store, fetcher = feedFetcher, now = deps.now
        let model = try? deps.summaries(store)
        let activity = shell.activity
        activity.set(.social, "feeds", ActivityText.fetchingFeeds)
        defer { activity.set(.social, "feeds", nil) }
        shell.social.fetching = true
        let report = await Task.detached { await FeedRefresher(store: store, fetcher: fetcher).run(now: now(), force: force) }.value
        lastFeedReport = report
        let fetched = report.fetched
        await shell.social.refresh()
        shell.social.fetching = false
        updateSchedules()
        await rankFeeds()       // For you, model-ranked (RuntimeFeeds.swift)
        await judgeBusyFeeds()  // sources that post a lot: which new posts are like the ones you read
        await feedRetentionPass()   // old items out, kept while you were away (RuntimeRetention.swift)
        if let model {
            activity.set(.social, "feeds", ActivityText.summarisingPosts)
            let context = ProfilePreferences.load(from: store)
            let owner = OwnerProfile.load(from: store)?.name
            let n = await Task.detached { await SocialGists.write(store: store, model: model, context: context, now: now(), owner: owner) }.value
            if n > 0 || fetched > 0 { await shell.social.refresh() }
        }
    }

    /// Settings changed the agent sources or the feeds: the sources signal, and the Agents tab's visibility.
    public func outThereChanged() {
        updateAgentsConnected()
        sources.post(.feeds())
    }

    // MARK: Model chip

    func updateModelChip() {
        let setting = ClassifierSetting.load(from: store)
        // Never hash on the main actor: a check that is due (a new build) runs in the background, shared with Settings,
        // and the chip is redrawn with its answer. Until then the chip does not offer a download it may not need.
        var installed = true
        if setting.primary == .gliner {
            let store = glinerStore()
            switch store?.readiness {
            case .installed?: installed = true
            case .needsCheck?:
                if let store { Task { [weak self] in _ = await store.checkInstalled(); self?.updateModelChip() } }
            case .missing?, nil: installed = false
            }
        }
        let summaries = try? ModelRouteSetting.load(from: store)
        shell.modelChip = ModelChip.make(classifier: setting, glinerInstalled: installed, summaries: summaries,
                                         summariesError: summariesName.hasPrefix("not available"), progress: glinerProgress, error: glinerError)
        // The working phrase says where the assistant model runs (Components/WorkingIndicator.swift).
        WorkingPhraseSource.current = summaries.map { s in
            let r = s.route
            return WorkingPhraseSource.Info(local: r.isLocal, builtIn: r.kind == .builtIn,
                                            detail: ModelWorkingPhrase.detail(local: r.isLocal, provider: r.providerName, model: r.model))
        }
        WorkingPhraseSource.isWarm = { await BuiltInModel.isLoaded() }
    }

    /// The chip's Download: the same verified install as Settings → Models, then the classifiers are rebuilt.
    public func downloadGLiNER() {
        guard glinerProgress == nil else { return }
        glinerProgress = 0
        glinerError = nil
        updateModelChip()
        let install = installGLiNER
        let update: @MainActor @Sendable (Double) -> Void = { [weak self] v in
            guard let self, self.glinerProgress != nil else { return }
            self.glinerProgress = v
            self.updateModelChip()
        }
        track { [weak self] in
            do {
                try await install { v in Task { @MainActor in update(v) } }
                self?.glinerProgress = nil
                self?.modelsChanged()
            } catch {
                self?.glinerProgress = nil
                self?.glinerError = "The download did not finish; nothing half-written was kept."
                self?.updateModelChip()
            }
        }
    }

    // MARK: Commands

    public func select(_ tab: ShellTab) { shell.select(tab) }
    /// The View menu's tabs and their ⌘ numbers, in the menu's order (Shell/SidebarOrder.swift).
    public var menuTabs: [ShellTab] { shell.tabs }
    public func menuKey(_ tab: ShellTab) -> Character? { shell.key(for: tab) }
    public func toggleSidePanel() { shell.sideOpen.toggle() }
}

extension AgentsModel {
    func restore(dismissed d: [String: Double]) { for (k, v) in d { setDismissed(k, v) } }
}

// MARK: - Compare, live

extension CompareServices {
    @MainActor
    public static func live(runtime: CounterphaseRuntime) -> CompareServices {
        let store = runtime.store, data = runtime.data, now = runtime.deps.now
        let keychain = KeychainStore.counterphase
        let glinerStore = runtime.glinerStore
        return CompareServices(
            mails: { [weak runtime] scope, kind in
                guard let runtime else { return [] }
                return CompareLive.mails(scope, kind: kind, mail: runtime.shell.mail, store: store)
            },
            options: { kind in await CompareLive.options(kind, store: store, secrets: keychain, gliner: glinerStore) },
            run: { option, mails, consent, progress in
                try await CompareLive.run(option, mails: mails, consent: consent, store: store, data: data, secrets: keychain,
                                          gliner: glinerStore, now: now, progress: progress)
            },
            judge: { id, verdict in
                _ = try? store.appendFeedback(kind: CompareVerdict.feedbackKind, msgID: id, payload: verdict, now: Int(now().timeIntervalSince1970))
            },
            adopt: { [weak runtime] option, consent in
                try CompareLive.adopt(option, consent: consent, store: store)
                runtime?.modelsChanged()
            },
            currentName: { kind in CompareLive.currentName(kind, store: store) },
            now: now)
    }
}

enum CompareLive {
    @MainActor
    static func mails(_ scope: CompareScope, kind: CompareKind, mail: MailViewModel, store: CounterphaseStore) -> [CompareMail] {
        let items = mail.items
        let chosen: [MailItem]
        switch scope {
        case .mail(let id): chosen = items.filter { $0.id == id }
        case .onScreen:
            var seen = Set<Int64>()
            chosen = mail.rows.compactMap(\.item).filter { seen.insert($0.id).inserted }
        case .lastImportant: chosen = Array(items.filter(\.matters).sorted { $0.ts > $1.ts }.prefix(50))
        }
        let ids = chosen.map(\.id)
        let ms = (try? timings(ids, kind: kind, store: store)) ?? [:]
        return chosen.map { CompareMail(id: $0.id, from: $0.from, subject: $0.subject,
                                        a: CompareSide(gist: $0.summary, why: $0.why, tier: $0.tier, ms: ms[$0.id])) }
    }

    /// How long A took per mail: the stored summary time, or the primary classification's latency.
    static func timings(_ ids: [Int64], kind: CompareKind, store: CounterphaseStore) throws -> [Int64: Int] {
        guard !ids.isEmpty else { return [:] }
        let list = ids.map(String.init).joined(separator: ",")
        let sql = kind == .summaries
            ? "SELECT msg_id, ms FROM summary WHERE msg_id IN (\(list)) AND ms IS NOT NULL"
            : "SELECT msg_id, latency_ms AS ms FROM classification WHERE shadow = 0 AND msg_id IN (\(list))"
        return try store.db.read { db in
            var out: [Int64: Int] = [:]
            for r in try Row.fetchAll(db, sql: sql) { out[r["msg_id"]] = r["ms"] }
            return out
        }
    }

    static func currentName(_ kind: CompareKind, store: CounterphaseStore) -> String {
        switch kind {
        case .summaries:
            guard let r = (try? ModelRouteSetting.load(from: store))??.route else { return "No assistant model" }
            return r.onDeviceTitle ?? (r.isLocal ? r.model : "\(r.providerName) \(r.model)")
        case .classification: return ClassifierSetting.load(from: store).primary.title
        }
    }

    static func options(_ kind: CompareKind, store: CounterphaseStore, secrets: any SecretReading,
                        gliner: @Sendable () -> GLiNERModelStore?) async -> [CompareOption] {
        switch kind {
        case .classification:
            let current = ClassifierSetting.load(from: store).primary
            return ClassifierSetting.Choice.allCases.filter { c in
                guard c != current else { return false }
                if c == .gliner { return gliner()?.isInstalled ?? false }
                if let account = c.keychainAccount { return ((try? secrets.get(account)) ?? nil).map { !$0.isEmpty } ?? false }
                return true
            }.map { CompareOption(target: .classifier($0), title: $0.title) }
        case .summaries:
            let current = (try? ModelRouteSetting.load(from: store)) ?? nil
            var out: [CompareOption] = []
            if AppleFoundationProvider.systemModel() != nil { out.append(CompareOption(target: .summary(.appleOnDevice), title: "Apple Intelligence")) }
            if BuiltInModel.isInstalled { out.append(CompareOption(target: .summary(.builtIn), title: BuiltInModel.displayName)) }
            for server in await LocalServerDetector().detect() {
                for m in server.models.prefix(6) {
                    out.append(CompareOption(target: .summary(.local(server.endpoint, model: m)), title: "\(m) · \(server.name)"))
                }
            }
            for kind in SummaryDraft.providers {
                let route = ModelRoute(kind: kind, model: current?.route.kind == kind ? current!.route.model : SummaryDraft.defaultModel(kind))
                guard !route.model.isEmpty, ((try? secrets.get(route.keychainAccount)) ?? nil).map({ !$0.isEmpty }) ?? false else { continue }
                out.append(CompareOption(target: .summary(route), title: "\(route.providerName) \(route.model)"))
            }
            return out.filter { o in
                if case .summary(let r) = o.target, let c = current?.route { return !(r.kind == c.kind && r.model == c.model && r.endpoint == c.endpoint) }
                return true
            }
        }
    }

    /// Runs B on the mail without touching what the screen shows: summaries go to a scratch database, classifications
    /// are kept in memory and the tiers are computed from them without saving.
    static func run(_ option: CompareOption, mails: [CompareMail], consent: CloudConsent?, store: CounterphaseStore, data: RuntimeStore,
                    secrets: any SecretReading, gliner: @Sendable () -> GLiNERModelStore?, now: @escaping @Sendable () -> Date,
                    progress: @escaping @Sendable (Int) -> Void) async throws -> [Int64: CompareSide] {
        let clock = ContinuousClock()
        var out: [Int64: CompareSide] = [:]
        switch option.target {
        case .summary(let route):
            let model = try ConfiguredModel.build(route, consent: consent, secrets: secrets)
            let scratch = try ScratchSummaries.database()
            let engine = CounterphaseModels.SummaryEngine(model: model, database: scratch, context: ProfilePreferences.load(from: store), now: now)
            defer { ScratchSummaries.copyUsage(from: scratch, to: store) }
            for (n, m) in mails.enumerated() {
                try Task.checkCancellation()
                guard let input = try data.summaryInput(m.id) else { continue }
                let start = clock.now
                if let s = try? await engine.summarise(input, priority: .opened) {
                    out[m.id] = CompareSide(gist: s.fallback ? "" : s.summary, why: m.a.why, tier: m.a.tier, ms: Self.ms(clock.now - start))
                }
                progress(n + 1)
            }
        case .classifier(let choice):
            var classifier: any Classifier
            switch choice {
            case .gliner:
                guard let g = gliner(), g.isInstalled else { throw ModelRouteError.unavailable("GLiNER is not downloaded") }
                classifier = GLiNERClassifier(store: g)
            case .rules: classifier = ClassifierSet.rules(store)
            default:
                guard let c = ClassifierSet.hosted(choice, setting: ClassifierSetting(primary: .rules, consents: consent.map { [$0] } ?? []),
                                                   secrets: secrets) else { throw ModelRouteError.consentRequired(host: choice.host ?? choice.title) }
                classifier = c
            }
            classifier = MeteredClassifier.wrap(classifier, ledger: UsageLedger(store.db))
            var classes: [Int64: Classification] = [:]
            let inputs = try inputs(mails.map(\.id), store: store)
            for (n, m) in mails.enumerated() {
                try Task.checkCancellation()
                if let input = inputs[m.id], let c = try? await classifier.classify(input, .v1) { classes[m.id] = c }
                progress(n + 1)
            }
            let items = try data.items(now: Int(now().timeIntervalSince1970), preferred: classifier.id, overriding: classes)
            for it in items {
                guard let c = classes[it.id], let m = mails.first(where: { $0.id == it.id }) else { continue }
                out[it.id] = CompareSide(gist: m.a.gist, why: it.why, tier: it.tier, ms: c.latencyMs)
            }
        }
        return out
    }

    static func ms(_ d: Duration) -> Int { Int(d.components.seconds * 1000 + d.components.attoseconds / 1_000_000_000_000_000) }

    static func inputs(_ ids: [Int64], store: CounterphaseStore) throws -> [Int64: ClassifierInput] {
        guard !ids.isEmpty else { return [:] }
        return try store.db.read { db in
            var out: [Int64: ClassifierInput] = [:]
            for r in try Row.fetchAll(db, sql: """
                SELECT m.id, m.from_name, m.from_addr, m.subject, m.snippet, b.text FROM message m LEFT JOIN body b ON b.msg_id = m.id
                WHERE m.id IN (\(ids.map(String.init).joined(separator: ",")))
                """) {
                let input = RuntimeStore.classifierInput(r)
                out[input.id] = input
            }
            return out
        }
    }

    /// "Use for future mail".
    static func adopt(_ option: CompareOption, consent: CloudConsent?, store: CounterphaseStore) throws {
        switch option.target {
        case .summary(let route):
            if !route.isLocal && consent == nil { throw ModelChoiceError.consentRequired(route.providerName) }
            try ModelRouteSetting(route: route, consent: route.isLocal ? nil : consent).save(to: store)
        case .classifier(let choice):
            var s = ClassifierSetting.load(from: store)
            if choice.hosted != nil {
                guard let consent else { throw ModelChoiceError.consentRequired(choice.title) }
                s.consents.removeAll { $0.sameOrigin(as: consent) }
                s.consents.append(consent)
            }
            if s.shadow == choice { s.shadow = nil }
            s.primary = choice
            try s.save(to: store)
        }
    }
}
