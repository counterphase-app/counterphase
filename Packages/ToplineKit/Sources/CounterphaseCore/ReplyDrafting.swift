// Reply drafting (docs/briefs/counterphase-reply-drafting.md, approved by Marc on 2 December 2026): the pure parts.
//
// - `ReplyCandidate`: a short answer choice that arrives with the summary ("Thursday works"), validated and capped.
// - `ReplyGaps`: `[time]`-style gaps in the authored body. Save allows them; Send refuses them. Quoted text never counts.
// - `ReplyFrame`: the greeting and closing, applied on this Mac at display time, so they never go stale.
// - `QuickReplies` and `ReplyEligibility`: which mail gets choices, local templates or an empty editor.
// - `ReplyCacheKey` and `GenerationToken`: when a model's answer may still be shown.
// - `ComposeKeys`: what Tab, →, Esc, ⌘↩, ⌘J and the digits do in the composer (the ⌘↩ guard lives here).
// - `SendReadiness` and `UndoSendDelay`: when Send is allowed, and the pause before transmission.
//
// Nothing here sends, saves or calls a model.

import Foundation

// MARK: - Candidates

/// One answer choice: a label that states the answer, its stance, and the reply body (no greeting, no closing).
public struct ReplyCandidate: Codable, Sendable, Hashable {
    public enum Stance: String, Codable, Sendable, CaseIterable {
        case accept, decline, ask, neutral
    }

    public var label: String
    public var stance: Stance
    public var body: String

    public init(label: String, stance: Stance, body: String) {
        self.label = label; self.stance = stance; self.body = body
    }

    enum CodingKeys: String, CodingKey { case label, stance, body }

    /// Unknown stances (a newer build's) read as neutral rather than failing the whole summary.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        stance = Stance(rawValue: (try? c.decode(String.self, forKey: .stance)) ?? "") ?? .neutral
        body = try c.decode(String.self, forKey: .body)
    }
}

public enum ReplyCandidates {
    /// At most this many come with a summary.
    public static let summaryCap = 2
    /// Label limits: a short answer, never a sentence.
    public static let labelWords = 4
    public static let labelChars = 28
    /// Body limits: one to three sentences.
    public static let bodySentences = 3
    public static let bodyChars = 360

