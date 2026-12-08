// "Forward this to Sam" in Ask (8 December 2026). Reads a forward request typed into Ask (the Brief's, Mail's, or
// Ask about this mail) into three parts: which email, who to, and an optional note. Pure and local: no model reads
// the request. The shell then finds the email (Matters now first, a numbered pick when several match), resolves the
// person the way "write an email to…" does (remembered aliases, Contacts, mail history), and opens New message with
// the forward filled in. Nothing is sent from Ask.
//
//   "forward this to Sam"                              → this email, Sam
//   "forward to Sam"                                   → this email, Sam
//   "forward this email to Sam saying please review"   → this email, Sam, "Please review"
//   "forward the invoice email to Priya saying pay it" → an email about "invoice", Priya, "Pay it"
//   "forward Sam's email to Alex"                      → an email from Sam, Alex
//   "forward the email from Sam to Alex"               → an email from Sam, Alex

import Foundation

public enum AskForward {
    /// Which email the request means.
    public enum Source: Equatable, Sendable, Hashable {
        /// The email open in the reader, or the one the previous answer was about.
        case current
        /// An email from this person ("Sam's email", "the email from Sam").
        case from(String)
        /// An email about these words ("the invoice email", "the email about the trip").
        case about(String)
    }

    public struct Request: Equatable, Sendable, Hashable {
        public var source: Source
        /// The person as typed ("Sam", "mum", "sam@example.test"); nil when the request names nobody yet.
        public var recipient: String?
        /// The few words to put above the forwarded message; empty for none.
        public var note: String

        public init(source: Source, recipient: String?, note: String = "") {
            self.source = source; self.recipient = recipient; self.note = note
        }
    }

    /// Words that end the recipient and start the note: "… to Sam saying please review".
    static let notePattern = #"(?:\s*(?:[,;:]\s*|\s+)(?:saying|and\s+say|and\s+tell\s+(?:them|him|her)|to\s+say|with\s+(?:a\s+|the\s+)?(?:note|message)(?:\s+saying)?|adding|and\s+add|telling\s+(?:them|him|her))\b\s*[:,]?\s*|\s*:\s+)"#

