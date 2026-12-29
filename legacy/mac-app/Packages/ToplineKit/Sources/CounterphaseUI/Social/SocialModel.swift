// R2-D Out there, now Feeds: the tab's model. Feeds like Mail (3 December 2026): two panes, the list in tiers
// (FeedRanking.swift: Favourites, For you, Earlier picks, More in groups, Held back), search, stars on sources and
// authors, archive with Undo (one item or a whole section), gists asked for as rows come on screen. `SocialFeed` below
// is the older freshness tiering, kept for its tests and as the Brief's vocabulary.

import Foundation
import Observation
import AppKit
import UniformTypeIdentifiers
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import CounterphaseConfig
import CounterphaseMail

public enum SocialTier: String, Sendable { case new, digest, recent, earlier, held }

public struct SocialRow: Identifiable, Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        case head(SocialTier, empty: String?)
        case card(SocialItem)
        case compact(SocialItem)
        /// A collapsible line: key, label, items, open.
        case group(String, String, [SocialItem], Bool)
    }
    public var id: String
    public var kind: Kind

    public var item: SocialItem? {
        switch kind {
        case .card(let i), .compact(let i): i
        default: nil
        }
    }
}

public enum SocialFeed {
    public static let caps = (newCards: 4, digestRows: 8, recentRows: 6)

    /// Live feeds' unread items are New for two days; digest feeds' unread items of the last day form Today's digest.
    /// Already covered items skip both. Adverts and items beyond a feed's weekly budget are held back.
    public static func tier(_ i: SocialItem, now: Date) -> SocialTier {
        if i.commercial || i.overBudget { return .held }
        let age = Int(now.timeIntervalSince(i.published))
        if !i.seen && i.covered == nil {
            if i.digest { if age < Freshness.day { return .digest } } else if age < Freshness.newWindow { return .new }
        }
        if age < Freshness.recentWindow { return .recent }
        return .earlier
    }

    static func ranked(_ list: [SocialItem]) -> [SocialItem] {
        list.sorted { ($0.score, $0.published, $0.id) > ($1.score, $1.published, $1.id) }
    }

    public static func build(_ items: [SocialItem], now: Date, expanded: Set<String>,
                             caps: (newCards: Int, digestRows: Int, recentRows: Int) = SocialFeed.caps) -> [SocialRow] {
        var rows: [SocialRow] = []
        func group(_ key: String, _ label: String, _ list: [SocialItem]) {
            guard !list.isEmpty else { return }
            let open = expanded.contains(key)
            rows.append(SocialRow(id: "g:" + key, kind: .group(key, label, list, open)))
            if open { for i in list { rows.append(SocialRow(id: "i:\(key):\(i.id)", kind: .compact(i))) } }
        }
        let fresh = ranked(items.filter { tier($0, now: now) == .new })
        let digest = ranked(items.filter { tier($0, now: now) == .digest })
        let empty: String? = !fresh.isEmpty ? nil
            : items.isEmpty ? "Nothing fetched yet. Add feeds in Settings → Feeds & Podcasts."
            : !digest.isEmpty ? "Nothing live right now. Your digest is below." : "Nothing new since you last looked."
        rows.append(SocialRow(id: "h:new", kind: .head(.new, empty: empty)))
        for i in fresh.prefix(caps.newCards) { rows.append(SocialRow(id: "i:\(i.id)", kind: .card(i))) }
        group("newmore", "\(max(0, fresh.count - caps.newCards)) more new", Array(fresh.dropFirst(caps.newCards)))

        if !digest.isEmpty {
            rows.append(SocialRow(id: "h:digest", kind: .head(.digest, empty: nil)))
            for i in digest.prefix(caps.digestRows) { rows.append(SocialRow(id: "i:\(i.id)", kind: .compact(i))) }
            group("digestmore", "\(max(0, digest.count - caps.digestRows)) more in the digest", Array(digest.dropFirst(caps.digestRows)))
        }

        let recent = items.filter { tier($0, now: now) == .recent }
        if !recent.isEmpty {
            rows.append(SocialRow(id: "h:recent", kind: .head(.recent, empty: nil)))
            for i in recent.prefix(caps.recentRows) { rows.append(SocialRow(id: "i:\(i.id)", kind: .compact(i))) }
            group("recentmore", "Show \(max(0, recent.count - caps.recentRows)) more", Array(recent.dropFirst(caps.recentRows)))
        }
        let earlier = items.filter { tier($0, now: now) == .earlier }
        group("earlier", "Earlier", earlier)
        let held = items.filter { tier($0, now: now) == .held }
        if !held.isEmpty {
            rows.append(SocialRow(id: "h:held", kind: .head(.held, empty: nil)))
            group("held", "Reads like an advert", held.filter(\.commercial))
            group("budget", "Beyond weekly budgets", ranked(held.filter { !$0.commercial }))
        }
        return rows
    }
}

/// "Archive all" on a section or group, asked and waiting for the click that confirms it. The ids are fixed when it is
/// asked, so items that arrive meanwhile are never included.
public struct FeedBulkRequest: Equatable, Sendable {
    /// The row it was asked from ("h:forYou", "g:topic:tech").
    public var rowID: String
    public var label: String
    public var ids: [Int64]
    public var question: String { "Archive \(ids.count) \(ids.count == 1 ? "item" : "items") in \(label)?" }
    public static let detail = "They leave Feeds, as with E on one item. Undo brings them back."
}

@MainActor @Observable
public final class SocialModel {
    /// What the store gave, through the anti-noise filter, minus what was archived since.
    public private(set) var items: [SocialItem] { didSet { rebuild(); itemsChanged?() } }
    /// Open keys: groups ("source:the verge", "type:videos"), "held", a tier's "Show N more" ("tier:favourites") and
    /// runs ("run:favourites:novara media"). Groups and Held back are remembered on this Mac.
    public var expanded: Set<String> = [] { didSet { if expanded != oldValue { rebuild(); saveList() } } }
    /// How the groups below the tiers are made; remembered on this Mac.
    public var grouping: FeedGrouping = .source { didSet { if grouping != oldValue { rebuild(); saveList() } } }
    /// Quiet: only Favourites, For you and the group rows (closed); Held back hidden. Remembered on this Mac.
    public var quiet = false { didSet { if quiet != oldValue { quietOpen = []; rebuild(); saveList() } } }
    /// Groups opened while Quiet is on; forgotten when Quiet goes off.
    public private(set) var quietOpen: Set<String> = []
    /// Sections folded under their header (Favourites, For you, More); remembered on this Mac, one by one. Held back
    /// folds as before: unless "held" is in `expanded`.
    public var foldedSections: Set<FeedSection> = [] { didSet { if foldedSections != oldValue { rebuild(); saveList() } } }
    /// Find a podcast by name (Feeds → Podcasts); nil in the fixture shell.
    @ObservationIgnored public var podcastFinder: PodcastFinder?
    /// A show's page, open as a sheet over Feeds.
    public var showPage: PodcastShowPage?
    /// Import podcasts…, open as a sheet over Feeds.
    public var podcastImport: PodcastImportModel?
    /// Builds Import podcasts… with the app's services; set by the runtime (nil in the fixture shell).
    @ObservationIgnored public var makePodcastImport: (() -> PodcastImportModel)?
    /// The show a followed feed is (its address, title and picture); set by the runtime.
    @ObservationIgnored public var showInfo: ((Int64) -> PodcastShowInfo?)?
    /// Builds a show's page with the app's services; set by the runtime.
    @ObservationIgnored public var makeShowPage: ((PodcastShowInfo) -> PodcastShowPage)?
    /// Important & recent, By topic or By author or source (the header's menu); remembered on this Mac.
    public var organization: FeedOrganizationMode = .importantRecent { didSet { if organization != oldValue { rebuild(); saveList() } } }
    /// Calm / Balanced / Show more (the header's menu and Settings); remembered on this Mac.
    /// Switching Calmness resets session-only tier, run and busy-source expansions so the new mode takes effect at once.
    public var calmness: FeedCalmness = .balanced {
        didSet {
            guard calmness != oldValue else { return }
            if !restoring {
                let pruned = expanded.filter { !Self.isCalmnessResetKey($0) }
                if pruned != expanded {
                    expanded = pruned
                    return
                }
            }
            rebuild()
            saveList()
        }
    }
    /// The category filter above the list (All, News, Videos, Podcasts, Social, X); remembered on this Mac.
    public var category: FeedCategory = .all { didSet { if category != oldValue { rebuild(); saveList() } } }
    /// Categories hidden entirely (Settings → Feeds); read from `listStore` on each load.
    public private(set) var hiddenCategories: Set<FeedCategory> = [] { didSet { if hiddenCategories != oldValue { rebuild() } } }
    /// The selected row ("i:12", "m:topic:tech").
    public var selectedID: String? { didSet { if let id = selectedItemID { openID = id } } }
    public private(set) var notice: String?
    public private(set) var feedCount: Int
    // What you've taught (3 December 2026, Taught/FeedbackCenter.swift).
    /// More, Less and Never on items, stars and mutes become Feeds rules through it. Nil: the older paths (fixtures).
    @ObservationIgnored public var taught: FeedbackCenter?
    /// Feeds' rules in force, best first. Stars (More on a feed or writer alone) are the favourites.
    public private(set) var rules: [KnowledgeRecord] = []
    /// Manual refresh (3 December 2026): fetches every feed now (⌘R, the ↻ beside search), past the age rule, never past
    /// a site's backoff; returns what the pass did. Nil in the fixture shell.
    @ObservationIgnored public var fetchNow: (@MainActor () async -> FeedRefreshReport)?
    /// A fetch pass runs (by hand or on the schedule): the ↻ spins.
    public var fetching = false
    /// A refresh by hand waits for its pass (it spins from the click, before the pass starts).
    public private(set) var refreshingByHand = false
    /// When feeds last answered and when they are checked next, from the runtime.
    public var schedule = RefreshSchedule()
    /// What a refresh brought in while the list was scrolled down: "N new" over the list until clicked.
    public private(set) var arrivals = FeedArrivals()
    /// The list is scrolled to its top (the view reports it); arrivals then show in place.
    @ObservationIgnored public var listAtTop = true
    /// Bumped when the list should scroll to its top (the "N new" pill).
    public private(set) var scrollToTopRequest = 0
    /// Bumped by every fold: the list brings the selection back into view if the fold moved it.
    public private(set) var foldRevision = 0
    /// R3-C: Telegram messages, shown as a Messages section at the top when signed in.
    public var messages: TelegramConnection?
    public var now: () -> Date

    // Feeds like Mail (3 December 2026).
    /// Starred sources and authors (the shared favourites store).
    public var favourites = FeedFavourites() { didSet { rebuild() } }
    /// The search field; empty shows the tiers.
    public var searchText = "" { didSet { if searchText != oldValue { rebuild() } } }
    /// The rows as drawn, rebuilt when an input changes (not on every read).
    public private(set) var rows: [FeedRow] = []
    /// The item in the reader. Selection drives it; it stays put while a group line is selected.
    public private(set) var openID: Int64? {
        didSet {
            guard openID != oldValue else { return }
            dwell(from: oldValue)
            // A source set to "Always open the full article": its items open on the site's own page.
            if let item = openItem, alwaysWeb.contains(item.feedID), FeedVideo.of(item) == nil, FeedReading.webURL(item) != nil {
                webItemID = item.id
            }
            onVideoContextChanged?()
        }
    }
    /// Two panes or one (the tab's width decides, never the selection).
    public private(set) var layout: MailLayout = .split
    /// One column: the reader pushed over the list.
    public private(set) var reading = false { didSet { if reading != oldValue { onVideoContextChanged?() } } }
    /// Archive all waiting for its confirmation.
    public var bulkConfirm: FeedBulkRequest?
    /// The toast after an archive: the count and Undo.
    public private(set) var bulkNotice: HeldBulkNotice?
    /// Items a model is summarising now (their row shows the working dots).
    public private(set) var summarising: Set<Int64> = []
    /// Bumped by ⌘F and "/": the search field takes the keyboard.
    public private(set) var searchFocusRequest = 0
    /// The reader shows the article's own page in place of the feed's excerpt (cleared when the item changes).
    public var webItemID: Int64? { didSet { if webItemID != oldValue { onVideoContextChanged?() } } }
    /// A link clicked in the open item's article, shown in the in-app browser (cleared when the item changes).
    public var linkPage: ReaderWebPage? { didSet { if linkPage != oldValue { onVideoContextChanged?() } } }
    /// Settings → Reading → Open links in. Replaced in tests.
    @ObservationIgnored public var linkOpening: @MainActor () -> LinkOpening = { ReaderLinkSetting.current() }
    /// Puts a link on the pasteboard. Replaced in tests.
    @ObservationIgnored public var copyText: @MainActor (String) -> Void = { MailViewModel.pasteboard($0) }
    /// Feeds whose items always open on the article's own page (the reader's "Always for this source"; 3 December 2026).
    public private(set) var alwaysWeb: Set<Int64> = []
    static let alwaysWebKey = "feeds.alwaysFullArticle"

