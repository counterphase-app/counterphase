// Upcoming (slice 1, 3 December 2026; docs/proposals/2026-12-02-upcoming-timeline.md): everything with a date,
// bucketed by day once, off the main thread, so moving the focus only picks columns from a ready index.
// Pure: events, reminders and parcels in; days, the "Still due" line, clashes and the week and month summaries out.

import Foundation
import CounterphaseCore
import CounterphaseMail

/// What a row is; also its colour cue (pips on a sliver).
public enum UpcomingKind: String, Sendable, Hashable, CaseIterable {
    /// A timed event.
    case event
    /// An all-day event, on every day it covers.
    case allDay
    case reminder
    /// A parcel with an expected date (Tracking).
    case parcel
    /// Track (W): a mail's check-in day ("Check: Acme Repairs"), or an action tracker without its reminder on the list.
    case followUp
}

/// One thing on a day.
public struct UpcomingItem: Identifiable, Sendable, Hashable {
    /// "e:<event id>:<start>", "r:<reminder id>", "p:<tracker key>". Unique within a day.
    public var id: String
    public var kind: UpcomingKind
    public var title: String
    /// Nil: any time that day (all-day events, date-only reminders, parcels).
    public var start: Timestamp?
    public var end: Timestamp?
    /// The calendar, list or carrier, shown quietly after the title.
    public var detail: String
    /// The calendar's `#RRGGBB`, or empty.
    public var color: String
    /// A reminder past its time, or a parcel past its expected day.
    public var overdue: Bool
    public var event: BriefEvent?
    public var reminder: ReminderItem?
    public var parcel: Tracker?
    /// Track (W): the tracker this row stands for.
    public var followUp: MailFollowUp?
    /// When a reminder was ticked off (Show completed): it is struck through and never counted. Nil while open.
    public var completedAt: Timestamp?
    /// An event today that has already ended (Show completed): dimmed, never struck through, never counted.
    public var ended: Bool

    public init(id: String, kind: UpcomingKind, title: String, start: Timestamp? = nil, end: Timestamp? = nil, detail: String = "",
                color: String = "", overdue: Bool = false, event: BriefEvent? = nil, reminder: ReminderItem? = nil, parcel: Tracker? = nil,
                completedAt: Timestamp? = nil, ended: Bool = false, followUp: MailFollowUp? = nil) {
        self.id = id; self.kind = kind; self.title = title; self.start = start; self.end = end; self.detail = detail
        self.color = color; self.overdue = overdue; self.event = event; self.reminder = reminder; self.parcel = parcel
        self.completedAt = completedAt; self.ended = ended; self.followUp = followUp
    }

    public var isTimed: Bool { start != nil }
    /// A ticked-off reminder.
    public var isDone: Bool { completedAt != nil }
    /// Done or ended: shown quietly, left out of every count, clash and milestone.
    public var isPast: Bool { completedAt != nil || ended }
}

/// One day: timed items in time order, then the "any time" tray.
public struct UpcomingDay: Sendable, Hashable, Identifiable {
    /// Days from today: 0 is today.
    public var offset: Int
    public var start: Date
    public var timed: [UpcomingItem] = []
    public var anyTime: [UpcomingItem] = []
    /// Ids of timed events that overlap another timed event that day.
    public var clashes: Set<String> = []
    /// Overlapping pairs: "2 clashes".
    public var clashPairs = 0

    public var id: Int { offset }
    public var items: [UpcomingItem] { timed + anyTime }
    public var isEmpty: Bool { timed.isEmpty && anyTime.isEmpty }
    public var hasClash: Bool { !clashes.isEmpty }

    public func count(_ kind: UpcomingKind) -> Int { items.reduce(0) { $0 + ($1.kind == kind ? 1 : 0) } }
}

/// The days Upcoming has read, from today on, contiguous.
public struct UpcomingIndex: Sendable, Equatable {
    public var today: Date
    public var days: [UpcomingDay]
    /// Overdue reminders and late parcels: today's "Still due" line. There is no past to browse.
    public var stillDue: [UpcomingItem]
    /// Show completed: reminders due on an earlier day and ticked off today, struck through under "Still due" (where
    /// they were). Never counted.
    public var stillDueDone: [UpcomingItem]

