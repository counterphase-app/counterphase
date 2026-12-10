// Trending in your feed and Ask about your feed (3 December 2026): the state behind the bar at the top of Feeds.
//
// Trending: when the feed's items change (debounced, and at most every 30 minutes; ↻ skips the wait), the
// deterministic pre-pass (FeedTrends) groups the last day (two when sparse) by shared names and words across sources,
// off the main thread, ranked by novelty against a week of term counts and rotated so that topics shown for a day
// without growing, seen or clicked give way (FeedTrendNovelty.swift). Groups already named are taken from the cache
// (per group, keyed by its item ids, kept in the store); only new groups go to the assistant model, in one call per
// refresh. Three topics show, "+N" shows up to eight; ✕ hides a topic for three days; "Find new" asks the model for
// emerging topics beyond those shown; area pills (FeedAreas) narrow the trends to Tech, Finance… for the session.
//
// Ask: one conversation (Marc, 3 December 2026: "a mini chat… one chat/search which supports multiple back and
// forth"). Each turn: fresh candidates in code (FeedAskRetrieval) plus the items already cited and those the reader
// attached ("Ask about this item"), capped (FeedAskContext); one streamed call with the items fenced as untrusted and
// the earlier turns, answers included, sent back. Each item keeps one number for the whole conversation, so "the
// second one" and earlier citations stay meaningful; on screen citations are numbered per answer and open the item.
// ✕ or Esc folds the card back to the field and keeps the conversation for the session; New chat clears it. "Search the web" and "More context" go through
// Grok research, only on a click.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseModels

/// One trending topic as the bar shows it.
public struct FeedTopic: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// One line from the model, or empty before it answers or without a model.
    public var why: String
    /// Newest first.
    public var itemIDs: [Int64]
    public var sources: Int
    public var hue: ChipHue
    /// The model named it (false: the code's label for now).
    public var named: Bool
    /// What is new, in at most eight words (the hover).
    public var new: String = ""
    /// Appeared since the reader last looked.
    public var isNew: Bool = false
    /// The seed term (its identity across refreshes); empty for a topic "Find new" proposed.
    public var key: String = ""
    /// The terms ✕ hides for three days.
    public var terms: [String] = []
    public var area: FeedArea?
    /// Proposed by "Find new".
    public var found: Bool = false

    /// "7 stories · 5 sources".
    public var countLine: String {
        "\(itemIDs.count) \(itemIDs.count == 1 ? "story" : "stories") · \(sources) \(sources == 1 ? "source" : "sources")"
    }
}

/// The cached names, per cluster id. Stored in the `setting` table by the app.
public struct FeedTrendCache: Sendable, Hashable, Codable {
    public static let key = "feeds.trending"
    public static let keep = 40
    public var version = FeedTrendPrompt.version
    public var names: [String: FeedTrendNaming] = [:]
    /// Most recent last, to drop the oldest.
    public var order: [String] = []
    public init() {}

    mutating func put(_ id: String, _ n: FeedTrendNaming) {
        names[id] = n
        order.removeAll { $0 == id }
        order.append(id)
        while order.count > Self.keep { names[order.removeFirst()] = nil }
    }
}

/// What the bar needs from the app. Tests pass fakes; `nil` closures mean the feature has no model or no web search.
public struct FeedInsightServices: Sendable {
    /// Names for new clusters, cluster id → naming; nil when no model is set up or the call failed.
    public var nameTopics: (@Sendable ([FeedTrendCluster], [Int64: FeedDigestItem]) async -> [String: FeedTrendNaming]?)?
    /// One turn's answer as it grows; nil when no assistant model is set up.
    public var ask: (@Sendable (FeedAskRequest) -> AsyncThrowingStream<String, any Error>?)?
    /// One web lookup (Grok research).
    public var web: (@Sendable (String) async -> FeedWebResult)?
    /// "Find new": the last day's items (newest first) and the names shown → up to three topics; nil when no model is
    /// set up or the call failed.
    public var findNew: (@Sendable ([FeedDigestItem], [String]) async -> [FeedEmergingTopic]?)?
    public var loadCache: @Sendable () -> FeedTrendCache?
    public var saveCache: @Sendable (FeedTrendCache) -> Void
    /// The term history and the rotation (`FeedTrendState.key`).
    public var loadState: @Sendable () -> FeedTrendState?
    public var saveState: @Sendable (FeedTrendState) -> Void
    /// The feed's "Keep items for" window, in days: the term history keeps no older day.
    public var keepDays: @Sendable () -> Int
    /// One live X search (X via Grok); nil when the app has no Grok runner.
    public var x: (@Sendable (String) async -> GrokXResult)?

