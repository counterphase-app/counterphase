// Quiet one-click retailer links for purchase-intent reminders ("Buy contact lenses", "Order coffee beans", FR/DE
// equivalents): 100% on-device. Checks local past order-confirmation history first (to prefer a specialist shop you
// already buy from), falling back to a locale-appropriate default retailer search.

import Foundation

public struct BuyReminderLink: Equatable, Hashable, Sendable {
    public var label: String
    public var url: URL
    public var query: String
    public var matchedHistory: Bool

    public init(label: String, url: URL, query: String, matchedHistory: Bool) {
        self.label = label
        self.url = url
        self.query = query
        self.matchedHistory = matchedHistory
    }

    /// The link runs a search (the default retailer's, or a web search for a shop without a domain). A shop from your
    /// order history with a domain opens its home page instead.
    public var opensSearch: Bool {
        !matchedHistory || !(URLComponents(url: url, resolvingAgainstBaseURL: false)?.query ?? "").isEmpty
    }

    /// The pill's hover: what the link actually does. "Open Vision Direct" for a past shop's home page;
    /// "Search "contact lenses" on Amazon UK" for a search.
    public var help: String {
        opensSearch ? "Search \"\(query)\" on \(label)" : "Open \(label)"
    }
}

public struct OrderHistoryHint: Equatable, Hashable, Sendable {
    public var merchant: String
    public var domain: String
    /// Message bodies/snippets: the weakest evidence (footers say "Contact us" whatever the shop sells).
    public var text: String
    /// Email subjects: stronger evidence than the body ("Your Dailies contact lenses have shipped").
    public var subject: String

    public init(merchant: String, domain: String, text: String, subject: String = "") {
        self.merchant = merchant
        self.domain = domain
        self.text = text
        self.subject = subject
    }
}

public enum BuyReminderMatcher {
    private static let leadingVerbs: [String] = [
        // English — unambiguous purchase verbs only (never "pick up", which matches school/airport/errand reminders)
        "re-order ", "reorder ", "order ", "buy ", "purchase ", "get more ", "stock up on ",
        // French
        "racheter ", "acheter ", "commander ", "recommander ",
        // German
        "nachbestellen ", "bestellen ", "kaufen ", "einkaufen "
    ]

    private static let trailingVerbs: [String] = [
        " kaufen", " bestellen", " nachbestellen", " einkaufen"
    ]

    private static let trailingFiller: [String] = [
        " today", " tomorrow", " tonight", " asap", " online", " please",
        " aujourd'hui", " demain", " heute", " morgen"
    ]

    private static let vagueQueries: Set<String> = [
        "it", "them", "this", "that", "stuff", "things", "something", "groceries", "food", "shopping"
    ]

