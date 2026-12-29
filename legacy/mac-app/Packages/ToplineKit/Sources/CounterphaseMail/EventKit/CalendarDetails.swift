// One reminder or event in full, read when its detail popover opens (owner, 4 December 2026). The lists the app keeps
// stay small (a reminder's note is cut to 200 characters, an event carries no notes or people); the whole item is read
// from EventKit only for the one being looked at. The EventKit reader is in EventKitStores.swift.

import Foundation
import CounterphaseCore

public struct ReminderDetail: Sendable, Hashable {
    public var id: String
    public var title: String
    public var list: String
    /// The list's `#RRGGBB`, or empty.
    public var listColour: String
    public var due: Date?
    /// False for a date without a time ("any time that day").
    public var dueHasTime: Bool
    public var notes: String
    public var url: URL?
    /// EventKit's scale: 0 none, 1–4 high, 5 medium, 6–9 low.
    public var priority: Int
    public var repeatRule: RepeatRule?
    public var completed: Bool

    public init(id: String, title: String, list: String = "", listColour: String = "", due: Date? = nil, dueHasTime: Bool = false,
                notes: String = "", url: URL? = nil, priority: Int = 0, repeatRule: RepeatRule? = nil, completed: Bool = false) {
        self.id = id; self.title = title; self.list = list; self.listColour = listColour; self.due = due; self.dueHasTime = dueHasTime
        self.notes = notes; self.url = url; self.priority = priority; self.repeatRule = repeatRule; self.completed = completed
    }
}

public struct EventDetail: Sendable, Hashable {
    public var id: String
    public var title: String
    public var start: Date
    public var end: Date
    public var allDay: Bool
    public var location: String
    public var calendar: String
    /// The calendar's `#RRGGBB`, or empty.
    public var colour: String
    public var url: URL?
    public var notes: String
    /// The organiser's name; empty when it is you or unknown.
    public var organiser: String
    /// Other people invited, by name (their address when they have no name); you are left out.
    public var attendees: [String]
    public var repeatRule: RepeatRule?

    public init(id: String, title: String, start: Date, end: Date, allDay: Bool = false, location: String = "", calendar: String = "",
                colour: String = "", url: URL? = nil, notes: String = "", organiser: String = "", attendees: [String] = [],
                repeatRule: RepeatRule? = nil) {
        self.id = id; self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.location = location
        self.calendar = calendar; self.colour = colour; self.url = url; self.notes = notes; self.organiser = organiser
        self.attendees = attendees; self.repeatRule = repeatRule
    }

    /// The join link, found the same way as everywhere else (`EventRecord.meetingLink`).
    public var meetingLink: String {
        EventRecord(id: id, title: title, start: start, end: end, allDay: allDay, location: location, url: url, notes: notes).meetingLink
    }
}

/// Reads one item in full. Nil when it is gone or access is off; the popover then shows what the row already knew.
public protocol CalendarDetails: Sendable {
    func reminder(id: String) async -> ReminderDetail?
    /// `id` is EventKit's item id; `start` picks the occurrence of a repeating event.
    func event(id: String, start: Date) async -> EventDetail?
}

public enum EventDetailKey {
    /// The Brief's and Agenda's event id, "<EventKit id>:<start seconds>", split back into its parts.
    /// The Brief's cards carry the start twice ("<id>:<start>:<start>": its content picks the events again from ids that
    /// already had it); the repeat is dropped, so both forms give EventKit's own id.
    public static func split(_ briefID: String) -> (id: String, start: Date)? {
        guard let colon = briefID.lastIndex(of: ":"), let secs = Int(briefID[briefID.index(after: colon)...]) else { return nil }
        var id = String(briefID[..<colon])
        let again = ":" + String(secs)
        if id.hasSuffix(again), id.count > again.count { id.removeLast(again.count) }
        return id.isEmpty ? nil : (id, Date(timeIntervalSince1970: TimeInterval(secs)))
    }

    /// One form for either: "<EventKit id>:<start seconds>".
    public static func normal(_ briefID: String) -> String? {
        split(briefID).map { $0.id + ":" + String(Int($0.start.timeIntervalSince1970)) }
    }
}

extension CalendarDetails {
    /// The event for a Brief or Agenda id.
    public func event(briefID: String) async -> EventDetail? {
        guard let key = EventDetailKey.split(briefID) else { return nil }
        return await event(id: key.id, start: key.start)
    }
}

/// Details held in memory: tests, previews and the fixture app. Never reads the real stores.
public struct InMemoryCalendarDetails: CalendarDetails {
    public var reminders: [String: ReminderDetail]
    /// By EventKit id; any start matches.
    public var events: [String: EventDetail]

    public init(reminders: [ReminderDetail] = [], events: [EventDetail] = []) {
        self.reminders = Dictionary(reminders.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        self.events = Dictionary(events.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    }

    public func reminder(id: String) async -> ReminderDetail? { reminders[id] }
    public func event(id: String, start: Date) async -> EventDetail? { events[id] }
}