    public func loadAlwaysWeb() { alwaysWeb = Set((defaults.array(forKey: Self.alwaysWebKey) as? [Int]).map { $0.map(Int64.init) } ?? []) }

    /// On or off for this item's source; on also shows this item's page now, off goes back to the feed's text.
    public func toggleAlwaysWeb(_ item: SocialItem) {
        if alwaysWeb.contains(item.feedID) {
            alwaysWeb.remove(item.feedID)
            if webItemID == item.id { webItemID = nil }
        } else {
            alwaysWeb.insert(item.feedID)
            if FeedReading.webURL(item) != nil { webItemID = item.id }
        }
        defaults.set(alwaysWeb.map { Int($0) }.sorted(), forKey: Self.alwaysWebKey)
    }
    /// Automatic summaries switched off (the reader's `…`; `SummaryExclusions`). Loaded and saved by the runtime.
    public private(set) var summaryExclusions = SummaryExclusions()
    @ObservationIgnored public var loadSummaryExclusions: (@MainActor () -> SummaryExclusions)? {
        didSet { if let loadSummaryExclusions { summaryExclusions = loadSummaryExclusions() } }
    }
    @ObservationIgnored public var saveSummaryExclusions: (@MainActor (SummaryExclusions) -> Void)?

    /// The reader's `…` switches for an item.
    public func summaryToggles(_ item: SocialItem) -> [SummaryToggle] {
        SummaryScope.toggles(item, exclusions: summaryExclusions)
    }

    /// Turns summaries off or on for a kind, source or account. Items in the list change at once (a gist hidden, or the
    /// stored one back on the next load); Ask about this item is untouched.
    public func toggleSummaries(_ t: SummaryToggle) {
        summaryExclusions = t.applied(to: summaryExclusions)
        saveSummaryExclusions?(summaryExclusions)
        let e = summaryExclusions
        var list = items
        for n in list.indices { SummaryScope.apply(e, to: &list[n]) }
        if list != items { items = list }
        Task { [weak self] in await self?.refresh() }
    }

    /// The YouTube video currently playing (stays set while floating or audio-only when wired to `YouTubePlaybackController`).
    public private(set) var playingItemID: Int64?
    /// Shared YouTube playback hooks wired by `ShellModel` so playback persists across item and tab switches.
    @ObservationIgnored public var onPlayVideo: (@MainActor (SocialItem, FeedVideo) -> Void)?
    @ObservationIgnored public var onStopVideo: (@MainActor () -> Void)?
    @ObservationIgnored public var onVideoContextChanged: (@MainActor () -> Void)?

    func syncPlayingItemID(_ id: Int64?) {
        if playingItemID != id { playingItemID = id }
    }
    /// Where the video setting is read (tests pass their own suite).
    @ObservationIgnored public var defaults: UserDefaults = .standard { didSet { loadAlwaysWeb() } }
    /// How article text reads (the reader's "Aa"); one for the whole app.
    @ObservationIgnored public var readingStyle: ReadingStyleStore = .shared
    /// An item's own markup from the store, for the reader (the list never loads it).
    @ObservationIgnored public var articleHTML: @MainActor (Int64) -> String? = { _ in nil }
    /// The same read for any thread (the runtime's store), so the reader can read and parse an article off the main
    /// actor (`loadArticle`). Nil: the reader parses on the main actor as before (fixtures and tests).
    @ObservationIgnored public var articleHTMLReader: (@Sendable (Int64) -> String?)?
    /// Bumped when an article read off the main actor lands, so the reader showing it redraws.
    public private(set) var articleRevision = 0
    @ObservationIgnored private var articleLoads: [Int64: Task<ArticleDocument, Never>] = [:]
    @ObservationIgnored private var articles: [Int64: ArticleDocument] = [:]
    @ObservationIgnored private var articleOrder: [Int64] = []
    /// Read this session: they keep their tier until the next refresh, so reading never moves the list under you.
    private var keptNew: Set<Int64> = []
    private var lastArchived: [SocialItem] = []
    private var archiveSerial = 0
    @ObservationIgnored private var lastDragUndo: FeedDragUndo?
    /// Takes a Read later's save back when its taking-out is undone.
    @ObservationIgnored private var asideUndo: (@MainActor () -> String)?
    private var noticeTimer: Task<Void, Never>?
    // Model-ranked feeds (3 December 2026).
    /// What Counterphase learnt from how you read (per source and topic, fading); For you and the groups use it.
    public private(set) var learning = FeedLearning.none
    /// The model is scoring new items now (the For you header shows the working dots).
    public private(set) var ranking = false
    /// The signals the weights come from: read at each refresh, added to as you read.
    @ObservationIgnored private var signalLog: [FeedSignal] = []
    /// Passive signals already noted this session ("opened:12"), so a back-and-forth counts once.
    @ObservationIgnored private var noted: Set<String> = []
    /// The item in the reader and its reading time (4 December 2026): one signal when it leaves the reader.
    @ObservationIgnored private var visit: FeedVisit?
    /// The reader is on screen in the key window (FeedReaderView reports it); true until told otherwise.
    @ObservationIgnored private(set) var readerActive = true
    /// The reader is being filled without the reader choosing (the first item in an empty pane): no bounce.
    @ObservationIgnored private var autoOpening = false
    /// Sources and topics turned away by a thumbs-down or a mute: never explored.
    @ObservationIgnored private var avoided: Set<String> = []
    /// Today's exploration picks, kept so a refresh does not swap them.
    @ObservationIgnored private var explorePicks: (day: String, ids: Set<Int64>) = ("", [])
    /// Reads the signals of the last 180 days. Nil in the fixture shell.
    @ObservationIgnored public var loadSignals: (@Sendable () async -> [FeedSignal])?
    /// Keeps signals in the store.
    @ObservationIgnored public var recordSignals: (@MainActor ([FeedSignal]) -> Void)?
    private var gistQueue: [Int64] = []
    private var gistAsked: Set<Int64> = []
    private var gistRunning = false

    /// Where the list's choices are kept (grouping, open groups, Quiet); nil keeps them for the session only.
    @ObservationIgnored public var listStore: UserDefaults? { didSet { restoreList() } }
    /// Reads the items from the store. Nil in the fixture shell.
    @ObservationIgnored public var load: (@Sendable () async -> (items: [SocialItem], feeds: Int))?
    /// The starred names (the favourites store's matches and names, switched on). Nil in the fixture shell.
    @ObservationIgnored public var loadFavourites: (@Sendable () async -> [String])?
    /// Stars or unstars a source or author in the favourites store: (match, display name, on).
    @ObservationIgnored public var setFavourite: (@MainActor (String, String, Bool) -> Void)?
    /// Archives (true) or brings back (false) items in the store.
    @ObservationIgnored public var archive: (@MainActor ([Int64], Bool) -> Void)?
    /// Gists for items on screen, through the summary engine: id → gist ("" when the model had none).
    @ObservationIgnored public var gists: (@MainActor ([SocialItem]) async -> [Int64: String])?
    /// "Tell Counterphase what you like": the Teach box, on an item or on Feeds as a whole.
    @ObservationIgnored public var teach: (@MainActor (SocialItem?) -> Void)?
    /// The focus reader (R2-C) when the app wires one; returns false when it cannot show the item.
    @ObservationIgnored public var focusReader: (@MainActor (SocialItem) -> Bool)?
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { SafeOpen.open($0) }
    /// Reading list: Read later or Watch later (Q). The shell sets it; the item stays in Feeds.
    @ObservationIgnored public var saveForLater: (@MainActor (SocialItem) -> Void)?
    /// Refresh now for Favourite people on X (the runtime wires it): returns the outcome's words.
    @ObservationIgnored public var refreshGrokFavourites: (@MainActor () async -> String)?
    /// Favourite people on X is refreshing.
    public private(set) var refreshingGrokFavourites = false
    /// The last Refresh now's words, shown under the item until the next.
    public private(set) var grokFavouritesNotice: String?

    /// The item is one of Favourite people on X's.
    nonisolated public static func isGrokFavourites(_ item: SocialItem) -> Bool {
        item.source == .grokResearch && (item.isGrokFavourites || item.x?.person != nil || item.x?.post != nil)
    }

    /// Show Favourite people on X as one card per person or one per post (the runtime wires it; no new request).
    @ObservationIgnored public var setGrokFavouritesLayout: (@MainActor (GrokFavouritesLayout) async -> Void)?

    public func showFavouritesOnX(as layout: GrokFavouritesLayout) {
        guard let set = setGrokFavouritesLayout else { return }
        Task { await set(layout) }
    }

    public func refreshFavouritesOnX() {
        guard !refreshingGrokFavourites, let refresh = refreshGrokFavourites else { return }
        refreshingGrokFavourites = true
        grokFavouritesNotice = nil
        Task { [weak self] in
            let words = await refresh()
            self?.refreshingGrokFavourites = false
            self?.grokFavouritesNotice = words
            await self?.reloadXStatus()
        }
    }

    /// Favourite people on X at a glance (the Refresh X bar's cost and time, the never-seen line). Nil when the
    /// runtime does not wire it (fixtures, tests) or X via Grok is not set up.
    public private(set) var xStatus: XFavouritesStatus?
    /// Reads `xStatus` from the store (the runtime wires it; no request to xAI).
    @ObservationIgnored public var loadXStatus: (@Sendable () async -> XFavouritesStatus?)?
    /// "It's just quiet" on a never-seen handle.
    @ObservationIgnored public var acknowledgeXQuiet: (@MainActor (String) -> Void)?

    public func reloadXStatus() async {
        guard let loadXStatus else { return }
        let s = await loadXStatus()
        if s != xStatus { xStatus = s }
    }

    /// The Refresh X bar shows on the X filter while Favourite people on X can be refreshed.
    public var showsRefreshX: Bool { category == .x && refreshGrokFavourites != nil && xStatus?.active == true }

    public func acknowledgeQuiet(_ handle: String) {
        acknowledgeXQuiet?(handle)
        if var s = xStatus {
            s.neverSeen.removeAll { $0.handle.caseInsensitiveCompare(handle) == .orderedSame }
            xStatus = s
        }
    }

    /// Test seam: the status as the runtime would load it.
    func setXStatus(_ s: XFavouritesStatus?) { xStatus = s }
    @ObservationIgnored public var markSeen: (@MainActor (Int64) -> Void)?
    @ObservationIgnored public var markUnseen: (@MainActor (Int64) -> Void)?
    @ObservationIgnored public var mute: (@MainActor (Int64) -> Void)?
    /// R3-B: mute a creator, a site or a word everywhere in Out there.
    @ObservationIgnored public var muteBy: (@MainActor (FeedMutes.Kind, String) -> Void)?
    /// Unsubscribe from / remove a feed and its items. Returns a refusal reason (e.g. counterphase.toml), or nil on success.
    @ObservationIgnored public var unsubscribeFeed: (@MainActor (Int64) -> String?)?
    /// R3-B: an explicit save keeps the item past the 14-day fade.
    @ObservationIgnored public var markSaved: (@MainActor (Int64) -> Void)?
    /// Saves Markdown; the app shows a save panel. Returns where it went, or nil when cancelled.
    @ObservationIgnored public var saveMarkdown: @MainActor (SocialItem) -> URL? = SocialModel.savePanel
    @ObservationIgnored public var openSettings: (@MainActor () -> Void)?
    /// Called after each load (the Brief takes its Out there picks from here).
    @ObservationIgnored public var onLoad: (@MainActor (SocialModel) -> Void)?
    /// Threads and replies for Mastodon and Bluesky posts in the reader; nil where nothing may be fetched (previews).
    @ObservationIgnored public var threads: SocialThreadClient?
    /// The items changed: a load after a fetch, an archive, a seen mark, a gist. The runtime posts "items arrived" for
    /// the Brief's From your feeds (Runtime/ItemArrivals.swift).
    @ObservationIgnored public var itemsChanged: (@MainActor () -> Void)?
    /// How long the archive toast stays.
    @ObservationIgnored var noticeSeconds: Double = 6
    /// Trending in your feed and Ask about your feed (Social/FeedInsights/); its `filter` narrows the list to a topic,
    /// tiers kept. Its `open` shows an item in the reader.
    public let insights = FeedInsightsModel()
    /// Requests typed in the bar ("add a reminder…", "write to…", "remember that…"): Ask's own routing, with nothing
    /// of its own to retrieve. Questions about the feed go to `insights`' chat (Ask/OmnibarPages.swift).
    public let assistant = AskModel(scope: .feed)
    /// The one bar at the top of Feeds: typing filters, ↩ asks.
    @ObservationIgnored public private(set) lazy var omni = makeOmni()
    @ObservationIgnored var omniTask: Task<Void, Never>?

