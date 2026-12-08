// Later on a calendar event (Marc, 7 December 2026: "postpone to later, tomorrow, next week … and edit the item in
// Calendar"). Later moves the real event through EventKit, keeping its length, and only this occurrence of a repeating
// one. It is offered only when the move is the owner's to make: a calendar that takes changes, and an event they
// organised or one with no guests. An invitation from someone else, a read-only, subscribed or birthday calendar is
// never moved. Moving an event the owner organised with guests asks first, because Calendar sends them the change.
// Pure, so tests pin every time and rule.

import Foundation

/// One of Later's choices for an event.
public enum EventLater: Sendable, Hashable {
    /// An hour later than it starts now.
    case hourLater
    /// 18:00 today (an event today that starts before then).
    case evening
    /// The next day, same time.
    case nextDay
    /// A week on, same time.
    case nextWeek
    /// Pick…: a day and time (a day only for an all-day event).
    case at(Date)

    /// The chooser's keys 1–4; Pick… is 5.
    public init?(number: Int) {
        switch number {
        case 1: self = .hourLater
        case 2: self = .evening
        case 3: self = .nextDay
        case 4: self = .nextWeek
        default: return nil
        }
    }

    public var number: Int? {
        switch self {
        case .hourLater: 1
        case .evening: 2
        case .nextDay: 3
        case .nextWeek: 4
        case .at: nil
        }
    }
}

/// An event's time as it stands or will stand: start, end and whether it is all day.
public struct EventTime: Sendable, Hashable {
    public var start: Date
    public var end: Date
    public var allDay: Bool

    public init(start: Date, end: Date, allDay: Bool = false) { self.start = start; self.end = end; self.allDay = allDay }
}

/// Whether Later may move an event, and how.
public enum EventMovability: Sendable, Hashable {
    /// Yours alone: moves at once.
    case movable
    /// You organised it and invited people: Calendar sends them the change, so ask first.
    case confirm(people: Int)
    /// Not yours to move here, with the one-line reason.
    case fixed(String)

    public var canMove: Bool { if case .fixed = self { false } else { true } }
}

public enum EventLaterPlan {
    public static let eveningHour = 18

    /// Who may move it. Never an invitation from someone else, a read-only calendar (subscribed, holidays, birthdays)
    /// or an event with guests whose organiser Calendar does not know.
    public static func movability(_ e: EditableEvent) -> EventMovability {
        if let r = e.readOnly {
            let why = switch r {
            case .birthdays: "Birthdays come from Contacts; they don't move here."
            case .subscribed: "A subscribed calendar is read-only; it doesn't move here."
            default: "This calendar is read-only; it doesn't move here."
            }
            return .fixed(why)
        }
        switch e.invite {
        case .guest(let o):
            return .fixed("An invitation moves when \(o.isEmpty ? "the organiser" : o) changes it.")
        case .organiser:
            return e.others > 0 ? .confirm(people: e.others) : .movable
        case .none:
            return e.others > 0 ? .fixed("It has guests; move it in Calendar.") : .movable
        }
    }

    /// "Move it and send the update to 3 people?"
    public static func confirmLine(people: Int) -> String {
        "Move it and send the update to \(people) \(people == 1 ? "person" : "people")?"
    }

    /// The numbered choices for this event at `now`, in the chooser's order. An all-day event moves by days only;
    /// "This evening" only for a timed event today that starts before 18:00, while it is not yet 18:00; "An hour later"
    /// only when that is still ahead.
    public static func choices(_ t: EventTime, now: Date, calendar c: Calendar) -> [EventLater] {
        if t.allDay { return [.nextDay, .nextWeek] }
        var out: [EventLater] = []
        if t.start.addingTimeInterval(3600) > now { out.append(.hourLater) }
        if let evening = c.date(bySettingHour: eveningHour, minute: 0, second: 0, of: now),
           c.isDate(t.start, inSameDayAs: now), t.start < evening, now < evening {
            out.append(.evening)
        }
        return out + [.nextDay, .nextWeek]
    }

    /// The new time, its length kept. Days are counted on the calendar, so the clock time stays put across a change of
    /// summer time. An all-day event moves by whole days.
    public static func target(_ choice: EventLater, from t: EventTime, now: Date, calendar c: Calendar) -> EventTime {
        let length = t.end.timeIntervalSince(t.start)
        func days(_ n: Int) -> EventTime {
            EventTime(start: c.date(byAdding: .day, value: n, to: t.start) ?? t.start,
                      end: c.date(byAdding: .day, value: n, to: t.end) ?? t.end, allDay: t.allDay)
        }
        switch choice {
        case .hourLater:
            let s = t.start.addingTimeInterval(3600)
            return EventTime(start: s, end: s.addingTimeInterval(length), allDay: t.allDay)
        case .evening:
            let s = c.date(bySettingHour: eveningHour, minute: 0, second: 0, of: now) ?? t.start
            return EventTime(start: s, end: s.addingTimeInterval(length), allDay: t.allDay)
        case .nextDay:
            return days(1)
        case .nextWeek:
            return days(7)
        case .at(let picked):
            if t.allDay {
                let n = c.dateComponents([.day], from: c.startOfDay(for: t.start), to: c.startOfDay(for: picked)).day ?? 0
                return days(n)
            }
            return EventTime(start: picked, end: picked.addingTimeInterval(length), allDay: false)
        }
    }

    /// The choice's name in the chooser. The next day reads "Tomorrow" for an event today.
    public static func title(_ choice: EventLater, from t: EventTime, now: Date, calendar c: Calendar) -> String {
        switch choice {
        case .hourLater: "An hour later"
        case .evening: "This evening"
        case .nextDay: c.isDate(t.start, inSameDayAs: now) ? "Tomorrow" : "Next day"
        case .nextWeek: "Next week"
        case .at: "Pick…"
        }
    }

    /// "today 12:45", "tomorrow 11:45", "Wed 9 Dec, 11:45"; an all-day event its day only.
    public static func whenText(_ t: EventTime, now: Date, calendar c: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = c
        f.timeZone = c.timeZone
        f.dateFormat = "HH:mm"
        let time = t.allDay ? "" : " " + f.string(from: t.start)
        if c.isDate(t.start, inSameDayAs: now) { return "today" + time }
        if let tomorrow = c.date(byAdding: .day, value: 1, to: now), c.isDate(t.start, inSameDayAs: tomorrow) { return "tomorrow" + time }
        f.dateFormat = t.allDay ? "EEE d MMM" : "EEE d MMM, HH:mm"
        return f.string(from: t.start)
    }
}
