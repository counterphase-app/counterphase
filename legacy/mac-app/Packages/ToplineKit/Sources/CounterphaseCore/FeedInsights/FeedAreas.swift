// Trending by area (3 December 2026, owner: "a row of small filter pills generated on the fly from what's actually in
// the feed"). Each item gets a broad area in code: its feed's label (the OPML/file folder) counts most, then hints in
// the source's name or site, then keyword hits in its title and summary. A group takes the area most of its items
// have; a group the code cannot place is labelled by the model in the same naming call (FeedTrendNaming.area). An area
// becomes a pill when it has `minItems` items from `minSources` sources in the window; at most `maxPills`, busiest first.

import Foundation

public enum FeedArea: String, CaseIterable, Sendable, Hashable, Codable, Identifiable {
    case tech, finance, politics, science, sport, culture, world
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .tech: "Tech"
        case .finance: "Finance"
        case .politics: "Politics"
        case .science: "Science"
        case .sport: "Sport"
        case .culture: "Culture"
        case .world: "World"
        }
    }

    /// Words in a feed's label (folder) that place it.
    var labelWords: [String] {
        switch self {
        case .tech: ["tech", "technology", "dev", "programming", "software", "computing", "apple", "ai", "gadgets", "security"]
        case .finance: ["finance", "business", "markets", "economy", "economics", "money", "investing", "crypto"]
        case .politics: ["politics", "policy", "government", "elections"]
        case .science: ["science", "research", "space", "health", "climate", "nature"]
        case .sport: ["sport", "sports", "football", "soccer", "tennis", "cycling", "f1", "formula 1", "rugby", "cricket"]
        case .culture: ["culture", "arts", "art", "film", "films", "movies", "music", "books", "games", "gaming", "tv", "design"]
        case .world: ["world", "international", "global", "geopolitics"]
        }
    }

    /// Hints in a source's name or site.
    var sourceHints: [String] {
        switch self {
        case .tech: ["tech", "verge", "wired", "ars technica", "arstechnica", "9to5", "macrumors", "engadget", "hacker news", "ycombinator",
                     "github", "developer", "android", "apple", "gizmodo", "anandtech", "stratechery", "techmeme", "slashdot"]
        case .finance: ["finance", "financial", "bloomberg", "markets", "wsj", "economist", "money", "fortune", "marketwatch", "investor",
                        "ft.com", "business", "crypto", "coindesk"]
        case .politics: ["politic", "politico", "the hill", "parliament", "policy"]
        case .science: ["science", "nature.com", "new scientist", "newscientist", "quanta", "nasa", "phys.org", "scientific", "space.com"]
        case .sport: ["sport", "espn", "football", "soccer", "athletic", "tennis", "cycling", "f1", "formula1", "rugby", "cricket", "nba", "nfl"]
        case .culture: ["film", "cinema", "music", "pitchfork", "variety", "hollywood", "books", "review of books", "polygon", "kotaku",
                        "art", "design", "culture", "theatre", "letterboxd"]
        case .world: ["world", "reuters", "al jazeera", "aljazeera", "associated press", "apnews", "foreign", "global"]
        }
    }

    /// Words in a title or summary (stems as FeedTerms makes them, lower-case).
    var keywords: Set<String> {
        switch self {
        case .tech: ["ai", "software", "app", "iphone", "android", "google", "microsoft", "openai", "chip", "chips", "gpu", "nvidia",
                     "startup", "developer", "code", "programming", "cloud", "cyber", "cybersecurity", "hack", "hacker", "robot",
                     "linux", "macos", "ios", "browser", "model", "llm", "chatbot", "laptop", "smartphone", "silicon", "tesla",
                     "data", "privacy", "encryption", "api", "open source", "server", "algorithm", "semiconductor", "apple"]
        case .finance: ["market", "stock", "share", "investor", "bank", "inflation", "rate", "earning", "revenue", "profit", "crypto",
                        "bitcoin", "economy", "economic", "ipo", "fund", "tariff", "trade", "price", "valuation", "dollar", "euro",
                        "recession", "gdp", "central bank", "fed", "bond", "merger", "acquisition", "billion"]
        case .politics: ["election", "government", "minister", "parliament", "senate", "congress", "president", "vote", "voter",
                         "policy", "party", "law", "court", "supreme court", "campaign", "democrat", "republican", "labour", "tory",
                         "conservative", "bill", "white house", "mp", "prime minister", "regulator", "regulation", "lawsuit"]
        case .science: ["study", "research", "researcher", "scientist", "space", "nasa", "climate", "specy", "physics", "biology",
                        "medicine", "vaccine", "telescope", "fossil", "planet", "gene", "genetic", "cancer", "brain", "disease",
                        "experiment", "quantum", "asteroid", "mars", "moon", "ocean", "evolution", "health"]
        case .sport: ["match", "league", "football", "cup", "champion", "championship", "tennis", "goal", "season", "coach",
                      "olympic", "olympics", "race", "nba", "nfl", "cricket", "rugby", "final", "tournament", "player", "transfer",
                      "striker", "grand prix", "f1", "wimbledon", "premier league", "fifa", "uefa", "medal"]
        case .culture: ["film", "movie", "album", "music", "book", "novel", "art", "festival", "tv", "series", "netflix", "game",
                        "theatre", "concert", "band", "singer", "actor", "director", "museum", "exhibition", "trailer", "oscar",
                        "award", "song", "author", "gaming", "nintendo", "playstation", "xbox"]
        case .world: ["war", "ukraine", "russia", "china", "israel", "gaza", "eu", "un", "nato", "refugee", "ceasefire", "summit",
                      "border", "sanction", "diplomat", "embassy", "military", "troop", "missile", "iran", "india", "africa",
                      "protest", "earthquake", "flood", "humanitarian"]
        }
    }

    public init?(model raw: String) {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let a = FeedArea.allCases.first(where: { $0.rawValue == t || $0.title.lowercased() == t }) else { return nil }
        self = a
    }
}

