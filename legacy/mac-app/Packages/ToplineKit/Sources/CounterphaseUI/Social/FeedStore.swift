// R2-D Out there: the `feed` and `feed_item` tables (migration "r2d-feeds"), the fetch with its per-domain
// disclosure, and the floor (classifier rules on what the feed says) plus the gist from the summary model.
// Nothing here runs without a feed the user added; each fetch is one GET to that feed's address.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import CounterphaseConfig

public struct FeedSource: Sendable, Hashable, Identifiable {
    public enum Origin: String, Sendable, Hashable { case ui, file }

    public var id: Int64
    public var url: URL
    /// The feed's own title (or the one given when it was added).
    public var title: String
    public var kind: FeedURL.Kind
    public var muted: Bool
    public var fetched: Date?
    public var error: String?
    /// R3-B: added in Settings (`ui`) or only listed in counterphase.toml (`file`).
    public var origin: Origin = .ui
    /// The counterphase.toml entry for this feed, when the file lists it. Its fields win.
    public var fileSpec: FeedSpec?
    public var storedMode: FeedMode = FeedDefaults.mode
    public var storedBudget: Int?
    public var storedMute: [String] = []
    public var storedLabel = ""
    /// The home page the feed declares (its channel link), whose icon stands for the source.
    public var site: URL?

    public init(id: Int64, url: URL, title: String, kind: FeedURL.Kind, muted: Bool = false, fetched: Date? = nil, error: String? = nil,
                origin: Origin = .ui, fileSpec: FeedSpec? = nil) {
        self.id = id; self.url = url; self.title = title; self.kind = kind; self.muted = muted; self.fetched = fetched; self.error = error
        self.origin = origin; self.fileSpec = fileSpec
    }

    public var host: String { url.host(percentEncoded: false)?.lowercased() ?? "" }
    /// A newsletter read from mail on this Mac: never fetched.
    public var isLocal: Bool { url.scheme == NewsletterMail.scheme }
    public var identity: String { FeedAddress.identity(url.absoluteString) }

    // Effective values: the file wins per field.
    public var displayTitle: String { fileSpec?.title ?? (title.isEmpty ? (isLocal ? "A newsletter" : host) : title) }
    public var effectiveKind: FeedURL.Kind { FeedURL.kind(config: fileSpec?.kind) ?? kind }
    public var mode: FeedMode { fileSpec?.mode ?? storedMode }
    public var budget: Int { fileSpec?.budgetPerWeek ?? storedBudget ?? FeedDefaults.budgetPerWeek }
    public var muteWords: [String] { fileSpec?.mute ?? storedMute }
    public var label: String { fileSpec?.label ?? storedLabel }
    public var enabled: Bool { fileSpec?.enabled ?? true }
    public var minPoints: Int { fileSpec?.minPoints ?? FeedDefaults.minPoints }
    /// Fields counterphase.toml sets for this feed.
    public var fileFields: Set<String> { fileSpec?.setFields ?? [] }
    public var inFile: Bool { fileSpec != nil }
}

/// The reader's mutes across feeds (the tab's Mute menu and Settings → Out there).
public struct FeedMutes: Sendable, Hashable {
    public enum Kind: String, Sendable, CaseIterable { case creator, domain, keyword }
    public var creators: [String] = []
    public var domains: [String] = []
    public var keywords: [String] = []
    public init(creators: [String] = [], domains: [String] = [], keywords: [String] = []) {
        self.creators = creators; self.domains = domains; self.keywords = keywords
    }
    public var isEmpty: Bool { creators.isEmpty && domains.isEmpty && keywords.isEmpty }
}

/// One item as the Out there tab shows it.
public struct SocialItem: Sendable, Hashable, Identifiable {
    public var id: Int64
    public var feedID: Int64
    /// The writer, channel or account (the item's author, else the feed's title).
    public var creator: String
    public var title: String
    public var link: URL?
    public var published: Date
    public var text: String
    public var kind: FeedURL.Kind
    public var seen: Bool
    /// What the summary model wrote, or empty until it has.
    public var gist: String
    /// Why it is here, in code: never the model's.
    public var why: String
    /// The rules floor read it as promotional: held back.
    public var commercial: Bool
    /// The summary model has answered for it (with or without a gist).
    public var gistTried = false
    // R3-B anti-noise, filled by OutThereFilter.
    /// Kept on purpose (Save as Markdown): never fades.
    public var saved = false
    /// Hacker News points.
    public var points: Int?
    /// Its feed is in digest mode: gathered into the daily digest rather than shown as it arrives.
    public var digest = false
    /// The same story in this many other sources.
    public var alsoIn = 0
    /// Already covered: the link came in a newsletter, or you read or saved it from another source.
    public var covered: String?
    /// Beyond its feed's weekly budget.
    public var overBudget = false
    /// Ranking from your interests, favourite writers and the classifier.
    public var score = 0.0
    /// Its feed's OPML/file label.
    public var label = ""
    /// Where it came from, carried into gists, summaries and hand-over.
    public var source: SourceProvenance = .standard
    /// Why AI may not use it under the reader's source policy ("Not summarised: Telegram's terms"); nil when it may.
    public var aiBlocked: String?
    // Feeds like Mail (3 December 2026).
    /// The picture the feed names for it, if any (loaded over https only).
    public var image: URL?
    /// The feed's name ("The Verge"), whoever wrote the item.
    public var sourceTitle = ""
    /// The site whose icon stands for the source ("theverge.com"); nil when there is none to fetch (newsletters read
    /// from mail, Grok research).
    public var iconHost: String?
    /// One of the reader's interests (Settings → You) the item touches, if any.
    public var interest: String?
    /// What Counterphase knows that it mentions ("Mentions Ben Thompson"), from the knowledge index; nil when nothing.
    public var lift: FeedLift?
    // YouTube in Feeds (3 December 2026).
    /// The YouTube video id the feed named (yt:videoId); a YouTube link also gives one (`FeedVideo.of`).
    public var videoID: String?
    /// A short article with a video embedded or linked in its stored content.
    var articleVideo: FeedArticleVideo?
    /// Seconds, when the feed says.
    public var duration: Int?
    // Model-ranked feeds (3 December 2026).
    /// How relevant the assistant model thinks it is to the reader, 0–3; nil until scored (the rules decide meanwhile).
    public var relevance: Int?
    /// The model's short reason ("Jason Snell on the new iPad"); empty until scored.
    public var relevanceWhy = ""
    /// What it is about in one to three words, from the same call; a topic the learned weights use.
    public var relevanceTopic = ""
    /// From a source that posts a lot (7 December 2026): whether the judge found it like the posts you read there;
    /// nil until judged.
    public var within: FeedWithinVerdict?
    // Retention (3 December 2026).
    /// Older than the "Keep items for" window, kept because the model rated it highly while you were away.
    public var keptAway = false
    /// The rule you taught that decided it (More, Less or Never in Feeds), set as the list is built.
    public var taught: TaughtMark?
    // X via Grok (7 December 2026).
    /// Favourite people on X: one person's digest or one post, as Grok reported them (cited posts only).
    public var x: XFeedPayload?
    /// The automatic X feed, identified by its stored address even in older rows without a payload.
    var isGrokFavourites = false
    // Podcast player (7 December 2026).
    /// A podcast episode's audio enclosure, chapters and transcript links; nil for episodes stored before 0.1.1 until
    /// the next refresh fills it in.
    public var episode: EpisodeMedia?
    // Link-only items (7 December 2026).
    /// The article this item only points to (a Hacker News or Lobsters listing, a Reddit link post, a short link-blog
    /// entry); nil when the item has text of its own. AI paths read the article instead (LinkedArticleReader.swift).
    public var linked: LinkedArticle.Pointer?
    /// A link-blog post's own page, when the item's `link` is the article it points to (Daring Fireball's linked
    /// list); nil otherwise.
    public var postLink: URL?
    /// Older than the window, kept as one of its show's latest episodes or because it is being heard (8 December
    /// 2026): it sits quietly under its show and never reaches For you, Favourites or the Brief.
    public var backCatalogue = false
    // Summaries switched off (9 December 2026).
    /// Its feed's address (the key a source's summary switch uses).
    public var feedURL = ""
    /// The reader turned automatic summaries off for its kind, source or author (`SummaryExclusions`): no gist is
    /// asked for or shown, and no automatic model pass reads it (`automaticAIAllowed`). Ask about this item still works.
    public var summaryOff = false