    public init(items: [SocialItem] = [], feeds: Int = 0, now: @escaping () -> Date = { Date() }) {
        self.items = items; self.feedCount = feeds; self.now = now
        insights.filterChanged = { [weak self] in self?.filterChanged() }
        insights.open = { [weak self] id in self?.reveal(id) }
        insights.topicsChanged = { [weak self] in if self?.grouping == .topic || self?.organization == .byTopic { self?.rebuild() } }
        // The chat sends relevant passages of items it retrieves, cites or the reader attached / has open.
        insights.itemText = { [weak self] id in self?.items.first { $0.id == id }?.aiExcerpt ?? "" }
        insights.openItemID = { [weak self] in self?.openID }
        loadAlwaysWeb()
        rebuild()
    }

    /// The selected row's item, if it is one.
    public var selected: SocialItem? { rows.first { $0.id == selectedID }?.item }
    private var selectedItemID: Int64? { selectedID.flatMap { $0.hasPrefix("i:") ? Int64($0.dropFirst(2)) : nil } }

    /// An episode opened from the mini-player after it left Feeds (archived or aged out). Cleared on the next selection.
    public private(set) var detachedItem: SocialItem? { didSet { onVideoContextChanged?() } }

    /// The item in the reader: the open one while it is still here, else a detached item opened from the mini-player.
    public var openItem: SocialItem? { openID.flatMap { id in items.first { $0.id == id } } ?? detachedItem }

    /// Shows an archived or aged-out item in the Feeds reader (e.g. a currently playing podcast opened from the mini-player).
    public func openDetached(_ item: SocialItem) {
        detachedItem = item
        openID = nil
        reading = true
        webItemID = nil
        linkPage = nil
    }

    /// Items as the list ranks them (search results while searching). The parallel AI layer reads this.
    public var visibleItems: [SocialItem] { rows.compactMap(\.item) }

    public var isSearching: Bool { !searchText.trimmingCharacters(in: .whitespaces).isEmpty }

    /// The rules changed (or first loaded): stars follow them and the list re-sorts.
    /// `offMain`: a rule saved from a bar (7 December 2026, "the rule panel stays open 5–10 seconds"): the list is
    /// marked and ranked off the main actor and lands when ready, so closing the bar never waits on it. Tests and
    /// other callers keep the synchronous rebuild.
    public func setRules(_ all: [KnowledgeRecord], offMain: Bool = false) {
        let next = RuleResolver.ordered(all, destination: .feeds, now: Timestamp(now().timeIntervalSince1970))
        let changed = next != rules
        rules = next
        let favBefore = favourites
        mergeFavourites()
        if changed && favourites == favBefore { if offMain { rebuildOffMain() } else { rebuild() } }
    }

    /// Bumped by every rebuild, so a ranking finished off the main actor never lands over a newer list.
    @ObservationIgnored private var rankGeneration = 0
    @ObservationIgnored private var rankTask: Task<Void, Never>?

    /// `rebuild()` with the costly part (each item's winning rule, then the ranking) off the main actor. A search,
    /// an empty list or no rules rebuild at once as before.
    func rebuildOffMain() {
        let hidden = arrivals.hidden
        let base = insights.filter.apply(categorised(hidden.isEmpty ? items : items.filter { !hidden.contains($0.id) }))
        guard !isSearching, !base.isEmpty, !rules.isEmpty else { rebuild(); return }
        rankGeneration += 1
        let generation = rankGeneration
        let now = now(), rules = rules, favourites = favourites, keptNew = keptNew
        let options = listOptions(now)
        rankTask?.cancel()
        rankTask = Task { [weak self] in
            let (built, fires) = await Task.detached(priority: .userInitiated) { () -> ([FeedRow], [RuleFire]) in
                var (list, fires) = Self.marked(base, rules: rules)
                if !keptNew.isEmpty { for n in list.indices where keptNew.contains(list[n].id) { list[n].seen = false } }
                return (FeedRanking.build(list, favourites: favourites, now: now, options: options), fires)
            }.value
            guard let self, !Task.isCancelled, self.rankGeneration == generation else { return }
            if !fires.isEmpty { self.taught?.fire(fires) }
            self.keepExplorePicks(built, options.explore)
            self.noteShown(built)
            self.rows = keptNew.isEmpty ? built : built.map { row in
                guard case .item(var i, let c) = row.kind, keptNew.contains(i.id) else { return row }
                i.seen = true
                return FeedRow(id: row.id, kind: .item(i, c))
            }
        }
    }

    /// The ranking off the main actor, for tests to await.
    var pendingRank: Task<Void, Never>? { rankTask }

    /// The favourite writers shared with Mail (Settings → You), as loaded; stars made here are rules.
    @ObservationIgnored private var storedFavourites: [String] = []

    /// Stars: the shared favourites plus every More rule on one feed or writer.
    private func mergeFavourites() {
        let stars = rules.filter { r in
            r.effect == .more && r.targets.count == 1 && !r.isConditional && [.source, .author].contains(r.targets[0].kind)
        }.map { $0.targets[0].label }
        let next = FeedFavourites(storedFavourites + stars)
        if next != favourites { favourites = next }
    }

    /// The Feeds rule deciding one item (the reader's why line and its link to the rule).
    public func taughtMark(_ item: SocialItem) -> TaughtMark? {
        rules.isEmpty ? nil : RuleResolver.winner(item.ruleSubject(), ordered: rules).map(TaughtMark.init)
    }

    /// Each item's winning rule, marked on it, and counted once per item per revision.
    func taughtMarks(_ list: [SocialItem]) -> [SocialItem] {
        guard !rules.isEmpty else { return list }
        let (out, fires) = Self.marked(list, rules: rules)
        if !fires.isEmpty { taught?.fire(fires) }
        return out
    }

    /// The marking alone, for any thread.
    nonisolated static func marked(_ list: [SocialItem], rules: [KnowledgeRecord]) -> ([SocialItem], [RuleFire]) {
        var fires: [RuleFire] = []
        let out = list.map { i -> SocialItem in
            var i = i
            if let w = RuleResolver.winner(i.ruleSubject(), ordered: rules) {
                i.taught = TaughtMark(w)
                fires.append(RuleFire(w.record, item: i.ruleKey))
            } else {
                i.taught = nil
            }
            return i
        }
        return (out, fires)
    }

    /// What VoiceOver and the status line say after a gesture.
    public func say(_ s: String) { notice = s }

    func rebuild() {
        rankGeneration += 1
        rankTask?.cancel()
        let now = now()
        // A trending topic narrows everything below it, search included; the tiers stay as they are. Arrivals behind
        // the "N new" pill wait off the list.
        let hidden = arrivals.hidden
        let shown = taughtMarks(insights.filter.apply(categorised(hidden.isEmpty ? items : items.filter { !hidden.contains($0.id) })))
        if isSearching {
            let matched = FeedRanking.search(shown, query: searchText, favourites: favourites)
            if matched.contains(where: { $0.item != nil }) {
                rows = matched
                return
            }
            // No matching feed items: keep the list (and selected item) visible beneath a quiet hint so typing a
            // question or command in the shared bar never blanks the column.
            if shown.isEmpty {
                rows = matched
                return
            }
            var list = shown
            if !keptNew.isEmpty { for n in list.indices where keptNew.contains(list[n].id) { list[n].seen = false } }
            let options = listOptions(now)
            let built = FeedRanking.build(list, favourites: favourites, now: now, options: options)
            let restored = keptNew.isEmpty ? built : built.map { row in
                guard case .item(var i, let c) = row.kind, keptNew.contains(i.id) else { return row }
                i.seen = true
                return FeedRow(id: row.id, kind: .item(i, c))
            }
            rows = [FeedRow(id: "empty:search-hint", kind: .empty("No matching feed items · Press ↩ to ask or act"))] + restored
            return
        }
        if shown.isEmpty {
            let empty = insights.filter.isActive ? "Nothing left in this topic."
                : feedCount == 0 ? "No feeds yet. Add some in Settings → Feeds & Podcasts." : category.empty
            rows = [FeedRow(id: "empty:all", kind: .empty(empty))]
            return
        }
        var list = shown
        if !keptNew.isEmpty { for n in list.indices where keptNew.contains(list[n].id) { list[n].seen = false } }
        let options = listOptions(now)
        let built = FeedRanking.build(list, favourites: favourites, now: now, options: options)
        keepExplorePicks(built, options.explore)
        noteShown(built)
        // Kept-new items show as read in the row; only their place is held.
        rows = keptNew.isEmpty ? built : built.map { row in
            guard case .item(var i, let c) = row.kind, keptNew.contains(i.id) else { return row }
            i.seen = true
            return FeedRow(id: row.id, kind: .item(i, c))
        }
    }

    /// The list's choices as the ranking takes them.
    func listOptions(_ now: Date) -> FeedListOptions {
        var topics: [Int64: String] = [:]
        if grouping == .topic || organization == .byTopic {
            for t in insights.topics { for id in t.itemIDs where topics[id] == nil { topics[id] = t.name } }
        }
        var options = FeedListOptions(grouping: grouping, expanded: expanded, quiet: quiet, quietOpen: quietOpen, topics: topics,
                                      fold: !insights.filter.isActive, folded: foldedSections, learning: learning, explore: exploreOptions(now),
                                      calmness: calmness)
        options.organization = organization
        return options
    }

    /// The items the category filter and the hidden categories let through.
    func categorised(_ list: [SocialItem]) -> [SocialItem] {
        guard category != .all || !hiddenCategories.isEmpty else { return list }
        return list.filter { i in
            !hiddenCategories.contains(FeedCategory.of(i)) && category.contains(i)
        }
    }

    /// The chips to offer: All and each category that has items and is not hidden; none when only one would show.
    public var categoryChoices: [FeedCategory] {
        var present = Set(items.map(FeedCategory.of)).subtracting(hiddenCategories)
        // X gets its own chip once X posts are in the list (and Social is not hidden).
        if present.contains(.social), items.contains(where: FeedCategory.isX) { present.insert(.x) }
        // Podcasts is offered even before there are any, so a show can be found by name there.
        let kinds = FeedCategory.filters.filter {
            present.contains($0) || $0 == category || ($0 == .podcasts && podcastFinder != nil && !hiddenCategories.contains(.podcasts))
        }
        return kinds.count < 2 && category == .all ? [] : [.all] + kinds
    }

    /// Opens a followed show's page (its whole list of episodes, read now).
    public func openShow(feedID: Int64) {
        guard let info = showInfo?(feedID) else { return }
        openShow(info)
    }

    public func openShow(_ info: PodcastShowInfo) {
        guard let make = makeShowPage else { return }
        showPage = make(info)
    }

    /// Feeds → Podcasts shows the finder at its top; with no podcasts yet, a line says what it is for.
    public var showsPodcastFinder: Bool { podcastFinder != nil && category == .podcasts && !isSearching && !insights.filter.isActive }
    public var hasPodcasts: Bool { items.contains { FeedCategory.of($0) == .podcasts } }

    /// Settings → Feeds changed what is hidden: a filter on a hidden category goes back to All.
    public func setHiddenCategories(_ hidden: Set<FeedCategory>) {
        hiddenCategories = hidden.subtracting([.all])
        if hiddenCategories.contains(category) { category = .all }
    }

