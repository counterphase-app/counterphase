// The Reading list tab (3 December 2026): what the reader saved from Mail and Feeds to read, watch or listen to later.
// Not Mail's Later (a snooze): saving adds it here and, since 3 December 2026, takes it out of Mail or Feeds (Undo).
//
// Selecting an item shows it in full on the right, in the reader its source uses (3 December 2026, Marc: "I don't want
// it to open straight in Focus mode. In normal mode, with Focus mode available as an option"): a mail's body as the
// Mail reader draws it, a feed article typeset as Feeds does. Focus is a choice (F, the Focus pill).
//
// Sections from the tidy: Top picks, Coming up, Someday (the assistant model's tags where it has run, the cheap score
// otherwise), then Done. Each row has Done and Remove; the header has Clear done and Clear all…, each with Undo. Items
// worth letting go show as one quiet line with "Clear these": nothing is ever removed without the reader.

import AppKit
import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// Settings → Feeds → Videos: where a saved video (and a feed video) opens.
public enum VideoOpening: String, Codable, Sendable, CaseIterable, Hashable {
    case inApp, browser

    public var title: String {
        switch self {
        case .inApp: "In Counterphase"
        case .browser: "In your browser"
        }
    }
}

/// The Reading list's own preferences (`setting` table).
public struct ReadingPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.reading"
    public var videos: VideoOpening = .inApp
    public init(videos: VideoOpening = .inApp) { self.videos = videos }
}

/// How a saved item opens. Pure, so the route is tested by kind and by setting.
public enum ReadingOpenRoute: Equatable, Sendable {
    /// A mail, in the right pane as the Mail reader draws it (from the store's copy even when it was archived; its kept
    /// text when the body is gone).
    case mail(Int64)
    /// A feed item's text (the feed's markup while it has it, else the kept text), typeset in the right pane.
    case text
    /// The in-app player (or the page itself) in the right pane.
    case player(URL)
    case browser(URL)
    /// Nothing to open: no text and no address.
    case none

    public static func route(_ item: SavedItem, videos: VideoOpening) -> ReadingOpenRoute {
        switch item.kind {
        case .video:
            guard let url = item.url else { return item.text.isEmpty ? .none : .text }
            return videos == .inApp ? .player(VideoEmbed.url(for: url) ?? url) : .browser(url)
        case .podcast:
            if let url = item.url { return .browser(url) }
            return item.text.isEmpty ? .none : .text
        case .article, .newsletter, .mail, .post:
            if let id = item.mailID { return .mail(id) }
            if !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .text }
            if let url = item.url { return .browser(url) }
            return .none
        }
    }

    /// Read in the right pane itself (not a player or the browser).
    public var readsHere: Bool {
        switch self {
        case .mail, .text: true
        case .player, .browser, .none: false
        }
    }
}

/// The embeddable player address for a video page: YouTube (privacy-enhanced) and Vimeo. Nil for anything else.
public enum VideoEmbed {
    public static func url(for page: URL) -> URL? {
        let host = (page.host(percentEncoded: false) ?? "").lowercased().replacingOccurrences(of: "www.", with: "")
            .replacingOccurrences(of: "m.", with: "")
        let parts = page.pathComponents.filter { $0 != "/" }
        var id: String?
        switch host {
        case "youtube.com", "youtube-nocookie.com", "music.youtube.com":
            if parts.first == "watch" {
                id = URLComponents(url: page, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
            } else if ["embed", "shorts", "live", "v"].contains(parts.first ?? ""), parts.count > 1 {
                id = parts[1]
            }
        case "youtu.be":
            id = parts.first
        case "vimeo.com":
            if let n = parts.first, n.allSatisfy(\.isNumber) { return URL(string: "https://player.vimeo.com/video/\(n)") }
            return nil
        default:
            return nil
        }
        guard let id, !id.isEmpty, id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else { return nil }
        return URL(string: "https://www.youtube-nocookie.com/embed/\(id)")
    }

    /// A video page by its address alone (a YouTube or Vimeo link in an article feed).
    public static func isVideoPage(_ url: URL?) -> Bool { url.flatMap { Self.url(for: $0) } != nil }
}

/// One section of the list.
public struct ReadingSection: Identifiable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case tier(SavedTier), done }
    public var kind: Kind
    public var items: [SavedItem]
    public var id: String {
        switch kind {
        case .tier(let t): t.rawValue
        case .done: "done"
        }
    }
    public var title: String {
        switch kind {
        case .tier(let t): t.title
        case .done: "Done"
        }
    }
}

