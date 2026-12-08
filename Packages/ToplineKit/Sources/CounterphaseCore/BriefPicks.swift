// The Brief: what a PA would tell their boss right now, and nothing more. Port of the pure part of
// tools/nc/nclib/brief.py: each panel takes a few items under a fixed cap, chosen by plain rules. Calendar,
// agents and weather are read by their adapters; the shaping of what they return is here.

import Foundation

public enum BriefPicks {
    /// `feeds`: From your feeds (3 December 2026), the feed items worth the Brief.
    public static let caps = ["mail": 3, "events": 2, "reminders": 3, "agents": 3, "shipped": 6, "feeds": 4]

    public struct MailPick: Sendable, Hashable {
        public var chosen: [MailItem]
        /// New mail beyond the cap.
        public var more: Int
        /// Open requests and pins.
        public var todo: Int
        public var recent: Int
    }

    static func live(_ i: MailItem) -> Bool { (i.later ?? 0) == 0 && i.inbox }

    /// Only new mail that matters (unseen, under two days), newest first; requests break ties for a place.
    /// Never backfilled from older mail: a quiet day shows less.
    public static func pickMail(_ items: [MailItem], cap: Int = 3) -> MailPick {
        let new = items.filter { $0.tier == .new && live($0) }
        let ranked = new.stableSorted { a, b in
            let na = a.needs == .none, nb = b.needs == .none
            return na != nb ? !na : -a.ts < -b.ts
        }
        let chosen = Array(ranked.prefix(cap)).stableSorted { -$0.ts < -$1.ts }
        return MailPick(chosen: chosen, more: Swift.max(0, new.count - cap), todo: items.filter { $0.todo && live($0) }.count,
                        recent: items.filter { $0.tier == .recent && live($0) }.count)
    }

    /// Inbox mail held back from the Brief: everything live that is not new. Mail you replied to is handled, not held.
    public static func heldMail(_ items: [MailItem]) -> Int { items.filter { live($0) && $0.tier != .new && !$0.replied }.count }

    /// Only what is overdue or due today. A repeating routine shows from an hour before its time; once its time has
    /// passed it stays for the hour, or, given `sameDay`, until the end of that day while not done (owner, 3 December
    /// 2026: an 8 pm routine missed at 11 pm still belongs on today's Brief). Without `sameDay`: the original rule.
    public static func pickReminders(_ items: [ReminderItem], cap: Int = 3, now: Timestamp, sameDay: Calendar? = nil) -> ([ReminderItem], Int) {
        func routineShows(_ due: Timestamp) -> Bool {
            if abs(due - now) <= 3600 { return true }
            guard due < now, let cal = sameDay else { return false }
            return cal.isDate(Date(timeIntervalSince1970: TimeInterval(due)), inSameDayAs: Date(timeIntervalSince1970: TimeInterval(now)))
        }
        let due = items.filter { i in
            i.matters && i.tier == .new && i.rank <= 1 && (!i.repeats || ((i.due ?? 0) != 0 && routineShows(i.due!)))
        }
        return (Array(due.prefix(cap)), Swift.max(0, due.count - cap))
    }

    // MARK: calendar events

    public struct Event: Codable, Sendable, Hashable {
        public var id: String
        public var title: String
        public var start: Timestamp
        public var end: Timestamp
        public var location: String
        public var calendar: String
        public var url: String
        public var color: String
        /// A repeating event: the weekdays its series falls on (EventWeekdays numbers); nil when it does not repeat.
        public var repeatDays: [Int]? = nil
    }

