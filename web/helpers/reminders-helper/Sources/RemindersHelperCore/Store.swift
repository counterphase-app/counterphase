import Foundation
import EventKit

/// Authorization state reported by the helper without hiding macOS status.
public enum AuthState: String, Codable, Sendable, Equatable {
    case notDetermined = "not-asked"
    case authorized = "authorized"
    case denied = "denied"
    case restricted = "restricted"
}

public struct ReminderList: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let isDefault: Bool

    public init(id: String, name: String, isDefault: Bool = false) {
        self.id = id
        self.name = name
        self.isDefault = isDefault
    }
}

public struct ReminderTask: Codable, Sendable, Equatable {
    public let id: String
    public let title: String
    public let note: String?
    public let dueDay: String?
    public let dueTime: String?
    public let dueAtMs: Int64?
    public let recurring: Bool
    public let listId: String
    public let listName: String
    public let done: Bool

    public init(
        id: String,
        title: String,
        note: String? = nil,
        dueDay: String? = nil,
        dueTime: String? = nil,
        dueAtMs: Int64? = nil,
        recurring: Bool = false,
        listId: String,
        listName: String,
        done: Bool = false
    ) {
        self.id = id
        self.title = title
        self.note = note
        self.dueDay = dueDay
        self.dueTime = dueTime
        self.dueAtMs = dueAtMs
        self.recurring = recurring
        self.listId = listId
        self.listName = listName
        self.done = done
    }
}

public enum StoreError: Error, Equatable, Sendable {
    case notAuthorized(AuthState)
    case notFound(String)
    case invalid(String)
    case failed(String)
}

/// What an `update` does with the due date.
public enum DueChange: Sendable, Equatable {
    case keep
    case clear
    case set(day: String, time: String?)
}

/// Protocol behind EventKit so tests never touch the machine's real Reminders database.
public protocol RemindersStore: Sendable {
    func authorizationStatus() -> AuthState
    func requestFullAccess() async -> AuthState
    func listTasks(now: Date, daysAhead: Int, timeZone: TimeZone) async throws -> (lists: [ReminderList], tasks: [ReminderTask])
    func completeTask(id: String) async throws -> Bool
    func reopenTask(id: String) async throws
    func updateTask(id: String, title: String?, note: String?, due: DueChange, timeZone: TimeZone) async throws
    func removeTask(id: String) async throws
    func createTask(title: String, note: String?, dueDay: String?, dueTime: String?, listId: String?, timeZone: TimeZone) async throws -> ReminderTask
}

/// Live macOS EventKit implementation. Never prompts unless `requestFullAccess()` is called explicitly.
public final class EventKitRemindersStore: RemindersStore, @unchecked Sendable {
    private let lock = NSLock()
    private var cachedStore: EKEventStore?

    public init() {}

    private func eventStore() -> EKEventStore {
        lock.lock()
        defer { lock.unlock() }
        if let existing = cachedStore {
            return existing
        }
        let created = EKEventStore()
        cachedStore = created
        return created
    }

    public func authorizationStatus() -> AuthState {
        // Class method: reads TCC status without prompting or opening the database.
        return Self.mapStatus(EKEventStore.authorizationStatus(for: .reminder))
    }

    public func requestFullAccess() async -> AuthState {
        let current = authorizationStatus()
        if current != .notDetermined {
            return current
        }
        let store = eventStore()
        do {
            _ = try await store.requestFullAccessToReminders()
        } catch {
            // Re-read authoritative status below.
        }
        return authorizationStatus()
    }

    public func listTasks(now: Date, daysAhead: Int, timeZone: TimeZone) async throws -> (lists: [ReminderList], tasks: [ReminderTask]) {
        let status = authorizationStatus()
        guard status == .authorized else {
            throw StoreError.notAuthorized(status)
        }
        let store = eventStore()
        let defaultId = store.defaultCalendarForNewReminders()?.calendarIdentifier
        let calendars = store.calendars(for: .reminder)
        let lists = calendars.map { cal in
            ReminderList(
                id: cal.calendarIdentifier,
                name: cal.title,
                isDefault: cal.calendarIdentifier == defaultId
            )
        }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let clampedDays = max(0, min(daysAhead, 30))
        let startOfToday = calendar.startOfDay(for: now)
        let endOfWindow = calendar.date(byAdding: DateComponents(day: clampedDays + 1, second: -1), to: startOfToday) ?? now

        // Fetch incomplete reminders due on or before end of window (covers overdue, today, and next N days).
        let predicate = store.predicateForIncompleteReminders(
            withDueDateStarting: nil,
            ending: endOfWindow,
            calendars: calendars
        )

        let rawReminders: [EKReminder] = await withCheckedContinuation { continuation in
            store.fetchReminders(matching: predicate) { found in
                continuation.resume(returning: found ?? [])
            }
        }

        let tasks = rawReminders.compactMap { reminder -> ReminderTask? in
            guard !reminder.isCompleted else { return nil }
            return Self.mapReminder(reminder, timeZone: timeZone)
        }
        return (lists, tasks)
    }