@MainActor @Observable
public final class ReadingListModel {
    /// Saved and done rows, newest first.
    public private(set) var items: [SavedItem] = [] { didSet { itemsVersion &+= 1 } }
    @ObservationIgnored private var itemsVersion = 0
    /// The keys (`SavedItem.ref`) of the items on the list now: saved, not done or removed. Rebuilt on every reload,
    /// so the readers' Read later pills ask a set, never the store, on each render.
    public private(set) var savedRefs: Set<String> = []
    /// Items a Reading list rule moved here whose summary is being written now (their keys): rows show the working dots.
    public var summarising: Set<String> = []
    public var filter: SavedFilter = .all { didSet { if filter != oldValue { keepSelectionVisible() } } }
    public var selectedID: Int64?
    /// What the bar at the top filters by: every word in the title, the source or the gist.
    public var query = "" { didSet { if query != oldValue { sectionsCache = nil } } }
    /// The bar's Ask: a question across Counterphase, or a request (Ask/OmnibarPages.swift).
    public let assistant = AskModel(scope: .brief)
    /// The one bar at the top of the Reading list: typing filters, ↩ asks.
    @ObservationIgnored public private(set) lazy var omni = makeOmni()
    /// The item playing in the right pane (a video opened in Counterphase).
    public private(set) var playingID: Int64?
    /// A quiet line in the status bar: "Saved to Reading list", "Already saved".
    public private(set) var notice: String?
    /// The toast after Done, Remove, Clear: what happened and Undo.
    public private(set) var undoNotice: HeldBulkNotice?
    /// Clear all… waiting for its confirmation.
    public var confirmingClearAll = false
    /// Every highlight across items (the Highlights pill): organised by source or date, with search.
    public let highlights = HighlightsLibraryModel()
    /// The tab shows the Highlights list instead of the saved items.
    public var showingHighlights = false { didSet { if showingHighlights && !oldValue { highlights.appear() } } }
    /// The assistant model is tidying the list.
    public private(set) var tidying = false
    /// One line after a tidy that could not run.
    public private(set) var tidyNote: String?

    /// The store; an in-memory one until the runtime gives the app's.
    @ObservationIgnored public var store: CounterphaseStore
    @ObservationIgnored public var now: () -> Date
    @ObservationIgnored public var calendar: Calendar
    /// Settings → Feeds → Videos, read when a video opens.
    @ObservationIgnored public var videoOpening: @MainActor () -> VideoOpening = { .inApp }
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { SafeOpen.open($0) }
    /// Focus reading for a saved item, by choice (F, the Focus pill); the shell sets it.
    @ObservationIgnored public var openFocus: (@MainActor (SavedItem) -> Void)?
    /// A saved mail's body as the Mail reader shows it, by mail id, when Mail has it loaded; the shell sets it.
    @ObservationIgnored public var mailBody: @MainActor (Int64) -> String? = { _ in nil }
    /// Reads a saved mail's body from the store (kept while the mail is saved, archived or not); the runtime sets it.
    @ObservationIgnored public var loadMailBody: (@MainActor (Int64) async -> String?)?
    /// Bodies read for the reader, by mail id: the last few.
    public private(set) var loadedBodies: [Int64: String] = [:]
    @ObservationIgnored private var bodyOrder: [Int64] = []
    @ObservationIgnored private var loadingBodies: Set<Int64> = []
    /// A feed item's markup while the feed still has it, by feed item id; the shell sets it.
    @ObservationIgnored public var feedArticleHTML: @MainActor (Int64) -> String? = { _ in nil }
    /// The reader's "Aa": one reading style for the whole app.
    @ObservationIgnored public var readingStyle: ReadingStyleStore = .shared
    @ObservationIgnored private var articles: [Int64: ArticleDocument] = [:]
    @ObservationIgnored private var articleOrder: [Int64] = []
    /// The assistant model's tidy; nil when no assistant route is set up.
    @ObservationIgnored public var tidyModel: (@MainActor ([ReadingTidyInput]) async -> ReadingTidyResult?)?
    /// Whether an assistant model is set up now (read each time: it can change in Settings).
    @ObservationIgnored public var tidyAvailable: @MainActor () -> Bool = { true }
    /// An assistant model was set up at the last reload (not asked on every render).
    public private(set) var tidyReady = false
    /// The Tidy button shows: a model is set up and there is enough to tidy.
    public var canTidy: Bool { tidyReady && saved.count >= ReadingTidySchedule.minimumItems }
    /// Save to knowledge base for an item; the shell sets it.
    @ObservationIgnored public var saveToKnowledge: (@MainActor (SavedItem) -> Void)?
    /// Called after the list changes (the sidebar badge, the Brief).
    @ObservationIgnored public var changed: (@MainActor () -> Void)?
    /// Called when an external item is saved or a saved item is marked Done, so Feeds learns from what you save and finish.
    @ObservationIgnored public var onLearningSignal: (@MainActor (SavedItem, FeedSignalKind) -> Void)?
    /// A new or restored save (Readwise Reader sends it there when sync is on).
    @ObservationIgnored public var onSaved: (@MainActor (SavedItem) -> Void)?
    /// Rows that changed status, as they are now, with the status they took (Readwise Reader archives Done ones).
    @ObservationIgnored public var onStatusChanged: (@MainActor ([SavedItem], SavedStatus) -> Void)?
    @ObservationIgnored var noticeSeconds: Double = 6

