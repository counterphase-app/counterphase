// The Counterphase-only calendar beside EventKit (0.1.2). `MergedEventStore` gives Agenda and the Brief both, so a
// local event reads like any other with its own calm colour and the "Counterphase" calendar name; `LocalAwareItemEditor`
// sends Edit, Later and Delete on a local event to the store and everything else to EventKit. Nothing here ever
// writes a local event to Calendar.

import CounterphaseStore
import Foundation

public enum LocalCalendar {
    /// Event ids of local events start with this, so the editor and Agenda can tell them apart.
    public static let idPrefix = "counterphase-local:"
    public static let calendarID = "counterphase-local"
    public static let name = "Counterphase"
    /// A calm violet, distinct from the usual Calendar colours.
    public static let colour = "#8A7CC9"
    public static let choice = CalendarChoice(id: calendarID, title: "Counterphase only (local)", colour: colour)

    public static func isLocal(_ eventID: String) -> Bool { eventID.hasPrefix(idPrefix) }
    static func storeID(_ eventID: String) -> String? { isLocal(eventID) ? String(eventID.dropFirst(idPrefix.count)) : nil }
}

extension LocalEvent {
    /// As Agenda and the Brief read events. The call service, when known, leads the notes so the detail shows it.
    public var record: EventRecord {
        var lines: [String] = []
        if let p = callPlatform, !p.isEmpty { lines.append(p + " call") }
        if !notes.isEmpty { lines.append(notes) }
        if !sourceNote.isEmpty { lines.append(sourceNote) }
        return EventRecord(id: LocalCalendar.idPrefix + id, title: title, start: start, end: end, allDay: allDay, location: location,
                           calendar: LocalCalendar.name, colour: LocalCalendar.colour, notes: lines.joined(separator: "\n"))
    }
}

/// EventKit's events plus the local calendar's. Permission stays EventKit's, so "Calendar access is off" still reads
/// true; the local events show whenever the calendar is read, and still show when Calendar access is declined (only
/// Counterphase's own events then).
public struct MergedEventStore: EventStore {
    let base: any EventStore
    let local: LocalCalendarStore

    public init(base: any EventStore, local: LocalCalendarStore) { self.base = base; self.local = local }

    public func permission() async -> EventKitPermission { await base.permission() }

    public func requestAccess() async -> EventKitPermission { await base.requestAccess() }

    public func events(from: Date, to: Date) async throws -> [EventRecord] {
        let mine = await localEvents(from: from, to: to)
        do {
            return try await base.events(from: from, to: to) + mine
        } catch EventsError.notGranted {
            return mine
        }
    }

    public func localEvents(from: Date, to: Date) async -> [EventRecord] {
        ((try? local.events(from: from, to: to)) ?? []).map(\.record)
    }

    public func changes() async -> AsyncStream<Void> { await base.changes() }
}

/// Edits local events in the store; passes every other id to `base`.
public struct LocalAwareItemEditor: ItemEditing {
    let base: (any ItemEditing)?
    let local: LocalCalendarStore

    public init(base: (any ItemEditing)?, local: LocalCalendarStore) { self.base = base; self.local = local }

    public func event(id: String, occurrence: Date) async -> EditableEvent? {
        guard let sid = LocalCalendar.storeID(id) else { return await base?.event(id: id, occurrence: occurrence) }
        guard let e = try? local.event(id: sid) else { return nil }
        return EditableEvent(id: id, occurrence: e.start,
                             values: EventEdit(title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location,
                                               notes: e.notes, calendarID: LocalCalendar.calendarID),
                             calendarTitle: LocalCalendar.choice.title, account: .local)
    }

    public func reminder(id: String) async -> EditableReminder? { await base?.reminder(id: id) }

    public func calendars() async throws -> [CalendarChoice] { try await base?.calendars() ?? [] }

    public func reminderLists() async throws -> [ReminderListChoice] { try await base?.reminderLists() ?? [] }

    public func saveEvent(id: String, occurrence: Date, _ edit: EventEdit, span: EditSpan) async throws {
        guard let sid = LocalCalendar.storeID(id) else {
            guard edit.calendarID != LocalCalendar.calendarID else {
                throw ItemEditError.notAccepted("Calendar events stay in Calendar. Add a Counterphase-only copy from a screenshot instead.")
            }
            try await requireBase().saveEvent(id: id, occurrence: occurrence, edit, span: span)
            return
        }
        guard edit.calendarID == LocalCalendar.calendarID else {
            throw ItemEditError.notAccepted("Counterphase-only events stay in Counterphase. Delete it and add it to Calendar instead.")
        }
        guard var e = try local.event(id: sid) else { throw ItemEditError.gone }
        e.title = edit.title; e.start = edit.start; e.end = edit.end; e.allDay = edit.allDay; e.location = edit.location; e.notes = edit.notes
        try update(e)
    }

    public func moveEvent(id: String, occurrence: Date, start: Date, end: Date) async throws {
        guard let sid = LocalCalendar.storeID(id) else {
            try await requireBase().moveEvent(id: id, occurrence: occurrence, start: start, end: end)
            return
        }
        guard var e = try local.event(id: sid) else { throw ItemEditError.gone }
        e.start = start; e.end = end
        try update(e)
    }

    public func deleteEvent(id: String, occurrence: Date, span: EditSpan) async throws {
        guard let sid = LocalCalendar.storeID(id) else {
            try await requireBase().deleteEvent(id: id, occurrence: occurrence, span: span)
            return
        }
        do { try local.delete(id: sid) } catch LocalCalendarError.notFound { throw ItemEditError.gone }
    }

    public func saveReminder(id: String, _ edit: ReminderEdit) async throws { try await requireBase().saveReminder(id: id, edit) }
    public func deleteReminder(id: String) async throws { try await requireBase().deleteReminder(id: id) }

    private func requireBase() throws -> any ItemEditing {
        guard let base else { throw ItemEditError.calendarAccessOff }
        return base
    }

    private func update(_ e: LocalEvent) throws {
        do { try local.update(e) }
        catch LocalCalendarError.notFound { throw ItemEditError.gone }
        catch LocalCalendarError.invalid(let why) { throw ItemEditError.notAccepted(why) }
    }
}
