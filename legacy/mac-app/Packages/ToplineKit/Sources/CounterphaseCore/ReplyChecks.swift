// Checks on proposed replies (2 December 2026, from Marc's synthetic test: "Could we have a quick call tomorrow about
// the move? What time works for you? — Chris", sent on a Wednesday, got "Friday works for me. What time suits your
// schedule?"). Two faults: an invented day, and a question answered with a question.
//
// - `ReplyDays`: a weekday or relative day ("tomorrow") in a reply must be named in the email or the reader's own words,
//   or follow from the date the email was sent ("tomorrow" on a Wednesday is Thursday). The date line the app adds to the
//   prompt does not count: it names the day the mail was sent, not a day anyone proposed.
// - `ReplyAnswering`: an email that asks "what time works?" gets an answer with a [time] gap, not a question back.
//
// Pure: nothing here calls a model.

import Foundation

public enum ReplyDays {
    /// Calendar weekday numbers (1 = Sunday) by name.
    static let weekdays: [(Int, [String])] = [
        (1, ["sunday", "sun"]), (2, ["monday", "mon"]), (3, ["tuesday", "tue", "tues"]), (4, ["wednesday", "wed"]),
        (5, ["thursday", "thu", "thur", "thurs"]), (6, ["friday", "fri"]), (7, ["saturday", "sat"]),
    ]
    static let names = weekdays.flatMap { day in day.1.map { ($0, day.0) } }
    static let weekdayByName = Dictionary(names, uniquingKeysWith: { a, _ in a })
    /// Days said relative to now. "tonight" and "this evening" are today.
    static let relative: [String: Int] = ["today": 0, "tonight": 0, "this evening": 0, "this afternoon": 0, "this morning": 0,
                                          "tomorrow": 1]
    /// Other day words a reply must not introduce on its own.
    static let spans = ["this weekend", "the weekend", "next week", "this week", "next month", "weekend"]

    /// One day word found in a text, as written.
    public struct Mention: Hashable, Sendable {
        public var text: String
        /// The weekday it names, when it names one (not for "next week").
        public var weekday: Int?
        /// Days after the sent date, for "today" (0) and "tomorrow" (1).
        public var offset: Int?
        public var key: String
    }

    static let pattern: String = {
        let words = (names.map(\.0) + relative.keys + spans).sorted { $0.count > $1.count }
        return #"\b("# + words.map { NSRegularExpression.escapedPattern(for: $0).replacingOccurrences(of: " ", with: #"\s+"#) }
            .joined(separator: "|") + #")\b\.?"#
    }()

    /// The day words in `text`. Short weekday names count only when capitalised ("Fri", not "sat down").
    public static func mentions(in text: String) -> [Mention] {
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return [] }
        var out: [Mention] = []
        for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let r = Range(m.range(at: 1), in: text) else { continue }
            let raw = String(text[r])
            let key = raw.lowercased().replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            if let day = weekdayByName[key] {
                let full = weekdays.first { $0.0 == day }?.1.first == key
                if !full, raw.first?.isUppercase != true { continue }
                out.append(Mention(text: raw, weekday: day, offset: nil, key: key))
            } else if let offset = relative[key] {
                out.append(Mention(text: raw, weekday: nil, offset: offset, key: key))
            } else {
                out.append(Mention(text: raw, weekday: nil, offset: nil, key: key == "the weekend" ? "this weekend" : key))
            }
        }
        return out
    }

    static func weekday(_ sent: Date, plus days: Int, calendar: Calendar) -> Int? {
        calendar.date(byAdding: .day, value: days, to: sent).map { calendar.component(.weekday, from: $0) }
    }

    /// The day words in `reply` that `sources` (the email and the reader's own words) do not support: a weekday that is
    /// neither named nor the day "today"/"tomorrow" in the email falls on, a "tomorrow" the email does not say or name the
    /// day of, a "next week" the email does not mention.
    public static func unsupported(in reply: String, sources: [String], sent: Date?, calendar: Calendar = .current) -> [String] {
        let source = sources.flatMap { mentions(in: $0) }
        var weekdaysNamed = Set(source.compactMap(\.weekday))
        let keys = Set(source.map(\.key))
        let offsets = Set(source.compactMap(\.offset))
        if let sent { for o in offsets { if let d = weekday(sent, plus: o, calendar: calendar) { weekdaysNamed.insert(d) } } }
        var bad: [String] = []
        for m in mentions(in: reply) {
            let ok: Bool
            if let day = m.weekday {
                ok = weekdaysNamed.contains(day)
            } else if let o = m.offset {
                // "tomorrow" when the email says tomorrow, or names the weekday tomorrow falls on.
                ok = offsets.contains(o) || (sent.flatMap { weekday($0, plus: o, calendar: calendar) }.map(weekdaysNamed.contains) ?? false)
            } else {
                ok = keys.contains(m.key)
            }
            if !ok, !bad.contains(m.text) { bad.append(m.text) }
        }
        return bad
    }

    /// The weekdays the email's "today" and "tomorrow" fall on ("thursday" for "tomorrow" on a Wednesday), for the fact
    /// check, which otherwise knows only the weekdays the email names.
    public static func resolved(sources: [String], sent: Date?, calendar: Calendar = .current) -> [String] {
        guard let sent else { return [] }
        let offsets = Set(sources.flatMap { mentions(in: $0) }.compactMap(\.offset)).sorted()
        return offsets.compactMap { o in weekday(sent, plus: o, calendar: calendar).flatMap { d in weekdays.first { $0.0 == d }?.1.first } }
    }

    /// `text` with each unsupported day turned into a `[day]` gap.
    public static func gapped(_ text: String, unsupported: [String]) -> String {
        var out = text
        for d in unsupported.sorted(by: { $0.count > $1.count }) {
            out = out.replacingOccurrences(of: #"\b"# + NSRegularExpression.escapedPattern(for: d) + #"\b"#, with: "[day]",
                                           options: .regularExpression)
        }
        return out
    }
}

