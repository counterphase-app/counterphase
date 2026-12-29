// R2-B §1: the links a mail offers, chosen entirely offline. No network is ever used here: redirects are never
// followed and nothing is resolved. Rules, in order:
//   - https only; no user info, no IP-literal hosts, no punycode (any `xn--` label) or non-ASCII hosts (lookalikes);
//   - unsubscribe, preferences, social, image-only and footer links are dropped;
//   - a tracking redirect is unwrapped only when its destination is written in the query string;
//     one that cannot be unwrapped is kept as `tracked` (shown only in the overflow, labelled "tracked");
//   - candidates on the sender's registrable domain (or a domain the sender used before) rank first.
// The model sees the list as numbered lines and answers with an index; it never writes a URL.

import Foundation
import CounterphaseCore

/// One link a mail offers, after the rules above.
public struct LinkCandidate: Sendable, Hashable, Codable {
    /// Where the link goes: the unwrapped destination when the original was a readable redirect.
    public var url: URL
    /// The visible words of the link, collapsed ("View your case"). Empty for a bare URL in plain text.
    public var anchor: String
    /// The host the pill shows, without `www.` ("portal.example.co.uk").
    public var host: String
    /// The registrable domain ("example.co.uk").
    public var domain: String
    /// A redirect whose destination could not be read from the query string. Never the primary pill.
    public var tracked: Bool
    /// The original was a redirect whose destination was read from the query string.
    public var unwrapped: Bool
    /// On the sender's registrable domain, or on a domain earlier mail from this sender linked to.
    public var matchesSender: Bool
    /// The verb in the anchor or path (view, track, sign in, …), or nil.
    public var verb: String?
    /// Position in the message, for a stable order.
    public var position: Int

    public init(url: URL, anchor: String, host: String, domain: String, tracked: Bool = false, unwrapped: Bool = false,
                matchesSender: Bool = false, verb: String? = nil, position: Int = 0) {
        self.url = url; self.anchor = anchor; self.host = host; self.domain = domain; self.tracked = tracked
        self.unwrapped = unwrapped; self.matchesSender = matchesSender; self.verb = verb; self.position = position
    }

    /// One line for the model's list: words and host only, never the path or query.
    public var promptLine: String {
        let words = anchor.isEmpty ? "(link)" : String(anchor.prefix(60))
        return "\(words) · \(host)" + (tracked ? " (tracked)" : "")
    }
}

/// The links of one message, and the site-root fallback.
public struct LinkSet: Sendable, Hashable {
    /// Usable candidates, best first, at most `LinkExtractor.maxCandidates`.
    public var candidates: [LinkCandidate]
    /// Tracked links that could not be unwrapped, for the overflow only.
    public var tracked: [LinkCandidate]
    /// The sender's site root when the sender's domain is not a mail provider ("https://example.co.uk/").
    public var siteRoot: URL?
    /// How many links were dropped as unsubscribe, preference, social, image or footer links (counts only).
    public var dropped: Int

    public init(candidates: [LinkCandidate] = [], tracked: [LinkCandidate] = [], siteRoot: URL? = nil, dropped: Int = 0) {
        self.candidates = candidates; self.tracked = tracked; self.siteRoot = siteRoot; self.dropped = dropped
    }

    public static let empty = LinkSet()
}

public enum LinkExtractor {
    public static let maxCandidates = 8

    /// A raw link as found in the message: the href and its anchor text, and where it sits.
    struct RawLink { var href: String; var anchor: String; var position: Int; var hasImage: Bool }

