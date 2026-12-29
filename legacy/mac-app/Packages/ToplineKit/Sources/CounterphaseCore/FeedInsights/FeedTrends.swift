// Trending in your feed, the cheap part (3 December 2026): a deterministic pre-pass that groups the last day of feed
// items (two days when one day is sparse) by the names and words they share, and keeps only groups that several
// different sources wrote about. One model call then names the groups (FeedTrendPrompt); nothing here calls a model.
//
// Feed items do not go through `item_mention` (that index is per mail), so the terms come from each item's title and
// AI summary: names (capitalised or mixed-case words, words with digits such as "M5", and the pairs they form such as
// "iPhone 18") and plain keywords. A group needs `minSources` different sources; a group seeded by a plain keyword
// needs one source more, so common words do not become topics.
//
// Ranking (3 December 2026, owner: "the same three chips for a long time"): a seed scores by breadth (sources, items,
// names and pairs) × novelty against a seven-day baseline of term counts (FeedTrendNovelty.swift: velocity in the last
// twelve hours, evergreen umbrella terms demoted unless they spike) × specificity (a word that has a two-source pair,
// "Apple" beside "Apple Photos", gives way to the pair) × rotation (shown, clicked, faded or dismissed topics).

import Foundation
import CryptoKit

/// One feed item as the trends and Ask see it: what the reader can see in the list, nothing more.
public struct FeedDigestItem: Sendable, Hashable, Identifiable {
    public var id: Int64
    /// Who wrote it: the creator, channel or site. Two items from the same source never make a topic on their own.
    public var source: String
    public var title: String
    /// The AI summary (gist), or empty.
    public var summary: String
    /// The start of the item's text, or empty.
    public var excerpt: String
    public var published: Date
    /// "video", "post", "writing"…
    public var kind: String
    /// Its feed's label (the OPML/file folder), or empty: the strongest hint of its area.
    public var label: String
    /// The source's site ("theverge.com"), or empty.
    public var host: String

    public init(id: Int64, source: String, title: String, summary: String = "", excerpt: String = "", published: Date, kind: String = "",
                label: String = "", host: String = "") {
        self.id = id; self.source = source; self.title = title; self.summary = summary; self.excerpt = excerpt
        self.published = published; self.kind = kind; self.label = label; self.host = host
    }

    /// The source in a normal form, so "The Verge" and "the verge" are one source.
    public var sourceKey: String { source.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ") }
}

// MARK: - Terms

public struct FeedTerm: Sendable, Hashable {
    /// Lower-cased and lightly stemmed: "iphone 18", "review".
    public var key: String
    /// As first written: "iPhone 18".
    public var display: String
    public var isName: Bool
    public var isPair: Bool
}

public enum FeedTerms {
    /// Words that never make a term on their own and break a pair.
    static let stop: Set<String> = [
        "a", "about", "above", "after", "again", "against", "all", "also", "am", "an", "and", "any", "are", "as", "at", "be",
        "because", "been", "before", "being", "below", "between", "both", "but", "by", "can", "could", "did", "do", "does",
        "doing", "down", "during", "each", "even", "ever", "every", "few", "for", "from", "further", "get", "gets", "got",
        "had", "has", "have", "having", "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into", "is", "it",
        "its", "just", "least", "less", "let", "like", "made", "make", "makes", "many", "may", "me", "might", "more", "most",
        "much", "must", "my", "new", "news", "no", "nor", "not", "now", "of", "off", "on", "once", "one", "only", "or", "other",
        "our", "out", "over", "own", "per", "really", "said", "same", "say", "says", "she", "should", "so", "some", "still",
        "such", "than", "that", "the", "their", "them", "then", "there", "these", "they", "thing", "things", "this", "those",
        "through", "to", "today", "too", "two", "under", "until", "up", "us", "use", "used", "using", "very", "via", "vs",
        "want", "was", "way", "we", "week", "well", "were", "what", "when", "where", "which", "while", "who", "whom", "why",
        "will", "with", "without", "would", "year", "years", "yes", "yet", "you", "your", "yours",
        // Feed furniture: words every feed uses.
        "episode", "issue", "video", "videos", "podcast", "post", "posts", "newsletter", "update", "updates", "weekly", "daily",
        "part", "live", "watch", "read", "first", "latest", "best", "top", "more", "time", "day", "days", "people", "show",
        "know", "think", "look", "looks", "good", "big", "small", "back", "take", "takes", "here's", "heres", "via",
        // Question words for Ask.
        "tell", "anything", "something", "saying", "anyone", "everyone", "feed", "feeds", "find", "give", "list",
    ]