    private var lastUndo: [Int64: SavedStatus] = [:]
    private var noticeTimer: Task<Void, Never>?
    private var serial = 0

    public init(store: CounterphaseStore? = nil, now: @escaping () -> Date = { Date() }, calendar: Calendar = .current) {
        // An in-memory store cannot fail to open short of memory exhaustion.
        self.store = store ?? (try! CounterphaseStore.inMemory())
        self.now = now
        self.calendar = calendar
        reload()
    }

    /// Asks whether an assistant model is set up (when the tab opens and when the runtime configures it).
    public func refreshTidyReady() {
        let ready = tidyModel != nil && tidyAvailable()
        if ready != tidyReady { tidyReady = ready }
    }

    public func reload() {
        items = (try? store.savedItems()) ?? []
        let refs = Set(items.lazy.filter { $0.status == .saved }.map(\.ref))
        if refs != savedRefs { savedRefs = refs }
        if let id = selectedID, !items.contains(where: { $0.id == id }) { selectedID = nil }
        if let id = playingID, !items.contains(where: { $0.id == id && $0.status == .saved }) { playingID = nil }
    }

    // MARK: Reading

    public var saved: [SavedItem] { items.filter { $0.status == .saved } }

    /// Not opened yet: the sidebar badge.
    public var unreadCount: Int { items.filter(\.isUnread).count }

    public func count(_ f: SavedFilter) -> Int { saved.filter { f.includes($0.kind) }.count }

    public func score(_ item: SavedItem) -> Double { SavedScore.score(item.facts, now: now()) }

    /// The tier each saved item shows under: the model's tag where it has one, else the score's rank.
    public var tiers: [Int64: SavedTier] {
        let n = now(), cal = calendar
        let ranked = saved.map { (id: $0.id, score: SavedScore.score($0.facts, now: n), stale: SavedScore.isStale($0.facts, now: n, calendar: cal)) }
        var out = SavedScore.tiers(ranked)
        for i in saved { if let t = i.tier { out[i.id] = t } }
        return out
    }

    /// How many times `sections` was worked out (it ranks every item): tests check a resize never asks for it.
    @ObservationIgnored private(set) var sectionsBuilt = 0
    /// How many times they were asked for (each pass of the list's body asks twice).
    @ObservationIgnored private(set) var sectionsAsked = 0
    /// The last sections, for the same items, filter and minute: the list's body may run again for reasons of its own
    /// (a resize, a hover), and asks for them twice a pass; ranking every item each time is what made drags stutter.
    @ObservationIgnored private var sectionsCache: (version: Int, filter: SavedFilter, minute: Int, value: [ReadingSection])?

