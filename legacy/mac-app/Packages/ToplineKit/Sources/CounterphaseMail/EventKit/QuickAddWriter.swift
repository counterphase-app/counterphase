// Quick add in Upcoming: the event and the reminder the confirmation card's Add creates, on the app's one event store
// (EventKitStores.swift) and the same list rules as R2-A's reminder writer (`EventKitReminderWriter.target`). Undo
// removes only the item quick add has just created, by the identifier Add returned; nothing else is ever deleted.

import CounterphaseCore
import EventKit
import Foundation

public struct CalendarChoice: Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    /// `#RRGGBB`, or empty.
    public var colour: String
    public init(id: String, title: String, colour: String = "") { self.id = id; self.title = title; self.colour = colour }
}

public struct NewEvent: Sendable, Hashable {
    public var title: String
    public var start: Date
    public var end: Date
    public var allDay: Bool
    public var location: String
    public var notes: String
    /// Nil: Calendar's default calendar for new events.
    public var calendarID: String?
    /// Alert choice: Calendar's default, explicit none, or minutes before start.
    public var alert: EventAlertSetting
    public init(title: String, start: Date, end: Date, allDay: Bool, location: String = "", notes: String = "",
                calendarID: String? = nil, alert: EventAlertSetting = .calendarDefault) {
        self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.location = location; self.notes = notes
        self.calendarID = calendarID; self.alert = alert
    }
}

public struct NewReminder: Sendable, Hashable {
    public var title: String
    /// Nil: no due date. With `timed` false, due on the day without a time.
    public var due: Date?
    public var timed: Bool
    public var notes: String
    /// Nil: Reminders' default list.
    public var listID: String?
    public init(title: String, due: Date?, timed: Bool, notes: String = "", listID: String? = nil) {
        self.title = title; self.due = due; self.timed = timed; self.notes = notes; self.listID = listID
    }
}

public protocol QuickAddWriting: Sendable {
    /// Calendars that accept new events, the default first.
    func calendars() async throws -> [CalendarChoice]
    /// Reminders lists that accept new reminders, the default first.
    func reminderLists() async throws -> [ReminderListChoice]
    func addEvent(_ event: NewEvent) async throws -> String
    func addReminder(_ reminder: NewReminder) async throws -> String
    /// Undo: removes the event or reminder this writer just added.
    func remove(id: String) async throws
}

public actor EventKitQuickAddWriter: QuickAddWriting {
    private let store: EKEventStore
    private let reminders: EventKitReminderWriter
    /// What this writer added in this session; Undo removes only these.
    private var added: Set<String> = []

    public init(shared: SharedEventStore = .shared) {
        store = shared.store
        reminders = EventKitReminderWriter(shared: shared)
    }

    private func eventAccess() async throws {
        let status = EKEventStore.authorizationStatus(for: .event)
        if status == .fullAccess { return }
        guard status == .notDetermined else { throw EventsError.notGranted }
        let granted: Bool = await withCheckedContinuation { c in
            store.requestFullAccessToEvents { granted, _ in c.resume(returning: granted) }
        }
        if !granted { throw EventsError.notGranted }
    }

    private func reminderAccess() async throws {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        if status == .fullAccess { return }
        guard status == .notDetermined else { throw RemindersError.notGranted }
        let granted: Bool = await withCheckedContinuation { c in
            store.requestFullAccessToReminders { granted, _ in c.resume(returning: granted) }
        }
        if !granted { throw RemindersError.notGranted }
    }

    public func calendars() async throws -> [CalendarChoice] {
        try await eventAccess()
        let first = store.defaultCalendarForNewEvents?.calendarIdentifier
        return store.calendars(for: .event).filter(\.allowsContentModifications).sorted { a, b in
            a.calendarIdentifier == first ? true : b.calendarIdentifier == first ? false : a.title < b.title
        }.map { CalendarChoice(id: $0.calendarIdentifier, title: $0.title, colour: EventKitEventStore.hex($0.cgColor)) }
    }

    public func reminderLists() async throws -> [ReminderListChoice] { try await reminders.lists() }

    /// Applies `alert` to an unsaved `EKEvent`:
    /// - `.calendarDefault` leaves `event.alarms` untouched so Apple Calendar applies its default;
    /// - `.none` clears `event.alarms` (explicitly silent);
    /// - `.minutes(m)` sets a single relative alarm `m` minutes before start.
    public static func applyAlert(_ alert: EventAlertSetting, to event: EKEvent) {
        switch alert {
        case .calendarDefault:
            break
        case .none:
            event.alarms = []
        case .minutes(let m):
            event.alarms = [EKAlarm(relativeOffset: TimeInterval(-max(0, m) * 60))]
        }
    }

    public func addEvent(_ new: NewEvent) async throws -> String {
        try await eventAccess()
        let target: EKCalendar
        if let id = new.calendarID {
            guard let c = store.calendar(withIdentifier: id), c.allowedEntityTypes.contains(.event), c.allowsContentModifications else {
                throw QuickAddWriteError.calendarUnavailable
            }
            target = c
        } else {
            guard let c = store.defaultCalendarForNewEvents, c.allowsContentModifications else { throw QuickAddWriteError.calendarUnavailable }
            target = c
        }
        let e = EKEvent(eventStore: store)
        e.calendar = target
        e.title = new.title
        e.startDate = new.start
        e.endDate = max(new.end, new.start)
        e.isAllDay = new.allDay
        e.location = new.location.isEmpty ? nil : new.location
        e.notes = new.notes.isEmpty ? nil : new.notes
        Self.applyAlert(new.alert, to: e)
        do {
            try store.save(e, span: .thisEvent, commit: true)
        } catch {
            throw QuickAddWriteError.notAccepted("Calendar did not accept the new event.")
        }
        added.insert(e.calendarItemIdentifier)
        return e.calendarItemIdentifier
    }

    public func addReminder(_ new: NewReminder) async throws -> String {
        try await reminderAccess()
        let list = try EventKitReminderWriter.target(listID: new.listID, find: { store.calendar(withIdentifier: $0) },
                                                     fallback: store.defaultCalendarForNewReminders())
        let r = EKReminder(eventStore: store)
        r.calendar = list
        r.title = new.title
        r.notes = new.notes.isEmpty ? nil : new.notes
        if let due = new.due {
            var c = Calendar.current.dateComponents(new.timed ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day], from: due)
            c.timeZone = new.timed ? TimeZone.current : nil
            r.dueDateComponents = c
            if new.timed { r.addAlarm(EKAlarm(absoluteDate: due)) }
        }
        do {
            try store.save(r, commit: true)
        } catch {
            throw RemindersError.unavailable("Reminders did not accept the new reminder.")
        }
        added.insert(r.calendarItemIdentifier)
        return r.calendarItemIdentifier
    }

    public func remove(id: String) async throws {
        guard added.contains(id) else { throw QuickAddWriteError.notOurs }
        if let e = store.calendarItem(withIdentifier: id) as? EKEvent {
            try store.remove(e, span: .thisEvent, commit: true)
        } else if let r = store.calendarItem(withIdentifier: id) as? EKReminder {
            try store.remove(r, commit: true)
        } else {
            throw RemindersError.notFound
        }
        added.remove(id)
    }
}

public enum QuickAddWriteError: Error, Equatable, Sendable, LocalizedError {
    case calendarUnavailable
    case notOurs
    case notAccepted(String)
    public var errorDescription: String? {
        switch self {
        case .calendarUnavailable: "That calendar does not take new events. Pick another in Settings → Brief & Agenda."
        case .notOurs: "Only what quick add has just added can be undone."
        case .notAccepted(let why): why
        }
    }
}