    /// A light stem: "reviews" → "review", "Apple's" → "apple". Never shorter than four letters.
    static func stem(_ w: String) -> String {
        var s = w
        if s.hasSuffix("'s") || s.hasSuffix("’s") { s = String(s.dropLast(2)) }
        if s.count > 4, s.hasSuffix("ies") { return String(s.dropLast(3)) + "y" }
        if s.count > 4, s.hasSuffix("s"), !s.hasSuffix("ss"), !s.hasSuffix("us"), !s.hasSuffix("is") { return String(s.dropLast()) }
        return s
    }

    struct Word {
        var raw: String
        var lower: String
        var name: Bool
        var number: Bool
    }

    static func words(_ text: String) -> [Word?] {
        // Split on anything but letters, digits and apostrophes; a nil marks a hard break (punctuation that ends a phrase).
        var out: [Word?] = []
        var current = ""
        func flush() {
            let w = current.trimmingCharacters(in: CharacterSet(charactersIn: "'’"))
            current = ""
            guard !w.isEmpty else { return }
            let letters = w.filter(\.isLetter), digits = w.filter(\.isNumber)
            let mixed = letters.dropFirst().contains(where: \.isUppercase)        // iPhone, OpenAI, macOS
            let capital = letters.first?.isUppercase ?? false
            let acronym = letters.count >= 2 && letters.allSatisfy(\.isUppercase)
            let alnum = !letters.isEmpty && !digits.isEmpty                       // M5, GPT5
            out.append(Word(raw: w, lower: w.lowercased(), name: mixed || acronym || alnum || capital, number: letters.isEmpty && !digits.isEmpty))
        }
        for ch in text {
            if ch.isLetter || ch.isNumber || ch == "'" || ch == "’" { current.append(ch) }
            else {
                flush()
                if ".,;:!?()[]{}\"“”|/–—".contains(ch) { out.append(nil) }
            }
        }
        flush()
        return out
    }

    /// The terms of one text. A text in Title Case does not count capitals alone as names (every word has one).
    public static func terms(_ text: String) -> [FeedTerm] {
        let ws = words(text)
        let real = ws.compactMap { $0 }.filter { !$0.number && !stop.contains($0.lower) && !stop.contains(stem($0.lower)) }
        let capitals = real.filter { $0.raw.first?.isUppercase ?? false }.count
        let titleCase = real.count >= 3 && Double(capitals) / Double(real.count) > 0.6
        var out: [FeedTerm] = []
        var seen = Set<String>()
        func add(_ t: FeedTerm) { if seen.insert(t.key).inserted { out.append(t) } }
        var prev: (Word, Bool)?
        for w in ws {
            guard let w else { prev = nil; continue }
            if stop.contains(w.lower) || stop.contains(stem(w.lower)) { prev = nil; continue }
            // Capitals alone mark a name only outside Title Case.
            let strong = w.raw.dropFirst().contains(where: \.isUppercase) || (w.raw.filter(\.isLetter).count >= 2 && w.raw.filter(\.isLetter).allSatisfy(\.isUppercase))
                || (!w.raw.filter(\.isLetter).isEmpty && !w.raw.filter(\.isNumber).isEmpty)
            let name = !w.number && (strong || (w.name && !titleCase))
            if !w.number {
                let key = stem(w.lower)
                if key.count >= 3 || (name && key.count >= 2) {
                    add(FeedTerm(key: key, display: w.raw, isName: name, isPair: false))
                }
            }
            // Pairs: "iPhone 18", "Vision Pro"; a pair of two plain words counts as a keyword pair.
            if let (p, pName) = prev, !p.number {
                let key = stem(p.lower) + " " + (w.number ? w.lower : stem(w.lower))
                add(FeedTerm(key: key, display: p.raw + " " + w.raw, isName: pName || name, isPair: true))
            }
            prev = (w, name)
        }
        return out
    }

