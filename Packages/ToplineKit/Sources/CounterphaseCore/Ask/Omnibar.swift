// The one bar at the top of a page (8 December 2026): typing filters or searches at once, on this Mac; Return asks
// (a question, or a request such as "add a reminder…", "write to…", "reply to…", "forward…", "remember that…").
// This file only decides, as plain rules, what Return does and what reads as a request; the routing itself stays in
// Ask (AskModel) and nothing here sends or saves.

import Foundation

public enum Omnibar {
    /// What Return does in the bar.
    public enum Enter: Equatable, Sendable {
        /// Opens the result the reader stepped to with ↑ or ↓.
        case openPicked
        /// Opens the first result (a search written with operators is never a question).
        case openFirst
        /// Hands the words to Ask.
        case ask
        case nothing
    }

    /// - Parameters:
    ///   - picked: the reader stepped to a result with ↑ or ↓ since the text last changed.
    ///   - results: how many results the text shows.
    ///   - awaiting: Ask asked something ("Which recipient did you mean…?") and waits for the answer.
    public static func enter(text: String, picked: Bool, results: Int, awaiting: Bool = false) -> Enter {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if awaiting { return t.isEmpty ? .nothing : .ask }
        if picked, results > 0 { return .openPicked }
        if t.isEmpty { return .nothing }
        if isOperatorSearch(t) { return results > 0 ? .openFirst : .nothing }
        return .ask
    }

