// A newsletter cut short (3 December 2026, owner's report): the mail carries a teaser and a "Read more" or "Continue
// reading" link to the whole piece on the web. Found offline, from the link words and where the link sits; nothing is
// fetched. Rules, in order:
//   1. links in the footer (LinkExtractor's markers in the last 40% of the text) and noise links never count;
//   2. a continuation link ("Read more", "Continue reading", "Keep reading", "Read the full story", …; the words alone,
//      perhaps with "on <site>" or "here", never "Read more about …") whose destinations are all one page means the
//      body is truncated, when that link sits in the second half of the body, the body is short (under 1,500
//      characters), or the text just before it ends in an ellipsis;
//   3. continuation links to two or more pages are a digest (one "Read more" per story): not truncated;
//   4. with no continuation link, a web-version link ("View online", "View in browser", "Read online", …) counts only
//      when the text says the mail was cut ("too long for email", "message clipped", …).
// A readable redirect is unwrapped (LinkSafety.unwrap), as the smart actions do; one that cannot be unwrapped is kept
// and marked tracked.

import Foundation
import CounterphaseCore

/// The whole article behind a truncated newsletter.
public struct FullArticleLink: Sendable, Hashable {
    public enum Reason: String, Sendable, Hashable { case continuation, webVersion }
    /// Where the article is: the unwrapped destination when the link was a readable redirect.
    public var url: URL
    /// The host shown on the pill, without `www.`.
    public var host: String
    /// The link's words as the mail wrote them, collapsed.
    public var anchor: String
    public var reason: Reason
    /// A click-tracking redirect whose destination could not be read.
    public var tracked: Bool
}

public enum FullArticle {
    /// One link as found: its words, its address and how many characters of visible text come before it.
    public struct Link: Sendable, Hashable {
        public var anchor: String
        public var href: String
        public var offset: Int
        public init(anchor: String, href: String, offset: Int) { self.anchor = anchor; self.href = href; self.offset = offset }
    }

    /// The full article behind a mail's body (HTML, or plain text in a `<pre>`), or nil when the body is not cut short.
    public static func detect(html: String) -> FullArticleLink? {
        let s = scan(html: html)
        return detect(links: s.links, text: s.text)
    }

    /// The rules above over links and the visible text they sit in. Pure.
    public static func detect(links: [Link], text: String) -> FullArticleLink? {
        let length = (text as NSString).length
        let footer = LinkExtractor.footerStart(text)
        let bodyLength = max(1, min(footer, length))
        let body = links.filter { $0.offset < footer && !LinkExtractor.isNoiseLink(href: $0.href) }

        let continuations = body.compactMap { l -> (Link, URL)? in
            guard isContinuation(l.anchor), let u = LinkSafety.clickable(l.href) else { return nil }
            return (l, u)
        }
        let pages = Set(continuations.map { destination($0.1).absoluteString })
        if pages.count == 1, let last = continuations.last {
            let rel = Double(last.0.offset) / Double(bodyLength)
            guard rel >= 0.5 || bodyLength < 1500 || endsInEllipsis(text, before: last.0.offset) else { return nil }
            let first = continuations[0]
            return link(first.1, anchor: first.0.anchor, reason: .continuation)
        }
        if pages.count > 1 { return nil }

        let lower = text.lowercased()
        guard cutMarkers.contains(where: { lower.contains($0) }) else { return nil }
        for l in links where isWebVersion(l.anchor) {
            if let u = LinkSafety.clickable(l.href) { return link(u, anchor: l.anchor, reason: .webVersion) }
        }
        return nil
    }

    // MARK: Words

    static let continuationPhrases = [
        "read more", "continue reading", "keep reading", "read on",
        "read the full story", "read the full article", "read the full post", "read the full piece", "read the full issue",
        "read the full newsletter", "read full story", "read full article", "read full post", "read the full thing",
        "read the rest", "read the rest of the story", "read the rest of this post", "read the rest of the article",
        "read the whole thing", "read the whole story", "read the whole article", "read the whole post",
        "full story", "full article", "continue to the full article", "continue to article", "continue reading the article",
        "read the article", "read article", "read the post", "read post", "read this post", "read the story",
    ]

