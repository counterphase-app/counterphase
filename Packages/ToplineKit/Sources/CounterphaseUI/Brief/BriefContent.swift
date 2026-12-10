// What the Brief shows, computed from its inputs with CounterphaseCore.BriefPicks and Trackers (no rule is
// re-implemented here), and the small pieces of text ported from tools/nc/ui/app.js.

import Foundation
import CounterphaseCore

public struct BriefContent: Equatable, Sendable {
    // Today
    public var events: [BriefEvent] = []
    public var reminders: [ReminderItem] = []
    /// Due reminders beyond the cap.
    public var remindersMore = 0
    /// Why Calendar or Reminders could not be read, one quiet line each.
    public var errors: [String] = []

    // To process
    public var mail: [MailItem] = []
    /// New mail beyond the cap ("N more in Mail").
    public var mailMore = 0
    /// Open requests and pins ("Still to do · N").
    public var todo = 0
    public var recent = 0

    // The closing line
    public var heldMail = 0
    /// Rules revision 2: mail in Mail's Worth reading section. Named in the closing line, never counted as needing you.
    public var worthReading = 0
    public var heldReminders = 0

    /// Deliveries for the side panel.
    public var trackers: [Tracker] = []

    /// Events and reminders as the agenda shows them: by day, today first.
    public var agenda: [BriefAgendaDay] = []

    public init() {}

    /// Cards in screen order: the agenda (today's events, today's reminders, then later days), then mail. J and K move
    /// across these.
    public var cards: [BriefCard] { agenda.flatMap(\.cards) + mail.map(BriefCard.mail) }

    /// Empty sections collapse: Today shows when it has a tile or a reason it could not read a source.
    public var showsToday: Bool { !events.isEmpty || !reminders.isEmpty || !errors.isEmpty }
    /// To process shows when there is new mail or something still to do. It never backfills from older mail.
    public var showsToProcess: Bool { !mail.isEmpty || todo > 0 }

    /// - Parameter caps: per panel; counterphase.toml's `[brief.caps]` can change them (missing names keep the built-in cap).
    public static func compute(_ inputs: BriefInputs, now: Timestamp, timeZone tz: TimeZone,
                               caps given: [String: Int] = BriefPicks.caps) -> BriefContent {
        var c = BriefContent()
        let caps = BriefPicks.caps.merging(given) { _, new in new }

        switch inputs.calendar {
        case .events(let list):
            c.events = BriefPicks.events(.array(list.map(\.ical)), now: now, cap: caps["events"]!, timeZone: tz).map(BriefEvent.init)
        case .raw(let raw):
            c.events = BriefPicks.events(raw, now: now, cap: caps["events"]!, timeZone: tz).map(BriefEvent.init)
        case .unavailable(let why):
            // The Brief's line is short; the link beside it opens the right page (BriefView).
            c.errors.append(why.isEmpty ? "Calendar could not be read" : why.hasPrefix(Self.calendarOff) ? Self.calendarOff : why)
        }
        if let why = inputs.calendarNote, !why.isEmpty {
            c.errors.append(why.hasPrefix(Self.calendarOff) ? Self.calendarOff : why)
        }

        let reminders = inputs.remindersError == nil ? inputs.reminders : []
        if let why = inputs.remindersError {
            c.errors.append(why.isEmpty ? "Reminders could not be read" : why)
        } else {
            (c.reminders, c.remindersMore) = BriefPicks.pickReminders(reminders, cap: caps["reminders"]!, now: now,
                                                                     sameDay: { var c = Calendar(identifier: .gregorian); c.timeZone = tz; return c }())
        }

        let pick = BriefPicks.pickMail(inputs.mail, cap: caps["mail"]!)
        c.mail = pick.chosen
        c.mailMore = pick.more
        c.todo = pick.todo
        c.recent = pick.recent

        c.worthReading = MailFeed.worthReading(inputs.mail.filter { $0.inbox && $0.later == nil }).count
        c.heldMail = max(0, BriefPicks.heldMail(inputs.mail) - c.worthReading)
        c.heldReminders = BriefAgenda.heldReminders(reminders, shown: c.reminders, now: now, timeZone: tz)
        c.agenda = BriefAgenda.days(events: c.events, reminders: c.reminders, now: now, timeZone: tz)

        c.trackers = Trackers.collect(inputs.trackerMail, now: now, timeZone: tz)
        return c
    }
}

/// Text helpers, pinned to the prototype by tests.
extension BriefContent {
    /// The Brief's "access is off" lines, and the Privacy & Security page that turns access back on.
    public static let remindersOff = "Reminders access is off"
    public static let calendarOff = "Calendar access is off"

