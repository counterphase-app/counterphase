// Resolves an Omnibar filter against live Feeds items on this Mac (Omnibar v3, 9 December 2026;
// docs/proposals/2026-12-09-omnibar-v3-universal-clarify-fable.md §3). The twin of `OmnibarMailResolver`:
// deterministic, local-only, no model and no network. Only live `SocialModel.items` are candidates (already-archived
// items are never candidates). Newest first by `(published, id)`, capped at `OmnibarActionCatalog.mailCap` (100).

import Foundation
import CounterphaseCore

/// What one filter found in Feeds. The ids are fixed when the card appears, so items that arrive later are never included.
public struct OmnibarFeedMatch: Sendable, Hashable {
    /// Newest first, at most the cap.
    public var items: [SocialItem]
    /// How many matched before the cap.
    public var total: Int

    public var capped: Bool { total > items.count }
    public var isEmpty: Bool { items.isEmpty }
}

public enum OmnibarFeedResolver {
    /// The live feed items `filter` means, newest first, capped. When `filter.this` is true, resolves directly to
    /// `openItem` (supplied by Swift, never by the model) if it is still in `items`.
    public static func resolve(_ filter: OmnibarMailFilter, in items: [SocialItem], now: Date, calendar: Calendar,
                               openItem: SocialItem? = nil, cap: Int = OmnibarActionCatalog.mailCap) -> OmnibarFeedMatch {
        guard !filter.isEmpty else { return OmnibarFeedMatch(items: [], total: 0) }
        // Mail-only criteria never match feed items.
        if filter.heldOnly { return OmnibarFeedMatch(items: [], total: 0) }
        if let c = filter.category, c != .newsletter { return OmnibarFeedMatch(items: [], total: 0) }

        if filter.this {
            guard let open = openItem, open.id > 0, items.contains(where: { $0.id == open.id }) else {
                return OmnibarFeedMatch(items: [], total: 0)
            }
            return OmnibarFeedMatch(items: [open], total: 1)
        }
        if let n = filter.newest, !filter.hasSpecificCriterion, n > OmnibarActionCatalog.maxBareNewest {
            return OmnibarFeedMatch(items: [], total: 0)
        }

        let arrival = filter.arrival(now: now, calendar: calendar)
        let from = filter.from.map(OmnibarMailResolver.terms) ?? []
        let about = filter.about.map(OmnibarMailResolver.terms) ?? []
        var seen = Set<Int64>()
        let found = items.filter { item in
            guard item.id > 0, seen.insert(item.id).inserted else { return false }
            return matches(item, filter: filter, arrival: arrival, from: from, about: about)
        }.sorted { ($0.published, $0.id) > ($1.published, $1.id) }

        let hardCap = max(0, min(cap, OmnibarActionCatalog.mailCap))
        if let n = filter.newest {
            let requested = max(0, min(n, OmnibarActionCatalog.mailCap))
            let taken = Array(found.prefix(min(requested, hardCap)))
            return OmnibarFeedMatch(items: taken, total: min(found.count, requested))
        }
        return OmnibarFeedMatch(items: Array(found.prefix(hardCap)), total: found.count)
    }

    static func matches(_ item: SocialItem, filter f: OmnibarMailFilter, arrival: Range<Timestamp>, from: [String], about: [String]) -> Bool {
        if f.category == .newsletter, item.kind != .newsletter { return false }
        if let media = f.media, !matchesMedia(item, media) { return false }
        let ts = Timestamp(item.published.timeIntervalSince1970)
        if !arrival.contains(ts) { return false }
        if f.unreadOnly, item.seen { return false }
        if let d = f.domain {
            let hosts = [item.siteHost, item.link?.host(percentEncoded: false)?.lowercased(), item.iconHost?.lowercased()].compactMap { $0 }
            guard hosts.contains(where: { $0 == d || $0.hasSuffix("." + d) }) else { return false }
        }
        if f.from != nil {
            guard !from.isEmpty,
                  OmnibarMailResolver.contains(all: from, in: OmnibarMailResolver.tokens(item.sourceTitle + " " + item.creator + " " + item.label))
            else { return false }
        }
        if f.about != nil {
            guard !about.isEmpty,
                  OmnibarMailResolver.contains(all: about, in: OmnibarMailResolver.tokens(item.title + " " + item.gist))
            else { return false }
        }
        return true
    }

    static func matchesMedia(_ item: SocialItem, _ media: OmnibarFeedMedia) -> Bool {
        let isVideo = item.kind == .video || item.videoID != nil
        switch media {
        case .video: return isVideo
        case .podcast: return item.kind == .podcast
        case .post: return item.kind == .post
        case .article: return !isVideo && item.kind != .podcast && item.kind != .post
        }
    }
}