    /// Query words for Ask: lower-cased stems without stop words.
    public static func queryTerms(_ text: String) -> [FeedTerm] {
        terms(text).filter { !$0.isPair }
    }
}

// MARK: - Clusters

public struct FeedTrendCluster: Sendable, Hashable, Identifiable {
    /// Stable for the same items: "t" + a hash of the sorted ids.
    public var id: String
    /// Newest first.
    public var itemIDs: [Int64]
    public var sourceCount: Int
    /// What the group shares, best first ("iPhone 18", "camera").
    public var terms: [String]
    /// A name without the model: the best shared term.
    public var label: String
    /// The seed term's key: the topic's identity across refreshes while its items change ("orrery x2").
    public var key: String = ""
    /// The names and pairs the group shares, seed first: what a dismissal or a fade hides.
    public var termKeys: [String] = []
    /// The ranking score: breadth × novelty × specificity × rotation.
    public var score: Double = 0
    /// Items published in the last `FeedTrends.recentWindow`.
    public var recentCount: Int = 0
    /// The newest item's title, the fallback for "what's new".
    public var newest: String = ""
    /// The area the code placed it in (FeedAreas), or nil: the naming call then asks the model.
    public var area: FeedArea?

    public init(id: String, itemIDs: [Int64], sourceCount: Int, terms: [String], label: String, key: String = "", termKeys: [String] = [],
                score: Double = 0, recentCount: Int = 0, newest: String = "", area: FeedArea? = nil) {
        self.id = id; self.itemIDs = itemIDs; self.sourceCount = sourceCount; self.terms = terms; self.label = label; self.key = key
        self.termKeys = termKeys; self.score = score; self.recentCount = recentCount; self.newest = newest; self.area = area
    }

    public var storyCount: Int { itemIDs.count }

    /// "7 stories from 5 sources".
    public var countLine: String {
        "\(storyCount) \(storyCount == 1 ? "story" : "stories") from \(sourceCount) \(sourceCount == 1 ? "source" : "sources")"
    }
}

public enum FeedTrends {
    /// The first window looked at (3 December 2026, owner: fresher trends); `wideWindow` when it is sparse.
    public static let window: TimeInterval = 24 * 3600
    public static let wideWindow: TimeInterval = 48 * 3600
    /// "Now" for velocity: items in the last twelve hours against the baseline's daily rate.
    public static let recentWindow: TimeInterval = 12 * 3600
    /// Fewer groups than this in `window` and the wide window is tried.
    public static let sparse = 3
    public static let maxClusters = 8
    public static let maxItemsPerCluster = 24

    /// Items the trends look at: published in the window (a little slack for clocks ahead).
    public static func recent(_ items: [FeedDigestItem], now: Date, window: TimeInterval = window) -> [FeedDigestItem] {
        items.filter { $0.published <= now.addingTimeInterval(3600) && now.timeIntervalSince($0.published) <= window }
    }

    /// The text the terms come from: the title and the summary (or the start of the excerpt).
    public static func text(_ item: FeedDigestItem) -> String {
        item.title + ". " + (item.summary.isEmpty ? String(item.excerpt.prefix(200)) : item.summary)
    }

