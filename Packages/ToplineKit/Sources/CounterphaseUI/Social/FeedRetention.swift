// Keep the reader's mind clear (owner, 3 December 2026: "Huge lists and unread items are stressful"). Feeds keeps items
// for a chosen window (Settings → Feeds → Keep items for: 2, 3, 5, 7, 14 or 30 days, 7 by default); older ones leave
// the lists at once and are deleted from this Mac `graceDays` later. Saved items, items in the Reading list and items
// kept while you were away stay. Mail's matching window (`MailRetention`) only hides older read or unimportant mail
// from Counterphase's lists; nothing is deleted on the server. Feed categories (`FeedCategory`) filter the list and
// can be hidden entirely.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore

// MARK: - Feeds: how long items stay

public enum FeedRetention {
    /// The choices Settings offers, in days.
    public static let choices = [2, 3, 5, 7, 14, 30]
    public static let defaultDays = 7
    /// The `setting` key (JSON integer).
    public static let key = "feeds.keepDays"
    /// Out of the window, an item waits this long (hidden) before it is deleted: a longer window brings it back, and
    /// the model can keep it while you were away.
    public static let graceDays = 3
    /// At most this many items are kept while you were away, at most two per feed.
    public static let awayCap = 5
    /// `meta` keys: when the reader was last here, and (pending) the start of an absence longer than the window.
    public static let lastActiveKey = "feeds.lastActive"
    public static let awaySinceKey = "feeds.awaySince"

    /// The window in force; a stored value that is not a choice falls back to the default.
    public static func days(_ db: Database) -> Int {
        guard let raw = try? String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?", arguments: [key]),
              let n = Int(raw.trimmingCharacters(in: .whitespacesAndNewlines)), choices.contains(n) else { return defaultDays }
        return n
    }

    public static func days(_ store: CounterphaseStore) -> Int { (try? store.db.read { days($0) }) ?? defaultDays }

    public static func set(_ days: Int, in store: CounterphaseStore) throws {
        try store.setSetting(key, String(choices.contains(days) ? days : defaultDays))
    }

    /// Items published before this leave the lists.
    public static func cutoff(days: Int, now: Date) -> Int64 { Int64(now.timeIntervalSince1970) - Int64(days * 86_400) }
    /// Items published before this are deleted (and a fetch does not store them).
    public static func purgeCutoff(days: Int, now: Date) -> Int64 { cutoff(days: days + graceDays, now: now) }

    /// "3 days", "1 week", "2 weeks", "30 days".
    public static func label(_ days: Int) -> String {
        switch days {
        case 7: "1 week"
        case 14: "2 weeks"
        default: "\(days) days"
        }
    }

    /// The reader came back (the app became active, or a fetch while it is in front). Returns the start of an absence
    /// longer than the window, when there was one: the model may then keep a few items it rated highly.
    public static func away(lastActive: Date?, now: Date, days: Int) -> Date? {
        guard let lastActive, now.timeIntervalSince(lastActive) > TimeInterval(days * 86_400) else { return nil }
        return lastActive
    }

    /// Records activity; an absence longer than the window leaves `awaySinceKey` for the next ranking pass.
    @discardableResult
    public static func noteActivity(_ store: CounterphaseStore, now: Date) -> Date? {
        let last = (try? store.meta(lastActiveKey, as: Double.self)).flatMap { $0 }.map { Date(timeIntervalSince1970: $0) }
        let since = away(lastActive: last, now: now, days: days(store))
        if let since { try? store.setMeta(awaySinceKey, since.timeIntervalSince1970) }
        try? store.setMeta(lastActiveKey, now.timeIntervalSince1970)
        return since
    }

    /// The absence waiting for its pass, if any; taking it clears it.
    public static func takeAway(_ store: CounterphaseStore) -> Date? {
        guard let t = (try? store.meta(awaySinceKey, as: Double.self)).flatMap({ $0 }), t > 0 else { return nil }
        try? store.setMeta(awaySinceKey, 0.0)
        return Date(timeIntervalSince1970: t)
    }

    /// SQL: the item stays whatever its age (saved, in the Reading list, kept while you were away). `i` is feed_item.
    /// An episode with an unfinished position (being heard, or paused part way) stays too (8 December 2026).
    static let keptSQL = """
        (i.saved = 1 OR COALESCE(i.kept_until, 0) > ?
          OR i.id IN (SELECT feed_item_id FROM saved_item WHERE status = 'saved' AND feed_item_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM episode_progress ep WHERE ep.ref = 'feed:' || i.feed_id || ':' || i.id AND ep.finished IS NULL))
        """
}

/// A show's latest episodes stay in Feeds whatever their age (8 December 2026: a show just followed showed nothing
/// to play until it published again, since older episodes fell outside "Keep items for").
public enum PodcastShelf {
    /// How many of a show's newest episodes are kept.
    public static let count = 10

    /// The guids of the newest `count` entries (undated ones count as now, as `record` stores them).
    static func latest(_ entries: [FeedEntry], now: Date) -> Set<String> {
        let sorted = entries.sorted { ($0.published ?? now) > ($1.published ?? now) }
        return Set(sorted.prefix(count).map(\.guid))
    }

