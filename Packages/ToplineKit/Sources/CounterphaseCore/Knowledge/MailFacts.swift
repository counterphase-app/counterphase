// What a mail's body says about authors and links, kept at ingest because bodies are pruned once mail leaves the
// inbox. Small and content-light: the byline, and per link its text (at most 120 characters), its path, its host, an
// adjacent byline and the part of the mail it sits in. Rules read these later ("links to a writer in…"), and the replay
// preview reads them for mail whose body is gone.
//
// A link counts as a link to a writer's piece only in the main text. Links in the footer (after "unsubscribe" or
// "you are receiving this"), in an advert ("Advertisement", "Sponsored", "In partnership with"), inside a quote
// (<blockquote>) or in the editor's sign-off never count.

import Foundation

public enum LinkZone: String, Codable, Sendable {
    case main, footer, advert, quote, signoff
}

public struct LinkFact: Codable, Sendable, Hashable {
    /// The link's text, one line, at most 120 characters.
    public var text: String
    /// The URL's path, lower case, at most 200 characters.
    public var path: String
    public var host: String
    /// A byline beside the link ("By Rowan Vale" → "Rowan Vale"), or "".
    public var byline: String
    public var zone: LinkZone

    public init(text: String, path: String = "", host: String = "", byline: String = "", zone: LinkZone = .main) {
        self.text = text; self.path = path; self.host = host; self.byline = byline; self.zone = zone
    }
}

public struct MailFacts: Codable, Sendable, Hashable {
    /// The mail's own byline near the top ("By Rowan Vale"), or "".
    public var author: String
    public var links: [LinkFact]

    public init(author: String = "", links: [LinkFact] = []) { self.author = author; self.links = links }

    public static let maxLinks = 80

    // MARK: Extraction

    /// Facts from the HTML part when there is one, else from the plain text.
    public static func extract(html: String?, text: String?) -> MailFacts {
        if let html, !html.isEmpty { return fromHTML(html) }
        return fromText(text ?? "")
    }

    struct Span { var start: Int; var end: Int; var href: String; var quote: Bool }

    /// One pass over the tags: visible text with line breaks at block tags, and each link's place in it.
    static func fromHTML(_ html: String) -> MailFacts {
        var text: [Character] = []
        text.reserveCapacity(html.count / 3)
        var spans: [Span] = []
        var open: (start: Int, href: String, quote: Bool)?
        var quoteDepth = 0
        var skipping: String?          // inside <style> or <script>
        let chars = Array(html)
        var i = 0
        let n = chars.count
        func breakLine() { if let last = text.last, last != "\n" { text.append("\n") } }
        while i < n {
            let c = chars[i]
            if c == "<" {
                var j = i + 1
                while j < n && chars[j] != ">" { j += 1 }
                let tag = String(chars[(i + 1)..<min(j, n)])
                i = j + 1
                let lower = tag.lowercased()
                let closing = lower.hasPrefix("/")
                let bare = String((closing ? lower.dropFirst() : lower[...]).prefix { $0.isLetter || $0.isNumber })
                if let s = skipping {
                    if closing && bare == s { skipping = nil }
                    continue
                }
                switch bare {
                case "style", "script", "head", "title":
                    if !closing { skipping = bare }
                case "a":
                    if closing {
                        if let o = open {
                            spans.append(Span(start: o.start, end: text.count, href: o.href, quote: o.quote))
                            open = nil
                        }
                    } else if let href = attribute("href", in: tag) {
                        open = (text.count, href, quoteDepth > 0)
                    }
                case "blockquote":
                    quoteDepth = max(0, quoteDepth + (closing ? -1 : 1))
                    breakLine()
                case "br", "p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "section", "article", "hr":
                    breakLine()
                default:
                    break
                }
                continue
            }
            if skipping != nil { i += 1; continue }
            if c == "&" {
                var j = i + 1
                while j < n && j - i < 10 && chars[j] != ";" && chars[j] != "<" && !chars[j].isWhitespace { j += 1 }
                if j < n && chars[j] == ";" {
                    let ent = String(chars[(i + 1)..<j])
                    if let s = entity(ent) { text.append(contentsOf: s); i = j + 1; continue }
                }
            }
            if c.isWhitespace {
                if c.isNewline { if text.last != "\n" && text.last != " " { text.append(" ") } }
                else if let last = text.last, last != " " && last != "\n" { text.append(" ") }
            } else {
                text.append(c)
            }
            i += 1
        }
        return build(text: text, spans: spans)
    }