    public init(nameTopics: (@Sendable ([FeedTrendCluster], [Int64: FeedDigestItem]) async -> [String: FeedTrendNaming]?)? = nil,
                ask: (@Sendable (FeedAskRequest) -> AsyncThrowingStream<String, any Error>?)? = nil,
                web: (@Sendable (String) async -> FeedWebResult)? = nil,
                findNew: (@Sendable ([FeedDigestItem], [String]) async -> [FeedEmergingTopic]?)? = nil,
                loadCache: @escaping @Sendable () -> FeedTrendCache? = { nil }, saveCache: @escaping @Sendable (FeedTrendCache) -> Void = { _ in },
                loadState: @escaping @Sendable () -> FeedTrendState? = { nil }, saveState: @escaping @Sendable (FeedTrendState) -> Void = { _ in },
                keepDays: @escaping @Sendable () -> Int = { 7 },
                x: (@Sendable (String) async -> GrokXResult)? = nil) {
        self.nameTopics = nameTopics; self.ask = ask; self.web = web; self.findNew = findNew; self.x = x
        self.loadCache = loadCache; self.saveCache = saveCache; self.loadState = loadState; self.saveState = saveState; self.keepDays = keepDays
    }
}

/// One question and its answer.
public struct FeedExchange: Sendable, Hashable, Identifiable {
    public enum State: Sendable, Hashable {
        /// The model is writing; `partial` is what has arrived.
        case working(partial: String)
        case answered(FeedAnswer)
        /// The feed has nothing on it.
        case notInFeed
        /// No assistant model, or it failed: the words say which.
        case failed(String)
        /// The question was about X: the answer is the live X search (`x`).
        case onX
    }
    public enum Web: Sendable, Hashable { case working, done(FeedWebResult) }

    public let id: UUID
    public var question: String
    public var state: State
    /// The items the model saw for this turn.
    public var candidates: [Int64]
    /// Their numbers in the conversation, for reading the answer's citations.
    public var refs: [Int: Int64] = [:]
    public var web: Web?
    /// "Search X via Grok", or the question routed there.
    public var x: GrokXState?

    public var isWorking: Bool { if case .working = state { true } else { false } }
}

/// An area pill above the trends.
public struct FeedAreaPill: Sendable, Hashable, Identifiable {
    public var area: FeedArea
    public var topics: Int
    public var sources: Int
    public var items: Int
    public var id: String { area.rawValue }

    /// "Trending in Finance: 5 topics from 9 sources".
    public var help: String {
        "Trending in \(area.title): \(topics) \(topics == 1 ? "topic" : "topics") from \(sources) \(sources == 1 ? "source" : "sources")"
    }
}

@MainActor @Observable
public final class FeedInsightsModel {
    public static let notInFeedText = "Your feed doesn't cover that."
    public static let noModelText = "Ask needs an assistant model. Choose one in Settings → AI & Usage."
    public static let findNeedsModelText = "Find new needs an assistant model. Choose one in Settings → AI & Usage."
    public static let maxTurns = 20
    /// Topics in one row; "+N" shows the rest, up to `maxShown`.
    public static let collapsedCount = 3
    public static let maxShown = 8
    /// Groups computed per run: a dismissed topic's place is taken without another run.
    nonisolated static let computed = 10
    /// How long a topic "Find new" proposed stays at the front.
    static let foundFor: TimeInterval = 12 * 3600
    static let hues: [ChipHue] = [.coral, .blue, .green, .amber, .teal, .violet]

    /// The trends on show (all areas, or the chosen area), best first, at most `maxShown`.
    public private(set) var topics: [FeedTopic] = [] { didSet { if topics != oldValue { topicsChanged?() } } }
    /// Told when the topics change (grouping the list by topic uses them).
    @ObservationIgnored public var topicsChanged: (@MainActor () -> Void)?
    /// The model is naming topics.
    public private(set) var naming = false
    /// "+N" was clicked: up to `maxShown` topics show.
    public var expanded = false
    /// The area pills, busiest first (empty when the feed has fewer than two areas worth a pill).
    public private(set) var areas: [FeedAreaPill] = []
    /// The chosen area, for the session; nil is All.
    public private(set) var area: FeedArea?
    /// When the trends were last worked out.
    public private(set) var lastUpdated: Date?
    /// "Find new" is waiting for the model.
    public private(set) var finding = false
    /// A quiet line under the title: what "Find new" found nothing of, or why it could not run.
    public private(set) var notice: String?
    /// "Search the web for trending news on these topics".
    public private(set) var webTrends: FeedExchange.Web?
    public var filter: FeedFilter = .all { didSet { if filter != oldValue { filterChanged?() } } }
    /// Told when `filter` changes, so the list (which caches its rows) rebuilds.
    @ObservationIgnored public var filterChanged: (@MainActor () -> Void)?
    /// Web notes for topics, by topic id.
    public private(set) var context: [String: FeedExchange.Web] = [:]

