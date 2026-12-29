// Calendar events for the Brief: timed events of today and tomorrow that have not ended, with calendar name and
// colour, location and an https meeting link. Read-only. The shaping is `BriefPicks.events` (M1). Owner: M7.

import Foundation
import CounterphaseCore

public struct EventRecord: Sendable, Hashable {
    public var id: String
    public var title: String
    public var start: Date
    public var end: Date
    public var allDay: Bool
    public var location: String
    public var calendar: String
    /// `#RRGGBB`, or empty.
    public var colour: String
    public var url: URL?
    public var notes: String
    /// A repeating event: the weekdays its rule falls on (1 Sunday … 7 Saturday), as EventKit says. Empty when it
    /// does not repeat.
    public var repeatDays: [Int]

    public init(id: String, title: String, start: Date, end: Date, allDay: Bool = false, location: String = "", calendar: String = "",
                colour: String = "", url: URL? = nil, notes: String = "", repeatDays: [Int] = []) {
        self.id = id; self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.location = location
        self.calendar = calendar; self.colour = colour; self.url = url; self.notes = notes; self.repeatDays = repeatDays
    }

    /// The series a weekday rule names: its calendar and title (RuleTarget.series).
    public var seriesKey: String { RuleTarget.series(title: title, calendar: calendar).key }

    /// Per series, the weekdays it falls on: the rule's days and every weekday it was seen on. Only series that repeat
    /// (a recurrence rule, or two timed occurrences with the same calendar and title) are listed.
    public static func seriesDays(_ events: [EventRecord], calendar: Calendar) -> [String: [Int]] {
        var days: [String: Set<Int>] = [:], seen: [String: Int] = [:], ruled = Set<String>()
        for e in events where !e.allDay {
            let k = e.seriesKey
            days[k, default: []].formUnion(e.repeatDays)
            days[k, default: []].insert(calendar.component(.weekday, from: e.start))
            seen[k, default: 0] += 1
            if !e.repeatDays.isEmpty { ruled.insert(k) }
        }
        return days.filter { k, _ in ruled.contains(k) || (seen[k] ?? 0) >= 2 }.mapValues { EventWeekdays.sorted($0) }
    }

    /// The meeting link: the event's URL when https, else the first https link to a known meeting service in the
    /// location or notes.
    public var meetingLink: String {
        if let url, url.scheme == "https" { return url.absoluteString }
        for text in [location, notes] {
            for word in text.split(whereSeparator: { $0.isWhitespace || $0 == "<" || $0 == ">" || $0 == "\"" }) {
                let w = String(word)
                guard w.hasPrefix("https://"), let u = URL(string: w), let host = u.host?.lowercased() else { continue }
                if Self.meetingHosts.contains(where: { host == $0 || host.hasSuffix("." + $0) }) { return w }
            }
        }
        return ""
    }

    static let meetingHosts = ["zoom.us", "meet.google.com", "teams.microsoft.com", "teams.live.com", "webex.com", "whereby.com",
                               "facetime.apple.com"]

    /// The event in the shape `BriefPicks.events` reads (ical's JSON), with its series' weekdays when it repeats.
    func json(repeatDays: [Int] = []) -> JSONValue {
        var o: [String: JSONValue] = [
            "id": .string(id), "title": .string(title),
            "start_date": .string(ReminderRecord.stamp(start)), "end_date": .string(ReminderRecord.stamp(end)),
            "all_day": .bool(allDay), "location": .string(location),
            "calendar": .object(["name": .string(calendar), "color": .string(colour)]),
            "conference_url": .string(meetingLink),
        ]
        if !repeatDays.isEmpty { o["repeat_days"] = .array(repeatDays.map { .number(Double($0)) }) }
        return .object(o)
    }
}

public protocol EventStore: Sendable {
    func permission() async -> EventKitPermission
    func requestAccess() async -> EventKitPermission
    func events(from: Date, to: Date) async throws -> [EventRecord]
    /// Fires when Calendar changes outside the app.
    func changes() async -> AsyncStream<Void>
    /// Counterphase's own (local) events in `[from, to)`, readable whatever Calendar's permission. Empty by default.
    func localEvents(from: Date, to: Date) async -> [EventRecord]
}

extension EventStore {
    /// A store that never changes on its own (fixtures): a stream that never yields.
    public func changes() async -> AsyncStream<Void> { AsyncStream { _ in } }
    public func localEvents(from: Date, to: Date) async -> [EventRecord] { [] }
}

