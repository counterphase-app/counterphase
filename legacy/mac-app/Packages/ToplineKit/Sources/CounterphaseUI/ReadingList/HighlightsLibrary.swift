// Highlights, organised (Marc, 3 December 2026: "are highlights organised by source/item/date etc? or it's just a
// dump? need to be organised"). Every highlight made in focus reading, across items: grouped by source (the
// publication, feed or sender) with one row per item, or by when it was highlighted (Today, This week, Earlier), and
// searchable across the highlighted text. A row opens the item in focus reading; its note shows in Finder.
//
// Home: the Reading list tab, as its own view beside the saved items (the "Highlights" pill). Highlights are made
// while reading, mostly of things saved to read, so they sit with the reading rather than in a side-panel extra that
// shares room with deliveries and spending.
//
// Pure grouping and search here (tested with invented data); the model reads the store once when the view opens and
// again only after a highlight changes.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseStore

/// One highlighted item: its highlights and what it was.
public struct HighlightEntry: Identifiable, Hashable, Sendable {
    public var key: String
    public var title: String
    /// The publication, feed or sender: the group it shows under and its note's folder.
    public var source: String
    public var kind: HighlightKind
    public var author: String
    /// The item's own date.
    public var date: Date
    /// The newest highlight's time: the date grouping and the order.
    public var lastHighlighted: Date
    /// The highlighted passages, in the order they were made.
    public var quotes: [String]
    /// The automatic note, relative to the Highlights folder; nil when none was saved.
    public var file: String?
    public var mailID: Int64?
    public var url: URL?
    /// The passages a search found (empty when not searching).
    public var matches: [String] = []

    public var id: String { key }
    public var count: Int { quotes.count }
}

public enum HighlightsGrouping: String, Sendable, CaseIterable, Hashable {
    case source, date

    public var title: String {
        switch self {
        case .source: "By source"
        case .date: "By date"
        }
    }

    public var help: String {
        switch self {
        case .source: "Each newsletter, feed or sender, with the items you highlighted under it"
        case .date: "When you made the highlights: today, the last seven days, earlier"
        }
    }
}

public enum HighlightDateBucket: String, Sendable, CaseIterable, Hashable {
    case today, thisWeek, earlier

    public var title: String {
        switch self {
        case .today: "Today"
        case .thisWeek: "This week"
        case .earlier: "Earlier"
        }
    }

    public var help: String {
        switch self {
        case .today: "Highlighted today"
        case .thisWeek: "Highlighted in the last seven days, before today"
        case .earlier: "Highlighted more than a week ago"
        }
    }
}

/// A heading and its rows.
public struct HighlightGroup: Identifiable, Hashable, Sendable {
    public enum Heading: Hashable, Sendable { case source(String), date(HighlightDateBucket) }
    public var heading: Heading
    public var entries: [HighlightEntry]

    public var id: String {
        switch heading {
        case .source(let s): "source:" + HighlightsLibrary.fold(s)
        case .date(let b): "date:" + b.rawValue
        }
    }

    public var title: String {
        switch heading {
        case .source(let s): s
        case .date(let b): b.title
        }
    }

    /// The kind most of its items are: the group's colour.
    public var kind: HighlightKind {
        var counts: [HighlightKind: Int] = [:]
        for e in entries { counts[e.kind, default: 0] += 1 }
        return counts.max { ($0.value, $1.key.rawValue) < ($1.value, $0.key.rawValue) }?.key ?? .newsletter
    }

    public var highlightCount: Int { entries.reduce(0) { $0 + $1.count } }
}

/// What the store holds, read in one go.
public struct HighlightsSnapshot: Sendable {
    public var highlights: [Highlight]
    public var items: [String: HighlightItemRecord]
    public var files: [String: String]
    public init(highlights: [Highlight] = [], items: [String: HighlightItemRecord] = [:], files: [String: String] = [:]) {
        self.highlights = highlights; self.items = items; self.files = files
    }

    /// From the app's store: every highlight, what each item was, and each item's note.
    public static func read(_ store: CounterphaseStore) -> HighlightsSnapshot {
        let rows = (try? store.allHighlights()) ?? []
        let keys = Set(rows.map(\.mid).filter { !$0.isEmpty })
        return HighlightsSnapshot(highlights: rows, items: (try? store.highlightItems(keys: keys)) ?? [:],
                                  files: (try? store.autoHighlightsFiles()) ?? [:])
    }
}

