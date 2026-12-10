// Link-only feed items read through to their article (7 December 2026, Marc's bug: a Hacker News Front Page item
// whose feed body is only "Article URL: …, Comments URL: …, Points, # Comments" was summarised, scored, summarised
// again and asked about from that stub alone). `LinkedArticle` (CounterphaseCore) decides when an item is only a
// pointer; this file reads the page it points to and hands every AI path the article instead.
//
// Fetching follows Full article's privacy stance: an ephemeral session, no cookies sent or kept, no URL cache, one
// GET of at most 2 MB with a 15-second limit, HTML only. Pages are read only when an AI path needs the text (a gist,
// Summarise, Ask, a Brief favourites card, Focus), never by crawling the feed: background gists fetch at most
// `backgroundBudget` pages a pass and leave the rest for later. The extracted text (reader-mode blocks with "#"
// headings) is cached in memory for this run of the app, LRU, `cacheCap` pages; a page that could not be read (an
// error, a refusal, a paywall's few lines) is remembered for `failureRetry` and every path falls back to the listing
// with "Only the link was available." Sources the reader keeps from AI (Settings → Out there) are never fetched for AI.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore

/// One page GET. The app uses URLSession without cookies or a cache; tests pass a fake.
public protocol ArticlePageFetching: Sendable {
    /// The page's HTML, or a thrown error when it could not be read.
    func page(_ url: URL) async throws -> String
}

public enum ArticlePageError: Error, Sendable, Equatable {
    case status(Int)
    case notHTML
    case tooLarge
}

public struct URLSessionArticlePageFetcher: ArticlePageFetching {
    public static let maxBytes = 2 * 1024 * 1024
    let session: URLSession

    public init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpCookieStorage = nil
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 20
        cfg.httpAdditionalHeaders = ["Accept": "text/html,application/xhtml+xml"]
        // Pages named by a feed or a mail are untrusted: a redirect may lead only to a public host, never to this Mac
        // or the LAN (`URLSessionConnectionHTTP.RedirectGuard`).
        session = URLSession(configuration: cfg, delegate: URLSessionConnectionHTTP.RedirectGuard(.publicHosts), delegateQueue: nil)
    }

    public func page(_ url: URL) async throws -> String {
        let (bytes, response) = try await session.bytes(for: URLRequest(url: url))
        guard let http = response as? HTTPURLResponse else { throw ArticlePageError.status(0) }
        guard (200..<300).contains(http.statusCode) else { throw ArticlePageError.status(http.statusCode) }
        let type = (http.value(forHTTPHeaderField: "Content-Type") ?? "text/html").lowercased()
        guard type.contains("html") else { throw ArticlePageError.notHTML }
        if response.expectedContentLength > Self.maxBytes { throw ArticlePageError.tooLarge }
        var data = Data()
        for try await byte in bytes {
            if data.count >= Self.maxBytes { break }     // the article is near the top; the rest is not needed
            data.append(byte)
        }
        return String(decoding: data, as: UTF8.self)
    }
}