    /// Builds the candidate list from a message's HTML part and/or plain text.
    /// - Parameters:
    ///   - senderAddress: the From address; its registrable domain is preferred.
    ///   - knownDomains: registrable domains earlier mail from this sender linked to or came from.
    public static func links(html: String?, text: String?, senderAddress: String, knownDomains: Set<String> = []) -> LinkSet {
        var raws: [RawLink] = []
        var footerAt = Int.max
        if let html, !html.isEmpty {
            raws = anchors(in: html)
            footerAt = footerStart(html)
        } else if let text {
            raws = bareURLs(in: text)
            footerAt = footerStart(text)
        }
        let senderDomain = RegistrableDomain.of(address: senderAddress)
        var preferred = knownDomains
        if let senderDomain { preferred.insert(senderDomain) }

        var keep: [LinkCandidate] = []
        var tracked: [LinkCandidate] = []
        var seen: Set<String> = []
        var dropped = 0
        for raw in raws {
            let anchor = collapse(raw.anchor)
            if raw.position >= footerAt || isNoise(href: raw.href, anchor: anchor) || (anchor.isEmpty && raw.hasImage) {
                dropped += 1
                continue
            }
            guard var url = safeURL(raw.href) else { continue }
            var unwrapped = false
            var isTracked = false
            if let inner = unwrap(url) {
                url = inner
                unwrapped = true
                if isNoise(href: inner.absoluteString, anchor: anchor) { dropped += 1; continue }
            } else if looksTracked(url) {
                isTracked = true
            }
            guard let host = displayHost(url), let domain = RegistrableDomain.of(host: host) else { continue }
            if socialDomains.contains(domain) { dropped += 1; continue }
            let key = url.absoluteString
            guard seen.insert(key).inserted else { continue }
            let c = LinkCandidate(url: url, anchor: String(anchor.prefix(80)), host: host, domain: domain, tracked: isTracked,
                                  unwrapped: unwrapped, matchesSender: preferred.contains(domain) && !isTracked,
                                  verb: verb(anchor: anchor, url: url), position: raw.position)
            if isTracked { tracked.append(c) } else { keep.append(c) }
        }
        keep.sort { a, b in
            let sa = score(a), sb = score(b)
            return sa != sb ? sa > sb : a.position < b.position
        }
        let root = senderDomain.flatMap { d in RegistrableDomain.mailProviders.contains(d) ? nil : URL(string: "https://\(d)/") }
        return LinkSet(candidates: Array(keep.prefix(maxCandidates)), tracked: Array(tracked.prefix(3)), siteRoot: root, dropped: dropped)
    }

    static func score(_ c: LinkCandidate) -> Int {
        (c.matchesSender ? 4 : 0) + (c.verb != nil ? 2 : 0) + (c.anchor.isEmpty ? 0 : 1)
    }

    // MARK: Finding links

