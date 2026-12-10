// How Mail and Feeds organise their lists (0.1.2): Important & recent (the ranked tiers, as before), By topic or By
// author / source. The choice is remembered per list on this Mac; a quiet menu in each header switches it. Grouping is
// deterministic: newest group first, newest item first inside it, and "Other" (no topic) always last.

import Foundation

public enum FeedOrganizationMode: String, CaseIterable, Sendable, Hashable, Codable, Identifiable {
    /// Importance or priority, then time: the tiers Mail and Feeds have always shown (default).
    case importantRecent
    /// One group per topic, "Other" for items without one.
    case byTopic
    /// One group per author, sender or source.
    case byAuthor

    public static let mailKey = "counterphase.mail.organization.v1"
    public static let feedsKey = "counterphase.feeds.organization.v1"

    public var id: String { rawValue }

    /// The menu's short title in Feeds.
    public var label: String {
        switch self {
        case .importantRecent: "Important & recent"
        case .byTopic: "By topic"
        case .byAuthor: "By author or source"
        }
    }

    /// Mail says "sender" rather than "author or source".
    public var mailLabel: String { self == .byAuthor ? "By sender" : label }

    public var symbol: String {
        switch self {
        case .importantRecent: "sparkles"
        case .byTopic: "number"
        case .byAuthor: "person.2"
        }
    }

    /// What the menu item's hover says.
    public var help: String {
        switch self {
        case .importantRecent: "What matters first, then the newest"
        case .byTopic: "One group per topic, newest first; untagged items under Other"
        case .byAuthor: "One group per author, sender or source, newest first"
        }
    }

    public static func load(forKey key: String, defaults: UserDefaults = .standard) -> FeedOrganizationMode {
        defaults.string(forKey: key).flatMap(FeedOrganizationMode.init(rawValue:)) ?? .importantRecent
    }

    public static func save(_ value: FeedOrganizationMode, forKey key: String, defaults: UserDefaults = .standard) {
        defaults.set(value.rawValue, forKey: key)
    }
}

/// Mail's organisation shares Feeds' three modes.
public typealias MailOrganizationMode = FeedOrganizationMode

/// Groups a list by a key, for the By topic and By author modes.
public enum OrganizedGroups {
    /// The key of the bucket for items without one; its label is `otherLabel`.
    public static let otherKey = "*other"
    public static let otherLabel = "Other"

    public struct Group<Item> {
        public var key: String
        public var label: String
        public var items: [Item]
    }

    /// Case- and accent-insensitive, trimmed: "Café " and "cafe" share a group.
    public static func fold(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    /// - Parameters:
    ///   - name: the group's name for an item; nil or blank puts it under Other.
    ///   - date: newer sorts first, inside a group and between groups (by each group's newest item).
    ///   - tie: a stable tie-break for items of the same date (larger first), e.g. the id.
    /// - Returns: groups newest first, Other last; each group's label is the name as its newest item spells it.
    public static func group<Item, Stamp: Comparable, Tie: Comparable>(_ items: [Item], name: (Item) -> String?,
                                                                         date: (Item) -> Stamp, tie: (Item) -> Tie) -> [Group<Item>] {
        let newestFirst = { (a: Item, b: Item) -> Bool in
            let da = date(a), db = date(b)
            return da != db ? da > db : tie(a) > tie(b)
        }
        var order: [String] = []
        var buckets: [String: Group<Item>] = [:]
        for item in items.sorted(by: newestFirst) {
            let raw = name(item)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let key = raw.isEmpty ? otherKey : fold(raw)
            if buckets[key] == nil {
                order.append(key)
                buckets[key] = Group(key: key, label: raw.isEmpty ? otherLabel : raw, items: [])
            }
            buckets[key]?.items.append(item)
        }
        // Items arrive newest first, so `order` is already by each group's newest item; Other moves to the end.
        let named = order.filter { $0 != otherKey }.compactMap { buckets[$0] }
        return named + (buckets[otherKey].map { [$0] } ?? [])
    }
}

/// Settings → Feeds & Podcasts and the Trending header: whether "Trending in your feed" shows (default: shown).
public enum FeedTrendingSettings {
    public static let key = "counterphase.feeds.showTrending.v1"

    public static func isShown(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: key) as? Bool ?? true
    }

    public static func set(_ shown: Bool, _ defaults: UserDefaults = .standard) {
        defaults.set(shown, forKey: key)
    }
}