    public init(today: Date, days: [UpcomingDay] = [], stillDue: [UpcomingItem] = [], stillDueDone: [UpcomingItem] = []) {
        self.today = today; self.days = days; self.stillDue = stillDue; self.stillDueDone = stillDueDone
    }

    public static func == (a: UpcomingIndex, b: UpcomingIndex) -> Bool {
        a.today == b.today && a.days == b.days && a.stillDue == b.stillDue && a.stillDueDone == b.stillDueDone
    }

    /// Days covered.
    public var loadedDays: Int { days.count }

    public func day(_ offset: Int) -> UpcomingDay? { days.indices.contains(offset) ? days[offset] : nil }

    /// Days `[from, to)` that are loaded.
    public func days(_ from: Int, _ to: Int) -> ArraySlice<UpcomingDay> {
        let a = max(0, min(from, days.count)), b = max(a, min(to, days.count))
        return days[a..<b]
    }
}

public enum UpcomingBuckets {
    /// A calendar for day arithmetic: Monday-first weeks, British names.
    public static func calendar(_ base: Calendar) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = base.timeZone
        c.locale = Locale(identifier: "en_GB")
        c.firstWeekday = 2
        return c
    }

    /// Whole days from `from`'s day to `to`'s day (negative in the past).
    static func dayDiff(_ from: Date, _ to: Date, _ cal: Calendar) -> Int {
        cal.dateComponents([.day], from: cal.startOfDay(for: from), to: cal.startOfDay(for: to)).day ?? 0
    }

    /// Which day a moment falls on, by binary search over the days' starts (worked out once, daylight saving
    /// included), instead of calendar arithmetic per item. Outside the range it falls back to the calendar.
    struct DayLocator {
        let today: Date
        let cal: Calendar
        /// `days + 1` boundaries: the start of each day and the end of the last.
        let starts: [TimeInterval]

        init(today: Date, days: Int, cal: Calendar) {
            self.today = today; self.cal = cal
            starts = (0...max(0, days)).map { (cal.date(byAdding: .day, value: $0, to: today) ?? today).timeIntervalSince1970 }
        }

        var count: Int { starts.count - 1 }

        func offset(_ d: Date) -> Int {
            let t = d.timeIntervalSince1970
            guard let first = starts.first, let last = starts.last, t >= first, t < last else { return dayDiff(today, d, cal) }
            var lo = 0, hi = starts.count - 1          // starts[lo] <= t < starts[hi]
            while hi - lo > 1 {
                let mid = (lo + hi) / 2
                if starts[mid] <= t { lo = mid } else { hi = mid }
            }
            return lo
        }
    }

    /// The event id the Brief and its travel times use (`BriefPicks.events`): "<id>:<start>".
    public static func briefID(_ e: EventRecord) -> String { e.id + ":" + String(Int(e.start.timeIntervalSince1970)) }

    static func parcelETA(_ tracker: Tracker, calendar: Calendar) -> Date? {
        guard let eta = PyDate(iso: tracker.eta) else { return nil }
        return calendar.date(from: DateComponents(year: eta.year, month: eta.month, day: eta.day))
    }

    /// Buckets everything into `days` days from today. Ended events are left out (no past); timed events sit on their
    /// start day (one that began before today and is still running sits on today); all-day events sit on every day they
    /// cover. Reminders: overdue ones go to "Still due", a due time of midnight means "any time that day", snoozed
    /// and undated ones are not on the runway. Parcels sit on their expected day; a late one is still due.
    ///
    /// Show completed ("in place"): `completed` reminders sit struck through on the day they were due, or on the day
    /// they were completed when they had no date; one due on an earlier day and ticked off today stays under "Still
    /// due"; anything else in the past is only in the Completed section. `showEnded` keeps today's ended events, dimmed.
    public static func build(events: [EventRecord], reminders: [ReminderItem], parcels: [Tracker], now: Date, days: Int,
                             calendar base: Calendar, completed: [CompletedReminder] = [], showEnded: Bool = false,
                             followUps: [MailFollowUp] = []) -> UpcomingIndex {
        let cal = calendar(base)
        let today = cal.startOfDay(for: now)
        let n = max(0, days)
        var out: [UpcomingDay] = (0..<n).map { i in UpcomingDay(offset: i, start: cal.date(byAdding: .day, value: i, to: today) ?? today) }
        var stillDue: [UpcomingItem] = [], stillDueDone: [UpcomingItem] = []
        let nowTs = Timestamp(now.timeIntervalSince1970)
        let locate = DayLocator(today: today, days: n, cal: cal)
        let series = EventRecord.seriesDays(events, calendar: cal)

        for e in events {
            let start = Timestamp(e.start.timeIntervalSince1970), end = Timestamp(e.end.timeIntervalSince1970)
            let brief = BriefEvent(id: briefID(e), title: e.title, start: start, end: end, location: e.location, calendar: e.calendar,
                                   url: e.meetingLink, color: e.colour, allDay: e.allDay, repeatDays: series[e.seriesKey] ?? [])
            let title = e.title.isEmpty ? "(no title)" : e.title
            if e.allDay {
                // EventKit's all-day end is the next midnight (exclusive); a zero-length one still covers its day.
                let first = max(0, locate.offset(e.start))
                let lastInstant = e.end > e.start ? e.end.addingTimeInterval(-1) : e.start
                let last = min(n - 1, locate.offset(lastInstant))
                guard first <= last else { continue }
                for d in first...last {
                    out[d].anyTime.append(UpcomingItem(id: "a:" + brief.id, kind: .allDay, title: title, detail: e.calendar,
                                                       color: e.colour, event: brief))
                }
            } else {
                let ended = !(end > nowTs || (end == start && start >= nowTs))
                // Ended: no past, unless Show completed keeps today's, dimmed.
                guard !ended || (showEnded && n > 0 && locate.offset(e.start) == 0) else { continue }
                let d = max(0, locate.offset(e.start))
                guard d < n else { continue }
                let place = BriefLocation.clean(e.location, url: e.meetingLink)
                out[d].timed.append(UpcomingItem(id: "e:" + brief.id, kind: .event, title: title, start: start, end: end,
                                                 detail: place.isEmpty ? e.calendar : place, color: e.colour, event: brief, ended: ended))
            }
        }

        for r in reminders where (r.later ?? 0) == 0 {
            guard let due = r.due, due != 0 else { continue }
            let date = Date(timeIntervalSince1970: TimeInterval(due))
            let d = locate.offset(date)
            let untimed = d >= 0 && d < n ? date.timeIntervalSince1970 == locate.starts[d]
                : cal.component(.hour, from: date) == 0 && cal.component(.minute, from: date) == 0
            var item = UpcomingItem(id: "r:" + r.id, kind: .reminder, title: r.title, start: untimed ? nil : due,
                                    detail: r.list, reminder: r)
            if d < 0 {
                item.overdue = true
                stillDue.append(item)
                continue
            }
            guard d < n else { continue }
            item.overdue = !untimed && due < nowTs
            if untimed { out[d].anyTime.append(item) } else { out[d].timed.append(item) }
        }

        for c in completed {
            let r = c.item
            var item = UpcomingItem(id: "c:" + r.id, kind: .reminder, title: r.title, detail: r.list, reminder: r, completedAt: c.completed)
            let doneDay = locate.offset(Date(timeIntervalSince1970: TimeInterval(c.completed)))
            guard let due = r.due, due != 0 else {
                if doneDay == 0, n > 0 { out[0].anyTime.append(item) }                 // no date: the day it was done
                continue
            }
            let date = Date(timeIntervalSince1970: TimeInterval(due))
            let d = locate.offset(date)
            if d < 0 {
                if doneDay == 0 { stillDueDone.append(item) }                           // cleared from "Still due" today
                continue
            }
            guard d < n else { continue }
            let untimed = date.timeIntervalSince1970 == locate.starts[d]
            item.start = untimed ? nil : due
            if untimed { out[d].anyTime.append(item) } else { out[d].timed.append(item) }
        }

        for t in parcels where t.kind == "delivery" && !t.delivered {
            guard let date = parcelETA(t, calendar: cal) else { continue }
            let d = locate.offset(date)
            var item = UpcomingItem(id: "p:" + t.key, kind: .parcel, title: t.title.isEmpty ? "A parcel" : t.title, detail: t.carrier.isEmpty ? t.status : t.carrier, parcel: t)
            if d < 0 {
                item.overdue = true
                stillDue.append(item)
            } else if d < n {
                out[d].anyTime.append(item)
            }
        }

        // Track (W): a tracker sits in the any-time tray on its check-in day; a missed one is still due. An action
        // tracker whose reminder is on the list already shows as that reminder. Left out of clashes and day counts.
        let listed = Set(reminders.map(\.id))
        for f in followUps where f.isOpen {
            if f.mode == .action, let rid = f.reminderID, listed.contains(rid) { continue }
            let d = locate.offset(Date(timeIntervalSince1970: TimeInterval(f.dueAt)))
            let title = f.mode == .waitingForReply
                ? "Check: \(f.who)" + (f.subject.isEmpty ? "" : ", " + f.subject)
                : (f.note.isEmpty ? f.subject : f.note)
            var item = UpcomingItem(id: "f:\(f.id)", kind: .followUp, title: title,
                                    detail: f.mode == .waitingForReply ? "Waiting on a reply" : "From a mail", followUp: f)
            if d < 0 {
                item.overdue = true
                stillDue.append(item)
            } else if d < n {
                out[d].anyTime.append(item)
            }
        }

        for i in out.indices {
            out[i].timed.sort { a, b in
                let sa = a.start ?? 0, sb = b.start ?? 0
                if sa != sb { return sa < sb }
                if a.kind != b.kind { return a.kind == .event }
                return a.title < b.title
            }
            out[i].anyTime.sort { a, b in
                if a.isDone != b.isDone { return !a.isDone }                          // ticked off after the open ones
                let ka = anyTimeOrder(a.kind), kb = anyTimeOrder(b.kind)
                return ka != kb ? ka < kb : a.title.localizedStandardCompare(b.title) == .orderedAscending
            }
            (out[i].clashes, out[i].clashPairs) = clashPairs(out[i].timed)
        }
        stillDue.sort { ($0.reminder?.due ?? 0, $0.title) < ($1.reminder?.due ?? 0, $1.title) }
        stillDueDone.sort { ($0.completedAt ?? 0, $0.title) > ($1.completedAt ?? 0, $1.title) }
        return UpcomingIndex(today: today, days: out, stillDue: stillDue, stillDueDone: stillDueDone)
    }

    static func anyTimeOrder(_ k: UpcomingKind) -> Int {
        switch k {
        case .allDay: 0
        case .reminder: 1
        case .parcel: 2
        case .followUp: 3
        case .event: 4
        }
    }

    /// Timed events that overlap another (a start before the other's end, both ways). Touching ends do not clash;
    /// reminders never clash.
    public static func clashes(_ timed: [UpcomingItem]) -> Set<String> { clashPairs(timed).ids }

    /// The clashing ids and how many overlapping pairs there are. A sweep in start order: each event is compared only
    /// with the ones still running when it starts.
    public static func clashPairs(_ timed: [UpcomingItem]) -> (ids: Set<String>, pairs: Int) {
        let events = timed.filter { $0.kind == .event && $0.start != nil && !$0.ended }.sorted { ($0.start ?? 0) < ($1.start ?? 0) }
        var ids: Set<String> = []
        var pairs = 0
        var active: [UpcomingItem] = []
        for e in events {
            let s = e.start ?? 0
            active.removeAll { ($0.end ?? $0.start ?? 0) <= s }
            if (e.end ?? s) > s {
                for a in active {
                    ids.insert(a.id); ids.insert(e.id)
                    pairs += 1
                }
                active.append(e)
            }
        }
        return (ids, pairs)
    }

    /// The first time after which the day is free, when its last timed event ends before the evening: "Free after
    /// 15:00". Nil for an empty day (it says "Nothing planned") or a full one.
    public static func freeAfter(_ day: UpcomingDay, now: Date, calendar base: Calendar) -> Timestamp? {
        let cal = calendar(base)
        let events = day.timed.filter { $0.kind == .event && !$0.ended }
        guard let last = events.compactMap({ $0.end ?? $0.start }).max() else { return nil }
        let evening = cal.date(bySettingHour: 18, minute: 0, second: 0, of: day.start).map { Timestamp($0.timeIntervalSince1970) } ?? last
        let nowTs = Timestamp(now.timeIntervalSince1970)
        return last < evening && last > nowTs ? last : nil
    }
}

