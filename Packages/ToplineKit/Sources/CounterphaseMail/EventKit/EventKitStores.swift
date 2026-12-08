// The real Reminders and Calendar stores, on EventKit. Full access only; the app's own prompt
// (NSRemindersFullAccessUsageDescription, NSCalendarsFullAccessUsageDescription). Owner: M7.

import CoreGraphics
import EventKit
import Foundation
import CounterphaseCore

/// The app's one long-lived event store, shared by every EventKit read and write (Apple: create one event store and
/// reuse it; each instance is slow to set up and keeps its own change tracking).
public final class SharedEventStore: @unchecked Sendable {
    public static let shared = SharedEventStore()
    public let store: EKEventStore
    public init(_ store: EKEventStore = EKEventStore()) { self.store = store }
}

/// `.EKEventStoreChanged` on `store` as a stream (newest only). Calendar and Reminders both post it.
func eventStoreChanges(_ store: EKEventStore) -> (AsyncStream<Void>, any NSObjectProtocol) {
    let (stream, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let token = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: nil) { _ in
        continuation.yield()
    }
    return (stream, token)
}

extension EventKitPermission {
    init(_ status: EKAuthorizationStatus) {
        switch status {
        case .fullAccess: self = .granted
        case .notDetermined: self = .notDetermined
        default: self = .denied        // denied, restricted, write-only
        }
    }
}

