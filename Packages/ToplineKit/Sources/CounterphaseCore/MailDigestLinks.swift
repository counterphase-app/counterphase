// Link-digest newsletters (UnHerd Daily, magazines, journals): extracts the lead article and up to 2 more
// editorial links so explicit Summarise can read through to the actual articles instead of only the teasers.
// Pure and offline; network fetching happens only in LinkedArticleReader on explicit user Summarise.

import Foundation

public struct DigestArticleLink: Sendable, Hashable {
    public var url: URL
    public var title: String
    public var isLead: Bool

    public init(url: URL, title: String, isLead: Bool = false) {
        self.url = url
        self.title = title
        self.isLead = isLead
    }
}

public enum MailDigestLinks {
    /// The most HTML read for links; a digest's editorial links sit well inside this.
    public static let maxHTMLCharacters = 300_000
    /// The most anchors examined.
    public static let maxAnchors = 200
    /// The most characters between an anchor's opening tag and its `</a>`.
    static let maxAnchorInner = 400

    /// Extracts up to `limit` (default 3) editorial article links from a link-digest newsletter email.
    /// Returns empty when the email already contains a full long-form article rather than link teasers, or when it
    /// has fewer than two editorial links (a single link is a call to action, not a digest). Callers only pass mail
    /// that is a newsletter. Linear in the input: at most `maxHTMLCharacters` read, `maxAnchors` examined.
    public static func topArticles(html: String?, plainText: String, subject: String, limit: Int = 3) -> [DigestArticleLink] {
        guard limit > 0, let html, !html.isEmpty else { return [] }
        let rawLinks = extractAnchors(from: html)
        guard !rawLinks.isEmpty else { return [] }

        let subjectWords = significantWords(subject)
        var byKey: [String: (url: URL, title: String, score: Int, order: Int)] = [:]

        for (index, item) in rawLinks.enumerated() {
            guard isEditorialURL(item.url) else { continue }
            let cleanTitle = cleanAnchorText(item.text)
            guard !isBoilerplateText(cleanTitle) else { continue }
            let titleWords = significantWords(cleanTitle)
            let subjectHits = subjectWords.isEmpty ? 0 : titleWords.intersection(subjectWords).count
            // Require a real headline (at least 3 words and 14 chars), unless it clearly matches the subject.
            guard (cleanTitle.count >= 14 && cleanTitle.split(whereSeparator: \.isWhitespace).count >= 3) || subjectHits >= 2 else {
                continue
            }

            let key = dedupeKey(item.url)
            let score = subjectHits * 10 + (cleanTitle.count >= 24 ? 2 : 0)
            if let existing = byKey[key] {
                if score > existing.score || (score == existing.score && cleanTitle.count > existing.title.count) {
                    byKey[key] = (item.url, cleanTitle, score, existing.order)
                }
            } else {
                byKey[key] = (item.url, cleanTitle, score, index)
            }
        }

        let candidates = byKey.values.sorted { a, b in
            if a.score != b.score { return a.score > b.score }
            return a.order < b.order
        }
        guard candidates.count >= 2 else { return [] }

        // Only treat the mail as a link-digest if the email body itself isn't already a full long-form essay.
        let proseLen = plainText.trimmingCharacters(in: .whitespacesAndNewlines).count
        let looksLikeDigest = proseLen < 4_500 || (candidates.count >= 2 && proseLen / max(1, candidates.count) < 900)
        guard looksLikeDigest else { return [] }

        return candidates.prefix(limit).enumerated().map { idx, c in
            DigestArticleLink(url: c.url, title: c.title, isLead: idx == 0)
        }
    }

    // MARK: - Anchor extraction & filtering