/// Reads and caches linked articles. One shared instance for the app; tests make their own with a fake fetcher.
public actor LinkedArticleReader {
    public static let shared = LinkedArticleReader()
    public static let cacheCap = 64
    /// A page that could not be read is not asked for again before this.
    public static let failureRetry: TimeInterval = 60 * 60
    /// Fewer characters than this after extraction reads as a paywall, a sign-in wall or an error page.
    public static let minArticleCharacters = 500
    /// Pages a background gist pass may fetch; items beyond it wait for a later pass or for their row to show.
    public static let backgroundBudget = 6

    enum Entry { case text(String), failed(Date) }

    private let fetcher: any ArticlePageFetching
    private let now: @Sendable () -> Date
    private var cache: [String: Entry] = [:]
    private var order: [String] = []
    private var inFlight: [String: Task<String?, Never>] = [:]
    /// Pages actually requested (tests).
    public private(set) var fetches = 0

    public init(fetcher: any ArticlePageFetching = URLSessionArticlePageFetcher(), now: @escaping @Sendable () -> Date = { Date() }) {
        self.fetcher = fetcher
        self.now = now
    }

    /// The article's text from the cache, without a fetch: nil when not read yet or not readable.
    public func cached(_ url: URL) -> String? {
        if case .text(let t)? = cache[url.absoluteString] { return t }
        return nil
    }

    /// Whether a read would come from memory (text or a recent failure): no network.
    public func isSettled(_ url: URL) -> Bool {
        switch cache[url.absoluteString] {
        case .text?: true
        case .failed(let at)?: now().timeIntervalSince(at) < Self.failureRetry
        case nil: false
        }
    }

    /// The article's reader text, fetched once and cached; nil when the page could not be read.
    public func article(_ url: URL) async -> String? {
        let key = url.absoluteString
        switch cache[key] {
        case .text(let t)?: touch(key); return t
        case .failed(let at)? where now().timeIntervalSince(at) < Self.failureRetry: return nil
        default: break
        }
        if let running = inFlight[key] { return await running.value }
        fetches += 1
        let fetcher = fetcher
        let task = Task<String?, Never> {
            guard let html = try? await fetcher.page(url) else { return nil }
            return Self.extract(html: html)
        }
        inFlight[key] = task
        let text = await task.value
        inFlight[key] = nil
        remember(key, text.map(Entry.text) ?? .failed(now()))
        return text
    }

    /// Reader-mode text from a page; nil when what is left is too short to be the article.
    public nonisolated static func extract(html: String) -> String? {
        guard let text = StoreKnowledgeServices.articleText(html: html, plain: nil) else { return nil }
        let clean = UntrustedText.scrub(text).trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.count >= minArticleCharacters ? String(clean.prefix(LinkedArticle.maxArticleCharacters)) : nil
    }

    private func touch(_ key: String) {
        order.removeAll { $0 == key }
        order.append(key)
    }

    private func remember(_ key: String, _ entry: Entry) {
        cache[key] = entry
        touch(key)
        while order.count > Self.cacheCap { cache[order.removeFirst()] = nil }
    }
}

/// A feed item's text for AI, reading through to its article when the item is only a link.
public struct LinkedFeedText: Sendable, Hashable {
    public var pointer: LinkedArticle.Pointer
    /// The listing and the article, or the listing with "Only the link was available."
    public var text: String
    /// The article was read.
    public var hasArticle: Bool
}

public enum LinkedFeedItems {
    /// Kinds whose items can be pointers: blog, Hacker News and news alerts (not videos, podcasts, posts, newsletters).
    public static func articleKind(_ kind: FeedURL.Kind) -> Bool {
        switch kind {
        case .blog, .hackernews, .topic: true
        case .video, .post, .podcast, .newsletter: false
        }
    }

