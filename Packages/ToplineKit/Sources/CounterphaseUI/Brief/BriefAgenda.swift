// The Brief's agenda (owner, 2 December 2026): events and due reminders as one row each, grouped by day, with one
// emphasised "soon" row. The rules here are pure so tests pin them: grouping, which event is soon, the countdown,
// the short location, which of the lower sections show, and how many reminders the closing line says were held back.

import Foundation
import CounterphaseCore

/// One day of the agenda, in screen order. Reminders are always today's (they are overdue or due today).
public struct BriefAgendaDay: Equatable, Sendable {
    /// Days from today: 0 today, 1 tomorrow.
    public var offset: Int
    /// The day's start.
    public var start: Timestamp
    public var cards: [BriefCard]
}

public enum BriefAgenda {
    /// How far ahead an event counts as soon.
    public static let soonWindow: Timestamp = 30 * 60

    static func calendar(_ tz: TimeZone) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        c.locale = Locale(identifier: "en_GB")
        return c
    }

    /// Days between today and `ts`; an event that started before today counts as today.
    static func offset(_ ts: Timestamp, now: Timestamp, calendar: Calendar) -> Int {
        let a = calendar.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(now)))
        let b = calendar.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(ts)))
        return max(0, calendar.dateComponents([.day], from: a, to: b).day ?? 0)
    }

    /// Events by day, soonest first; today's reminders follow today's events.
    public static func days(events: [BriefEvent], reminders: [ReminderItem], now: Timestamp, timeZone tz: TimeZone) -> [BriefAgendaDay] {
        let cal = calendar(tz)
        var byDay: [Int: [BriefCard]] = [:]
        for e in events.sorted(by: { $0.start < $1.start }) {
            byDay[offset(e.start, now: now, calendar: cal), default: []].append(.event(e))
        }
        if !reminders.isEmpty { byDay[0, default: []] += reminders.map(BriefCard.reminder) }
        let today = cal.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(now)))
        return byDay.keys.sorted().map { n in
            let start = cal.date(byAdding: .day, value: n, to: today) ?? today
            return BriefAgendaDay(offset: n, start: Timestamp(start.timeIntervalSince1970), cards: byDay[n]!)
        }
    }

    /// The one event that gets the emphasised row: happening now or starting within 30 minutes. With several, the one
    /// whose start is nearest to now (a meeting in five minutes beats a block that began two hours ago); ties go to the
    /// earlier start.
    public static func soon(_ events: [BriefEvent], now: Timestamp) -> BriefEvent? {
        events
            .filter { e in (e.start <= now && now < e.end) || (e.start > now && e.start - now <= soonWindow) }
            .min { a, b in
                let da = abs(a.start - now), db = abs(b.start - now)
                return da != db ? da < db : a.start < b.start
            }
    }

    /// The soon row's countdown: "in 12 min", "now · ends 09:00".
    public static func countdown(_ e: BriefEvent, now: Timestamp, calendar: Calendar) -> String {
        if e.start <= now { return "now · ends " + BriefText.hm(e.end, calendar: calendar) }
        let m = max(1, Int((Double(e.start - now) / 60).rounded(.up)))
        return "in \(m) min"
    }

    /// The day's label above its rows: "Today", "Tomorrow · Thu 3 Dec", "Fri 4 Dec".
    public static func dayLabel(_ day: BriefAgendaDay, calendar: Calendar) -> String {
        let date = BriefText.formatter("EEE d MMM", calendar).string(from: Date(timeIntervalSince1970: TimeInterval(day.start)))
        switch day.offset {
        case 0: return "Today"
        case 1: return "Tomorrow · " + date
        default: return date
        }
    }

    /// Labels show when the agenda spans more than one day, or its only day is not today (the heading says Today).
    public static func showsDayLabels(_ days: [BriefAgendaDay]) -> Bool { days.count > 1 || days.first.map { $0.offset != 0 } ?? false }

    /// The closing line's held-back reminders (owner, 2 December 2026): only those that are relevant now and that the
    /// Brief did not show. Relevant means overdue (still inside the freshness window; older ones have gone quiet) or
    /// due today or tomorrow. Undated, later-dated and snoozed reminders never count, nor a routine that is simply due
    /// later today or tomorrow (it shows in the hour around its time).
    public static func heldReminders(_ all: [ReminderItem], shown: [ReminderItem], now: Timestamp, timeZone tz: TimeZone) -> Int {
        let cal = calendar(tz)
        let shownIDs = Set(shown.map(\.id))
        return all.filter { r in
            guard !shownIDs.contains(r.id), (r.later ?? 0) == 0, let due = r.due, due != 0 else { return false }
            let overdue = due < now && r.rank == 0 && r.tier == .new
            if overdue { return true }
            if r.repeats || due < now { return false }
            return offset(due, now: now, calendar: cal) <= 1
        }.count
    }
}

