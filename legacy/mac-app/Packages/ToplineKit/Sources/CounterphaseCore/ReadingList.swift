// Reading list (3 December 2026): mail and feed items saved to read, watch or listen to later. Not Mail's "Later",
// which is a snooze ("remind me later"): saving adds a copy here and takes the item out of Mail or Feeds.
//
// Pure parts, tested without a store or a window: the kinds and their labels, the Read / Watch / Listen filters, the
// cheap score (recency, favourite sources, knowledge lifts, length), the tiers it falls into, the stale items worth
// letting go, and the occasional assistant-model pass that tags each item Top, Soon or Someday with a short reason.
// The model never deletes anything: its let-go picks are shown as a quiet suggestion the reader may accept.

import Foundation

// MARK: - Kinds and states

/// What a saved item is. Decides its label ("Watch later"), its filter and how it opens.
public enum SavedKind: String, Codable, Sendable, CaseIterable, Hashable {
    case article, video, newsletter, mail, post, podcast

    /// The save action's title for this kind.
    public var saveLabel: String {
        switch self {
        case .video: "Watch later"
        case .podcast: "Listen later"
        default: "Read later"
        }
    }

    public var filter: SavedFilter {
        switch self {
        case .video: .watch
        case .podcast: .listen
        case .article, .newsletter, .mail, .post: .read
        }
    }

    /// The singular noun the list and hover text use.
    public var noun: String {
        switch self {
        case .article: "Article"
        case .video: "Video"
        case .newsletter: "Newsletter"
        case .mail: "Mail"
        case .post: "Post"
        case .podcast: "Podcast"
        }
    }

    public var symbol: String {
        switch self {
        case .article: "doc.text"
        case .video: "play.rectangle"
        case .newsletter: "newspaper"
        case .mail: "envelope"
        case .post: "text.bubble"
        case .podcast: "headphones"
        }
    }

    /// Text kinds open in Focus reading; videos and podcasts play.
    public var isReading: Bool { filter == .read }
}

/// The segmented filters over the list.
public enum SavedFilter: String, Codable, Sendable, CaseIterable, Hashable {
    case all, read, watch, listen

    public var title: String {
        switch self {
        case .all: "All"
        case .read: "Read"
        case .watch: "Watch"
        case .listen: "Listen"
        }
    }

    public func includes(_ kind: SavedKind) -> Bool { self == .all || kind.filter == self }
}

/// Where a saved item stands. Done and dismissed rows are kept (so Undo can bring them back), never shown as saved.
public enum SavedStatus: String, Codable, Sendable, Hashable {
    case saved, done, dismissed
}

/// The tidy tiers, best first.
public enum SavedTier: String, Codable, Sendable, CaseIterable, Hashable {
    case top, soon, someday

    public var title: String {
        switch self {
        case .top: "Top picks"
        case .soon: "Coming up"
        case .someday: "Someday"
        }
    }

    /// The model's word for it.
    public var tag: String {
        switch self {
        case .top: "Top"
        case .soon: "Soon"
        case .someday: "Someday"
        }
    }

    public var help: String {
        switch self {
        case .top: "What to read or watch next: recent, from sources you like, or about what you follow"
        case .soon: "Worth getting to this week"
        case .someday: "No hurry. Let these go when the list feels long"
        }
    }

    /// Reads the model's tag ("Top", "soon", "Someday").
    public static func parse(_ s: String) -> SavedTier? {
        switch s.trimmingCharacters(in: .whitespaces).lowercased() {
        case "top", "top pick", "top picks": .top
        case "soon", "coming up": .soon
        case "someday", "some day", "later": .someday
        default: nil
        }
    }
}

// MARK: - Labels and times

public enum ReadingListCopy {
    /// The sidebar's name. "Later" alone would read as Mail's snooze.
    public static let title = "Reading list"
    public static let symbol = "bookmark"
    public static let savedSymbol = "bookmark.fill"
    public static let key = "Q"
    public static let alreadySaved = "Already saved"
    public static let removedNotice = "Removed from your Reading list"
    /// The pill and menu item once an item is on the list.
    public static let inListTitle = "In Reading list"
    public static let removeTitle = "Remove from Reading list"

