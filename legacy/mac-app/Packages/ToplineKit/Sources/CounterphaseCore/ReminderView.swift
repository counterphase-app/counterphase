// Open reminders shaped for the screen: what matters first, with a reason. Port of the pure part of
// tools/nc/nclib/reminders.py (`why` and `view`). Reading and completing reminders stays with EventKit.

import Foundation

/// One reminder as remindctl prints it (EventKit fields by their JSON names).
public struct RawReminder: Codable, Sendable, Hashable {
    public var id: String?
    public var title: String?
    public var listName: String?
    public var dueDate: String?
    public var creationDate: String?
    public var notes: String?
    public var priority: String?
    public var isCompleted: Bool?
    public var recurrenceRule: JSONValue?

    public init(id: String?, title: String? = nil, listName: String? = nil, dueDate: String? = nil, creationDate: String? = nil,
                notes: String? = nil, priority: String? = nil, isCompleted: Bool? = nil, recurrenceRule: JSONValue? = nil) {
        self.id = id; self.title = title; self.listName = listName; self.dueDate = dueDate; self.creationDate = creationDate
        self.notes = notes; self.priority = priority; self.isCompleted = isCompleted; self.recurrenceRule = recurrenceRule
    }
}

public enum ReminderView {
    static let day = 86400
    static let stamp = PyRegex(#"^(\d\d\d\d)-(1[0-2]|0[1-9]|[1-9])-(3[01]|[12]\d|0[1-9]|[1-9]| [1-9])T(2[0-3]|[0-1]\d|\d):([0-5]\d|\d):(6[0-1]|[0-5]\d|\d)$"#)

    /// `time.strptime(v[:19], '%Y-%m-%dT%H:%M:%S')` read as UTC, or nil.
    public static func timestamp(_ v: String?) -> Timestamp? {
        guard let v, !v.isEmpty, let m = stamp.match(v.pyPrefix(19)) else { return nil }
        let g = { (i: Int) -> Int in pyInt(m.group(i)!.pyStrip)! }
        guard PyDate(g(1), g(2), g(3)) != nil else { return nil }
        return daysFromCivil(g(1), g(2), g(3)) * 86400 + g(4) * 3600 + g(5) * 60 + g(6)
    }

    /// today, tomorrow, yesterday, a weekday this week, or "5 Dec" ("5 Dec 2027" in another year).
    public static func dateText(_ ts: Timestamp, now: Timestamp, timeZone tz: TimeZone) -> String {
        let t = LocalTime(ts, tz), n = LocalTime(now, tz)
        let days = t.date.days - n.date.days
        if days == 0 { return "today" }
        if days == 1 { return "tomorrow" }
        if days == -1 { return "yesterday" }
        if days > 1 && days < 7 { return englishWeekdays[t.date.weekday] }
        let s = String(format: "%02d %@", t.date.day, englishMonthsShort[t.date.month - 1]) + (t.date.year == n.date.year ? "" : " \(t.date.year)")
        return s.pyLStrip("0")
    }

    /// (rank, reason) when a reminder belongs on top, else nil. Lower rank sorts first.
    public static func why(due: Timestamp?, created: Timestamp?, priority: String?, now: Timestamp, timeZone tz: TimeZone) -> (Int, String)? {
        let today = LocalTime(now, tz).date
        if let due {
            let dueDay = LocalTime(due, tz).date
            if due < now && dueDay != today { return (0, "Overdue since " + dateText(due, now: now, timeZone: tz)) }
            if dueDay == today { return (1, "Due today") }
            if due - now <= 7 * day { return (2, "Due " + dateText(due, now: now, timeZone: tz)) }
        }
        if priority == "high" { return (3, "High priority") }
        if let created, now - created <= 3 * day { return (4, "Added " + dateText(created, now: now, timeZone: tz)) }
        return nil
    }

    /// Open reminders for the screen: what matters first, the rest after; snoozed ones never matter.
    public static func view(_ raw: [RawReminder], snoozed: [String: Timestamp] = [:], now: Timestamp, timeZone tz: TimeZone) -> [ReminderItem] {
        var out: [ReminderItem] = []
        for r in raw where r.isCompleted != true {
            let due = timestamp(r.dueDate), created = timestamp(r.creationDate)
            let w = why(due: due, created: created, priority: r.priority, now: now, timeZone: tz)
            let later = r.id.flatMap { snoozed[$0] }
            var it = ReminderItem(id: r.id ?? "", title: (r.title ?? "").isEmpty ? "(untitled)" : r.title!, list: r.listName ?? "",
                                  due: due, dueText: due.map { dateText($0, now: now, timeZone: tz) } ?? "", created: created,
                                  note: (r.notes ?? "").pySplit.joined(separator: " ").pyPrefix(200), repeats: r.recurrenceRule?.truthy ?? false,
                                  matters: w != nil, rank: w?.0 ?? 9, why: w?.1 ?? "", later: later)
            if (later ?? 0) != 0 { it.matters = false }
            it.tier = Freshness.reminder(it, now: now)
            out.append(it)
        }
        return out.stableSorted { a, b in
            if a.rank != b.rank { return a.rank < b.rank }
            let da = Double(a.due.flatMap { $0 == 0 ? nil : $0 } ?? Int(1e12)), db = Double(b.due.flatMap { $0 == 0 ? nil : $0 } ?? Int(1e12))
            if da != db { return da < db }
            return -(a.created ?? 0) < -(b.created ?? 0)
        }
    }
}