    public func completeTask(id: String) async throws -> Bool {
        let status = authorizationStatus()
        guard status == .authorized else {
            throw StoreError.notAuthorized(status)
        }
        let store = eventStore()
        guard let item = store.calendarItem(withIdentifier: id) as? EKReminder else {
            throw StoreError.notFound("That reminder is no longer in Apple Reminders.")
        }
        let recurring = !(item.recurrenceRules?.isEmpty ?? true)
        item.isCompleted = true
        item.completionDate = Date()
        do {
            try store.save(item, commit: true)
            return recurring
        } catch {
            throw StoreError.failed("Apple Reminders could not complete that reminder.")
        }
    }

    /// The reminder with this id, only with full access.
    private func reminder(id: String) throws -> (EKEventStore, EKReminder) {
        let status = authorizationStatus()
        guard status == .authorized else {
            throw StoreError.notAuthorized(status)
        }
        let store = eventStore()
        guard let item = store.calendarItem(withIdentifier: id) as? EKReminder else {
            throw StoreError.notFound("That reminder is no longer in Apple Reminders.")
        }
        return (store, item)
    }

    public func reopenTask(id: String) async throws {
        let (store, item) = try reminder(id: id)
        item.isCompleted = false
        item.completionDate = nil
        do {
            try store.save(item, commit: true)
        } catch {
            throw StoreError.failed("Apple Reminders could not open that reminder again.")
        }
    }

    public func updateTask(id: String, title: String?, note: String?, due: DueChange, timeZone: TimeZone) async throws {
        let (store, item) = try reminder(id: id)
        if let title {
            item.title = title
        }
        if let note {
            item.notes = note.isEmpty ? nil : note
        }
        if due != .keep {
            if !(item.recurrenceRules?.isEmpty ?? true) {
                throw StoreError.invalid("This one repeats. Change its date in Reminders, so that it keeps repeating.")
            }
            var components: DateComponents?
            if case let .set(day, time) = due {
                guard let parsed = Self.dueComponents(day: day, time: time, timeZone: timeZone) else {
                    throw StoreError.invalid("Choose a valid due date and time, or leave them blank.")
                }
                components = parsed
            }
            // A start date after the due date is refused by EventKit, so it moves along.
            if item.startDateComponents != nil {
                item.startDateComponents = components
            }
            item.dueDateComponents = components
            Self.setTimeAlarm(item, components)
        }
        do {
            try store.save(item, commit: true)
        } catch {
            throw StoreError.failed("Apple Reminders could not change that reminder.")
        }
    }

    public func removeTask(id: String) async throws {
        let (store, item) = try reminder(id: id)
        do {
            try store.remove(item, commit: true)
        } catch {
            throw StoreError.failed("Apple Reminders could not delete that reminder.")
        }
    }

    public func createTask(title: String, note: String?, dueDay: String?, dueTime: String?, listId: String?, timeZone: TimeZone) async throws -> ReminderTask {
        let status = authorizationStatus()
        guard status == .authorized else {
            throw StoreError.notAuthorized(status)
        }
        let store = eventStore()
        let reminder = EKReminder(eventStore: store)
        reminder.title = title
        if let note, !note.isEmpty {
            reminder.notes = note
        }
        let targetCalendar: EKCalendar?
        if let listId, !listId.isEmpty {
            targetCalendar = store.calendars(for: .reminder).first { $0.calendarIdentifier == listId }
                ?? store.defaultCalendarForNewReminders()
        } else {
            targetCalendar = store.defaultCalendarForNewReminders()
        }
        guard let cal = targetCalendar else {
            throw StoreError.failed("No Apple Reminders list is available to add to.")
        }
        reminder.calendar = cal

        if let dueDay, !dueDay.isEmpty {
            guard let comps = Self.dueComponents(day: dueDay, time: dueTime, timeZone: timeZone) else {
                throw StoreError.invalid("Choose a valid due date (YYYY-MM-DD), or leave it blank.")
            }
            reminder.dueDateComponents = comps
            Self.setTimeAlarm(reminder, comps)
        }

        do {
            try store.save(reminder, commit: true)
            return Self.mapReminder(reminder, timeZone: timeZone)
        } catch {
            throw StoreError.failed("Apple Reminders could not save that reminder.")
        }
    }