    public func refresh() async {
        if let store = listStore { setHiddenCategories(FeedCategorySettings.hidden(store)) }
        if let loadSummaryExclusions { summaryExclusions = loadSummaryExclusions() }     // Settings may have changed them
        guard let load else { return }
        let loadFavs = loadFavourites
        async let favs: [String]? = loadFavs?()
        let r = await load()
        if let f = await favs {
            if taught == nil { favourites = FeedFavourites(f) } else { storedFavourites = f; mergeFavourites() }
        }
        if let loadSignals {
            signalLog = await loadSignals()
            learning = FeedLearning.aggregate(learnable(signalLog), now: now())
            avoided = FeedExploration.avoided(signalLog)
        }
        // Scrolled down, nothing moves under the reader: new items wait behind "N new" and what was read this session
        // keeps its place. At the top, both settle now.
        let atTop = listAtTop
        if atTop { keptNew = [] }
        arrivals.receive(r.items.map(\.id), inPlace: atTop)
        feedCount = r.feeds
        items = r.items
        insights.itemsChanged(items)
        keepReaderFilled()
        await reloadXStatus()
        onLoad?(self)
    }

    /// One line for the Brief: today's picks, at most one per creator.
    public var briefLine: String? {
        let picks = briefPicks
        guard !picks.isEmpty else { return feedCount > 0 ? "Nothing new worth your time today." : nil }
        return picks.map { "\($0.title) (\($0.creator))" }.joined(separator: " · ")
    }

    public func show(_ items: [SocialItem], feeds: Int) {
        feedCount = feeds; self.items = items; insights.itemsChanged(items); keepReaderFilled()
    }

    // MARK: Refresh by hand

    /// The ↻ spins: by hand from the click, or while a scheduled pass runs.
    public var isFetching: Bool { fetching || refreshingByHand }

    /// ⌘R or the ↻: every feed now (the age rule skipped, sites' backoff kept), then the list read again. A click while
    /// one runs does nothing more.
    public func refreshNow() async {
        guard let fetchNow, !refreshingByHand else { return }
        refreshingByHand = true
        defer { refreshingByHand = false }
        let report = await fetchNow()
        // The status bar then reads "Updated just now"; a site that asked to wait is named instead.
        notice = report.waiting.isEmpty ? nil : report.notice()
    }

    /// "N new" was clicked: what waited shows, read items settle and the list scrolls to its top.
    public func mergeArrivals() {
        arrivals.merge()
        keptNew = []
        rebuild()
        scrollToTopRequest += 1
    }

    /// The list reached its top: anything still behind the pill joins it.
    public func setListAtTop(_ top: Bool) {
        listAtTop = top
        if top, arrivals.count > 0 { arrivals.merge(); rebuild() }
    }

    // MARK: Panes

    /// The tab's width decided the layout. Entering two panes fills the reader at once.
    public func setLayout(_ new: MailLayout) {
        guard new != layout else { return }
        layout = new
        if new == .split { reading = false }
        keepReaderFilled()
        onVideoContextChanged?()
    }

    /// Two panes: the reader always shows something. A selection that is not an item (or nothing) opens the first item;
    /// when every item sits in a closed group, the first group's newest item opens with its group row selected.
    public func keepReaderFilled() {
        if let id = openID, items.contains(where: { $0.id == id }) { return }
        if detachedItem != nil { return }
        autoOpening = true
        defer { autoOpening = false }
        openID = nil
        guard layout == .split else { return }
        if let first = rows.first(where: { $0.item != nil }) { select(first.id); return }
        // Every item behind a closed group or a folded section: its newest item opens, its row selected.
        guard let row = rows.first(where: { $0.group != nil || $0.fold?.folded == true }) else { return }
        let ids: [Int64]
        switch row.kind {
        case .group(let g): ids = g.ids
        case .section(_, let s): ids = s
        default: ids = []
        }
        guard let id = ids.first else { return }
        select(row.id)
        openID = id
    }

    /// Selects a row; an item opens in the reader (two panes) without being marked read.
    public func select(_ id: String) {
        detachedItem = nil
        selectedID = id
        if webItemID != openID { webItemID = nil }
        if linkPage?.itemID != openID { linkPage = nil }
        if onPlayVideo == nil {
            if playingItemID != openID { playingItemID = nil }
        } else {
            onVideoContextChanged?()
        }
    }

    /// A click on a row: select it; in one column an item pushes the reader.
    public func activate(_ id: String) {
        select(id)
        guard let row = rows.first(where: { $0.id == id }) else { return }
        switch row.kind {
        case .more(let key, _, _), .run(let key, _, _), .busy(let key, _, _, _, _): toggle(key); return
        case .group(let g): toggle(g.key); return
        default: break
        }
        if layout == .single, row.item != nil { reading = true }
    }

    public func closeReader() {
        reading = false
        linkPage = nil
        if onPlayVideo == nil {
            playingItemID = nil
        } else {
            onVideoContextChanged?()
        }
    }

    /// A link clicked or chosen in `item`'s article (FeedArticle.swift): the in-app browser, the default browser or
    /// the pasteboard, as `ReaderLinks.decide` says.
    public func followLink(_ url: URL, intent: ReaderLinkIntent, in item: SocialItem) {
        switch ReaderLinks.decide(url, intent: intent, opening: linkOpening()) {
        case .here(let target):
            if onPlayVideo == nil { playingItemID = nil }
            linkPage = ReaderWebPage(itemID: item.id, url: target)
            onVideoContextChanged?()
        case .browser(let target): openURL(target)
        case .copy(let target): copyText(target.absoluteString)
        case .refuse: break
        }
    }

    /// Plays a YouTube item's video in the reader (Watch here, or the thumbnail's Play); with Settings → Feeds →
    /// "Open videos in the browser", opens it on YouTube instead and makes no player.
    public func play(_ item: SocialItem) {
        guard let video = FeedVideo.of(item) else { return }
        guard FeedVideoSetting.playsHere(defaults) else { openInBrowser(item); return }
        note(.opened, item)
        webItemID = nil
        playingItemID = item.id
        onPlayVideo?(item, video)
    }

    public func stopVideo() {
        playingItemID = nil
        onStopVideo?()
    }

    /// The item's text as typeset blocks: its markup when the feed gave some, else its plain text in paragraphs. The
    /// last dozen are kept, so moving back and forth reads nothing twice.
    public func article(for item: SocialItem) -> ArticleDocument {
        if let hit = articles[item.id] { return hit }
        var doc = articleHTML(item.id).map { ArticleExtract.extract(html: $0, base: item.link) } ?? ArticleDocument(blocks: [])
        if doc.isEmpty { doc = ArticleExtract.extract(plain: item.text) }
        articles[item.id] = doc
        articleOrder.append(item.id)
        if articleOrder.count > 12 { articles[articleOrder.removeFirst()] = nil }
        return doc
    }

    /// The document if it was read already, without reading anything. Observes `articleRevision`.
    public func cachedArticle(for item: SocialItem) -> ArticleDocument? {
        _ = articleRevision
        return articles[item.id]
    }

    /// Reads and parses the item's article off the main actor (final review, 3 December 2026: a long article held the
    /// main thread for several frames on first selection), then keeps it with the others. One read per item at a time.
    @discardableResult
    public func loadArticle(for item: SocialItem) async -> ArticleDocument {
        if let hit = articles[item.id] { return hit }
        guard let read = articleHTMLReader else {
            let doc = article(for: item)
            articleRevision += 1
            return doc
        }
        let id = item.id
        let task = articleLoads[id] ?? {
            let base = item.link, text = item.text
            let t = Task.detached(priority: .userInitiated) {
                var doc = read(id).map { ArticleExtract.extract(html: $0, base: base) } ?? ArticleDocument(blocks: [])
                if doc.isEmpty { doc = ArticleExtract.extract(plain: text) }
                return doc
            }
            articleLoads[id] = t
            return t
        }()
        let doc = await task.value
        articleLoads[id] = nil
        if articles[id] == nil {
            articles[id] = doc
            articleOrder.append(id)
            if articleOrder.count > 12 { articles[articleOrder.removeFirst()] = nil }
            articleRevision += 1
        }
        return doc
    }

    /// A trending topic was picked or cleared: the list narrows (or widens) and, in two panes, the reader moves to the
    /// topic's first item when the open one is not in it.
    func filterChanged() {
        rebuild()
        guard let id = openID, let ids = insights.filter.ids, !ids.contains(id) else { return }
        openID = nil
        selectedID = nil
        keepReaderFilled()
    }

    /// Shows an item in the reader (from Trending or Ask): out of a search that hides it, its group or Held back
    /// unfolded, selected; one column pushes the reader. Nothing is marked read.
    public func reveal(_ id: Int64) {
        guard items.contains(where: { $0.id == id }) else { return }
        if let ids = insights.filter.ids, !ids.contains(id) { insights.filter = .all }
        if category != .all, let item = items.first(where: { $0.id == id }), !category.contains(item) { category = .all }
        if isSearching, !rows.contains(where: { $0.id == "i:\(id)" }) { endSearch() }
        if arrivals.hidden.contains(id) { mergeArrivals() }
        if !rows.contains(where: { $0.id == "i:\(id)" }), let item = items.first(where: { $0.id == id }) {
            // Held back is hidden in Quiet: leave Quiet to show it.
            if quiet, FeedRanking.section(item, favourites: favourites, now: now(), learning: learning) == .held { quiet = false }
            // A folded section unfolds (its groups and runs are only there once it is open).
            if let s = rows.first(where: { r in r.fold?.folded == true && r.section != .held && { if case .section(_, let ids) = r.kind { ids.contains(id) } else { false } }() })?.section {
                foldedSections.remove(s)
            }
            var open = expanded
            for row in rows {
                switch row.kind {
                case .group(let g) where g.ids.contains(id): if quiet { quietOpen.insert(g.key) } else { open.insert(g.key) }
                case .section(.held, let ids) where ids.contains(id): open.insert("held")
                case .section(let s, let ids) where (s == .favourites || s == .forYou) && ids.contains(id):
                    open.insert("tier:" + s.rawValue)
                default: break
                }
            }
            if open == expanded { rebuild() } else { expanded = open }
        }
        select("i:\(id)")
        if layout == .single { reading = true }
    }

    // MARK: Actions

    public func read(_ item: SocialItem) {
        note(.opened, item)
        markSeenLocally(item.id)
        if let focusReader, focusReader(item) { notice = nil; return }
        openInBrowser(item)
    }

    /// The item's page in the reader's browser.
    /// A link-blog post's two pages: the post itself, or the article it links to.
    public enum BrowserTarget: Sendable { case post, article }

    /// Opens the item's page. A link-blog post opens the post when it has commentary of its own, the linked article
    /// when it is only a pointer (`FeedReading.browserTarget`); `target` picks one.
    public func openInBrowser(_ item: SocialItem, _ target: BrowserTarget? = nil) {
        note(.opened, item)
        markSeenLocally(item.id)
        if let video = FeedVideo.of(item) {
            openURL(video.watch)
            notice = "Opened on YouTube in your browser."
            return
        }
        if let post = item.postLink, (target ?? FeedReading.browserTarget(item)) == .post,
           ["http", "https"].contains(post.scheme?.lowercased() ?? "") {
            openURL(post)
            notice = "Opened the post in your browser."
            return
        }
        guard let link = item.link, ["http", "https"].contains(link.scheme?.lowercased() ?? "") else {
            notice = "This item has no web address to open."
            return
        }
        openURL(link)
        notice = "Opened in your browser."
    }

    /// Focus only (F): nothing happens when the item has no text to read calmly.
    public func focus(_ item: SocialItem) {
        guard let focusReader else { return }
        note(.focused, item)
        markSeenLocally(item.id)
        if !focusReader(item) { notice = "Nothing to read in Focus for this one; Open in browser shows the page." }
    }

    /// The quiet line after Read later: "Saved to Reading list", "Already saved".
    public func saved(laterNotice: String) { notice = laterNotice }

    public func save(_ item: SocialItem) {
        guard let url = saveMarkdown(item) else { return }
        note(.saved, item)
        if let i = items.firstIndex(where: { $0.id == item.id }) { items[i].saved = true }
        markSaved?(item.id)
        notice = "Saved \(url.lastPathComponent). It stays in Feeds."
    }

