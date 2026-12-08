// Edit and delete one event or reminder from its detail popover (owner, 4 December 2026: "Agenda should be able to edit
// events and delete them"). The writer protocol here is what the popover and the Agenda talk to; the EventKit actor is
// in ItemEditorEventKit.swift, the in-memory one below is for tests, previews and the fixture app.
//
// What may change: nothing on a read-only calendar (subscribed, Birthdays, holidays) or list. An event someone else
// organised keeps its time, title, place and notes; only its alert is yours, and it can be removed from your calendar.
// EventKit cannot accept or decline (`EKParticipant` is read-only), so removing is the one thing it offers.

import Foundation

/// A repeating event: change or delete this occurrence only, or this one and every later one (`EKSpan`).
public enum EditSpan: String, Sendable, Hashable, CaseIterable {
    case thisEvent
    case futureEvents

    public var title: String { self == .thisEvent ? "This event" : "All future events" }
}

/// Where a calendar comes from, as far as editing cares.
public enum CalendarOrigin: Sendable, Hashable {
    case ordinary
    /// Subscribed (holidays, sports fixtures, a shared .ics).
    case subscribed
    /// Contacts' birthdays.
    case birthdays
}

/// The account a calendar syncs through, for what an organiser is told when an invite is removed.
public enum CalendarAccount: Sendable, Hashable {
    case iCloud
    case exchange
    /// CalDAV other than iCloud (Google, Fastmail, …).
    case otherCalDAV
    /// On this Mac only.
    case local
}

/// Why an item cannot be changed here; the hover text on its lock.
public enum ReadOnlyReason: Sendable, Hashable {
    case subscribed
    case birthdays
    case calendar
    case list

    public var help: String {
        switch self {
        case .subscribed: "A subscribed calendar is read-only. Change it where it comes from."
        case .birthdays: "Birthdays come from Contacts. Change them there."
        case .calendar: "This calendar is read-only."
        case .list: "This Reminders list is read-only."
        }
    }

    /// The reason for an event's calendar, or nil when it can be changed.
    public static func forCalendar(writable: Bool, origin: CalendarOrigin) -> ReadOnlyReason? {
        switch origin {
        case .birthdays: .birthdays
        case .subscribed: .subscribed
        case .ordinary: writable ? nil : .calendar
        }
    }
}

/// Who organised an event, from your side.
public enum InviteRole: Sendable, Hashable {
    /// Yours alone, no guests.
    case none
    /// You organised it and invited people: they are sent the change.
    case organiser
    /// Someone else organised it and invited you.
    case guest(organiser: String)

    public var isGuest: Bool { if case .guest = self { true } else { false } }
}

public enum InviteRemovalText {
    /// The line under "Remove from my calendar": whether the organiser hears about it. EventKit has no decline; it
    /// removes the event and the account's server decides. iCloud follows CalDAV scheduling (RFC 6638 §3.2.2.3): an
    /// attendee's delete is sent to the organiser as a decline. Exchange and other servers are not consistent.
    public static func removeNote(_ account: CalendarAccount, organiser: String) -> String {
        let who = organiser.isEmpty ? "The organiser" : organiser
        return switch account {
        case .iCloud: "\(who) is usually told you declined."
        case .exchange: "\(who) may not be told. Decline in Outlook if they should know."
        case .otherCalDAV: "\(who) may be told you declined, depending on the calendar service."
        case .local: "\(who) is not told."
        }
    }

    public static func guestNote(organiser: String) -> String {
        "Organised by \(organiser.isEmpty ? "someone else" : organiser). Only the alert is yours to change."
    }

    public static let organiserNote = "The people invited are sent the change."
}

/// An event's fields as the edit form holds them.
public struct EventEdit: Sendable, Hashable {
    public var title: String
    public var start: Date
    public var end: Date
    public var allDay: Bool
    public var location: String
    public var notes: String
    public var calendarID: String
    /// Minutes before the start; nil for no alert.
    public var alert: Int?

