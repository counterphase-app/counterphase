// Task apps on the Mac side (docs/task-apps.md): connections (Settings → Task apps), today's and overdue to-dos for
// the Brief (read on the Brief's own refresh, cached for ten minutes), and "Add to Todoist / Things" (⇧T) from any
// item. The model proposes the title, due day and note on the summaries route; the reader edits the preview and
// confirms it with ⌘↩ or the button. Nothing is ever created without that confirmation: only `TaskAddModel.confirm()`
// can make the `ConfirmedTask` a connector's `create` takes.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

// MARK: - Settings

public struct TaskAppSettings: Sendable, Hashable, Codable {
    public static let key = "taskapps.settings"
    /// A Todoist token is in the Keychain.
    public var todoist = false
    public var things = false
    /// Read Things' Today list over Apple Events (needs the Automation permission).
    public var thingsReadsToday = false
    /// Today's and overdue tasks in the Brief.
    public var showInBrief = true
    /// Where Add sends when both are connected.
    public var sendTo: TaskAppKind?
    /// The Todoist project chosen last (nil: Inbox), and the Things list typed last.
    public var todoistProject: String?
    public var thingsList = ""
    /// The last Test line per app ("Connected as Sam · 6 projects").
    public var tested: [String: String] = [:]

    public init() {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        todoist = try c.decodeIfPresent(Bool.self, forKey: .todoist) ?? false
        things = try c.decodeIfPresent(Bool.self, forKey: .things) ?? false
        thingsReadsToday = try c.decodeIfPresent(Bool.self, forKey: .thingsReadsToday) ?? false
        showInBrief = try c.decodeIfPresent(Bool.self, forKey: .showInBrief) ?? true
        sendTo = try? c.decodeIfPresent(TaskAppKind.self, forKey: .sendTo)
        todoistProject = try c.decodeIfPresent(String.self, forKey: .todoistProject)
        thingsList = try c.decodeIfPresent(String.self, forKey: .thingsList) ?? ""
        tested = try c.decodeIfPresent([String: String].self, forKey: .tested) ?? [:]
    }

    public var connected: [TaskAppKind] { TaskAppKind.allCases.filter { isOn($0) } }
    public func isOn(_ k: TaskAppKind) -> Bool { k == .todoist ? todoist : things }

    /// Where ⇧T goes: the chosen app when it is connected, else the first connected one.
    public var preferred: TaskAppKind? {
        if let sendTo, isOn(sendTo) { return sendTo }
        return connected.first
    }

    /// Apps whose to-dos the Brief reads.
    public var readable: [TaskAppKind] {
        guard showInBrief else { return [] }
        return connected.filter { $0 == .todoist || thingsReadsToday }
    }
}

/// The last read, so a cold start shows the Brief's tasks before any network.
struct TaskDueCache: Codable, Sendable, Hashable {
    static let key = "taskapps.due"
    var fetched: Date
    var tasks: [DueTask]
}

// MARK: - Proposals

/// The model side of Add. The app's runs the summaries route; tests pass a fake.
public protocol TaskProposing: Sendable {
    /// The model's name for the preview's note line, or nil when no model is set up.
    func modelName() async -> String?
    func propose(_ item: TaskSourceItem, today: TaskDay) async -> TaskProposalResult
}

/// No model: the preview starts from the item's title.
public struct NoTaskProposer: TaskProposing {
    public init() {}
    public func modelName() async -> String? { nil }
    public func propose(_ item: TaskSourceItem, today: TaskDay) async -> TaskProposalResult { .unavailable }
}

// MARK: - The confirm guard

/// A draft the reader confirmed in the preview. Its initialiser is private to this file, and only
/// `TaskAddModel.confirm()` calls it, so no other code path can hand a connector something to create.
public struct ConfirmedTask: Sendable, Hashable {
    public let draft: TaskDraft
    fileprivate init(_ draft: TaskDraft) { self.draft = draft }
}

// MARK: - Add (the preview)

@MainActor @Observable
public final class TaskAddModel: Identifiable {
    public enum Phase: Sendable, Equatable {
        /// The model is writing the title (WorkingDots).
        case proposing
        case ready
        case adding
        case added(String)
        case failed(String)
    }