// MARK: - Week and month tiles

/// A tile beyond the week: a span of days with its counts and one milestone.
public struct UpcomingSpan: Sendable, Hashable {
    public var events = 0
    public var reminders = 0
    public var parcels = 0
    /// The span's notable item and its day, "18th · Launch".
    public var milestone: (offset: Int, item: UpcomingItem)?
    /// Every day of the span is loaded.
    public var complete = true

    public static func == (a: UpcomingSpan, b: UpcomingSpan) -> Bool {
        a.events == b.events && a.reminders == b.reminders && a.parcels == b.parcels && a.complete == b.complete
            && a.milestone?.offset == b.milestone?.offset && a.milestone?.item == b.milestone?.item
    }
    public func hash(into h: inout Hasher) { h.combine(events); h.combine(reminders); h.combine(parcels); h.combine(milestone?.item.id) }

    public var isEmpty: Bool { events == 0 && reminders == 0 && parcels == 0 }

    /// "4 events · 2 reminders", or "Nothing planned".
    public var countText: String {
        var parts: [String] = []
        func add(_ n: Int, _ one: String, _ many: String) { if n > 0 { parts.append("\(n) \(n == 1 ? one : many)") } }
        add(events, "event", "events"); add(reminders, "reminder", "reminders"); add(parcels, "parcel", "parcels")
        return parts.isEmpty ? "Nothing planned" : parts.joined(separator: " · ")
    }

