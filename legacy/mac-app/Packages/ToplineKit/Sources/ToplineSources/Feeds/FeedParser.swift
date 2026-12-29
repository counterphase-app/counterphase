import CryptoKit
import Foundation
import ToplineCore

final class FeedParser: NSObject, XMLParserDelegate {
    private struct Element {
        let name: String
        let namespace: String?
        let attributes: [String: String]
        let baseURL: URL
        var text = ""
    }

    private struct Entry {
        var id: String?
        var link: URL?
        var title = ""
        var author: String?
        var excerpt = ""
        var content: String?
        var published: Date?
        var updated: Date?
    }

    private static let atom = "http://www.w3.org/2005/Atom"
    private static let rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
    private static let rss = "http://purl.org/rss/1.0/"
    private static let media = "http://search.yahoo.com/mrss/"
    private static let content = "http://purl.org/rss/1.0/modules/content/"
    private static let dc = "http://purl.org/dc/elements/1.1/"
    private static let maxDocumentBytes = 8 * 1024 * 1024

    private let baseURL: URL
    private var elements: [Element] = []
    private var entryDepth: Int?
    private var entry = Entry()
    private var entries: [Entry] = []
    private let rssDate = DateFormatter()

    private init(baseURL: URL) {
        self.baseURL = baseURL
        rssDate.locale = Locale(identifier: "en_US_POSIX")
        rssDate.timeZone = .gmt
    }

    /// `namespacesIDs: false` keeps entry IDs as they are, for feeds whose IDs are globally unique (YouTube).
    /// `feedURL` is the configured feed URL, recorded as the favourite key (P3-F) even after a redirect;
    /// `channelID` a YouTube channel's stable ID.
    static func items(in data: Data, baseURL: URL, source: SourceID,
                      isYouTube: Bool, fetchedAt: Date, namespacesIDs: Bool = true,
                      feedURL: URL? = nil, channelID: String? = nil) throws -> [Item] {
        let delegate = FeedParser(baseURL: baseURL)
        try parse(data, delegate: delegate)
        return delegate.entries.compactMap { entry in
            guard let id = entry.id ?? entry.link?.absoluteString else { return nil }
            return Item(source: source, sourceKind: isYouTube ? .youtube : .rss,
                        kind: isYouTube ? .video : .article,
                        externalID: namespacesIDs ? externalID(feed: baseURL, entryID: id) : id,
                        author: entry.author.map { Person(name: $0) },
                        title: FeedText.plain(entry.title),
                        body: FeedText.plain(entry.content ?? entry.excerpt),
                        timestamp: entry.published ?? entry.updated ?? fetchedAt,
                        deepLink: entry.link, webURL: entry.link,
                        noveltyDate: entry.published ?? entry.updated,
                        dateProvenance: entry.published != nil ? .published : entry.updated != nil ? .updated : .unknown,
                        feedURL: isYouTube ? nil : (feedURL ?? baseURL),
                        channelID: isYouTube ? (channelID ?? Self.channelID(baseURL)) : nil)
        }
    }