/// Apple Reminders through EventKit. Reads are live; the writes are complete, reopen, a due day and Later's move.
public actor EventKitReminderStore: ReminderStore {
    private let store: EKEventStore
    private var observers: [any NSObjectProtocol] = []

    public init(shared: SharedEventStore = .shared) { store = shared.store }

    public func permission() -> EventKitPermission { EventKitPermission(EKEventStore.authorizationStatus(for: .reminder)) }

    public func requestAccess() async -> EventKitPermission {
        guard permission() == .notDetermined else { return permission() }
        let granted: Bool = await withCheckedContinuation { continuation in
            store.requestFullAccessToReminders { granted, _ in continuation.resume(returning: granted) }
        }
        return granted ? permission() : .denied
    }

    public func openReminders() async throws -> [ReminderRecord] {
        guard permission() == .granted else { throw RemindersError.notGranted }
        let lists = store.calendars(for: .reminder)
        guard !lists.isEmpty else { return [] }
        let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
        return try await withCheckedThrowingContinuation { continuation in
            _ = store.fetchReminders(matching: predicate) { reminders in
                guard let reminders else {
                    continuation.resume(throwing: RemindersError.unavailable("Reminders could not be read."))
                    return
                }
                continuation.resume(returning: reminders.filter { !$0.isCompleted }.map(Self.record))
            }
        }
    }

    public func completedReminders(from: Date, to: Date) async throws -> [ReminderRecord] {
        guard permission() == .granted else { throw RemindersError.notGranted }
        let lists = store.calendars(for: .reminder)
        guard !lists.isEmpty else { return [] }
        let predicate = store.predicateForCompletedReminders(withCompletionDateStarting: from, ending: to, calendars: lists)
        return try await withCheckedThrowingContinuation { continuation in
            _ = store.fetchReminders(matching: predicate) { reminders in
                guard let reminders else {
                    continuation.resume(throwing: RemindersError.unavailable("Reminders could not be read."))
                    return
                }
                continuation.resume(returning: reminders.filter(\.isCompleted).map(Self.record))
            }
        }
    }

    public func reminder(id: String) throws -> ReminderRecord? {
        guard permission() == .granted else { throw RemindersError.notGranted }
        return (store.calendarItem(withIdentifier: id) as? EKReminder).map(Self.record)
    }

    public func setCompleted(id: String, _ done: Bool) throws {
        guard permission() == .granted else { throw RemindersError.notGranted }
        guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { throw RemindersError.notFound }
        guard reminder.calendar?.allowsContentModifications == true else { throw RemindersError.readOnly }
        guard reminder.isCompleted != done else { return }
        reminder.isCompleted = done
        do {
            try store.save(reminder, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw RemindersError.notGranted
        } catch {
            throw RemindersError.unavailable("Reminders did not accept the change.")
        }
    }

    public func setDue(id: String, _ due: DateComponents?) throws {
        guard permission() == .granted else { throw RemindersError.notGranted }
        guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { throw RemindersError.notFound }
        guard reminder.calendar?.allowsContentModifications == true else { throw RemindersError.readOnly }
        reminder.dueDateComponents = due.map { DateComponents(calendar: Calendar(identifier: .gregorian), year: $0.year, month: $0.month, day: $0.day) }
        do {
            try store.save(reminder, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw RemindersError.notGranted
        } catch {
            throw RemindersError.unavailable("Reminders did not accept the change.")
        }
    }

    public func moveDue(id: String, to due: ReminderDue) throws {
        guard permission() == .granted else { throw RemindersError.notGranted }
        guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { throw RemindersError.notFound }
        guard reminder.calendar?.allowsContentModifications == true else { throw RemindersError.readOnly }
        let old = reminder.dueDateComponents
        let oldDate = old.flatMap(Self.dueDate)
        reminder.dueDateComponents = Self.components(due, like: old)
        // Alerts at a fixed time and the start date move by as much as the due date did; relative alerts follow it.
        if let oldDate {
            let delta = due.date.timeIntervalSince(oldDate)
            for alarm in reminder.alarms ?? [] {
                if let at = alarm.absoluteDate { alarm.absoluteDate = at.addingTimeInterval(delta) }
            }
            if let start = reminder.startDateComponents, let at = Self.dueDate(start) {
                reminder.startDateComponents = Self.components(ReminderDue(date: at.addingTimeInterval(delta), timed: start.hour != nil), like: start)
            }
        } else if let start = reminder.startDateComponents, let at = Self.dueDate(start), at > due.date {
            reminder.startDateComponents = Self.components(due, like: start)
        }
        do {
            try store.save(reminder, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw RemindersError.notGranted
        } catch {
            throw RemindersError.unavailable("Reminders did not accept the change.")
        }
    }

    /// `due` as EventKit's components, in the time zone the old ones had (nil: floating, this Mac's).
    static func components(_ due: ReminderDue, like old: DateComponents?) -> DateComponents {
        var cal = Calendar(identifier: .gregorian)
        let zone = old?.timeZone
        cal.timeZone = zone ?? .current
        let units: Set<Calendar.Component> = due.timed ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day]
        var c = cal.dateComponents(units, from: due.date)
        c.calendar = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    public func changes() -> AsyncStream<Void> {
        let (stream, token) = eventStoreChanges(store)
        observers.append(token)
        return stream
    }

    static func record(_ r: EKReminder) -> ReminderRecord {
        ReminderRecord(id: r.calendarItemIdentifier, title: r.title ?? "", list: r.calendar?.title ?? "",
                       due: r.dueDateComponents.flatMap(dueDate), created: r.creationDate, notes: r.notes ?? "",
                       priority: r.priority, completed: r.isCompleted, completedAt: r.completionDate, repeats: r.hasRecurrenceRules,
                       readOnly: r.calendar?.allowsContentModifications == false, hasAlarm: r.hasAlarms,
                       dueHasTime: r.dueDateComponents.map { $0.hour != nil },
                       repeatRule: (r.recurrenceRules?.count ?? 0) == 1 ? r.recurrenceRules?.first.map(EventKitCalendarDetails.rule) : nil)
    }

    /// The due moment: its own time zone when it has one, else this Mac's; a date without a time is its midnight.
    static func dueDate(_ c: DateComponents) -> Date? {
        var cal = c.calendar ?? Calendar(identifier: .gregorian)
        cal.timeZone = c.timeZone ?? .current
        var d = DateComponents(year: c.year, month: c.month, day: c.day, hour: c.hour ?? 0, minute: c.minute ?? 0, second: c.second ?? 0)
        d.calendar = cal
        return cal.date(from: d)
    }
}

/// Apple Calendar through EventKit, read-only. Follows changes made in Calendar (`changes()`), so the Brief's bounded
/// window (today and tomorrow) is read again.
public actor EventKitEventStore: EventStore {
    private let store: EKEventStore
    private var observers: [any NSObjectProtocol] = []

    public init(shared: SharedEventStore = .shared) { store = shared.store }

    public func changes() -> AsyncStream<Void> {
        let (stream, token) = eventStoreChanges(store)
        observers.append(token)
        return stream
    }

    public func permission() -> EventKitPermission { EventKitPermission(EKEventStore.authorizationStatus(for: .event)) }

    public func requestAccess() async -> EventKitPermission {
        guard permission() == .notDetermined else { return permission() }
        let granted: Bool = await withCheckedContinuation { continuation in
            store.requestFullAccessToEvents { granted, _ in continuation.resume(returning: granted) }
        }
        return granted ? permission() : .denied
    }

    public func events(from: Date, to: Date) throws -> [EventRecord] {
        guard permission() == .granted else { throw EventsError.notGranted }
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
        return store.events(matching: predicate).map { e in
            EventRecord(id: e.calendarItemIdentifier, title: e.title ?? "", start: e.startDate, end: e.endDate, allDay: e.isAllDay,
                        location: e.location ?? "", calendar: e.calendar?.title ?? "", colour: Self.hex(e.calendar?.cgColor),
                        url: e.url, notes: e.notes ?? "", repeatDays: Self.repeatDays(e))
        }
    }

    /// A repeating event's weekdays from its rule: the rule's days, every day for a daily rule, else its own weekday.
    static func repeatDays(_ e: EKEvent) -> [Int] {
        guard e.hasRecurrenceRules, let r = e.recurrenceRules?.first else { return [] }
        let own = Calendar.current.component(.weekday, from: e.startDate)
        switch r.frequency {
        case .daily where r.interval == 1: return Array(1...7)
        case .weekly:
            let days = (r.daysOfTheWeek ?? []).map { $0.dayOfTheWeek.rawValue }
            return days.isEmpty ? [own] : EventWeekdays.sorted(days)
        default: return [own]
        }
    }

    static func hex(_ colour: CGColor?) -> String {
        guard let colour, let srgb = CGColorSpace(name: CGColorSpace.sRGB),
              let c = colour.converted(to: srgb, intent: .defaultIntent, options: nil)?.components, c.count >= 3 else { return "" }
        let b = c.prefix(3).map { Int(($0 * 255).rounded()).clamped(0, 255) }
        return String(format: "#%02X%02X%02X", b[0], b[1], b[2])
    }
}

/// One reminder or event in full, for its detail popover (CalendarDetails.swift). Reads only the item asked for.
public actor EventKitCalendarDetails: CalendarDetails {
    private let store: EKEventStore

    public init(shared: SharedEventStore = .shared) { store = shared.store }

    public func reminder(id: String) -> ReminderDetail? {
        guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess,
              let r = store.calendarItem(withIdentifier: id) as? EKReminder else { return nil }
        let c = r.dueDateComponents
        return ReminderDetail(id: r.calendarItemIdentifier, title: r.title ?? "", list: r.calendar?.title ?? "",
                              listColour: EventKitEventStore.hex(r.calendar?.cgColor), due: c.flatMap(EventKitReminderStore.dueDate),
                              dueHasTime: c?.hour != nil, notes: r.notes ?? "", url: r.url, priority: r.priority,
                              repeatRule: r.recurrenceRules?.first.map(Self.rule), completed: r.isCompleted)
    }

    public func event(id: String, start: Date) -> EventDetail? {
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else { return nil }
        // The occurrence that starts then (a repeating event's notes or time can differ per occurrence); else the event.
        let around = store.predicateForEvents(withStart: start.addingTimeInterval(-1), end: start.addingTimeInterval(60), calendars: nil)
        let occurrence = store.events(matching: around).first { $0.calendarItemIdentifier == id && abs($0.startDate.timeIntervalSince(start)) < 1 }
        guard let e = occurrence ?? (store.calendarItem(withIdentifier: id) as? EKEvent) else { return nil }
        let people = (e.attendees ?? []).filter { !$0.isCurrentUser && $0.participantType != .room && $0.participantType != .resource }
        let organiser = e.organizer.flatMap { $0.isCurrentUser ? nil : Self.name($0) } ?? ""
        return EventDetail(id: e.calendarItemIdentifier, title: e.title ?? "", start: occurrence == nil ? start : e.startDate,
                           end: occurrence == nil ? start.addingTimeInterval(e.endDate.timeIntervalSince(e.startDate)) : e.endDate,
                           allDay: e.isAllDay, location: e.location ?? "", calendar: e.calendar?.title ?? "",
                           colour: EventKitEventStore.hex(e.calendar?.cgColor), url: e.url, notes: e.notes ?? "",
                           organiser: organiser, attendees: people.compactMap(Self.name).filter { $0 != organiser },
                           repeatRule: e.recurrenceRules?.first.map(Self.rule))
    }

    /// A person's name, else their address.
    static func name(_ p: EKParticipant) -> String? {
        if let n = p.name?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty { return n }
        let address = p.url.absoluteString.replacingOccurrences(of: "mailto:", with: "", options: [.caseInsensitive, .anchored])
        return address.isEmpty ? nil : address.removingPercentEncoding ?? address
    }

    static func rule(_ r: EKRecurrenceRule) -> RepeatRule {
        let frequency: RepeatRule.Frequency = switch r.frequency {
        case .daily: .daily
        case .weekly: .weekly
        case .monthly: .monthly
        case .yearly: .yearly
        @unknown default: .daily
        }
        let days = (r.daysOfTheWeek ?? []).map { RepeatRule.Day($0.dayOfTheWeek.rawValue, week: $0.weekNumber) }
        // A set position ("the last Friday") is written on the days when they carry no week of their own.
        let positioned = r.setPositions?.first.map { pos in days.map { $0.week == 0 ? RepeatRule.Day($0.weekday, week: pos.intValue) : $0 } }
        return RepeatRule(frequency, interval: r.interval, days: positioned ?? days, monthDays: (r.daysOfTheMonth ?? []).map(\.intValue),
                          months: (r.monthsOfTheYear ?? []).map(\.intValue),
                          count: r.recurrenceEnd.flatMap { $0.occurrenceCount > 0 ? $0.occurrenceCount : nil },
                          until: r.recurrenceEnd?.endDate)
    }
}

private extension Int {
    func clamped(_ lo: Int, _ hi: Int) -> Int { Swift.min(Swift.max(self, lo), hi) }
}
