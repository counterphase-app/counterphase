// The brain-dump gate (9 December 2026; docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md §3): a plain,
// local reading of the words in a bar that decides whether they are several events and reminders said at once ("dentist
// Thursday at 3, lunch with Sam on Friday at 12:30, remind me to renew the parking permit"). Only a dump makes the one
// parse call (CounterphaseModels/AgendaTextExtractor.swift); a question, a search and a single reminder keep the fast
// routes they have today. Pure: no model, no store, well under a millisecond.

import Foundation

public enum OmnibarDumpGate {
    /// What the dump holds. Slice 1 reads events and reminders only; mail commands come in slice 2.
    public enum Kind: Equatable, Sendable {
        /// Two or more events or reminders: the review sheet reads them.
        case agenda
    }

    /// The words sent for a dump are cut here.
    public static let maxChars = 2000
    /// The fewest clauses that make a dump.
    public static let minClauses = 2

    /// The dump the words hold, or nil when they take today's route (a question, a search, one request).
    public static func read(_ text: String) -> Kind? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count >= 12, !Omnibar.isOperatorSearch(t) else { return nil }
        // One line that asks something ("what's on Thursday and Friday?") is a question, never a dump.
        if !t.contains(where: \.isNewline), isQuestion(t) { return nil }
        let agenda = clauses(t).filter(isAgendaClause).count
        if agenda >= minClauses { return .agenda }
        // Structural fallback (language- and verb-agnostic): a non-question with 2+ distinct clock times
        // (e.g. "9 am ... 10 am", "14:00 ... 16:30") is a multi-item schedule dump regardless of verbs or shorthand.
        return clockTimeCount(t) >= 2 ? .agenda : nil
    }

    private static func clockTimeCount(_ text: String) -> Int {
        guard let re = try? NSRegularExpression(pattern: #"\b(?:\d{1,2}[:.]\d{2}|\d{1,2}\s*(?:am|pm)|at\s+\d{1,2})\b"#,
                                                options: .caseInsensitive) else { return 0 }
        return re.numberOfMatches(in: text, range: NSRange(text.startIndex..., in: text))
    }

    public static func isDump(_ text: String) -> Bool { read(text) != nil }

    /// The text split where one item ends and the next starts: line breaks, semicolons, sentence ends, commas, "and
    /// then", "also", and a plain "and" before a new action. Empty pieces are dropped.
    public static func clauses(_ text: String) -> [String] {
        var t = text
        // List markers at the start of a line ("- ", "• ", "1. ") are not words.
        t = t.replacingOccurrences(of: #"(?m)^\s*(?:[-•*]|\d{1,2}[.)])\s+"#, with: "", options: .regularExpression)
        let breaks = [
            #"\r?\n"#,
            #";"#,
            #"(?<=[.!?])\s+(?=[A-Za-z])"#,
            #",\s*(?:and\s+)?(?:then\s+|also\s+)?"#,
            #"\s+and\s+then\s+"#,
            #"\s+(?:and\s+)?also\s+"#,
            #"\s+then\s+"#,
            #"\s+and\s+(?="# + actionWords + #")"#,
        ]
        let marker = "\u{1F}"
        for b in breaks {
            t = t.replacingOccurrences(of: b, with: marker, options: [.regularExpression, .caseInsensitive])
        }
        return t.components(separatedBy: marker)
            .map { $0.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".,;:!-–—"))) }
            .filter { !$0.isEmpty }
    }

    /// The clause reads like one event or reminder: it starts like an action ("remind me to…", "lunch with…", "book…")
    /// or it names a day or a time and has more than a bare date in it.
    static func isAgendaClause(_ clause: String) -> Bool {
        let c = clause.trimmingCharacters(in: .whitespaces)
        let words = c.split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty, !isQuestion(c) else { return false }
        if c.range(of: "^" + lead + actionWords + #"\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }
        return words.count >= 2 && hasWhen(c)
    }

    /// A day or a clock time: "Thursday", "tomorrow", "at 3", "12:30", "3pm", "14 Dec", "next week".
    static func hasWhen(_ text: String) -> Bool {
        text.range(of: when, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func isQuestion(_ text: String) -> Bool {
        if text.hasSuffix("?") { return true }
        let q = #"^(?:what|whats|what['’]s|who|whom|whose|when|where|why|how|which|is|are|was|were|do|does|did|can|could|should|would|will|have|has|any|summari[sz]e|explain|tell\s+me|show\s+me|find\s+me|compare)\b"#
        return text.range(of: q, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private static let lead = #"(?:(?:please|pls|oh|and|also|then|i|we)\s+)*(?:(?:need|have|want|must)\s+(?:to\s+)?|(?:don['’]?t|do\s+not)\s+forget\s+(?:to\s+)?)?"#

    /// Words that start an event or a reminder.
    static let actionWords = #"(?:remind\s+me|reminder|add|book|schedule|put|set\s+up|arrange|plan|call|ring|phone|buy|get|pay|send|email|e-mail|text|message|reply|pick\s+up|drop\s+off|collect|renew|cancel|order|return|post|fix|clean|finish|submit|check|work(?:\s+on)?|publish|ship|deploy|build|write|draft|review|prep|prepare|update|test|pack|take|bring|edit|record|upload|meet|meeting|lunch|dinner|breakfast|brunch|drinks|coffee|dentist|doctor|doctor['’]s|gp|vet|gym|run|swim|yoga|appointment|haircut|flight|fly|train|party|class|lesson|interview|visit|workshop|webinar|standup|stand-up|sync|catch\s+up|catch-up|todo|to-do|task)"#

    private static let when = #"\b(?:today|tonight|tomorrow|tmrw|tmr|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|weekend|next\s+week|this\s+week|noon|midday|midnight|morning|afternoon|evening|in\s+the\s+af|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*|\d{1,2}[:.]\d{2}|\d{1,2}\s*(?:am|pm)|at\s+\d{1,2}\b|at\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|\d{1,2}/\d{1,2}|in\s+\d+\s+(?:days?|weeks?))\b"#
}

extension Omnibar {
    /// A typed text longer than this many words no longer filters the page (short keyword lookups are 1–4 words;
    /// longer phrases are almost always questions or commands, and operator searches always filter regardless).
    public static let filterWordLimit = 4

    /// Leading action verbs that mean "do something" rather than "filter the list for this word".
    private static let actionLead = #"^(?:(?:please|pls|kindly)\s+)*(?:archive|arc|save|track|read\s+later|remind|reply|forward|fwd|write|e-?mail|delete|trash|unsubscribe|file\s+away|clear\s+out|follow\s+up)\b"#

    /// Whether the words filter the page as they are typed. False once they read as a question, an action command,
    /// a line break, more than four words, or a dump, so typing "what is…", "archive this" or "dentist Thursday at
    /// three…" never blanks the list while you type. A search written with operators (`from:`, `in:`) always filters.
    public static func filters(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty || isOperatorSearch(t) { return true }
        if text.contains(where: \.isNewline) { return false }
        let words = t.split(whereSeparator: \.isWhitespace)
        if words.count > filterWordLimit { return false }
        if looksLikeAsk(t) || isRequest(t) || OmnibarActionCatalog.gate(t) || OmnibarDumpGate.read(t) != nil {
            return false
        }
        if words.count >= 2, t.range(of: actionLead, options: [.regularExpression, .caseInsensitive]) != nil {
            return false
        }
        return true
    }

    /// The dump the words hold (OmnibarDumpGate), for the pill's "Review ↩" and Ask's route.
    public static func dump(_ text: String) -> OmnibarDumpGate.Kind? { OmnibarDumpGate.read(text) }
}

// MARK: - Without a model

/// No model set up: the dump is split into clauses and each is read by Quick Add's no-model reader. The review sheet
/// says so, and asks the reader to check the dates.
public enum AgendaTextFallback {
    public static func read(_ text: String, now: Date, calendar: Calendar,
                            settings: QuickAddSettings = QuickAddSettings()) -> AgendaExtraction {
        var events: [ExtractedEvent] = [], reminders: [ExtractedReminder] = []
        let zone = calendar.timeZone.identifier
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(OmnibarDumpGate.maxChars))
        for clause in OmnibarDumpGate.clauses(words).prefix(AgendaExtraction.cap) where OmnibarDumpGate.isAgendaClause(clause) {
            guard let intent = QuickAddFallback.intent(clause, now: now, calendar: calendar), !intent.title.isEmpty else { continue }
            let date = intent.day.map { String(format: "%04d-%02d-%02d", $0.year, $0.month, $0.day) }
            let clock = intent.time ?? intent.moment.map(settings.time(for:))
            let time = clock.map { String(format: "%02d:%02d", $0.hour, $0.minute) }
            if intent.kind == .event, let date {
                events.append(ExtractedEvent(title: intent.title, date: date, startTime: time, allDay: time == nil, timeZone: zone,
                                             location: intent.place))
            } else {
                reminders.append(ExtractedReminder(title: intent.title, dueDate: date, dueTime: date == nil ? nil : time))
            }
        }
        return AgendaExtraction(events: events, reminders: reminders)
    }
}