    public var question = ""
    /// The conversation, oldest first (at most `maxTurns`).
    public private(set) var exchanges: [FeedExchange] = []
    /// The chat card is open; false folds it to the field (the conversation stays until New chat).
    public private(set) var chatOpen = false
    /// The chat fills the list column (Back returns).
    public private(set) var chatExpanded = false
    /// Items the reader added with "Ask about this item", newest first (their full text goes along).
    public private(set) var attached: [Int64] = []
    /// Each item's number for the whole conversation.
    @ObservationIgnored private(set) var refs: [Int64: Int] = [:]
    /// An item's own text (the list's items); the conversation sends relevant passages for attached, cited and found items.
    @ObservationIgnored public var itemText: (@MainActor (Int64) -> String)?
    /// Optional async full-content loader (e.g. `feed_item.html` or saved Reading list text) for retrieved items.
    @ObservationIgnored public var loadItemText: (@MainActor ([Int64]) async -> [Int64: String])?
    /// The item currently open in the Feeds reader, so "what does this article say?" works without manually attaching it.
    @ObservationIgnored public var openItemID: (@MainActor () -> Int64?)?
    /// The last turn's request (tests).
    @ObservationIgnored private(set) var lastRequest: FeedAskRequest?

    @ObservationIgnored public var services = FeedInsightServices()
    @ObservationIgnored public var now: () -> Date = { Date() }
    @ObservationIgnored public var debounce: Duration = .seconds(2)
    /// At most one run in this long, unless ↻ asks.
    @ObservationIgnored public var minInterval: TimeInterval = FeedTrendCadence.minInterval
    /// Opens an item in the reader (`SocialModel` wires its `reveal`).
    @ObservationIgnored public var open: (@MainActor (Int64) -> Void)?

    @ObservationIgnored private(set) var digest: [FeedDigestItem] = []
    @ObservationIgnored private var byID: [Int64: FeedDigestItem] = [:]
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var cache: FeedTrendCache?
    @ObservationIgnored private(set) var state: FeedTrendState?
    @ObservationIgnored private(set) var lastKey: String?
    /// How many times the model was asked to name topics (tests).
    @ObservationIgnored private(set) var namingCalls = 0
    /// Runs of the pre-pass, the last one's time, and the wait scheduled after the last feed change (tests).
    @ObservationIgnored private(set) var runs = 0
    @ObservationIgnored private(set) var lastRun: Date?
    @ObservationIgnored private(set) var scheduledDelay: TimeInterval?
    @ObservationIgnored private var ranking = FeedTrendRanking()
    @ObservationIgnored private var itemAreas: [Int64: FeedArea] = [:]
    @ObservationIgnored private(set) var allClusters: [FeedTrendCluster] = []
    @ObservationIgnored private(set) var areaClusters: [FeedArea: [FeedTrendCluster]] = [:]
    @ObservationIgnored private var found: [(topic: FeedTopic, at: Date)] = []

    public init(services: FeedInsightServices = FeedInsightServices(), now: @escaping () -> Date = { Date() }) {
        self.services = services; self.now = now
    }

    public var asking: Bool { exchanges.last?.isWorking ?? false }
    /// X via Grok is set up, so Ask offers "Search X via Grok".
    public internal(set) var canSearchX = false
    /// There is something to show in the card: turns, or an item waiting to be asked about.
    public var hasConversation: Bool { !exchanges.isEmpty || !attached.isEmpty }
    /// The card is on screen (Esc closes it before anything else).
    public var chatShowing: Bool { chatOpen && hasConversation }
    public var selectedTopic: FeedTopic? { filter.topicID.flatMap { id in topics.first { $0.id == id } } }
    public func item(_ id: Int64) -> FeedDigestItem? { byID[id] }