    /// A clean candidate, or nil when it cannot be shown: a label or body with a web address or an email address, a label
    /// that is too long, an empty body, or a body that is a whole email (greeting and closing are stripped first).
    public static func clean(label rawLabel: String, stance rawStance: String, body rawBody: String) -> ReplyCandidate? {
        let label = oneLine(rawLabel).trimmingCharacters(in: CharacterSet(charactersIn: " .\"'“”"))
        guard !label.isEmpty, label.count <= labelChars, label.split(separator: " ").count <= labelWords,
              !hasAddressOrLink(label) else { return nil }
        var body = ReplyFrame.strip(rawBody).trimmingCharacters(in: .whitespacesAndNewlines)
        body = body.replacingOccurrences(of: #"\n{3,}"#, with: "\n\n", options: .regularExpression)
        guard !body.isEmpty, !hasAddressOrLink(body) else { return nil }
        guard sentences(body) <= bodySentences, body.count <= bodyChars else { return nil }
        return ReplyCandidate(label: label, stance: ReplyCandidate.Stance(rawValue: rawStance.lowercased()) ?? .neutral, body: body)
    }

    /// Cleaned, de-duplicated by label (case-insensitive), capped.
    public static func capped(_ list: [ReplyCandidate], cap: Int = summaryCap) -> [ReplyCandidate] {
        var seen = Set<String>()
        return Array(list.filter { seen.insert($0.label.lowercased()).inserted }.prefix(cap))
    }

    /// Financial, legal and sensitive mail gets no speculative acceptance choices.
    public static func withoutSpeculativeAcceptance(_ list: [ReplyCandidate], sensitive: Bool) -> [ReplyCandidate] {
        sensitive ? list.filter { $0.stance != .accept } : list
    }

    static func oneLine(_ s: String) -> String {
        s.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) ? " " : String($0) }
            .joined().split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
    }

    /// A URL, a bare domain-like link or an email address.
    public static func hasAddressOrLink(_ s: String) -> Bool {
        let lower = s.lowercased()
        if lower.contains("http://") || lower.contains("https://") || lower.contains("www.") || lower.contains("mailto:") { return true }
        if s.range(of: #"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, options: .regularExpression) != nil { return true }
        return s.range(of: #"\b[a-z0-9-]+\.(com|org|net|io|co|uk|de|fr|ch|es|it|app|dev)(/|\b)"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func sentences(_ s: String) -> Int {
        var n = 0
        s.enumerateSubstrings(in: s.startIndex..., options: .bySentences) { sub, _, _, _ in
            if let sub, !sub.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { n += 1 }
        }
        return n
    }
}

// MARK: - Gaps

/// `[time]`, `[amount]`: what the reader must still decide or supply. Only the authored body is ever checked; the quoted
/// original is not part of it, so brackets there never count.
public enum ReplyGaps {
    static let pattern = #"\[[^\[\]\n]{1,40}\]"#

    /// The gaps in order, as ranges of `text`. Stops before any forwarded message block so brackets in forwarded
    /// subjects or bodies (e.g. `[EXTERNAL]`, `[cid:…]`) are never treated as unfilled draft placeholders.
    /// Also ignores ordinary manual brackets: pure numbers (`[1]`), Markdown links (`[text](url)`), `[sic]`, and
    /// ALL-CAPS / ticket tags (`[WIP]`, `[PROJ-123]`).
    public static func ranges(in text: String) -> [Range<String.Index>] {
        let limit = text.range(of: MailForwardBuilder.separator)?.lowerBound ?? text.endIndex
        var out: [Range<String.Index>] = []
        var from = text.startIndex
        while from < limit, let r = text.range(of: pattern, options: .regularExpression, range: from..<limit) {
            from = r.upperBound
            // Markdown link `[label](url)` is not a placeholder gap.
            if r.upperBound < limit, text[r.upperBound] == "(" { continue }
            let inner = text[text.index(after: r.lowerBound)..<text.index(before: r.upperBound)]
                .trimmingCharacters(in: .whitespaces)
            guard !inner.isEmpty else { continue }
            let lower = inner.lowercased()
            // Ignore footnotes like `[1]`, editorial `[sic]`, and ALL-CAPS / ticket tags like `[WIP]`, `[PROJ-123]`.
            if inner.allSatisfy({ $0.isNumber || $0 == "," || $0 == "-" || $0 == " " }) { continue }
            if lower == "sic" || lower == "external" || lower == "wip" || lower == "tbd" { continue }
            let letters = inner.filter(\.isLetter)
            if !letters.isEmpty, letters.allSatisfy(\.isUppercase), !inner.contains(" ") { continue }
            out.append(r)
        }
        return out
    }

    /// The gaps as NSRanges (UTF-16), for the editor.
    public static func nsRanges(in text: String) -> [NSRange] { ranges(in: text).map { NSRange($0, in: text) } }

    public static func labels(in text: String) -> [String] { ranges(in: text).map { String(text[$0]) } }

    public static func count(in text: String) -> Int { ranges(in: text).count }

    /// The first gap that starts at or after `location` (UTF-16), wrapping to the first.
    public static func next(after location: Int, in text: String) -> NSRange? {
        let all = nsRanges(in: text)
        return all.first { $0.location >= location } ?? all.first
    }

    /// The last gap that ends before `location` (UTF-16), wrapping to the last.
    public static func previous(before location: Int, in text: String) -> NSRange? {
        let all = nsRanges(in: text)
        return all.last { NSMaxRange($0) < location } ?? all.last
    }

    /// "Fill time" for `[time]`.
    public static func hint(_ gap: String) -> String {
        "Fill " + gap.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).trimmingCharacters(in: .whitespaces)
    }

    /// A gap name for a detail the email does not support: `[time]`, `[day]` (a weekday, "today", "tomorrow"), `[date]`,
    /// `[amount]` or `[name]`.
    public static func kind(of detail: String) -> String {
        let lower = detail.lowercased()
        // A currency first: "£40.00" is an amount, though "40.00" alone could be a time.
        if lower.range(of: #"[£$€¥]|\b(chf|eur|usd|gbp)\b"#, options: .regularExpression) != nil { return "[amount]" }
        if lower.range(of: #"\b\d{1,2}[:h]\d{2}\b|\b\d{1,2}\s?(am|pm)\b|\b(noon|midnight)\b"#, options: .regularExpression) != nil { return "[time]" }
        if lower.range(of: #"\b\d+[.,]\d{2}\b"#, options: .regularExpression) != nil { return "[amount]" }
        if lower.range(of: #"\d"#, options: .regularExpression) == nil, !ReplyDays.mentions(in: detail).isEmpty { return "[day]" }
        if lower.range(of: #"\d"#, options: .regularExpression) != nil
            || lower.range(of: #"\b(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)\b"#, options: .regularExpression) != nil {
            return "[date]"
        }
        return "[name]"
    }

    /// `text` with each unsupported detail turned into a gap. Returns nil when a detail cannot be found in the text
    /// (the caller then drops the candidate rather than show an unchecked claim). Uses word boundaries around word
    /// characters so "May" never turns "Maybe" into "[date]be".
    public static func replacing(_ details: [String], in text: String) -> String? {
        var out = text
        for d in details.sorted(by: { $0.count > $1.count }) where !d.isEmpty {
            let escaped = NSRegularExpression.escapedPattern(for: d)
            let pre = d.first.map { $0.isLetter || $0.isNumber } == true ? #"\b"# : ""
            let post = d.last.map { $0.isLetter || $0.isNumber } == true ? #"\b"# : ""
            let pattern = pre + escaped + post
            guard out.range(of: pattern, options: .regularExpression) != nil else { return nil }
            out = out.replacingOccurrences(of: pattern, with: kind(of: d), options: .regularExpression)
        }
        return out
    }
}

// MARK: - Greeting and closing

/// The greeting and closing around a body from the model. Applied on this Mac when the reply is shown, never by the
/// model, so "Good morning" never appears at 14:00. Settings → Mail → "How you write".
public struct ReplyFrame: Codable, Sendable, Hashable {
    public static let defaultGreeting = "Hi {first},"
    public static let defaultClosing = "Best regards,"

    /// "Hi {first},": `{first}` is the writer's first name (`ReplyWriter.greetingName`: the sign-off before the From
    /// name, never the owner's own), or dropped when unknown ("Hi,").
    public var greeting: String
    public var closing: String

    public init(greeting: String = ReplyFrame.defaultGreeting, closing: String = ReplyFrame.defaultClosing) {
        self.greeting = greeting; self.closing = closing
    }

    public var isDefault: Bool { greeting == Self.defaultGreeting && closing == Self.defaultClosing }

    /// A change here is a new style revision: proposals made under the old frame are not reused.
    public var revision: String { "\(greeting)\u{1}\(closing)" }

    /// The default frame in the email's language when the reader kept the default (an English greeting on a French
    /// email reads oddly). A custom frame is the reader's and is never translated.
    public func localised(to language: String?) -> ReplyFrame {
        guard isDefault, let base = language?.split(separator: "-").first.map({ $0.lowercased() }) else { return self }
        switch base {
        case "fr": return ReplyFrame(greeting: "Bonjour {first},", closing: "Meilleures salutations,")
        case "de": return ReplyFrame(greeting: "Hallo {first},", closing: "Viele Grüße")
        case "es": return ReplyFrame(greeting: "Hola {first},", closing: "Un saludo,")
        case "it": return ReplyFrame(greeting: "Ciao {first},", closing: "Cordiali saluti,")
        default: return self
        }
    }

    /// The greeting with the first name filled in ("Hi Sam,"), or without it ("Hi,").
    public func greetingLine(firstName: String?) -> String {
        let name = firstName?.trimmingCharacters(in: .whitespaces) ?? ""
        if name.isEmpty {
            return greeting.replacingOccurrences(of: " {first}", with: "").replacingOccurrences(of: "{first}", with: "")
                .trimmingCharacters(in: .whitespaces)
        }
        return greeting.replacingOccurrences(of: "{first}", with: name)
    }

    /// Greeting, body and closing as an email; `omit` leaves the body alone (a same-day ongoing exchange).
    public func apply(body: String, firstName: String?, omit: Bool = false) -> String {
        let b = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !omit else { return b }
        let parts = [greetingLine(firstName: firstName), b, closing.trimmingCharacters(in: .whitespaces)].filter { !$0.isEmpty }
        return parts.joined(separator: "\n\n")
    }

    /// The sender's first name from their display name ("Sam Lee" → "Sam", "Lee, Sam" → "Sam"); nil for names that
    /// are not a person's (a firm, an address, initials only).
    public static func firstName(_ displayName: String) -> String? {
        var name = displayName.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
        if name.contains("@") || name.isEmpty { return nil }
        if let comma = name.firstIndex(of: ",") { name = String(name[name.index(after: comma)...]).trimmingCharacters(in: .whitespaces) }
        guard let first = name.split(separator: " ").first.map(String.init), first.count >= 2,
              first.allSatisfy({ $0.isLetter || $0 == "-" || $0 == "'" }), first.first?.isUppercase == true else { return nil }
        return first
    }

    /// Whether the frame can be left out: the last message in this conversation came today, so this is an ongoing exchange.
    public static func omits(previousMessage: Date?, now: Date, calendar: Calendar = .current) -> Bool {
        guard let previousMessage else { return false }
        return calendar.isDate(previousMessage, inSameDayAs: now)
    }

    static let greetingPattern = #"^\s*(?:(?:dear|hi|hello|hey|good (?:morning|afternoon|evening)|bonjour|bonsoir|salut|hola|buenos d[ií]as|buenas tardes|hallo|guten (?:morgen|tag|abend)|ciao|buongiorno|buonasera)(?![-\w])(?:\s+[^\n,!.?]{1,40})?[,!]?\s*|(?:morning|afternoon|evening)(?:\s+[A-Z][^\n,!.?]{0,30})?[,!]\s*)(\n|$)"#
    static let closingPattern = #"(\n|^)\s*(kind regards|best regards|warm regards|regards|best wishes|all the best|many thanks|thanks again|thank you|thanks|best|cheers|sincerely|yours sincerely|yours faithfully|cordialement|bien [àa] vous|saludos|un saludo|atentamente|viele gr[üu](ß|ss)e|mit freundlichen gr[üu](ß|ss)en|cordiali saluti)[,.!]?\s*$"#

    /// A model's text without the greeting line and closing line it may have added anyway.
    public static func strip(_ text: String) -> String {
        var t = text.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = t.range(of: greetingPattern, options: [.regularExpression, .caseInsensitive]), r.upperBound < t.endIndex {
            t = String(t[r.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let r = t.range(of: closingPattern, options: [.regularExpression, .caseInsensitive]), r.lowerBound > t.startIndex {
            t = String(t[..<r.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return t
    }
}

// MARK: - Which mail gets what

/// What the composer offers for a mail before anything is typed.
public enum ReplyOffer: Equatable, Sendable {
    /// A person waiting for an answer: answer choices (from the summary, or one model call on a choice or instruction).
    case choices
    /// A personal note that asks nothing: local `Thanks` / `Got it`, no model call.
    case quickNote
    /// Receipts, newsletters, automated mail: an empty editor.
    case none
}

public enum ReplyEligibility {
    /// Candidates come with the summary only for mail from a person (not a firm's system, not a list) in the people family.
    public static func wantsCandidates(kind: ItemKind, category: MailCategory, isService: Bool, isList: Bool) -> Bool {
        kind == .people && category == .other && !isService && !isList
    }

    /// The offer for one mail: `ask` is the summary's (reply | act | check | read | none), nil without a summary.
    public static func offer(kind: ItemKind, category: MailCategory, isService: Bool, isList: Bool, ask: String?, text: String) -> ReplyOffer {
        guard wantsCandidates(kind: kind, category: category, isService: isService, isList: isList) else { return .none }
        if ask == "reply" || asksQuestion(text) { return .choices }
        return .quickNote
    }

    /// "Let me know which day works" counts as a question, as does any question mark in what the person wrote.
    public static func asksQuestion(_ text: String) -> Bool {
        let body = text.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix(">") }.joined(separator: "\n")
        if body.contains("?") { return true }
        let lower = body.lowercased()
        return ["let me know", "can you", "could you", "would you", "please confirm", "please advise", "do you", "are you",
                "which day", "what time", "when would", "tell me", "get back to me", "your thoughts"].contains { lower.contains($0) }
    }

    /// Money, legal, health and official mail: no speculative "yes" choice.
    public static func sensitive(senderType: String?, relevance: String?, text: String) -> Bool {
        if ["money", "public_or_health"].contains(senderType ?? "") || ["money", "health"].contains(relevance ?? "") { return true }
        let lower = text.lowercased()
        return ["contract", "lawyer", "solicitor", "legal", "court", "invoice", "payment", "bank transfer", "loan", "mortgage",
                "diagnosis", "medical", "password", "tax return"].contains { lower.contains($0) }
    }
}

/// Local templates for a personal note that asks nothing. No model call.
public enum QuickReplies {
    public static let templates: [ReplyCandidate] = [
        ReplyCandidate(label: "Thanks", stance: .neutral, body: "Thanks."),
        ReplyCandidate(label: "Got it", stance: .neutral, body: "Got it, thanks."),
    ]
}

// MARK: - When a proposal may be shown

/// What a cached proposal depends on. A new message in the thread, a change of recipients (Reply all), another intent,
/// language, prompt or model version, or a new greeting/closing each make a different key.
public struct ReplyCacheKey: Hashable, Sendable {
    public var account: String
    /// The latest message in the conversation (its Message-ID): a new message is a new revision.
    public var latestMessage: String
    public var recipients: [String]
    /// The choice label, the instruction typed under Other…, or "gist:" and the gist for ⌘J.
    public var intent: String
    public var language: String
    public var promptVersion: String
    public var model: String
    public var styleRevision: String

    public init(account: String, latestMessage: String, recipients: [String], intent: String, language: String = "",
                promptVersion: String, model: String, styleRevision: String) {
        self.account = account; self.latestMessage = latestMessage
        self.recipients = recipients.map { $0.lowercased() }.sorted()
        self.intent = intent.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.language = language; self.promptVersion = promptVersion; self.model = model; self.styleRevision = styleRevision
    }
}

/// Which compose session and body revision a model call was started for. A late answer whose token no longer matches
/// (the reader typed, picked something else or closed the box) is dropped: it never appends to the reader's text.
public struct GenerationToken: Hashable, Sendable {
    public var session: String
    public var revision: Int
    public init(session: String, revision: Int) { self.session = session; self.revision = revision }
}

// MARK: - Keys in the composer

public enum ComposeKey: Equatable, Sendable {
    case tab, shiftTab, right, escape, commandReturn, commandShiftReturn, commandJ, commandS
    case digit(Int)
}

/// What the composer knows when a key arrives.
public struct ComposeKeyState: Equatable, Sendable {
    public var bodyEmpty: Bool
    public var hasGhost: Bool
    /// The whole proposal is on screen (nothing scrolled away). ⌘↩ and ⇧⌘↩ never accept text the reader has not seen.
    public var ghostFullyVisible: Bool
    public var choices: Int
    public var hasGaps: Bool
    /// The account can send (an SMTP route exists). Without it ⌘↩ saves to Drafts.
    public var canSend: Bool
    /// The mail can be archived after sending (in the inbox and not filed under a Gmail label).
    public var canArchive: Bool

    public init(bodyEmpty: Bool, hasGhost: Bool = false, ghostFullyVisible: Bool = true, choices: Int = 0, hasGaps: Bool = false,
                canSend: Bool = true, canArchive: Bool = true) {
        self.bodyEmpty = bodyEmpty; self.hasGhost = hasGhost; self.ghostFullyVisible = ghostFullyVisible; self.choices = choices
        self.hasGaps = hasGaps; self.canSend = canSend; self.canArchive = canArchive
    }
}

public enum ComposeCommand: Equatable, Sendable {
    case acceptGhost, dismissGhost, cancel, send, sendAndArchive, save, writeItOut, nextGap, previousGap
    case pickChoice(Int)
    /// The key does nothing here; the line says why.
    case explain(String)
    /// Not the composer's: the editor handles it (a digit typed as a digit, Tab moving on).
    case pass
}

public enum ComposeKeys {
    public static func route(_ key: ComposeKey, _ s: ComposeKeyState) -> ComposeCommand {
        switch key {
        case .tab:
            if s.hasGhost { return .acceptGhost }
            return s.hasGaps ? .nextGap : .pass
        case .shiftTab:
            return s.hasGaps && !s.hasGhost ? .previousGap : .pass
        case .right:
            return s.hasGhost && s.bodyEmpty ? .acceptGhost : .pass
        case .escape:
            return s.hasGhost ? .dismissGhost : .cancel
        case .commandReturn:
            // On a proposal ⌘↩ only accepts it, and only when all of it is on screen; a second ⌘↩ sends.
            if s.hasGhost {
                return s.ghostFullyVisible ? .acceptGhost : .explain("Read the whole reply first, then Tab to use it")
            }
            if s.bodyEmpty { return .explain("Write something first") }
            return s.canSend ? .send : .save
        case .commandShiftReturn:
            // Same guard as ⌘↩: never sends unaccepted proposal text.
            if s.hasGhost {
                return s.ghostFullyVisible ? .acceptGhost : .explain("Read the whole reply first, then Tab to use it")
            }
            if s.bodyEmpty { return .explain("Write something first") }
            guard s.canSend else { return .explain(SendBlocker.noRoute.message) }
            return s.canArchive ? .sendAndArchive : .explain("This mail is already out of the inbox; press ⌘↩ to send")
        case .commandJ:
            return s.bodyEmpty ? .explain("Type a few words, then ⌘J writes them out") : .writeItOut
        case .commandS:
            return s.bodyEmpty ? .explain("Write something first") : .save
        case .digit(let n):
            // Digits pick choices only while the body is empty; once there is text, 1 types 1.
            return s.bodyEmpty && n >= 1 && n <= s.choices ? .pickChoice(n) : .pass
        }
    }
}

// MARK: - Send

/// Why Send is not available yet. `nil` from `SendReadiness.check` means it may send.
public enum SendBlocker: Equatable, Sendable {
    case noRecipients
    case invalidAddress(String)
    case emptyBody
    case gaps([String])
    case noRoute

    /// Short, for the line under the buttons and the hover on Send.
    public var message: String {
        switch self {
        case .noRecipients: "Add someone to send it to"
        case .invalidAddress(let a): "Check the address \(a)"
        case .emptyBody: "Write something first"
        case .gaps(let g): g.count == 1 ? "Fill \(g[0]) first" : "Fill the \(g.count) gaps first"
        case .noRoute: "Sending isn't set up for this account; save to Drafts instead"
        }
    }
}

public enum SendReadiness {
    /// Valid recipients, a non-empty authored body, and no unresolved gaps in it. `body` is the reader's own text only: the
    /// quoted original is not part of it, so brackets there never count.
    public static func check(to: [String], cc: [String], bcc: [String], body: String, canRoute: Bool = true) -> SendBlocker? {
        guard canRoute else { return .noRoute }
        let all = to + cc + bcc
        guard !to.isEmpty else { return .noRecipients }
        if let bad = all.first(where: { !isAddress($0) }) { return .invalidAddress(bad) }
        guard !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .emptyBody }
        let gaps = ReplyGaps.labels(in: body)
        return gaps.isEmpty ? nil : .gaps(gaps)
    }

    /// A plain address: local part, one @, a dotted domain, no spaces or angle brackets.
    public static func isAddress(_ s: String) -> Bool {
        s.utf8.count <= 254 && s.wholeMatch(of: /[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/) != nil
    }
}

/// The pause before a send leaves this Mac, during which Undo puts the reply back exactly as it was.
public enum UndoSendDelay {
    /// 0 sends at once (no Undo).
    public static let choices = [0, 3, 5, 10, 20, 30]
    public static let defaultSeconds = 5

    public static func clamp(_ seconds: Int) -> Int { choices.contains(seconds) ? seconds : defaultSeconds }

    /// How a choice reads in Settings: "Send immediately" or "5 seconds".
    public static func label(_ seconds: Int) -> String { seconds == 0 ? "Send immediately" : "\(seconds) seconds" }

    public static func seconds(fromLabel label: String) -> Int? { choices.first { self.label($0) == label } }
}
