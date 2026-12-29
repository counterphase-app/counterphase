// Sources changed (3 December 2026): the one signal every Settings and onboarding change to what the Brief reads posts
// (a feed, a site, a topic or alert, an import, a mail account or its folders, Reminders or Calendar allowed, an agent
// folder, a paired personal agent, a "Send to agents" connection, a task app). On that signal:
//
//   1. the new source is fetched straight away (a new feed, a new agent folder, a calendar just allowed), not at the next
//      scheduled poll; requests for a kind that is already fetching merge into one more pass of that kind;
//   2. the Brief is rebuilt for the kinds that changed, debounced (about a second), so a batch import or a burst of
//      switches is one rebuild; a fetch that finishes inside the window joins the same rebuild;
//   3. a removed source leaves at that rebuild, without waiting for any fetch.
//
// It also owns the Brief's refresh on activation and wake: everything the Brief reads, when the last refresh is older
// than `staleAfter`. Mail keeps its own scheduler (MailScheduler.swift). What fetching and rebuilding mean is the
// runtime's (RuntimeSources.swift); this type only decides when, so it is tested on its own.

import Foundation
import Observation

/// What the Brief reads, grouped by what has to be fetched again when it changes.
public enum SourceKind: String, Sendable, Hashable, CaseIterable, Comparable {
    /// Mail accounts and the folders shown in the feed.
    case mail
    /// Feeds, sites, topics and alerts, imports, newsletters, mutes, built-in connections and Grok topics.
    case feeds
    /// Agent state files, the drop folder, repositories (Settings → Agents).
    case agents
    /// Personal agents: pairing, kinds, folders, series times.
    case personalAgents
    /// "Send to agents" connections.
    case dispatch
    case reminders
    case calendar
    /// Todoist and Things.
    case taskApps

    public static func < (a: SourceKind, b: SourceKind) -> Bool {
        allCases.firstIndex(of: a)! < allCases.firstIndex(of: b)!
    }

    /// What a refresh on activation or wake reads. Mail is left to its scheduler, which already syncs on both.
    public static let periodic: Set<SourceKind> = [.feeds, .agents, .personalAgents, .reminders, .calendar, .taskApps]
}

/// One change to the Brief's sources.
public struct SourceChange: Sendable, Hashable {
    public var kind: SourceKind
    /// The new source's name while it is first fetched ("Adding Fernwood Notes…"); nil for a removal or a setting.
    public var adding: String?

    public init(_ kind: SourceKind, adding: String? = nil) {
        self.kind = kind
        let name = adding?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.adding = (name?.isEmpty ?? true) ? nil : name
    }

    public static func feeds(adding: String? = nil) -> SourceChange { SourceChange(.feeds, adding: adding) }
    public static func mail(adding: String? = nil) -> SourceChange { SourceChange(.mail, adding: adding) }
    public static func agents(adding: String? = nil) -> SourceChange { SourceChange(.agents, adding: adding) }
    public static func personalAgents(adding: String? = nil) -> SourceChange { SourceChange(.personalAgents, adding: adding) }
    public static let dispatch = SourceChange(.dispatch)
    public static let reminders = SourceChange(.reminders, adding: "Reminders")
    public static let calendar = SourceChange(.calendar, adding: "Calendar")
    public static func taskApps(adding: String? = nil) -> SourceChange { SourceChange(.taskApps, adding: adding) }

    /// "12 feeds" for a batch, the one name for a single feed.
    public static func feedsName(_ n: Int, single: String?) -> String? {
        n == 1 ? single : n > 1 ? "\(n) feeds" : nil
    }
}

@MainActor @Observable
public final class SourceSync {
    /// Bumped on every change; views and tests can watch it.
    public private(set) var revision = 0
    /// New sources being fetched for the first time, oldest first. The Brief shows "Adding …" while this is not empty.
    public private(set) var adding: [String] = []

    /// How long changes are gathered before the Brief is rebuilt.
    @ObservationIgnored public var debounce: Duration = .seconds(1)
    /// A refresh on activation or wake runs only when the last one is older than this.
    @ObservationIgnored public var staleAfter: TimeInterval = 5 * 60
    /// Fetches the kind's sources now: what is new is read at once, the rest only when due.
    @ObservationIgnored public var fetch: @MainActor (SourceKind) async -> Void = { _ in }
    /// Rebuilds the Brief for these kinds from the store and the models (no network).
    @ObservationIgnored public var rebuild: @MainActor (Set<SourceKind>) async -> Void = { _ in }
    /// Rebuilds so far. Tests count them: a burst of changes makes one.
    @ObservationIgnored public private(set) var rebuilds = 0
    /// When the last full refresh (activation, wake, launch) started.
    @ObservationIgnored public private(set) var lastRefresh: Date?