    public let id = UUID()
    public let subject: KnowledgeSubject
    public var app: TaskAppKind {
        didSet { if app != oldValue { appChanged() } }
    }
    public var title = ""
    public var hasDue = false
    public var dueDate: Date
    public var note = ""
    /// Todoist project (nil: Inbox).
    public var projectID: String?
    /// Things list (empty: Inbox).
    public var listName = ""
    public let link: URL?
    public private(set) var phase: Phase = .proposing
    public private(set) var projects: [TaskProject] = []
    /// Under the fields: who wrote the proposal, or why the subject was used.
    public private(set) var modelNote = ""
    public private(set) var openURL: URL?
    /// The app choices (both when both are connected).
    public let apps: [TaskAppKind]

    @ObservationIgnored weak var owner: TaskAppsModel?
    @ObservationIgnored private var proposalTask: Task<Void, Never>?
    /// The last create, so tests can wait for it.
    @ObservationIgnored public private(set) var pending: Task<Void, Never>?

    init(subject: KnowledgeSubject, app: TaskAppKind, apps: [TaskAppKind], link: URL?, owner: TaskAppsModel) {
        self.subject = subject; self.app = app; self.apps = apps; self.link = link; self.owner = owner
        dueDate = owner.now()
        title = TaskPrompt.cleanTitle(subject.title)
        projectID = owner.settings.todoistProject
        listName = owner.settings.thingsList
    }

    public var calendar: Calendar { owner?.calendar ?? .current }

    /// The draft exactly as the preview shows it.
    public var draft: TaskDraft {
        TaskDraft(app: app, title: title, due: hasDue ? TaskDay(dueDate, calendar: calendar) : nil, note: note,
                  projectID: app == .todoist ? projectID : nil, listName: app == .things ? listName : "", link: link)
    }

    public var canConfirm: Bool {
        switch phase {
        case .ready, .failed: draft.isValid
        default: false
        }
    }

    public var confirmLabel: String { app.addLabel }

    func start(text: String?, proposer: any TaskProposing, today: TaskDay) {
        let item = TaskSourceItem(kind: subject.kind.rawValue, title: subject.title, from: subject.author, date: subject.date,
                                  text: text ?? "")
        loadProjects()
        // Provenance first: an item whose source keeps it from AI (Telegram by default) never goes to a model.
        guard subject.aiBlocked == nil else {
            apply(TaskPrompt.fallback(item), note: "Using the title: this source is kept from AI.")
            return
        }
        phase = .proposing
        proposalTask = Task { [weak self] in
            let name = await proposer.modelName()
            guard name != nil else {
                self?.apply(TaskPrompt.fallback(item), note: "No model set up for summaries; using the title.")
                return
            }
            let result = await proposer.propose(item, today: today)
            guard let self, !Task.isCancelled, phase == .proposing else { return }
            switch result {
            case .proposal(let p): apply(p, note: "Suggested by \(name ?? "the model"). Edit anything before adding.")
            case .unavailable: apply(TaskPrompt.fallback(item), note: "No model set up for summaries; using the title.")
            case .refused: apply(TaskPrompt.fallback(item), note: "The model declined; using the title.")
            case .failed(let why): apply(TaskPrompt.fallback(item), note: "\(why); using the title.")
            }
        }
    }

    private func apply(_ p: TaskProposal, note line: String) {
        title = p.title
        note = p.note
        if let due = p.due, let d = due.date(in: calendar) { hasDue = true; dueDate = d }
        modelNote = line
        phase = .ready
    }

    /// Skips the model and starts from the item's title.
    public func useTitle() {
        guard phase == .proposing else { return }
        proposalTask?.cancel()
        apply(TaskPrompt.fallback(TaskSourceItem(kind: subject.kind.rawValue, title: subject.title, date: subject.date)), note: "Using the title.")
    }

    private func appChanged() {
        openURL = nil
        if case .added = phase { return }
        loadProjects()
    }

    private func loadProjects() {
        guard app == .todoist, projects.isEmpty, let owner, let connector = owner.make(.todoist) else { return }
        Task { [weak self] in
            let list = (try? await connector.projects()) ?? []
            guard let self else { return }
            projects = list.filter { !$0.inbox }
            if let id = projectID, !list.contains(where: { $0.id == id }) { projectID = nil }
        }
    }

    /// The only way a task gets created: the preview's button or ⌘↩, on a valid draft, once.
    public func confirm() {
        guard canConfirm, let owner, let connector = owner.make(app) else { return }
        let confirmed = ConfirmedTask(draft)
        phase = .adding
        owner.remember(confirmed.draft)
        pending = Task { [weak self] in
            do {
                let created = try await connector.create(confirmed)
                self?.openURL = created.openURL
                self?.phase = .added(created.message)
                self?.owner?.created(confirmed.draft)
            } catch let e as TaskAppError {
                self?.phase = .failed(e.message(confirmed.draft.app))
            } catch {
                self?.phase = .failed("\(confirmed.draft.app.title) did not take the task.")
            }
        }
    }

