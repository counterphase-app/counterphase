// From your favourites (8 December 2026, Marc approved the mock-up): what favourite people and starred sources are
// saying or asking, across mail, feeds, YouTube and X, only what is new. This file is the pure part: the items as the
// grouping sees them, one group per person, the order, the caps and the per-person cache. Nothing here reads the
// store, calls a model or touches the network; the Brief builds candidates from Mail's and Feeds' items in memory.
//
// Rules (docs/proposals/brief-favourites-screens/ and MEMORY.md, 8 December 2026):
//   - A prioritised favourite person (Settings → You → Favourite people) is one group whatever the source: their mail
//     (address, name or alias), feed items (writer or feed name), YouTube and X (an @handle alias, or the name Grok's
//     digest was written for). Starred writers and sources that are not people group by writer, else by feed.
//   - Only mail from a favourite person counts (a starred newsletter is read from Feeds, never twice).
//   - Nothing shown in the Brief's urgent mail group is repeated: those items are left out before grouping, so a
//     person whose only new item is there does not appear at all.
//   - Telegram never reaches this file (the Brief leaves it out when it builds candidates).
//   - At most four items a person (one per kind of source first), at most eight people, four shown inline (five when
//     there are exactly five).

import CryptoKit
import Foundation

/// The kind of source an item came from, as its small tag reads.
public enum FavouriteBriefSource: String, Codable, Sendable, Hashable, CaseIterable {
    case mail, newsletter, blog, youtube, x, podcast, post

    public var label: String {
        switch self {
        case .mail: "Mail"
        case .newsletter: "Newsletter"
        case .blog: "Blog"
        case .youtube: "YouTube"
        case .x: "X"
        case .podcast: "Podcast"
        case .post: "Post"
        }
    }
}

/// One new item as the grouping sees it, built from a mail or a feed item.
public struct FavouriteBriefCandidate: Sendable, Hashable, Identifiable {
    public enum Ref: Sendable, Hashable {
        case mail(Int64)
        case feed(Int64)
    }

    public var ref: Ref
    public var source: FavouriteBriefSource
    /// The writer or sender ("Owen Aldridge"); a feed item's creator, a mail's sender name.
    public var author: String
    /// The publication, channel or feed ("The Quiet Stack"); empty for mail.
    public var publication: String
    /// A mail's sender address, lower-cased; empty for feed items.
    public var address: String
    /// X via Grok: the digest's handle, without "@".
    public var handle: String
    /// X via Grok: the favourite's name the digest was written for.
    public var favouriteName: String
    public var title: String
    public var date: Date
    /// What Counterphase holds of it in memory: a feed item's text, a mail's snippet.
    public var text: String
    /// The stored one-line gist (a mail's summary, a feed item's gist, a Grok digest's summary).
    public var gist: String
    /// What a mail asks of you.
    public var needs: Needs
    /// The reader allows AI to use it. False for Grok's text while "Allow AI summaries" is off for X via Grok: the
    /// row shows its stored digest and it never reaches the model.
    public var modelAllowed: Bool
    /// Filenames of any attachments on a mail item; empty for feed items or mail with no attachments.
    public var files: [String]

    public init(ref: Ref, source: FavouriteBriefSource, author: String, publication: String = "", address: String = "",
                handle: String = "", favouriteName: String = "", title: String, date: Date, text: String = "", gist: String = "",
                needs: Needs = .none, modelAllowed: Bool = true, files: [String] = []) {
        self.ref = ref; self.source = source; self.author = author; self.publication = publication
        self.address = address.lowercased(); self.handle = handle; self.favouriteName = favouriteName
        self.title = title; self.date = date; self.text = text; self.gist = gist; self.needs = needs
        self.modelAllowed = modelAllowed; self.files = files
    }

    /// "m:12", "f:40": stable across launches, what the cache and the urgent-group check use.
    public var id: String {
        switch ref {
        case .mail(let n): "m:\(n)"
        case .feed(let n): "f:\(n)"
        }
    }

    public var feedID: Int64? { if case .feed(let n) = ref { n } else { nil } }
    public var mailID: Int64? { if case .mail(let n) = ref { n } else { nil } }
    public var asks: Bool { needs == .reply || needs == .action }