public enum HighlightsLibrary {
    /// One entry per item, newest highlight first. Rows with no key are left out; an item nothing is known about
    /// shows under "Other" with its first passage as its title.
    public static func entries(_ s: HighlightsSnapshot) -> [HighlightEntry] {
        var byKey: [String: [Highlight]] = [:]
        for h in s.highlights where !h.mid.isEmpty { byKey[h.mid, default: []].append(h) }
        return byKey.map { key, rows in
            let ordered = rows.sorted { ($0.created, $0.id) < ($1.created, $1.id) }
            let last = Date(timeIntervalSince1970: TimeInterval(ordered.last?.created ?? 0))
            let r = s.items[key]
            let fallbackTitle = ordered.first.map { String($0.text.prefix(60)) } ?? ""
            let title = (r?.title).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? fallbackTitle
            let source = (r?.source).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? "Other"
            return HighlightEntry(key: key, title: title, source: source,
                                  kind: r.map { HighlightKind(stored: $0.kind) } ?? (key.hasPrefix("feed:") ? .feedArticle : .newsletter),
                                  author: r?.author ?? "", date: r.map { Date(timeIntervalSince1970: TimeInterval($0.date)) } ?? last,
                                  lastHighlighted: last, quotes: ordered.map(\.text), file: s.files[key], mailID: r?.mailID,
                                  url: r?.url.flatMap(URL.init(string:)))
        }
        .sorted { ($0.lastHighlighted, $0.key) > ($1.lastHighlighted, $1.key) }
    }

    /// Case and accent blind, for grouping and search.
    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en_GB"))
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The entries every word of `query` is found in (title, source, writer or a highlight), each with the passages
    /// that hold a word. An empty query keeps everything, with no matches marked.
    public static func search(_ entries: [HighlightEntry], _ query: String) -> [HighlightEntry] {
        let words = fold(query).split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !words.isEmpty else { return entries }
        return entries.compactMap { e in
            let quotes = e.quotes.map(fold)
            let about = fold(e.title + " " + e.source + " " + e.author)
            guard words.allSatisfy({ w in about.contains(w) || quotes.contains { $0.contains(w) } }) else { return nil }
            var out = e
            out.matches = zip(e.quotes, quotes).filter { _, f in words.contains { f.contains($0) } }.map(\.0)
            return out
        }
    }

    /// By source: one group per source (case and accents aside), the group with the newest highlight first, its items
    /// newest first.
    public static func bySource(_ entries: [HighlightEntry]) -> [HighlightGroup] {
        var order: [String] = []
        var groups: [String: HighlightGroup] = [:]
        for e in entries.sorted(by: { ($0.lastHighlighted, $0.key) > ($1.lastHighlighted, $1.key) }) {
            let k = fold(e.source)
            if groups[k] == nil { order.append(k); groups[k] = HighlightGroup(heading: .source(e.source), entries: []) }
            groups[k]?.entries.append(e)
        }
        return order.compactMap { groups[$0] }
    }

    /// The bucket a highlight time falls in: today, the six days before, or earlier.
    public static func bucket(_ d: Date, now: Date, calendar: Calendar) -> HighlightDateBucket {
        let today = calendar.startOfDay(for: now)
        if d >= today { return .today }
        let weekStart = calendar.date(byAdding: .day, value: -6, to: today) ?? today
        return d >= weekStart ? .thisWeek : .earlier
    }

    /// By date: Today, This week, Earlier (empty ones left out), newest first within each.
    public static func byDate(_ entries: [HighlightEntry], now: Date, calendar: Calendar) -> [HighlightGroup] {
        let sorted = entries.sorted { ($0.lastHighlighted, $0.key) > ($1.lastHighlighted, $1.key) }
        return HighlightDateBucket.allCases.compactMap { b in
            let list = sorted.filter { bucket($0.lastHighlighted, now: now, calendar: calendar) == b }
            return list.isEmpty ? nil : HighlightGroup(heading: .date(b), entries: list)
        }
    }

    public static func groups(_ entries: [HighlightEntry], by grouping: HighlightsGrouping, query: String, now: Date,
                              calendar: Calendar) -> [HighlightGroup] {
        let found = search(entries, query)
        switch grouping {
        case .source: return bySource(found)
        case .date: return byDate(found, now: now, calendar: calendar)
        }
    }

    /// "1 Dec", or "1 Dec 2025" outside this year.
    public static func day(_ d: Date, now: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = calendar.isDate(d, equalTo: now, toGranularity: .year) ? "d MMM" : "d MMM yyyy"
        return f.string(from: d)
    }
}

// MARK: - Model

