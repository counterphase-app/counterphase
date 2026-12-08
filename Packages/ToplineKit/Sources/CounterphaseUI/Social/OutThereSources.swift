// R3-B Out there sources beyond RSS/Atom/JSON Feed: Hacker News through its official API (top stories over a points
// threshold; one disclosed host), and newsletters already in your mail (senders with a List-Id you pick; items read
// from the local store, with no network at all).

import Foundation
import GRDB
import CounterphaseConfig
import CounterphaseStore

// MARK: - Hacker News

public enum HackerNews {
    public static let host = "hacker-news.firebaseio.com"
    public static let topStories = URL(string: "https://hacker-news.firebaseio.com/v0/topstories.json")!
    /// Stories read per refresh, by rank.
    public static let maxItems = 40

    static func itemURL(_ id: Int) -> URL { URL(string: "https://hacker-news.firebaseio.com/v0/item/\(id).json")! }

    public struct Item: Sendable, Hashable {
        public var id: Int
        public var title: String
        public var url: String?
        public var by: String?
        public var score: Int
        public var comments: Int
        public var time: Date
        public var type: String
        public var gone: Bool
    }

    /// The ids of the top stories, in rank order.
    public static func parseTop(_ data: Data) throws -> [Int] {
        guard let list = try? JSONSerialization.jsonObject(with: data) as? [Any] else { throw FeedParseError.malformed("not a list of stories") }
        return list.compactMap { ($0 as? NSNumber)?.intValue }
    }

    public static func parseItem(_ data: Data) -> Item? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let id = (o["id"] as? NSNumber)?.intValue else { return nil }
        let title = FeedParser.plain(o["title"] as? String ?? "")
        guard !title.isEmpty else { return nil }
        return Item(id: id, title: title, url: o["url"] as? String, by: o["by"] as? String, score: (o["score"] as? NSNumber)?.intValue ?? 0,
                    comments: (o["descendants"] as? NSNumber)?.intValue ?? 0,
                    time: Date(timeIntervalSince1970: (o["time"] as? NSNumber)?.doubleValue ?? 0), type: o["type"] as? String ?? "story",
                    gone: (o["dead"] as? Bool ?? false) || (o["deleted"] as? Bool ?? false))
    }

    public static func discussion(_ id: Int) -> String { "https://news.ycombinator.com/item?id=\(id)" }

    /// Live stories at or over `minPoints`. The creator is the linked site (so muting a domain and the one-pick-per-
    /// creator rule work), or Hacker News for Ask and Show posts without a link.
    public static func feed(_ items: [Item], minPoints: Int) -> ParsedFeed {
        let entries = items.filter { $0.type == "story" && !$0.gone && $0.score >= minPoints }.map { i -> FeedEntry in
            let link = i.url.flatMap { URL(string: $0) }.flatMap { FeedAddress.isWeb($0) ? $0.absoluteString : nil } ?? discussion(i.id)
            var site = URL(string: link)?.host(percentEncoded: false)?.lowercased() ?? "news.ycombinator.com"
            if site.hasPrefix("www.") { site.removeFirst(4) }
            let author = site == "news.ycombinator.com" ? "Hacker News" : site
            let by = i.by.map { " · posted by \($0)" } ?? ""
            return FeedEntry(guid: "hn:\(i.id)", title: i.title, link: link, author: author, published: i.time,
                             text: "\(i.score) points and \(i.comments) comments on Hacker News\(by).", points: i.score)
        }
        return ParsedFeed(title: "Hacker News", link: "https://news.ycombinator.com/", entries: entries)
    }

    /// The list, then up to `maxItems` stories, each one GET to the same disclosed host.
    public static func fetch(with fetcher: any FeedFetching, minPoints: Int) async throws -> ParsedFeed {
        guard let data = try await fetcher.fetch(topStories, etag: nil, lastModified: nil).data else {
            return ParsedFeed(title: "Hacker News", link: nil, entries: [])
        }
        var items: [Item] = []
        for id in try parseTop(data).prefix(maxItems) {
            if let d = try? await fetcher.fetch(itemURL(id), etag: nil, lastModified: nil).data, let i = parseItem(d) { items.append(i) }
        }
        return feed(items, minPoints: minPoints)
    }
}

// MARK: - Newsletters in mail

