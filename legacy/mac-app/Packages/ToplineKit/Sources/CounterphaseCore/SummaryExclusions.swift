// Automatic summaries switched off (9 December 2026, 0.1.2): the reader can say "no gists" for a kind of item (X posts,
// videos, podcasts…), one source (a feed) or one account or writer (@levelsio). Excluded items are never sent to the
// summary model and show no automatic summary, Grok's included; Ask about this item stays available, since asking is
// the reader's own choice. Kept in the `setting` table under `key`; the reader's `…` menu toggles it and Settings →
// Feeds & Podcasts lists what is off.

import Foundation

/// The kinds of item a summary can be switched off for.
public enum SummaryContentType: String, Codable, Sendable, Hashable, CaseIterable {
    case xPosts, videos, podcasts, socialPosts, articles, newsletters

    /// Plural, for "Turn off summaries for X posts".
    public var title: String {
        switch self {
        case .xPosts: "X posts"
        case .videos: "videos"
        case .podcasts: "podcasts"
        case .socialPosts: "social posts"
        case .articles: "articles"
        case .newsletters: "newsletters"
        }
    }
}

public struct SummaryExclusions: Codable, Sendable, Hashable {
    public static let key = "feeds.summaryExclusions"

    /// One excluded source or author: what it is matched by, and the name shown.
    public struct Entry: Codable, Sendable, Hashable {
        /// A source: its feed address. An author: the folded name or "@handle".
        public var key: String
        public var name: String
        public init(key: String, name: String) { self.key = key; self.name = name }
    }

    public var types: [SummaryContentType]
    public var sources: [Entry]
    public var authors: [Entry]

    public init(types: [SummaryContentType] = [], sources: [Entry] = [], authors: [Entry] = []) {
        self.types = types; self.sources = sources; self.authors = authors
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // An unknown type from a newer build is dropped, not fatal.
        types = (try c.decodeIfPresent([String].self, forKey: .types) ?? []).compactMap(SummaryContentType.init(rawValue:))
        sources = try c.decodeIfPresent([Entry].self, forKey: .sources) ?? []
        authors = try c.decodeIfPresent([Entry].self, forKey: .authors) ?? []
    }

    public var isEmpty: Bool { types.isEmpty && sources.isEmpty && authors.isEmpty }

    /// Lower-cased and trimmed; "@" kept, so a handle never matches a display name that happens to be the same word.
    public static func fold(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    public func excludes(type: SummaryContentType) -> Bool { types.contains(type) }
    public func excludes(source: String) -> Bool { !source.isEmpty && sources.contains { $0.key == Self.fold(source) } }
    public func excludes(author: String) -> Bool { !Self.fold(author).isEmpty && authors.contains { $0.key == Self.fold(author) } }

    /// True when any of the item's type, source or authors is switched off.
    public func excludes(type: SummaryContentType?, source: String, authors names: [String]) -> Bool {
        if let type, excludes(type: type) { return true }
        if excludes(source: source) { return true }
        return names.contains { excludes(author: $0) }
    }

    public mutating func set(type: SummaryContentType, off: Bool) {
        types.removeAll { $0 == type }
        if off { types.append(type) }
    }

    public mutating func set(source: String, name: String, off: Bool) {
        let k = Self.fold(source)
        guard !k.isEmpty else { return }
        sources.removeAll { $0.key == k }
        if off { sources.append(Entry(key: k, name: name)) }
    }

    public mutating func set(author: String, name: String, off: Bool) {
        let k = Self.fold(author)
        guard !k.isEmpty else { return }
        authors.removeAll { $0.key == k }
        if off { authors.append(Entry(key: k, name: name)) }
    }

    /// The menu's words: "Turn off summaries for X posts" or "Turn on summaries for X posts".
    public static func menuTitle(off: Bool, _ what: String) -> String {
        (off ? "Turn on summaries for " : "Turn off summaries for ") + what
    }
}
