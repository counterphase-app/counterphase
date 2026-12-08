// One field, three outcomes (plan §3.5, UX spec §2.3): what Return will do with a line typed into the orb's field,
// guessed by rules with no model, and the Quick Add draft for the Add outcome. Adding is done on the phone with EventKit,
// so it works offline and with the Mac asleep. The date reading is Counterphase's own local reader (QuickAddFallback).

import Foundation
import CounterphaseCore

public enum AskOutcome: String, Sendable, CaseIterable, Equatable {
    /// A question for the Mac's Ask engine.
    case ask
    /// An event or reminder, added on the phone.
    case add
    /// A job for an agent, sent to the Mac.
    case send

    /// Tapping the capsule cycles the guess when it is wrong.
    public var next: AskOutcome {
        switch self {
        case .ask: .add
        case .add: .send
        case .send: .ask
        }
    }

    static let questionWords = ["what", "who", "whom", "when", "where", "why", "how", "which", "did", "does", "is",
                                "are", "was", "were", "can", "could", "should", "would", "will", "has", "have i", "summarise",
                                "summarize", "tell me"]

    /// Send when the line names an agent from the roster as the one to act ("have Hermes…", "Codex, fix…", "hand this to
    /// Hermes"); Add when it starts "remind me" or carries a day or a time and is not a question; Ask otherwise.
    public static func guess(_ text: String, agents: [String], now: Date, calendar: Calendar) -> AskOutcome {
        let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !line.isEmpty else { return .ask }
        if let agent = agent(in: line, roster: agents), !agent.isEmpty { return .send }
        let lower = line.lowercased()
        if lower.hasPrefix("remind me") || lower.hasPrefix("add ") { return .add }
        let question = line.hasSuffix("?") || questionWords.contains { lower == $0 || lower.hasPrefix($0 + " ") }
        if question { return .ask }
        if let intent = QuickAddFallback.intent(line, now: now, calendar: calendar),
           intent.day != nil || intent.time != nil || intent.moment != nil {
            return .add
        }
        return .ask
    }

    /// The roster name the line hands work to, if any.
    public static func agent(in line: String, roster: [String]) -> String? {
        for name in roster where !name.isEmpty {
            let n = NSRegularExpression.escapedPattern(for: name)
            let patterns = [
                #"^(have|ask|tell|get|let)\s+"# + n + #"\b"#,
                #"^"# + n + #"\s*[,:]"#,
                #"\b(send|hand|give|pass)\b.*\bto\s+"# + n + #"\b"#,
            ]
            if patterns.contains(where: { line.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }) {
                return name
            }
        }
        return nil
    }
}

/// What Add will write: an event with its start and end (or all day), or a reminder with its due date.
public struct PhoneAdd: Sendable, Equatable {
    public var kind: QuickAddKind
    public var title: String
    /// Events: the start. Reminders: the due moment (the day at 09:00 when only a day was given; `timed` is false).
    public var start: Date
    public var end: Date
    public var allDay: Bool
    /// False when only a day was given.
    public var timed: Bool

    public init(kind: QuickAddKind, title: String, start: Date, end: Date, allDay: Bool, timed: Bool) {
        self.kind = kind; self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.timed = timed
    }

    /// Reads a line with Counterphase's local reader. A time with no day is today, or tomorrow once it has passed; an
    /// event with no time is all day; a moment ("tomorrow morning") uses the Mac's default times.
    public static func read(_ text: String, now: Date, calendar: Calendar, settings: QuickAddSettings = QuickAddSettings()) -> PhoneAdd? {
        guard var intent = QuickAddFallback.intent(text, now: now, calendar: calendar) else { return nil }
        if text.lowercased().hasPrefix("add ") {
            intent.title = intent.title.replacingOccurrences(of: #"^(?i)add\s+"#, with: "", options: .regularExpression)
        }
        let title = intent.title.prefix(1).uppercased() + intent.title.dropFirst()
        guard !title.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let today = TaskDay(now, calendar: calendar)
        let time = intent.time ?? intent.moment.map { settings.time(for: $0) }
        var day = intent.day ?? today
        if intent.day == nil, let time, let at = time.on(day, calendar: calendar), at <= now { day = day.adding(days: 1) }
        if let time, let start = time.on(day, calendar: calendar) {
            let minutes = intent.minutes ?? 60
            return PhoneAdd(kind: intent.kind, title: title, start: start,
                                 end: start.addingTimeInterval(TimeInterval(minutes) * 60), allDay: false, timed: true)
        }
        guard let midnight = calendar.date(from: DateComponents(year: day.year, month: day.month, day: day.day)) else { return nil }
        if intent.kind == .reminder {
            let nine = calendar.date(byAdding: .hour, value: 9, to: midnight) ?? midnight
            return PhoneAdd(kind: .reminder, title: title, start: nine, end: nine, allDay: false, timed: false)
        }
        let next = calendar.date(byAdding: .day, value: 1, to: midnight) ?? midnight.addingTimeInterval(86_400)
        return PhoneAdd(kind: .event, title: title, start: midnight, end: next, allDay: true, timed: false)
    }

    /// The capsule's words: "Add event · Fri 13:00", "Add reminder · Tomorrow", "Add event · 12 Dec, all day".
    public func capsule(now: Date, calendar: Calendar) -> String {
        let what = kind == .event ? "Add event" : "Add reminder"
        let day = Self.dayWord(start, now: now, calendar: calendar)
        if allDay { return "\(what) · \(day), all day" }
        if !timed { return "\(what) · \(day)" }
        return "\(what) · \(day) \(Self.clock(start, calendar: calendar))"
    }

    /// The Undo toast's words: "Added to Calendar" or "Added to Reminders".
    public var addedLine: String { kind == .event ? "Added to Calendar" : "Added to Reminders" }

    static func dayWord(_ date: Date, now: Date, calendar: Calendar) -> String {
        let days = TaskDay(now, calendar: calendar).days(to: TaskDay(date, calendar: calendar))
        if days == 0 { return "Today" }
        if days == 1 { return "Tomorrow" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = (2...6).contains(days) ? "EEE" : "d MMM"
        return f.string(from: date)
    }

    static func clock(_ date: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
}