    /// Plain text: bare URLs, the text before them on the same line as their label.
    static func fromText(_ s: String) -> MailFacts {
        let text = Array(s)
        var spans: [Span] = []
        let str = String(text)
        guard let re = try? NSRegularExpression(pattern: #"https?://[^\s<>()\[\]"']+"#) else { return MailFacts() }
        let ns = str as NSString
        for m in re.matches(in: str, range: NSRange(location: 0, length: ns.length)) {
            let href = ns.substring(with: m.range)
            // Character offsets: NSString ranges are UTF-16; convert through the String.
            guard let r = Range(m.range, in: str) else { continue }
            let start = str.distance(from: str.startIndex, to: r.lowerBound)
            let end = str.distance(from: str.startIndex, to: r.upperBound)
            let lineStart = text[..<start].lastIndex(of: "\n").map { $0 + 1 } ?? 0
            let quote = text[lineStart..<start].first == ">"
            spans.append(Span(start: start, end: end, href: href, quote: quote))
        }
        return build(text: text, spans: spans, plain: true)
    }

    static let footerMarkers = ["unsubscribe", "you are receiving this", "you're receiving this", "you received this",
                                "manage your preferences", "manage preferences", "update your preferences", "email preferences",
                                "no longer wish to receive", "this email was sent to"]
    static let advertMarkers = ["advertisement", "sponsored", "advertise with us", "in partnership with", "presented by",
                                "promoted", "partner content", "paid partnership", "a word from our sponsor", "from our partners"]
    static let signoffMarkers = ["\nbest,", "\nbest wishes", "\nall best", "\nuntil next time", "\nsee you next week", "\nthanks for reading",
                                 "\nwarm regards", "\nkind regards", "\nwarmly,", "\ncheers,", "\nyours,", "\nthe editors", "\n— the editors",
                                 "\n- the editors", "\nbest regards", "\nthat's all for", "\nthat's it for"]

    static func build(text: [Character], spans: [Span], plain: Bool = false) -> MailFacts {
        let lower = String(text).lowercased()
        let low = Array(lower)
        let count = low.count
        // Footer: the first footer marker in the last 40 % of the text.
        var footerStart = count
        for mk in footerMarkers {
            if let r = lower.range(of: mk, options: .backwards) {
                let at = lower.distance(from: lower.startIndex, to: r.lowerBound)
                if at >= count * 6 / 10 { footerStart = min(footerStart, earliest(of: mk, in: lower, after: count * 6 / 10) ?? at) }
            }
        }
        // Sign-off: a closing phrase on its own line in the last 40 %, before the footer.
        var signoffStart = footerStart
        for mk in signoffMarkers {
            if let at = earliest(of: mk, in: lower, after: count * 6 / 10), at < signoffStart { signoffStart = at }
        }
        var links: [LinkFact] = []
        for s in spans {
            guard let url = URL(string: s.href.trimmingCharacters(in: .whitespaces)), let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https" else { continue }
            let anchor: String
            if plain {
                let lineStart = text[..<s.start].lastIndex(of: "\n").map { $0 + 1 } ?? 0
                anchor = String(text[lineStart..<s.start])
            } else {
                anchor = String(text[s.start..<max(s.start, s.end)])
            }
            let zone: LinkZone
            if s.quote { zone = .quote }
            else if s.start >= footerStart { zone = .footer }
            else if s.start >= signoffStart { zone = .signoff }
            else if isAdvert(low, at: s.start, end: s.end) { zone = .advert }
            else { zone = .main }
            let before = window(text, from: max(0, s.start - 120), to: s.start, lines: 1, fromEnd: true)
            let after = window(text, from: s.end, to: min(text.count, s.end + 160), lines: 2, fromEnd: false)
            let byline = Self.byline(in: after) ?? Self.byline(in: before) ?? ""
            links.append(LinkFact(text: oneLine(anchor, max: 120), path: String(url.path.lowercased().prefix(200)),
                                  host: (url.host ?? "").lowercased(), byline: byline, zone: zone))
            if links.count >= maxLinks { break }
        }
        let head = String(text.prefix(800))
        return MailFacts(author: byline(in: head) ?? "", links: links)
    }

    static func earliest(of mk: String, in s: String, after: Int) -> Int? {
        guard after < s.count else { return nil }
        let start = s.index(s.startIndex, offsetBy: after)
        return s.range(of: mk, range: start..<s.endIndex).map { s.distance(from: s.startIndex, to: $0.lowerBound) }
    }

    /// An advert: a marker in the link's own text, or in its paragraph before it (back to the previous blank line or
    /// two line breaks, at most 240 characters).
    static func isAdvert(_ low: [Character], at start: Int, end: Int) -> Bool {
        var from = start, breaks = 0
        while from > 0 && start - from < 240 {
            if low[from - 1] == "\n" { breaks += 1; if breaks == 2 { break } }
            from -= 1
        }
        let before = String(low[from..<min(low.count, max(end, start))])
        return advertMarkers.contains { before.contains($0) }
    }

    static func window(_ text: [Character], from: Int, to: Int, lines: Int, fromEnd: Bool) -> String {
        guard from < to else { return "" }
        let s = String(text[from..<to])
        let parts = s.split(separator: "\n", omittingEmptySubsequences: false)
        let kept = fromEnd ? parts.suffix(lines) : parts.prefix(lines)
        return kept.joined(separator: "\n")
    }

    static let bylineRE = try! NSRegularExpression(
        pattern: #"(?:^|[\s(|·•—–-])[Bb][Yy]\s+([\p{Lu}][\p{L}'’.\-]+(?:\s+(?:[\p{Lu}][\p{L}'’.\-]+|de|van|von|der|da|le|la)){0,3})"#)

    /// "By Rowan Vale" → "Rowan Vale".
    public static func byline(in s: String) -> String? {
        let ns = s as NSString
        guard let m = bylineRE.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)), m.numberOfRanges > 1 else { return nil }
        let name = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: CharacterSet(charactersIn: ".,’' "))
        return name.isEmpty ? nil : String(name.prefix(60))
    }

    static func attribute(_ name: String, in tag: String) -> String? {
        let pattern = "\\b" + name + #"\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#
        guard let re = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) else { return nil }
        let ns = tag as NSString
        guard let m = re.firstMatch(in: tag, range: NSRange(location: 0, length: ns.length)) else { return nil }
        for g in 1...3 where m.range(at: g).location != NSNotFound {
            return ns.substring(with: m.range(at: g)).replacingOccurrences(of: "&amp;", with: "&")
        }
        return nil
    }

    static func entity(_ e: String) -> String? {
        switch e {
        case "amp": "&"
        case "nbsp": " "
        case "lt": "<"
        case "gt": ">"
        case "quot": "\""
        case "apos", "#39", "#x27": "'"
        case "rsquo", "lsquo": "’"
        case "ldquo", "rdquo": "\""
        case "mdash": "—"
        case "ndash": "–"
        case "hellip": "…"
        default:
            if e.hasPrefix("#x"), let v = UInt32(e.dropFirst(2), radix: 16), let u = Unicode.Scalar(v) { String(Character(u)) }
            else if e.hasPrefix("#"), let v = UInt32(e.dropFirst()), let u = Unicode.Scalar(v) { String(Character(u)) }
            else { nil }
        }
    }

    static func oneLine(_ s: String, max: Int) -> String {
        String(s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").prefix(max))
    }
}

