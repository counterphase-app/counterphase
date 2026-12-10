// Calm / Balanced / Show more filtering strictness for Mail, Feeds (0.1.1) and the Brief (0.1.2):
// lets each user decide how aggressively Counterphase caps priority sections ("Matters now" in Mail, "New / For you"
// in Feeds) and folds the rest away. Everything remains one click away in the folded groups.

import Foundation

public enum FeedCalmness: String, CaseIterable, Sendable, Hashable, Codable {
    case calm
    case balanced
    case showMore

    public static let mailKey = "counterphase.mail.calmness.v1"
    public static let feedsKey = "counterphase.feeds.calmness.v1"
    /// The Brief's own density (0.1.2): how many mail, feed and reminder items each panel takes.
    public static let briefKey = "counterphase.brief.calmness.v1"

    public var label: String {
        switch self {
        case .calm: "Calm"
        case .balanced: "Balanced"
        case .showMore: "Show more"
        }
    }

    public var mailDescription: String {
        switch self {
        case .calm: "Shows at most 2 new cards, 3 recent rows and 3 worth-reading rows up front; the rest folds neatly below."
        case .balanced: "Shows 3 new cards, 5 recent rows and 5 worth-reading rows up front (default)."
        case .showMore: "Shows up to 6 new cards, 10 recent rows and 8 worth-reading rows before folding."
        }
    }

    public var feedsDescription: String {
        switch self {
        case .calm: "Strictest filter: Favourites and For you show 3 items each, keeping each source to its best pick before folding."
        case .balanced: "Favourites and For you show 5 items each, up to 2 per source before folding (default)."
        case .showMore: "Favourites and For you show up to 10 items each, up to 4 per source before folding."
        }
    }

    public var mailCaps: (newCards: Int, recentRows: Int, readingRows: Int) {
        switch self {
        case .calm: (newCards: 2, recentRows: 3, readingRows: 3)
        case .balanced: (newCards: 3, recentRows: 5, readingRows: 5)
        case .showMore: (newCards: 6, recentRows: 10, readingRows: 8)
        }
    }

    public var feedCaps: (newCards: Int, digestRows: Int, recentRows: Int) {
        switch self {
        case .calm: (newCards: 3, digestRows: 4, recentRows: 3)
        case .balanced: (newCards: 5, digestRows: 8, recentRows: 6)
        case .showMore: (newCards: 10, digestRows: 14, recentRows: 12)
        }
    }

    /// Items Favourites and For you show in Feeds before "Show N more" (Balanced keeps the long-standing 5).
    public var feedTierCap: Int { feedCaps.newCards }

    /// Items from one source shown in Favourites and For you before overflow folds into "N more from …".
    /// Balanced keeps the long-standing 2; Calm limits prolific channels to their best pick (2 only with a second
    /// explicit relevance match); Show more allows up to 4.
    public var feedSourceCap: Int {
        switch self {
        case .calm: 1
        case .balanced: 2
        case .showMore: 4
        }
    }

    public var briefDescription: String {
        switch self {
        case .calm: "The Brief keeps each panel to its essentials."
        case .balanced: "The Brief's usual amount in each panel (default)."
        case .showMore: "The Brief shows more mail, feed picks and reminders in each panel."
        }
    }

    /// The Brief's caps for this mode: Balanced keeps `base` (counterphase.toml `[brief.caps]` included); Calm takes
    /// one fewer mail, feed pick and reminder (never below one); Show more takes up to twice as many.
    public func briefCaps(_ base: [String: Int]) -> [String: Int] {
        guard self != .balanced else { return base }
        var out = base
        for name in Self.briefScaled {
            guard let n = base[name] else { continue }
            out[name] = self == .calm ? max(1, n - 1) : n * 2
        }
        return out
    }

    /// The Brief panels calmness scales; events and agents always show in full.
    static let briefScaled = ["mail", "feeds", "reminders"]

    /// The short line a menu shows under the current mode, per list.
    public func description(forKey key: String) -> String {
        switch key {
        case Self.mailKey: mailDescription
        case Self.briefKey: briefDescription
        default: feedsDescription
        }
    }

    public static func load(forKey key: String, defaults: UserDefaults = .standard) -> FeedCalmness {
        defaults.string(forKey: key).flatMap(FeedCalmness.init(rawValue:)) ?? .balanced
    }

    public static func save(_ value: FeedCalmness, forKey key: String, defaults: UserDefaults = .standard) {
        defaults.set(value.rawValue, forKey: key)
    }

    public static var currentMail: FeedCalmness { load(forKey: mailKey) }
    public static var currentFeeds: FeedCalmness { load(forKey: feedsKey) }
    public static var currentBrief: FeedCalmness { load(forKey: briefKey) }
}
