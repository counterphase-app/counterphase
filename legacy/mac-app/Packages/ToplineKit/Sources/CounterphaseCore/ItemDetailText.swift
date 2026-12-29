// The words in a reminder's or an event's detail popover (owner, 4 December 2026): the repeat rule in plain English,
// the when line, the priority, a short list of people, and the links in a note. Pure, so tests pin the wording; the
// EventKit reading is in CounterphaseMail (EventKit/CalendarDetails.swift), the popover in CounterphaseUI.

import Foundation

/// A repeat rule without EventKit types: how often, on which days, until when.
public struct RepeatRule: Sendable, Hashable {
    public enum Frequency: Sendable, Hashable { case daily, weekly, monthly, yearly }

    /// A weekday (1 Sunday … 7 Saturday, as `Calendar`), with an optional week of the month: 1 first, -1 last, 0 every.
    public struct Day: Sendable, Hashable {
        public var weekday: Int
        public var week: Int
        public init(_ weekday: Int, week: Int = 0) { self.weekday = weekday; self.week = week }
    }

    public var frequency: Frequency
    public var interval: Int
    public var days: [Day]
    /// Days of the month; -1 is the last day.
    public var monthDays: [Int]
    /// Months of the year, 1 January … 12 December.
    public var months: [Int]
    /// Stops after this many times.
    public var count: Int?
    /// Stops on this day.
    public var until: Date?

    public init(_ frequency: Frequency, interval: Int = 1, days: [Day] = [], monthDays: [Int] = [], months: [Int] = [],
                count: Int? = nil, until: Date? = nil) {
        self.frequency = frequency; self.interval = max(1, interval); self.days = days; self.monthDays = monthDays
        self.months = months; self.count = count; self.until = until
    }

    static let dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    static let shortDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    static let monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                             "October", "November", "December"]

    /// "Every day", "Every weekday", "Every 2 weeks on Mon and Thu", "Every month on the last Friday",
    /// "Every year in March", with ", 5 times" or ", until 31 Dec 2027" when it stops.
    public func text(calendar: Calendar) -> String {
        var s: String
        switch frequency {
        case .daily:
            s = interval == 1 ? "Every day" : "Every \(interval) days"
        case .weekly:
            let set = Set(days.map(\.weekday))
            if interval == 1 && set == [2, 3, 4, 5, 6] { s = "Every weekday" }
            else if interval == 1 && set == [1, 7] { s = "Every weekend" }
            else {
                s = interval == 1 ? "Every week" : "Every \(interval) weeks"
                let named = Self.weekOrder(days.map(\.weekday)).map { Self.shortDays[($0 - 1) % 7] }
                if !named.isEmpty { s += " on " + ItemDetailText.list(named) }
            }
        case .monthly:
            s = interval == 1 ? "Every month" : "Every \(interval) months"
            if let on = onText { s += " on " + on }
        case .yearly:
            s = interval == 1 ? "Every year" : "Every \(interval) years"
            let named = months.sorted().compactMap { (1...12).contains($0) ? Self.monthNames[$0 - 1] : nil }
            if !named.isEmpty { s += " in " + ItemDetailText.list(named) }
            if let on = onText { s += " on " + on }
        }
        if let count, count > 0 { s += count == 1 ? ", once" : ", \(count) times" }
        else if let until { s += ", until " + ItemDetailText.formatter("d MMM yyyy", calendar).string(from: until) }
        return s
    }

    /// "the 5th and 20th", "the last day", "the first Monday", or nil.
    private var onText: String? {
        let positioned = days.filter { $0.week != 0 }
        if !positioned.isEmpty {
            return "the " + ItemDetailText.list(positioned.map { Self.position($0.week) + " " + Self.dayNames[($0.weekday - 1) % 7] })
        }
        guard !monthDays.isEmpty else { return nil }
        let sorted = monthDays.filter { $0 > 0 }.sorted() + monthDays.filter { $0 < 0 }.sorted(by: >)
        return "the " + ItemDetailText.list(sorted.map { $0 == -1 ? "last day" : $0 < 0 ? Self.ordinal(-$0) + " to last day" : Self.ordinal($0) })
    }

    /// Monday first, Sunday last: the order a week reads in.
    static func weekOrder(_ weekdays: [Int]) -> [Int] {
        Array(Set(weekdays)).filter { (1...7).contains($0) }.sorted { ($0 + 5) % 7 < ($1 + 5) % 7 }
    }

    static func position(_ week: Int) -> String {
        switch week {
        case 1: "first"
        case 2: "second"
        case 3: "third"
        case 4: "fourth"
        case 5: "fifth"
        case -1: "last"
        case -2: "second to last"
        default: week > 0 ? ordinal(week) : ordinal(-week) + " to last"
        }
    }

    /// 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st, 22nd, 23rd, 31st.
    public static func ordinal(_ n: Int) -> String {
        let tens = n % 100
        if (11...13).contains(tens) { return "\(n)th" }
        switch n % 10 {
        case 1: return "\(n)st"
        case 2: return "\(n)nd"
        case 3: return "\(n)rd"
        default: return "\(n)th"
        }
    }
}

public enum ItemDetailText {
    /// en_GB formatters in the given calendar's time zone, cached per format and zone.
    nonisolated(unsafe) private static var cache: [String: DateFormatter] = [:]
    private static let lock = NSLock()

    public static func formatter(_ format: String, _ calendar: Calendar) -> DateFormatter {
        let key = format + "|" + calendar.timeZone.identifier
        lock.lock(); defer { lock.unlock() }
        if let f = cache[key] { return f }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = format
        cache[key] = f
        return f
    }