    /// Automatic model work may read this item: AI is allowed for its source and summaries are not switched off.
    /// Every background or unasked pass (gists, Favourites summaries, the Brief's overview, relevance, within-source
    /// verdicts, Topics, Ask across feeds) checks this; only Ask about this item reads past `summaryOff`.
    public var automaticAIAllowed: Bool { aiBlocked == nil && !summaryOff }

    public init(id: Int64, feedID: Int64, creator: String, title: String, link: URL?, published: Date, text: String, kind: FeedURL.Kind,
                seen: Bool = false, gist: String = "", why: String = "", commercial: Bool = false) {
        self.id = id; self.feedID = feedID; self.creator = creator; self.title = title; self.link = link; self.published = published
        self.text = text; self.kind = kind; self.seen = seen; self.gist = gist; self.why = why; self.commercial = commercial
    }

    /// The site the item links to, without `www.`.
    public var siteHost: String? {
        guard var h = link?.host(percentEncoded: false)?.lowercased(), !h.isEmpty else { return nil }
        if h.hasPrefix("www.") { h.removeFirst(4) }
        return h
    }

    /// "Save as Markdown".
    public func markdown(calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "d MMMM yyyy"
        var out = "# \(title)\n\n\(creator) · \(f.string(from: published))"
        if let link { out += "\n\n<\(link.absoluteString)>" }
        if !gist.isEmpty { out += "\n\n> \(gist)" }
        if !text.isEmpty { out += "\n\n\(text)" }
        return out + "\n"
    }

    /// A file name from the title, safe for any volume.
    public var markdownFileName: String {
        let base = title.components(separatedBy: CharacterSet(charactersIn: "/\\:*?\"<>|\n")).joined(separator: " ")
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return String((base.isEmpty ? "Item" : base).prefix(80)) + ".md"
    }
}