public actor EventsSource {
    private let store: any EventStore
    private let timeZone: TimeZone
    private let clock: @Sendable () -> Date

    public init(store: any EventStore, timeZone: TimeZone = .current, clock: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store; self.timeZone = timeZone; self.clock = clock
    }

    public func permission() async -> EventKitPermission { await store.permission() }

    /// Calendar changed outside the app: read the bounded window again.
    public func changes() async -> AsyncStream<Void> { await store.changes() }

    public func requestAccess() async -> EventKitPermission {
        let p = await store.permission()
        return p == .notDetermined ? await store.requestAccess() : p
    }

    /// Timed events of today and tomorrow that have not ended, soonest first. `cap` as in `BriefPicks.caps`. Two weeks
    /// are read so a repeating event knows every weekday it falls on (a weekday rule offers them).
    public func upcoming(cap: Int = Int.max) async throws -> [BriefPicks.Event] {
        guard await store.permission() == .granted else { throw EventsError.notGranted }
        return try await picks(cap: cap) { try await self.store.events(from: $0, to: $1) }
    }

    /// As `upcoming`, but only Counterphase's own (local) events: what the Brief shows when Calendar access is off.
    public func upcomingLocal(cap: Int = Int.max) async -> [BriefPicks.Event] {
        (try? await picks(cap: cap) { await self.store.localEvents(from: $0, to: $1) }) ?? []
    }

    private func picks(cap: Int, read events: (Date, Date) async throws -> [EventRecord]) async throws -> [BriefPicks.Event] {
        let now = clock()
        var c = Calendar(identifier: .gregorian)
        c.timeZone = timeZone
        let today = c.startOfDay(for: now)
        let end = c.date(byAdding: .day, value: 2, to: today) ?? now.addingTimeInterval(2 * 86400)
        let fortnight = c.date(byAdding: .day, value: 14, to: today) ?? now.addingTimeInterval(14 * 86400)
        let read = try await events(today, fortnight)
        let series = EventRecord.seriesDays(read, calendar: c)
        let raw = read.filter { $0.start < end }
        return BriefPicks.events(.array(raw.map { $0.json(repeatDays: series[$0.seriesKey] ?? []) }), now: Timestamp(now.timeIntervalSince1970),
                                 cap: cap, timeZone: timeZone)
    }

    /// How far Upcoming reads at first; it reads further, a block at a time, as the focus moves forward.
    public static let upcomingWeeks = 5

    /// Every event that overlaps `[from, to)`, as EventKit gives them: all-day events and each occurrence of a
    /// recurring event included, soonest first. Upcoming's read (Upcoming/UpcomingModel.swift); the Brief keeps
    /// `upcoming`, which stops at tomorrow.
    public func range(from: Date, to: Date) async throws -> [EventRecord] {
        guard await store.permission() == .granted else { throw EventsError.notGranted }
        guard to > from else { return [] }
        return try await store.events(from: from, to: to).sorted(by: Self.soonest)
    }

    /// Counterphase's own (local) events overlapping `[from, to)`, soonest first, whatever Calendar's permission:
    /// Upcoming shows them beside the "Calendar access is off" line.
    public func localRange(from: Date, to: Date) async -> [EventRecord] {
        guard to > from else { return [] }
        return await store.localEvents(from: from, to: to).sorted(by: Self.soonest)
    }

    private static func soonest(_ a: EventRecord, _ b: EventRecord) -> Bool { a.start != b.start ? a.start < b.start : a.id < b.id }

    /// Today and the next `weeks` weeks (five by default), from the start of today.
    public func weeksAhead(_ weeks: Int = EventsSource.upcomingWeeks) async throws -> [EventRecord] {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = timeZone
        let today = c.startOfDay(for: clock())
        let end = c.date(byAdding: .day, value: 7 * weeks, to: today) ?? today.addingTimeInterval(Double(7 * weeks) * 86400)
        return try await range(from: today, to: end)
    }
}

public enum EventsError: Error, Equatable, Sendable, LocalizedError {
    case notGranted
    public var errorDescription: String? {
        "Calendar access is not granted. Allow Counterphase in System Settings → Privacy & Security → Calendars."
    }
}

/// Events in memory, for tests and the fixture app.
public actor InMemoryEventStore: EventStore {
    public private(set) var records: [EventRecord]
    public private(set) var current: EventKitPermission
    public init(_ records: [EventRecord], permission: EventKitPermission = .granted) { self.records = records; self.current = permission }
    public func permission() -> EventKitPermission { current }
    public func requestAccess() -> EventKitPermission {
        if current == .notDetermined { current = .granted }
        return current
    }
    public func events(from: Date, to: Date) throws -> [EventRecord] {
        guard current == .granted else { throw EventsError.notGranted }
        return records.filter { $0.end > from && $0.start < to }
    }
}