public enum NewsletterMail {
    public static let scheme = "mail-list"
    static let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))

    public static func url(listID: String) -> URL {
        URL(string: scheme + ":" + (listID.addingPercentEncoding(withAllowedCharacters: allowed) ?? "list"))!
    }

    public static func listID(_ url: URL) -> String? {
        guard url.scheme == scheme else { return nil }
        return url.absoluteString.dropFirst(scheme.count + 1).removingPercentEncoding
    }

    public struct Sender: Sendable, Hashable, Identifiable {
        public var listID: String
        public var name: String
        public var address: String
        public var count: Int
        public var last: Date
        public var id: String { listID }

        public init(listID: String, name: String, address: String, count: Int, last: Date) {
            self.listID = listID; self.name = name; self.address = address; self.count = count; self.last = last
        }

        /// The name to show: the sender's name, else the list's own label.
        public var title: String {
            if !name.trimmed.isEmpty { return name.trimmed }
            let bare = listID.split(separator: "<").first.map(String.init)?.trimmed ?? ""
            return bare.isEmpty ? address : bare
        }
    }

    /// Senders whose mail carries a List-Id, most frequent first: the reader picks which to follow. Only mail that is
    /// still mail counts (`CounterphaseStore.liveMail`), so a removed account's lists and deleted issues are not offered.
    public static func senders(_ db: any DatabaseReader, limit: Int = 40) throws -> [Sender] {
        try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.list_id, MAX(m.from_name) AS name, MAX(m.from_addr) AS addr, COUNT(*) AS n, MAX(m.ts) AS last FROM message m
                WHERE m.list_id IS NOT NULL AND TRIM(m.list_id) <> '' AND \(CounterphaseStore.liveMail)
                GROUP BY m.list_id ORDER BY n DESC, last DESC LIMIT ?
                """, arguments: [limit]).map { r in
                Sender(listID: r["list_id"], name: r["name"] ?? "", address: r["addr"] ?? "", count: r["n"],
                       last: Date(timeIntervalSince1970: TimeInterval(r["last"] as Int64? ?? 0)))
            }
        }
    }

    /// The last 30 days of one list's issues, as feed entries, from the store. Only issues that are still mail
    /// (`CounterphaseStore.liveMail`): an archived issue stays, a trashed, deleted or hidden one is left out. An issue
    /// whose full text is no longer held (pruned after it left the inbox) gives its preview; `FeedStore.record` keeps
    /// the longer text it already has (`keepLongerText`).
    public static func feed(_ db: any DatabaseReader, listID: String, now: Date) throws -> ParsedFeed {
        let since = Int64(now.timeIntervalSince1970) - Int64(FeedStore.keepDays * 86_400)
        return try db.read { db in
            let rows = try Row.fetchAll(db, sql: """
                SELECT m.mid, m.subject, m.from_name, m.from_addr, m.ts, m.snippet, b.text FROM message m LEFT JOIN body b ON b.msg_id = m.id
                WHERE m.list_id = ? AND m.ts >= ? AND \(CounterphaseStore.liveMail) ORDER BY m.ts DESC LIMIT 40
                """, arguments: [listID, since])
            let entries = rows.map { r in
                let full = (r["text"] as String?).flatMap { $0.isEmpty ? nil : $0 }
                let text = (full ?? (r["snippet"] as String?) ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
                let name = ((r["from_name"] as String?) ?? "").trimmed
                return FeedEntry(guid: r["mid"], title: ((r["subject"] as String?) ?? "").trimmed.isEmpty ? "An issue" : (r["subject"] as String).trimmed,
                                 link: nil, author: name.isEmpty ? r["from_addr"] : name,
                                 published: Date(timeIntervalSince1970: TimeInterval(r["ts"] as Int64)), text: String(text.prefix(6000)))
            }
            let title = rows.first.flatMap { ($0["from_name"] as String?)?.trimmed } ?? ""
            return ParsedFeed(title: title, link: nil, entries: entries)
        }
    }

    /// Canonical identities of the web links in newsletters of the last 14 days: a feed item pointing at one of them is
    /// "already covered". Read from the store's kept links (`CounterphaseStore.newsletterLinks`), which outlast the
    /// newsletter's text being pruned after an archive; trashed, deleted and hidden newsletters cover nothing.
    /// Nothing is followed.
    public static func coveredLinks(_ db: any DatabaseWriter, now: Date) throws -> Set<String> {
        let since = Int64(now.timeIntervalSince1970) - Int64(FeedDefaults.fadeDays * 86_400)
        return Set(try CounterphaseStore.newsletterLinks(db, since: since).map(FeedAddress.identity))
    }
}