    public func cancel() {
        proposalTask?.cancel()
        owner?.closeAdd()
    }

    public func open() {
        if let openURL { _ = owner?.open(openURL) }
        owner?.closeAdd()
    }
}

// MARK: - The model

@MainActor @Observable
public final class TaskAppsModel {
    public private(set) var settings: TaskAppSettings
    /// Today's and overdue to-dos, ordered for the Brief.
    public private(set) var due: [DueTask] = []
    /// A line under the Brief's tasks when something could not be read ("Open Things to see…").
    public private(set) var dueNote: String?
    public private(set) var fetchedAt: Date?
    public private(set) var refreshing = false
    /// The open preview.
    public var adding: TaskAddModel?
    /// The Brief's line after Complete.
    public private(set) var status = ""
    /// Rows whose Complete is on its way.
    public private(set) var completing: Set<String> = []
    // Settings
    public var tokenField = ""
    public private(set) var testing: Set<TaskAppKind> = []
    public private(set) var problems: [TaskAppKind: String] = [:]
    /// Settings' notice line (the Settings model sets it).
    @ObservationIgnored public var notice: (@MainActor (String) -> Void)?
    /// Sources changed: an app connected or disconnected, or what the Brief reads from it (the runtime sets it).
    @ObservationIgnored public var sourcesChanged: (@MainActor (SourceChange) -> Void)?

    @ObservationIgnored let store: CounterphaseStore
    @ObservationIgnored let secrets: any SecretWriting
    @ObservationIgnored let factory: @Sendable (TaskAppKind) -> (any TaskAppConnector)
    @ObservationIgnored let proposer: any TaskProposing
    @ObservationIgnored let thingsInstalled: @Sendable () -> Bool
    /// The item's text for the proposal (mail body, article), from the Knowledge services.
    @ObservationIgnored public var body: @MainActor (KnowledgeSubject) async -> String? = { _ in nil }
    @ObservationIgnored public var open: @MainActor (URL) -> Bool = { _ in false }
    @ObservationIgnored let now: @Sendable () -> Date
    @ObservationIgnored let calendar: Calendar
    /// How long a read stays fresh for the Brief's refresh (Sync Now forces one).
    @ObservationIgnored public var ttl: TimeInterval = 600
    /// The last refresh or complete, so tests can wait for it.
    @ObservationIgnored public private(set) var pending: Task<Void, Never>?

    public init(store: CounterphaseStore, secrets: any SecretWriting, proposer: any TaskProposing = NoTaskProposer(),
                thingsInstalled: @escaping @Sendable () -> Bool = { false }, calendar: Calendar = .current,
                now: @escaping @Sendable () -> Date = { Date() }, factory: @escaping @Sendable (TaskAppKind) -> (any TaskAppConnector)) {
        self.store = store; self.secrets = secrets; self.proposer = proposer; self.thingsInstalled = thingsInstalled
        self.calendar = calendar; self.now = now; self.factory = factory
        settings = (try? store.setting(TaskAppSettings.key, as: TaskAppSettings.self)) ?? TaskAppSettings()
        if let cache = try? store.setting(TaskDueCache.key, as: TaskDueCache.self) {
            fetchedAt = cache.fetched
            due = DueTasks.ordered(cache.tasks.filter { settings.readable.contains($0.app) }, today: today)
        }
    }

    public var today: TaskDay { TaskDay(now(), calendar: calendar) }

    /// A connector for a connected app; nil when it is not connected.
    func make(_ kind: TaskAppKind) -> (any TaskAppConnector)? { settings.isOn(kind) ? factory(kind) : nil }

    private func save() { try? store.setSetting(TaskAppSettings.key, json: settings) }

    // MARK: Add

    /// The verb's label for the current destination ("Add to Todoist"), or nil when no task app is connected.
    public var addLabel: String? { settings.preferred?.addLabel }