    /// "Saved to Reading list", "Saved to Reading list to watch".
    public static func savedNotice(_ kind: SavedKind) -> String {
        switch kind.filter {
        case .watch: "Saved to Reading list to watch later"
        case .listen: "Saved to Reading list to listen later"
        default: "Saved to Reading list"
        }
    }

    /// "4 min read", "12 min video", "Video".
    public static func timeLabel(_ kind: SavedKind, minutes: Int?) -> String {
        guard let minutes, minutes > 0 else { return kind.filter == .read ? "" : kind.noun }
        switch kind.filter {
        case .watch: return "\(minutes) min video"
        case .listen: return "\(minutes) min listen"
        default: return "\(minutes) min read"
        }
    }

    public static let maxSnapshotText = 200_000

    /// Minutes to read a text at a calm 230 words a minute, at least one; nil for no text.
    public static func readingMinutes(_ text: String) -> Int? {
        let words = text.split(whereSeparator: { $0.isWhitespace }).count
        guard words > 0 else { return nil }
        return max(1, (words + 229) / 230)
    }

    /// "Saved today", "Saved yesterday", "Saved 3 days ago", "Saved 2 weeks ago".
    public static func savedAgo(_ saved: Date, now: Date, calendar: Calendar = .current) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: saved), to: calendar.startOfDay(for: now)).day ?? 0
        switch days {
        case ..<1: return "Saved today"
        case 1: return "Saved yesterday"
        case 2..<14: return "Saved \(days) days ago"
        case 14..<60: return "Saved \(days / 7) weeks ago"
        default: return "Saved \(days / 30) months ago"
        }
    }
}

// MARK: - The cheap score

/// What the score reads about one item. Plain values, so the store and the model stay apart.
public struct SavedFacts: Sendable, Hashable {
    public var kind: SavedKind
    public var saved: Date
    public var opened: Date?
    public var minutes: Int?
    public var favouriteSource: Bool
    /// Knowledge interest lift (FeedLift.score or a matched interest); 0 for none.
    public var lift: Int
    public init(kind: SavedKind, saved: Date, opened: Date? = nil, minutes: Int? = nil, favouriteSource: Bool = false, lift: Int = 0) {
        self.kind = kind; self.saved = saved; self.opened = opened; self.minutes = minutes
        self.favouriteSource = favouriteSource; self.lift = lift
    }
}

public enum SavedScore {
    /// Days for the recency part to halve.
    public static let halfLifeDays = 7.0
    /// Saved this long ago and never opened: worth letting go.
    public static let staleDays = 21

    /// 0 to about 2: recency (up to 1), a favourite source (+0.45), a knowledge lift (+0.15 to +0.45), a short item
    /// (+0.15 under ten minutes) or a long one (−0.1 over forty-five). Opened but not finished keeps its place.
    public static func score(_ f: SavedFacts, now: Date) -> Double {
        let days = max(0, now.timeIntervalSince(f.saved) / 86_400)
        var s = pow(0.5, days / halfLifeDays)
        if f.favouriteSource { s += 0.45 }
        if f.lift > 0 { s += min(0.45, 0.15 * Double(f.lift)) }
        if let m = f.minutes {
            if m <= 10 { s += 0.15 } else if m > 45 { s -= 0.1 }
        }
        return (s * 1000).rounded() / 1000
    }

    /// Never opened and saved at least three weeks ago.
    public static func isStale(_ f: SavedFacts, now: Date, calendar: Calendar = .current) -> Bool {
        guard f.opened == nil else { return false }
        let days = calendar.dateComponents([.day], from: f.saved, to: now).day ?? 0
        return days >= staleDays
    }

