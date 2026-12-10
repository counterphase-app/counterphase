// Screenshot to Agenda (0.1.2): the events and reminders a vision model read from a screenshot, parsed strictly and
// sanitised before anything is shown. Nothing here adds anything; the review sheet does, only on the reader's say.
// Pure: no model, no store. The engine is CounterphaseModels/AgendaImageExtractor.swift.

import Foundation

/// A video call service named in an event, shown as a quiet pill.
public enum CallPlatform: String, Sendable, Hashable, Codable, CaseIterable {
    case teams = "Teams"
    case zoom = "Zoom"
    case googleMeet = "Google Meet"
    case webex = "Webex"

    /// Short label for the pill.
    public var short: String { self == .googleMeet ? "Meet" : rawValue }

    /// Reads what a model wrote ("Microsoft Teams", "meet", "zoom.us") into a platform, or nil.
    public static func read(_ raw: String?) -> CallPlatform? {
        guard let s = raw?.lowercased().trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty, s != "null", s != "none" else { return nil }
        if s.contains("teams") { return .teams }
        if s.contains("zoom") { return .zoom }
        if s.contains("meet") || s.contains("hangout") { return .googleMeet }
        if s.contains("webex") { return .webex }
        return nil
    }
}

public struct ExtractedEvent: Sendable, Hashable {
    public var title: String
    /// `YYYY-MM-DD`.
    public var date: String
    /// `HH:mm`, or nil for an all-day event.
    public var startTime: String?
    public var endTime: String?
    public var allDay: Bool
    /// An IANA identifier; the reader's own zone when none was shown or it could not be read.
    public var timeZone: String
    public var location: String
    public var callPlatform: CallPlatform?
    public var notes: String

    public init(title: String, date: String, startTime: String? = nil, endTime: String? = nil, allDay: Bool = false,
                timeZone: String, location: String = "", callPlatform: CallPlatform? = nil, notes: String = "") {
        self.title = title; self.date = date; self.startTime = startTime; self.endTime = endTime; self.allDay = allDay
        self.timeZone = timeZone; self.location = location; self.callPlatform = callPlatform; self.notes = notes
    }

    /// Start and end in absolute time. A timed event without an end lasts an hour; an all-day event runs to the next
    /// midnight in its zone. Nil when the date cannot be read.
    public func interval() -> (start: Date, end: Date)? {
        let zone = TimeZone(identifier: timeZone) ?? .current
        guard let day = AgendaExtraction.day(date, zone: zone) else { return nil }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        if allDay || startTime == nil {
            return (day, c.date(byAdding: .day, value: 1, to: day) ?? day.addingTimeInterval(86400))
        }
        guard let start = AgendaExtraction.at(startTime, on: day, calendar: c) else { return nil }
        var end = AgendaExtraction.at(endTime, on: day, calendar: c) ?? start.addingTimeInterval(3600)
        if end <= start { end = c.date(byAdding: .day, value: 1, to: end) ?? start.addingTimeInterval(3600) }
        return (start, end)
    }
}

public struct ExtractedReminder: Sendable, Hashable {
    public var title: String
    /// `YYYY-MM-DD`, or nil.
    public var dueDate: String?
    /// `HH:mm`, only with a due date.
    public var dueTime: String?
    public var notes: String

    public init(title: String, dueDate: String? = nil, dueTime: String? = nil, notes: String = "") {
        self.title = title; self.dueDate = dueDate; self.dueTime = dueTime; self.notes = notes
    }

    /// The due moment in `zone`, or nil without a date.
    public func due(zone: TimeZone) -> Date? {
        guard let d = dueDate, let day = AgendaExtraction.day(d, zone: zone) else { return nil }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return AgendaExtraction.at(dueTime, on: day, calendar: c) ?? day
    }
}

public struct AgendaExtraction: Sendable, Hashable {
    public var events: [ExtractedEvent]
    public var reminders: [ExtractedReminder]

    public init(events: [ExtractedEvent] = [], reminders: [ExtractedReminder] = []) {
        self.events = events; self.reminders = reminders
    }

    public var isEmpty: Bool { events.isEmpty && reminders.isEmpty }
    /// One event or one reminder, nothing else.
    public var isSingle: Bool { events.count + reminders.count == 1 }

    /// At most this many of each are kept; a week view rarely holds more.
    public static let cap = 60
    static let titleLimit = 200
    static let textLimit = 1000