    public init(title: String, start: Date, end: Date, allDay: Bool = false, location: String = "", notes: String = "",
                calendarID: String, alert: Int? = nil) {
        self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.location = location; self.notes = notes
        self.calendarID = calendarID; self.alert = alert
    }
}

/// One event (one occurrence of a repeating one) as it stands, with what may be done to it.
public struct EditableEvent: Sendable, Hashable {
    /// EventKit's item id.
    public var id: String
    /// The occurrence's start, which picks it out of its series.
    public var occurrence: Date
    public var values: EventEdit
    public var calendarTitle: String
    public var repeats: Bool
    public var readOnly: ReadOnlyReason?
    public var invite: InviteRole
    public var account: CalendarAccount
    /// Guests other than you (rooms and resources not counted): Calendar sends them a change.
    public var others: Int

    public init(id: String, occurrence: Date, values: EventEdit, calendarTitle: String = "", repeats: Bool = false,
                readOnly: ReadOnlyReason? = nil, invite: InviteRole = .none, account: CalendarAccount = .iCloud, others: Int = 0) {
        self.id = id; self.occurrence = occurrence; self.values = values; self.calendarTitle = calendarTitle; self.repeats = repeats
        self.readOnly = readOnly; self.invite = invite; self.account = account; self.others = others
    }
}

/// A reminder's fields as the edit form holds them.
public struct ReminderEdit: Sendable, Hashable {
    public var title: String
    /// Nil: no due date.
    public var due: Date?
    /// False: due on the day, any time.
    public var timed: Bool
    public var notes: String
    public var listID: String
    /// EventKit's scale: 0 none, 1 high, 5 medium, 9 low.
    public var priority: Int

    public init(title: String, due: Date? = nil, timed: Bool = false, notes: String = "", listID: String, priority: Int = 0) {
        self.title = title; self.due = due; self.timed = timed; self.notes = notes; self.listID = listID; self.priority = priority
    }
}

public struct EditableReminder: Sendable, Hashable {
    public var id: String
    public var values: ReminderEdit
    public var listTitle: String
    public var readOnly: ReadOnlyReason?

    public init(id: String, values: ReminderEdit, listTitle: String = "", readOnly: ReadOnlyReason? = nil) {
        self.id = id; self.values = values; self.listTitle = listTitle; self.readOnly = readOnly
    }
}

/// A write that did not happen, in one line for the form.
public enum ItemEditError: Error, Equatable, Sendable, LocalizedError {
    case calendarAccessOff
    case remindersAccessOff
    case gone
    case readOnly
    case calendarGone
    case notAccepted(String)

    public var errorDescription: String? {
        switch self {
        case .calendarAccessOff: "Calendar access is off. Allow it in System Settings → Privacy & Security → Calendars."
        case .remindersAccessOff: "Reminders access is off. Allow it in System Settings → Privacy & Security → Reminders."
        case .gone: "It is no longer there. It may have been changed elsewhere."
        case .readOnly: "That calendar is read-only."
        case .calendarGone: "That calendar or list is gone. Pick another."
        case .notAccepted(let why): why
        }
    }
}

/// Edits and deletes one event or reminder. Access is asked for on the first write, with the app's own explanation.
public protocol ItemEditing: Sendable {
    /// The event that starts at `occurrence`, or nil when it is gone or Calendar cannot be read.
    func event(id: String, occurrence: Date) async -> EditableEvent?
    func reminder(id: String) async -> EditableReminder?
    /// Calendars that take events, the current default first.
    func calendars() async throws -> [CalendarChoice]
    /// Reminders lists that take reminders, the default first.
    func reminderLists() async throws -> [ReminderListChoice]
    /// Writes the form. For an invite only the alert is written; for a repeating event `span` says how far.
    func saveEvent(id: String, occurrence: Date, _ edit: EventEdit, span: EditSpan) async throws
    /// Later: moves this occurrence only (`.thisEvent`) to `start`–`end`; nothing else changes. Refused for a read-only
    /// calendar and an invitation from someone else. Undo is the same call back to the old times.
    func moveEvent(id: String, occurrence: Date, start: Date, end: Date) async throws
    /// Deletes the event (an invite is removed from your calendar).
    func deleteEvent(id: String, occurrence: Date, span: EditSpan) async throws
    func saveReminder(id: String, _ edit: ReminderEdit) async throws
    func deleteReminder(id: String) async throws
}

