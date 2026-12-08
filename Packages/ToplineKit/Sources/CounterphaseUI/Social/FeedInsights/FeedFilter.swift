// What the Feeds list shows: everything, or the items of one trending topic. The list applies `FeedFilter.apply` to
// its items before it builds rows; the insights bar sets it (click a topic) and clears it (click again, or Clear).

import Foundation

public enum FeedFilter: Sendable, Hashable {
    case all
    /// One trending topic: its id, the name shown ("iPhone 18 reviews") and exactly the items of its cluster.
    case topic(id: String, title: String, ids: Set<Int64>)

    public static func topic(_ t: FeedTopic) -> FeedFilter { .topic(id: t.id, title: t.name, ids: Set(t.itemIDs)) }

    /// The items to show, or nil for all.
    public var ids: Set<Int64>? {
        switch self {
        case .all: nil
        case .topic(_, _, let ids): ids
        }
    }

    public var topicID: String? { if case .topic(let id, _, _) = self { id } else { nil } }
    public var isActive: Bool { self != .all }

    public func apply(_ items: [SocialItem]) -> [SocialItem] {
        guard let ids else { return items }
        return items.filter { ids.contains($0.id) }
    }
}