    public static func mapStatus(_ status: EKAuthorizationStatus) -> AuthState {
        switch status {
        case .fullAccess:
            return .authorized
        case .notDetermined:
            return .notDetermined
        case .restricted:
            return .restricted
        case .denied, .writeOnly:
            return .denied
        @unknown default:
            return .denied
        }
    }

    static func parseIsoDay(_ raw: String, timeZone: TimeZone) -> DateComponents? {
        let parts = raw.split(separator: "-")
        guard parts.count == 3,
              parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]) else {
            return nil
        }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        var comps = DateComponents()
        comps.calendar = cal
        comps.timeZone = timeZone
        comps.year = year
        comps.month = month
        comps.day = day
        guard let date = cal.date(from: comps) else { return nil }
        let check = cal.dateComponents([.year, .month, .day], from: date)
        guard check.year == year, check.month == month, check.day == day else { return nil }
        return comps
    }

    /// A day, with the time of day when there is one. Nil when either is not a real one.
    static func dueComponents(day: String, time: String?, timeZone: TimeZone) -> DateComponents? {
        guard var comps = parseIsoDay(day, timeZone: timeZone) else { return nil }
        guard let time, !time.isEmpty else { return comps }
        let parts = time.split(separator: ":")
        guard parts.count == 2, parts[0].count == 2, parts[1].count == 2,
              let hour = Int(parts[0]), let minute = Int(parts[1]),
              (0...23).contains(hour), (0...59).contains(minute) else {
            return nil
        }
        comps.hour = hour
        comps.minute = minute
        return comps
    }

    /// Reminders alerts only for an alarm, not for a due time alone. Alarms at a fixed moment follow the due time;
    /// alarms by place or relative to the due date are the person's own and stay.
    static func setTimeAlarm(_ reminder: EKReminder, _ due: DateComponents?) {
        for alarm in reminder.alarms ?? [] where alarm.absoluteDate != nil {
            reminder.removeAlarm(alarm)
        }
        guard let due, due.hour != nil, let date = due.calendar?.date(from: due) else { return }
        reminder.addAlarm(EKAlarm(absoluteDate: date))
    }

    static func mapReminder(_ reminder: EKReminder, timeZone: TimeZone) -> ReminderTask {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        var dueDay: String? = nil
        var dueTime: String? = nil
        var dueAtMs: Int64? = nil

        if let comps = reminder.dueDateComponents,
           let year = comps.year, let month = comps.month, let day = comps.day {
            dueDay = String(format: "%04d-%02d-%02d", year, month, day)
            if let hour = comps.hour, let minute = comps.minute {
                dueTime = String(format: "%02d:%02d", hour, minute)
                if let date = comps.date ?? cal.date(from: comps) {
                    dueAtMs = Int64(date.timeIntervalSince1970 * 1000.0)
                }
            }
        }

        let cleanTitle = (reminder.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanNote = reminder.notes?.trimmingCharacters(in: .whitespacesAndNewlines)
        return ReminderTask(
            id: reminder.calendarItemIdentifier,
            title: cleanTitle.isEmpty ? "Untitled reminder" : cleanTitle,
            note: (cleanNote?.isEmpty ?? true) ? nil : cleanNote,
            dueDay: dueDay,
            dueTime: dueTime,
            dueAtMs: dueAtMs,
            recurring: !(reminder.recurrenceRules?.isEmpty ?? true),
            listId: reminder.calendar?.calendarIdentifier ?? "",
            listName: reminder.calendar?.title ?? "",
            done: reminder.isCompleted
        )
    }
}
