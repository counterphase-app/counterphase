// The runway's shape for one focus: which days show and at which of the three sizes, then the week tiles for the rest
// of the month and the month tiles. Pure and cheap (a handful of slots), so a focus move costs microseconds.

import Foundation
import CounterphaseCore

/// The three fixed sizes. Nothing tilts or scales continuously.
public enum UpcomingZoom: String, Sendable, Hashable {
    /// The focused day: about 40% of the width, agenda rows.
    case full
    /// The two days after the focus: one-line rows, "+N more".
    case summary
    /// The rest of the week: day name, coloured pips, a clash mark.
    case sliver
}

public enum RunwaySlot: Sendable, Hashable, Identifiable {
    case day(offset: Int, zoom: UpcomingZoom)
    /// Days `[start, end)` from today, within one month.
    case week(start: Int, end: Int)
    /// Days `[start, end)` from today: one calendar month (the first may start mid-month).
    case month(start: Int, end: Int)

    public var id: String {
        switch self {
        case .day(let o, _): "d\(o)"
        case .week(let s, _): "w\(s)"
        case .month(let s, _): "m\(s)"
        }
    }

    public var start: Int {
        switch self {
        case .day(let o, _): o
        case .week(let s, _), .month(let s, _): s
        }
    }

    public var end: Int {
        switch self {
        case .day(let o, _): o + 1
        case .week(_, let e), .month(_, let e): e
        }
    }

    public var zoom: UpcomingZoom? { if case .day(_, let z) = self { z } else { nil } }
    public var isTile: Bool { zoom == nil }
}

public enum UpcomingRunway {
    /// Days after the focus that are columns: 2 summaries, then slivers to a week.
    public static let daysAfterFocus = 6
    /// Days just before the focus kept as slivers once the focus has moved on (today is always kept).
    public static let daysBeforeFocus = 2
    /// Month tiles after the week tiles.
    public static let monthsAhead = 2
    /// The furthest the focus goes: a year.
    public static let maxFocus = 366

    /// The size of day `offset` with the focus on `focus`.
    public static func zoom(offset: Int, focus: Int) -> UpcomingZoom {
        switch offset - focus {
        case 0: .full
        case 1, 2: .summary
        default: .sliver
        }
    }

    /// The slots for a focus, left to right: today (kept at any distance), the days just before the focus, the focus, a
    /// week after it, week tiles to the end of that month, then month tiles.
    public static func slots(focus rawFocus: Int, today: Date, calendar base: Calendar) -> [RunwaySlot] {
        let cal = UpcomingBuckets.calendar(base)
        let focus = min(max(0, rawFocus), maxFocus)
        var out: [RunwaySlot] = []
        let first = max(0, focus - daysBeforeFocus)
        if first > 0 { out.append(.day(offset: 0, zoom: .sliver)) }
        let lastDay = focus + daysAfterFocus
        for o in first...lastDay { out.append(.day(offset: o, zoom: zoom(offset: o, focus: focus))) }

        // Week tiles: Monday-to-Sunday weeks, cut at the end of the month the tiles start in.
        var s = lastDay + 1
        let startDate = date(s, today, cal)
        let monthEnd = offset(of: cal.date(byAdding: .month, value: 1, to: monthStart(startDate, cal)) ?? startDate, today, cal)
        while s < monthEnd {
            let d = date(s, today, cal)
            let weekday = cal.component(.weekday, from: d)               // 1 Sunday … 7 Saturday
            let toMonday = (9 - weekday) % 7                             // days until next Monday (7 on a Monday)
            let e = min(s + (toMonday == 0 ? 7 : toMonday), monthEnd)
            out.append(.week(start: s, end: e))
            s = e
        }
        // Month tiles.
        for _ in 0..<monthsAhead {
            let d = date(s, today, cal)
            let next = offset(of: cal.date(byAdding: .month, value: 1, to: monthStart(d, cal)) ?? d, today, cal)
            out.append(.month(start: s, end: next))
            s = next
        }
        return out
    }

    /// How many days must be loaded for these slots.
    public static func horizon(_ slots: [RunwaySlot]) -> Int { slots.map(\.end).max() ?? 0 }

