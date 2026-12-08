// Later on a reminder (Marc, 7 December 2026: "later, tomorrow, next week quick reschedule"). Later moves the real due
// date in Apple Reminders, so the iPhone and Reminders agree; it is no longer a snooze kept only in Counterphase. The
// times are Mail's (1 this evening · 2 tomorrow · 3 the weekend · 4 next week, or a picked day). A reminder with a time
// keeps its time of day on the new day; one without takes the choice's time, except a picked day, which stays a day.
// Pure, so tests pin every date across midnight and the weekend.

import Foundation
import CounterphaseCore

/// A reminder's due date as Reminders holds it: the moment, and whether it has a time of day (else it is the day's
/// midnight and means "that day").
public struct ReminderDue: Sendable, Hashable {
    public var date: Date
    public var timed: Bool

    public init(date: Date, timed: Bool) { self.date = date; self.timed = timed }
}

/// One of Later's choices for a reminder.
public enum ReminderLater: Sendable, Hashable {
    case evening, tomorrow, weekend, nextWeek
    /// Pick…: a day from the calendar.
    case day(Date)

    /// The chooser's keys 1–4.
    public init?(number: Int) {
        switch number {
        case 1: self = .evening
        case 2: self = .tomorrow
        case 3: self = .weekend
        case 4: self = .nextWeek
        default: return nil
        }
    }

    public var number: Int? {
        switch self {
        case .evening: 1
        case .tomorrow: 2
        case .weekend: 3
        case .nextWeek: 4
        case .day: nil
        }
    }
}

/// What Later did, kept for Undo: the exact due date before and after.
public struct ReminderMove: Sendable, Hashable {
    public var id: String
    public var title: String
    /// Nil: it had no date.
    public var from: ReminderDue?
    public var to: ReminderDue

    public init(id: String, title: String, from: ReminderDue?, to: ReminderDue) {
        self.id = id; self.title = title; self.from = from; self.to = to
    }
}

public enum ReminderLaterPlan {
    /// Mail's hours: this evening 18:00, tomorrow and next week 08:00, the weekend 09:00.
    public static let eveningHour = 18
    public static let morningHour = 8
    public static let weekendHour = 9
    /// From 17:30 "This evening" is not offered: the chooser starts at tomorrow.
    public static let eveningCutoff = (hour: 17, minute: 30)

    /// Whether "This evening" is still a choice at `now`.
    public static func offersEvening(now: Date, calendar: Calendar) -> Bool {
        let c = calendar.dateComponents([.hour, .minute], from: now)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0) < eveningCutoff.hour * 60 + eveningCutoff.minute
    }

    /// The numbered choices at `now`, in the chooser's order.
    public static func choices(now: Date, calendar: Calendar) -> [ReminderLater] {
        (offersEvening(now: now, calendar: calendar) ? [.evening] : []) + [.tomorrow, .weekend, .nextWeek]
    }

    /// The day a choice lands on (its start), as Mail counts: the weekend is the next Saturday and next week the next
    /// Monday, a week on when today is that day.
    public static func day(_ choice: ReminderLater, now: Date, calendar c: Calendar) -> Date {
        let today = c.startOfDay(for: now)
        func ahead(to weekday: Int) -> Date {       // Calendar weekday: 1 Sunday … 7 Saturday
            let n = (weekday - c.component(.weekday, from: today) + 7) % 7
            return c.date(byAdding: .day, value: n == 0 ? 7 : n, to: today) ?? today
        }
        switch choice {
        case .evening: return today
        case .tomorrow: return c.date(byAdding: .day, value: 1, to: today) ?? today
        case .weekend: return ahead(to: 7)
        case .nextWeek: return ahead(to: 2)
        case .day(let d): return c.startOfDay(for: d)
        }
    }

    /// The choice's own hour, used when the reminder has no time of day. Nil for a picked day, which stays a day.
    static func hour(_ choice: ReminderLater) -> Int? {
        switch choice {
        case .evening: eveningHour
        case .tomorrow, .nextWeek: morningHour
        case .weekend: weekendHour
        case .day: nil
        }
    }

    /// The new due date. This evening is 18:00 today; otherwise a reminder with a time keeps it on the new day, and one
    /// without takes the choice's time (a picked day stays a day).
    public static func target(_ choice: ReminderLater, from due: ReminderDue?, now: Date, calendar c: Calendar) -> ReminderDue {
        let day = day(choice, now: now, calendar: c)
        if choice == .evening {
            return ReminderDue(date: c.date(bySettingHour: eveningHour, minute: 0, second: 0, of: day) ?? day, timed: true)
        }
        if let due, due.timed {
            let t = c.dateComponents([.hour, .minute], from: due.date)
            return ReminderDue(date: c.date(bySettingHour: t.hour ?? 0, minute: t.minute ?? 0, second: 0, of: day) ?? day, timed: true)
        }
        guard let h = hour(choice) else { return ReminderDue(date: day, timed: false) }
        return ReminderDue(date: c.date(bySettingHour: h, minute: 0, second: 0, of: day) ?? day, timed: true)
    }

    /// Whether moving a repeating reminder to `to` moves only this occurrence, as Reminders' own snooze does. Reminders
    /// keeps one open occurrence and counts the next from its due date, so a move is safe only when the pattern does not
    /// depend on that date (every day, or every week on named days) and no occurrence is skipped (the new day is no later
    /// than the next one). Anything else (monthly, yearly, every N, a weekly rule without days, a rule not read) is moved
    /// in Reminders by the owner.
    public static func repeatMovesSafely(_ rule: RepeatRule?, from due: Date?, to target: Date, now: Date, calendar c: Calendar) -> Bool {
        guard let rule, rule.interval == 1, rule.monthDays.isEmpty, rule.months.isEmpty else { return false }
        let today = c.startOfDay(for: now)
        let from = max(today, c.startOfDay(for: due ?? now))
        let next: Date
        switch rule.frequency {
        case .daily:
            guard rule.days.isEmpty else { return false }
            next = c.date(byAdding: .day, value: 1, to: from) ?? from
        case .weekly:
            let weekdays = Set(rule.days.map(\.weekday))
            guard !weekdays.isEmpty, rule.days.allSatisfy({ $0.week == 0 }) else { return false }
            var d = c.date(byAdding: .day, value: 1, to: from) ?? from
            for _ in 0..<7 where !weekdays.contains(c.component(.weekday, from: d)) {
                d = c.date(byAdding: .day, value: 1, to: d) ?? d
            }
            next = d
        case .monthly, .yearly:
            return false
        }
        return c.startOfDay(for: target) <= next
    }
}