    /// Counts and the milestone over loaded days `[from, to)`. The milestone is the first all-day event (a trip, a
    /// launch, a birthday), else the first long event (three hours or more), else the first dated reminder.
    public static func summarise(_ index: UpcomingIndex, from: Int, to: Int) -> UpcomingSpan {
        var s = UpcomingSpan()
        s.complete = to <= index.loadedDays
        var seenAllDay: Set<String> = []
        var allDay: (Int, UpcomingItem)?, long: (Int, UpcomingItem)?, reminder: (Int, UpcomingItem)?
        for day in index.days(from, to) {
            for it in day.items where !it.isPast {
                switch it.kind {
                case .event:
                    s.events += 1
                    if long == nil, let a = it.start, let b = it.end, b - a >= 3 * 3600 { long = (day.offset, it) }
                case .allDay:
                    if seenAllDay.insert(it.id).inserted { s.events += 1 }
                    if allDay == nil { allDay = (day.offset, it) }
                case .reminder:
                    s.reminders += 1
                    if reminder == nil { reminder = (day.offset, it) }
                case .parcel:
                    s.parcels += 1
                case .followUp:
                    break
                }
            }
        }
        s.milestone = (allDay ?? long ?? reminder).map { (offset: $0.0, item: $0.1) }
        return s
    }

    /// "18th", "1st", "22nd", "3rd".
    public static func ordinal(_ day: Int) -> String {
        let suffix: String
        switch (day % 100, day % 10) {
        case (11...13, _): suffix = "th"
        case (_, 1): suffix = "st"
        case (_, 2): suffix = "nd"
        case (_, 3): suffix = "rd"
        default: suffix = "th"
        }
        return "\(day)\(suffix)"
    }
}