    /// Top picks, Coming up, Someday (each by score), then Done; empty sections left out. Worked out again when the
    /// items or the filter change, or a minute later (scores fade with time).
    public var sections: [ReadingSection] {
        sectionsAsked += 1
        let filter = filter, minute = Int(now().timeIntervalSinceReferenceDate / 60)
        _ = items                                      // observed, so a view reading sections follows the items
        _ = query
        if let c = sectionsCache, c.version == itemsVersion, c.filter == filter, c.minute == minute { return c.value }
        let value = buildSections()
        sectionsCache = (itemsVersion, filter, minute, value)
        return value
    }

    private func buildSections() -> [ReadingSection] {
        sectionsBuilt += 1
        let tiers = tiers, n = now()
        let words = query.trimmingCharacters(in: .whitespaces)
        let shown = items.filter { filter.includes($0.kind) && (words.isEmpty || Self.matches($0, query: words)) }
        var out: [ReadingSection] = []
        for t in SavedTier.allCases {
            // Play next (podcast player): those episodes lead their section, the latest first.
            let list = shown.filter { $0.status == .saved && tiers[$0.id] == t }
                .sorted { a, b in
                    let pa = a.playNext?.timeIntervalSince1970 ?? 0, pb = b.playNext?.timeIntervalSince1970 ?? 0
                    if pa != pb { return pa > pb }
                    return (SavedScore.score(a.facts, now: n), a.id) > (SavedScore.score(b.facts, now: n), b.id)
                }
            if !list.isEmpty { out.append(ReadingSection(kind: .tier(t), items: list)) }
        }
        let done = shown.filter { $0.status == .done }.sorted { ($0.statusAt ?? $0.saved) > ($1.statusAt ?? $1.saved) }
        if !done.isEmpty { out.append(ReadingSection(kind: .done, items: done)) }
        return out
    }

    /// The rows in order, for the keys.
    public var ordered: [SavedItem] { sections.flatMap(\.items) }

    public var selected: SavedItem? { selectedID.flatMap { id in items.first { $0.id == id } } }

    /// Saved items worth letting go: the tidy's picks and anything saved three weeks ago and never opened.
    public var letGo: [(item: SavedItem, why: String)] {
        let n = now(), cal = calendar
        return saved.compactMap { i in
            if let why = i.letGo { return (i, why.isEmpty ? SavedScore.staleReason(i.facts, now: n, calendar: cal) : why) }
            if SavedScore.isStale(i.facts, now: n, calendar: cal) { return (i, SavedScore.staleReason(i.facts, now: n, calendar: cal)) }
            return nil
        }
    }

    public var hasDone: Bool { items.contains { $0.status == .done } }

    // MARK: Saving

    /// Saves an item for later. Returns the quiet line to show where it was saved from.
    @discardableResult
    public func save(_ item: SavedItem) -> String { saveReporting(item).text }

    /// Saves an item and says what the save did, so the place it was saved from can take it out with an Undo that
    /// takes the save back too (`undoSave`). Nil outcome: nothing was saved.
    public func saveReporting(_ item: SavedItem) -> (text: String, outcome: SaveOutcome?) {
        guard let outcome = try? store.saveForLater(item, now: now()) else { return ("Could not save it to the Reading list.", nil) }
        let text: String
        switch outcome {
        case .already: text = ReadingListCopy.alreadySaved
        case .saved(let i):
            text = ReadingListCopy.savedNotice(i.kind)
            if i.mailID == nil && i.feedItemID == nil { onLearningSignal?(i, .saved) }
        case .restored(let i, _): text = "Back on your Reading list" + (i.kind.filter == .watch ? " to watch" : "")
        }
        switch outcome {
        case .saved(let i), .restored(let i, _): onSaved?(i)
        case .already: break
        }
        reload()
        notice = text
        changed?()
        Task { await tidyIfDue() }
        return (text, outcome)
    }

    /// Undo of a save made from Mail or Feeds: a new row is dismissed, a restored one goes back to its old status, one
    /// already there stays. The row itself is kept (a later save finds it).
    public func undoSave(_ outcome: SaveOutcome) {
        switch outcome {
        case .already: return
        case .saved(let i): _ = try? store.setSavedStatus([i.id], to: .dismissed, now: now())
        case .restored(let i, let previous): try? store.restoreSavedStatus([i.id: previous], now: now())
        }
        reload()
        notice = nil
        changed?()
    }

    /// A short line in the list's notice (Save to knowledge's answer).
    public func say(_ text: String) { notice = text }

