// R3-B: OPML in and out, and "Copy as TOML". Import is a local preview (additions, duplicates, invalid) and nothing is
// fetched until the reader confirms; folder names become labels. Export writes the effective list and leaves out any
// address that carries a credential, and newsletters read from mail (they have no address).

import Foundation
import CounterphaseConfig
import CounterphaseCore

public enum OPMLError: Error, Equatable, CustomStringConvertible {
    case notOPML
    case malformed(line: Int, reason: String)

    public var description: String {
        switch self {
        case .notOPML: "That file is not OPML (a list of feeds)."
        case .malformed(let line, let reason): "The file could not be read (line \(line): \(reason))."
        }
    }
}

public struct OPMLEntry: Sendable, Hashable {
    public var title: String
    public var url: String
    /// The folder it sat in, if any.
    public var label: String
}

public struct OPMLPreview: Sendable, Hashable {
    public struct Addition: Sendable, Hashable, Identifiable {
        public var url: URL
        public var kind: FeedURL.Kind
        public var title: String
        public var label: String
        public var id: String { url.absoluteString }
        public var host: String { url.host(percentEncoded: false)?.lowercased() ?? "" }
    }
    public struct Invalid: Sendable, Hashable {
        public var text: String
        public var reason: String
    }
    public var additions: [Addition] = []
    /// R3-D: http addresses read as https (the app fetches only over https).
    public var upgraded = 0
    /// Titles (or addresses) already followed, or listed twice in the file.
    public var duplicates: [String] = []
    public var invalid: [Invalid] = []

    /// Sites among the additions that still need the reader's OK before anything is fetched.
    public func newHosts(allowed: [String]) -> [String] {
        Array(Set(additions.map(\.host)).subtracting(allowed)).filter { !$0.isEmpty }.sorted()
    }

    public var summary: String {
        var parts = ["\(additions.count) to add"]
        if !duplicates.isEmpty { parts.append("\(duplicates.count) already followed") }
        if !invalid.isEmpty { parts.append("\(invalid.count) not usable") }
        if upgraded > 0 { parts.append("\(upgraded) moved to https") }
        return parts.joined(separator: " · ")
    }
}

public enum OPML {
    /// R3-D: exports often carry a bare `&` in an address or an HTML entity (`&nbsp;`) XML does not know. When the file
    /// does not parse as it is, those are escaped and it is read again.
    public static func parse(_ data: Data) throws -> [OPMLEntry] {
        do { return try parseStrict(data) } catch OPMLError.malformed(let line, let reason) {
            guard let repaired = repair(data), repaired != data else { throw OPMLError.malformed(line: line, reason: reason) }
            do { return try parseStrict(repaired) } catch { throw OPMLError.malformed(line: line, reason: reason) }
        }
    }

    static let bareAmpersand = try! NSRegularExpression(pattern: "&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)")

