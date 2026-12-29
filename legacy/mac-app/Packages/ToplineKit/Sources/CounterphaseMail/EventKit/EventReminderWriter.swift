// R2-A: "Remind me…" on a Brief event adds one Apple Reminders reminder with an alert, in the list the user picks.
// The only reminder Counterphase creates; it never edits or deletes one. Reminders syncs it to the iPhone, which is how the
// alert reaches the phone (a Mac app cannot set an iPhone Clock alarm).

import EventKit
import Foundation

public struct ReminderListChoice: Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public init(id: String, title: String) { self.id = id; self.title = title }
}

public protocol ReminderWriting: Sendable {
    /// Lists that accept new reminders, the default list first.
    func lists() async throws -> [ReminderListChoice]
    /// Adds a reminder due at `due` with an alert `alarmMinutesBefore` minutes earlier. Returns its identifier.
    func addReminder(title: String, notes: String, due: Date, alarmMinutesBefore: Int, listID: String?) async throws -> String
}

public actor EventKitReminderWriter: ReminderWriting {
    private let store: EKEventStore

    public init(shared: SharedEventStore = .shared) { store = shared.store }

    private func access() async throws {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        if status == .fullAccess { return }
        guard status == .notDetermined else { throw RemindersError.notGranted }
        let granted: Bool = await withCheckedContinuation { c in
            store.requestFullAccessToReminders { granted, _ in c.resume(returning: granted) }
        }
        if !granted { throw RemindersError.notGranted }
    }

    public func lists() async throws -> [ReminderListChoice] {
        try await access()
        let all = store.calendars(for: .reminder).filter(\.allowsContentModifications)
        let first = store.defaultCalendarForNewReminders()?.calendarIdentifier
        return all.sorted { a, b in
            a.calendarIdentifier == first ? true : b.calendarIdentifier == first ? false : a.title < b.title
        }.map { ReminderListChoice(id: $0.calendarIdentifier, title: $0.title) }
    }

    public func addReminder(title: String, notes: String, due: Date, alarmMinutesBefore: Int, listID: String?) async throws -> String {
        try await access()
        let list = try Self.target(listID: listID, find: { store.calendar(withIdentifier: $0) }, fallback: store.defaultCalendarForNewReminders())
        let r = EKReminder(eventStore: store)
        r.calendar = list
        r.title = title
        r.notes = notes.isEmpty ? nil : notes
        var c = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: due)
        c.timeZone = TimeZone.current
        r.dueDateComponents = c
        r.addAlarm(EKAlarm(relativeOffset: TimeInterval(-max(0, alarmMinutesBefore) * 60)))
        do {
            try store.save(r, commit: true)
        } catch {
            throw RemindersError.unavailable("Reminders did not accept the new reminder.")
        }
        return r.calendarItemIdentifier
    }

    /// The list a new reminder goes to. An explicitly picked list that is gone, is not a Reminders list or is
    /// read-only is an error (the user picks again); only "no list picked" uses the default list.
    public static func target(listID: String?, find: (String) -> EKCalendar?, fallback: EKCalendar?) throws -> EKCalendar {
        if let listID {
            guard let list = find(listID), list.allowedEntityTypes.contains(.reminder), list.allowsContentModifications else {
                throw RemindersError.listUnavailable
            }
            return list
        }
        guard let fallback, fallback.allowsContentModifications else {
            throw RemindersError.unavailable("No Reminders list accepts new reminders.")
        }
        return fallback
    }
}