    /// Extracts the product search query from a purchase-intent reminder title, or nil if the reminder is not a purchase.
    public static func query(from title: String) -> String? {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let lower = trimmed.lowercased()
        var extracted: String?

        for verb in leadingVerbs where lower.hasPrefix(verb) {
            extracted = String(trimmed.dropFirst(verb.count))
            break
        }
        if extracted == nil {
            for suffix in trailingVerbs where lower.hasSuffix(suffix) {
                extracted = String(trimmed.dropLast(suffix.count))
                break
            }
        }
        guard var q = extracted?.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)),
              !q.isEmpty else { return nil }

        // Strip leading articles ("some ", "more ", "new ", "des ", "du ", "de la ")
        let articles = ["some ", "more ", "new ", "a new ", "the ", "des ", "du ", "de la ", "d'", "neue ", "neues "]
        let qLower = q.lowercased()
        for art in articles where qLower.hasPrefix(art) {
            q = String(q.dropFirst(art.count)).trimmingCharacters(in: .whitespacesAndNewlines)
            break
        }

        // Strip trailing time/filler words
        for filler in trailingFiller where q.lowercased().hasSuffix(filler) {
            q = String(q.dropLast(filler.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        }

        let clean = q.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
        guard clean.count >= 3, !vagueQueries.contains(clean.lowercased()) else { return nil }
        return clean
    }

    /// Resolves a purchase-intent reminder to a 1-click retailer link: past local order history first, then locale default.
    public static func resolve(title: String, orderHistory: [OrderHistoryHint] = [], locale: Locale = .current) -> BuyReminderLink? {
        guard let q = query(from: title) else { return nil }
        let tokens = significantTokens(q)

        // 1. Prefer a specialist retailer from local order history when the product itself matches it.
        if !tokens.isEmpty, !orderHistory.isEmpty {
            var best: (score: Double, hint: OrderHistoryHint)?
            for hint in orderHistory {
                guard let score = historyScore(tokens: tokens, hint: hint) else { continue }
                if best == nil || score > best!.score { best = (score, hint) }
            }
            if let match = best?.hint,
               let url = merchantURL(domain: match.domain, query: q) {
                let label = match.merchant.trimmingCharacters(in: .whitespacesAndNewlines)
                return BuyReminderLink(label: label.isEmpty ? match.domain : label, url: url, query: q, matchedHistory: true)
            }
        }

        // 2. Fallback to locale-appropriate default retailer search.
        let (label, host) = defaultRetailer(for: locale)
        guard let encoded = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "https://\(host)/s?k=\(encoded)") else { return nil }
        return BuyReminderLink(label: label, url: url, query: q, matchedHistory: false)
    }

    /// Transactional and email boilerplate words. They appear in almost every message ("Contact us", "Your order"), so
    /// they never qualify a retailer on their own and only add a little weight next to a real product match.
    static let genericTokens: Set<String> = [
        "contact", "contacts", "order", "orders", "email", "support", "help", "account", "family", "care", "store",
        "shop", "delivery", "shipping", "receipt", "invoice", "confirmation", "number", "date", "time", "new", "more",
        "your", "the", "and", "for", "with", "from", "pack", "box", "set", "online", "service", "customer", "home"
    ]

    /// Shop-name words a product hints at, only checked in the merchant name, domain or subject ("lenses" → an optician).
    static let relatedShopWords: [String: [String]] = [
        "lens": ["optic", "optician", "vision", "eyewear", "specsavers", "lenstore", "contactlens"],
        "glass": ["optic", "optician", "vision", "eyewear", "specsavers"],
        "coffee": ["roast", "espresso", "nespresso", "cafe"],
        "bean": ["roast", "espresso", "coffee"],
        "vitamin": ["pharmacy", "chemist", "boots", "health"],
        "nappy": ["baby", "pampers"],
        "diaper": ["baby", "pampers"]
    ]

    /// The weighted evidence that `hint` sells the queried product, or nil when it does not qualify.
    /// Distinctive tokens score 3 in the merchant/domain, 2 in the subject, 1 in the body; generic words 0.5 / 0.25 / 0.
    /// Every distinctive token must match for one- or two-product-word queries, at least two thirds for longer ones,
    /// and a query with only generic words must match all of them in the merchant, domain or subject.
    public static func historyScore(tokens: [String], hint: OrderHistoryHint) -> Double? {
        let strong = (hint.merchant + " " + hint.domain).lowercased()
        let subject = hint.subject.lowercased()
        let body = hint.text.lowercased()
        let distinctive = tokens.filter { !genericTokens.contains($0) }
        let generic = tokens.filter { genericTokens.contains($0) }
        var score = 0.0

        if distinctive.isEmpty {
            // e.g. "Order new contacts": nothing distinctive, so only a shop whose name or subject says it all.
            for t in generic {
                if tokenMatches(t, in: strong, substring: true) { score += 0.5 }
                else if tokenMatches(t, in: subject, substring: false) { score += 0.5 }
                else { return nil }
            }
            return score
        }

        var matched = 0
        for t in distinctive {
            if tokenMatches(t, in: strong, substring: true) { score += 3 }
            else if tokenMatches(t, in: subject, substring: false) { score += 2 }
            else if relatedShop(t, strong: strong, subject: subject) { score += 2 }
            else if tokenMatches(t, in: body, substring: false) { score += 1 }
            else { continue }
            matched += 1
        }
        let needed = distinctive.count <= 2 ? distinctive.count : Int((Double(distinctive.count) * 2 / 3).rounded(.up))
        guard matched >= needed, matched > 0 else { return nil }
        for t in generic {
            if tokenMatches(t, in: strong, substring: true) || tokenMatches(t, in: subject, substring: false) { score += 0.5 }
            else if tokenMatches(t, in: body, substring: false) { score += 0.25 }
        }
        return score
    }

    private static func relatedShop(_ token: String, strong: String, subject: String) -> Bool {
        let words = stems(token).flatMap { relatedShopWords[$0] ?? [] }
        return words.contains { strong.contains($0) || subject.contains($0) }
    }

    private static func significantTokens(_ s: String) -> [String] {
        s.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { $0.count >= 3 }
    }

    /// The token and its simple singular forms ("lenses" → "lens", "batteries" → "battery", "beans" → "bean").
    public static func stems(_ token: String) -> [String] {
        var out = [token]
        if token.hasSuffix("ies"), token.count >= 5 { out.append(String(token.dropLast(3)) + "y") }
        if token.hasSuffix("sses") || token.hasSuffix("shes") || token.hasSuffix("ches") || token.hasSuffix("xes")
            || token.hasSuffix("ses"), token.count >= 5 {
            out.append(String(token.dropLast(2)))
        }
        if token.hasSuffix("s"), !token.hasSuffix("ss"), token.count >= 4 { out.append(String(token.dropLast(1))) }
        return out
    }

    /// Merchant names and domains run words together ("lenstore", "visiondirect"), so they match by substring;
    /// subjects and bodies match only at the start of a word ("bean" never matches "beanie"'s middle, nor "subean").
    private static func tokenMatches(_ token: String, in haystack: String, substring: Bool) -> Bool {
        let forms = stems(token)
        if substring { return forms.contains { haystack.contains($0) } }
        let words = haystack.components(separatedBy: CharacterSet.alphanumerics.inverted)
        return words.contains { w in forms.contains { w.hasPrefix($0) } }
    }

    private static func merchantURL(domain: String, query: String) -> URL? {
        let clean = domain.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "")
            .split(separator: "/").first.map(String.init) ?? ""
        if clean.contains("."), !clean.contains(" ") {
            return URL(string: "https://\(clean)")
        }
        // Merchant name without a bare domain: open a targeted search for that merchant + product.
        let combined = "\(domain) \(query)".trimmingCharacters(in: .whitespacesAndNewlines)
        guard !combined.isEmpty,
              let encoded = combined.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else { return nil }
        return URL(string: "https://www.google.com/search?q=\(encoded)")
    }

    static func defaultRetailer(for locale: Locale) -> (label: String, host: String) {
        let region = locale.region?.identifier.uppercased() ?? ""
        switch region {
        case "GB", "UK": return ("Amazon UK", "www.amazon.co.uk")
        case "FR": return ("Amazon FR", "www.amazon.fr")
        case "DE", "AT": return ("Amazon DE", "www.amazon.de")
        case "ES": return ("Amazon ES", "www.amazon.es")
        case "IT": return ("Amazon IT", "www.amazon.it")
        case "CA": return ("Amazon CA", "www.amazon.ca")
        case "AU": return ("Amazon AU", "www.amazon.com.au")
        case "NL": return ("Amazon NL", "www.amazon.nl")
        case "JP": return ("Amazon JP", "www.amazon.co.jp")
        default: return ("Amazon", "www.amazon.com")
        }
    }
}