    /// What may follow the words: nothing, "here", or where ("on the web", "on Example", "at example.com").
    static func isContinuation(_ anchor: String) -> Bool {
        let a = normalise(anchor)
        guard !a.isEmpty, a.count <= 60 else { return false }
        for phrase in continuationPhrases {
            if a == phrase { return true }
            guard a.hasPrefix(phrase + " ") else { continue }
            let rest = a.dropFirst(phrase.count + 1)
            if ["here", "now", "online", "on the web", "on the website", "on the site", "on the blog", "in your browser",
                "in browser"].contains(String(rest)) { return true }
            let words = rest.split(separator: " ")
            if let w = words.first, w == "on" || w == "at", (2...4).contains(words.count) { return true }
        }
        return false
    }

    static let webVersionPhrases = [
        "view online", "view in browser", "view in your browser", "view this email in your browser", "view this email online",
        "view it in your browser", "view on the web", "view web version", "web version", "read online", "read in browser",
        "read in your browser", "read on the web", "open in browser", "open in your browser", "view as a web page",
        "view as webpage", "view in web browser", "view this post on the web", "view the online version", "read it online",
        "view entire message", "view the full email",
    ]

    static func isWebVersion(_ anchor: String) -> Bool {
        let a = normalise(anchor)
        guard !a.isEmpty, a.count <= 80 else { return false }
        return webVersionPhrases.contains { a.contains($0) }
    }

    /// Words in the text that say the mail was cut.
    static let cutMarkers = ["too long for email", "too long to show", "message clipped", "message has been clipped",
                             "email has been truncated", "this email has been shortened", "truncated", "the rest of this post",
                             "continue reading on", "read the full post on", "read the full story on", "keep reading on"]

    /// Lowercased, punctuation and arrows as spaces, whitespace collapsed.
    static func normalise(_ s: String) -> String {
        let mapped = s.lowercased().unicodeScalars.map { c -> Character in
            CharacterSet.letters.contains(c) || CharacterSet.decimalDigits.contains(c) || c == "'" ? Character(c) : " "
        }
        return String(mapped).split(separator: " ").joined(separator: " ")
    }

    static func endsInEllipsis(_ text: String, before offset: Int) -> Bool {
        let ns = text as NSString
        let start = max(0, offset - 80)
        let before = ns.substring(with: NSRange(location: start, length: max(0, min(offset, ns.length) - start)))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return before.hasSuffix("…") || before.hasSuffix("...") || before.hasSuffix("[…]") || before.hasSuffix("[...]")
    }

    static func destination(_ url: URL) -> URL { LinkSafety.unwrap(url) ?? url }

    static func link(_ url: URL, anchor: String, reason: FullArticleLink.Reason) -> FullArticleLink? {
        let target = destination(url)
        guard let host = LinkExtractor.displayHost(target) else { return nil }
        let tracked = LinkSafety.unwrap(url) == nil && LinkExtractor.looksTracked(url)
        return FullArticleLink(url: target, host: host, anchor: LinkExtractor.collapse(anchor), reason: reason, tracked: tracked)
    }

    // MARK: Reading the body