    static func repair(_ data: Data) -> Data? {
        guard let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) else { return nil }
        let ns = text as NSString
        return Data(bareAmpersand.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: ns.length), withTemplate: "&amp;").utf8)
    }

    static func parseStrict(_ data: Data) throws -> [OPMLEntry] {
        let d = Delegate()
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.delegate = d
        let ok = parser.parse()
        if !ok {
            if !d.sawOPML { throw OPMLError.notOPML }
            throw OPMLError.malformed(line: parser.lineNumber, reason: parser.parserError.map { ($0 as NSError).localizedDescription } ?? "unreadable")
        }
        guard d.sawOPML else { throw OPMLError.notOPML }
        return d.entries
    }

    /// What importing would do, against the feeds already followed. Pure: nothing is stored or fetched.
    public static func preview(_ entries: [OPMLEntry], existing: [FeedSource]) -> OPMLPreview {
        var out = OPMLPreview()
        var known = Set(existing.map(\.identity))
        for e in entries {
            let raw = e.url.trimmingCharacters(in: .whitespacesAndNewlines)
            let name = e.title.isEmpty ? raw : e.title
            if raw.isEmpty { out.invalid.append(.init(text: name.isEmpty ? "An entry" : name, reason: "no feed address")); continue }
            if let retired = RetiredFeed.at(raw) {
                out.invalid.append(.init(text: name, reason: retired.localizedDescription)); continue
            }
            if FeedAddress.hasCredentials(raw) {
                out.invalid.append(.init(text: name, reason: "the address carries a password or key")); continue
            }
            guard let found = FeedURL.normalise(raw), FeedAddress.isWeb(found.url) else {
                out.invalid.append(.init(text: name, reason: "not a web address Counterphase can read")); continue
            }
            var target = found
            let wasHTTP = target.url.scheme == "http"
            if wasHTTP { target.url = SourceAddress.upgraded(target.url) }
            let id = FeedAddress.identity(target.url.absoluteString)
            guard known.insert(id).inserted else { out.duplicates.append(name); continue }
            if wasHTTP { out.upgraded += 1 }
            out.additions.append(.init(url: target.url, kind: target.kind, title: FeedParser.decodeEntities(e.title), label: e.label))
        }
        return out
    }

    /// The effective list as OPML 2.0, grouped by label. Credential-bearing and mail-only feeds are left out.
    public static func export(_ feeds: [FeedSource], title: String = "Counterphase: Feeds") -> String {
        var groups: [(String, [FeedSource])] = []
        for f in exportable(feeds) {
            if let n = groups.firstIndex(where: { $0.0 == f.label }) { groups[n].1.append(f) } else { groups.append((f.label, [f])) }
        }
        func line(_ f: FeedSource, indent: String) -> String {
            let t = escape(f.displayTitle)
            return "\(indent)<outline type=\"rss\" text=\"\(t)\" title=\"\(t)\" xmlUrl=\"\(escape(f.url.absoluteString))\"/>\n"
        }
        var out = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<opml version=\"2.0\">\n  <head><title>\(escape(title))</title></head>\n  <body>\n"
        for (label, list) in groups.sorted(by: { ($0.0.isEmpty ? 0 : 1, $0.0) < ($1.0.isEmpty ? 0 : 1, $1.0) }) {
            if label.isEmpty {
                for f in list { out += line(f, indent: "    ") }
            } else {
                out += "    <outline text=\"\(escape(label))\" title=\"\(escape(label))\">\n"
                for f in list { out += line(f, indent: "      ") }
                out += "    </outline>\n"
            }
        }
        return out + "  </body>\n</opml>\n"
    }

    static func exportable(_ feeds: [FeedSource]) -> [FeedSource] {
        feeds.filter { $0.enabled && !$0.isLocal && FeedAddress.isWeb($0.url) && !FeedAddress.hasCredentials($0.url.absoluteString) }
    }

    static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }

    final class Delegate: NSObject, XMLParserDelegate {
        var sawOPML = false
        var entries: [OPMLEntry] = []
        /// Folder names of the open outlines; nil for an outline that is a feed.
        private var folders: [String?] = []

        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
                    attributes: [String: String] = [:]) {
            let n = name.lowercased()
            if n == "opml" { sawOPML = true; return }
            guard n == "outline" else { return }
            let attrs = Dictionary(attributes.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { a, _ in a })
            let title = [attrs["title"], attrs["text"]].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty } ?? ""
            // xmlUrl is the standard; a few exporters write `url` on a feed outline instead. `type="link"` is a bookmark.
            let type = attrs["type"]?.lowercased() ?? ""
            let feedURL = attrs["xmlurl"] ?? (["rss", "atom", "feed"].contains(type) ? attrs["url"] : nil)
            if let url = feedURL, type != "link" {
                let label = folders.compactMap { $0 }.joined(separator: " / ")
                entries.append(OPMLEntry(title: title, url: url, label: label))
                folders.append(nil)
            } else {
                folders.append(title.isEmpty ? nil : title)
            }
        }

        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            if name.lowercased() == "outline", !folders.isEmpty { folders.removeLast() }
        }
    }
}

/// "Copy as TOML": the effective list as `[[feeds]]` entries to paste into counterphase.toml. Only keys that differ from
/// the defaults are written.
public enum FeedTOML {
    public static func export(_ feeds: [FeedSource]) -> String {
        var out = "# Feeds for counterphase.toml. Paste below your other settings.\n"
        for f in OPML.exportable(feeds) {
            out += "\n[[feeds]]\nurl = \(TOMLWriter.quote(f.url.absoluteString))\n"
            if !f.displayTitle.isEmpty, f.displayTitle != f.host { out += "title = \(TOMLWriter.quote(String(f.displayTitle.prefix(120))))\n" }
            if let k = f.fileSpec?.kind, FeedDefaults.kinds.contains(k) {
                out += "kind = \(TOMLWriter.quote(k))\n"   // R3-D: the file's own word (youtube, mastodon…) round-trips
            } else if f.effectiveKind != FeedURL.normalise(f.url.absoluteString)?.kind, FeedDefaults.kinds.contains(f.effectiveKind.rawValue) {
                out += "kind = \(TOMLWriter.quote(f.effectiveKind.rawValue))\n"
            }
            if f.mode != FeedDefaults.mode { out += "mode = \(TOMLWriter.quote(f.mode.rawValue))\n" }
            if f.budget != FeedDefaults.budgetPerWeek { out += "budget_per_week = \(f.budget)\n" }
            if !f.muteWords.isEmpty { out += "mute = [" + f.muteWords.map(TOMLWriter.quote).joined(separator: ", ") + "]\n" }
            if !f.label.isEmpty { out += "label = \(TOMLWriter.quote(String(f.label.prefix(60))))\n" }
            if f.effectiveKind == .hackernews, f.minPoints != FeedDefaults.minPoints { out += "min_points = \(f.minPoints)\n" }
        }
        return out
    }
}