/// Items held in memory: tests, previews and the fixture app. Never reaches the real stores. Records each write.
public actor InMemoryItemEditor: ItemEditing {
    public enum Write: Sendable, Hashable {
        case saveEvent(String, EventEdit, EditSpan)
        /// Later: id, the occurrence it moved, the new start and end, always this occurrence only.
        case moveEvent(String, occurrence: Date, start: Date, end: Date, EditSpan)
        case deleteEvent(String, EditSpan)
        case saveReminder(String, ReminderEdit)
        case deleteReminder(String)
    }

    public private(set) var events: [String: EditableEvent]
    public private(set) var reminders: [String: EditableReminder]
    public private(set) var writes: [Write] = []
    public var calendarChoices: [CalendarChoice]
    public var listChoices: [ReminderListChoice]
    /// The next write fails with this.
    public var failNext: ItemEditError?

    public init(events: [EditableEvent] = [], reminders: [EditableReminder] = [],
                calendars: [CalendarChoice] = [CalendarChoice(id: "CAL-HOME", title: "Home"), CalendarChoice(id: "CAL-WORK", title: "Work")],
                lists: [ReminderListChoice] = [ReminderListChoice(id: "LIST-HOME", title: "Home")]) {
        self.events = Dictionary(events.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        self.reminders = Dictionary(reminders.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        calendarChoices = calendars
        listChoices = lists
    }

    public func fail(next error: ItemEditError?) { failNext = error }

    public func event(id: String, occurrence: Date) -> EditableEvent? {
        guard var e = events[id] else { return nil }
        e.occurrence = occurrence
        return e
    }

    public func reminder(id: String) -> EditableReminder? { reminders[id] }
    public func calendars() throws -> [CalendarChoice] { calendarChoices }
    public func reminderLists() throws -> [ReminderListChoice] { listChoices }

    private func check() throws {
        if let failNext { self.failNext = nil; throw failNext }
    }

    public func saveEvent(id: String, occurrence: Date, _ edit: EventEdit, span: EditSpan) throws {
        try check()
        guard var e = events[id] else { throw ItemEditError.gone }
        guard e.readOnly == nil else { throw ItemEditError.readOnly }
        if e.invite.isGuest { e.values.alert = edit.alert } else { e.values = edit }
        events[id] = e
        writes.append(.saveEvent(id, e.values, span))
    }

    public func moveEvent(id: String, occurrence: Date, start: Date, end: Date) throws {
        try check()
        guard var e = events[id] else { throw ItemEditError.gone }
        guard e.readOnly == nil, !e.invite.isGuest else { throw ItemEditError.readOnly }
        e.values.start = start
        e.values.end = end
        e.occurrence = start
        events[id] = e
        writes.append(.moveEvent(id, occurrence: occurrence, start: start, end: end, .thisEvent))
    }

    public func deleteEvent(id: String, occurrence: Date, span: EditSpan) throws {
        try check()
        guard let e = events[id] else { throw ItemEditError.gone }
        guard e.readOnly == nil else { throw ItemEditError.readOnly }
        events[id] = nil
        writes.append(.deleteEvent(id, span))
    }

    public func saveReminder(id: String, _ edit: ReminderEdit) throws {
        try check()
        guard var r = reminders[id] else { throw ItemEditError.gone }
        guard r.readOnly == nil else { throw ItemEditError.readOnly }
        r.values = edit
        reminders[id] = r
        writes.append(.saveReminder(id, edit))
    }

    public func deleteReminder(id: String) throws {
        try check()
        guard let r = reminders[id] else { throw ItemEditError.gone }
        guard r.readOnly == nil else { throw ItemEditError.readOnly }
        reminders[id] = nil
        writes.append(.deleteReminder(id))
    }
}
