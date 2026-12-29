// Edit and delete through EventKit, on the app's one event store (EventKitStores.swift). The contract and its rules
// are in ItemEditing.swift. Every write re-reads the item first and checks its calendar again, so a calendar made
// read-only or removed since the popover opened is refused, not written.

import EventKit
import Foundation

extension EditSpan {
    /// EventKit's span for this choice.
    public var ekSpan: EKSpan { self == .thisEvent ? .thisEvent : .futureEvents }
}

extension CalendarOrigin {
    init(_ type: EKCalendarType) {
        self = switch type {
        case .birthday: .birthdays
        case .subscription: .subscribed
        default: .ordinary
        }
    }
}

extension CalendarAccount {
    init(_ source: EKSource?) {
        guard let source else { self = .local; return }
        self = switch source.sourceType {
        case .exchange: .exchange
        case .mobileMe: .iCloud
        case .calDAV: source.title.localizedCaseInsensitiveContains("icloud") ? .iCloud : .otherCalDAV
        default: .local
        }
    }
}

public actor EventKitItemEditor: ItemEditing {
    private let store: EKEventStore

    public init(shared: SharedEventStore = .shared) { store = shared.store }

    // MARK: Access: asked for on the first write only

    private func eventAccess() async throws {
        let status = EKEventStore.authorizationStatus(for: .event)
        if status == .fullAccess { return }
        guard status == .notDetermined else { throw ItemEditError.calendarAccessOff }
        let granted: Bool = await withCheckedContinuation { c in
            store.requestFullAccessToEvents { granted, _ in c.resume(returning: granted) }
        }
        if !granted { throw ItemEditError.calendarAccessOff }
    }

    private func reminderAccess() async throws {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        if status == .fullAccess { return }
        guard status == .notDetermined else { throw ItemEditError.remindersAccessOff }
        let granted: Bool = await withCheckedContinuation { c in
            store.requestFullAccessToReminders { granted, _ in c.resume(returning: granted) }
        }
        if !granted { throw ItemEditError.remindersAccessOff }
    }

    // MARK: Reading

    /// The occurrence that starts at `start` (a repeating event's occurrences differ); else the event itself.
    private func find(_ id: String, _ start: Date) -> EKEvent? {
        let around = store.predicateForEvents(withStart: start.addingTimeInterval(-1), end: start.addingTimeInterval(60), calendars: nil)
        let occurrence = store.events(matching: around).first { $0.calendarItemIdentifier == id && abs($0.startDate.timeIntervalSince(start)) < 1 }
        return occurrence ?? (store.calendarItem(withIdentifier: id) as? EKEvent)
    }

    static func readOnly(_ c: EKCalendar?) -> ReadOnlyReason? {
        guard let c else { return .calendar }
        return ReadOnlyReason.forCalendar(writable: c.allowsContentModifications && !c.isImmutable, origin: CalendarOrigin(c.type))
    }

    static func invite(_ e: EKEvent) -> InviteRole {
        guard let organiser = e.organizer else { return .none }
        if !organiser.isCurrentUser { return .guest(organiser: EventKitCalendarDetails.name(organiser) ?? "") }
        return e.hasAttendees ? .organiser : .none
    }

    /// Guests other than you; rooms and resources are not people Calendar writes to.
    static func others(_ e: EKEvent) -> Int {
        (e.attendees ?? []).filter { !$0.isCurrentUser && $0.participantType != .room && $0.participantType != .resource }.count
    }

    /// The first alert as minutes before the start; nil without one.
    static func alert(_ e: EKEvent) -> Int? {
        guard let a = e.alarms?.first else { return nil }
        if let at = a.absoluteDate { return Int((e.startDate.timeIntervalSince(at) / 60).rounded()) }
        return Int((-a.relativeOffset / 60).rounded())
    }

    public func event(id: String, occurrence: Date) -> EditableEvent? {
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess, let e = find(id, occurrence) else { return nil }
        let values = EventEdit(title: e.title ?? "", start: e.startDate, end: e.endDate, allDay: e.isAllDay, location: e.location ?? "",
                               notes: e.notes ?? "", calendarID: e.calendar?.calendarIdentifier ?? "", alert: Self.alert(e))
        return EditableEvent(id: e.calendarItemIdentifier, occurrence: e.startDate, values: values, calendarTitle: e.calendar?.title ?? "",
                             repeats: e.hasRecurrenceRules || e.isDetached, readOnly: Self.readOnly(e.calendar), invite: Self.invite(e),
                             account: CalendarAccount(e.calendar?.source), others: Self.others(e))
    }

    static func values(_ r: EKReminder) -> ReminderEdit {
        let c = r.dueDateComponents
        return ReminderEdit(title: r.title ?? "", due: c.flatMap(EventKitReminderStore.dueDate), timed: c?.hour != nil, notes: r.notes ?? "",
                            listID: r.calendar?.calendarIdentifier ?? "", priority: r.priority)
    }

    public func reminder(id: String) -> EditableReminder? {
        guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess,
              let r = store.calendarItem(withIdentifier: id) as? EKReminder else { return nil }
        let writable = r.calendar?.allowsContentModifications == true && r.calendar?.isImmutable == false
        return EditableReminder(id: r.calendarItemIdentifier, values: Self.values(r), listTitle: r.calendar?.title ?? "",
                                readOnly: writable ? nil : .list)
    }

    public func calendars() async throws -> [CalendarChoice] {
        try await eventAccess()
        let first = store.defaultCalendarForNewEvents?.calendarIdentifier
        return store.calendars(for: .event).filter { $0.allowsContentModifications && Self.readOnly($0) == nil }.sorted { a, b in
            a.calendarIdentifier == first ? true : b.calendarIdentifier == first ? false : a.title < b.title
        }.map { CalendarChoice(id: $0.calendarIdentifier, title: $0.title, colour: EventKitEventStore.hex($0.cgColor)) }
    }

    public func reminderLists() async throws -> [ReminderListChoice] {
        try await reminderAccess()
        let first = store.defaultCalendarForNewReminders()?.calendarIdentifier
        return store.calendars(for: .reminder).filter(\.allowsContentModifications).sorted { a, b in
            a.calendarIdentifier == first ? true : b.calendarIdentifier == first ? false : a.title < b.title
        }.map { ReminderListChoice(id: $0.calendarIdentifier, title: $0.title) }
    }

    // MARK: Events

    public func saveEvent(id: String, occurrence: Date, _ edit: EventEdit, span: EditSpan) async throws {
        try await eventAccess()
        guard let e = find(id, occurrence) else { throw ItemEditError.gone }
        guard Self.readOnly(e.calendar) == nil else { throw ItemEditError.readOnly }
        let before = Self.alert(e)
        // An invite keeps its time and everything else the organiser set; only your alert changes.
        if !Self.invite(e).isGuest {
            if edit.calendarID != e.calendar?.calendarIdentifier {
                guard let c = store.calendar(withIdentifier: edit.calendarID), c.allowedEntityTypes.contains(.event),
                      Self.readOnly(c) == nil else { throw ItemEditError.calendarGone }
                e.calendar = c
            }
            e.title = edit.title
            e.isAllDay = edit.allDay
            e.startDate = edit.start
            e.endDate = max(edit.end, edit.start)
            e.location = edit.location.isEmpty ? nil : edit.location
            e.notes = edit.notes.isEmpty ? nil : edit.notes
        }
        if edit.alert != before {
            e.alarms = edit.alert.map { [EKAlarm(relativeOffset: TimeInterval(-$0 * 60))] }
        }
        do {
            try store.save(e, span: e.hasRecurrenceRules ? span.ekSpan : .thisEvent, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw ItemEditError.calendarAccessOff
        } catch let error as EKError where error.code == .calendarReadOnly || error.code == .calendarDoesNotAllowEvents {
            throw ItemEditError.readOnly
        } catch {
            e.rollback()            // drop the half-made change so the next read is Calendar's own
            throw ItemEditError.notAccepted("Calendar did not accept the change.")
        }
    }

    public func moveEvent(id: String, occurrence: Date, start: Date, end: Date) async throws {
        try await eventAccess()
        // Exactly the occurrence that starts then: falling back to the series' own item would move its first one.
        let around = store.predicateForEvents(withStart: occurrence.addingTimeInterval(-1), end: occurrence.addingTimeInterval(60), calendars: nil)
        let found = store.events(matching: around).first { $0.calendarItemIdentifier == id && abs($0.startDate.timeIntervalSince(occurrence)) < 1 }
        let single = (store.calendarItem(withIdentifier: id) as? EKEvent).flatMap { $0.hasRecurrenceRules ? nil : $0 }
        guard let e = found ?? single else { throw ItemEditError.gone }
        guard Self.readOnly(e.calendar) == nil else { throw ItemEditError.readOnly }
        guard !Self.invite(e).isGuest else { throw ItemEditError.notAccepted("An invitation moves when the organiser changes it.") }
        // Alerts at a fixed time move with it; alerts before the start follow on their own.
        let delta = start.timeIntervalSince(e.startDate)
        for alarm in e.alarms ?? [] {
            if let at = alarm.absoluteDate { alarm.absoluteDate = at.addingTimeInterval(delta) }
        }
        e.startDate = start
        e.endDate = max(end, start)
        do {
            try store.save(e, span: .thisEvent, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw ItemEditError.calendarAccessOff
        } catch let error as EKError where error.code == .calendarReadOnly || error.code == .calendarDoesNotAllowEvents {
            e.rollback()
            throw ItemEditError.readOnly
        } catch {
            e.rollback()
            throw ItemEditError.notAccepted("Calendar did not accept the new time.")
        }
    }

    public func deleteEvent(id: String, occurrence: Date, span: EditSpan) async throws {
        try await eventAccess()
        guard let e = find(id, occurrence) else { throw ItemEditError.gone }
        guard Self.readOnly(e.calendar) == nil else { throw ItemEditError.readOnly }
        do {
            try store.remove(e, span: e.hasRecurrenceRules ? span.ekSpan : .thisEvent, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw ItemEditError.calendarAccessOff
        } catch {
            throw ItemEditError.notAccepted("Calendar did not delete it.")
        }
    }

    // MARK: Reminders

    public func saveReminder(id: String, _ edit: ReminderEdit) async throws {
        try await reminderAccess()
        guard let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw ItemEditError.gone }
        guard r.calendar?.allowsContentModifications == true else { throw ItemEditError.readOnly }
        let before = Self.values(r)
        if edit.listID != r.calendar?.calendarIdentifier {
            guard let list = store.calendar(withIdentifier: edit.listID), list.allowedEntityTypes.contains(.reminder),
                  list.allowsContentModifications else { throw ItemEditError.calendarGone }
            r.calendar = list
        }
        r.title = edit.title
        r.notes = edit.notes.isEmpty ? nil : edit.notes
        r.priority = edit.priority
        if edit.due != before.due || edit.timed != before.timed {
            if let due = edit.due {
                var c = Calendar.current.dateComponents(edit.timed ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day], from: due)
                c.timeZone = edit.timed ? TimeZone.current : nil
                r.dueDateComponents = c
            } else {
                r.dueDateComponents = nil
            }
            // An alert at the old due time would ring at the wrong moment: it moves with the due time, or goes.
            let fixed = (r.alarms ?? []).filter { $0.absoluteDate != nil }
            for a in fixed { r.removeAlarm(a) }
            if !fixed.isEmpty, edit.timed, let due = edit.due { r.addAlarm(EKAlarm(absoluteDate: due)) }
        }
        do {
            try store.save(r, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw ItemEditError.remindersAccessOff
        } catch {
            r.rollback()
            throw ItemEditError.notAccepted("Reminders did not accept the change.")
        }
    }

    public func deleteReminder(id: String) async throws {
        try await reminderAccess()
        guard let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw ItemEditError.gone }
        guard r.calendar?.allowsContentModifications == true else { throw ItemEditError.readOnly }
        do {
            try store.remove(r, commit: true)
        } catch let error as EKError where error.code == .eventStoreNotAuthorized {
            throw ItemEditError.remindersAccessOff
        } catch {
            throw ItemEditError.notAccepted("Reminders did not delete it.")
        }
    }
}