    /// Where to allow access for a line under Today; nil for any other line.
    public static func privacyLink(for line: String) -> URL? {
        if line.hasPrefix(remindersOff) { return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders")! }
        if line.hasPrefix(calendarOff) { return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")! }
        return nil
    }
}

public enum BriefText {
    static func formatter(_ pattern: String, _ calendar: Calendar) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = pattern
        return f
    }

    /// `hm(ts)`: 24-hour time.
    public static func hm(_ ts: Timestamp, calendar: Calendar) -> String {
        formatter("HH:mm", calendar).string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }

    /// `until(ev)`: "In 25 min", "In 1 h 5 min", "Now · ends in 30 min", "Tomorrow 09:00".
    /// One deviation: an event that ended before the next refresh reads "Ended", not a negative count.
    public static func countdown(start: Timestamp, end: Timestamp, now: Timestamp, calendar: Calendar) -> String {
        func mins(_ t: Timestamp) -> String {
            let m = Int((Double(t - now) / 60 + 0.5).rounded(.down))       // Math.round
            if m < 60 { return "\(m) min" }
            return ("\(m / 60) h " + (m % 60 != 0 ? "\(m % 60) min" : "")).trimmingCharacters(in: .whitespaces)
        }
        if start <= now {
            return end <= now ? "Ended" : "Now · ends in " + mins(end)
        }
        let d = Date(timeIntervalSince1970: TimeInterval(start)), today = Date(timeIntervalSince1970: TimeInterval(now))
        if !calendar.isDate(d, inSameDayAs: today) {
            let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: today), to: calendar.startOfDay(for: d)).day ?? 1
            let day = days == 1 ? "Tomorrow" : days < 7 ? formatter("EEEE", calendar).string(from: d) : formatter("EEE d MMM", calendar).string(from: d)
            return day + " " + hm(start, calendar: calendar)
        }
        return "In " + mins(start)
    }

    /// `greeting()`: the prototype's plain line. The Brief now greets through BriefGreeting (BriefGreeting.swift).
    public static func greeting(hour: Int) -> String {
        hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"
    }

    /// "Tuesday 1 December".
    public static func longDate(_ date: Date, calendar: Calendar) -> String { formatter("EEEE d MMMM", calendar).string(from: date) }

    /// The Brief's date line with the time after it: "Friday 4 December · 11:42" (owner, 4 December 2026).
    public static func dateLine(_ date: Date, calendar: Calendar) -> String {
        longDate(date, calendar: calendar) + " · " + hm(Timestamp(date.timeIntervalSince1970), calendar: calendar)
    }

    /// The time in another place, or nil when the zone is unknown (the chip is then left out, as the prototype).
    public static func clock(_ date: Date, timeZone id: String, calendar: Calendar) -> String? {
        guard let tz = TimeZone(identifier: id) else { return nil }
        var c = calendar
        c.timeZone = tz
        return hm(Timestamp(date.timeIntervalSince1970), calendar: c)
    }

    /// While new sources are first fetched: "Adding Fernwood Notes…", "Adding Calendar and 12 feeds…",
    /// "Adding Calendar, Reminders and 2 more…". Nil when nothing is being added.
    public static func adding(_ names: [String]) -> String? {
        guard let first = names.first else { return nil }
        let list: String = switch names.count {
        case 1: first
        case 2: first + " and " + names[1]
        default: first + ", " + names[1] + " and \(names.count - 2) more"
        }
        return "Adding " + list + "…"
    }

    /// From your feeds: "New from a favourite", "3 new from your favourites", "4 new items you may care about".
    public static func feedsSubtitle(_ picks: [BriefFeedPick]) -> String {
        guard let first = picks.first else { return "" }
        if picks.count == 1 { return first.why == .favourite ? "New from a favourite" : "One new item you may care about" }
        let favourites = picks.filter { $0.why == .favourite }.count
        if favourites == picks.count { return "\(picks.count) new from your favourites" }
        return "\(picks.count) new items you may care about"
    }

    /// The closing line: what Counterphase held back.
    public static func closing(heldMail: Int, heldReminders: Int, worthReading: Int) -> String {
        let base = closing(heldMail: heldMail, heldReminders: heldReminders)
        guard worthReading > 0 else { return base }
        let reading = " \(worthReading) worth reading in Mail."
        return base.replacingOccurrences(of: "That's everything.", with: "That's everything." + reading)
    }

    public static func closing(heldMail: Int, heldReminders: Int) -> String {
        var parts: [String] = []
        if heldMail > 0 { parts.append("\(heldMail) \(heldMail == 1 ? "email" : "emails")") }
        if heldReminders > 0 { parts.append("\(heldReminders) \(heldReminders == 1 ? "reminder" : "reminders")") }
        return "That's everything." + (parts.isEmpty ? "" : " Counterphase held back " + parts.joined(separator: " and ") + " that can wait.")
    }

    /// `day(iso)`: "Wed 2 Dec".
    public static func day(_ iso: String, calendar: Calendar) -> String {
        let f = formatter("yyyy-MM-dd'T'HH:mm", calendar)
        guard let d = f.date(from: iso + "T12:00") else { return iso }
        return formatter("EEE d MMM", calendar).string(from: d)
    }

    /// A tracker's status line in the side panel: status · carrier · expected or was due.
    public static func trackerLine(_ t: Tracker, calendar: Calendar) -> String {
        var line = [t.status]
        if !t.carrier.isEmpty, t.carrier != t.merchant { line.append(t.carrier) }
        if !t.eta.isEmpty { line.append((t.late == true ? "was due " : "expected ") + day(t.eta, calendar: calendar)) }
        return line.joined(separator: " · ")
    }
}