    /// "Newsletter · The Quiet Stack", "X (via Grok)", "Mail".
    public var sourceLine: String {
        switch source {
        case .x: return "X (via Grok)"
        case .mail: return "Mail"
        default:
            let pub = publication.trimmingCharacters(in: .whitespacesAndNewlines)
            return pub.isEmpty || FavouriteBriefGrouping.fold(pub) == FavouriteBriefGrouping.fold(author) && source != .youtube
                ? source.label : source.label + " · " + pub
        }
    }

    /// Changes when what the model would read changes (a gist arriving, an edited title).
    public var fingerprint: String { FavouriteBriefHash.hex([title, text.prefix(2_000).description, gist].joined(separator: "\u{1F}")) }
}

/// One person or source with their new items, newest first.
public struct FavouriteBriefGroup: Sendable, Hashable, Identifiable {
    /// "person:3" for a favourite person, "creator:the quiet stack" for a starred writer or source.
    public var id: String
    public var name: String
    /// Settings' note about who they are ("my sister"), for the model's context only.
    public var note: String
    /// A favourite person (not just a starred source).
    public var isPerson: Bool
    public var items: [FavouriteBriefCandidate]

    public init(id: String, name: String, note: String = "", isPerson: Bool, items: [FavouriteBriefCandidate]) {
        self.id = id; self.name = name; self.note = note; self.isPerson = isPerson; self.items = items
    }

    public var newest: Date { items.map(\.date).max() ?? .distantPast }
    /// The kinds of source, in the order of their newest item.
    public var sources: [FavouriteBriefSource] {
        var out: [FavouriteBriefSource] = []
        for i in items where !out.contains(i.source) { out.append(i.source) }
        return out
    }

    public var asks: Bool { items.contains { $0.source == .mail && $0.asks } }
    /// The items a model may read.
    public var modelItems: [FavouriteBriefCandidate] { items.filter(\.modelAllowed) }
    /// One item: a click opens it, with no chevron.
    public var opensDirectly: Bool { items.count == 1 }

    /// The cache key: who, the prompt's version and each item with its content, in a stable order. A new item, a
    /// changed one or a new prompt version gives a new key; the model chosen does not (an answer stays valid until
    /// the items change).
    public func cacheKey(promptVersion: String) -> String {
        let parts = items.map { $0.id + "=" + $0.fingerprint + ($0.modelAllowed ? "" : ":local") }.sorted()
        return FavouriteBriefHash.hex(([id, promptVersion] + parts).joined(separator: "\n"))
    }
}

public enum FavouriteBriefGrouping {
    /// New means the last 48 hours; 72 after a break (a day or more away) and on Mondays.
    public static let window: TimeInterval = 48 * 3600
    public static let breakWindow: TimeInterval = 72 * 3600
    /// Away this long, and the window widens.
    public static let longAway: TimeInterval = 24 * 3600
    public static let perPerson = 4
    public static let maxPeople = 8
    public static let inline = 4

    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    /// The freshness window for this look at the Brief.
    public static func window(now: Date, previousVisit: Date?, calendar: Calendar) -> TimeInterval {
        if calendar.component(.weekday, from: now) == 2 { return breakWindow }
        if let previousVisit, now.timeIntervalSince(previousVisit) >= longAway { return breakWindow }
        return window
    }

    /// People shown before "Show N more": four, or all five when there are exactly five (never a "1 more").
    public static func inlineCount(_ people: Int) -> Int { people == inline + 1 ? people : min(people, inline) }