/// A calendar location as the row shows it. Meeting services are named in one word ("Microsoft Teams Meeting;
/// TEAM-AS-HK-…" → "Teams"); a room or address keeps its first part. The full text is the row's tooltip.
public enum BriefLocation {
    static let services: [(name: String, markers: [String])] = [
        ("Teams", ["microsoft teams", "teams.microsoft.com", "teams.live.com"]),
        ("Zoom", ["zoom meeting", "zoom.us", "zoom.com", "zoomgov.com"]),
        ("Meet", ["google meet", "meet.google.com"]),
        ("Webex", ["webex"]),
        ("FaceTime", ["facetime"]),
        ("Slack huddle", ["slack.com/huddle", "slack huddle"]),
    ]

    /// The meeting service named in `text`, if any.
    public static func service(_ text: String) -> String? {
        let t = text.lowercased()
        return services.first { $0.markers.contains { t.contains($0) } }?.name
    }

    /// The short form; empty when there is nothing worth showing. A join link alone names its service.
    public static func clean(_ location: String, url: String = "") -> String {
        let raw = location.trimmingCharacters(in: .whitespacesAndNewlines)
        if let s = service(raw) { return s }
        let parts = raw.components(separatedBy: CharacterSet(charactersIn: ";\n\r"))
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        if let first = parts.first {
            if let u = URL(string: first), let scheme = u.scheme, scheme.hasPrefix("http"), let host = u.host() {
                return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
            }
            return first
        }
        return service(url) ?? ""
    }
}

/// Which of the Brief's lower sections show (owner, 2 December 2026). Empty sections are left out; when neither agents
/// nor feeds are set up, one quiet line at the bottom points to Settings. Send to agent lives on ⇧⌘K and the menu.
public struct BriefExtras: Equatable, Sendable {
    /// Coding agents with something that needs you.
    public var agentItems = false
    /// Personal agents' questions or digests.
    public var personalPosts = false
    /// Any agent source, personal agent or Send to agent connection is set up.
    public var agentsSetUp = false
    /// Out there has feeds (its line is then today's picks, or that nothing is new).
    public var feedsSetUp = false
    /// A request sent to an agent is in flight, or its answer has not been seen.
    public var sentRequests = false

    public init(agentItems: Bool = false, personalPosts: Bool = false, agentsSetUp: Bool = false, feedsSetUp: Bool = false,
                sentRequests: Bool = false) {
        self.agentItems = agentItems; self.personalPosts = personalPosts; self.agentsSetUp = agentsSetUp; self.feedsSetUp = feedsSetUp
        self.sentRequests = sentRequests
    }

    public var showsAgents: Bool { agentItems || personalPosts || sentRequests }
    public var showsWorld: Bool { feedsSetUp }
    public var showsSetupHint: Bool { !agentsSetUp && !feedsSetUp && !agentItems && !personalPosts && !sentRequests }
}
