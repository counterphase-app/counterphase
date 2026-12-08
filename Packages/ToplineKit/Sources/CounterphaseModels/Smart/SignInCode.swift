// R2-B §2: one-time sign-in codes. A 4–8 digit number near "code", "verify", "sign in" and the like. Codes are
// detected in code and never reach a model, a log or learning: `redact` replaces them before any model input is
// built (summaries and classifier), and nothing here stores them.

import Foundation

public struct SignInCode: Sendable, Hashable {
    /// The digits, without spaces or hyphens.
    public var code: String
    /// Seconds since 1970 when the mail was sent.
    public var sent: Int

    /// Codes older than this drop to Held back.
    public static let freshFor = 15 * 60

    public func isFresh(now: Int) -> Bool { now - sent < Self.freshFor && now >= sent - 300 }

    /// "Sign-in you started 1 min ago".
    public func why(now: Int) -> String {
        let minutes = max(1, (now - sent) / 60)
        return minutes == 1 ? "Sign-in you started 1 min ago" : "Sign-in you started \(minutes) min ago"
    }
}

public enum SignInCodes {
    static let keywords = ["code", "verify", "verification", "sign-in", "sign in", "signin", "log in", "login", "log-in", "one-time",
                           "one time", "otp", "passcode", "pass code", "security code", "2fa", "two-factor", "authentication",
                           "confirm your email", "confirm your account", "confirm your sign", "confirm your log", "confirm your identity",
                           "pin code", "bestätigungscode", "código", "code de", "codice"]

    /// A 4–8 digit run, or two 3–4 digit halves split by one space or hyphen ("482 913").
    static let pattern = try! NSRegularExpression(pattern: #"(?<![\d.,:/£$€+#-])(\d{3,4}[ -]\d{3,4}|\d{4,8})(?![\d%.,:/]\d|\d|%)"#)

    /// The code in a mail, or nil. The subject is searched first, then the first 1,500 characters of the text.
    /// Replies and forwards ("Re:", "Fwd:") are skipped: one-time sign-in codes never arrive inside a human reply thread.
    public static func detect(subject: String, text: String, sent: Int) -> SignInCode? {
        let trimmed = subject.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if trimmed.hasPrefix("re:") || trimmed.hasPrefix("fwd:") || trimmed.hasPrefix("fw:") { return nil }
        for hay in [subject, String(text.prefix(1500))] {
            if let c = find(in: hay) { return SignInCode(code: c, sent: sent) }
        }
        return nil
    }

    static func find(in s: String) -> String? {
        let ns = s as NSString
        let lower = s.lowercased() as NSString
        for m in pattern.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            let raw = ns.substring(with: m.range)
            let digits = raw.filter(\.isNumber)
            guard (4...8).contains(digits.count) else { continue }
            if digits.count == 4, let n = Int(digits), (1900...2099).contains(n) { continue }   // a year
            // A keyword within 60 characters before, or 30 after.
            let start = max(0, m.range.location - 60)
            let end = min(lower.length, m.range.location + m.range.length + 30)
            let window = lower.substring(with: NSRange(location: start, length: end - start))
            if hasKeyword(window) { return digits }
        }
        return nil
    }

    static let notCodes = ["postcode", "post code", "zip code", "barcode", "promo code", "discount code", "voucher code", "coupon code",
                           "order code", "tracking code", "sort code", "reference code", "product code", "item code", "part code",
                           "stock code", "booking code", "confirmation code", "area code", "country code", "error code",
                           "lock code", "key code", "door code", "gate code", "dress code", "colour code", "color code"]

    static func hasKeyword(_ window: String) -> Bool {
        var w = window
        for n in notCodes { w = w.replacingOccurrences(of: n, with: " ") }
        // Pad with non-alphanumerics so keywords match whole words (not "decode", "barcode", etc.).
        let padded = " " + w.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) || $0 == "-" ? String($0) : " " }.joined() + " "
        return keywords.contains { padded.contains(" " + $0 + " ") }
    }

    /// The text with every code-like number near a code keyword replaced by "[code]". Used on everything a model sees.
    public static func redact(_ s: String) -> String {
        guard s.contains(where: \.isNumber) else { return s }
        let ns = s as NSString
        let lower = s.lowercased() as NSString
        var out = s
        for m in pattern.matches(in: s, range: NSRange(location: 0, length: ns.length)).reversed() {
            let digits = ns.substring(with: m.range).filter(\.isNumber)
            guard (4...8).contains(digits.count) else { continue }
            if digits.count == 4, let n = Int(digits), (1900...2099).contains(n) { continue }
            let start = max(0, m.range.location - 60)
            let end = min(lower.length, m.range.location + m.range.length + 30)
            let window = lower.substring(with: NSRange(location: start, length: end - start))
            guard hasKeyword(window) else { continue }
            if let r = Range(m.range, in: out) { out.replaceSubrange(r, with: "[code]") }
        }
        return out
    }
}