public struct FeedStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    /// Hosts the reader agreed Counterphase may fetch from (Settings → Out there).
    public static let hostsKey = "feeds.hosts"
    /// The longest "Keep items for" choice: how far back a newsletter's issues are read from mail.
    public static let keepDays = 30

    // MARK: Feeds

    public func feeds() throws -> [FeedSource] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM feed WHERE origin <> 'retired' ORDER BY added, id").compactMap(Self.source)
        }
    }

    /// When a followed feed last answered (the status bar's "Updated 2 min ago"); nil before any has.
    public func lastUpdated() throws -> Date? {
        try feeds().filter { !$0.muted && $0.enabled && $0.error == nil }.compactMap(\.fetched).max()
    }

    static func source(_ r: Row) -> FeedSource? {
        guard let url = URL(string: r["url"]) else { return nil }
        var f = FeedSource(id: r["id"], url: url, title: r["title"], kind: FeedURL.Kind(rawValue: r["kind"]) ?? .blog,
                           muted: (r["muted"] as Int) == 1, fetched: (r["fetched"] as Int64?).map { Date(timeIntervalSince1970: TimeInterval($0)) },
                           error: r["error"], origin: FeedSource.Origin(rawValue: r["origin"] ?? "ui") ?? .ui,
                           fileSpec: (r["file_spec"] as String?).flatMap { try? JSONDecoder().decode(FeedSpec.self, from: Data($0.utf8)) })
        f.storedMode = FeedMode(rawValue: r["mode"] ?? "") ?? FeedDefaults.mode
        f.storedBudget = r["budget"]
        f.storedMute = (r["mute"] as String?).flatMap { try? JSONDecoder().decode([String].self, from: Data($0.utf8)) } ?? []
        f.storedLabel = r["label"] ?? ""
        f.site = (r["site"] as String?).flatMap(URL.init(string:)).flatMap { ["http", "https"].contains($0.scheme?.lowercased() ?? "") ? $0 : nil }
        return f
    }

    /// Adds a feed in Settings (or from OPML). A feed already listed (by normalised address) is kept and becomes the
    /// reader's own, so it stays when the file entry goes.
    @discardableResult
    public func add(_ url: URL, kind: FeedURL.Kind, title: String = "", label: String = "", now: Date) throws -> Int64 {
        if let retired = RetiredFeed.matching(url.host(percentEncoded: false)) { throw retired }
        let identity = FeedAddress.identity(url.absoluteString)
        return try db.write { db in
            for r in try Row.fetchAll(db, sql: "SELECT id, url FROM feed") where FeedAddress.identity(r["url"]) == identity {
                try db.execute(sql: "UPDATE feed SET origin = 'ui' WHERE id = ?", arguments: [r["id"] as Int64])
                return r["id"]
            }
            try db.execute(sql: "INSERT INTO feed(url, title, kind, label, added) VALUES (?, ?, ?, ?, ?)",
                           arguments: [url.absoluteString, title, kind.rawValue, label, Int64(now.timeIntervalSince1970)])
            return db.lastInsertedRowID
        }
    }

    /// R3-D: adds many feeds in one transaction (an OPML file or a following list of hundreds). Addresses already
    /// listed become the reader's own, as with `add`. Returns how many rows are new.
    @discardableResult
    public func addMany(_ list: [(url: URL, kind: FeedURL.Kind, title: String, label: String)], now: Date) throws -> Int {
        try db.write { db in
            var known: [String: Int64] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, url FROM feed") { known[FeedAddress.identity(r["url"])] = r["id"] }
            var added = 0
            for item in list where RetiredFeed.matching(item.url.host(percentEncoded: false)) == nil {
                let identity = FeedAddress.identity(item.url.absoluteString)
                if let id = known[identity] {
                    try db.execute(sql: "UPDATE feed SET origin = 'ui' WHERE id = ?", arguments: [id])
                    continue
                }
                try db.execute(sql: "INSERT INTO feed(url, title, kind, label, added) VALUES (?, ?, ?, ?, ?)",
                               arguments: [item.url.absoluteString, item.title, item.kind.rawValue, item.label, Int64(now.timeIntervalSince1970)])
                known[identity] = db.lastInsertedRowID
                added += 1
            }
            return added
        }
    }

    /// R3-D: allows several hosts at once (the batch consent of an import).
    public static func allow(hosts: [String], in store: CounterphaseStore) throws {
        let hosts = Set(allowedHosts(store)).union(hosts.filter { !$0.isEmpty && RetiredFeed.matching($0) == nil })
        try store.setSetting(hostsKey, json: hosts.sorted())
    }

    public func remove(_ id: Int64) throws { try db.write { try $0.execute(sql: "DELETE FROM feed WHERE id = ?", arguments: [id]) } }

    public func setMuted(_ id: Int64, _ muted: Bool) throws {
        try db.write { try $0.execute(sql: "UPDATE feed SET muted = ? WHERE id = ?", arguments: [muted ? 1 : 0, id]) }
    }

    public func setMode(_ id: Int64, _ mode: FeedMode) throws {
        try db.write { try $0.execute(sql: "UPDATE feed SET mode = ? WHERE id = ?", arguments: [mode.rawValue, id]) }
    }

    /// Brings the feed table in line with counterphase.toml's `[[feeds]]`: entries are matched by normalised address;
    /// new ones are added (origin `file`; fetched only once their site is allowed); an entry that left the file is
    /// removed when only the file had it, or kept as the reader's own subscription otherwise.
    @discardableResult
    public func syncFile(_ specs: [FeedSpec], now: Date) throws -> (added: Int, removed: Int) {
        let enc = JSONEncoder()
        enc.outputFormatting = .sortedKeys
        return try db.write { db in
            var rows: [String: (id: Int64, origin: String)] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, url, origin FROM feed") {
                rows[FeedAddress.identity(r["url"])] = (r["id"], r["origin"])
            }
            var added = 0, removed = 0
            var listed = Set<String>()
            for spec in specs where RetiredFeed.at(spec.url) == nil {
                let target = FeedURL.normalise(spec.url)
                let url = target?.url.absoluteString ?? spec.url
                let id = FeedAddress.identity(url)
                listed.insert(id)
                let json = String(decoding: try enc.encode(spec), as: UTF8.self)
                if let row = rows[id] {
                    try db.execute(sql: "UPDATE feed SET file_spec = ? WHERE id = ?", arguments: [json, row.id])
                } else {
                    let kind = FeedURL.kind(config: spec.kind) ?? target?.kind ?? .blog
                    try db.execute(sql: "INSERT INTO feed(url, title, kind, added, origin, file_spec) VALUES (?, ?, ?, ?, 'file', ?)",
                                   arguments: [url, spec.title ?? "", kind.rawValue, Int64(now.timeIntervalSince1970), json])
                    rows[id] = (db.lastInsertedRowID, "file")
                    added += 1
                }
            }
            for r in try Row.fetchAll(db, sql: "SELECT id, url, origin FROM feed WHERE file_spec IS NOT NULL")
            where !listed.contains(FeedAddress.identity(r["url"])) {
                if (r["origin"] as String) == "file" {
                    try db.execute(sql: "DELETE FROM feed WHERE id = ?", arguments: [r["id"] as Int64])
                    removed += 1
                } else {
                    try db.execute(sql: "UPDATE feed SET file_spec = NULL WHERE id = ?", arguments: [r["id"] as Int64])
                }
            }
            return (added, removed)
        }
    }

    // MARK: Mutes

    public func mutes() throws -> FeedMutes {
        try db.read { db in
            var m = FeedMutes()
            for r in try Row.fetchAll(db, sql: "SELECT kind, value FROM feed_mute ORDER BY created, value") {
                switch FeedMutes.Kind(rawValue: r["kind"]) {
                case .creator: m.creators.append(r["value"])
                case .domain: m.domains.append(r["value"])
                case .keyword: m.keywords.append(r["value"])
                case nil: break
                }
            }
            return m
        }
    }

    public func mute(_ kind: FeedMutes.Kind, _ value: String, now: Date) throws {
        var v = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if kind == .domain {
            v = v.lowercased()
            if v.hasPrefix("www.") { v.removeFirst(4) }
        }
        guard !v.isEmpty, v.count <= 120 else { return }
        try db.write {
            try $0.execute(sql: "INSERT OR IGNORE INTO feed_mute(kind, value, created) VALUES (?, ?, ?)",
                           arguments: [kind.rawValue, v, Int64(now.timeIntervalSince1970)])
        }
    }

    public func unmute(_ kind: FeedMutes.Kind, _ value: String) throws {
        try db.write { try $0.execute(sql: "DELETE FROM feed_mute WHERE kind = ? AND value = ?", arguments: [kind.rawValue, value]) }
    }

    // MARK: Items

    /// Stores a fetched feed: new entries are inserted, known ones keep their seen mark and gist; the title is
    /// refreshed; items past the retention window and its grace (`FeedRetention`) are not stored, and this feed's are
    /// pruned unless kept (saved, in the Reading list, kept while you were away). A feed that turns out to be a
    /// podcast says so.
    ///
    /// `keepLongerText` (newsletters read from mail): a known item keeps its text when the new one is shorter. An
    /// issue's text never changes, so a shorter one is only the preview that stands in once the mail's full text was
    /// pruned, and it must not replace the full text Feeds already holds.
    @discardableResult
    public func record(_ feed: ParsedFeed, feedID: Int64, now: Date, etag: String? = nil, lastModified: String? = nil,
                       keepLongerText: Bool = false) throws -> Int {
        let ts = Int64(now.timeIntervalSince1970)
        return try db.write { db in
            let cutoff = FeedRetention.purgeCutoff(days: FeedRetention.days(db), now: now)
            // A show's latest episodes are kept whatever their age, so a show just followed has episodes to play
            // (8 December 2026; `PodcastShelf`).
            let stored = try String.fetchOne(db, sql: "SELECT kind FROM feed WHERE id = ?", arguments: [feedID])
            let shelf: Set<String> = feed.isPodcast || stored == FeedURL.Kind.podcast.rawValue ? PodcastShelf.latest(feed.entries, now: now) : []
            for e in feed.entries {
                let published = Int64((e.published ?? now).timeIntervalSince1970)
                guard published >= cutoff || shelf.contains(e.guid) else { continue }
                try db.execute(sql: """
                    INSERT INTO feed_item(feed_id, guid, title, link, author, published, text, fetched, points, image, video_id, duration, html, payload,
                      episode, post_link)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(feed_id, guid) DO UPDATE SET title = excluded.title, link = excluded.link, post_link = excluded.post_link,
                      text = CASE WHEN ? AND length(COALESCE(excluded.text, '')) < length(COALESCE(feed_item.text, ''))
                                  THEN feed_item.text ELSE excluded.text END,
                      points = COALESCE(excluded.points, points), image = COALESCE(excluded.image, image),
                      video_id = COALESCE(excluded.video_id, video_id), duration = COALESCE(excluded.duration, duration),
                      html = COALESCE(excluded.html, html), payload = COALESCE(excluded.payload, payload),
                      episode = COALESCE(excluded.episode, episode)
                    """, arguments: [feedID, e.guid, e.title, e.link, e.author, published, e.text, ts, e.points, e.image, e.videoID, e.duration,
                                     e.html, e.payload, e.episode?.json, e.permalink, keepLongerText])
            }
            let added = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM feed_item WHERE feed_id = ? AND fetched = ?", arguments: [feedID, ts]) ?? 0
            if feed.isPodcast {
                try db.execute(sql: "UPDATE feed SET kind = 'podcast' WHERE id = ? AND kind = 'blog'", arguments: [feedID])
            } else if !feed.entries.isEmpty {
                try db.execute(sql: "UPDATE feed SET kind = 'blog' WHERE id = ? AND kind = 'podcast'", arguments: [feedID])
            }
            try db.execute(sql: """
                DELETE FROM feed_item AS i WHERE i.feed_id = ? AND i.published < ? AND NOT \(FeedRetention.keptSQL)
                  AND i.id NOT IN (\(PodcastShelf.sql))
                """, arguments: [feedID, cutoff, ts])
            try db.execute(sql: """
                UPDATE feed SET title = CASE WHEN ? <> '' THEN ? ELSE title END, fetched = ?, error = NULL,
                  etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified) WHERE id = ?
                """, arguments: [feed.title, feed.title, ts, etag, lastModified, feedID])
            if let site = feed.link.flatMap(FeedParser.imageURL) {
                try db.execute(sql: "UPDATE feed SET site = ? WHERE id = ?", arguments: [site, feedID])
            }
            if feed.isPodcast {
                try db.execute(sql: "UPDATE feed SET kind = 'podcast' WHERE id = ? AND kind = 'blog'", arguments: [feedID])
                // Podcast player: episodes saved before 0.1.1 (no audio address) get it once the feed lists them again.
                try db.execute(sql: """
                    UPDATE saved_item SET episode = (SELECT i.episode FROM feed_item i WHERE i.id = saved_item.feed_item_id)
                    WHERE feed_id = ? AND episode IS NULL AND feed_item_id IS NOT NULL
                      AND EXISTS (SELECT 1 FROM feed_item i WHERE i.id = saved_item.feed_item_id AND i.episode IS NOT NULL)
                    """, arguments: [feedID])
            }
            return added
        }
    }

    /// The item's own markup, for the reader (one item at a time; the list never loads it).
    public func html(_ itemID: Int64) throws -> String? {
        try db.read { try String.fetchOne($0, sql: "SELECT html FROM feed_item WHERE id = ?", arguments: [itemID]) }
    }

    public func recordFailure(_ feedID: Int64, _ why: String, now: Date) throws {
        try db.write {
            try $0.execute(sql: "UPDATE feed SET fetched = ?, error = ? WHERE id = ?", arguments: [Int64(now.timeIntervalSince1970), why, feedID])
        }
    }

    public func validators(_ feedID: Int64) throws -> (etag: String?, lastModified: String?) {
        try db.read { db in
            let r = try Row.fetchOne(db, sql: "SELECT etag, last_modified FROM feed WHERE id = ?", arguments: [feedID])
            return (r?["etag"], r?["last_modified"])
        }
    }

    /// Items of feeds that are not muted, newest first, with the why built here. Unfiltered: Out there runs them
    /// through OutThereFilter (`outThere`). With `now`, only the retention window (`FeedRetention`) and kept items.
    public func items(context: ReaderContext = .empty, now: Date? = nil) throws -> [SocialItem] {
        let byID = Dictionary(uniqueKeysWithValues: try feeds().map { ($0.id, $0) })
        let policy = (try? db.read { SourcePolicy.load($0) }) ?? SourcePolicy()
        let noSummaries = (try? db.read { SummaryExclusionsStore.load($0) }) ?? SummaryExclusions()
        return try db.read { db in
            var window = ""
            var args: StatementArguments = []
            var shownFrom = Int64.min
            let ts = now.map { Int64($0.timeIntervalSince1970) } ?? 0
            if let now {
                shownFrom = FeedRetention.cutoff(days: FeedRetention.days(db), now: now)
                window = " AND (i.published >= ? OR \(FeedRetention.keptSQL) OR i.id IN (\(PodcastShelf.sql)))"
                args = [shownFrom, ts]
            }
            // Only pass possible video markup to the classifier. The reader still loads its own HTML on demand.
            let grokFavouritesURL = GrokFavouritesFeed.url
            let rows = try Row.fetchCursor(db, sql: """
                SELECT i.id, i.feed_id, i.author, i.title, i.link, i.published, i.text, i.seen, i.gist, i.gist_model, i.commercial,
                  i.saved, i.points, i.image, i.video_id, i.duration, i.relevance, i.relevance_why, i.relevance_topic, i.kept_until, i.payload,
                  i.episode, i.guid, i.post_link, CASE WHEN length(i.text) < 1500 THEN i.html END AS short_html,
                  i.within_fit, i.within_why,
                  CASE WHEN (f.kind IN ('blog', 'hackernews', 'topic') OR f.file_spec IS NOT NULL)
                    AND (i.html LIKE '%youtu%' OR i.html LIKE '%vimeo%') THEN i.html END AS video_markup
                FROM feed_item i JOIN feed f ON f.id = i.feed_id
                WHERE f.muted = 0 AND i.archived = 0 AND (
                  f.url NOT LIKE '\(NewsletterMail.scheme):%' OR EXISTS (
                    SELECT 1 FROM message m WHERE m.mid = i.guid AND m.list_id IS NOT NULL AND \(CounterphaseStore.liveMail)
                  )
                )\(window) ORDER BY i.published DESC, i.id DESC LIMIT 600
                """, arguments: args)
            var items: [SocialItem] = []
            while let r = try rows.next() {
                guard let feed = byID[r["feed_id"]] else { continue }
                let feedTitle = feed.displayTitle
                let author = (r["author"] as String?)?.trimmed ?? ""
                let creator = author.isEmpty || author.contains("@") && author.count > 40 ? (feedTitle.isEmpty ? "A feed" : feedTitle) : author
                var item = SocialItem(id: r["id"], feedID: r["feed_id"], creator: creator, title: r["title"],
                                      link: (r["link"] as String?).flatMap(URL.init(string:)),
                                      published: Date(timeIntervalSince1970: TimeInterval(r["published"] as Int64)), text: r["text"],
                                      kind: feed.effectiveKind, seen: (r["seen"] as Int) == 1,
                                      gist: r["gist"] ?? "", commercial: (r["commercial"] as Int) == 1)
                item.gistTried = !((r["gist_model"] as String?) ?? "").isEmpty
                item.saved = (r["saved"] as Int) == 1
                item.points = r["points"]
                item.digest = feed.mode == .digest
                item.label = feed.label
                item.source = .of(feedURL: feed.url)
                item.aiBlocked = item.source.aiBlockedReason(policy)
                item.why = Self.why(item, feedTitle: feedTitle, context: context)
                item.image = (r["image"] as String?).flatMap(URL.init(string:))
                item.videoID = r["video_id"]
                item.duration = r["duration"]
                item.episode = EpisodeMedia.decode(r["episode"])
                item.relevance = r["relevance"]
                item.relevanceWhy = r["relevance_why"] ?? ""
                item.relevanceTopic = r["relevance_topic"] ?? ""
                if let fit = (r["within_fit"] as Int?).flatMap(FeedWithinFit.init(rawValue:)) {
                    item.within = FeedWithinVerdict(fit: fit, why: r["within_why"] ?? "")
                }
                item.keptAway = (r["kept_until"] as Int64?).map { $0 > ts } == true && (r["published"] as Int64) < shownFrom
                // An episode older than the window, there as one of the show's latest or because it is being heard:
                // listed under its show only, never in For you, Favourites or the Brief.
                item.backCatalogue = feed.effectiveKind == .podcast && !item.keptAway && (r["published"] as Int64) < shownFrom
                item.sourceTitle = feedTitle.isEmpty ? creator : feedTitle
                item.iconHost = Self.iconHost(item, feed: feed)
                switch item.source {
                case .grokResearch:
                    item.isGrokFavourites = feed.url == grokFavouritesURL
                    item.x = XFeedPayload.decode(r["payload"])
                case .standard:
                    switch item.kind {
                    case .blog, .hackernews, .topic:
                        item.articleVideo = FeedArticleVideo.detect(text: item.text, html: r["video_markup"])
                        item.postLink = (r["post_link"] as String?).flatMap(URL.init(string:))
                        if item.articleVideo == nil {
                            item.linked = LinkedFeedItems.pointer(text: item.text, html: r["short_html"], link: item.link,
                                                                  guid: r["guid"] ?? "", postLink: item.postLink, author: creator,
                                                                  feed: feed)
                        }
                    case .video, .post, .podcast, .newsletter: break
                    }
                case .telegramChannel, .telegramMessages: break
                }
                item.feedURL = feed.url.absoluteString
                SummaryScope.apply(noSummaries, to: &item)
                item.interest = Self.interest(item, context: context)
                items.append(item)
            }
            return items
        }
    }

    /// What the Out there tab shows: the items through the anti-noise filter (mutes, fade, de-duplication, already
    /// covered, budgets, ranking).
    public func outThere(context: ReaderContext = .empty, writers: [String] = [], now: Date) throws -> [SocialItem] {
        let feeds = try feeds()
        let raw = try items(context: context, now: now)
        let covered = (try? NewsletterMail.coveredLinks(db, now: now)) ?? []
        return OutThereFilter.apply(raw, feeds: feeds, mutes: try mutes(), interests: context.interests, writers: writers,
                                    newsletterLinks: covered, now: now)
    }

    /// The site whose icon stands for the item's source: the article's own site for Hacker News and topic feeds (the
    /// publisher is the source there), else the home page the feed declares, else the feed's host. None for newsletters
    /// read from mail and Grok research.
    static func iconHost(_ item: SocialItem, feed: FeedSource) -> String? {
        if feed.isLocal || item.source == .grokResearch { return nil }
        if item.kind == .hackernews || item.kind == .topic { return item.siteHost }
        var h = (feed.site?.host(percentEncoded: false) ?? feed.host).lowercased()
        if h.hasPrefix("www.") { h.removeFirst(4) }
        return h.isEmpty ? nil : h
    }

    /// The first interest (Settings → You) the item's own words name as a whole word or phrase (`matchText`).
    static func interest(_ item: SocialItem, context: ReaderContext) -> String? {
        guard !context.interests.isEmpty else { return nil }
        let hay = matchText(item).lowercased()
        return context.interests.first {
            let needle = $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !needle.isEmpty && OutThereFilter.contains(hay, word: needle)
        }
    }

    /// What interests and mentions are matched against: the item's own words, never boilerplate (9 December 2026: two
    /// short @levelsio posts showed "Touches on AI" because Grok's footer, "Written by Grok (xAI)…", rode in the
    /// text). X items: the post and the post it answers or quotes, or a person's headline, summary and posts. Others:
    /// the title and the start of the text. Grok's footer, post headers ("• Reply: @handle, 8 Dec 10:00"), picture
    /// descriptions, links and @handles are left out.
    static func matchText(_ item: SocialItem, limit: Int = 1200, title: Bool = true) -> String {
        var parts: [String]
        if let post = item.x?.post {
            parts = [post.text, post.context?.text ?? ""]
        } else if let d = item.x?.person {
            parts = [d.headline, d.summary] + d.posts.flatMap { [$0.text, $0.context?.text ?? ""] }
        } else {
            parts = (title ? [item.title] : []) + [String(item.text.prefix(limit))]
        }
        var hay = parts.joined(separator: "\n").replacingOccurrences(of: GrokFavouritesFeed.footer, with: " ")
        for pattern in Self.boilerplate {
            hay = hay.replacingOccurrences(of: pattern, with: " ", options: [.regularExpression, .caseInsensitive])
        }
        return hay
    }

    /// Lines and tokens that are never the item's own words.
    static let boilerplate = [
        #"(?m)^\s*•\s*(Post|Reply|Quote|Repost):\s*@\w+[^\n]*$"#,     // XPostText's header line
        #"(?m)^\s*Picture:[^\n]*$"#,                                     // Grok's picture descriptions
        #"(?m)^\s*Quiet in this refresh:[^\n]*$"#,
        #"(?m)^\s*(Replying to|Quoting|Reposted from)\s+[^:\n]*:"#,     // the label, not the parent's text
        #"(?:https?://|www\.)\S+"#,
        #"(?<![\w.])@\w{1,30}"#,
    ]

    /// Why an item is here, from what the reader told Counterphase (Settings → You) and which feed it came from.
    static func why(_ item: SocialItem, feedTitle: String, context: ReaderContext) -> String {
        if let interest = Self.interest(item, context: context) {
            return "Touches on \(interest), one of your interests"
        }
        if item.commercial { return "Reads like an advert" }
        if item.source == .grokResearch { return "Grok's summary for \(feedTitle.isEmpty ? "a topic" : feedTitle), a research topic you set" }
        let source = feedTitle.isEmpty ? item.creator : feedTitle
        switch item.kind {
        case .video: return "New video from \(source), a channel you follow"
        case .post: return "New post from \(source), an account you follow"
        case .blog: return "New from \(source), a feed you follow"
        case .podcast: return "New episode of \(source), a podcast you follow"
        case .hackernews: return "On Hacker News with \(item.points ?? 0) points"
        case .newsletter: return "From \(source), a newsletter in your mail"
        case .topic: return "In the news for \(feedTitle.isEmpty ? "a topic" : feedTitle), a topic you follow"
        }
    }

    public func markSeen(_ id: Int64, _ seen: Bool = true) throws {
        try db.write { try $0.execute(sql: "UPDATE feed_item SET seen = ? WHERE id = ?", arguments: [seen ? 1 : 0, id]) }
    }

    /// E, or a section's Archive all: out of Feeds for good (it still fades and is pruned as usual). Undo clears it.
    public func setArchived(_ ids: [Int64], _ on: Bool = true) throws {
        guard !ids.isEmpty else { return }
        try db.write { db in
            for chunk in stride(from: 0, to: ids.count, by: 500) {
                let part = ids[chunk..<min(chunk + 500, ids.count)]
                try db.execute(sql: "UPDATE feed_item SET archived = ? WHERE id IN (\(part.map { _ in "?" }.joined(separator: ",")))",
                               arguments: StatementArguments([on ? 1 : 0] + part.map { $0 as any DatabaseValueConvertible }))
            }
        }
    }

    /// An explicit save: the item outlives the fade and the retention window.
    public func setSaved(_ id: Int64, _ on: Bool = true) throws {
        try db.write { try $0.execute(sql: "UPDATE feed_item SET saved = ? WHERE id = ?", arguments: [on ? 1 : 0, id]) }
    }

    /// Deletes every item past the window and its grace that is not kept (saved, in the Reading list, kept while you
    /// were away), whichever feed it is from (muted ones included). Returns how many went.
    @discardableResult
    public func purge(now: Date) throws -> Int {
        try db.write { db in
            let cutoff = FeedRetention.purgeCutoff(days: FeedRetention.days(db), now: now)
            try db.execute(sql: """
                DELETE FROM feed_item AS i WHERE i.published < ? AND NOT \(FeedRetention.keptSQL)
                  AND i.feed_id NOT IN (SELECT id FROM feed WHERE origin = 'retired')
                  AND i.id NOT IN (\(PodcastShelf.sql))
                """,
                           arguments: [cutoff, Int64(now.timeIntervalSince1970)])
            return db.changesCount
        }
    }

    /// While you were away (no activity for longer than the window): up to `cap` unread items the model rated 3 that
    /// have left the window stay for one more window, at most two per feed, best and newest first. Never twice for an
    /// item, never more than `cap` kept at once. Returns the ids kept.
    @discardableResult
    public func keepWhileAway(now: Date, cap: Int = FeedRetention.awayCap) throws -> [Int64] {
        let ts = Int64(now.timeIntervalSince1970)
        return try db.write { db in
            let days = FeedRetention.days(db)
            let already = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM feed_item WHERE kept_until > ?", arguments: [ts]) ?? 0
            let room = cap - already
            guard room > 0 else { return [] }
            let rows = try Row.fetchAll(db, sql: """
                SELECT i.id, i.feed_id FROM feed_item i JOIN feed f ON f.id = i.feed_id
                WHERE f.muted = 0 AND i.archived = 0 AND i.seen = 0 AND i.saved = 0 AND i.commercial = 0 AND i.kept_until IS NULL
                  AND i.relevance >= 3 AND i.published < ?
                ORDER BY i.relevance DESC, i.published DESC, i.id DESC LIMIT 60
                """, arguments: [FeedRetention.cutoff(days: days, now: now)])
            var perFeed: [Int64: Int] = [:], kept: [Int64] = []
            for r in rows {
                let feed: Int64 = r["feed_id"]
                guard perFeed[feed, default: 0] < 2 else { continue }
                perFeed[feed, default: 0] += 1
                kept.append(r["id"])
                if kept.count == room { break }
            }
            let until = ts + Int64(days * 86_400)
            for id in kept { try db.execute(sql: "UPDATE feed_item SET kept_until = ? WHERE id = ?", arguments: [until, id]) }
            return kept
        }
    }

    public func setGist(_ id: Int64, gist: String, model: String) throws {
        try db.write { try $0.execute(sql: "UPDATE feed_item SET gist = ?, gist_model = ? WHERE id = ?", arguments: [gist, model, id]) }
    }

    public func setCommercial(_ id: Int64, _ on: Bool) throws {
        try db.write { try $0.execute(sql: "UPDATE feed_item SET commercial = ? WHERE id = ?", arguments: [on ? 1 : 0, id]) }
    }

    /// Items without a classifier answer yet (gist_model empty) — the floor runs once per item.
    func unfloored() throws -> [(Int64, ClassifierInput)] {
        try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT i.id, i.title, i.text, i.author, f.title AS feed_title, f.url FROM feed_item i JOIN feed f ON f.id = i.feed_id
                WHERE i.gist_model IS NULL ORDER BY i.published DESC LIMIT 200
                """).map { r in
                let host = URL(string: r["url"])?.host() ?? "mail.local"
                let name = (r["author"] as String?) ?? (r["feed_title"] as String)
                // Negative ids: the rules must not find a mail header with the same number.
                return (r["id"], ClassifierInput(id: -(r["id"] as Int64), from: "\(name) <feed@\(host)>", subject: r["title"], text: r["text"]))
            }
        }
    }

    func markFloored(_ id: Int64, commercial: Bool) throws {
        try db.write {
            try $0.execute(sql: "UPDATE feed_item SET commercial = ?, gist_model = COALESCE(gist_model, '') WHERE id = ?",
                           arguments: [commercial ? 1 : 0, id])
        }
    }

    // MARK: Disclosure

    public static func allowedHosts(_ store: CounterphaseStore) -> [String] {
        (try? store.setting(hostsKey, as: [String].self)) ?? []
    }

    public static func allow(_ host: String, in store: CounterphaseStore) throws {
        if let retired = RetiredFeed.matching(host) { throw retired }
        var hosts = allowedHosts(store)
        if !hosts.contains(host) { hosts.append(host) }
        try store.setSetting(hostsKey, json: hosts.sorted())
    }

    /// Sites of enabled feeds (from Settings, OPML or the file) that have not been agreed yet: nothing is fetched from
    /// them until the reader allows each one.
    public static func pendingHosts(_ feeds: [FeedSource], allowed: [String]) -> [String] {
        let ok = Set(allowed)
        var out: [String] = []
        for f in feeds where f.enabled && !f.muted && !f.isLocal && !f.host.isEmpty && !ok.contains(f.host) && !out.contains(f.host) {
            out.append(f.host)
        }
        return out.sorted()
    }

    /// The sentence the reader ticks before the first feed from a host is fetched.
    public static func disclosure(host: String) -> String {
        if host == HackerNews.host {
            return "Counterphase asks \(host), Hacker News's official API, for its top stories about every half hour: the list, then up to \(HackerNews.maxItems) stories by number. Nothing about you or your mail is sent."
        }
        if host == TopicProvider.googleNews.host { return TopicFeed.disclosure(.googleNews) }
        if host == TopicProvider.bingNews.host { return TopicFeed.disclosure(.bingNews) }
        if host == "www.google.com" { return TopicFeed.alertsDisclosure }
        if host == BlueskyAddress.host {
            return "Counterphase fetches the public profile feeds of Bluesky accounts you follow here from bsky.app about every half hour. Only each feed's address is requested; you stay signed out."
        }
        if host == YouTubeAddress.host {
            return "Counterphase fetches YouTube's public channel feeds from www.youtube.com about every half hour. Only each feed's address is requested; you stay signed out."
        }
        return "Counterphase fetches this feed from \(host) about every half hour. Only the feed's address is requested; nothing about you or your mail is sent."
    }
}

// MARK: - Fetching

/// One GET per feed. The app uses URLSession without cookies or a cache; tests pass a fake.
public protocol FeedFetching: Sendable {
    func fetch(_ url: URL, etag: String?, lastModified: String?) async throws -> FeedResponse
    /// The same with its own size cap: podcast feeds carry their whole back catalogue (8 December 2026).
    func fetch(_ url: URL, etag: String?, lastModified: String?, limit: Int) async throws -> FeedResponse
}

extension FeedFetching {
    public func fetch(_ url: URL, etag: String?, lastModified: String?, limit: Int) async throws -> FeedResponse {
        try await fetch(url, etag: etag, lastModified: lastModified)
    }
}

public struct FeedResponse: Sendable {
    public var data: Data?
    public var etag: String?
    public var lastModified: String?
    public init(data: Data?, etag: String? = nil, lastModified: String? = nil) { self.data = data; self.etag = etag; self.lastModified = lastModified }
}

public struct URLSessionFeedFetcher: FeedFetching {
    let session: URLSession
    public static let maxBytes = 3 * 1024 * 1024
    /// A podcast feed with years of episodes and long show notes runs to several megabytes.
    public static let podcastMaxBytes = 16 * 1024 * 1024

    public init(configuration: URLSessionConfiguration? = nil) {
        let c = configuration ?? {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpCookieStorage = nil
            cfg.httpShouldSetCookies = false
            cfg.urlCache = nil
            cfg.timeoutIntervalForRequest = 15
            cfg.httpAdditionalHeaders = ["User-Agent": "Counterphase feed reader", "Accept": "application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml"]
            return cfg
        }()
        session = URLSession(configuration: c)
    }

    public func fetch(_ url: URL, etag: String?, lastModified: String?) async throws -> FeedResponse {
        try await fetch(url, etag: etag, lastModified: lastModified, limit: Self.maxBytes)
    }

    public func fetch(_ url: URL, etag: String?, lastModified: String?, limit: Int) async throws -> FeedResponse {
        var request = URLRequest(url: url)
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        if let lastModified { request.setValue(lastModified, forHTTPHeaderField: "If-Modified-Since") }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw FeedParseError.malformed("no answer") }
        if http.statusCode == 304 { return FeedResponse(data: nil) }
        // "Slow down" (429, 503) holds back the whole host, as long as the site asks (FeedRefresh.swift).
        if FeedHTTPError.isRefusal(http.statusCode) {
            throw FeedHTTPError.refused(status: http.statusCode,
                                        retryAfter: FeedHTTPError.retryAfter(http.value(forHTTPHeaderField: "Retry-After"), now: Date()))
        }
        guard (200..<300).contains(http.statusCode) else { throw FeedParseError.malformed("HTTP \(http.statusCode)") }
        if response.expectedContentLength > limit {
            throw FeedParseError.malformed("the feed is larger than \(limit / 1_048_576) MB")
        }
        let data = try await Self.readBounded(bytes, limit: limit)
        return FeedResponse(data: data, etag: http.value(forHTTPHeaderField: "ETag"), lastModified: http.value(forHTTPHeaderField: "Last-Modified"))
    }

    /// Streams bytes up to `limit`, aborting immediately if the response grows past the cap (S7, 5 December 2026).
    static func readBounded<S: AsyncSequence>(_ bytes: S, limit: Int = maxBytes) async throws -> Data where S.Element == UInt8 {
        var data = Data()
        for try await byte in bytes {
            if data.count >= limit {
                throw FeedParseError.malformed("the feed is larger than \(limit / 1_048_576) MB")
            }
            data.append(byte)
        }
        return data
    }
}

/// Fetches every feed that is due from an allowed host, stores it, runs the floor on new items.
public struct FeedRefresher: Sendable {
    /// A feed is fetched again once its last fetch is this old (unless forced: Sync Now, ⌘R in Feeds).
    public static let defaultInterval: TimeInterval = 30 * 60

    public var store: CounterphaseStore
    public var fetcher: any FeedFetching
    public var interval: TimeInterval = defaultInterval

    public init(store: CounterphaseStore, fetcher: any FeedFetching = URLSessionFeedFetcher(), interval: TimeInterval = defaultInterval) {
        self.store = store; self.fetcher = fetcher; self.interval = interval
    }

    /// Returns how many feeds were fetched.
    @discardableResult
    public func refresh(now: Date, force: Bool = false) async -> Int { await run(now: now, force: force).fetched }

    /// One pass. `force` skips the age rule, never a host's backoff: a site that asked Counterphase to wait is not
    /// asked again before then, by hand or not.
    public func run(now: Date, force: Bool = false) async -> FeedRefreshReport {
        let feeds = FeedStore(store.db)
        let hosts = Set(FeedStore.allowedHosts(store))
        guard let list = try? feeds.feeds() else { return FeedRefreshReport() }
        var backoff = FeedHostBackoff.load(store)
        let before = backoff
        var report = FeedRefreshReport()
        var fetched = 0
        defer { if backoff != before { backoff.save(store) } }
        // R3-C: built-in connections fetch themselves; Grok research topics run through GrokResearchRunner.
        for f in list where !f.muted && f.enabled && !ConnectionAddress.handles(f.url) && !GrokResearchFeeds.isTopicURL(f.url) {
            if !force, let at = f.fetched, now.timeIntervalSince(at) < interval { continue }
            // A newsletter is read from the mail already on this Mac: no network.
            if f.isLocal {
                if let listID = NewsletterMail.listID(f.url), let parsed = try? NewsletterMail.feed(store.db, listID: listID, now: now) {
                    _ = try? feeds.record(parsed, feedID: f.id, now: now, keepLongerText: true)
                    fetched += 1
                }
                continue
            }
            guard hosts.contains(f.host) else { continue }
            if let until = backoff.waiting(f.host, now: now) { report.waiting[f.host] = until; continue }
            if f.effectiveKind == .hackernews {
                do {
                    try feeds.record(try await HackerNews.fetch(with: fetcher, minPoints: f.minPoints), feedID: f.id, now: now)
                    backoff.answered(f.host)
                    fetched += 1
                } catch {
                    note(error, feed: f, backoff: &backoff, report: &report, now: now)
                }
                continue
            }
            let v: (etag: String?, lastModified: String?) = (try? feeds.validators(f.id)) ?? (nil, nil)
            do {
                let r = f.effectiveKind == .podcast
                    ? try await fetcher.fetch(f.url, etag: v.etag, lastModified: v.lastModified, limit: URLSessionFeedFetcher.podcastMaxBytes)
                    : try await fetcher.fetch(f.url, etag: v.etag, lastModified: v.lastModified)
                if let data = r.data {
                    var parsed = try FeedParser.parse(data)
                    if f.effectiveKind == .topic { parsed = TopicFeed.shape(parsed, keepTitle: f.host == "www.google.com") }   // R3-D: publisher out of the title, redirects unwrapped
                    try feeds.record(parsed, feedID: f.id, now: now, etag: r.etag, lastModified: r.lastModified)
                } else {
                    try feeds.record(ParsedFeed(title: "", link: nil, entries: []), feedID: f.id, now: now)
                }
                backoff.answered(f.host)
                fetched += 1
            } catch {
                note(error, feed: f, backoff: &backoff, report: &report, now: now)
            }
        }
        await floor()
        report.fetched = fetched
        return report
    }

    /// A failed fetch: recorded on the feed; a refusal also holds back the host (the rest of this pass included).
    private func note(_ error: any Error, feed f: FeedSource, backoff: inout FeedHostBackoff, report: inout FeedRefreshReport, now: Date) {
        if case FeedHTTPError.refused(_, let retryAfter) = error {
            report.waiting[f.host] = backoff.refused(f.host, retryAfter: retryAfter, now: now)
        }
        try? FeedStore(store.db).recordFailure(f.id, Self.describe(error), now: now)
    }

    /// The classifier floor (rules, on this Mac) on items not seen by it yet: promotional items are held back.
    public func floor() async {
        let feeds = FeedStore(store.db)
        let rules = RulesClassifier(rules: CoreCategoryRules(), headers: nil, revision: "feeds-1")
        for (id, input) in (try? feeds.unfloored()) ?? [] {
            let c = try? await rules.classify(input, .v1)
            try? feeds.markFloored(id, commercial: c?.top("commercial") == "yes" || c?.top("category") == "promotion")
        }
    }

    static func describe(_ error: any Error) -> String {
        switch error {
        case FeedParseError.notAFeed: "That address is not an RSS, Atom or JSON feed"
        case FeedParseError.malformed(let why): "Could not read the feed (\(why))"
        case FeedHTTPError.refused(let status, _): "The site asked Counterphase to wait (HTTP \(status)); it will try again later"
        case let e as URLError: "Could not reach it (\(e.code.rawValue))"
        default: "Could not read the feed"
        }
    }
}