    /// Reads the model's answer strictly: a JSON object (fences and text around it tolerated), with `events` and
    /// `reminders` arrays. Rows without a title, or events without a valid date, are dropped; times must be `HH:mm`;
    /// an unknown zone becomes `localZone`. Nil when there is no JSON object at all.
    public static func parse(_ text: String, localZone: TimeZone) -> AgendaExtraction? {
        guard let object = jsonObject(text) else { return nil }
        let rawEvents = object["events"] as? [[String: Any]] ?? []
        let rawReminders = object["reminders"] as? [[String: Any]] ?? []
        var events: [ExtractedEvent] = []
        for e in rawEvents.prefix(cap) {
            guard let title = clean(e["title"], limit: titleLimit), let date = validDate(e["date"]) else { continue }
            let start = validTime(e["start_time"]), end = validTime(e["end_time"])
            let allDay = (e["all_day"] as? Bool ?? false) || start == nil
            events.append(ExtractedEvent(
                title: title, date: date, startTime: allDay ? nil : start, endTime: allDay ? nil : end, allDay: allDay,
                timeZone: zone(e["time_zone"], fallback: localZone).identifier,
                location: clean(e["location"], limit: titleLimit) ?? "",
                callPlatform: CallPlatform.read(e["call_platform"] as? String),
                notes: clean(e["notes"], limit: textLimit) ?? ""))
        }
        var reminders: [ExtractedReminder] = []
        for r in rawReminders.prefix(cap) {
            guard let title = clean(r["title"], limit: titleLimit) else { continue }
            let date = validDate(r["due_date"])
            reminders.append(ExtractedReminder(title: title, dueDate: date, dueTime: date == nil ? nil : validTime(r["due_time"]),
                                               notes: clean(r["notes"], limit: textLimit) ?? ""))
        }
        return AgendaExtraction(events: events, reminders: reminders)
    }

    // MARK: Pieces

    static func jsonObject(_ text: String) -> [String: Any]? {
        guard let open = text.firstIndex(of: "{"), let close = text.lastIndex(of: "}"), open < close else { return nil }
        let data = Data(text[open...close].utf8)
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// Trimmed, single-spaced, control characters removed, capped; nil when empty or "null".
    static func clean(_ value: Any?, limit: Int) -> String? {
        guard let s = value as? String else { return nil }
        let scalars = s.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) ? " " : Character($0) }
        let collapsed = String(scalars).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !collapsed.isEmpty, collapsed.lowercased() != "null" else { return nil }
        return String(collapsed.prefix(limit))
    }

    static func validDate(_ value: Any?) -> String? {
        guard let s = (value as? String)?.trimmingCharacters(in: .whitespaces), s.count == 10 else { return nil }
        let parts = s.split(separator: "-")
        guard parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              (1970...2200).contains(y), (1...12).contains(m), (1...31).contains(d) else { return nil }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        guard let date = c.date(from: DateComponents(year: y, month: m, day: d)),
              c.component(.day, from: date) == d else { return nil }     // 2026-02-30 is refused, not rolled over
        return s
    }

    static func validTime(_ value: Any?) -> String? {
        guard let s = (value as? String)?.trimmingCharacters(in: .whitespaces) else { return nil }
        let parts = s.split(separator: ":")
        guard parts.count == 2, parts[1].count == 2, let h = Int(parts[0]), let m = Int(parts[1]),
              (0...23).contains(h), (0...59).contains(m) else { return nil }
        return String(format: "%02d:%02d", h, m)
    }

    /// An IANA identifier, or a common abbreviation ("CET", "EST"), or the fallback.
    static func zone(_ value: Any?, fallback: TimeZone) -> TimeZone {
        guard let s = (value as? String)?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return fallback }
        // An abbreviation ("EST", "CET") is read to its named zone first, so daylight saving follows the place; some
        // are also fixed-offset identifiers, which would not.
        if !s.contains("/"), let named = TimeZone.abbreviationDictionary[s.uppercased()], let n = TimeZone(identifier: named) { return n }
        if let z = TimeZone(identifier: s) ?? TimeZone(abbreviation: s.uppercased()) { return z }
        return fallback
    }

    static func day(_ date: String, zone: TimeZone) -> Date? {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func at(_ time: String?, on day: Date, calendar: Calendar) -> Date? {
        guard let t = time else { return nil }
        let parts = t.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { return nil }
        return calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: day)
    }
}