    /// Relative widths that add up to 1: the focus about 40%, each summary 14%, slivers share what is left with the
    /// "Later" column of tiles.
    public static func widths(_ slots: [RunwaySlot]) -> (full: Double, summary: Double, sliver: Double, later: Double) {
        let slivers = Double(slots.filter { $0.zoom == .sliver }.count)
        let summaries = Double(slots.filter { $0.zoom == .summary }.count)
        let raw = (full: 0.40, summary: 0.14, sliver: 0.052, later: 0.15)
        let total = raw.full + raw.summary * summaries + raw.sliver * slivers + raw.later
        return (raw.full / total, raw.summary / total, raw.sliver / total, raw.later / total)
    }

    static func date(_ offset: Int, _ today: Date, _ cal: Calendar) -> Date { cal.date(byAdding: .day, value: offset, to: today) ?? today }
    static func offset(of d: Date, _ today: Date, _ cal: Calendar) -> Int { UpcomingBuckets.dayDiff(today, d, cal) }
    static func monthStart(_ d: Date, _ cal: Calendar) -> Date { cal.date(from: cal.dateComponents([.year, .month], from: d)) ?? d }
}

/// The words on columns and tiles.
public enum UpcomingText {
    static func formatter(_ pattern: String, _ cal: Calendar) -> DateFormatter { BriefText.formatter(pattern, cal) }

    /// "Today", "Tomorrow", "Friday" (this week), else "Fri 11 Dec".
    public static func dayTitle(_ day: UpcomingDay, calendar base: Calendar) -> String {
        let cal = UpcomingBuckets.calendar(base)
        switch day.offset {
        case 0: return "Today"
        case 1: return "Tomorrow"
        case 2...6: return formatter("EEEE", cal).string(from: day.start)
        default: return formatter("EEE d MMM", cal).string(from: day.start)
        }
    }

    /// The date under the title: "Tue 1 Dec"; for later days the title already has it, so "in 9 days".
    public static func daySubtitle(_ day: UpcomingDay, calendar base: Calendar) -> String {
        let cal = UpcomingBuckets.calendar(base)
        return day.offset <= 6 ? formatter("EEE d MMM", cal).string(from: day.start) : "in \(day.offset) days"
    }

    /// A sliver's two lines: "Fri" and "4".
    public static func sliverName(_ day: UpcomingDay, calendar base: Calendar) -> (String, String) {
        let cal = UpcomingBuckets.calendar(base)
        return (formatter("EEE", cal).string(from: day.start), formatter("d", cal).string(from: day.start))
    }

    /// A week tile's range: "9–13 Dec", "28–31 Dec".
    public static func weekRange(start: Int, end: Int, today: Date, calendar base: Calendar) -> String {
        let cal = UpcomingBuckets.calendar(base)
        let a = UpcomingRunway.date(start, today, cal), b = UpcomingRunway.date(max(start, end - 1), today, cal)
        let day = formatter("d", cal), month = formatter("MMM", cal)
        if start == end - 1 { return day.string(from: a) + " " + month.string(from: a) }
        return day.string(from: a) + "–" + day.string(from: b) + " " + month.string(from: b)
    }

    /// A month tile's name: "January", "January 2028" in another year.
    public static func monthName(start: Int, today: Date, calendar base: Calendar) -> String {
        let cal = UpcomingBuckets.calendar(base)
        let d = UpcomingRunway.date(start, today, cal)
        let sameYear = cal.component(.year, from: d) == cal.component(.year, from: today)
        return formatter(sameYear ? "MMMM" : "MMMM yyyy", cal).string(from: d)
    }

    /// "18th · Launch".
    public static func milestone(_ m: (offset: Int, item: UpcomingItem), today: Date, calendar base: Calendar) -> String {
        let cal = UpcomingBuckets.calendar(base)
        let d = UpcomingRunway.date(m.offset, today, cal)
        return UpcomingSpan.ordinal(cal.component(.day, from: d)) + " · " + m.item.title
    }

    /// "09:00".
    public static func hm(_ ts: Timestamp, calendar: Calendar) -> String { BriefText.hm(ts, calendar: calendar) }

    /// "Done 09:10" today, "Done yesterday", "Done Mon 30 Nov".
    public static func doneWhen(_ ts: Timestamp, now: Date, calendar: Calendar) -> String {
        let d = Date(timeIntervalSince1970: TimeInterval(ts))
        let days = UpcomingBuckets.dayDiff(d, now, calendar)
        if days == 0 { return "Done " + hm(ts, calendar: calendar) }
        if days == 1 { return "Done yesterday" }
        return "Done " + formatter("EEE d MMM", calendar).string(from: d)
    }
}