    /// `<a … href="…">anchor</a>` pairs, in document order. Tolerant of unquoted values and nested tags.
    static func anchors(in html: String) -> [RawLink] {
        var out: [RawLink] = []
        let ns = html as NSString
        let re = try! NSRegularExpression(pattern: #"<a\b([^>]*)>(.*?)</a\s*>"#, options: [.caseInsensitive, .dotMatchesLineSeparators])
        let hrefRe = try! NSRegularExpression(pattern: #"\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, options: [.caseInsensitive])
        for m in re.matches(in: html, range: NSRange(location: 0, length: ns.length)).prefix(400) {
            let attrs = ns.substring(with: m.range(at: 1))
            let inner = ns.substring(with: m.range(at: 2))
            let an = attrs as NSString
            guard let h = hrefRe.firstMatch(in: attrs, range: NSRange(location: 0, length: an.length)) else { continue }
            let href = (1...3).compactMap { i -> String? in
                let r = h.range(at: i)
                return r.location == NSNotFound ? nil : an.substring(with: r)
            }.first ?? ""
            let text = decodeEntities(stripTags(inner))
            out.append(RawLink(href: decodeEntities(href).trimmingCharacters(in: .whitespacesAndNewlines), anchor: text,
                               position: m.range.location, hasImage: inner.range(of: "<img", options: .caseInsensitive) != nil))
        }
        return out
    }

    /// Bare `https://…` URLs in plain text. Angle brackets and trailing punctuation are not part of the URL.
    static func bareURLs(in text: String) -> [RawLink] {
        let ns = text as NSString
        let re = try! NSRegularExpression(pattern: #"https?://[^\s<>"')\]]+"#, options: [.caseInsensitive])
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).prefix(200).map { m in
            var s = ns.substring(with: m.range)
            while let last = s.last, ".,;:!?".contains(last) { s.removeLast() }
            // The words just before the URL stand in for an anchor ("View your case: https://…").
            let start = max(0, m.range.location - 40)
            let before = ns.substring(with: NSRange(location: start, length: m.range.location - start))
            let line = before.split(separator: "\n", omittingEmptySubsequences: false).last.map(String.init) ?? ""
            return RawLink(href: s, anchor: line.trimmingCharacters(in: CharacterSet(charactersIn: " :-–—\t")), position: m.range.location,
                           hasImage: false)
        }
    }

    // MARK: Rules

    /// A URL that is https, has a plain ASCII host name (no punycode, no IP literal) and no user info. Nil otherwise.
    public static func safeURL(_ href: String) -> URL? { LinkSafety.safeURL(href) }

    /// Letters, digits, hyphens and dots only; at least one dot; no `xn--` label; not an IP address.
    public static func isPlainHost(_ host: String) -> Bool { LinkSafety.isPlainHost(host) }

    static var destinationParams: [String] { LinkSafety.destinationParams }

    /// The destination written in a redirect's query string, when it is itself a safe https URL. Never fetched.
    public static func unwrap(_ url: URL) -> URL? { LinkSafety.unwrap(url) }

    static let trackerHostHints = ["tracker.", "click.", "clicks.", "links.", "link.", "trk.", "track.", "tracking.", "email.", "e.", "t.",
                                   "go.", "l.", "r.", "lnk."]
    static let trackerDomains: Set<String> = ["sendgrid.net", "list-manage.com", "mailchimp.com", "mandrillapp.com", "hubspotlinks.com",
                                              "hs-sites.com", "mcusercontent.com", "exacttarget.com", "rs6.net", "ctctcdn.com",
                                              "mailgun.org", "sparkpostmail.com", "cmail19.com", "cmail20.com", "createsend1.com",
                                              "awstrack.me", "beehiiv.com", "convertkit-mail.com",
                                              "ck.page", "klclick.com", "klaviyomail.com", "mjt.lu", "sendibt3.com", "emltrk.com"]
    static let trackerPaths = ["/ls/click", "/wf/click", "/track/click", "/c/", "/click", "/redirect", "/r/", "/e/", "/ss/c/", "/cl/"]

    /// A link that looks like a click-tracking redirect (but whose destination could not be read).
    public static func looksTracked(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        if let d = RegistrableDomain.of(host: host), trackerDomains.contains(d) { return true }
        let path = url.path.lowercased()
        let hostHint = trackerHostHints.contains { host.hasPrefix($0) && host != $0 }
        let pathHint = trackerPaths.contains { path.hasPrefix($0) || ($0.count > 3 && path.contains($0)) }
        let opaque = (url.query?.count ?? 0) > 80 || path.split(separator: "/").contains { $0.count > 40 }
        return (hostHint && (pathHint || opaque)) || (pathHint && opaque)
    }

    static let noiseWords = ["unsubscribe", "opt out", "opt-out", "optout", "preferences", "preference centre", "preference center",
                             "manage your subscription", "manage subscription", "email settings", "notification settings",
                             "update your profile", "privacy policy", "privacy notice", "terms of use", "terms and conditions",
                             "terms & conditions", "cookie", "view in browser", "view this email", "view online", "forward to a friend",
                             "add us to your address book", "contact us", "help centre", "help center"]
    static let noisePath = ["unsubscribe", "/optout", "/opt-out", "/preferences", "/email-preferences", "/privacy", "/terms",
                            "/manage-subscription", "list-manage.com/profile", "/subscription-center"]
    static let imageExtensions = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".ico"]
    public static let socialDomains: Set<String> = ["facebook.com", "twitter.com", "x.com", "instagram.com", "linkedin.com", "youtube.com",
                                                    "tiktok.com", "pinterest.com", "threads.net", "snapchat.com", "whatsapp.com",
                                                    "t.me", "bsky.app", "mastodon.social", "reddit.com"]

    /// Unsubscribe, preference, policy, social, image and non-web links.
    static func isNoise(href: String, anchor: String) -> Bool {
        let h = href.lowercased(), a = anchor.lowercased()
        if h.hasPrefix("mailto:") || h.hasPrefix("tel:") || h.hasPrefix("#") || h.hasPrefix("javascript:") || h.hasPrefix("cid:") { return true }
        if noiseWords.contains(where: { a.contains($0) }) { return true }
        if noisePath.contains(where: { h.contains($0) }) { return true }
        let path = (URL(string: href)?.path ?? h).lowercased()
        if imageExtensions.contains(where: { path.hasSuffix($0) }) { return true }
        return false
    }

    static let footerMarkers = ["unsubscribe", "you are receiving this", "you received this", "you're receiving this", "©", "&copy;",
                                "all rights reserved", "this email was sent to", "registered in england", "registered office",
                                "authorised and regulated", "authorized and regulated", "manage your preferences"]

    /// Where the footer starts: the first marker in the last 40% of the document, or `Int.max` when there is none.
    /// Positions are UTF-16 offsets, as the link positions are.
    static func footerStart(_ doc: String) -> Int {
        let ns = doc.lowercased() as NSString
        let floor = Int(Double(ns.length) * 0.6)
        var best = Int.max
        for marker in footerMarkers {
            let r = ns.range(of: marker, options: [], range: NSRange(location: floor, length: ns.length - floor))
            if r.location != NSNotFound { best = min(best, r.location) }
        }
        // Start of the block holding the marker: back up to the previous paragraph or table cell.
        guard best != Int.max else { return best }
        let back = ns.range(of: "<t", options: .backwards, range: NSRange(location: floor, length: best - floor))
        let para = ns.range(of: "\n\n", options: .backwards, range: NSRange(location: floor, length: best - floor))
        return [back.location, para.location, best].filter { $0 != NSNotFound }.max()!
    }

    // MARK: Verbs

    /// (verb, words) in priority order. The verb names what the pill offers.
    static let verbs: [(String, [String])] = [
        ("track", ["track", "where is my", "trace"]),
        ("sign in", ["sign in", "log in", "login", "signin", "access your account"]),
        ("sign", ["sign the", "e-sign", "esign", "sign now", "review and sign", "docusign"]),
        ("view", ["view", "see your", "see the", "check your", "check the", "open", "review", "go to", "access", "read the", "read more",
                  "read online", "manage booking", "manage your booking"]),
        ("read", ["read"]),
    ]

    public static func verb(anchor: String, url: URL?) -> String? {
        let a = anchor.lowercased()
        // A bare URL as the anchor says nothing about the action ("tracker.example.com" is not "track").
        guard !a.isEmpty, !a.hasPrefix("http://"), !a.hasPrefix("https://"), !a.hasPrefix("www.") else { return nil }
        for (v, words) in verbs where words.contains(where: { a.contains($0) }) { return v }
        return nil
    }

    // MARK: Text helpers

    static func stripTags(_ s: String) -> String {
        s.replacingOccurrences(of: #"<[^>]*>"#, with: " ", options: .regularExpression)
    }

    static func decodeEntities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        var out = s
        for (k, v) in [("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&nbsp;", " "),
                       ("&#x2F;", "/"), ("&#47;", "/"), ("&#61;", "="), ("&#x3D;", "=")] {
            out = out.replacingOccurrences(of: k, with: v)
        }
        return out
    }

    static func collapse(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    /// The host as a pill shows it: lowercased, without a leading `www.`.
    public static func displayHost(_ url: URL) -> String? {
        guard let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}

/// The registrable domain ("example.co.uk" for "portal.example.co.uk") by a short built-in list of two-level public
/// suffixes, not the full Public Suffix List: good enough to compare a link with its sender, never used for security
/// beyond that comparison.
public enum RegistrableDomain {
    static let twoLevel: Set<String> = [
        "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "sch.uk", "nhs.uk", "police.uk",
        "com.au", "net.au", "org.au", "gov.au", "edu.au", "co.nz", "org.nz", "govt.nz", "co.jp", "ne.jp", "or.jp", "co.kr",
        "com.br", "com.mx", "com.ar", "com.cn", "com.hk", "com.sg", "com.tr", "co.za", "co.in", "co.il", "com.es", "gob.es",
        "admin.ch", "gv.at", "co.at", "or.at", "com.pl", "com.pt", "gouv.fr", "co.id", "com.my", "com.ph", "com.tw",
    ]

    /// Free mail providers: a sender there has no site of their own, so no site-root fallback.
    public static let mailProviders: Set<String> = [
        "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com",
        "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk", "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.de", "gmx.ch",
        "fastmail.com", "hey.com", "zoho.com", "mail.com", "btinternet.com", "bluewin.ch", "orange.fr", "free.fr", "web.de",
    ]

    public static func of(host: String) -> String? {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        let labels = h.split(separator: ".").map(String.init)
        guard labels.count >= 2 else { return nil }
        let lastTwo = labels.suffix(2).joined(separator: ".")
        if twoLevel.contains(lastTwo) {
            return labels.count >= 3 ? labels.suffix(3).joined(separator: ".") : nil
        }
        return lastTwo
    }

    public static func of(address: String) -> String? {
        let a = address.trimmingCharacters(in: CharacterSet(charactersIn: " <>")).lowercased()
        guard let at = a.lastIndex(of: "@") else { return nil }
        return of(host: String(a[a.index(after: at)...]))
    }
}
