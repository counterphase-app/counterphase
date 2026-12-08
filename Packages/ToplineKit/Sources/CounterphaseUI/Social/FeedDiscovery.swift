// R3-D Out there sources: finding a feed from a website address (the page's <link rel="alternate"> tags, read only
// after the page's host is agreed), and the channel id a YouTube @handle page carries. Pure: the fetch happens in
// `SourceLookup` behind `ConnectionHTTP`, so tests pass pages in.

import Foundation
import CounterphaseConfig
import CounterphaseCore

public struct DiscoveredFeed: Sendable, Hashable, Identifiable {
    public var url: URL
    public var title: String
    public var format: String
    public var id: String { url.absoluteString }
    public var host: String { url.host(percentEncoded: false)?.lowercased() ?? "" }
}

public enum FeedDiscovery {
    static let feedTypes: [String: String] = [
        "application/rss+xml": "RSS", "application/atom+xml": "Atom", "application/feed+json": "JSON Feed",
        "application/json": "JSON Feed", "application/rdf+xml": "RSS", "text/xml": "RSS", "application/xml": "RSS",
    ]

    static let linkTag = try! NSRegularExpression(pattern: #"<link\b[^>]*>"#, options: [.caseInsensitive])
    static let attribute = try! NSRegularExpression(pattern: #"([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)
    static let baseTag = try! NSRegularExpression(pattern: #"<base\b[^>]*href\s*=\s*["']([^"']+)["']"#, options: [.caseInsensitive])

    /// Attributes of one tag, names lowercased, entities decoded.
    static func attributes(_ tag: String) -> [String: String] {
        let ns = tag as NSString
        var out: [String: String] = [:]
        for m in attribute.matches(in: tag, range: NSRange(location: 0, length: ns.length)) {
            let name = ns.substring(with: m.range(at: 1)).lowercased()
            let value = [2, 3, 4].lazy.map { m.range(at: $0) }.first { $0.location != NSNotFound }.map { ns.substring(with: $0) } ?? ""
            if out[name] == nil { out[name] = FeedParser.decodeEntities(value) }
        }
        return out
    }

    /// The feeds a page advertises, in page order, resolved against the page (or its <base>), https preferred,
    /// comment feeds after the main ones, duplicates dropped.
    public static func feeds(inHTML html: String, page: URL) -> [DiscoveredFeed] {
        let head = String(html.prefix(400_000))
        let ns = head as NSString
        var base = page
        if let m = baseTag.firstMatch(in: head, range: NSRange(location: 0, length: ns.length)),
           let b = URL(string: ns.substring(with: m.range(at: 1)), relativeTo: page)?.absoluteURL {
            base = b
        }
        var main: [DiscoveredFeed] = [], comments: [DiscoveredFeed] = []
        var seen = Set<String>()
        for m in linkTag.matches(in: head, range: NSRange(location: 0, length: ns.length)) {
            let a = attributes(ns.substring(with: m.range))
            let rels = (a["rel"] ?? "").lowercased().split(separator: " ").map(String.init)
            guard rels.contains("alternate"), let type = a["type"]?.lowercased().split(separator: ";").first.map(String.init),
                  let format = feedTypes[type.trimmingCharacters(in: .whitespaces)],
                  let href = a["href"]?.trimmingCharacters(in: .whitespacesAndNewlines), !href.isEmpty,
                  var url = URL(string: href, relativeTo: base)?.absoluteURL, FeedAddress.isWeb(url),
                  RetiredFeed.matching(url.host(percentEncoded: false)) == nil else { continue }
            // JSON alternates are often oEmbed or API links; only keep ones that say they are a feed.
            if type == "application/json", !href.lowercased().contains("feed") { continue }
            url = SourceAddress.upgraded(url)
            guard seen.insert(FeedAddress.identity(url.absoluteString)).inserted else { continue }
            let title = (a["title"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let feed = DiscoveredFeed(url: url, title: title, format: format)
            let lower = (title + " " + href).lowercased()
            if lower.contains("comment") { comments.append(feed) } else { main.append(feed) }
        }
        return main + comments
    }

    /// Whether the bytes are a feed rather than a page.
    public static func looksLikeFeed(_ data: Data) -> Bool { (try? FeedParser.parse(data)) != nil }
}

// MARK: - YouTube

public enum YouTubeAddress {
    public static let host = "www.youtube.com"

    public enum Target: Sendable, Hashable {
        /// Already a feed (channel id, playlist or legacy user name): no page needed.
        case feed(URL)
        /// An @handle or /c/ custom address: the channel id is on the page, fetched after the disclosure.
        case page(URL, handle: String)
    }

    /// What a pasted channel reference needs: `@handle`, a channel, handle, /c/, /user/ or playlist address, or a bare
    /// channel id.
    public static func target(_ input: String) -> Target? {
        let s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, !s.contains(" ") else { return nil }
        if s.hasPrefix("@"), s.count > 1, !s.dropFirst().contains("/") {
            let handle = String(s.dropFirst())
            guard handle.allSatisfy({ $0.isLetter || $0.isNumber || "._-·".contains($0) }) else { return nil }
            return .page(URL(string: "https://www.youtube.com/@" + (handle.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? handle))!, handle: "@" + handle)
        }
        if s.count == 24, s.hasPrefix("UC"), s.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) {
            return .feed(feed(channelID: s))
        }
        let withScheme = s.contains("://") ? s : "https://" + s
        guard let c = URLComponents(string: withScheme), let host = c.host?.lowercased(),
              host == "youtube.com" || host.hasSuffix(".youtube.com") || host == "youtu.be" else { return nil }
        if let known = FeedURL.normalise(withScheme), known.kind == .video { return .feed(known.url) }
        let parts = c.path.split(separator: "/").map(String.init)
        guard let first = parts.first else { return nil }
        if first.hasPrefix("@") { return .page(URL(string: "https://www.youtube.com/\(first)")!, handle: first) }
        if first == "user", parts.count >= 2 {
            return .feed(URL(string: "https://www.youtube.com/feeds/videos.xml?user=\(parts[1])")!)
        }
        if first == "c", parts.count >= 2 { return .page(URL(string: "https://www.youtube.com/c/\(parts[1])")!, handle: parts[1]) }
        return nil
    }

    public static func feed(channelID: String) -> URL {
        URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=" + channelID)!
    }

    static let patterns = [
        #"<link[^>]+rel=["']canonical["'][^>]+href=["']https://www\.youtube\.com/channel/(UC[A-Za-z0-9_-]{22})"#,
        #"<meta[^>]+itemprop=["'](?:channelId|identifier)["'][^>]+content=["'](UC[A-Za-z0-9_-]{22})"#,
        #""externalId"\s*:\s*"(UC[A-Za-z0-9_-]{22})""#,
        #""channelId"\s*:\s*"(UC[A-Za-z0-9_-]{22})""#,
        #"feeds/videos\.xml\?channel_id=(UC[A-Za-z0-9_-]{22})"#,
    ].map { try! NSRegularExpression(pattern: $0, options: [.caseInsensitive]) }

    /// The channel id on a channel page: the canonical link, then the page's metadata, then its data blob.
    public static func channelID(inHTML html: String) -> String? {
        let ns = html as NSString
        for re in patterns {
            if let m = re.firstMatch(in: html, range: NSRange(location: 0, length: ns.length)) { return ns.substring(with: m.range(at: 1)) }
        }
        return nil
    }

    /// The channel's name from the page title ("Name - YouTube").
    public static func channelTitle(inHTML html: String) -> String {
        let ns = html as NSString
        let re = try! NSRegularExpression(pattern: #"<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)"#, options: [.caseInsensitive])
        if let m = re.firstMatch(in: html, range: NSRange(location: 0, length: ns.length)) {
            return FeedParser.decodeEntities(ns.substring(with: m.range(at: 1)))
        }
        return ""
    }
}