    /// SQL: the ids of each podcast feed's newest `count` stored episodes.
    static let sql = """
        SELECT s.id FROM (SELECT x.id, ROW_NUMBER() OVER (PARTITION BY x.feed_id ORDER BY x.published DESC, x.id DESC) AS n
          FROM feed_item x JOIN feed f ON f.id = x.feed_id WHERE f.kind = 'podcast') AS s WHERE s.n <= \(count)
        """
}

// MARK: - Feeds: categories

/// The Feeds list's filter (All, News, Videos, Podcasts, Social, X), and the categories Settings → Feeds can hide.
/// X (0.1.2) narrows Social to X posts only; it is a filter, never an item's own category.
public enum FeedCategory: String, CaseIterable, Sendable, Hashable, Identifiable {
    case all, news, videos, podcasts, social, x
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .all: "All"
        case .news: "News"
        case .videos: "Videos"
        case .podcasts: "Podcasts"
        case .social: "Social"
        case .x: "X"
        }
    }

    /// What the chip's hover says.
    public var help: String {
        switch self {
        case .all: "Everything you follow"
        case .news: "Sites, blogs, newsletters, Hacker News and news topics"
        case .videos: "YouTube and other video feeds"
        case .podcasts: "Podcast episodes"
        case .social: "Posts from X, Mastodon and Bluesky"
        case .x: "Only posts from X"
        }
    }

    /// The categories an item can be in (not `all`, not `x`); Settings → Feeds can hide these.
    public static let kinds: [FeedCategory] = [.news, .videos, .podcasts, .social]
    /// The chips the list may offer after All, in order.
    public static let filters: [FeedCategory] = kinds + [.x]

    /// A post from X: Favourite people on X via Grok, or a post whose link is on x.com or twitter.com.
    public static func isX(_ i: SocialItem) -> Bool {
        if i.x != nil || i.isGrokFavourites { return true }
        guard of(i) == .social, let host = i.siteHost else { return false }
        return ["x.com", "twitter.com", "mobile.twitter.com"].contains(host)
    }

    public static func of(_ i: SocialItem) -> FeedCategory {
        switch i.source {
        case .telegramChannel, .telegramMessages: return .social
        case .grokResearch: return SocialModel.isGrokFavourites(i) ? .social : .news
        case .standard: break
        }
        // Only items with playable audio belong in Podcasts (Substack/blog feeds that carried `<itunes:...>` tags or a
        // single stray episode stay in News for their text posts).
        if i.episode != nil { return .podcasts }
        switch i.kind {
        case .video: return .videos
        case .podcast: return .news
        case .post: return .social
        case .blog, .hackernews, .newsletter, .topic: return .news
        }
    }

    public func contains(_ i: SocialItem) -> Bool {
        switch self {
        case .all: true
        case .x: Self.isX(i)
        default: Self.of(i) == self
        }
    }

    /// "No videos right now."
    public var empty: String {
        switch self {
        case .all: "Nothing here right now."
        case .news: "No news right now."
        case .videos: "No videos right now."
        case .podcasts: "No podcast episodes right now."
        case .social: "No posts right now."
        case .x: "No posts from X right now."
        }
    }
}

/// Where the filter and the hidden categories are remembered (UserDefaults, this Mac).
public enum FeedCategorySettings {
    public static let filterKey = "counterphase.feeds.category"
    public static let hiddenKey = "counterphase.feeds.hiddenCategories"

    public static func hidden(_ defaults: UserDefaults) -> Set<FeedCategory> {
        Set((defaults.stringArray(forKey: hiddenKey) ?? []).compactMap(FeedCategory.init(rawValue:)).filter { FeedCategory.kinds.contains($0) })
    }

    public static func setHidden(_ hidden: Set<FeedCategory>, _ defaults: UserDefaults) {
        defaults.set(hidden.filter { FeedCategory.kinds.contains($0) }.map(\.rawValue).sorted(), forKey: hiddenKey)
    }
}

// MARK: - Mail: how long mail shows in Counterphase's lists

/// Settings → Mail → "Show mail in Counterphase's lists for". Only Counterphase's lists: the mailbox keeps everything
/// and search still finds it. Pinned mail, Still to do, mail you put off (Later) and unread mail that matters stay.
public enum MailRetention {
    public static let choices = FeedRetention.choices
    public static let defaultDays = 7
    /// The `setting` key (JSON integer).
    public static let key = "mail.listDays"

    public static func days(_ store: CounterphaseStore) -> Int {
        guard let raw = try? store.setting(key), let n = Int(raw.trimmingCharacters(in: .whitespacesAndNewlines)), choices.contains(n)
        else { return defaultDays }
        return n
    }

    public static func set(_ days: Int, in store: CounterphaseStore) throws {
        try store.setSetting(key, String(choices.contains(days) ? days : defaultDays))
    }

    /// Stays in the lists whatever its age.
    public static func keeps(_ m: MailItem) -> Bool { m.pinned || m.todo || m.later != nil || (m.unread && m.matters) }

    /// The mail the lists show: older read or unimportant mail leaves, the rest stays.
    public static func listed(_ items: [MailItem], days: Int, now: Timestamp) -> [MailItem] {
        let cutoff = now - days * 86_400
        return items.filter { $0.ts >= cutoff || keeps($0) }
    }
}