    /// Groups the candidates by person, then by starred writer or source.
    /// - Parameters:
    ///   - people: favourite people; those with `prioritise` off are left out.
    ///   - starred: starred writers and sources (folded with `fold`, or as `FeedFavourites` keeps them).
    ///   - shownElsewhere: candidate ids the Brief's urgent mail group already shows.
    public static func group(_ candidates: [FavouriteBriefCandidate], people: [FavouritePerson], starred: Set<String>,
                             shownElsewhere: Set<String>, now: Date, window: TimeInterval = window) -> [FavouriteBriefGroup] {
        let live = candidates.filter { c in
            !shownElsewhere.contains(c.id) && c.date <= now.addingTimeInterval(300) && now.timeIntervalSince(c.date) < window
        }
        guard !live.isEmpty else { return [] }
        let matchers = people.filter(\.prioritise).map(PersonMatcher.init)
        let stars = Set(starred.map(fold).filter { !$0.isEmpty })
        var byKey: [String: FavouriteBriefGroup] = [:]
        var order: [String] = []
        func add(_ c: FavouriteBriefCandidate, key: String, name: String, note: String, isPerson: Bool) {
            if byKey[key] == nil {
                byKey[key] = FavouriteBriefGroup(id: key, name: name, note: note, isPerson: isPerson, items: [])
                order.append(key)
            }
            byKey[key]!.items.append(c)
        }
        for c in live {
            if let m = matchers.first(where: { $0.matches(c) }) {
                add(c, key: "person:\(m.person.id)", name: m.person.name, note: m.person.note, isPerson: true)
                continue
            }
            // Only a favourite person's mail counts: a starred newsletter is read from Feeds.
            guard c.source != .mail else { continue }
            let author = fold(c.author), publication = fold(c.publication)
            if !author.isEmpty, !genericAuthors.contains(author), stars.contains(author) {
                add(c, key: "creator:" + author, name: c.author.trimmingCharacters(in: .whitespacesAndNewlines), note: "", isPerson: false)
            } else if !publication.isEmpty, stars.contains(publication) {
                add(c, key: "creator:" + publication, name: c.publication.trimmingCharacters(in: .whitespacesAndNewlines), note: "", isPerson: false)
            }
        }
        let groups = order.compactMap { byKey[$0] }.map { g -> FavouriteBriefGroup in
            var g = g
            g.items = pick(g.items)
            return g
        }
        return Array(groups.sorted(by: ranks).prefix(maxPeople))
    }

    /// Up to `perPerson`, newest first: the newest of each kind of source first, so a busy X account does not crowd
    /// out a newsletter or a mail. The same title twice (a newsletter in mail and in Feeds) is one item.
    static func pick(_ items: [FavouriteBriefCandidate]) -> [FavouriteBriefCandidate] {
        var seenTitles = Set<String>()
        let newest = items.sorted { $0.date != $1.date ? $0.date > $1.date : $0.id < $1.id }.filter { c in
            let t = fold(c.title)
            return t.isEmpty || seenTitles.insert(t).inserted
        }
        var chosen: [FavouriteBriefCandidate] = []
        var kinds = Set<FavouriteBriefSource>()
        for c in newest where chosen.count < perPerson && kinds.insert(c.source).inserted { chosen.append(c) }
        for c in newest where chosen.count < perPerson && !chosen.contains(c) { chosen.append(c) }
        return chosen.sorted { $0.date != $1.date ? $0.date > $1.date : $0.id < $1.id }
    }

    /// A favourite's mail that asks something first, then people across two or more sources, then the newest.
    static func ranks(_ a: FavouriteBriefGroup, _ b: FavouriteBriefGroup) -> Bool {
        let aa = a.isPerson && a.asks, ba = b.isPerson && b.asks
        if aa != ba { return aa }
        let am = a.sources.count >= 2, bm = b.sources.count >= 2
        if am != bm { return am }
        if a.newest != b.newest { return a.newest > b.newest }
        return a.id < b.id
    }

    /// Bylines that name no one.
    static let genericAuthors: Set<String> = ["staff", "admin", "editor", "editors", "the editors", "team", "newsroom", "unknown"]

    struct PersonMatcher {
        var person: FavouritePerson
        var names: Set<String>
        var handles: Set<String>
        var address: String

        init(_ p: FavouritePerson) {
            person = p
            var names = Set<String>(), handles = Set<String>()
            for raw in [p.name] + p.aliases {
                let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if t.hasPrefix("@") { handles.insert(String(t.dropFirst()).lowercased()) }
                else if !t.isEmpty { names.insert(FavouriteBriefGrouping.fold(t)) }
            }
            self.names = names; self.handles = handles
            address = p.address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }

