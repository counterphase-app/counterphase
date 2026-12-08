// Unsubscribe and "Block newsletters (keep orders & receipts)" helpers for Mail (6 December 2026).
// Pure functions: no network, no store, no views.

import Foundation

public enum MailUnsubscribeTarget: Equatable, Sendable {
    /// RFC 8058 one-click HTTPS POST (`List-Unsubscribe=One-Click`).
    case oneClick(URL)
    /// Standard web unsubscribe or preferences link (from List-Unsubscribe header or HTML footer).
    case web(URL)
    /// RFC 2369 mailto unsubscribe address.
    case mailto(URL)

    public var url: URL {
        switch self {
        case .oneClick(let u), .web(let u), .mailto(let u): u
        }
    }

    public var label: String {
        switch self {
        case .oneClick: "Unsubscribe (one-click)"
        case .web: "Unsubscribe…"
        case .mailto: "Unsubscribe by email…"
        }
    }

    public var help: String {
        switch self {
        case .oneClick(let u): "Send a one-click unsubscribe request to \(u.host() ?? "the sender") and archive this mail"
        case .web(let u): "Open the sender's unsubscribe page (\(u.host() ?? "web")) in your browser"
        case .mailto: "Open an unsubscribe email in your mail app"
        }
    }
}

public enum MailUnsubscribe {
    /// Extracts the best link from a raw `List-Unsubscribe` header (angle-bracketed RFC 2369 list).
    public static func headerURL(from raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "" }
        let links = raw.matches(of: /<([^<>\s]+)>/).map { String($0.1) }
        if let https = links.first(where: { $0.lowercased().hasPrefix("https://") }) { return https }
        if let http = links.first(where: { $0.lowercased().hasPrefix("http://") }) { return http }
        if let mail = links.first(where: { $0.lowercased().hasPrefix("mailto:") }) { return mail }
        return ""
    }

    /// Resolves a stored `listUnsubURL` + `listUnsubPost` flag, falling back to an unsubscribe link in the HTML footer.
    public static func resolve(headerURL: String?, oneClick: Bool, html: String?) -> MailUnsubscribeTarget? {
        if let raw = headerURL, !raw.isEmpty, let url = URL(string: raw) {
            let scheme = (url.scheme ?? "").lowercased()
            if scheme == "https" {
                return oneClick ? .oneClick(url) : .web(url)
            }
            if scheme == "http" {
                return .web(url)
            }
            if scheme == "mailto" {
                return .mailto(url)
            }
        }
        return findInHTML(html)
    }

    /// Scans HTML anchor tags for an unsubscribe / opt-out / email preferences link, preferring links near the footer.
    public static func findInHTML(_ html: String?) -> MailUnsubscribeTarget? {
        guard let html, !html.isEmpty else { return nil }
        let pattern = #"<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)</a>"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let ns = html as NSString
        let matches = regex.matches(in: html, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return nil }

        let anchorWords = ["unsubscribe", "opt out", "opt-out", "email preferences", "manage preferences",
                           "preference center", "preference centre", "profile settings", "manage subscriptions",
                           "update your preferences", "stop receiving"]
        let urlWords = ["unsubscribe", "optout", "opt-out", "email-preferences", "manage-preferences",
                        "subscription", "profile-settings", "notifications/unsubscribe"]
        let skipWords = ["privacy", "terms", "legal", "help center", "support", "facebook.com", "twitter.com", "instagram.com"]

        var best: (score: Int, pos: Int, url: URL)?
        for m in matches {
            let hrefRange = m.range(at: 1).location != NSNotFound ? m.range(at: 1) : m.range(at: 2)
            guard hrefRange.location != NSNotFound else { continue }
            let rawHref = ns.substring(with: hrefRange)
                .replacingOccurrences(of: "&amp;", with: "&")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: rawHref),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "https" || scheme == "http" else { continue }

            let rawText = ns.substring(with: m.range(at: 3))
            let text = rawText.replacingOccurrences(of: #"<[^>]+>"#, with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            let hrefLow = rawHref.lowercased()
            if skipWords.contains(where: { text.contains($0) || hrefLow.contains($0) }) { continue }

            var score = 0
            if text.contains("unsubscribe") { score += 10 }
            else if anchorWords.contains(where: { text.contains($0) }) { score += 6 }
            if urlWords.contains(where: { hrefLow.contains($0) }) { score += 5 }
            guard score > 0 else { continue }

            // Prefer links in the second half (footer) of the message.
            if m.range.location > ns.length / 2 { score += 2 }
            if best == nil || score > best!.score || (score == best!.score && m.range.location > best!.pos) {
                best = (score, m.range.location, url)
            }
        }
        return best.map { .web($0.url) }
    }

    /// Targets for "Block newsletters/promotions from this sender (keep orders & receipts)":
    /// intersects the sender/list with the bulk category so `.receipt` and `.delivery` emails from the same shop never match.
    public static func blockMarketingTargets(for subject: RuleSubject, category: MailCategory) -> [RuleTarget]? {
        guard let source = subject.sourceChip else { return nil }
        let areaCategory: MailCategory = category == .promotion ? .promotion : .newsletter
        let areaLabel = areaCategory == .promotion ? "Promotions" : "Newsletters"
        let areaTarget = RuleTarget(.area, key: areaCategory.rawValue, label: areaLabel)
        return [source, areaTarget]
    }
}