// MARK: - "Links to a writer in…"

/// What a rule's link condition found in one mail.
public enum LinkEvidence: Sendable, Hashable {
    /// A main-text link to a piece by this member: (member's name, the link's text).
    case yes(name: String, link: String)
    /// Links were read and none is to a listed writer.
    case no
    /// The mail's links were never read (no body at ingest): the rule cannot tell.
    case unknown
}

public enum AuthorLinks {
    /// Whether the mail links to a piece by any of `members`: the link's text or an adjacent byline names them (whole
    /// words, case and diacritics ignored), or the link's path carries their slug. Only main-text links count.
    public static func evidence(_ facts: MailFacts?, members: [KnowledgeEntity]) -> LinkEvidence {
        guard let facts else { return .unknown }
        let names = members.map { m in (m, ([m.name] + m.aliases).map(KnowledgeText.words).filter { !$0.isEmpty }, m.slugs) }
        for link in facts.links where link.zone == .main {
            let anchor = KnowledgeText.words(link.text)
            let by = KnowledgeText.words(link.byline)
            for (m, phrases, slugs) in names {
                let named = phrases.contains { KnowledgeText.contains(anchor, $0) || KnowledgeText.contains(by, $0) }
                let slugged = slugs.contains { slugInPath(link.path, $0) }
                if named || slugged { return .yes(name: m.name, link: link.text) }
            }
        }
        return .no
    }

    /// "/2026/12/rowan-vale-on-housing/" contains "rowan-vale" as a whole hyphenated part; "/narrowan-vale" does not.
    static func slugInPath(_ path: String, _ slug: String) -> Bool {
        var search = path.startIndex..<path.endIndex
        while let r = path.range(of: slug, range: search) {
            let beforeOK = r.lowerBound == path.startIndex || !path[path.index(before: r.lowerBound)].isLetter
            let afterOK = r.upperBound == path.endIndex || !path[r.upperBound].isLetter
            if beforeOK && afterOK { return true }
            search = r.upperBound..<path.endIndex
        }
        return false
    }
}