    /// The topics in the row: three, or up to eight after "+N".
    public var visibleTopics: [FeedTopic] { expanded ? topics : Array(topics.prefix(Self.collapsedCount)) }
    /// What "+N" stands for.
    public var moreCount: Int { expanded ? 0 : max(0, topics.count - Self.collapsedCount) }
    /// "Updated 12 min ago".
    public func updatedLine(at date: Date? = nil) -> String? { FeedTrendCadence.updatedLine(lastUpdated, now: date ?? now()) }

    // MARK: Items

    /// The items the reader can see. Adverts, items whose source keeps them from AI (Telegram, Grok) and items with
    /// automatic summaries switched off are left out.
    public static func digest(_ items: [SocialItem]) -> [FeedDigestItem] {
        items.filter { !$0.commercial && $0.automaticAIAllowed }.map {
            FeedDigestItem(id: $0.id, source: $0.creator, title: $0.title, summary: $0.gist, excerpt: String($0.aiExcerpt.prefix(600)),
                           published: $0.published, kind: $0.kind.label, label: $0.label, host: $0.iconHost ?? "")
        }
    }

    /// The feed changed: recompute after the debounce, and no sooner than `minInterval` after the last run, so a burst
    /// of refreshes is one run.
    public func itemsChanged(_ items: [SocialItem]) {
        let d = Self.digest(items)
        digest = d
        byID = Dictionary(d.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        pending?.cancel()
        let c = debounce.components
        let wait = FeedTrendCadence.delay(lastRun: lastRun, now: now(), debounce: Double(c.seconds) + Double(c.attoseconds) / 1e18,
                                          minInterval: minInterval)
        scheduledDelay = wait
        pending = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            await self?.recompute()
        }
    }

    /// ↻: recompute now, whatever the wait.
    public func refreshNow() async {
        pending?.cancel()
        notice = nil
        await recompute()
    }

    private func loadStores() {
        if cache == nil { cache = services.loadCache().flatMap { $0.version == FeedTrendPrompt.version ? $0 : nil } ?? FeedTrendCache() }
        if state == nil { state = services.loadState() ?? FeedTrendState() }
    }

    /// Runs the pre-pass and names what is new. Called after the debounce and by ↻; tests call it directly.
    public func recompute() async {
        let items = digest, at = now()
        lastRun = at
        runs += 1
        scheduledDelay = nil
        loadStores()
        let start = state ?? FeedTrendState(), keep = services.keepDays()
        struct Pass: Sendable {
            var history: FeedTermHistory
            var grown: [String: Int]
            var ranking: FeedTrendRanking
            var itemAreas: [Int64: FeedArea]
            var clusters: [FeedTrendCluster]
        }
        let pass = await Task.detached { () -> Pass in
            var history = start.history
            history.record(items, now: at, keepDays: keep)
            var memory = start.memory
            memory.prune(now: at)
            let grown = FeedTrends.mentions(items, since: memory.growthMarks)
            memory.noteGrowth(grown, now: at)
            let ranking = FeedTrendRanking(baseline: history.baseline(now: at), excluded: memory.excluded(now: at), penalty: memory.penalties())
            let areas = FeedAreas.assign(items)
            var clusters = FeedTrends.clusters(items, now: at, ranking: ranking, maxClusters: Self.computed)
            for i in clusters.indices { clusters[i].area = FeedAreas.area(of: clusters[i].itemIDs, itemAreas: areas) }
            return Pass(history: history, grown: grown, ranking: ranking, itemAreas: areas, clusters: clusters)
        }.value
        // The rotation may have changed meanwhile (✕, a click): apply this run's part to the live copy.
        state?.history = pass.history
        state?.memory.prune(now: at)
        state?.memory.noteGrowth(pass.grown, now: at)
        ranking = pass.ranking
        itemAreas = pass.itemAreas
        allClusters = pass.clusters
        await rebuildAreas(at)
        lastUpdated = at
        show()
        await nameMissing()
    }

    /// The groups the row shows now: all areas, or the chosen one.
    var currentClusters: [FeedTrendCluster] { area.flatMap { areaClusters[$0] } ?? allClusters }