    /// Groups of items that several sources share terms on, best first. Each item is in one group at most. Without a
    /// `window`, the last 24 hours, or 48 when 24 give fewer than `sparse` groups (and 48 give at least as many).
    public static func clusters(_ all: [FeedDigestItem], now: Date, window: TimeInterval? = nil, ranking: FeedTrendRanking = FeedTrendRanking(),
                                minSources: Int = 2, maxClusters: Int = maxClusters) -> [FeedTrendCluster] {
        if let window { return clusters(all, now: now, in: window, ranking: ranking, minSources: minSources, maxClusters: maxClusters) }
        let narrow = clusters(all, now: now, in: Self.window, ranking: ranking, minSources: minSources, maxClusters: maxClusters)
        guard narrow.count < sparse else { return narrow }
        let wide = clusters(all, now: now, in: wideWindow, ranking: ranking, minSources: minSources, maxClusters: maxClusters)
        // As many groups over two days: they are fuller.
        return wide.count >= narrow.count ? wide : narrow
    }

    /// Broad single words that belong inside specific pairs ("stock market", "rate outlook") but should never
    /// seed a trending cluster on their own (prevents unrelated articles mentioning "headphones market" joining a
    /// finance cluster).
    private static let genericSeeds: Set<String> = [
        "market", "industry", "business", "company", "product", "service", "system", "feature",
        "device", "model", "world", "global", "country", "state", "policy", "report", "study",
        "update", "version", "release", "launch", "price", "cost", "growth", "deal", "plan",
    ]

    static func clusters(_ all: [FeedDigestItem], now: Date, in window: TimeInterval, ranking: FeedTrendRanking,
                         minSources: Int, maxClusters: Int) -> [FeedTrendCluster] {
        let items = recent(all, now: now, window: window).sorted { ($0.published, $0.id) > ($1.published, $1.id) }
        guard items.count >= 2 else { return [] }

        // term key → item indices; the display form first seen and whether it is a name or a pair.
        var index: [String: [Int]] = [:]
        var info: [String: FeedTerm] = [:]
        for (n, item) in items.enumerated() {
            for t in FeedTerms.terms(text(item)) {
                index[t.key, default: []].append(n)
                if let old = info[t.key] { if t.isName && !old.isName { info[t.key] = t } } else { info[t.key] = t }
            }
        }
        // Terms in most items say nothing about a topic.
        if items.count >= 8 {
            let cap = Int(Double(items.count) * 0.35)
            index = index.filter { $0.value.count <= cap }
        }
        // Word → the pairs it is part of, for preferring the specific story over its category.
        var pairsOf: [String: [String]] = [:]
        for key in index.keys where info[key]?.isPair == true {
            for w in key.split(separator: " ") { pairsOf[String(w), default: []].append(key) }
        }
        let recentCut = now.addingTimeInterval(-recentWindow)

        func sources(_ ids: some Collection<Int>) -> Int { Set(ids.map { items[$0].sourceKey }).count }
        func weight(_ t: FeedTerm) -> Double { t.isPair ? (t.isName ? 3 : 1.5) : (t.isName ? 2 : 0) }
        func needed(_ t: FeedTerm) -> Int { t.isName ? minSources : minSources + 1 }
        func recentSources(_ ids: some Collection<Int>) -> Int { Set(ids.filter { items[$0].published >= recentCut }.map { items[$0].sourceKey }).count }

        var assigned = Set<Int>()
        var out: [FeedTrendCluster] = []
        while out.count < maxClusters {
            // The best seed among what is left: broad (sources, items, names and pairs), new against the baseline,
            // specific rather than a category, and not just shown, dismissed or faded.
            var best: (key: String, members: Set<Int>, score: Double)?
            for (key, list) in index where !ranking.excluded.contains(key) {
                guard let t = info[key] else { continue }
                if !t.isPair, !t.isName, Self.genericSeeds.contains(key) { continue }
                let members = Set(list).subtracting(assigned)
                guard members.count >= 2 else { continue }
                let s = sources(members)
                guard s >= needed(t) else { continue }
                let breadth = Double(s) * 3 + Double(min(members.count, 12)) + weight(t)
                let novelty = ranking.baseline.novelty(key, recentSources: recentSources(members))
                let specific = !t.isPair && (pairsOf[key] ?? []).contains { sources(Set(index[$0] ?? []).subtracting(assigned)) >= minSources } ? 0.75 : 1
                let score = breadth * novelty * specific * (ranking.penalty[key] ?? 1)
                if best == nil || score > best!.score || (score == best!.score && key < best!.key) { best = (key, members, score) }
            }
            guard let seed = best else { break }
            let base = seed.members
            var members = base
            var shared: [(String, Double)] = [(seed.key, .infinity)]
            // Terms whose remaining items mostly sit in the group join it ("iPhone", "iPhone 18", "camera").
            for key in index.keys.sorted() where key != seed.key {
                let rest = Set(index[key] ?? []).subtracting(assigned)
                guard rest.count >= 2 else { continue }
                let overlap = rest.intersection(base).count
                guard overlap >= 2, Double(overlap) >= 0.6 * Double(rest.count) else { continue }
                if let t = info[key] { shared.append((key, Double(overlap) * 2 + weight(t))) }
                if Double(overlap) >= 0.8 * Double(rest.count) { members.formUnion(rest) }
            }
            guard sources(members) >= minSources else { assigned.formUnion(members); continue }
            assigned.formUnion(members)

            let ordered = members.sorted().prefix(maxItemsPerCluster)       // items are newest first already
            let ids = ordered.map { items[$0].id }
            shared.sort { ($0.1, $1.0) > ($1.1, $0.0) }
            let terms = shared.compactMap { info[$0.0]?.display }
            let keys = [seed.key] + shared.dropFirst().map(\.0).filter { info[$0]?.isName == true || info[$0]?.isPair == true }.prefix(3)
            out.append(FeedTrendCluster(id: clusterID(ids), itemIDs: ids, sourceCount: sources(ordered),
                                        terms: Array(dedupe(terms).prefix(4)), label: label(shared.map(\.0), info: info, size: members.count, index: index),
                                        key: seed.key, termKeys: keys, score: seed.score,
                                        recentCount: ordered.filter { items[$0].published >= recentCut }.count,
                                        newest: ordered.first.map { items[$0].title } ?? ""))
        }
        return out.sorted { ($0.score, $1.id) > ($1.score, $0.id) }
    }