    /// On the list now (saved, not done or removed): the readers' pills. A set lookup.
    public func isSaved(ref: String) -> Bool { savedRefs.contains(ref) }

    /// Takes an item off the list from where it was saved (the reader's pill, a context menu). Undo in the Reading
    /// list brings it back, and so does saving it again. Returns the quiet line to show there.
    @discardableResult
    public func remove(ref: String) -> String? {
        guard let item = items.first(where: { $0.ref == ref && $0.status == .saved }) else { return nil }
        remove(item.id)
        notice = ReadingListCopy.removedNotice
        return ReadingListCopy.removedNotice
    }

    // MARK: Opening

    public func select(_ id: Int64?) {
        selectedID = id
        if playingID != id { playingID = nil }
        prepareBody(id)
    }

    /// Opens an item where it belongs: text and mail in the reader on the right, a video in the player or the browser,
    /// a link-only item in the browser. Never Focus: that is `focus(_:)`.
    public func open(_ id: Int64) {
        guard let item = items.first(where: { $0.id == id }) else { return }
        selectedID = id
        // A podcast episode with its audio address: its page on the right is the player (P plays), not the browser.
        if item.kind == .podcast, item.episode?.playURL != nil {
            playingID = nil
            markOpened(item)
            return
        }
        let route = ReadingOpenRoute.route(item, videos: videoOpening())
        switch route {
        case .mail, .text:
            playingID = nil
            prepareBody(id)
        case .player:
            playingID = id
        case .browser(let url):
            playingID = nil
            openURL(url)
            notice = "Opened in your browser."
        case .none:
            notice = "Nothing to open for this one."
            return
        }
        markOpened(item)
    }