    /// Mute the item's creator or its site everywhere in Out there.
    public func mute(_ kind: FeedMutes.Kind, of item: SocialItem) {
        if let taught, kind != .keyword {
            // Never · this writer (or site), as a rule: out of Feeds' picks, still found by search. Undo on the bar.
            let target: RuleTarget? = kind == .creator ? RuleTarget(.author, key: item.creator, label: item.creator)
                : item.siteHost.map { RuleTarget(.source, key: "site:" + $0, label: $0) }
            guard let target else { return }
            taught.give(.never, on: item.ruleSubject(), anchor: barAnchor(item), group: [target])
            return
        }
        if kind != .keyword { note(.muted, item) }
        switch kind {
        case .creator:
            muteBy?(.creator, item.creator)
            items.removeAll { $0.creator.caseInsensitiveCompare(item.creator) == .orderedSame }
            notice = "Muted \(item.creator). Undo it in Settings → Feeds & Podcasts."
        case .domain:
            guard let host = item.siteHost else { return }
            muteBy?(.domain, host)
            items.removeAll { $0.siteHost == host }
            notice = "Muted \(host). Undo it in Settings → Feeds & Podcasts."
        case .keyword: return
        }
        insights.itemsChanged(items)
        keepReaderFilled()
    }

    /// Today's picks for the Brief: at most one per creator.
    public var briefPicks: [SocialItem] { OutThereFilter.briefPicks(items, now: now()) }

    /// Unsubscribes from the item's feed (RSS, YouTube channel, podcast, etc.) and removes its items from Feeds.
    public func unsubscribe(from item: SocialItem) {
        guard let unsubscribeFeed, item.feedID > 0 else { return }
        if let refusal = unsubscribeFeed(item.feedID) {
            notice = refusal
            return
        }
        items.removeAll { $0.feedID == item.feedID }
        insights.itemsChanged(items)
        rebuild()
        keepReaderFilled()
        itemsChanged?()
        notice = "Unsubscribed from \(item.sourceTitle)."
    }

    public func muteFeed(of item: SocialItem) {
        if let taught, let source = item.ruleSubject().targets.first(where: { $0.kind == .source }) {
            taught.give(.never, on: item.ruleSubject(), anchor: barAnchor(item), group: [source])
            return
        }
        note(.muted, item)
        mute?(item.feedID)
        items.removeAll { $0.feedID == item.feedID }
        insights.itemsChanged(items)
        notice = "Muted \(item.creator). Unmute it in Settings → Feeds & Podcasts."
        keepReaderFilled()
    }

    /// Opens or closes a group, a tier's "Show N more", a run or Held back. In Quiet, groups open for this Quiet only.
    public func toggle(_ key: String) {
        if quiet, !key.hasPrefix(FeedRanking.organizedPrefix), rows.contains(where: { $0.id == "g:" + key }) {
            if quietOpen.contains(key) { quietOpen.remove(key) } else { quietOpen.insert(key) }
            rebuild()
            return
        }
        if expanded.contains(key) { expanded.remove(key) } else { expanded.insert(key) }
    }

    public func setGrouping(_ g: FeedGrouping) { grouping = g }
    public func toggleQuiet() { quiet.toggle() }

    // MARK: Folding sections (3 December 2026)

    public func isFolded(_ s: FeedSection) -> Bool {
        guard s.foldable else { return false }
        if quiet, s == .more, !insights.filter.isActive { return true }
        return s == .held ? !expanded.contains("held") : foldedSections.contains(s)
    }

    /// A click on a section's header folds or unfolds it; ⌥-click takes every section to the state this one goes to.
    public func toggleFold(_ s: FeedSection, all: Bool = false) {
        guard s.foldable else { return }
        setFold(all ? FeedSection.allCases.filter(\.foldable) : [s], !isFolded(s))
    }

    /// Folds or unfolds sections. The selection never disappears with its section: folding the one that holds it selects
    /// its header (the reader keeps its item); unfolding from the header goes back to the open item, or the first row.
    public func setFold(_ sections: [FeedSection], _ fold: Bool) {
        let holder = selectedID.flatMap(section(holding:))
        // Opening the rest while Quiet folds it away leaves Quiet.
        if !fold, quiet, sections.contains(.more) { quiet = false }
        var f = foldedSections, open = expanded
        for s in sections where s.foldable {
            if s == .held {
                if fold { open.remove("held") } else { open.insert("held") }
            } else if fold { f.insert(s) } else { f.remove(s) }
        }
        if open != expanded { expanded = open }
        if f != foldedSections { foldedSections = f }
        defer { foldRevision += 1 }
        guard let holder, sections.contains(holder) else { return }
        let header = "h:" + holder.rawValue
        if fold {
            if rows.contains(where: { $0.id == header }), selectedID != header { select(header) }
        } else if selectedID == header {
            select(firstRow(in: holder) ?? header)
        }
    }

    /// ⌘← folds, ⌘→ unfolds the section holding the selection (or the open item). False when there is none.
    @discardableResult
    public func foldCurrentSection(_ fold: Bool) -> Bool {
        let id = selectedID ?? openID.map { "i:\($0)" }
        guard let s = id.flatMap(section(holding:)), s.foldable else { return false }
        if isFolded(s) != fold { setFold([s], fold) }
        return true
    }

    /// The section a row sits in: the nearest header above it (a header is its own).
    func section(holding rowID: String) -> FeedSection? {
        guard let at = rows.firstIndex(where: { $0.id == rowID }) else { return nil }
        return rows[...at].last(where: { $0.section != nil })?.section
    }

    /// After unfolding: the open item when it is in this section, else the section's first selectable row.
    private func firstRow(in s: FeedSection) -> String? {
        if let id = openID, section(holding: "i:\(id)") == s { return "i:\(id)" }
        guard let at = rows.firstIndex(where: { $0.id == "h:" + s.rawValue }) else { return nil }
        return rows[(at + 1)...].prefix { $0.section == nil }.first(where: \.isSelectable)?.id
    }

    // MARK: Remembered choices

    static let groupingKey = "counterphase.feeds.groupBy"
    static let expandedKey = "counterphase.feeds.openGroups"
    static let quietKey = "counterphase.feeds.quiet"
    static let foldedKey = "counterphase.feeds.foldedSections"

    /// Only groups and Held back are remembered; a tier's "Show more" and runs are for the session.
    static func remembered(_ key: String) -> Bool {
        key == "held" || key == "digest" || key.hasPrefix(FeedRanking.organizedPrefix) || FeedGrouping.allCases.contains { key.hasPrefix($0.rawValue + ":") }
    }

    /// Session-only tier and per-source expansions cleared when Calmness changes so switching to Calm collapses at once.
    static func isCalmnessResetKey(_ key: String) -> Bool {
        key == "tier:favourites" || key == "tier:forYou" || key.hasPrefix("run:") || key.hasPrefix("busy:")
    }

    private var restoring = false

    private func restoreList() {
        guard let store = listStore else { return }
        restoring = true
        defer { restoring = false; rebuild() }
        if let g = store.string(forKey: Self.groupingKey).flatMap(FeedGrouping.init(rawValue:)) { grouping = g }
        if let open = store.stringArray(forKey: Self.expandedKey) { expanded = Set(open).union(expanded.filter { !Self.remembered($0) }) }
        quiet = store.bool(forKey: Self.quietKey)
        foldedSections = Set((store.stringArray(forKey: Self.foldedKey) ?? []).compactMap(FeedSection.init(rawValue:)).filter { $0.foldable && $0 != .held })
        hiddenCategories = FeedCategorySettings.hidden(store)
        organization = FeedOrganizationMode.load(forKey: FeedOrganizationMode.feedsKey, defaults: store)
        calmness = FeedCalmness.load(forKey: FeedCalmness.feedsKey, defaults: store)
        category = store.string(forKey: FeedCategorySettings.filterKey).flatMap(FeedCategory.init(rawValue:))
            .flatMap { hiddenCategories.contains($0) ? nil : $0 } ?? .all
    }

    private func saveList() {
        guard let store = listStore, !restoring else { return }
        store.set(grouping.rawValue, forKey: Self.groupingKey)
        store.set(expanded.filter(Self.remembered).sorted().suffix(200).map { $0 }, forKey: Self.expandedKey)
        store.set(quiet, forKey: Self.quietKey)
        store.set(foldedSections.map(\.rawValue).sorted(), forKey: Self.foldedKey)
        store.set(category.rawValue, forKey: FeedCategorySettings.filterKey)
        FeedOrganizationMode.save(organization, forKey: FeedOrganizationMode.feedsKey, defaults: store)
        FeedCalmness.save(calmness, forKey: FeedCalmness.feedsKey, defaults: store)
    }

    /// Settings (or another window) changed the calmness or the organisation: take it up. Nothing changes otherwise.
    public func reloadListModes() {
        guard let store = listStore else { return }
        let org = FeedOrganizationMode.load(forKey: FeedOrganizationMode.feedsKey, defaults: store)
        let calm = FeedCalmness.load(forKey: FeedCalmness.feedsKey, defaults: store)
        if org != organization { organization = org }
        if calm != calmness { calmness = calm }
    }

    /// Marked seen from elsewhere (dismissed on the Brief): stored, and no longer new here. Its place is not kept.
    public func setSeen(_ id: Int64) {
        if let i = items.firstIndex(where: { $0.id == id }), !items[i].seen { items[i].seen = true }
        markSeen?(id)
    }

    /// Undo of a clear on the Brief: these are new again, here and in the store.
    public func setUnseen(_ ids: [Int64]) {
        for id in ids {
            if let i = items.firstIndex(where: { $0.id == id }), items[i].seen { items[i].seen = false }
            markUnseen?(id)
        }
    }