    /// One naming call for the groups on show that have no name yet.
    private func nameMissing() async {
        let clusters = currentClusters
        let key = FeedTrends.cacheKey(clusters)
        guard key != lastKey else { return }
        lastKey = key
        let missing = clusters.filter { cache?.names[$0.id] == nil }
        guard !missing.isEmpty, let name = services.nameTopics else { return }
        naming = true
        namingCalls += 1
        let found = await name(missing, byID)
        naming = false
        guard let found else { return }
        for c in missing { cache?.put(c.id, found[c.id] ?? FeedTrendNaming(name: c.label, why: "")) }
        if let cache { services.saveCache(cache) }
        // Show the names only if the feed has not moved on meanwhile. The model's areas may add pills.
        guard lastKey == key else { return }
        await rebuildAreas(now())
        show()
    }

    /// The area pills and each area's own trends (same ranking, only its items).
    private func rebuildAreas(_ at: Date) async {
        let items = digest, assigned = itemAreas, ranking = ranking
        let groups: [(ids: [Int64], area: FeedArea)] = allClusters.compactMap { c in
            guard let a = c.area ?? cache?.names[c.id].flatMap({ FeedArea(model: $0.area) }) else { return nil }
            return (c.itemIDs, a)
        }
        let result = await Task.detached { () -> ([FeedAreaPool], [FeedArea: [FeedTrendCluster]]) in
            let wide = FeedAreas.pools(items, itemAreas: assigned, groups: groups, now: at, window: FeedTrends.wideWindow)
            var pools = FeedAreas.pools(items, itemAreas: assigned, groups: groups, now: at)
            if pools.count < 2 { pools = wide }
            var byArea: [FeedArea: [FeedTrendCluster]] = [:]
            for p in pools {
                // The area's items over two days, so its own trends can fall back to the wide window as the row does.
                let ids = Set(wide.first { $0.area == p.area }?.itemIDs ?? p.itemIDs)
                var cs = FeedTrends.clusters(items.filter { ids.contains($0.id) }, now: at, ranking: ranking, maxClusters: Self.computed)
                for i in cs.indices { cs[i].area = p.area }
                byArea[p.area] = cs
            }
            return (pools, byArea)
        }.value
        areaClusters = result.1
        // An area needs a topic of its own, and two areas or more make the row worth showing.
        let pills = result.0.compactMap { p -> FeedAreaPill? in
            let n = min(result.1[p.area]?.count ?? 0, Self.maxShown)
            return n == 0 ? nil : FeedAreaPill(area: p.area, topics: n, sources: p.sources, items: p.itemIDs.count)
        }
        areas = pills.count >= 2 ? pills : []
        if let a = area, !areas.contains(where: { $0.area == a }) { area = nil }
    }

    private func show() {
        let at = now()
        var memory = state?.memory ?? FeedTrendMemory()
        let hidden = memory.excluded(now: at).intersection(Set(memory.dismissed.keys))
        var out: [FeedTopic] = []
        func hue() -> ChipHue { Self.hues[out.count % Self.hues.count] }
        // Topics "Find new" proposed lead, while their items are still here.
        found.removeAll { at.timeIntervalSince($0.at) > Self.foundFor || $0.topic.terms.contains(where: hidden.contains) }
        if area == nil {
            for f in found {
                var t = f.topic
                t.itemIDs = t.itemIDs.filter { byID[$0] != nil }
                guard t.itemIDs.count >= 2 else { continue }
                t.hue = hue()
                out.append(t)
            }
        }
        let foundIDs = Set(out.flatMap(\.itemIDs))
        var shownClusters: [FeedTrendCluster] = []
        for c in currentClusters where out.count < Self.maxShown {
            if c.termKeys.contains(where: hidden.contains) || hidden.contains(c.key) { continue }
            if !foundIDs.isEmpty, Double(Set(c.itemIDs).intersection(foundIDs).count) >= 0.5 * Double(c.itemIDs.count) { continue }
            let n = cache?.names[c.id]
            // The model said the group is not one topic.
            if let n, n.name.isEmpty { continue }
            let new = n.map(\.new).flatMap { $0.isEmpty ? nil : $0 } ?? FeedTrendNaming.words(c.newest)
            let area = c.area ?? n.flatMap { FeedArea(model: $0.area) }
            out.append(FeedTopic(id: c.id, name: n?.name ?? c.label, why: n?.why ?? "", itemIDs: c.itemIDs, sources: c.sourceCount,
                                 hue: hue(), named: n != nil, new: new, isNew: memory.isNew(c.key), key: c.key, terms: c.termKeys,
                                 area: area))
            shownClusters.append(c)
        }
        memory.markShown(shownClusters, now: at)
        state?.memory = memory
        saveState()
        topics = out
        // A selected topic that has gone clears the filter; one that grew keeps it on its new items.
        if case .topic(let id, _, _) = filter {
            if let t = out.first(where: { $0.id == id }) { filter = .topic(t) } else { filter = .all }
        }
    }

