// R2-B §1: platform pointers, by rule and never by model. A mail whose content lives behind a link ("Your case has a
// new update on the portal"): a short body once the signature and legal footer are gone (under ~60 words), one
// dominant link with a verb anchor (view, track, log in, sign, open), and no question to the reader.

import Foundation

public struct PlatformPointer: Sendable, Hashable {
    public enum Kind: String, Sendable, Hashable, Codable { case caseUpdate = "case", parcel, booking, document, message, account, generic }

    public var kind: Kind
    /// Where the pill goes: the dominant link, or the sender's site root when that link was a tracked redirect.
    public var link: LinkCandidate
    /// The dominant link could not be unwrapped: `link` is the site root and `tracked` the original, for the overflow.
    public var tracked: LinkCandidate?

    /// "View case", "Track parcel", "View booking" … or "Open example.co.uk" for the site-root fallback.
    public var label: String {
        if tracked != nil { return "Open " + link.host }
        return switch kind {
        case .caseUpdate: "View case"
        case .parcel: "Track parcel"
        case .booking: "View booking"
        case .document: link.verb == "sign" ? "Sign document" : "View document"
        case .message: "View message"
        case .account: "Sign in"
        case .generic: PlatformPointers.anchorLabel(link.anchor)
        }
    }
}

public enum PlatformPointers {
    public static let maxWords = 60

    /// The pointer in a mail, or nil. `text` is the plain body text; `links` the mail's candidates.
    public static func detect(subject: String, text: String, links: LinkSet) -> PlatformPointer? {
        let body = stripFooter(text)
        let words = body.split(whereSeparator: { $0.isWhitespace }).filter { !$0.hasPrefix("http") }
        guard !words.isEmpty, words.count < maxWords else { return nil }
        guard !asksQuestion(body) else { return nil }
        let verbLinks = (links.candidates + links.tracked).filter { $0.verb != nil && $0.verb != "read" }
        // One dominant link: exactly one distinct destination with a verb anchor.
        let distinct = Set(verbLinks.map { $0.url.absoluteString })
        guard distinct.count == 1, let link = verbLinks.first else { return nil }
        let k = kind(subject: subject, text: body, link: link)
        guard link.tracked else { return PlatformPointer(kind: k, link: link) }
        guard let root = links.siteRoot, let host = LinkExtractor.displayHost(root), let domain = RegistrableDomain.of(host: host) else {
            return nil
        }
        let site = LinkCandidate(url: root, anchor: "", host: host, domain: domain, matchesSender: true, verb: link.verb, position: link.position)
        return PlatformPointer(kind: k, link: site, tracked: link)
    }

    static func kind(subject: String, text: String, link: LinkCandidate) -> PlatformPointer.Kind {
        let hay = (subject + " " + text + " " + link.anchor).lowercased()
        func any(_ words: [String]) -> Bool { words.contains { hay.contains($0) } }
        if link.verb == "track" || any(["parcel", "package", "shipment", "out for delivery", "dispatched", "delivery"]) { return .parcel }
        if any(["your case", "case update", "the case", "your matter", "your claim", "your application", "remortgage", "conveyancing",
                "transaction"]) { return .caseUpdate }
        if any(["booking", "reservation", "itinerary", "check-in", "check in", "your stay", "your trip", "your flight"]) { return .booking }
        if link.verb == "sign" || any(["document", "statement", "invoice", "contract", "letter is ready", "agreement"]) { return .document }
        if any(["new message", "sent you a message", "secure message", "you have a message"]) { return .message }
        if link.verb == "sign in" { return .account }
        return .generic
    }

    /// "Open portal": the anchor's first three words, sentence case; "Open link" when there are none, or when the anchor
    /// is itself an address, a domain or a token ("https://tracker.example.co.uk/BHTQ…", "www.example.com", "a8F3kQ9…").
    /// A pill names a verb, never a path: the destination shows separately as the registrable domain.
    public static func anchorLabel(_ anchor: String) -> String {
        let cleaned = anchor.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters).union(.symbols))
        let words = cleaned.split(whereSeparator: { $0.isWhitespace }).prefix(3).map(String.init)
        guard !words.isEmpty, words.allSatisfy(isPlainWord) else { return "Open link" }
        let label = words.joined(separator: " ")
        guard label.count <= 28, let first = label.first else { return "Open link" }
        return String(first).uppercased() + label.dropFirst()
    }

    /// A word a person would write in a button: letters (an apostrophe or hyphen allowed), no scheme, no dots or slashes,
    /// no long run of characters that looks like a token.
    static func isPlainWord(_ w: String) -> Bool {
        let lower = w.lowercased()
        if lower.contains("://") || lower.hasPrefix("www") || lower.hasPrefix("http") { return false }
        if w.contains(where: { "/\\.@=?&#%_~:".contains($0) }) { return false }
        guard w.count <= 16, w.contains(where: \.isLetter) else { return false }
        let digits = w.filter(\.isNumber).count
        let upper = w.dropFirst().filter(\.isUppercase).count
        // "BHTQx9Z" and "a8F3kQ9": mixed case or digits in the middle of a word read as a token.
        return digits <= 1 && upper <= 1
    }

    static let footerStarts = ["-- ", "--", "kind regards", "best regards", "regards,", "many thanks", "thanks,", "sent from my",
                               "this email and any", "this e-mail and any", "this message and any", "confidential", "disclaimer",
                               "registered in", "registered office", "authorised and regulated", "authorized and regulated",
                               "unsubscribe", "you are receiving this", "you received this", "©", "privacy policy",
                               "please do not reply", "do not reply to this", "this is an automated", "this mailbox is not monitored"]

    /// The text up to the first line that starts a signature or a legal footer.
    public static func stripFooter(_ text: String) -> String {
        var kept: [Substring] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let l = line.trimmingCharacters(in: .whitespaces).lowercased()
            if !kept.isEmpty, footerStarts.contains(where: { l.hasPrefix($0) }) || l == "--" { break }
            kept.append(line)
        }
        return kept.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A question to the reader: a sentence ending in "?" outside a URL.
    static func asksQuestion(_ text: String) -> Bool {
        let noURLs = text.replacingOccurrences(of: #"https?://\S+"#, with: "", options: .regularExpression)
        return noURLs.contains("?")
    }
}