    private func markSeenLocally(_ id: Int64) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { markSeen?(id); return }
        if !items[i].seen {
            keptNew.insert(id)          // keeps its place until the next refresh
            items[i].seen = true
        }
        markSeen?(id)
    }

    // MARK: Favourites

    public enum FavouriteKind: Sendable { case source, author }

    public func isFavourite(_ kind: FavouriteKind, _ item: SocialItem) -> Bool {
        kind == .source ? favourites.isSource(item) : favourites.isAuthor(item)
    }

    /// Stars or unstars the item's source (its feed's name) or author. The list re-ranks at once; nothing reloads.
    public func toggleFavourite(_ kind: FavouriteKind, of item: SocialItem) {
        let name = kind == .source ? item.sourceTitle : item.creator
        guard !name.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        let on = !isFavourite(kind, item)
        if let taught, let target = item.starTarget(kind) {
            // The star is "More · this feed" (or writer), stored as the same rule; unstarring removes it.
            favourites.set(target.label, on)
            if !on {
                for r in rules where r.effect == .more && r.targets.count == 1
                    && FeedFavourites.fold(r.targets[0].label) == FeedFavourites.fold(target.label) { _ = taught.delete(r.id) }
                // A favourite shared with Mail goes off there too, as before.
                if storedFavourites.contains(where: { FeedFavourites.fold($0) == FeedFavourites.fold(name) }) {
                    storedFavourites.removeAll { FeedFavourites.fold($0) == FeedFavourites.fold(name) }
                    setFavourite?(name, name, false)
                }
            } else {
                taught.star(target, on: true)
            }
            notice = on ? "More · \(target.label): new items from it come first." : "\(target.label) is no longer a favourite."
            return
        }
        if on { note(.starred, item) }
        favourites.set(name, on)
        setFavourite?(name, name, on)
        notice = on ? "\(name) is a favourite: new items from it come first." : "\(name) is no longer a favourite."
    }

    // MARK: Archive

    /// E: the item leaves at once (the next one is selected); Undo on the toast brings it back.
    public func archive(_ item: SocialItem) { archive(ids: [item.id], label: nil) }

    /// Archive all on a section or group: asks first. The ids are fixed now.
    public func beginArchiveAll(_ rowID: String) {
        guard let row = rows.first(where: { $0.id == rowID }) else { return }
        switch row.kind {
        case .section(let s, let ids) where !ids.isEmpty: bulkConfirm = FeedBulkRequest(rowID: rowID, label: s.title, ids: ids)
        case .group(let g) where !g.ids.isEmpty: bulkConfirm = FeedBulkRequest(rowID: rowID, label: g.label, ids: g.ids)
        default: break
        }
    }

    public func cancelArchiveAll() { bulkConfirm = nil }

    public func confirmArchiveAll() {
        guard let request = bulkConfirm else { return }
        bulkConfirm = nil
        archive(ids: request.ids, label: request.label)
    }

    /// Read later from Feeds (3 December 2026, Marc: "emails or feed items should be removed from the list"): the item
    /// leaves Feeds at once, stored as archived so it stays out, and the next one is selected. No "not for me" signal:
    /// saving says the opposite. The Reading list keeps its own copy. Undo (the toast or Z) brings it back and calls
    /// `undo`, which takes the save back.
    public func setAside(_ item: SocialItem, notice text: String, undo: @escaping @MainActor () -> String) {
        archive(ids: [item.id], label: nil, aside: text)
        if lastArchived.contains(where: { $0.id == item.id }) { asideUndo = undo }
    }

    /// An Omnibar card's Archive: exactly these items still in Feeds, archived in one batch with a non-nil label so
    /// the ranker records `.cleared` (never `.archivedQuickly`). Z or the receipt's Undo brings them back, once.
    func archiveFromPlan(_ targets: [SocialItem], label: String?) -> OmnibarExecution {
        let fixed = Set(targets.prefix(OmnibarActionCatalog.mailCap).map(\.id))
        let live = items.filter { fixed.contains($0.id) }
        guard !live.isEmpty else { return OmnibarExecution(line: "Nothing left to archive there", ok: false) }
        let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines)
        let batchLabel = (trimmed?.isEmpty == false ? trimmed! : nil) ?? OmnibarCardCopy.feedSource(live) ?? "Feeds"
        archive(ids: live.map(\.id), label: batchLabel)
        let batchIDs = Set(lastArchived.map(\.id))
        let serial = archiveSerial
        let line = bulkNotice?.text ?? "Archived \(live.count) \(live.count == 1 ? "item" : "items") in \(batchLabel)"
        return OmnibarExecution(line: line, ok: true) { [weak self] in
            guard let self, !batchIDs.isEmpty, self.archiveSerial == serial,
                  Set(self.lastArchived.map(\.id)) == batchIDs else {
                return OmnibarCardCopy.tooLateToUndo(in: .feeds)
            }
            self.undoArchive()
            return self.bulkNotice?.text ?? "Undone"
        }
    }

    /// An Omnibar card's Read later: saves every still-live item to the Reading list (`save` returns how to take that
    /// save back), then takes them all out of Feeds in one batch with one receipt and one undo that reverses every save.
    func readLaterFromPlan(_ targets: [SocialItem], save: @MainActor (SocialItem) -> (@MainActor () -> Void)?) -> OmnibarExecution {
        let fixed = Set(targets.prefix(OmnibarActionCatalog.mailCap).map(\.id))
        let live = items.filter { fixed.contains($0.id) }
        var saved: [SocialItem] = []
        var takeBack: [@MainActor () -> Void] = []
        for item in live {
            guard let undo = save(item) else { continue }
            saved.append(item)
            takeBack.append(undo)
        }
        guard !saved.isEmpty else { return OmnibarExecution(line: "Could not save them to the Reading list.", ok: false) }
        let line = OmnibarCardCopy.savedFeedLine(saved.count)
        let undoSaves: @MainActor () -> String = {
            for u in takeBack { u() }
            return OmnibarCardCopy.savedFeedBackLine(saved.count)
        }
        archive(ids: saved.map(\.id), label: nil, aside: line)
        let batchIDs = Set(lastArchived.map(\.id))
        let serial = archiveSerial
        if !batchIDs.isEmpty { asideUndo = undoSaves }
        return OmnibarExecution(line: line, ok: true) { [weak self] in
            guard let self, !batchIDs.isEmpty, self.archiveSerial == serial,
                  Set(self.lastArchived.map(\.id)) == batchIDs else {
                return OmnibarCardCopy.tooLateToUndo(in: .feeds)
            }
            self.undoArchive()
            return self.bulkNotice?.text ?? "Undone"
        }
    }

    private func archive(ids: [Int64], label: String?, aside: String? = nil) {
        asideUndo = nil
        let fixed = Set(ids)
        let leaving = items.filter { fixed.contains($0.id) }
        guard !leaving.isEmpty else { notice = aside ?? "Nothing left to archive there"; return }
        // The row after the selection, so the next item takes its place.
        let next = selectedID.flatMap { sel in nextSelectable(after: sel, skipping: fixed) }
        let wasOpen = openID.map(fixed.contains) ?? false
        lastDragUndo = nil
        archiveSerial += 1
        lastArchived = leaving
        // Archived without being opened says "not for me"; an Archive all only clears a section, so it counts little.
        // Quickly (7 December 2026) counts more: straight from its row, or within 5 seconds of coming up in the reader.
        let at = now()
        for i in leaving where aside == nil && !i.seen && !keptNew.contains(i.id) && !noted.contains("opened:\(i.id)") {
            let looked = visit.map { $0.item.id == i.id && $0.clock.elapsed(at: at) >= ReadingTime.bounce } ?? false
            note(label != nil ? .cleared : looked ? .archivedUnopened : .archivedQuickly, i)
        }
        items.removeAll { fixed.contains($0.id) }
        insights.itemsChanged(items)
        archive?(leaving.map(\.id), true)
        if let next { select(next) } else if wasOpen { openID = nil; selectedID = nil; keepReaderFilled() }
        if wasOpen { reading = false }
        let n = leaving.count
        showNotice(aside ?? label.map { "Archived \(n) \(n == 1 ? "item" : "items") in \($0)" } ?? "Archived", canUndo: true)
    }

    // MARK: Thumbs down (7 December 2026)

    /// Items a thumbs down took off the list, until Undo or the next bar's change; by id.
    @ObservationIgnored private var thumbedAway: [Int64: SocialItem] = [:]

    /// The item id behind a feedback bar's anchor ("feed:12", "feedreader:12"); nil for a group row or the toolbar.
    static func itemID(anchor: String) -> Int64? {
        for prefix in ["feedreader:", "feed:"] where anchor.hasPrefix(prefix) { return Int64(anchor.dropFirst(prefix.count)) }
        return nil
    }

    /// Less or Never on an item (owner, 7 December 2026: "the article is still there"): it leaves Feeds at once, stored
    /// as archived so it stays out (and off the Brief), and the next item is selected and opened. No "not for me" signal
    /// is written: the rule says that. True when it left; the bar then shows in the dock (FeedbackLeftDock).
    @discardableResult
    public func leaveOnThumbsDown(anchor: String) -> Bool {
        guard let id = Self.itemID(anchor: anchor), let item = items.first(where: { $0.id == id }) else { return false }
        let next = selectedID.flatMap { sel in nextSelectable(after: sel, skipping: [id]) }
        let wasOpen = openID == id
        lastArchived = []          // ⌘Z now takes the thumbs down back, not an older archive
        lastDragUndo = nil
        asideUndo = nil
        thumbedAway[id] = item
        items.removeAll { $0.id == id }
        insights.itemsChanged(items)
        archive?([id], true)
        if wasOpen || selectedItemID == id {
            if let next, next.hasPrefix("i:") { select(next) }
            if openID == id { keepReaderFilled() }      // the next item behind a group, or nothing
        }
        return true
    }

    /// Undo of a thumbs down: the item is back in Feeds (and the store), selected and open again.
    public func returnAfterThumbsDown(anchor: String) {
        guard let id = Self.itemID(anchor: anchor), let item = thumbedAway.removeValue(forKey: id) else { return }
        if !items.contains(where: { $0.id == id }) { items.append(item) }
        insights.itemsChanged(items)
        archive?([id], false)
        select("i:\(id)")
    }

    /// Undo on the toast (or Z): exactly the items of the last archive come back where they were.
    public func undoArchive() {
        guard !lastArchived.isEmpty else { return }
        let back = lastArchived
        lastArchived = []
        let have = Set(items.map(\.id))
        items += back.filter { !have.contains($0.id) }
        insights.itemsChanged(items)
        archive?(back.map(\.id), false)
        if back.count == 1 { select("i:\(back[0].id)") }
        if let takeBack = asideUndo {
            asideUndo = nil
            showNotice(takeBack(), canUndo: false)
            return
        }
        showNotice(back.count == 1 ? "Back in Feeds" : "All \(back.count) back in Feeds", canUndo: false)
    }

    // MARK: Drag-sort undo helpers

    @discardableResult
    func insertKeptNew(_ id: Int64) -> Bool { keptNew.insert(id).inserted }

    func removeStoredFavourites(matching item: SocialItem) -> [String] {
        var removed: [String] = []
        let targets = [item.sourceTitle, item.creator].map(FeedFavourites.fold).filter { !$0.isEmpty }
        guard !targets.isEmpty else { return [] }
        storedFavourites.removeAll { name in
            let hit = targets.contains(FeedFavourites.fold(name))
            if hit {
                removed.append(name)
                setFavourite?(name, name, false)
            }
            return hit
        }
        if !removed.isEmpty { mergeFavourites() }
        return removed
    }

    func recordDragUndo(_ undo: FeedDragUndo) {
        lastArchived = []
        lastDragUndo = undo
    }

    func presentDragNotice(_ text: String, canUndo: Bool) {
        showNotice(text, canUndo: canUndo)
    }

    /// Undoes the last drag-sort move or archive (called by the toast's Undo button, Z, and ⌘Z).
    public func undoLast() {
        if lastDragUndo != nil { undoDragSort(); return }
        if !lastArchived.isEmpty { undoArchive(); return }
        if let taught, taught.canUndo { taught.undo() }
    }

    /// Reverts the last Feeds drag-sort move, restoring both the teaching rule(s) and favourites/section state.
    public func undoDragSort() {
        guard let u = lastDragUndo else { return }
        lastDragUndo = nil
        restoreDragSortLocalState(u)
        if !u.batches.isEmpty, let taught {
            taught.undo(batches: u.batches, destination: .feeds)
            setRules(taught.rules)
        } else {
            rebuild()
        }
        showNotice("Undone.", canUndo: false)
    }

    /// Called when FeedbackCenter undoes batches directly (e.g. from Settings or ⌘Z elsewhere).
    public func clearDragSortUndo(for batches: [String]) {
        guard let u = lastDragUndo, !Set(u.batches).isDisjoint(with: batches) else { return }
        lastDragUndo = nil
        restoreDragSortLocalState(u)
        if let taught { setRules(taught.rules) } else { rebuild() }
        showNotice("Undone.", canUndo: false)
    }

    private func restoreDragSortLocalState(_ u: FeedDragUndo) {
        for id in u.addedKeptNew { keptNew.remove(id) }
        if !u.removedStoredFavourites.isEmpty {
            for name in u.removedStoredFavourites {
                if !storedFavourites.contains(where: { FeedFavourites.fold($0) == FeedFavourites.fold(name) }) {
                    storedFavourites.append(name)
                }
                favourites.set(name, true)
                setFavourite?(name, name, true)
            }
        }
        if !u.addedStoredFavourites.isEmpty {
            for name in u.addedStoredFavourites {
                favourites.set(name, false)
                setFavourite?(name, name, false)
            }
        }
        if taught != nil { mergeFavourites() }
    }

    public func dismissNotice() { bulkNotice = nil; noticeTimer?.cancel() }

    private func showNotice(_ text: String, canUndo: Bool) {
        let serial = (bulkNotice?.serial ?? 0) + 1
        bulkNotice = HeldBulkNotice(text: text, tone: .done, canUndo: canUndo, serial: serial)
        notice = text + (canUndo ? " · Z to undo" : "")
        noticeTimer?.cancel()
        let wait = noticeSeconds
        noticeTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self, self.bulkNotice?.serial == serial else { return }
            self.bulkNotice = nil
        }
    }

    private func nextSelectable(after id: String, skipping: Set<Int64>) -> String? {
        let list = rows.filter { row in row.isSelectable && !(row.item.map { skipping.contains($0.id) } ?? false) }
        guard let at = rows.firstIndex(where: { $0.id == id }) else { return list.first?.id }
        let after = rows[(at + 1)...].first { row in row.item != nil && !skipping.contains(row.item!.id) }
        let before = rows[..<at].last { row in row.item != nil && !skipping.contains(row.item!.id) }
        return (after ?? before)?.id
    }

    // MARK: Learning (model-ranked feeds)

    /// Notes what the reader did with an item: kept in the store, and folded into the weights. Explicit choices (thumbs,
    /// a star, a mute) re-rank the list at once; passive ones (opened, read, saved…) count once a session and wait for
    /// the next refresh, so the list never moves under you.
    public func note(_ kind: FeedSignalKind, _ item: SocialItem) {
        if !kind.isExplicit, !noted.insert("\(kind.rawValue):\(item.id)").inserted { return }
        let signal = item.signal(kind, at: now())
        signalLog.append(signal)
        recordSignals?([signal])
        guard kind.isExplicit else { return }
        if kind == .disliked || kind == .muted { avoided = FeedExploration.avoided(signalLog) }
        learning = FeedLearning.aggregate(learnable(signalLog), now: now())
        rebuild()
    }

    // MARK: Something new now and then (4 December 2026)

    /// Exploration for this build: the day, what was turned away, today's earlier picks. Nil when switched off in
    /// Settings → Feeds.
    private func exploreOptions(_ now: Date) -> FeedExploreOptions? {
        guard FeedLearningSettings.explores(defaults) else { return nil }
        let day = FeedExploration.day(now)
        return FeedExploreOptions(day: day, avoid: avoided, keep: explorePicks.day == day ? explorePicks.ids : [])
    }

    private func keepExplorePicks(_ rows: [FeedRow], _ explore: FeedExploreOptions?) {
        guard let explore else { return }
        let picked = rows.compactMap { $0.context?.newToYou == true ? $0.item?.id : nil }
        guard !picked.isEmpty else { return }
        if explorePicks.day != explore.day { explorePicks = (explore.day, []) }
        explorePicks.ids.formUnion(picked)
    }

    // MARK: Reading time (4 December 2026)

    /// The reader came on screen in the key window, or left it (the window lost key status, the app was hidden, another
    /// tab took its place): the open item's reading time runs or pauses.
    public func setReaderActive(_ on: Bool) {
        guard on != readerActive else { return }
        readerActive = on
        if on { visit?.clock.resume(at: now()) } else { visit?.clock.pause(at: now()) }
    }

    /// The reader scrolled to the end of this item: a read deeply, once it has been read for a few seconds.
    public func readerReachedEnd(_ id: Int64) {
        if visit?.item.id == id { visit?.clock.reachedEnd = true }
    }

    /// The open item's reading time so far (tests and the reader's accessibility).
    public var readingSeconds: TimeInterval { visit?.clock.elapsed(at: now()) ?? 0 }

    /// The reader's thumbs: "More like this" or "Less like this". The list re-ranks at once.
    public func like(_ item: SocialItem, _ up: Bool, reader: Bool = true) {
        if let taught {
            // On a source that posts a lot, the thumb is also the first example the within-source judge sees.
            if learning.isBusy(item.sourceName) { keepExample(up ? .moreLikeThis : .lessLikeThis, item) }
            taught.give(up ? .more : .less, on: item.ruleSubject(), anchor: barAnchor(item, reader: reader))
            return
        }
        guard thumb(item) != up else { notice = "Already noted."; return }
        note(up ? .liked : .disliked, item)
        notice = up ? "Noted: more like this, from \(item.sourceName) and on \(item.signalTopics.first ?? "this")."
            : "Noted: less like this. Reset it in Settings → Feeds & Podcasts."
    }

    /// A thumb on a busy source's post, kept as an example only: it weighs nothing (thumbs are rules) and moves nothing.
    private func keepExample(_ kind: FeedSignalKind, _ item: SocialItem) {
        let signal = item.signal(kind, at: now())
        signalLog.append(signal)
        recordSignals?([signal])
    }

    /// The signals of the last 180 days as read at the last refresh, plus this session's (the within-source judge's
    /// examples come from them).
    public var signals: [FeedSignal] { signalLog }

    /// The last thumb given to this item: true up, false down, nil none.
    /// Never on this item (⇧−).
    public func never(_ item: SocialItem, reader: Bool = true) {
        taught?.give(.never, on: item.ruleSubject(), anchor: barAnchor(item, reader: reader))
    }

    /// Where the bar shows: under the reader's reason, or under the row.
    public func barAnchor(_ item: SocialItem, reader: Bool = true) -> String { (reader ? "feedreader:" : "feed:") + String(item.id) }

    /// Thumbs are rules now: the learned weights come from what you do with items, not from thumbs.
    func learnable(_ signals: [FeedSignal]) -> [FeedSignal] {
        taught == nil ? signals : signals.filter { $0.kind != .liked && $0.kind != .disliked && $0.kind != .muted }
    }

    public func thumb(_ item: SocialItem) -> Bool? {
        if taught != nil {
            guard let mark = items.first(where: { $0.id == item.id })?.taught ?? rows.first(where: { $0.item?.id == item.id })?.item?.taught
            else { return nil }
            return mark.effect == .more ? true : false
        }
        _ = learning     // re-read when a thumb changes the weights
        guard let last = signalLog.last(where: { $0.itemID == item.id && ($0.kind == .liked || $0.kind == .disliked) }) else { return nil }
        return last.kind == .liked
    }

    /// Summarised, shared or handed over from anywhere (the shell passes the item's knowledge key, "feed:<feed>:<item>").
    public func noteUse(key: String, _ kind: FeedSignalKind) {
        let parts = key.split(separator: ":")
        guard parts.count == 3, parts[0] == "feed", let id = Int64(parts[2]), let item = items.first(where: { $0.id == id }) else { return }
        note(kind, item)
    }

    /// The model is scoring (the runtime says when it starts and stops).
    public func setRanking(_ on: Bool) { ranking = on }

    /// The rank For you uses (model score, learned weight, lift); the Brief's "From your feeds" can pick by it.
    public func rank(_ item: SocialItem) -> Double { FeedRanking.rank(item, learning: learning) }

    /// For you's items, best first, uncapped: fresh, unstarred picks (search and topic filters ignored).
    public var forYouRanked: [SocialItem] {
        let now = now()
        return items.filter { FeedRanking.section($0, favourites: favourites, now: now, learning: learning) == .forYou }
            .sorted(by: FeedRanking.byPick(learning))
    }

    /// The item that just left the reader: its reading time becomes one signal (`ReadingTime`), then the next item's
    /// clock starts (running only while the reader is on screen in the key window).
    private func dwell(from old: Int64?) {
        let at = now()
        if var v = visit, v.item.id == old {
            v.clock.pause(at: at)
            if let kind = ReadingTime.signal(seconds: v.clock.elapsed(at: at), reachedEnd: v.clock.reachedEnd, fromForYou: v.fromForYou) {
                note(kind, v.item)
            }
        }
        visit = nil
        guard let id = openID, let item = items.first(where: { $0.id == id }) else { return }
        let fromForYou = !autoOpening && rows.first { $0.item?.id == id }?.context?.section == .forYou
        var next = FeedVisit(item: item, fromForYou: fromForYou)
        if readerActive { next.clock.resume(at: at) }
        visit = next
    }

    /// Items For you showed are noted once; a day later, still unopened, the store counts them as skipped.
    private func noteShown(_ rows: [FeedRow]) {
        guard recordSignals != nil else { return }
        let fresh = rows.compactMap { row -> SocialItem? in
            guard case .item(let i, let c) = row.kind, c.section == .forYou else { return nil }
            return noted.insert("shown:\(i.id)").inserted ? i : nil
        }
        guard !fresh.isEmpty else { return }
        let at = now()
        recordSignals?(fresh.map { $0.signal(.shown, at: at) })
    }

    // MARK: Gists on screen

    /// A row came on screen: its gist is asked for if it has none (batched, one model call per item, in order).
    /// Deferred when Low Power Mode, high thermal state, or low battery pauses background model work (P4).
    public func wantGist(_ item: SocialItem) {
        guard MLXGate.allowsBackgroundWork, gists != nil, item.gist.isEmpty, !item.gistTried, !item.summaryOff, item.aiBlocked == nil,
              item.source != .grokResearch, gistAsked.insert(item.id).inserted else { return }
        gistQueue.append(item.id)
        guard !gistRunning else { return }
        gistRunning = true
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))      // rows that appear together go as one batch
            await self?.drainGists()
        }
    }

    private func drainGists() async {
        while !gistQueue.isEmpty, let gists {
            guard MLXGate.allowsBackgroundWork else {
                gistAsked.subtract(gistQueue)
                gistQueue.removeAll()
                break
            }
            let ids = Set(gistQueue.prefix(6))
            gistQueue.removeAll { ids.contains($0) }
            let batch = items.filter { ids.contains($0.id) }
            summarising.formUnion(ids)
            let out = await gists(batch)
            summarising.subtract(ids)
            guard !out.isEmpty else { continue }
            var list = items
            for n in list.indices { if let g = out[list[n].id] { list[n].gist = g; list[n].gistTried = true } }
            items = list
        }
        gistRunning = false
    }

    static func savePanel(_ item: SocialItem) -> URL? {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
        panel.nameFieldStringValue = item.markdownFileName
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        do { try item.markdown().write(to: url, atomically: true, encoding: .utf8); return url } catch { return nil }
    }

    // MARK: Search

    public func beginSearch() { searchFocusRequest += 1; omni.focus() }

    public func setSearch(_ text: String) {
        searchText = text
        if omni.text != text, !assistant.awaitingReply { omni.set(text) }
    }

    public func endSearch() {
        searchText = ""
        if !assistant.awaitingReply { omni.set("") }
    }

    // MARK: Keys

    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        let list = rows.filter(\.isSelectable)
        switch key {
        case .down, .char("j"): move(1, list)
        case .up, .char("k"): move(-1, list)
        case .enter:
            guard let row = list.first(where: { $0.id == selectedID }) else { return true }
            if let s = row.section { setFold([s], false) }      // a folded header opens
            else if let key = Self.foldKey(row) { toggle(key) } else if let i = row.item {
                if layout == .single && !reading { reading = true } else { read(i) }
            }
        case .char("o"): if let i = selected { read(i) }
        case .char("w"): if let i = current { openInBrowser(i) }
        case .char("f"): if let i = current { focus(i) }
        case .char("e"), .char("E"): if let i = current { archive(i) }
        case .char("z"), .char("Z"): undoLast()
        case .char("*"): if let i = current { toggleFavourite(.source, of: i) }
        case .char("t"): teach?(current)
        case .char("+"), .char("="): if let i = current { like(i, true, reader: reading || layout != .single) }
        case .char("-"): if let i = current { like(i, false, reader: reading || layout != .single) }
        case .char("_"): if let i = current { never(i, reader: reading || layout != .single) }
        case .char("/"): beginSearch()
        case .char("b"), .char("B"): if let i = selected { save(i) }       // S summarises (the shell's key)
        case .char("q"), .char("Q"): if let i = current { saveForLater?(i) }   // Reading list
        case .char("M"): if let i = selected { muteFeed(of: i) }            // ⇧M mutes, as everywhere
        // R means write back everywhere (7 December 2026): refresh is ⌘R only (SocialTab's hidden button).
        case .escape:
            if bulkConfirm != nil { bulkConfirm = nil } else if linkPage != nil { linkPage = nil } else if reading { reading = false }
            else if insights.chatShowing { insights.closeChat() }
            else if isSearching { endSearch() } else { selectedID = nil }
        default: return false
        }
        return true
    }

    /// The key a fold line or group row opens and closes.
    static func foldKey(_ row: FeedRow) -> String? {
        switch row.kind {
        case .more(let key, _, _), .run(let key, _, _), .busy(let key, _, _, _, _): key
        case .group(let g): g.key
        default: nil
        }
    }

    /// The item keys act on: the selection, else the one in the reader.
    public var current: SocialItem? { selected ?? openItem }

    private func move(_ d: Int, _ list: [FeedRow]) {
        guard !list.isEmpty else { return }
        let i = list.firstIndex { $0.id == selectedID }.map { min(max($0 + d, 0), list.count - 1) } ?? 0
        select(list[i].id)
    }

    var status: String {
        if let notice { return notice }
        if feedCount == 0 { return "No feeds yet · Settings → Feeds & Podcasts" }
        let now = now()
        let new = items.filter { FeedRanking.isNew($0, now: now) }.count
        let counts = "\(feedCount) feed\(feedCount == 1 ? "" : "s") · \(new) new"
        // With the runtime's schedule: "9 feeds · 3 new · Updated 2 min ago · next in 13 min".
        guard schedule.isKnown || isFetching else {
            let favs = items.filter { FeedRanking.section($0, favourites: favourites, now: now, learning: learning) == .favourites }.count
            return counts + (favs > 0 ? " · \(favs) from favourites" : "")
        }
        return counts + " · " + schedule.line(now: now, running: isFetching ? "Checking feeds…" : nil)
    }

    /// The status bar's hover: the schedule in plain words.
    var statusHelp: String { RefreshCopy.feeds }

    static let keyHints: [(String, String)] = FooterHints.feedsList

    // MARK: Fixtures

    public static func fixtures(now: Date = Date(timeIntervalSince1970: 1_780_000_000)) -> SocialModel {
        let h = { (x: Double) in now.addingTimeInterval(-x * 3600) }
        let items = [
            SocialItem(id: 1, feedID: 1, creator: "Ada Fernwood", title: "Why my tomatoes split this summer",
                       link: URL(string: "https://fernwood.example.org/tomatoes"), published: h(3),
                       text: "Irregular watering, not heat, was the cause.", kind: .blog,
                       gist: "Irregular watering, not the heatwave, made her tomatoes split; she now waters at dusk.",
                       why: "Touches on gardening, one of your interests"),
            SocialItem(id: 2, feedID: 2, creator: "Local History Channel", title: "The canal that never opened",
                       link: URL(string: "https://video.example.org/watch/canal"), published: h(9), text: "", kind: .video,
                       gist: "A 20-minute walk along the dry cut of a Victorian canal abandoned before it carried a boat.",
                       why: "New video from Local History Channel, a channel you follow"),
            SocialItem(id: 3, feedID: 3, creator: "@jo@social.example.net", title: "Seed swap at the library on Saturday, bring envelopes",
                       link: URL(string: "https://social.example.net/@jo/1"), published: h(20), text: "", kind: .post,
                       gist: "", why: "New post from Jo, an account you follow"),
            SocialItem(id: 4, feedID: 1, creator: "Ada Fernwood", title: "Notes from a wet allotment", link: nil, published: h(60),
                       text: "", kind: .blog, seen: true, gist: "Drainage trenches saved her beds after a week of rain.",
                       why: "Touches on gardening, one of your interests"),
            SocialItem(id: 5, feedID: 4, creator: "The Slow Letter", title: "Issue 41: on patience", link: nil, published: h(80), text: "",
                       kind: .blog, seen: true, gist: "", why: "New from The Slow Letter, a feed you follow"),
            SocialItem(id: 6, feedID: 4, creator: "The Slow Letter", title: "Issue 40: walking", link: nil, published: h(200), text: "",
                       kind: .blog, seen: true, why: "New from The Slow Letter, a feed you follow"),
            SocialItem(id: 7, feedID: 5, creator: "Garden Shop", title: "Spring bulbs: 30% off this week", link: nil, published: h(5), text: "",
                       kind: .blog, why: "Reads like an advert", commercial: true),
        ]
        var more: [SocialItem] = [
            SocialItem(id: 8, feedID: 6, creator: "longread.example.com", title: "A field guide to quiet software",
                       link: URL(string: "https://longread.example.com/quiet-software"), published: h(4), text: "", kind: .hackernews,
                       why: "On Hacker News with 412 points"),
            SocialItem(id: 9, feedID: 7, creator: "The Potting Shed", title: "Episode 88: compost myths", link: nil, published: h(7),
                       text: "", kind: .podcast, why: "New episode of The Potting Shed, a podcast you follow"),
            SocialItem(id: 10, feedID: 8, creator: "Weekly Allotment", title: "Seeds, sheds and a rainy week", link: nil, published: h(10),
                       text: "", kind: .newsletter, why: "From Weekly Allotment, a newsletter in your mail"),
            SocialItem(id: 11, feedID: 2, creator: "Local History Channel", title: "Milestones of the old turnpike",
                       link: URL(string: "https://video.example.org/watch/turnpike"), published: h(14), text: "", kind: .video,
                       why: "New video from Local History Channel, a channel you follow"),
            SocialItem(id: 12, feedID: 9, creator: "Daily Gadget", title: "Ten more chargers we tested", link: nil, published: h(30), text: "",
                       kind: .blog, why: "New from Daily Gadget, a feed you follow"),
        ]
        more[0].points = 412; more[0].alsoIn = 2; more[0].score = 3.9; more[0].digest = false
        more[1].digest = true; more[1].score = 1.2
        more[2].digest = true; more[2].score = 3.4; more[2].gist = "Leek rust is early this year; the issue suggests wider spacing."
        more[3].digest = true; more[3].score = 0.9; more[3].covered = nil
        more[4].overBudget = true
        var all = items + more
        all[0].score = 4.5; all[0].alsoIn = 1
        all[1].score = 1.8
        all[2].score = 1.1; all[2].covered = "Already covered: the link came in a newsletter"
        // Feeds like Mail: each source's name and site, a picture or two, one interest and one knowledge lift.
        let sources: [Int64: (String, String?)] = [1: ("Fernwood Notes", "fernwood.example.org"), 2: ("Local History Channel", "video.example.org"),
                                                   3: ("Jo", "social.example.net"), 4: ("The Slow Letter", nil), 5: ("Garden Shop", "shop.example.com"),
                                                   6: ("Hacker News", "longread.example.com"), 7: ("The Potting Shed", "pottingshed.example.net"),
                                                   8: ("Weekly Allotment", nil), 9: ("Daily Gadget", "gadget.example.com")]
        for n in all.indices {
            let s = sources[all[n].feedID]
            all[n].sourceTitle = s?.0 ?? all[n].creator
            all[n].iconHost = s?.1
        }
        all[0].image = URL(string: "https://fernwood.example.org/tomatoes.jpg")
        all[1].image = URL(string: "https://video.example.org/canal.jpg")
        // A YouTube video (made-up id) with its duration.
        all[1].link = URL(string: "https://www.youtube.com/watch?v=Fx7Canal0Q1")
        all[1].videoID = "Fx7Canal0Q1"
        all[1].duration = 1_214
        all[0].interest = "gardening"
        all[3].interest = "gardening"
        all[7].lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 21)
        all[7].gist = "An essay on software that stays out of the way; Rowan Vale's notes on calm tools are quoted throughout."
        all[8].label = "Gardening"; all[9].label = "Gardening"
        let m = SocialModel(items: all, feeds: 9, now: { now })
        m.favourites = FeedFavourites(["Local History Channel", "Ada Fernwood"])
        m.selectedID = "i:1"
        return m
    }
}