    /// ⇧T and the pills: opens the preview and starts the proposal. Nothing is created here.
    public func beginAdd(_ subject: KnowledgeSubject) {
        guard let app = settings.preferred else { notice?("Connect Todoist or Things in Settings → Accounts."); return }
        adding?.cancel()
        let link: URL? = switch subject.kind {
        case .mail: MailIDs.openInMailURL(subject.key)
        case .feed, .event: subject.url
        case .reminder, .agent: nil
        }
        let m = TaskAddModel(subject: subject, app: app, apps: settings.connected, link: link, owner: self)
        adding = m
        let proposer = proposer, today = today
        if subject.aiBlocked != nil { m.start(text: nil, proposer: proposer, today: today); return }
        Task { [weak self, weak m] in
            let text = await self?.body(subject)
            m?.start(text: text, proposer: proposer, today: today)
        }
    }

    public func closeAdd() { adding = nil }

    /// Quick add in Upcoming (Upcoming/QuickAddModel.swift): a to-do the reader has just checked on quick add's own card
    /// and confirmed with its Add. With Track's confirmed chooser (`addFollowUp`), the only other places a `ConfirmedTask` is made. Goes to the
    /// app's Inbox. Returns the app's line ("Added to Things.").
    public func addFromQuickAdd(_ draft: TaskDraft) async throws -> String {
        guard draft.isValid, let connector = make(draft.app) else {
            throw QuickAddWriteError.notAccepted("\(draft.app.title) is not connected. Connect it in Settings → Accounts.")
        }
        let confirmed = ConfirmedTask(draft)
        do {
            let made = try await connector.create(confirmed)
            created(confirmed.draft)
            return made.message
        } catch let e as TaskAppError {
            throw QuickAddWriteError.notAccepted(e.message(draft.app))
        }
    }

    /// Track's "Something to do" (FollowUp/FollowUpCenter.swift) goes to Todoist when it is the ⇧T app: one task with
    /// the timed due (`due_datetime`) and the mail link, in the remembered project. Nil: Todoist is not the ⇧T app.
    public var followUpApp: TaskAppKind? { settings.preferred == .todoist ? .todoist : nil }

    /// Adds Track's to-do to the ⇧T app. Returns the app's reference (Todoist's task id) when it gives one.
    public func addFollowUp(title: String, dueAt: Date, link: URL?) async throws -> String? {
        guard let app = followUpApp, let connector = make(app) else {
            throw QuickAddWriteError.notAccepted("Todoist is not connected. Connect it in Settings → Accounts.")
        }
        let draft = TaskDraft(app: app, title: title, due: TaskDay(dueAt, calendar: calendar), projectID: settings.todoistProject,
                              link: link, dueAt: dueAt)
        guard draft.isValid else { throw QuickAddWriteError.notAccepted("The to-do needs a title.") }
        do {
            let made = try await connector.create(ConfirmedTask(draft))
            created(draft)
            return made.remoteID
        } catch let e as TaskAppError {
            throw QuickAddWriteError.notAccepted(e.message(app))
        }
    }

    /// The project or list chosen in a preview is offered first next time.
    func remember(_ d: TaskDraft) {
        if d.app == .todoist { settings.todoistProject = d.projectID } else { settings.thingsList = d.listName }
        settings.sendTo = d.app
        save()
    }

    /// A task due today or overdue shows in the Brief at once: the due list is read again now.
    func created(_ d: TaskDraft) {
        guard let day = d.due, day <= today else { return }
        fetchedAt = nil
        refreshDue(force: true)
    }

    // MARK: Brief

    public var showsInBrief: Bool { !settings.readable.isEmpty && (!due.isEmpty || dueNote != nil) }

    /// The Brief's refresh: reads again when the last read is older than `ttl` (or `force`, from Sync Now).
    public func refreshDue(force: Bool = false) {
        let apps = settings.readable
        guard !apps.isEmpty else { due = []; dueNote = nil; return }
        if !force, let fetchedAt, now().timeIntervalSince(fetchedAt) < ttl { return }
        guard !refreshing else { return }
        refreshing = true
        let connectors = apps.map(factory), calendar = calendar
        pending = Task { [weak self] in
            var tasks: [DueTask] = [], notes: [String] = [], kept: [TaskAppKind] = []
            for c in connectors {
                do { tasks += try await c.due(calendar: calendar) }
                catch let e as TaskAppError {
                    notes.append(e.message(c.kind))
                    kept.append(c.kind)
                } catch {
                    notes.append(TaskAppError.unreadable.message(c.kind))
                    kept.append(c.kind)
                }
            }
            guard let self else { return }
            // An app that could not be read keeps its last list (Things closed, offline), marked by the note.
            tasks += due.filter { kept.contains($0.app) }
            let today = today
            due = DueTasks.ordered(tasks, today: today)
            dueNote = notes.first
            fetchedAt = now()
            refreshing = false
            try? store.setSetting(TaskDueCache.key, json: TaskDueCache(fetched: fetchedAt!, tasks: due))
        }
    }