    private func saveState() { if let state { services.saveState(state) } }

    // MARK: Topics

    /// A click on a topic: show only its items; a second click shows everything again. A clicked topic is seen and
    /// weighs less at the next refresh.
    public func select(_ topic: FeedTopic) {
        filter = filter.topicID == topic.id ? .all : .topic(topic)
        if !topic.key.isEmpty { state?.memory.markClicked(topic.key) }
        clearNew([topic.id])
        saveState()
    }

    public func clearFilter() { filter = .all }

    /// The reader has looked at the row (leaving Feeds, or "Find new"): the visible topics lose the "New" dot and
    /// weigh a little less at the next refresh.
    public func looked() {
        let visible = visibleTopics
        guard !visible.isEmpty else { return }
        state?.memory.markSeen(visible.map(\.key).filter { !$0.isEmpty }, now: now())
        clearNew(Set(visible.map(\.id)))
        saveState()
    }

    private func clearNew(_ ids: Set<String>) {
        for i in topics.indices where ids.contains(topics[i].id) { topics[i].isNew = false }
        for i in found.indices where ids.contains(found[i].topic.id) { found[i].topic.isNew = false }
    }

    /// ✕: the topic is hidden for three days, and the next one takes its place.
    public func dismiss(_ topic: FeedTopic) {
        var terms = topic.terms
        if terms.isEmpty { terms = FeedTerms.terms(topic.name).filter { $0.isName || $0.isPair }.map(\.key) }
        if terms.isEmpty { terms = [topic.name.lowercased()] }
        loadStores()
        state?.memory.dismiss(terms, now: now())
        found.removeAll { $0.topic.id == topic.id }
        if filter.topicID == topic.id { filter = .all }
        show()
    }

    /// An area pill; nil is All. Kept for the session only.
    public func selectArea(_ a: FeedArea?) {
        guard a != area else { return }
        area = a
        expanded = false
        if case .topic = filter { filter = .all }
        show()
        Task { await nameMissing() }
    }

    /// "Find new": up to three emerging topics from the last day's items outside the topics shown, from the model.
    public func findNew() async {
        guard !finding else { return }
        guard let find = services.findNew else { notice = Self.findNeedsModelText; return }
        let at = now()
        let shownIDs = Set(topics.flatMap(\.itemIDs))
        let areaIDs: Set<Int64>? = area.map { a in Set(currentClusters.flatMap(\.itemIDs)).union(digest.filter { itemAreas[$0.id] == a }.map(\.id)) }
        var pool = FeedTrends.recent(digest, now: at).filter { !shownIDs.contains($0.id) && (areaIDs?.contains($0.id) ?? true) }
        if pool.count < 6 { pool = FeedTrends.recent(digest, now: at, window: FeedTrends.wideWindow).filter { !shownIDs.contains($0.id) && (areaIDs?.contains($0.id) ?? true) } }
        pool.sort { ($0.published, $0.id) > ($1.published, $1.id) }
        guard pool.count >= 2 else { notice = "Nothing else new in the last day."; return }
        finding = true
        notice = nil
        let result = await find(Array(pool.prefix(FeedEmergingPrompt.maxItems)), topics.map(\.name))
        finding = false
        guard let result else { notice = "The model could not be reached. Try again in a moment."; return }
        let fresh = result.filter { r in !topics.contains { $0.name.lowercased() == r.name.lowercased() } }
        guard !fresh.isEmpty else { notice = "Nothing new stands out in the last day."; return }
        looked()
        found = fresh.map { r in
            let sources = Set(r.itemIDs.compactMap { byID[$0]?.sourceKey }).count
            let terms = FeedTerms.terms(r.name).filter { $0.isName || $0.isPair }.map(\.key)
            return (FeedTopic(id: "n" + FeedTrends.cacheKey(ids: r.itemIDs).split(separator: ":").last.map(String.init)!, name: r.name, why: r.why,
                              itemIDs: r.itemIDs, sources: sources, hue: .coral, named: true,
                              new: r.new.isEmpty ? FeedTrendNaming.words(byID[r.itemIDs[0]]?.title ?? "") : r.new,
                              isNew: true, terms: terms, area: area, found: true), at)
        }
        expanded = false
        show()
    }