    /// Per key, the items in `items` that use it and were published after its date: how a topic grows.
    public static func mentions(_ items: [FeedDigestItem], since: [String: Date]) -> [String: Int] {
        guard let earliest = since.values.min() else { return [:] }
        var out: [String: Int] = [:]
        for item in items where item.published > earliest {
            for t in FeedTerms.terms(text(item)) {
                if let d = since[t.key], item.published > d { out[t.key, default: 0] += 1 }
            }
        }
        return out
    }

    /// A pair covering most of the group reads better than its single word ("iPhone 18" over "iPhone").
    static func label(_ keys: [String], info: [String: FeedTerm], size: Int, index: [String: [Int]]) -> String {
        guard let first = keys.first, let t = info[first] else { return "" }
        if !t.isPair, let pair = keys.first(where: { k in info[k]?.isPair == true && k.contains(first) && Double(index[k]?.count ?? 0) >= 0.6 * Double(size) }) {
            return info[pair]?.display ?? t.display
        }
        return t.display
    }

    static func dedupe(_ terms: [String]) -> [String] {
        var out: [String] = []
        for t in terms where !out.contains(where: { $0.lowercased() == t.lowercased() }) { out.append(t) }
        return out
    }

    /// "t" + 12 hex characters of SHA-256 over the sorted ids: the same items always give the same id.
    public static func clusterID(_ ids: [Int64]) -> String {
        "t" + hash(ids.sorted().map(String.init).joined(separator: ","))
    }

    /// The cache key of a run: the prompt version and every group's items. Unchanged items, unchanged key, no model call.
    public static func cacheKey(_ clusters: [FeedTrendCluster]) -> String {
        FeedTrendPrompt.version + ":" + hash(clusters.map(\.id).sorted().joined(separator: ";"))
    }

    /// The cache key of a set of item ids, in any order.
    public static func cacheKey(ids: some Collection<Int64>) -> String {
        FeedTrendPrompt.version + ":" + hash(ids.sorted().map(String.init).joined(separator: ","))
    }

    static func hash(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).prefix(6).map { String(format: "%02x", $0) }.joined()
    }
}