/// An area pill: how much of the window is in it.
public struct FeedAreaPool: Sendable, Hashable {
    public var area: FeedArea
    /// Items in the area, newest first (the window's items only).
    public var itemIDs: [Int64]
    public var sources: Int
}

public enum FeedAreas {
    public static let minItems = 4
    public static let minSources = 2
    public static let maxPills = 6

    /// The item's area from its feed's label, its source and its words; nil when nothing points clearly one way.
    public static func area(_ item: FeedDigestItem) -> FeedArea? {
        var score: [FeedArea: Double] = [:]
        let label = item.label.lowercased()
        let labelWords = Set(label.split { !$0.isLetter && !$0.isNumber }.map(String.init))
        let source = (item.source + " " + item.host + " " + item.kind).lowercased()
        let words = Set(FeedTerms.terms(FeedTrends.text(item)).map(\.key))
        for a in FeedArea.allCases {
            if !label.isEmpty, a.labelWords.contains(where: { $0.contains(" ") ? label.contains($0) : labelWords.contains($0) }) { score[a, default: 0] += 3 }
            if a.sourceHints.contains(where: { source.contains($0) }) { score[a, default: 0] += 2 }
            let hits = a.keywords.intersection(words).count
            score[a, default: 0] += Double(min(hits, 4))
        }
        guard let best = score.max(by: { ($0.value, $1.key.rawValue) < ($1.value, $0.key.rawValue) }), best.value >= 2 else { return nil }
        // A tie at the top is not clear.
        if score.filter({ $0.value == best.value }).count > 1 { return nil }
        return best.key
    }

    public static func assign(_ items: [FeedDigestItem]) -> [Int64: FeedArea] {
        var out: [Int64: FeedArea] = [:]
        for i in items { if let a = area(i) { out[i.id] = a } }
        return out
    }

    /// The area most of a group's items share: at least 40% of them and more than any other; nil otherwise.
    public static func area(of ids: [Int64], itemAreas: [Int64: FeedArea]) -> FeedArea? {
        guard !ids.isEmpty else { return nil }
        var count: [FeedArea: Int] = [:]
        for id in ids { if let a = itemAreas[id] { count[a, default: 0] += 1 } }
        let sorted = count.sorted { ($0.value, $1.key.rawValue) > ($1.value, $0.key.rawValue) }
        guard let top = sorted.first, Double(top.value) >= 0.4 * Double(ids.count) else { return nil }
        if sorted.count > 1, sorted[1].value == top.value { return nil }
        return top.key
    }

    /// The pills: areas with enough items from enough sources in the window, busiest first, at most `maxPills`. A
    /// group's area (from code or the model) carries all its items into it.
    public static func pools(_ items: [FeedDigestItem], itemAreas: [Int64: FeedArea], groups: [(ids: [Int64], area: FeedArea)],
                             now: Date, window: TimeInterval = FeedTrends.window) -> [FeedAreaPool] {
        var areaOf = itemAreas
        for g in groups { for id in g.ids { areaOf[id] = g.area } }
        let recent = FeedTrends.recent(items, now: now, window: window).sorted { ($0.published, $0.id) > ($1.published, $1.id) }
        var ids: [FeedArea: [Int64]] = [:]
        var sources: [FeedArea: Set<String>] = [:]
        for i in recent {
            guard let a = areaOf[i.id] else { continue }
            ids[a, default: []].append(i.id)
            sources[a, default: []].insert(i.sourceKey)
        }
        return ids.compactMap { a, list -> FeedAreaPool? in
            let s = sources[a]?.count ?? 0
            guard list.count >= minItems, s >= minSources else { return nil }
            return FeedAreaPool(area: a, itemIDs: list, sources: s)
        }
        .sorted { ($0.itemIDs.count, $0.sources, $1.area.rawValue) > ($1.itemIDs.count, $1.sources, $0.area.rawValue) }
        .prefix(maxPills).map { $0 }
    }
}