    /// The pointer for a stored item, read from the store (no network); nil when the item has text of its own, its
    /// feed is X via Grok or Telegram, or the item is gone.
    public static func pointer(itemID: Int64, store: CounterphaseStore) -> (pointer: LinkedArticle.Pointer, feedID: Int64)? {
        guard let (row, feed) = try? store.db.read({ db -> (Row, FeedSource)? in
            guard let item = try Row.fetchOne(db, sql: "SELECT feed_id, text, html, link, guid, post_link, author FROM feed_item WHERE id = ?", arguments: [itemID]),
                  let f = try Row.fetchOne(db, sql: "SELECT * FROM feed WHERE id = ?", arguments: [item["feed_id"] as Int64]),
                  let source = FeedStore.source(f) else { return nil }
            return (item, source)
        }) else { return nil }
        let author = ((row["author"] as String?) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let p = pointer(text: row["text"] ?? "", html: row["html"], link: (row["link"] as String?).flatMap(URL.init(string:)),
                              guid: row["guid"] ?? "", postLink: (row["post_link"] as String?).flatMap(URL.init(string:)),
                              author: author.isEmpty ? feed.displayTitle : author, feed: feed) else { return nil }
        return (p, feed.id)
    }

    /// The pointer for an item of `feed`, from its stored text, markup (read only when the text is short) and link.
    static func pointer(text: String, html: String?, link: URL?, guid: String, postLink: URL? = nil, author: String = "",
                        feed: FeedSource) -> LinkedArticle.Pointer? {
        guard SourceProvenance.of(feedURL: feed.url) == .standard, !feed.isLocal else { return nil }
        return LinkedArticle.pointer(text: text, html: text.count < 1_500 ? html : nil, link: link, guid: guid,
                                     feedAddress: feed.url, feedSite: feed.site, postLink: postLink, author: author,
                                     articleKind: articleKind(feed.effectiveKind))
    }

    /// On-demand pointer for a Mastodon/Bluesky `.post` that shares a single external article URL (used by Ask about
    /// this item so Key points / questions read the linked article instead of just the short social post).
    public static func socialPostPointer(itemID: Int64, store: CounterphaseStore) -> (pointer: LinkedArticle.Pointer, feedID: Int64)? {
        guard let (row, feed) = try? store.db.read({ db -> (Row, FeedSource)? in
            guard let item = try Row.fetchOne(db, sql: "SELECT feed_id, text, html, link, guid, post_link, author FROM feed_item WHERE id = ?", arguments: [itemID]),
                  let f = try Row.fetchOne(db, sql: "SELECT * FROM feed WHERE id = ?", arguments: [item["feed_id"] as Int64]),
                  let source = FeedStore.source(f) else { return nil }
            return (item, source)
        }) else { return nil }
        guard feed.effectiveKind == .post, SourceProvenance.of(feedURL: feed.url) == .standard, !feed.isLocal else { return nil }
        let text: String = row["text"] ?? ""
        let html: String? = row["html"]
        let link = (row["link"] as String?).flatMap(URL.init(string:))
        let postLink = (row["post_link"] as String?).flatMap(URL.init(string:))
        let author = ((row["author"] as String?) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        // Extract outbound https URL from text or html (excluding the social server itself)
        let ownHost = (feed.url.host ?? link?.host ?? "").lowercased()
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let combined = text + "\n" + (html ?? "")
        let ns = combined as NSString
        var found: URL?
        if let detector {
            for m in detector.matches(in: combined, range: NSRange(location: 0, length: ns.length)) {
                guard let u = m.url, u.scheme?.lowercased() == "https",
                      let host = u.host?.lowercased(), !host.isEmpty,
                      host != ownHost, !host.hasSuffix("." + ownHost),
                      PublicHost.isPublic(host),
                      !Self.isSocialMentionOrTag(u) else { continue }
                found = u
                break
            }
        }
        guard let articleURL = found else { return nil }
        let pointer = LinkedArticle.Pointer(
            url: articleURL,
            commentary: String(text.prefix(400)),
            commentator: author.isEmpty ? feed.displayTitle : author,
            post: postLink ?? link
        )
        return (pointer, feed.id)
    }

    /// True when `url` is a Fediverse/Bluesky @mention profile or #hashtag link rather than a shared article.
    public static func isSocialMentionOrTag(_ url: URL) -> Bool {
        let parts = url.pathComponents.filter { $0 != "/" }
        guard let first = parts.first?.lowercased() else { return false }
        // Mastodon/Fediverse @mention profile: /@alice or /users/alice
        if first.hasPrefix("@") && parts.count == 1 { return true }
        if first == "users" && parts.count == 2 { return true }
        // Mastodon/Fediverse/Bluesky hashtags: /tags/foo, /tag/foo, /hashtag/foo
        if (first == "tags" || first == "tag" || first == "hashtag") && parts.count <= 2 { return true }
        // Bluesky profile mention: bsky.app/profile/<handle> (without /post/...)
        if (url.host?.lowercased() == "bsky.app") && first == "profile" && parts.count == 2 { return true }
        return false
    }

    /// The text every AI path reads for a link-only item: nil when the item is not one or its source is kept from AI
    /// (then nothing is fetched). `fetch: false` uses only what is cached (no network; the listing when not read yet).
    public static func text(itemID: Int64, store: CounterphaseStore, reader: LinkedArticleReader = .shared,
                            fetch: Bool = true, includeSocialPost: Bool = false) async -> LinkedFeedText? {
        guard let found = pointer(itemID: itemID, store: store) ?? (includeSocialPost ? socialPostPointer(itemID: itemID, store: store) : nil) else { return nil }
        guard StoreKnowledgeServices.aiBlocked(feed: found.feedID, store: store) == nil else { return nil }
        let article = fetch ? await reader.article(found.pointer.url) : await reader.cached(found.pointer.url)
        return LinkedFeedText(pointer: found.pointer, text: LinkedArticle.compose(found.pointer, article: article),
                              hasArticle: article != nil)
    }
}

extension SocialItem {
    /// The text a model reads in place of a link-only item's stub when its article has not been read (yet, or for
    /// a path that never fetches): the listing's facts and where it links, never the raw "Article URL: …"
    /// boilerplate. The item's own text otherwise.
    var aiExcerpt: String {
        guard let linked else { return text }
        return LinkedArticle.listing(linked)
    }
}