    /// Complete: the row leaves at once and comes back if the app refuses. Never retried by itself.
    public func complete(_ task: DueTask) {
        guard !completing.contains(task.id), let connector = make(task.app) else { return }
        completing.insert(task.id)
        let index = due.firstIndex(of: task)
        due.removeAll { $0.id == task.id }
        status = "Completing…"
        pending = Task { [weak self] in
            do {
                try await connector.complete(task)
                self?.status = "Done in \(task.app.title)"
            } catch {
                guard let self else { return }
                if let index { due.insert(task, at: min(index, due.count)) } else { due.append(task) }
                status = (error as? TaskAppError)?.message(task.app) ?? "\(task.app.title) did not complete it."
            }
            self?.completing.remove(task.id)
            if let self { try? store.setSetting(TaskDueCache.key, json: TaskDueCache(fetched: fetchedAt ?? now(), tasks: due)) }
        }
    }
    public func openTask(_ task: DueTask?, app: TaskAppKind? = nil) {
        guard let kind = task?.app ?? app ?? settings.readable.first, let url = factory(kind).openURL(for: task) else { return }
        _ = open(url)
    }

    // MARK: Settings

    /// Saves the pasted token under the exact API origin, then tests it.
    public func saveTodoistToken() {
        let token = tokenField.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { problems[.todoist] = "Paste your API token first."; return }
        guard token.count <= 200, token.allSatisfy({ $0.isASCII && !$0.isWhitespace }) else {
            problems[.todoist] = "That does not look like a Todoist token."
            return
        }
        do { try secrets.set(token, for: TodoistAPI.keychainAccount) } catch {
            problems[.todoist] = "Could not save the token in the Keychain."
            return
        }
        tokenField = ""
        settings.todoist = true
        save()
        test(.todoist)
        sourcesChanged?(.taskApps(adding: TaskAppKind.todoist.title))
    }

    public func connectThings() {
        guard thingsInstalled() else { problems[.things] = TaskAppError.notInstalled.message(.things); return }
        settings.things = true
        save()
        problems[.things] = nil
        notice?("Things connected. Add sends to-dos with its URL scheme; Things asks once to enable it.")
        sourcesChanged?(.taskApps())
    }

    public func disconnect(_ kind: TaskAppKind) {
        if kind == .todoist { try? secrets.delete(TodoistAPI.keychainAccount); settings.todoist = false }
        else { settings.things = false; settings.thingsReadsToday = false }
        settings.tested[kind.rawValue] = nil
        problems[kind] = nil
        save()
        due.removeAll { $0.app == kind }
        try? store.setSetting(TaskDueCache.key, json: TaskDueCache(fetched: fetchedAt ?? now(), tasks: due))
        notice?("\(kind.title) disconnected.")
        sourcesChanged?(.taskApps())
    }

    /// Things' Today in the Brief: the Test right after switching it on asks macOS for the Automation permission.
    public func setThingsReadsToday(_ on: Bool) {
        settings.thingsReadsToday = on
        save()
        if on { test(.things) } else { due.removeAll { $0.app == .things } }
        sourcesChanged?(.taskApps(adding: on ? "Things" : nil))
    }

    public func setShowInBrief(_ on: Bool) {
        settings.showInBrief = on
        save()
        if on { refreshDue(force: true) } else { due = []; dueNote = nil }
        sourcesChanged?(.taskApps())
    }

    public func setSendTo(_ kind: TaskAppKind) {
        settings.sendTo = kind
        save()
    }

    public func test(_ kind: TaskAppKind) {
        guard settings.isOn(kind), !testing.contains(kind) else { return }
        testing.insert(kind)
        problems[kind] = nil
        let connector = factory(kind)
        pending = Task { [weak self] in
            var line: String?, problem: String?
            do { line = try await connector.test() }
            catch let e as TaskAppError { problem = e.message(kind) }
            catch { problem = "The test could not finish." }
            guard let self else { return }
            testing.remove(kind)
            problems[kind] = problem
            if let line {
                settings.tested[kind.rawValue] = line
                save()
                fetchedAt = nil
                refreshDue(force: true)
            } else if kind == .things, problem == TaskAppError.notAllowed.message(.things) {
                settings.thingsReadsToday = false
                save()
            }
        }
    }

    public var hasThings: Bool { thingsInstalled() }
}