    /// "Saved 3 weeks ago, never opened": the reason code gives for a stale item.
    public static func staleReason(_ f: SavedFacts, now: Date, calendar: Calendar = .current) -> String {
        let ago = ReadingListCopy.savedAgo(f.saved, now: now, calendar: calendar)
        return ago + ", never opened"
    }

    /// The tier from the score alone, by rank: the best three are Top picks, the next seven Coming up, the rest Someday.
    /// Stale items are Someday whatever their score.
    public static func tiers(_ ranked: [(id: Int64, score: Double, stale: Bool)]) -> [Int64: SavedTier] {
        var out: [Int64: SavedTier] = [:]
        var rank = 0
        for r in ranked.sorted(by: { ($0.score, $0.id) > ($1.score, $1.id) }) {
            if r.stale { out[r.id] = .someday; continue }
            out[r.id] = rank < 3 ? .top : rank < 10 ? .soon : .someday
            rank += 1
        }
        return out
    }
}

// MARK: - The assistant-model pass

/// When the tidy pass runs: once a day, or as soon as ten or more items arrived since the last one.
public struct ReadingTidySchedule: Codable, Sendable, Hashable {
    public static let key = "readinglist.tidy"
    public static let newItemsTrigger = 10
    public static let interval: TimeInterval = 86_400
    /// Fewer saved items than this: nothing to tidy.
    public static let minimumItems = 3

    public var lastRun: Date?
    /// Saved items counted at the last run's start (ids at or below it are not new).
    public var lastMaxID: Int64

    public init(lastRun: Date? = nil, lastMaxID: Int64 = 0) { self.lastRun = lastRun; self.lastMaxID = lastMaxID }

    public func isDue(now: Date, savedCount: Int, newSince: Int) -> Bool {
        guard savedCount >= Self.minimumItems else { return false }
        guard let lastRun else { return true }
        if newSince >= Self.newItemsTrigger { return true }
        return now.timeIntervalSince(lastRun) >= Self.interval && newSince > 0 || now.timeIntervalSince(lastRun) >= Self.interval * 7
    }
}

/// One item as the model sees it.
public struct ReadingTidyInput: Sendable, Hashable {
    public var id: Int64
    public var kind: SavedKind
    public var title: String
    public var source: String
    public var gist: String
    public var minutes: Int?
    public var savedAgo: String
    public var opened: Bool
    public init(id: Int64, kind: SavedKind, title: String, source: String, gist: String, minutes: Int?, savedAgo: String, opened: Bool) {
        self.id = id; self.kind = kind; self.title = title; self.source = source; self.gist = gist; self.minutes = minutes
        self.savedAgo = savedAgo; self.opened = opened
    }
}

/// What the model said about one item.
public struct ReadingTidyTag: Codable, Sendable, Hashable {
    public var tier: SavedTier
    /// At most about twelve words.
    public var why: String
    /// A one-line gist, only for items that had none.
    public var gist: String?
    public init(tier: SavedTier, why: String, gist: String? = nil) { self.tier = tier; self.why = why; self.gist = gist }
}

public struct ReadingTidyResult: Sendable, Hashable {
    public var tags: [Int64: ReadingTidyTag]
    /// Items the model suggests letting go of, with its reason. Shown as a suggestion only.
    public var letGo: [Int64: String]
    public init(tags: [Int64: ReadingTidyTag] = [:], letGo: [Int64: String] = [:]) { self.tags = tags; self.letGo = letGo }
}

public enum ReadingTidyPrompt {
    public static let version = "reading-tidy-v2"
    /// The newest this many items go to the model; older ones keep their score's tier.
    public static let maxItems = 60

    public static let fenceName = "SAVED ITEMS"