    /// "Search the web for trending news on these topics": one Grok research lookup, only on a click.
    public func searchWebTrends() {
        guard webTrends != .working else { return }
        guard let web = services.web else { webTrends = .done(.unavailable(GrokResearchRunner.lookupUnavailable)); return }
        let names = topics.prefix(6).map(\.name)
        let scope = area.map { " in \($0.title.lowercased())" } ?? ""
        let query = names.isEmpty
            ? "What is newly trending\(scope) in the news in the last 24 hours?"
            : "What is newly trending\(scope) in the news in the last 24 hours on these interests: \(names.joined(separator: "; ")). Leave out what is long known."
        webTrends = .working
        Task { [weak self] in
            let r = await web(query)
            self?.webTrends = .done(r)
        }
    }

    public func closeWebTrends() { webTrends = nil }

    public func clearNotice() { notice = nil }

    /// "More context": a short web note on the topic. Only on a click.
    public func moreContext(_ topic: FeedTopic) {
        guard context[topic.id] != .working else { return }
        guard let web = services.web else {
            context[topic.id] = .done(.unavailable(GrokResearchRunner.lookupUnavailable))
            return
        }
        context[topic.id] = .working
        let titles = topic.itemIDs.prefix(3).compactMap { byID[$0]?.title }
        let query = "Background on \"\(topic.name)\"" + (topic.why.isEmpty ? "" : ": \(topic.why)") + ". Recent headlines: " + titles.joined(separator: "; ")
        Task { [weak self] in
            let r = await web(query)
            self?.context[topic.id] = .done(r)
        }
    }

    // MARK: Ask

    /// Asks `question` (the field's text when nil) as the next turn. Returns when the answer is complete.
    public func ask(_ text: String? = nil) async {
        let q = (text ?? question).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !asking else { return }
        question = ""
        chatOpen = true
        // A question about X or someone's posts goes straight to a live X search when X via Grok is set up.
        if canSearchX, GrokXRouting.isXQuestion(q), let x = services.x {
            let ex = FeedExchange(id: UUID(), question: q, state: .onX, candidates: [], refs: [:], x: .working)
            exchanges.append(ex)
            if exchanges.count > Self.maxTurns { exchanges.removeFirst(exchanges.count - Self.maxTurns) }
            let r = await x(q)
            update(ex.id) { $0.x = .done(r) }
            return
        }
        let at = now()
        // Earlier turns, answers included, in the conversation's numbers.
        let table = refs
        let history: [FeedAskHistoryTurn] = exchanges.compactMap { ex in
            switch ex.state {
            case .answered(let a):
                FeedAskHistoryTurn(question: ex.question, answer: a.modelText { table[$0] }, cited: a.cited.compactMap { table[$0] })
            case .notInFeed: FeedAskHistoryTurn(question: ex.question, answer: "(The feed did not cover that.)", cited: [])
            default: nil
            }
        }
        let cited = exchanges.reversed().flatMap { ex -> [Int64] in if case .answered(let a) = ex.state { a.cited } else { [] } }
        let textOf = itemText
        let found = FeedAskRetrieval.candidates(q, items: digest, now: at, fullText: textOf)
        var turnAttached = attached
        if let openID = openItemID?(), byID[openID] != nil, !turnAttached.contains(openID),
           AskRetrieval.refersToOpenItem(q) {
            turnAttached.insert(openID, at: 0)
        }
        var extraText: [Int64: String] = [:]
        let candidateIDs = Array(Set(turnAttached.prefix(FeedAskContext.attachedCap) + cited.prefix(FeedAskContext.cap) + found.map(\.id)))
        let ex = FeedExchange(id: UUID(), question: q, state: .working(partial: ""), candidates: [], refs: [:])
        exchanges.append(ex)
        if exchanges.count > Self.maxTurns { exchanges.removeFirst(exchanges.count - Self.maxTurns) }
        let id = ex.id
        if let load = loadItemText, !candidateIDs.isEmpty {
            extraText = await load(candidateIDs)
            guard exchanges.contains(where: { $0.id == id }) else { return }
        }
        let resolvedText: (Int64) -> String = { itemID in
            let loaded = extraText[itemID] ?? ""
            let mem = textOf?(itemID) ?? ""
            return loaded.count > mem.count ? loaded : mem
        }
        let context = FeedAskContext.build(attached: turnAttached, cited: cited, found: found, byID: byID,
                                           text: resolvedText, ref: { ref($0) }, question: q)
        let turn = FeedAskRequest(question: q, history: history, items: context, now: at)
        lastRequest = turn
        update(id) { $0.candidates = context.map(\.item.id); $0.refs = turn.refs }
        guard !context.isEmpty else { update(id) { $0.state = .notInFeed }; return }
        guard let stream = services.ask?(turn) else { update(id) { $0.state = .failed(Self.noModelText) }; return }
        var text = ""
        do {
            for try await partial in stream {
                // New chat while it was writing: stop reading.
                guard exchanges.contains(where: { $0.id == id }) else { return }
                text = partial
                // Hide the start while it may still turn into "not in your feed".
                let shown = AskNotFound.visible(partial, marker: FeedAskPrompt.notInFeed)
                update(id) { $0.state = .working(partial: shown) }
            }
            // Not in the feed only when the marker is the whole reply; a marker after an answer is taken out.
            let done = FeedAskPrompt.isNotInFeed(text) ? "" : AskNotFound.strip(text, marker: FeedAskPrompt.notInFeed)
            let state: FeedExchange.State = done.isEmpty ? .notInFeed
                : .answered(FeedCitations.parse(done, refs: turn.refs))
            update(id) { $0.state = state }
        } catch {
            update(id) { $0.state = .failed(Self.words(error)) }
        }
    }