@MainActor @Observable
public final class HighlightsLibraryModel {
    public private(set) var entries: [HighlightEntry] = [] { didSet { version &+= 1 } }
    public var query = ""
    public var grouping: HighlightsGrouping = .source
    public var selectedKey: String?
    /// One line after Show in Finder found no note.
    public private(set) var notice: String?

    /// Reads the store (the runtime sets it); empty in fixtures.
    @ObservationIgnored public var load: @MainActor () -> HighlightsSnapshot = { HighlightsSnapshot() }
    /// Opens an item in focus reading; the shell sets it.
    @ObservationIgnored public var openItem: (@MainActor (HighlightEntry) -> Void)?
    /// The item's note when it is still in the Highlights folder; the shell sets it.
    @ObservationIgnored public var noteURL: @MainActor (HighlightEntry) -> URL? = { _ in nil }
    @ObservationIgnored public var reveal: @MainActor (URL) -> Void = { _ in }
    /// The text kept for a feed item or Reading list row, for focus reading when the feed no longer has it.
    @ObservationIgnored public var keptText: @MainActor (String) -> String? = { _ in nil }
    @ObservationIgnored public var now: () -> Date = { Date() }
    @ObservationIgnored public var calendar: Calendar = .current

    @ObservationIgnored private var version = 0
    @ObservationIgnored private var stale = true
    @ObservationIgnored private var cache: (version: Int, query: String, grouping: HighlightsGrouping, day: Int, value: [HighlightGroup])?

    public init() {}

    /// Reads again now.
    public func reload() {
        stale = false
        entries = HighlightsLibrary.entries(load())
        if let k = selectedKey, !entries.contains(where: { $0.key == k }) { selectedKey = nil }
    }

    /// When the view shows: reads only if something changed since the last read.
    public func appear() { if stale { reload() } }

    /// A highlight was made or removed somewhere: read again when next shown (or now, when `visible`).
    public func invalidate(visible: Bool) {
        stale = true
        if visible { reload() }
    }

    public var isSearching: Bool { !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The groups to show, worked out again only when the entries, the search, the grouping or the day change.
    public var groups: [HighlightGroup] {
        _ = entries
        let n = now(), day = Int(calendar.startOfDay(for: n).timeIntervalSinceReferenceDate)
        if let c = cache, c.version == version, c.query == query, c.grouping == grouping, c.day == day { return c.value }
        let value = HighlightsLibrary.groups(entries, by: grouping, query: query, now: n, calendar: calendar)
        cache = (version, query, grouping, day, value)
        return value
    }

    public var highlightCount: Int { entries.reduce(0) { $0 + $1.count } }
    public var sourceCount: Int { Set(entries.map { HighlightsLibrary.fold($0.source) }).count }

    /// "12 highlights from 5 items"
    public var subtitle: String {
        let h = highlightCount, n = entries.count
        guard h > 0 else { return "Nothing highlighted yet" }
        return "\(h) highlight\(h == 1 ? "" : "s") from \(n) item\(n == 1 ? "" : "s")"
    }

    public func entry(_ key: String) -> HighlightEntry? { entries.first { $0.key == key } }

    /// Opens the item in focus reading.
    public func open(_ key: String) {
        guard let e = entry(key) else { return }
        selectedKey = key
        notice = nil
        openItem?(e)
    }

    public func showInFinder(_ key: String) {
        guard let e = entry(key) else { return }
        selectedKey = key
        guard let url = noteURL(e) else {
            notice = e.file == nil ? "No note saved for “\(e.title)” yet." : "Its note is no longer in the Highlights folder."
            return
        }
        notice = nil
        reveal(url)
    }

    /// J K move, ↩ opens, R shows the note in Finder, Esc clears the search.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        let list = groups.flatMap(\.entries)
        switch key {
        case .down, .char("j"): move(1, list)
        case .up, .char("k"): move(-1, list)
        case .enter, .char("o"), .char("f"): if let k = selectedKey { open(k) }
        case .char("r"): if let k = selectedKey { showInFinder(k) }
        case .escape:
            if isSearching { query = "" } else if selectedKey != nil { selectedKey = nil } else { return false }
        default: return false
        }
        return true
    }

    private func move(_ step: Int, _ list: [HighlightEntry]) {
        guard !list.isEmpty else { return }
        let i = selectedKey.flatMap { k in list.firstIndex { $0.key == k } }
        let next = i.map { min(max($0 + step, 0), list.count - 1) } ?? (step > 0 ? 0 : list.count - 1)
        selectedKey = list[next].key
    }

    public static let keyHints: [(String, String)] = FooterHints.highlights
}