// MARK: - Gists through the summary pipeline

/// The summary model writes a gist for New and Recent items, through the same engine (fact check included) as mail.
/// Its cache table has a foreign key to `message`, which feed items are not, so the engine runs on a scratch database
/// and the usage rows are copied back to the store.
public enum ScratchSummaries {
    public static func database() throws -> DatabaseQueue {
        var c = Configuration()
        c.foreignKeysEnabled = false
        let q = try DatabaseQueue(configuration: c)
        try CounterphaseSchema.migrator.migrate(q)
        return q
    }

    /// Copies usage rows from the scratch database into the store, so cost shows as for mail.
    public static func copyUsage(from scratch: DatabaseQueue, to store: CounterphaseStore) {
        let from = UsageLedger(scratch)
        guard let rows = try? from.rows(), !rows.isEmpty else { return }
        try? UsageLedger(store.db).append(rows)
        _ = try? from.reset()
    }
}

public enum SocialGists {
    /// Gists for the given items (rows that came on screen), in order. Returns id → gist ("" when the model had none);
    /// items whose source restricts AI use are skipped.
    public static func write(store: CounterphaseStore, model: ConfiguredModel, context: ReaderContext, now: Date,
                             items: [SocialItem], owner: String? = nil, reader: LinkedArticleReader = .shared) async -> [Int64: String] {
        let feeds = FeedStore(store.db)
        guard let scratch = try? ScratchSummaries.database() else { return [:] }
        let engine = CounterphaseModels.SummaryEngine(model: model, database: scratch, context: context, now: { now })
        var out: [Int64: String] = [:]
        for i in items where i.aiBlocked == nil && !i.summaryOff && i.gist.isEmpty {
            if Task.isCancelled { break }
            // A link-only item: its article, read now (rows on screen come six at a time).
            let text = await gistText(i, store: store, reader: reader, fetch: true) ?? i.text
            let input = Self.input(i, text: text, owner: owner, sites: context.sites)
            guard let s = try? await engine.summarise(input, priority: .opened) else { continue }
            let gist = Self.accepted(s, input: input, owner: owner)
            try? feeds.setGist(i.id, gist: gist, model: model.route.model)
            out[i.id] = gist
        }
        ScratchSummaries.copyUsage(from: scratch, to: store)
        return out
    }