    /// The item's number in this conversation, given on first sight and never changed.
    private func ref(_ id: Int64) -> Int {
        if let n = refs[id] { return n }
        let n = (refs.values.max() ?? 0) + 1
        refs[id] = n
        return n
    }

    /// "Search the web" after an answer.
    public func searchWeb(_ exchangeID: UUID) {
        guard let ex = exchanges.first(where: { $0.id == exchangeID }), ex.web != .working else { return }
        guard let web = services.web else {
            update(exchangeID) { $0.web = .done(.unavailable(GrokResearchRunner.lookupUnavailable)) }
            return
        }
        update(exchangeID) { $0.web = .working }
        let q = ex.question
        Task { [weak self] in
            let r = await web(q)
            self?.update(exchangeID) { $0.web = .done(r) }
        }
    }

    /// "Search X via Grok" after an answer.
    public func searchX(_ exchangeID: UUID) {
        guard let ex = exchanges.first(where: { $0.id == exchangeID }), ex.x != .working else { return }
        guard let x = services.x else {
            update(exchangeID) { $0.x = .done(.unavailable(GrokResearchRunner.xUnavailable)) }
            return
        }
        update(exchangeID) { $0.x = .working }
        let q = ex.question
        Task { [weak self] in
            let r = await x(q)
            self?.update(exchangeID) { $0.x = .done(r) }
        }
    }

    // MARK: The chat card

    /// ✕ or Esc: the card folds back to the field. The conversation stays for the session.
    public func closeChat() { chatOpen = false; chatExpanded = false }

    /// Opens the card on the conversation kept from before.
    public func openChat() { if hasConversation { chatOpen = true } }

    /// Expand: the chat takes the whole list column; Back returns.
    public func setExpanded(_ on: Bool) {
        chatExpanded = on && hasConversation
        if chatExpanded { chatOpen = true }
    }

    /// New chat: the conversation, its numbering and the attached items are cleared; the card folds to the field.
    public func newChat() {
        exchanges.removeAll()
        refs = [:]
        attached = []
        question = ""
        chatOpen = false
        chatExpanded = false
    }

    /// "Ask about this item": the item joins the conversation's context (its full text goes along) and the card opens.
    /// Items kept from AI are never added.
    public func attach(_ id: Int64) {
        guard byID[id] != nil else { return }
        attached.removeAll { $0 == id }
        attached.insert(id, at: 0)
        if attached.count > FeedAskContext.attachedCap { attached.removeLast(attached.count - FeedAskContext.attachedCap) }
        chatOpen = true
    }

    public func detach(_ id: Int64) { attached.removeAll { $0 == id } }

    /// The item can join the conversation (not an advert, not kept from AI) and has not yet.
    public func canAttach(_ id: Int64) -> Bool { byID[id] != nil && !attached.contains(id) }

    public func clearHistory() { newChat() }

    private func update(_ id: UUID, _ change: (inout FeedExchange) -> Void) {
        guard let i = exchanges.firstIndex(where: { $0.id == id }) else { return }
        change(&exchanges[i])
    }

    static func words(_ error: any Error) -> String { FeedAskEngine.describe(error) }
}