    /// "from:sam is:held", "in:archive invoice": Mail's search operators. Such text is a search, never a question.
    public static func isOperatorSearch(_ text: String) -> Bool {
        text.range(of: #"(?:^|\s)(?:from|to|in|is|has|subject|before|after):\S"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The words ask Counterphase to do something (a reminder, an event, an email, a reply, a forward, a fact to
    /// remember), as Ask's own readers see it. A question is not a request.
    public static func isRequest(_ text: String) -> Bool {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !isOperatorSearch(q) else { return false }
        return AskMemory.teaching(q) != nil
            || AskForward.intent(q) != nil
            || AskReplyPicker.intent(q) != nil
            || AskActionValidator.directQuickAdd(q) != nil
            || AskActionValidator.directEmail(q) != nil
    }

    /// The words read as a question or a request, not as a few search words: the pill says "Ask" with more weight.
    public static func looksLikeAsk(_ text: String) -> Bool {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !isOperatorSearch(q) else { return false }
        if q.hasSuffix("?") || isRequest(q) { return true }
        let lead = #"^(?:what|whats|what['’]s|who|whom|whose|when|where|why|how|which|is|are|was|were|do|does|did|can|could|should|would|will|have|has|any|summari[sz]e|explain|tell\s+me|show\s+me|list|find\s+me|compare|draft|write)\b"#
        return q.range(of: lead, options: [.regularExpression, .caseInsensitive]) != nil
            && q.split(whereSeparator: \.isWhitespace).count >= 2
    }

    /// Every word of `text` is in `haystack` (case and accents aside). The live filter where a page has no search of
    /// its own (Agenda, Reading list).
    public static func matches(_ text: String, in haystack: String) -> Bool {
        let words = AskMemory.fold(text).split(separator: " ")
        guard !words.isEmpty else { return false }
        let hay = AskMemory.fold(haystack)
        return words.allSatisfy { hay.contains($0) }
    }
}

// MARK: - Requests about one open item

/// What "Ask about this mail" and "Ask about this item" read as a request about that item (8 December 2026), before
/// anything goes to a model. Plain rules; the shell opens the reply box, New message or the quick-add card, and
/// nothing is sent or added from here.
public enum ItemAskIntent {
    private static let lead = #"^(?:(?:please|pls|can\s+you|could\s+you|would\s+you|kindly)\s+)*"#
    private static let thing = #"(?:this|that|it|the)(?:\s+(?:one|e-?mail|mail|message|article|item|post|story|piece|link|episode|video|podcast|newsletter|page|thread))?"#

    /// "email this to Sam", "send this article to Alex saying worth a read", "share it with sam@example.test": the
    /// open item, to a person. Returned as a forward of the current item, so Ask's own recipient questions apply.
    public static func share(_ text: String) -> AskForward.Request? {
        var q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = q.range(of: lead, options: [.regularExpression, .caseInsensitive]) { q = String(q[r.upperBound...]) }
        let verb = #"^(?:e-?mail|mail|send|share|forward|fwd|fw|pass)\s+"#
        guard let v = q.range(of: verb + thing + #"(?:\s+on)?\b"#, options: [.regularExpression, .caseInsensitive]) else { return nil }
        var rest = String(q[v.upperBound...]).trimmingCharacters(in: .whitespaces)
        var note = ""
        if let r = rest.range(of: AskForward.notePattern, options: [.regularExpression, .caseInsensitive]) {
            note = String(rest[r.upperBound...])
            rest = String(rest[..<r.lowerBound])
        }
        rest = rest.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".!?,;:")))
        guard !rest.isEmpty else { return AskForward.Request(source: .current, recipient: nil, note: AskForward.cleanNote(note)) }
        guard let to = rest.range(of: #"^(?:to|with)\s+"#, options: [.regularExpression, .caseInsensitive]),
              let who = AskForward.cleanRecipient(String(rest[to.upperBound...])) else { return nil }
        return AskForward.Request(source: .current, recipient: who, note: AskForward.cleanNote(note))
    }

    /// "reply saying Tuesday works", "reply", "answer him that I'll be late": a reply to the open mail. Returns what
    /// to say (empty for a bare "reply"), or nil when the words are not a reply to this mail.
    public static func reply(_ text: String) -> String? {
        var q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = q.range(of: lead, options: [.regularExpression, .caseInsensitive]) { q = String(q[r.upperBound...]) }
        guard let v = q.range(of: #"^(?:reply|respond|answer|write\s+back)\b"#, options: [.regularExpression, .caseInsensitive]) else { return nil }
        let verb = q[v].lowercased()
        var rest = String(q[v.upperBound...]).trimmingCharacters(in: .whitespaces)
        // "to this", "to this email", "to him", "to the sender", "him", "them".
        let target = #"^(?:to\s+)?(?:"# + thing + #"|him|her|them|the\s+sender)\b[\s,:-]*"#
        let matchedTarget: Bool
        if let r = rest.range(of: target, options: [.regularExpression, .caseInsensitive]) {
            rest = String(rest[r.upperBound...])
            matchedTarget = true
        } else if rest.range(of: #"^to\s+"#, options: [.regularExpression, .caseInsensitive]) != nil {
            // "reply to Priya…" names someone: Ask's own reply picker reads it.
            return nil
        } else {
            matchedTarget = false
        }
        let sayPattern = #"^(?:saying|say|and\s+say|to\s+say|that|with|and\s+tell\s+(?:him|her|them)(?:\s+that)?|telling\s+(?:him|her|them)(?:\s+that)?)\b[\s,:-]*"#
        let matchedSay: Bool
        if let r = rest.range(of: sayPattern, options: [.regularExpression, .caseInsensitive]) {
            rest = String(rest[r.upperBound...])
            matchedSay = true
        } else {
            matchedSay = false
        }
        // "Answer in one line: is this urgent?" is a question for AI, not a reply draft.
        if verb == "answer", !matchedTarget, !matchedSay, !rest.isEmpty {
            return nil
        }
        return rest.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\"“”")))
    }

    /// "add a reminder for 18 Feb", "add to calendar on 23 Feb at 14:00", "remind me to read this Friday", "put this
    /// in my calendar": a reminder or an event from the open item.
    public static func quickAdd(_ text: String) -> Bool {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if AskActionValidator.directQuickAdd(q) != nil { return true }
        let patterns = [
            lead + #"(?:add|put|save)\s+"# + thing + #"\s+(?:to|in|on)\s+(?:my\s+|the\s+)?(?:calendar|agenda|diary|reminders|to-?do(?:\s+list)?s?)\b"#,
            lead + #"(?:make|create|turn)\s+"# + thing + #"\s+(?:into\s+)?(?:a\s+|an\s+)?(?:reminder|task|event|to-?do)\b"#,
            lead + #"(?:make|create|add)\s+(?:a\s+|an\s+)?(?:reminder|task|event)\s+(?:from|for|about|out\s+of)\s+"# + thing + #"\b"#,
            lead + #"(?:add|put)\s+(?:(?:to|in|on)\s+)?(?:my\s+|the\s+)?(?:calendar|agenda|diary)\b"#,
        ]
        return patterns.contains { q.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }
    }

    /// The words are a request the open item's Ask handles itself (the rest is a question for the model). A forward
    /// or "email this to…" is read first, by `AskForward.intent` and `share`.
    public static func isAction(_ text: String, mail: Bool) -> Bool {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return false }
        if quickAdd(q) || AskMemory.teaching(q) != nil || AskActionValidator.directEmail(q) != nil { return true }
        if mail, reply(q) != nil { return true }
        return AskReplyPicker.intent(q) != nil
    }
}

/// The open item as an email to someone: its title as the subject; a few words of the reader's, the title, the short
/// gist and the link as the text. Built on this Mac; nothing is sent until the reader presses Send.
public struct AskShareItem: Equatable, Sendable, Hashable {
    public var title: String
    public var gist: String
    public var link: String
    /// Where it is from ("The Verge"), for the line under the title.
    public var source: String

    public init(title: String, gist: String = "", link: String = "", source: String = "") {
        self.title = title; self.gist = gist; self.link = link; self.source = source
    }