public enum ReplyAnswering {
    /// Open questions about when: the reader is being asked to name a time, not to pick from a list.
    static let timeQuestions = [#"what time (works|suits|is good|is best|would work|would suit|are you free|is convenient)"#,
                                #"when (works|suits|are you free|would work|would suit|is good|is best|is convenient)"#,
                                #"what time\b[^.?!\n]{0,30}\?"#, #"which time\b[^.?!\n]{0,30}\?"#,
                                #"let me know (a|what) time"#, #"suggest a time"#, #"when can (we|you)\b[^.?!\n]{0,40}\?"#]

    /// The latest message asks the reader to name a time ("What time works for you?") and offers no times to pick from.
    public static func asksForTime(_ text: String) -> Bool {
        let latest = WriterName.latestMessage(text).lowercased()
        guard timeQuestions.contains(where: { latest.range(of: $0, options: .regularExpression) != nil }) else { return false }
        // "10:00 or 14:00?" offers choices; the model may then ask which, or pick one.
        let offersTimes = latest.range(of: #"\b\d{1,2}([:.]\d{2})?\s?(am|pm)?\s+or\s+\d{1,2}([:.]\d{2})?\s?(am|pm)?\b"#,
                                       options: .regularExpression) != nil
        return !offersTimes
    }

    /// A reply that asks something back instead of answering.
    public static func asksBack(_ c: ReplyCandidate) -> Bool { c.body.contains("?") }

    /// A reply that answers when: it names a time or leaves a [time] gap for one.
    public static func answersTime(_ c: ReplyCandidate) -> Bool {
        ReplyGaps.labels(in: c.body).contains("[time]")
            || c.body.range(of: #"\b\d{1,2}([:.]\d{2})\s?(am|pm)?\b|\b\d{1,2}\s?(am|pm)\b|\bnoon\b"#,
                            options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The local answer with a [time] gap: "Tomorrow works. I'm free at [time]." The day is the one the email named
    /// ("tomorrow", "today", or its only weekday); otherwise no day is said.
    public static func timeGapCandidate(for text: String) -> ReplyCandidate {
        let mentions = ReplyDays.mentions(in: WriterName.latestMessage(text))
        var day: String?
        if mentions.contains(where: { $0.key == "tomorrow" }) { day = "Tomorrow" }
        else if mentions.contains(where: { $0.offset == 0 }) { day = "Today" }
        else {
            let named = Set(mentions.compactMap(\.weekday))
            if named.count == 1, let d = named.first, let name = ReplyDays.weekdays.first(where: { $0.0 == d })?.1.first {
                day = name.prefix(1).uppercased() + name.dropFirst()
            }
        }
        if let day { return ReplyCandidate(label: "\(day) works", stance: .accept, body: "\(day) works. I'm free at [time].") }
        return ReplyCandidate(label: "Suggest a time", stance: .accept, body: "I'm free at [time].")
    }

    /// For mail asking the reader to name a time, with no answer from the reader yet: candidates that only ask back are
    /// dropped, and when none names a time, the local [time] answer comes first.
    public static func preferringAnswers(_ list: [ReplyCandidate], text: String) -> [ReplyCandidate] {
        guard asksForTime(text) else { return list }
        var kept = list.filter { !asksBack($0) || answersTime($0) }
        if !kept.contains(where: answersTime) { kept.insert(timeGapCandidate(for: text), at: 0) }
        return kept
    }
}