    /// The `channel_id` of a YouTube channel feed URL.
    static func channelID(_ url: URL) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
            .first { $0.name == "channel_id" }?.value
    }

    /// Entry IDs are only unique within one feed, so namespace them with a short, stable digest of the
    /// feed URL: `<12 hex>:<entry id>`. Deterministic across launches; unrelated feeds cannot collide.
    static func externalID(feed: URL, entryID: String) -> String {
        let digest = SHA256.hash(data: Data(feed.absoluteString.utf8))
        return digest.prefix(6).map { String(format: "%02x", $0) }.joined() + ":" + entryID
    }

    static func parse(_ data: Data, delegate: any XMLParserDelegate) throws {
        guard data.count <= maxDocumentBytes else { throw SourceError.invalidResponse("Feed XML is too large.") }
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = true
        parser.externalEntityResolvingPolicy = .never
        parser.delegate = delegate
        guard parser.parse(), parser.parserError == nil else {
            throw SourceError.invalidResponse("Invalid feed XML.")
        }
    }

    static func webURL(_ value: String, relativeTo base: URL? = nil) -> URL? {
        guard !value.isEmpty, let url = URL(string: value, relativeTo: base)?.absoluteURL,
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              url.host()?.isEmpty == false, url.user() == nil, url.password() == nil else { return nil }
        return url
    }

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI ns: String?,
                qualifiedName: String?, attributes: [String: String]) {
        if elements.isEmpty {
            guard (name == "rss" && (ns ?? "").isEmpty)
                || (name == "feed" && ns == Self.atom) || (name == "RDF" && ns == Self.rdf) else {
                parser.abortParsing()
                return
            }
        }
        guard elements.count < 64 else { parser.abortParsing(); return }
        let parentBase = elements.last?.baseURL ?? baseURL
        let base = attributes["xml:base"].flatMap { Self.webURL($0, relativeTo: parentBase) } ?? parentBase
        elements.append(Element(name: name, namespace: ns, attributes: attributes, baseURL: base))
        let path = elements.map(\.name)
        if (path == ["rss", "channel", "item"] && (ns ?? "").isEmpty)
            || (path == ["RDF", "item"] && ns == Self.rss)
            || (path == ["feed", "entry"] && ns == Self.atom) {
            entryDepth = elements.count
            entry = Entry()
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        guard entryDepth != nil, !elements.isEmpty else { return }
        elements[elements.count - 1].text += string
    }

    func parser(_ parser: XMLParser, foundCDATA data: Data) {
        self.parser(parser, foundCharacters: String(decoding: data, as: UTF8.self))
    }

    func parser(_ parser: XMLParser, foundInternalEntityDeclarationWithName name: String, value: String?) {
        parser.abortParsing()
    }

    func parser(_ parser: XMLParser, foundExternalEntityDeclarationWithName name: String,
                publicID: String?, systemID: String?) {
        parser.abortParsing()
    }

    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI ns: String?, qualifiedName: String?) {
        guard let element = elements.popLast(), let depth = entryDepth else { return }
        let parents = elements.count
        if parents == depth - 1 {
            entries.append(entry)
            entryDepth = nil
            return
        }

        let value = element.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if parents == depth {
            switch (ns ?? "", name) {
            case ("", "guid"), (Self.atom, "id"):
                if !value.isEmpty { entry.id = value }
            case (Self.atom, "link"):
                if entry.link == nil, (element.attributes["rel"] ?? "alternate") == "alternate",
                   let href = element.attributes["href"] {
                    entry.link = Self.webURL(href, relativeTo: element.baseURL)
                }
            case ("", "link"), (Self.rss, "link"):
                entry.link = Self.webURL(value, relativeTo: element.baseURL)
            case ("", "title"), (Self.rss, "title"), (Self.atom, "title"):
                entry.title = value
            case ("", "author"), (Self.dc, "creator"):
                if !value.isEmpty { entry.author = value }
            case ("", "description"), (Self.rss, "description"), (Self.atom, "summary"):
                entry.excerpt = value
            case (Self.content, "encoded"), (Self.atom, "content"):
                if !value.isEmpty { entry.content = value }
            case ("", "pubDate"), (Self.dc, "date"), (Self.atom, "published"):
                entry.published = date(value)
            case (Self.atom, "updated"):
                // The first valid date stands in for a missing publication date (P3-N).
                if entry.updated == nil { entry.updated = date(value) }
            default: break
            }
        } else if parents == depth + 1 {
            let parent = elements[parents - 1]
            if parent.namespace == Self.atom, parent.name == "author", ns == Self.atom, name == "name",
               !value.isEmpty {
                entry.author = value
            } else if parent.namespace == Self.media, parent.name == "group", ns == Self.media, name == "description" {
                entry.excerpt = value
            }
        }

        if parents > depth {
            // Preserve mixed inline text and the boundaries of nested Atom XHTML blocks.
            let separator = FeedText.blockTags.contains(name.lowercased()) ? "\n" : ""
            elements[parents - 1].text += separator + element.text + separator
        }
    }

    private func date(_ string: String) -> Date? {
        if let instant = try? Date.ISO8601FormatStyle().parse(string) { return instant }
        if let instant = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(string) { return instant }
        for prefix in ["EEE, ", ""] {
            for year in ["yyyy", "yy"] {
                for time in ["HH:mm:ss", "HH:mm"] {
                    rssDate.dateFormat = "\(prefix)d MMM \(year) \(time) Z"
                    if let instant = rssDate.date(from: string) { return instant }
                }
            }
        }
        return nil
    }
}