    static let colour = PyRegex(#"#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?"#)

    static func iso(_ v: JSONValue?, _ tz: TimeZone) -> Double? {
        guard let v, v.truthy else { return nil }
        return pyISOTimestamp(v.pyStr, in: tz)
    }

    /// Timed events that have not ended, soonest first; all-day entries are left to the Calendar app.
    public static func events(_ raw: JSONValue, now: Timestamp, cap: Int = 2, timeZone tz: TimeZone) -> [Event] {
        let list: [JSONValue]
        switch raw {
        case .array(let a): list = a
        default: if case .array(let a)? = raw["events"] { list = a } else { list = [] }
        }
        var out: [Event] = []
        for e in list {
            if e["all_day"]?.truthy == true || e["allDay"]?.truthy == true { continue }
            let start = iso(firstTruthy(e["start_date"], e["startDate"], e["start"]), tz)
            let end = iso(firstTruthy(e["end_date"], e["end"]), tz)
            guard let start else { continue }
            if (end.flatMap { $0 == 0 ? nil : $0 } ?? start) <= Double(now) { continue }
            let cal = e["calendar"]
            let url = firstTruthy(e["conference_url"], e["url"])?.truthy == true ? firstTruthy(e["conference_url"], e["url"])!.pyStr : ""
            var calColour: JSONValue? = nil
            if case .object(let o)? = cal { calColour = o["color"] }
            let c = firstTruthy(e["color"], e["calendar_color"], calColour).flatMap { $0.truthy ? $0.pyStr : nil } ?? ""
            let calName: String
            if case .object(let o)? = cal { calName = o["name"].flatMap { $0.truthy ? $0.pyStr : nil } ?? "" }
            else { calName = cal.flatMap { $0.truthy ? $0.pyStr : nil } ?? "" }
            let title = e["title"].flatMap { $0.truthy ? $0.pyStr : nil } ?? "(no title)"
            let id = (e["id"].flatMap { $0.truthy ? $0.pyStr : nil } ?? "") + ":" + String(Int(start))
            var days: [Int]? = nil
            if case .array(let a)? = e["repeat_days"] {
                let read = EventWeekdays.sorted(a.compactMap { if case .number(let n) = $0 { Int(n) } else { nil } })
                days = read.isEmpty ? nil : read
            }
            out.append(Event(id: id, title: title, start: Int(start), end: Int(end.flatMap { $0 == 0 ? nil : $0 } ?? start),
                             location: (e["location"].flatMap { $0.truthy ? $0.pyStr : nil } ?? "").pyPrefix(120), calendar: calName,
                             url: url.pyStartsWith("https://") ? url : "", color: colour.fullMatch(c) != nil ? c.pyPrefix(7) : "",
                             repeatDays: days))
        }
        return Array(out.stableSorted { $0.start < $1.start }.prefix(cap))
    }

    // MARK: agents (T3 Code threads, read-only)

    public struct AgentRow: Codable, Sendable, Hashable {
        public var threadId: String
        public var title: String?
        public var project: String?
        public var status: String?
        public var asks: Int?
        public var done: String?
        public var updatedAt: String?
        enum CodingKeys: String, CodingKey { case title, project, status, asks, done, threadId = "thread_id", updatedAt = "updated_at" }
    }

    public struct Agent: Codable, Sendable, Hashable {
        public var id: String
        public var title: String
        public var project: String
        public var state: String
        public var rank: Int
        public var ts: Timestamp
    }

    static let liveStates: Set<String> = ["queued", "preparing", "starting", "running", "waiting"]

    /// Agent threads: waiting on you, stopped, working, finished. Returns the capped list and how many more.
    public static func agents(_ rows: [AgentRow], now: Timestamp, cap: Int = 3, timeZone tz: TimeZone) -> (items: [Agent], more: Int) {
        let n = Double(now)
        var out: [Agent] = []
        for r in rows {
            let st = r.status ?? ""
            let done = r.done.flatMap { $0.isEmpty ? nil : pyISOTimestamp($0, in: tz) } ?? 0
            let ts = r.updatedAt.flatMap { $0.isEmpty ? nil : pyISOTimestamp($0, in: tz) } ?? 0
            let rank: Int, label: String
            if (r.asks ?? 0) != 0 { (rank, label) = (0, "Waiting on you") }
            else if (st == "failed" || st == "interrupted") && n - (done != 0 ? done : ts) < 86400 { (rank, label) = (1, "Stopped") }
            else if liveStates.contains(st) { (rank, label) = (2, "Working") }
            else if st == "completed" && done != 0 && n - done < 6 * 3600 { (rank, label) = (3, "Finished") }
            else { continue }
            out.append(Agent(id: r.threadId, title: (r.title ?? "").isEmpty ? "(untitled)" : r.title!, project: r.project ?? "",
                             state: label, rank: rank, ts: Int(done != 0 ? done : ts)))
        }
        out = out.stableSorted { a, b in a.rank != b.rank ? a.rank < b.rank : -a.ts < -b.ts }
        return (Array(out.prefix(cap)), Swift.max(0, out.count - cap))
    }
}