    /// Gists for up to `limit` New and Recent items without one. Returns how many were written.
    @discardableResult
    public static func write(store: CounterphaseStore, model: ConfiguredModel, context: ReaderContext, now: Date, limit: Int = 12,
                             owner: String? = nil, reader: LinkedArticleReader = .shared) async -> Int {
        let feeds = FeedStore(store.db)
        guard let items = try? feeds.outThere(context: context, now: now), let scratch = try? ScratchSummaries.database() else { return 0 }
        let engine = CounterphaseModels.SummaryEngine(model: model, database: scratch, context: context, now: { now })
        var n = 0
        var pages = LinkedArticleReader.backgroundBudget
        // Items whose source restricts AI use (Telegram, unless the reader allowed it) never reach the model.
        for i in items where !i.gistTried && !i.summaryOff && i.aiBlocked == nil && [.new, .digest, .recent].contains(SocialFeed.tier(i, now: now)) {
            if n >= limit { break }
            // A link-only item reads its article first; past this pass's page budget it waits (no gist from the stub).
            var text = i.text
            if let pointer = i.linked {
                let settled = await reader.isSettled(pointer.url)
                if !settled {
                    guard pages > 0 else { continue }
                    pages -= 1
                }
                text = await gistText(i, store: store, reader: reader, fetch: true) ?? i.text
            }
            let input = Self.input(i, text: text, owner: owner, sites: context.sites)
            guard let s = try? await engine.summarise(input, priority: .recent) else { continue }
            let gist = Self.accepted(s, input: input, owner: owner)
            try? feeds.setGist(i.id, gist: gist, model: model.route.model)
            n += 1
        }
        ScratchSummaries.copyUsage(from: scratch, to: store)
        return n
    }

    /// What the summary model sees of one item. When its author or feed is the owner (Settings → You → Your name), or
    /// the item or its feed is on one of Your sites, the Writer line says it is the reader's own, so the gist reads
    /// "Your post…" rather than naming them.
    static func input(_ i: SocialItem, text: String, owner: String?, sites: [String] = []) -> SummaryInput {
        var input = SummaryInput(messageID: i.id, fromName: i.creator, fromAddr: i.link?.host() ?? "", subject: i.title,
                                 ts: Int(i.published.timeIntervalSince1970), text: String(text.prefix(4000)))
        if isOwn(i, owner: owner, sites: sites) {
            let name = owner?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            input.writer = ReplyWriter(name: name, source: .displayName, isOwner: true)
        }
        return input
    }

    /// The item is the reader's own: its author or feed title carries their full name, or it (or its feed) is on one
    /// of Your sites.
    static func isOwn(_ i: SocialItem, owner: String?, sites: [String]) -> Bool {
        let name = owner?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !name.isEmpty, OwnContent.isOwner([i.creator, i.sourceTitle], owner: name) { return true }
        return OwnContent.isOwnSite([i.link?.absoluteString, i.feedURL].compactMap { $0 }, sites: sites)
    }

    /// The gist to store: "" for a fallback, or for one that fails the output checks (a stand-in for a person, or the
    /// reader's own post naming them in the third person).
    static func accepted(_ s: CounterphaseModels.MailSummary, input: SummaryInput, owner: String?) -> String {
        s.fallback ? "" : OutputChecks.accepted(s.summary, owner: owner, isOwner: input.writer?.isOwner == true)
    }

    /// A link-only item's text for its gist: the listing and the article, or the listing and "Only the link was
    /// available." Nil for an item with text of its own.
    static func gistText(_ i: SocialItem, store: CounterphaseStore, reader: LinkedArticleReader, fetch: Bool) async -> String? {
        guard i.linked != nil else { return nil }
        return await LinkedFeedItems.text(itemID: i.id, store: store, reader: reader, fetch: fetch)?.text
            ?? LinkedArticle.compose(i.linked!, article: nil)
    }
}

/// One item in the feed reader: the item as it was opened (so archiving it from the reader still counts its reading
/// time), its clock, and whether it was chosen from For you (only then is a quick bounce a signal).
struct FeedVisit {
    var item: SocialItem
    var clock = ReadingClock()
    var fromForYou: Bool
}