    private static let dropped = try! NSRegularExpression(
        pattern: #"<head\b[\s\S]*?</head\s*>|<style\b[\s\S]*?</style\s*>|<script\b[\s\S]*?</script\s*>|<!--[\s\S]*?-->"#,
        options: [.caseInsensitive])
    private static let anchors = try! NSRegularExpression(pattern: #"<a\b([^>]*)>([\s\S]*?)</a\s*>"#, options: [.caseInsensitive])
    private static let hrefs = try! NSRegularExpression(pattern: #"\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, options: [.caseInsensitive])

    /// The links in document order with their text offsets, and the visible text. A body with no `<a href>` (plain
    /// text) gives its bare URLs, with the words just before each as its anchor.
    public static func scan(html: String) -> (links: [Link], text: String) {
        let ns0 = html as NSString
        let cleaned = dropped.stringByReplacingMatches(in: html, range: NSRange(location: 0, length: ns0.length), withTemplate: " ")
        let ns = cleaned as NSString
        var text = ""
        var length = 0
        var links: [Link] = []
        var cursor = 0
        func add(_ markup: String) {
            var t = visible(markup)
            if text.isEmpty { t = String(t.drop(while: \.isWhitespace)) }
            guard !t.isEmpty else { return }
            let piece = (text.isEmpty || text.hasSuffix(" ") || t.hasPrefix(" ") ? "" : " ") + t
            text += piece
            length += (piece as NSString).length
        }
        for m in anchors.matches(in: cleaned, range: NSRange(location: 0, length: ns.length)).prefix(600) {
            add(ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor)))
            let attrs = ns.substring(with: m.range(at: 1)) as NSString
            let inner = ns.substring(with: m.range(at: 2))
            if let h = hrefs.firstMatch(in: attrs as String, range: NSRange(location: 0, length: attrs.length)) {
                let href = (1...3).compactMap { i -> String? in
                    let r = h.range(at: i)
                    return r.location == NSNotFound ? nil : attrs.substring(with: r)
                }.first ?? ""
                links.append(Link(anchor: visible(inner).trimmingCharacters(in: .whitespaces),
                                  href: LinkExtractor.decodeEntities(href).trimmingCharacters(in: .whitespacesAndNewlines),
                                  offset: length))
            }
            add(inner)
            cursor = m.range.location + m.range.length
        }
        add(ns.substring(from: cursor))
        if links.isEmpty {
            // Plain text keeps its lines, so the words just before a bare URL ("Read more: https://…") are its anchor.
            let plain = lines(cleaned)
            let bare = LinkExtractor.bareURLs(in: plain).map { Link(anchor: $0.anchor, href: $0.href, offset: $0.position) }
            if !bare.isEmpty { return (bare, plain) }
        }
        return (links, text)
    }

    /// Markup to text with its line breaks: block ends and <br> as new lines, other tags gone, entities decoded.
    static func lines(_ markup: String) -> String {
        let broken = markup.replacingOccurrences(of: #"(?i)<br\s*/?>|</p>|</div>|</h[1-6]>|</li>|</tr>"#, with: "\n", options: .regularExpression)
        let stripped = broken.replacingOccurrences(of: #"<[^>]*>"#, with: "", options: .regularExpression)
        return LinkExtractor.decodeEntities(stripped).replacingOccurrences(of: "&hellip;", with: "…")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Markup to its visible words: tags as spaces, entities decoded, whitespace collapsed.
    static func visible(_ markup: String) -> String {
        let stripped = markup.replacingOccurrences(of: #"<[^>]*>"#, with: " ", options: .regularExpression)
        let decoded = LinkExtractor.decodeEntities(stripped)
            .replacingOccurrences(of: "&hellip;", with: "…").replacingOccurrences(of: "&#8230;", with: "…")
        let collapsed = decoded.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !collapsed.isEmpty else { return "" }
        let lead = decoded.first?.isWhitespace == true ? " " : ""
        let trail = decoded.last?.isWhitespace == true ? " " : ""
        return lead + collapsed + trail
    }
}

extension LinkExtractor {
    /// Unsubscribe, preference, policy and non-web addresses (the address alone; link words are judged by the caller).
    static func isNoiseLink(href: String) -> Bool {
        let h = href.lowercased()
        if h.hasPrefix("mailto:") || h.hasPrefix("tel:") || h.hasPrefix("#") || h.hasPrefix("javascript:") { return true }
        return noisePath.contains { h.contains($0) }
    }
}