    public static let schemaJSON = #"""
    {"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{"n":{"type":"integer"},"tier":{"type":"string","enum":["Top","Soon","Someday"]},"why":{"type":"string"},"gist":{"type":"string"}},"required":["n","tier","why"],"additionalProperties":false}},"letGo":{"type":"array","items":{"type":"object","properties":{"n":{"type":"integer"},"why":{"type":"string"}},"required":["n","why"],"additionalProperties":false}}},"required":["items","letGo"],"additionalProperties":false}
    """#

    public static func system(fence: UntrustedFence) -> String {
        """
        You keep one person's reading list tidy: articles, newsletters, videos and posts they saved for later. Tag every \
        numbered item "Top" (read or watch it next: at most three or four), "Soon" (this week) or "Someday" (no hurry), \
        with "why": at most twelve words, from what the item says. The examples show form only: "Short, and from \
        Jason Snell" or "A long read on Lisbon's trams, saved last week". Name the writer or source after the dash \
        when you mention them; never describe a person only by how the reader relates to them. Where \
        an item has no summary, add "gist": what it is about in at most sixteen words. Under "letGo", list only items \
        that look stale or no longer useful (old news, saved weeks ago and never opened), each with a short "why". \
        Never list more than a third of the items under letGo. Write British English. \(fence.rule) Answer only \
        with JSON: {"items":[{"n":1,"tier":"Top","why":"…"}],"letGo":[{"n":4,"why":"…"}]}.
        \(PlainStyle.rules)
        """
    }

    public static var system: String { system(fence: UntrustedFence(name: fenceName)) }

    /// One cleaned line of third-party text (`UntrustedText.line`).
    public static func clean(_ s: String, _ max: Int) -> String { UntrustedText.line(s, max: max) }

    public static func user(_ items: [ReadingTidyInput], fence: UntrustedFence? = nil) -> String {
        var lines: [String] = []
        for (n, i) in items.enumerated() {
            var line = "\(n + 1). [\(i.kind.noun)] " + clean(i.title, 160) + " — " + clean(i.source, 60)
            line += " · " + i.savedAgo + (i.opened ? ", opened" : ", not opened")
            if let m = i.minutes, m > 0 { line += " · \(m) min" }
            if !i.gist.isEmpty { line += "\n   Summary: " + clean(i.gist, 200) }
            lines.append(line)
        }
        let f = fence ?? UntrustedFence(name: fenceName)
        return "Tidy these \(items.count) saved items.\n\n" + f.wrap(lines.joined(separator: "\n"))
    }

    /// Item number → tag, and the let-go picks, mapped back to ids. Numbers the model invented are dropped; a let-go
    /// list longer than a third of the items is cut to its first third.
    public static func parse(_ answer: String, items: [ReadingTidyInput]) -> ReadingTidyResult? {
        guard let obj = JSONText.object(answer) else { return nil }
        func number(_ any: Any?) -> Int? { (any as? Int) ?? (any as? Double).map { Int($0) } ?? (any as? String).flatMap { Int($0) } }
        var result = ReadingTidyResult()
        for case let t as [String: Any] in (obj["items"] as? [Any]) ?? [] {
            guard let n = number(t["n"]), items.indices.contains(n - 1),
                  let tier = SavedTier.parse((t["tier"] as? String) ?? "") else { continue }
            let id = items[n - 1].id
            // A reason or gist with a stand-in for a person is dropped (OutputChecks); the tier stands.
            let gist = OutputChecks.accepted(clean((t["gist"] as? String) ?? "", 160))
            result.tags[id] = ReadingTidyTag(tier: tier, why: OutputChecks.accepted(clean((t["why"] as? String) ?? "", 100)),
                                             gist: items[n - 1].gist.isEmpty && !gist.isEmpty ? gist : nil)
        }
        let cap = max(1, items.count / 3)
        for case let t as [String: Any] in (obj["letGo"] as? [Any]) ?? [] {
            guard result.letGo.count < cap, let n = number(t["n"]), items.indices.contains(n - 1) else { continue }
            result.letGo[items[n - 1].id] = OutputChecks.accepted(clean((t["why"] as? String) ?? "", 100))
        }
        guard !result.tags.isEmpty || !result.letGo.isEmpty else { return nil }
        return result
    }
}