        func matches(_ c: FavouriteBriefCandidate) -> Bool {
            switch c.source {
            case .mail:
                if !address.isEmpty, c.address == address { return true }
                return names.contains(FavouriteBriefGrouping.fold(c.author))
            case .x:
                if !c.handle.isEmpty, handles.contains(c.handle.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "@"))) { return true }
                return !c.favouriteName.isEmpty && FavouriteBriefGrouping.fold(c.favouriteName) == FavouriteBriefGrouping.fold(person.name)
            default:
                return names.contains(FavouriteBriefGrouping.fold(c.author)) || names.contains(FavouriteBriefGrouping.fold(c.publication))
            }
        }
    }
}

// MARK: - What the section shows for a person

/// The overview and one point per item, from the model or (without one) from stored gists.
public struct FavouriteBriefSummary: Codable, Sendable, Hashable {
    public var overview: String
    /// One sentence per item, by candidate id.
    public var points: [String: String]
    /// Items whose text looked like instructions aimed at an AI (InjectionDetector), by candidate id.
    public var flagged: [String]
    /// Written by the assistant model (false: stored gists).
    public var fromModel: Bool

    public init(overview: String, points: [String: String] = [:], flagged: [String] = [], fromModel: Bool) {
        self.overview = overview; self.points = points; self.flagged = flagged; self.fromModel = fromModel
    }

    /// Without a model: the stored gists, newest first. Items with no gist are left out rather than padded with
    /// headlines; nil when none has one.
    public static func gists(_ g: FavouriteBriefGroup) -> FavouriteBriefSummary? {
        var points: [String: String] = [:]
        for i in g.items {
            let t = i.gist.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { points[i.id] = t }
        }
        guard let first = g.items.first(where: { points[$0.id] != nil }), let line = points[first.id] else { return nil }
        return FavouriteBriefSummary(overview: line, points: points, fromModel: false)
    }
}

/// The per-person answers, kept in the store's `setting` table as JSON (`brief.favourites.cache`). One entry per
/// group, replaced when its items change; entries older than a week go.
public struct FavouriteBriefCache: Codable, Sendable, Hashable {
    public static let settingKey = "brief.favourites.cache"
    public static let keep: TimeInterval = 7 * 86400

    public struct Entry: Codable, Sendable, Hashable {
        public var key: String
        public var summary: FavouriteBriefSummary
        public var at: Date
        /// The model that wrote it (provider and model), for the record only.
        public var route: String

        public init(key: String, summary: FavouriteBriefSummary, at: Date, route: String = "") {
            self.key = key; self.summary = summary; self.at = at; self.route = route
        }
    }

    public var entries: [String: Entry]
    public init(entries: [String: Entry] = [:]) { self.entries = entries }

    /// The answer for this group's items as they are now; nil when they changed since.
    public func summary(for group: FavouriteBriefGroup, promptVersion: String) -> FavouriteBriefSummary? {
        guard let e = entries[group.id], e.key == group.cacheKey(promptVersion: promptVersion) else { return nil }
        return e.summary
    }

    public mutating func store(_ summary: FavouriteBriefSummary, for group: FavouriteBriefGroup, promptVersion: String, at: Date, route: String = "") {
        entries[group.id] = Entry(key: group.cacheKey(promptVersion: promptVersion), summary: summary, at: at, route: route)
    }

    public mutating func prune(now: Date) {
        entries = entries.filter { now.timeIntervalSince($0.value.at) < Self.keep }
    }

    public func encoded() -> String? {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .secondsSince1970
        e.outputFormatting = [.sortedKeys]
        return (try? e.encode(self)).map { String(decoding: $0, as: UTF8.self) }
    }

    public static func decode(_ s: String?) -> FavouriteBriefCache {
        guard let s, !s.isEmpty else { return FavouriteBriefCache() }
        let d = JSONDecoder()
        d.dateDecodingStrategy = .secondsSince1970
        return (try? d.decode(FavouriteBriefCache.self, from: Data(s.utf8))) ?? FavouriteBriefCache()
    }
}

enum FavouriteBriefHash {
    static func hex(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}