    /// The opening tag only, every repetition bounded so a run of unclosed or malformed tags cannot backtrack far.
    /// The anchor's text is found by a bounded forward search for `</a>` (see `extractAnchors`).
    private static let openTagRegex: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"<a\b[^<>]{0,512}?\bhref\s*=\s*(?:"([^"<>]{1,4096})"|'([^'<>]{1,4096})')[^<>]{0,512}>"#,
        options: [.caseInsensitive]
    )

    private static let tagRegex: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"<[^>]+>"#,
        options: [.dotMatchesLineSeparators]
    )

    static func extractAnchors(from html: String) -> [(url: URL, text: String)] {
        guard let regex = openTagRegex else { return [] }
        let capped = String(html.prefix(maxHTMLCharacters))
        let ns = capped as NSString
        var out: [(URL, String)] = []
        var examined = 0
        regex.enumerateMatches(in: capped, range: NSRange(location: 0, length: ns.length)) { m, _, stop in
            guard let m else { return }
            examined += 1
            if examined >= maxAnchors { stop.pointee = true }
            let hrefRange = m.range(at: 1).location != NSNotFound ? m.range(at: 1) : m.range(at: 2)
            guard hrefRange.location != NSNotFound else { return }
            // The text runs to the next `</a>` within `maxAnchorInner` characters, and not past another `<a`.
            let start = m.range.location + m.range.length
            let window = NSRange(location: start, length: min(maxAnchorInner, ns.length - start))
            let close = ns.range(of: "</a>", options: .caseInsensitive, range: window)
            guard close.location != NSNotFound else { return }
            let innerRange = NSRange(location: start, length: close.location - start)
            if ns.range(of: "<a", options: .caseInsensitive, range: innerRange).location != NSNotFound { return }
            let rawHref = ReadableText.clean(ns.substring(with: hrefRange)).trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: rawHref) else { return }
            out.append((url, ns.substring(with: innerRange)))
        }
        return out
    }

    private static func cleanAnchorText(_ rawHTML: String) -> String {
        let stripped: String
        if let regex = tagRegex {
            stripped = regex.stringByReplacingMatches(in: rawHTML, range: NSRange(location: 0, length: (rawHTML as NSString).length), withTemplate: " ")
        } else {
            stripped = rawHTML
        }
        return ReadableText.clean(stripped)
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }

    private static let blockedHosts: Set<String> = [
        "twitter.com", "x.com", "facebook.com", "instagram.com", "linkedin.com",
        "tiktok.com", "threads.net", "t.me", "whatsapp.com", "wa.me",
        "apps.apple.com", "play.google.com", "podcasts.apple.com", "open.spotify.com",
        "youtube.com", "youtu.be",
    ]

    /// Path segments that mark a non-article page; matched against whole segments (with or without an extension),
    /// so `/about/` is dropped but `/the-truth-about-brexit/` is not.
    private static let blockedPathSegments: Set<String> = [
        "unsubscribe", "optout", "opt-out", "preferences", "manage-subscription",
        "privacy", "terms", "cookie", "cookies", "login", "signin", "sign-in", "account",
        "subscribe", "membership", "donate", "sponsor", "advertise", "careers",
        "contact", "about", "help", "support",
    ]

    /// One-click actions (confirm a subscription, verify an address, RSVP, reset a password): never fetched. A segment
    /// that is one of these, or starts with one and a hyphen (`confirm-email`), is dropped; so is anchor text with one
    /// of these words.
    private static let actionWords: Set<String> = [
        "confirm", "verify", "rsvp", "accept", "approve", "reset", "activate", "validate", "unsubscribe",
    ]

    private static let blockedExtensions: Set<String> = [
        "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "pdf", "mp3", "mp4", "m4a", "mov", "zip",
    ]

    private static func isEditorialURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https" else { return false }
        guard let host = url.host(percentEncoded: false)?.lowercased(), !host.isEmpty else { return false }
        let bareHost = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        if blockedHosts.contains(bareHost) { return false }
        let ext = url.pathExtension.lowercased()
        if !ext.isEmpty && blockedExtensions.contains(ext) { return false }
        let path = url.path.lowercased()
        // Root homepage links (e.g. https://unherd.com/) are rarely an article unless they carry a click-tracker query.
        if (path.isEmpty || path == "/") && (url.query?.isEmpty ?? true) { return false }
        for raw in path.split(separator: "/") {
            let segment = String(raw)
            let stem = segment.split(separator: ".", maxSplits: 1).first.map(String.init) ?? segment
            if blockedPathSegments.contains(segment) || blockedPathSegments.contains(stem) { return false }
            if actionWords.contains(stem) || actionWords.contains(where: { stem.hasPrefix($0 + "-") }) { return false }
        }
        return true
    }

    private static let boilerplatePhrases = [
        "unsubscribe", "manage preferences", "email preferences", "view in browser",
        "view this email", "view online", "privacy policy", "terms of service",
        "terms of use", "terms & conditions", "sign in", "log in", "subscribe now",
        "become a member", "join now", "forward to a friend", "update your profile",
        "download the app", "follow us", "listen on", "watch on", "advertise with us",
        "sponsor this", "contact us", "help center", "cookie policy", "manage your account",
    ]

    private static func isBoilerplateText(_ text: String) -> Bool {
        let lower = text.lowercased()
        if lower.isEmpty { return true }
        if boilerplatePhrases.contains(where: { lower.contains($0) }) { return true }
        return lower.split { !$0.isLetter }.contains { actionWords.contains(String($0)) }
    }

    private static func dedupeKey(_ url: URL) -> String {
        let host = (url.host(percentEncoded: false) ?? "").lowercased()
        let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        // Click-tracker URLs (e.g. /CL0/... or /ls/click?upn=...) need query/path preserved to stay distinct.
        if let q = url.query, !q.isEmpty, path.count < 20 || path.contains("click") || path.contains("track") || path.contains("redirect") {
            return "\(host)/\(path)?\(q)"
        }
        return "\(host)/\(path)"
    }

    private static let stopWords: Set<String> = [
        "the", "and", "for", "that", "this", "with", "from", "into", "about", "what",
        "why", "how", "who", "when", "where", "your", "our", "are", "was", "were",
        "have", "has", "had", "not", "but", "can", "will", "just", "more", "than",
        "daily", "weekly", "newsletter", "digest", "edition", "morning", "evening",
    ]

    private static func significantWords(_ text: String) -> Set<String> {
        let words = text.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
        return Set(words.filter { $0.count >= 3 && !stopWords.contains($0) })
    }
}
