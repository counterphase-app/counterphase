// R2-B §1: the why line and the trust line, composed at the presentation layer so CounterphaseCore's MattersRules (and
// its golden parity with the prototype) stay unchanged. The rules still decide whether a mail matters; this only
// rewrites what the quiet violet line says.
//
//   why   = About {topic} · {ask_text} [· due Fri] [· one history suffix]
//   none  = when nothing beats the sender type, no line at all (never "Written to you by a person")

import Foundation
#if canImport(NaturalLanguage)
import NaturalLanguage
#endif

public enum WhyLine {
    /// Reasons the reader gave or the mailbox state: they stand as the rules wrote them.
    static let userReasons = ["Pinned", "You marked", "You said", "In Junk", "Promotion"]
    public static let senderTypeOnly = "Written to you by a person"

    /// The why line for one mail.
    /// - Parameters:
    ///   - core: the reason MattersRules gave ("" when the mail does not matter).
    ///   - history: the importance features (`MattersDetail.x`).
    public static func compose(core: String, summary: MailSummary?, history: [String: Double], code: SignInCode?, now: Int,
                               timeZone: TimeZone = .current) -> String {
        if let code, code.isFresh(now: now) { return code.why(now: now) }
        if userReasons.contains(where: { core.hasPrefix($0) }) { return core }
        let suffix = favouriteSuffix(core) ?? historySuffix(history)
        if let s = summary, !s.refused, s.schema >= 3, !s.topic.isEmpty || !s.askText.isEmpty || s.ask != "none" {
            var parts: [String] = []
            if !s.topic.isEmpty { parts.append("About " + s.topic) }
            if let ask = askPhrase(s) { parts.append(parts.isEmpty ? capitalised(ask) : ask) }
            if let d = s.deadline, let due = dueText(d, now: now, timeZone: timeZone) { parts.append(due) }
            if let suffix, parts.count < 4 { parts.append(suffix) }
            return parts.joined(separator: " · ")
        }
        if core == senderTypeOnly || core.isEmpty {
            return core.isEmpty ? "" : suffix.map(capitalised) ?? ""
        }
        return core
    }

    static func askPhrase(_ s: MailSummary) -> String? {
        if !s.askText.isEmpty { return s.askText }
        return switch s.ask {
        case "reply": "waiting for your reply"
        case "act": "asks you to act"
        case "check": "worth a check"
        case "read": "to read"
        default: nil
        }
    }

    static func favouriteSuffix(_ core: String) -> String? {
        if core.hasPrefix("Family") { return core.lowercased() }
        if core.hasPrefix("You read this writer") { return "you read this writer" }
        return nil
    }

    /// At most one, from the reader's own history with the sender.
    public static func historySuffix(_ x: [String: Double]) -> String? {
        if (x["thread_mine"] ?? 0) != 0 { return "your conversation" }
        if (x["reply_rate"] ?? 0) >= 0.25 { return "you usually reply" }
        if (x["wrote_before"] ?? 0) != 0 { return "you write to them" }
        if (x["sender_kept"] ?? 0) != 0 { return "you kept their mail before" }
        return nil
    }

    /// "due today", "due tomorrow", "due Fri" within a week, "due 12 Dec" later; nil for a past or unreadable date.
    public static func dueText(_ iso: String, now: Int, timeZone: TimeZone) -> String? {
        guard let date = SummaryDeadline.parse(iso, timeZone: timeZone) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let today = cal.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(now)))
        let days = cal.dateComponents([.day], from: today, to: cal.startOfDay(for: date)).day ?? 0
        guard days >= 0 else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = timeZone
        if days == 0 { return "due today" }
        if days == 1 { return "due tomorrow" }
        f.dateFormat = days < 7 ? "EEE" : "d MMM"
        return "due " + f.string(from: date)
    }

    static func capitalised(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }
}

/// Deadlines as the model writes them: an ISO date (`2026-12-05`), optionally with a time.
public enum SummaryDeadline {
    public static func parse(_ iso: String, timeZone: TimeZone) -> Date? {
        let day = String(iso.prefix(10))
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "yyyy-MM-dd"
        guard day.count == 10, let d = f.date(from: day) else { return nil }
        return d.addingTimeInterval(12 * 3600)       // midday, so a time-zone shift never moves the day
    }
}

/// The trust line for money, legal and account mail (rules only).
public enum TrustLine {
    static let words = ["bank", "account", "password", "sign in", "sign-in", "log in", "login", "payment", "invoice", "mortgage", "remortgage", "solicitor",
                        "conveyanc", "legal", "contract", "tax", "pension", "insurance", "statement", "verify", "security",
                        "transfer", "loan", "card"]

    /// Whether the mail is money, legal or account mail.
    public static func applies(senderType: String?, subject: String, text: String, pointer: PlatformPointer?) -> Bool {
        if senderType == "money" { return true }
        if pointer?.kind == .account || pointer?.kind == .caseUpdate || pointer?.kind == .document { return true }
        let hay = (subject + " " + text.prefix(600)).lowercased()
        return words.contains { hay.contains($0) }
    }

    /// "Sender matches earlier mail from enact" or "First mail from this domain: check before signing in".
    /// - Parameter earlier: how many earlier messages came from the same registrable domain.
    public static func line(domain: String?, earlier: Int) -> String? {
        guard let domain, !RegistrableDomain.mailProviders.contains(domain) else { return nil }
        if earlier > 0 {
            let name = domain.split(separator: ".").first.map(String.init) ?? domain
            return "Sender matches earlier mail from " + name
        }
        return "First mail from this domain: check before signing in"
    }
}

/// Whether a mail is written in a language the reader does not list as a favourite (on device, NaturalLanguage).
public enum LanguageCheck {
    /// The language code when the text is clearly (≥ 0.7) in a language outside `favourites`; nil otherwise or when the
    /// text is too short to tell.
    public static func foreign(_ text: String, favourites: [String]) -> String? {
        #if canImport(NaturalLanguage)
        let sample = String(text.prefix(2000))
        guard sample.split(whereSeparator: \.isWhitespace).count >= 12 else { return nil }
        let r = NLLanguageRecognizer()
        r.processString(sample)
        guard let (lang, p) = r.languageHypotheses(withMaximum: 1).first, p >= 0.7 else { return nil }
        let code = lang.rawValue
        let base = code.split(separator: "-").first.map(String.init) ?? code
        let favs = Set(favourites.map { ($0.split(separator: "-").first.map(String.init) ?? $0).lowercased() })
        return favs.contains(base.lowercased()) ? nil : code
        #else
        return nil
        #endif
    }
}
