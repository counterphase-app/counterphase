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
}

public struct OrderHistoryHint: Equatable, Hashable, Sendable {
    public var merchant: String
    public var domain: String
    public var text: String

    public init(merchant: String, domain: String, text: String) {
        self.merchant = merchant
        self.domain = domain
        self.text = text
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

        // 1. Prefer a specialist retailer from local order history if tokens overlap strongly.
        if !tokens.isEmpty, !orderHistory.isEmpty {
            var best: (score: Int, hint: OrderHistoryHint)?
            for hint in orderHistory {
                let hay = (hint.merchant + " " + hint.domain + " " + hint.text).lowercased()
                let hits = tokens.filter { tokenMatches($0, in: hay) }.count
                let needed = tokens.count == 1 ? 1 : max(1, (tokens.count + 1) / 2)
                if hits >= needed, best == nil || hits > best!.score {
                    best = (hits, hint)
                }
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

    private static func significantTokens(_ s: String) -> [String] {
        s.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { $0.count >= 3 }
    }

    private static func tokenMatches(_ token: String, in haystack: String) -> Bool {
        if haystack.contains(token) { return true }
        // Simple plural stem matching ("lenses" -> "lens", "beans" -> "bean", "batteries" -> "batter")
        if token.hasSuffix("ies"), token.count >= 5 {
            return haystack.contains(String(token.dropLast(3)))
        }
        if token.hasSuffix("es"), token.count >= 5 {
            if haystack.contains(String(token.dropLast(2))) { return true }
        }
        if token.hasSuffix("s"), token.count >= 4 {
            return haystack.contains(String(token.dropLast(1)))
        }
        return false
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