    /// The request in `text`, or nil when it is not a forward request (questions about forwarded mail stay questions).
    public static func intent(_ text: String) -> Request? {
        var q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // Politeness in front: "please", "can you", "could you".
        if let r = q.range(of: #"^(?:(?:please|pls|can\s+you|could\s+you|would\s+you|kindly)\s+)+"#,
                           options: [.regularExpression, .caseInsensitive]) {
            q = String(q[r.upperBound...])
        }
        guard let verb = q.range(of: #"^(?:forward|fwd|fw)\b"#, options: [.regularExpression, .caseInsensitive]) else { return nil }
        var rest = String(q[verb.upperBound...]).trimmingCharacters(in: .whitespaces)
        // "forward" alone: this email, to someone Ask then asks for.
        guard !rest.isEmpty else { return Request(source: .current, recipient: nil) }

        // The note: everything after "saying", "and tell them", "with a note"…
        var note = ""
        if let r = rest.range(of: notePattern, options: [.regularExpression, .caseInsensitive]) {
            note = String(rest[r.upperBound...])
            rest = String(rest[..<r.lowerBound])
        }
        rest = rest.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".!?,;:")))

        // "forward to Sam", or the last " to " ("forward the email about the trip to Paris to Sam").
        var what = rest
        var who: String?
        if let r = rest.range(of: #"^to\s+"#, options: [.regularExpression, .caseInsensitive]) {
            what = ""
            who = String(rest[r.upperBound...])
        } else if let r = rest.ranges(of: try! Regex(#"\s+to\s+"#).ignoresCase()).last {
            what = String(rest[..<r.lowerBound])
            who = String(rest[r.upperBound...])
        }
        let recipient = who.flatMap(cleanRecipient)
        if who != nil, recipient == nil { return nil }
        guard let source = source(what) else { return nil }
        // Without a person, only "forward this" or "forward the … email" is a request; "forward guidance on rates" is
        // a question and goes to Ask as usual.
        if recipient == nil, source != .current,
           what.range(of: #"\b(?:e-?mail|mail|message)s?\b"#, options: [.regularExpression, .caseInsensitive]) == nil {
            return nil
        }
        return Request(source: source, recipient: recipient, note: cleanNote(note))
    }

    /// "this", "it", "this email" → the current email; "Sam's email" → from Sam; "the invoice email" → about invoice.
    static func source(_ raw: String) -> Source? {
        let w = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = w.lowercased()
        let noun = #"(?:e-?mail|mail|message|note|one)"#
        let current: Set<String> = ["", "this", "it", "that", "this one", "that one", "this email", "this e-mail", "this mail",
                                    "this message", "that email", "that mail", "that message", "the email", "the mail",
                                    "the message", "this on", "it on", "this thread", "the thread", "this conversation"]
        if current.contains(lower) { return .current }
        // "Sam's (last) email", "Sam’s message".
        if let m = w.firstMatch(of: try! Regex(#"^(?:the\s+)?(.+?)['’]s?\s+(?:(?:last|latest|recent|new|newest)\s+)?"# + noun + #"$"#).ignoresCase()),
           let name = m.output[1].substring {
            let n = String(name).trimmingCharacters(in: .whitespaces)
            return n.isEmpty ? nil : .from(n)
        }
        // "the (last) email from Sam".
        if let m = w.firstMatch(of: try! Regex(#"^(?:the\s+|an?\s+)?(?:(?:last|latest|recent|new|newest)\s+)?"# + noun + #"\s+from\s+(.+)$"#).ignoresCase()),
           let name = m.output[1].substring {
            let n = String(name).trimmingCharacters(in: .whitespaces)
            return n.isEmpty ? nil : .from(n)
        }
        // "the email about the trip", "the email on the invoice", "the email re invoice".
        if let m = w.firstMatch(of: try! Regex(#"^(?:the\s+|an?\s+)?(?:(?:last|latest|recent|new|newest)\s+)?"# + noun + #"\s+(?:about|on|re|regarding|with|titled|called)\s+(.+)$"#).ignoresCase()),
           let topic = m.output[1].substring {
            return about(String(topic))
        }
        // "the invoice email", "the latest invoice".
        var topic = w
        if let r = topic.range(of: #"^(?:the|an?|my|our)\s+"#, options: [.regularExpression, .caseInsensitive]) {
            topic = String(topic[r.upperBound...])
        }
        if let r = topic.range(of: #"^(?:last|latest|recent|new|newest)\s+"#, options: [.regularExpression, .caseInsensitive]) {
            topic = String(topic[r.upperBound...])
        }
        if let r = topic.range(of: #"\s+"# + noun + #"$"#, options: [.regularExpression, .caseInsensitive]) {
            topic = String(topic[..<r.lowerBound])
        }
        return about(topic)
    }

    static func about(_ raw: String) -> Source? {
        let t = raw.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "\"'‘’“”")))
        guard !t.isEmpty, t.count <= 80, t.split(separator: " ").count <= 8 else { return nil }
        return .about(t)
    }

    /// "Sam", "mum", "sam@example.test"; never a pronoun or a whole sentence.
    public static func cleanRecipient(_ raw: String) -> String? {
        var who = raw.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".!?,;:")))
        if let r = who.range(of: #"\s+(?:please|as\s+well|too|now|for\s+me)$"#, options: [.regularExpression, .caseInsensitive]) {
            who = String(who[..<r.lowerBound])
        }
        who = who.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "\"'‘’“”")))
        let folded = who.lowercased()
        let pronouns: Set<String> = ["him", "her", "them", "me", "myself", "us", "someone", "somebody", "it"]
        guard !who.isEmpty, who.count <= 80, !pronouns.contains(folded), folded.split(separator: " ").count <= 5 else { return nil }
        return who
    }

    /// The note as the reader wrote it, with a capital first letter and no wrapping quotes.
    static func cleanNote(_ raw: String) -> String {
        var n = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        n = n.trimmingCharacters(in: CharacterSet(charactersIn: "\"“”"))
        n = n.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = n.first else { return "" }
        return first.uppercased() + n.dropFirst()
    }

    // MARK: Questions

    /// "Which email do you want to forward to Sam? 1. ‘Invoice 42’ (3 Dec) · 2. …"
    public static func whichEmail(to person: String?, _ c: [AskReplyPicker.Candidate], calendar: Calendar = .current) -> String {
        let to = person.map { " to " + $0 } ?? ""
        return "Which email do you want to forward" + to + "? " + AskReplyPicker.listing(c, calendar: calendar)
    }
}