    /// "a", "a and b", "a, b and c" (no serial comma).
    public static func list(_ items: [String]) -> String {
        switch items.count {
        case 0: return ""
        case 1: return items[0]
        default: return items.dropLast().joined(separator: ", ") + " and " + items.last!
        }
    }

    /// "Today", "Tomorrow", "Yesterday", "Fri 4 Dec", or "Fri 4 Dec 2027" in another year.
    public static func day(_ date: Date, now: Date, calendar: Calendar) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return "Today" }
        if let t = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: t) { return "Tomorrow" }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: y) { return "Yesterday" }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        return formatter(sameYear ? "EEE d MMM" : "EEE d MMM yyyy", calendar).string(from: date)
    }

    static func hm(_ date: Date, _ calendar: Calendar) -> String { formatter("HH:mm", calendar).string(from: date) }

    /// An event's when line: "Today · 09:00–10:00", "Fri 4 Dec · All day", "Fri 4 – Sun 6 Dec · All day",
    /// "Fri 4 Dec 22:00 – Sat 5 Dec 01:00". EventKit's all-day end is the next midnight (exclusive).
    public static func eventWhen(start: Date, end: Date, allDay: Bool, now: Date, calendar: Calendar) -> String {
        if allDay {
            let last = end > start ? end.addingTimeInterval(-1) : start
            if calendar.isDate(start, inSameDayAs: last) { return day(start, now: now, calendar: calendar) + " · All day" }
            let sameMonth = calendar.isDate(start, equalTo: last, toGranularity: .month)
            let first = sameMonth ? formatter("EEE d", calendar).string(from: start) : day(start, now: now, calendar: calendar)
            let lastText = sameMonth ? formatter("EEE d MMM", calendar).string(from: last) : day(last, now: now, calendar: calendar)
            return first + " – " + lastText + " · All day"
        }
        if end <= start || calendar.isDate(start, inSameDayAs: end)
            || (calendar.isDate(start, inSameDayAs: end.addingTimeInterval(-1)) && calendar.component(.hour, from: end) == 0
                && calendar.component(.minute, from: end) == 0) {
            let endText = end > start ? "–" + hm(end, calendar) : ""
            return day(start, now: now, calendar: calendar) + " · " + hm(start, calendar) + endText
        }
        return day(start, now: now, calendar: calendar) + " " + hm(start, calendar) + " – " + day(end, now: now, calendar: calendar) + " " + hm(end, calendar)
    }

    /// A reminder's due line: "Today, 09:00", "Fri 4 Dec" (no time), "Tomorrow".
    public static func reminderDue(_ due: Date, hasTime: Bool, now: Date, calendar: Calendar) -> String {
        day(due, now: now, calendar: calendar) + (hasTime ? ", " + hm(due, calendar) : "")
    }

    /// EventKit's priority scale in a word: 1–4 High, 5 Medium, 6–9 Low; none is nil (left out).
    public static func priority(_ p: Int) -> String? {
        switch p {
        case 1...4: "High"
        case 5: "Medium"
        case 6...9: "Low"
        default: nil
        }
    }

    /// The people line: the first `cap` names, then "+N more". Blank names and repeats are dropped.
    public static func people(_ names: [String], cap: Int = 4) -> (shown: [String], more: Int) {
        var seen = Set<String>(), clean: [String] = []
        for n in names {
            let t = n.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty, seen.insert(t.lowercased()).inserted else { continue }
            clean.append(t)
        }
        let c = max(1, cap)
        // "+1 more" names nobody new: show the last one instead.
        if clean.count == c + 1 { return (clean, 0) }
        return (Array(clean.prefix(c)), max(0, clean.count - c))
    }

    public static func peopleText(_ names: [String], cap: Int = 4) -> String {
        let (shown, more) = people(names, cap: cap)
        return (shown + (more > 0 ? ["+\(more) more"] : [])).joined(separator: ", ")
    }

    /// Notes as shown: trimmed, runs of three or more blank lines kept to one.
    public static func cleanNotes(_ notes: String) -> String {
        var lines: [Substring] = [], blanks = 0
        for line in notes.split(separator: "\n", omittingEmptySubsequences: false) {
            let isBlank = line.allSatisfy(\.isWhitespace)
            blanks = isBlank ? blanks + 1 : 0
            if blanks <= 1 { lines.append(isBlank ? "" : line) }
        }
        return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// The links in a note: found by the system's detector, kept only when untrusted link policy permits them (`LinkPolicy`).
public enum NoteLinks {
    public struct Found: Sendable, Hashable {
        public var range: Range<String.Index>
        public var url: URL
    }

    public static func links(in text: String) -> [Found] {
        guard !text.isEmpty, let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [] }
        let whole = NSRange(text.startIndex..., in: text)
        return detector.matches(in: text, options: [], range: whole).compactMap { m in
            guard let url = m.url, LinkPolicy.allows(url, provenance: .untrusted), let r = Range(m.range, in: text) else { return nil }
            return Found(range: r, url: url)
        }
    }

    /// The note with its allowed links clickable (`.link`); everything else plain.
    public static func attributed(_ text: String) -> AttributedString {
        var out = AttributedString(text)
        for f in links(in: text) {
            guard let lower = AttributedString.Index(f.range.lowerBound, within: out),
                  let upper = AttributedString.Index(f.range.upperBound, within: out) else { continue }
            out[lower..<upper].link = f.url
        }
        return out
    }
}
