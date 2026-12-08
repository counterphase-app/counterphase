// Calm / Balanced / Show more filtering strictness for Mail and Feeds (0.1.1):
// lets each user decide how aggressively Counterphase caps priority sections ("Matters now" in Mail, "New / For you"
// in Feeds) and folds the rest away. Everything remains one click away in the folded groups.

import Foundation

public enum FeedCalmness: String, CaseIterable, Sendable, Hashable, Codable {
    case calm
    case balanced
    case showMore

    public static let mailKey = "counterphase.mail.calmness.v1"
    public static let feedsKey = "counterphase.feeds.calmness.v1"

    public var label: String {
        switch self {
        case .calm: "Calm"
        case .balanced: "Balanced"
        case .showMore: "Show more"
        }
    }

    public var mailDescription: String {
        switch self {
        case .calm: "Shows at most 2 new cards and 3 recent rows up front; the rest folds neatly below."
        case .balanced: "Shows 3 new cards and 5 recent rows up front (default)."
        case .showMore: "Shows up to 6 new cards and 10 recent rows before folding."
        }
    }

    public var feedsDescription: String {
        switch self {
        case .calm: "Strictest filter: keeps New and Today's digest short so Feeds never feels overwhelming."
        case .balanced: "Shows 4 new cards and 8 digest rows up front (default)."
        case .showMore: "Shows up to 8 new cards and 14 digest rows before folding."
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
        case .calm: (newCards: 2, digestRows: 4, recentRows: 3)
        case .balanced: (newCards: 4, digestRows: 8, recentRows: 6)
        case .showMore: (newCards: 8, digestRows: 14, recentRows: 12)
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
}
