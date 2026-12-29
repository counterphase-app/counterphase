// The Sparkle appcast (site/appcast.xml): an RSS feed with one item per release, newest first. Written here rather than
// by Sparkle's generate_appcast, which wants a folder of every archive ever shipped; this keeps the previous items it
// finds in the file, adds the new one and checks the order Sparkle relies on (ReleaseOrder).
//
// Each item: version (the build number Sparkle compares), the version people see, the minimum macOS, the release notes
// as HTML inside <description>, and the enclosure: the zip's address, its length and its EdDSA signature from
// sign_update. Sparkle refuses an update whose signature does not match SUPublicEDKey.

import Foundation

public struct AppcastItem: Equatable, Sendable {
    public var title: String
    /// RFC 822, as RSS wants ("Thu, 03 Dec 2026 18:00:00 +0000").
    public var pubDate: String
    /// sparkle:version, the CFBundleVersion (build number).
    public var build: String
    /// sparkle:shortVersionString, the CFBundleShortVersionString.
    public var shortVersion: String
    public var minimumSystemVersion: String
    public var notesHTML: String
    public var url: String
    public var length: Int
    public var edSignature: String

    public init(title: String, pubDate: String, build: String, shortVersion: String, minimumSystemVersion: String,
                notesHTML: String, url: String, length: Int, edSignature: String) {
        self.title = title; self.pubDate = pubDate; self.build = build; self.shortVersion = shortVersion
        self.minimumSystemVersion = minimumSystemVersion; self.notesHTML = notesHTML; self.url = url
        self.length = length; self.edSignature = edSignature
    }

    public static func pubDate(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss Z"
        return f.string(from: date)
    }
}

/// What sign_update prints for an archive: `sparkle:edSignature="…" length="…"`.
public struct UpdateSignature: Equatable, Sendable {
    public var edSignature: String
    public var length: Int

    public init(edSignature: String, length: Int) { self.edSignature = edSignature; self.length = length }

    public init(signUpdateOutput output: String) throws {
        func attribute(_ name: String) -> String? {
            guard let r = output.range(of: name + #"="([^"]*)""#, options: .regularExpression) else { return nil }
            return String(output[r].dropFirst(name.count + 2).dropLast())
        }
        guard let sig = attribute("sparkle:edSignature"), let data = Data(base64Encoded: sig), data.count == 64,
              let lengthText = attribute("length"), let length = Int(lengthText), length > 0 else {
            throw ReleaseError.badSignature(output.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        self.init(edSignature: sig, length: length)
    }
}

public struct Appcast: Equatable, Sendable {
    public var title: String
    /// The feed's own address (SUFeedURL).
    public var link: String
    public var description: String
    public var items: [AppcastItem]

    /// How many releases the feed keeps. Sparkle only needs the newest one it may install; a few older ones let a Mac
    /// on an older macOS still find the last release that runs there.
    public static let defaultKeep = 10

    public init(title: String, link: String, description: String, items: [AppcastItem] = []) {
        self.title = title; self.link = link; self.description = description; self.items = items
    }

    /// The feed with `item` added: an item of the same version is replaced, the order is checked, the newest first,
    /// at most `keep` items.
    public func adding(_ item: AppcastItem, keep: Int = Appcast.defaultKeep) throws -> Appcast {
        let version = try MarketingVersion(item.shortVersion)
        let build = try BuildNumber(item.build)
        try ReleaseOrder.check(version: version, build: build, against: items)
        var next = self
        next.items.removeAll { $0.shortVersion == item.shortVersion }
        next.items.append(item)
        next.items.sort { (Int($0.build) ?? 0) > (Int($1.build) ?? 0) }
        next.items = Array(next.items.prefix(max(1, keep)))
        return next
    }

    // MARK: Writing

    public var xml: String {
        var x = """
        <?xml version="1.0" encoding="utf-8"?>
        <!-- Written by `make release` (counterphase-release appcast); see docs/distribution.md. Edits by hand are kept only
             if they stay within the elements below. -->
        <rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <channel>
            <title>\(Self.text(title))</title>
            <link>\(Self.text(link))</link>
            <description>\(Self.text(description))</description>
            <language>en</language>

        """
        for item in items {
            x += """
                <item>
                  <title>\(Self.text(item.title))</title>
                  <pubDate>\(Self.text(item.pubDate))</pubDate>
                  <sparkle:version>\(Self.text(item.build))</sparkle:version>
                  <sparkle:shortVersionString>\(Self.text(item.shortVersion))</sparkle:shortVersionString>
                  <sparkle:minimumSystemVersion>\(Self.text(item.minimumSystemVersion))</sparkle:minimumSystemVersion>
                  <description><![CDATA[\(Self.cdata(item.notesHTML))]]></description>
                  <enclosure url="\(Self.text(item.url))" length="\(item.length)" type="application/octet-stream" sparkle:edSignature="\(Self.text(item.edSignature))"/>
                </item>

            """
        }
        x += """
          </channel>
        </rss>

        """
        return x
    }

    static func text(_ s: String) -> String { Changelog.escape(s) }

    /// CDATA cannot contain "]]>": split it across two sections.
    static func cdata(_ s: String) -> String { s.replacingOccurrences(of: "]]>", with: "]]]]><![CDATA[>") }

    // MARK: Reading

    /// Reads a feed this file wrote (or one in the same shape from generate_appcast). Unknown elements are ignored.
    public init(xml data: Data) throws {
        let reader = AppcastReader()
        let parser = XMLParser(data: data)
        parser.delegate = reader
        guard parser.parse() else {
            throw ReleaseError.badAppcast(parser.parserError.map { String(describing: $0) } ?? "not XML")
        }
        guard reader.sawRSS else { throw ReleaseError.badAppcast("no <rss> element") }
        self.init(title: reader.channel["title"] ?? "", link: reader.channel["link"] ?? "",
                  description: reader.channel["description"] ?? "", items: reader.items)
    }
}

private final class AppcastReader: NSObject, XMLParserDelegate {
    var sawRSS = false
    var channel: [String: String] = [:]
    var items: [AppcastItem] = []
    private var item: [String: String]?
    private var enclosure: [String: String] = [:]
    private var buffer = ""
    private var depth: [String] = []

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
                attributes: [String: String] = [:]) {
        if name == "rss" { sawRSS = true }
        if name == "item" { item = [:]; enclosure = [:] }
        if name == "enclosure", item != nil { enclosure = attributes }
        depth.append(name)
        buffer = ""
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) { buffer += string }

    func parser(_ parser: XMLParser, foundCDATA block: Data) { buffer += String(decoding: block, as: UTF8.self) }

    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        depth.removeLast()
        let value = buffer.trimmingCharacters(in: .whitespacesAndNewlines)
        if name == "item", let i = item {
            items.append(AppcastItem(
                title: i["title"] ?? "", pubDate: i["pubDate"] ?? "",
                build: i["sparkle:version"] ?? enclosure["sparkle:version"] ?? "",
                shortVersion: i["sparkle:shortVersionString"] ?? enclosure["sparkle:shortVersionString"] ?? "",
                minimumSystemVersion: i["sparkle:minimumSystemVersion"] ?? "",
                notesHTML: i["description"] ?? "", url: enclosure["url"] ?? "",
                length: Int(enclosure["length"] ?? "") ?? 0, edSignature: enclosure["sparkle:edSignature"] ?? ""))
            item = nil
        } else if item != nil {
            if depth.last == "item" { item?[name] = value }
        } else if depth.last == "channel" {
            channel[name] = value
        }
        buffer = ""
    }
}