    @ObservationIgnored private let now: @MainActor () -> Date
    @ObservationIgnored private var dirty: Set<SourceKind> = []
    @ObservationIgnored private var fetching: [SourceKind: Task<Void, Never>] = [:]
    @ObservationIgnored private var fetchAgain: Set<SourceKind> = []
    @ObservationIgnored private var labels: [SourceKind: [String]] = [:]
    /// Names whose first fetch has finished, waiting for the rebuild that shows them.
    @ObservationIgnored private var landed: Set<String> = []
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var rebuilding: Task<Void, Never>?
    @ObservationIgnored private var rebuildAgain = false

    public init(now: @escaping @MainActor () -> Date = { Date() }) {
        self.now = now
    }

    // MARK: The signal

    /// Settings or onboarding changed a source: fetch it now, rebuild the Brief once the burst settles.
    public func post(_ change: SourceChange) {
        revision += 1
        if let name = change.adding {
            if !(labels[change.kind]?.contains(name) ?? false) { labels[change.kind, default: []].append(name) }
            if !adding.contains(name) { adding.append(name) }
        }
        dirty.insert(change.kind)
        startFetch(change.kind)
        scheduleRebuild()
    }

    public func post(_ kind: SourceKind) { post(SourceChange(kind)) }

    // MARK: Activation and wake

    /// The app came to the front or the Mac woke: everything the Brief reads, if the last refresh is stale.
    /// Returns whether a refresh started.
    @discardableResult
    public func refreshIfStale() -> Bool {
        if let last = lastRefresh, now().timeIntervalSince(last) < staleAfter { return false }
        refreshAll()
        return true
    }

    /// Everything the Brief reads, now (launch, or a stale activation).
    public func refreshAll() {
        lastRefresh = now()
        for kind in SourceKind.periodic.sorted() {
            dirty.insert(kind)
            startFetch(kind)
        }
        scheduleRebuild()
    }

    /// Launch read everything through its own paths: an activation right after it is not stale.
    public func markRefreshed() { lastRefresh = now() }

    // MARK: Waiting (tests)

    /// Waits until no fetch, timer or rebuild is left.
    public func settled() async {
        while true {
            if let t = timer { await t.value; if timer == t { timer = nil }; continue }
            if let f = fetching.values.first { await f.value; continue }
            if let r = rebuilding { await r.value; continue }
            return
        }
    }

    public var isFetching: Bool { !fetching.isEmpty }
    /// A fetch, a pending rebuild or a rebuild is under way.
    public var isBusy: Bool { !fetching.isEmpty || timer != nil || rebuilding != nil }

    // MARK: Fetching

    private func startFetch(_ kind: SourceKind) {
        guard fetching[kind] == nil else { fetchAgain.insert(kind); return }
        fetching[kind] = Task { [weak self] in
            guard let self else { return }
            repeat {
                fetchAgain.remove(kind)
                await fetch(kind)
            } while fetchAgain.contains(kind)
            // Same main-actor step as the loop's last check: a request after this starts a new pass.
            fetching[kind] = nil
            finished(kind)
        }
    }

    /// The fetch is done; its names leave the "Adding …" line when the rebuild that shows them has run.
    private func finished(_ kind: SourceKind) {
        if let names = labels.removeValue(forKey: kind) { landed.formUnion(names) }
        dirty.insert(kind)
        scheduleRebuild()
    }

    // MARK: Rebuilding

    /// One rebuild `debounce` after the last change or finished fetch.
    private func scheduleRebuild() {
        timer?.cancel()
        let delay = debounce
        timer = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            timer = nil
            fire()
        }
    }

    private func fire() {
        guard rebuilding == nil else { rebuildAgain = true; return }
        rebuilding = Task { [weak self] in
            guard let self else { return }
            repeat {
                rebuildAgain = false
                let kinds = dirty, shown = landed
                dirty = []
                landed = []
                guard !kinds.isEmpty else { break }
                rebuilds += 1
                await rebuild(kinds)
                let still = Set(labels.values.joined())
                adding.removeAll { shown.contains($0) && !still.contains($0) }
            } while rebuildAgain
            rebuilding = nil
        }
    }
}