    public var subject: String { AskActionText.line(title, max: 160) }

    public func body(note: String = "") -> String {
        var parts: [String] = []
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { parts.append(words) }
        var head = AskActionText.line(title, max: 200)
        let from = AskActionText.line(source, max: 80)
        if !from.isEmpty, from.caseInsensitiveCompare(head) != .orderedSame { head += "\n" + from }
        parts.append(head)
        let short = Self.short(gist)
        if !short.isEmpty { parts.append(short) }
        let url = link.trimmingCharacters(in: .whitespacesAndNewlines)
        if url.hasPrefix("https://") || url.hasPrefix("http://") { parts.append(url) }
        return parts.joined(separator: "\n\n")
    }

    /// The gist on one or two lines: its first 360 characters, ended at a word.
    static func short(_ gist: String) -> String {
        let flat = gist.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }.joined(separator: " ")
        guard flat.count > 360 else { return flat }
        let cut = flat.prefix(360)
        let end = cut.lastIndex(of: " ") ?? cut.endIndex
        return String(cut[..<end]) + "…"
    }
}

/// The open item behind a reminder or an event asked for in its Ask: it gives the card a title when the words name
/// none ("add a reminder for 18 Feb"), stands in for "this" ("remind me to read this Friday") and writes the source
/// line into the notes. Applied on this Mac after the request is read; the item's text is not sent for it.
public struct QuickAddItemContext: Equatable, Sendable, Hashable {
    public var title: String
    public var source: String
    public var link: String

    public init(title: String, source: String = "", link: String = "") {
        self.title = title; self.source = source; self.link = link
    }

    /// Words that only say "make a reminder or an event": a title made of nothing else names nothing.
    static let filler: Set<String> = ["add", "create", "set", "make", "new", "schedule", "put", "book", "save", "a", "an", "the", "calendar",
                                      "agenda", "diary", "reminder", "reminders", "task", "event", "meeting", "appointment", "to", "in",
                                      "on", "my", "for", "at", "about", "from", "me", "remind", "please", "this", "that", "it", "into",
                                      "read", "later", "follow", "up", "untitled", "one", "email", "e-mail", "mail", "message",
                                      "article", "item", "post", "story", "link", "episode", "video", "podcast", "newsletter", "thread"]
    static let pronoun = #"\b(?:this|that)(?:\s+(?:one|e-?mail|mail|message|article|item|post|story|piece|link|episode|video|podcast|newsletter|page|thread))?\b|\bit$"#

    public func apply(_ intent: QuickAddIntent) -> QuickAddIntent {
        var r = intent
        r.title = title(for: intent.title)
        return r
    }

    /// "Read this" → "Read: <the item's title>"; "" or "Reminder" → the item's title; anything else stays.
    public func title(for typed: String) -> String {
        let own = AskActionText.line(title, max: 120)
        guard !own.isEmpty else { return typed }
        var t = typed.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".!?,;:")))
        if let r = t.range(of: #"^remind\s+me\s+(?:to\s+|about\s+|of\s+)?"#, options: [.regularExpression, .caseInsensitive]) {
            t = String(t[r.upperBound...])
        }
        func names(_ s: String) -> Bool {
            let words = s.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "-" }).map(String.init)
            return words.contains { !Self.filler.contains($0) }
        }
        // "read this", "read later", "reminder", "add to calendar": the item itself is what it is about.
        if !names(t) {
            let verb = t.range(of: #"^(?:read|follow\s+up)\b"#, options: [.regularExpression, .caseInsensitive]).map { String(t[$0]) }
            return verb.map { $0.prefix(1).uppercased() + $0.dropFirst() + ": " + own } ?? own
        }
        guard let r = t.range(of: Self.pronoun, options: [.regularExpression, .caseInsensitive]) else { return typed }
        var rest = (String(t[..<r.lowerBound]) + String(t[r.upperBound...]))
            .replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".!?,;:-")))
        if let tail = rest.range(of: #"\s+(?:about|for|from|on|to|of)$"#, options: [.regularExpression, .caseInsensitive]) {
            rest = String(rest[..<tail.lowerBound])
        }
        if !names(rest) { return own }
        return rest.prefix(1).uppercased() + rest.dropFirst() + ": " + own
    }

    /// "From “Title”, The Verge" and the link on its own line.
    public var notes: String {
        let own = AskActionText.line(title, max: 120), from = AskActionText.line(source, max: 60)
        var line = own.isEmpty ? "" : "From \u{201C}\(own)\u{201D}" + (from.isEmpty ? "" : ", \(from)")
        let url = link.trimmingCharacters(in: .whitespacesAndNewlines)
        if url.hasPrefix("https://") || url.hasPrefix("http://") { line += (line.isEmpty ? "" : "\n") + url }
        return line
    }
}