    /// Focus reading has text to show: a mail, or kept text.
    public static func canFocus(_ item: SavedItem) -> Bool {
        item.mailID != nil || !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Focus reading, by choice: calm text, highlights and a timer. The list stays behind it.
    public func focus(_ id: Int64) {
        guard let item = items.first(where: { $0.id == id }), Self.canFocus(item), let openFocus else { return }
        selectedID = id
        playingID = nil
        openFocus(item)
        markOpened(item)
    }

    private func markOpened(_ item: SavedItem) {
        guard item.opened == nil else { return }
        try? store.markSavedOpened(item.id, now: now())
        reload()
        changed?()
    }

    public func stopPlaying() { playingID = nil }

    // MARK: The reader

    /// The mail's body for the reader: Mail's loaded copy, or the one read from the store for this list. Nil for a feed
    /// item, or while (or when) there is none: the reader then shows the kept text.
    public func mailHTML(_ item: SavedItem) -> String? {
        guard let id = item.mailID else { return nil }
        if let html = loadedBodies[id] ?? mailBody(id), !html.isEmpty { return html }
        return nil
    }

    /// Reads the selected mail's body in the background when Mail has not loaded it.
    private func prepareBody(_ id: Int64?) {
        guard let id, let item = items.first(where: { $0.id == id }), item.mailID != nil, mailHTML(item) == nil, loadMailBody != nil else { return }
        Task { await loadBody(item) }
    }

    /// Reads a saved mail's body from the store, once at a time; the last eight are kept.
    public func loadBody(_ item: SavedItem) async {
        guard let mailID = item.mailID, let loadMailBody, mailHTML(item) == nil, !loadingBodies.contains(mailID) else { return }
        loadingBodies.insert(mailID)
        defer { loadingBodies.remove(mailID) }
        guard let html = await loadMailBody(mailID), !html.isEmpty else { return }
        loadedBodies[mailID] = html
        bodyOrder.append(mailID)
        if bodyOrder.count > 8 { loadedBodies[bodyOrder.removeFirst()] = nil }
    }

    /// The text to read when there is no mail body: entities decoded and invisible padding gone, also for items kept
    /// before that was done when saving.
    public func keptText(_ item: SavedItem) -> String {
        ReadableText.clean(item.text).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The item's text as typeset blocks, as the Feeds reader draws them: the feed's markup while it has it, else the
    /// kept text in paragraphs. The last dozen are kept.
    public func article(_ item: SavedItem) -> ArticleDocument {
        if let hit = articles[item.id] { return hit }
        var doc = (item.mailID == nil ? item.feedItemID.flatMap { feedArticleHTML($0) } : nil)
            .map { ArticleExtract.extract(html: $0, base: item.url) } ?? ArticleDocument(blocks: [])
        if doc.isEmpty { doc = ArticleExtract.extract(plain: keptText(item)) }
        articles[item.id] = doc
        articleOrder.append(item.id)
        if articleOrder.count > 12 { articles[articleOrder.removeFirst()] = nil }
        return doc
    }

    // MARK: Done, Remove, Clear (each with Undo)

    /// Done, or back to saved when it was done.
    public func toggleDone(_ id: Int64) {
        guard let item = items.first(where: { $0.id == id }) else { return }
        if item.status == .done {
            change([id], to: .saved, notice: "Back on your list")
        } else {
            change([id], to: .done, notice: "Marked done")
            onLearningSignal?(item, .read)
        }
    }

    public func remove(_ id: Int64) { change([id], to: .dismissed, notice: ReadingListCopy.removedNotice) }

    public func beginClearAll() { if !saved.isEmpty || hasDone { confirmingClearAll = true } }

    /// Removes everything on the list, done items too.
    public func clearAll() {
        confirmingClearAll = false
        let ids = items.map(\.id)
        change(ids, to: .dismissed, notice: "Cleared \(ids.count) \(ids.count == 1 ? "item" : "items")")
    }

    public func clearDone() {
        let ids = items.filter { $0.status == .done }.map(\.id)
        change(ids, to: .dismissed, notice: "Cleared \(ids.count) done")
    }

    /// "Clear these": the suggested let-go items, removed by the reader's choice.
    public func clearLetGo() {
        let ids = letGo.map(\.item.id)
        change(ids, to: .dismissed, notice: "Let go of \(ids.count) \(ids.count == 1 ? "item" : "items")")
    }

    public func undo() {
        guard !lastUndo.isEmpty else { return }
        try? store.restoreSavedStatus(lastUndo, now: now())
        reportStatus(lastUndo)
        lastUndo = [:]
        reload()
        showUndo(nil)
        notice = "Undone"
        changed?()
    }

    public func dismissUndo() { showUndo(nil) }

    func change(_ ids: [Int64], to status: SavedStatus, notice text: String) {
        guard !ids.isEmpty, let before = try? store.setSavedStatus(ids, to: status, now: now()), !before.isEmpty else { return }
        lastUndo = before
        reportStatus(before.mapValues { _ in status })
        let order = ordered.map(\.id), wasOpen = selectedID
        reload()
        // Done or removed (owner, 4 December 2026): the reader moves on to the next item instead of keeping this one open.
        if status != .saved, let id = wasOpen, ids.contains(id) { select(nextSelection(after: id, in: order, leaving: Set(ids))) }
        if status == .dismissed, let p = playingID, ids.contains(p) { playingID = nil }
        showUndo(text)
        changed?()
    }

    /// Tells `onStatusChanged` about each status the rows took, read back from the store (so links made since count).
    private func reportStatus(_ statuses: [Int64: SavedStatus]) {
        guard let onStatusChanged, !statuses.isEmpty else { return }
        let rows = (try? store.savedItems(ids: Array(statuses.keys))) ?? []
        for status in [SavedStatus.saved, .done, .dismissed] {
            let group = rows.filter { statuses[$0.id] == status }
            if !group.isEmpty { onStatusChanged(group, status) }
        }
    }

    /// The item after `id` in the order shown before the change (else the one before it), skipping the ones just changed.
    private func nextSelection(after id: Int64, in order: [Int64], leaving gone: Set<Int64>) -> Int64? {
        let open = Set(ordered.filter { $0.status == .saved }.map(\.id))
        guard let i = order.firstIndex(of: id) else { return ordered.first { open.contains($0.id) }?.id }
        let after = order[(i + 1)...].first { open.contains($0) && !gone.contains($0) }
        return after ?? order[..<i].last { open.contains($0) && !gone.contains($0) }
    }

    private func showUndo(_ text: String?) {
        noticeTimer?.cancel()
        guard let text else { undoNotice = nil; return }
        serial += 1
        undoNotice = HeldBulkNotice(text: text, tone: .done, canUndo: true, serial: serial)
        let mine = serial, seconds = noticeSeconds
        noticeTimer = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, self.undoNotice?.serial == mine else { return }
            self.undoNotice = nil
        }
    }

    private func keepSelectionVisible() {
        if let s = selected, !filter.includes(s.kind) { selectedID = ordered.first?.id; playingID = nil }
    }

    // MARK: Tidy

    public var schedule: ReadingTidySchedule {
        (try? store.setting(ReadingTidySchedule.key, as: ReadingTidySchedule.self)) ?? nil ?? ReadingTidySchedule()
    }

    /// Runs the tidy when it is due: daily, or once ten or more items arrived since the last one.
    public func tidyIfDue() async {
        let s = schedule
        let fresh = saved.filter { $0.id > s.lastMaxID }.count
        guard tidyModel != nil, s.isDue(now: now(), savedCount: saved.count, newSince: fresh), tidyAvailable() else { return }
        await tidy()
    }

    /// The assistant model's pass: tags and let-go picks for the newest items. Stores the cheap score too.
    public func tidy() async {
        guard let tidyModel, !tidying else { return }
        let list = Array(saved.prefix(ReadingTidyPrompt.maxItems))
        guard !list.isEmpty else { return }
        tidying = true
        tidyNote = nil
        defer { tidying = false }
        let n = now(), cal = calendar
        try? store.setSavedPriorities(Dictionary(uniqueKeysWithValues: saved.map { ($0.id, SavedScore.score($0.facts, now: n)) }))
        let inputs = list.map {
            ReadingTidyInput(id: $0.id, kind: $0.kind, title: $0.title, source: $0.source, gist: ReadableText.clean($0.gist), minutes: $0.minutes,
                             savedAgo: ReadingListCopy.savedAgo($0.saved, now: n, calendar: cal), opened: $0.opened != nil)
        }
        let schedule = ReadingTidySchedule(lastRun: n, lastMaxID: items.map(\.id).max() ?? 0)
        guard let result = await tidyModel(inputs) else {
            tidyNote = "Could not tidy just now; the list keeps its order."
            try? store.setSetting(ReadingTidySchedule.key, json: schedule)
            return
        }
        try? store.applySavedTidy(result, looked: list.map(\.id))
        try? store.setSetting(ReadingTidySchedule.key, json: schedule)
        reload()
        changed?()
    }

    // MARK: Keys

    /// J K move, ↩ opens, F Focus, X done, ⌫ removes, Z undoes, 1–4 filter.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if showingHighlights {
            if highlights.handle(key) { return true }
            if key == .escape { showingHighlights = false; return true }
            return false
        }
        if confirmingClearAll {
            if key == .escape { confirmingClearAll = false; return true }
            if key == .enter { clearAll(); return true }
        }
        let list = ordered
        switch key {
        case .down, .char("j"): move(1, list)
        case .up, .char("k"): move(-1, list)
        case .enter, .char("o"): if let id = selectedID { open(id) }
        case .char("f"): if let id = selectedID { focus(id) }
        case .char("x"), .char("X"): if let id = selectedID { toggleDone(id) }
        case .char("\u{7F}"), .char("\u{8}"): if let id = selectedID { remove(id) }
        case .char("z"), .char("Z"): undo()
        case .char("w"): if let s = selected, let url = s.url { openURL(url) }
        case .escape:
            if playingID != nil { playingID = nil } else if selectedID != nil { selectedID = nil } else { return false }
        default: return false
        }
        return true
    }

    private func move(_ step: Int, _ list: [SavedItem]) {
        guard !list.isEmpty else { return }
        let i = selectedID.flatMap { id in list.firstIndex { $0.id == id } }
        let next = i.map { min(max($0 + step, 0), list.count - 1) } ?? (step > 0 ? 0 : list.count - 1)
        select(list[next].id)
    }

    public static let keyHints: [(String, String)] = FooterHints.savedList

    public var keyHints: [(String, String)] { showingHighlights ? HighlightsLibraryModel.keyHints : Self.keyHints }

    public var status: String {
        if showingHighlights { return highlights.notice ?? highlights.subtitle }
        if let notice { return notice }
        let n = saved.count
        guard n > 0 else { return "Nothing saved for later" }
        let unread = unreadCount
        return "\(n) saved" + (unread > 0 ? " · \(unread) not opened" : "")
    }
}
