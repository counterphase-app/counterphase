// What Counterphase needs from Apple Reminders, behind a protocol so tests never touch the real store.
// Owner: M7. The EventKit implementation is in EventKitStores.swift; an in-memory one serves tests and fixtures.

import Foundation
import CounterphaseCore

/// Whether the app may read Reminders or Calendar. Write-only, restricted and denied all count as denied.
public enum EventKitPermission: Sendable, Equatable {
    case granted, denied, notDetermined
}

public enum RemindersError: Error, Equatable, Sendable, LocalizedError {
    case notGranted
    case notFound
    case readOnly
    /// The write went through without error but Reminders does not show it.
    case notReadBack
    case invalidTime
    /// The list picked for a new reminder no longer exists or does not accept new reminders.
    case listUnavailable
    /// Later would move a whole repeating series, or skip occurrences, rather than only this one.
    case repeatsMoveInReminders
    case unavailable(String)

    public var errorDescription: String? {
        switch self {
        case .notGranted: "Reminders access is not granted. Allow Counterphase in System Settings → Privacy & Security → Reminders."
        case .notFound: "This reminder could not be found; it may have changed in Reminders."
        case .readOnly: "This Reminders list is read-only."
        case .notReadBack: "The change could not be read back from Reminders."
        case .invalidTime: "Pick a time in the future."
        case .listUnavailable: "The Reminders list you picked is gone or read-only. Pick another list."
        case .repeatsMoveInReminders: "Repeating reminders move in Reminders"
        case .unavailable(let why): why
        }
    }
}

/// One reminder as EventKit holds it, without EventKit types.
public struct ReminderRecord: Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var list: String
    public var due: Date?
    public var created: Date?
    public var notes: String
    /// EventKit's scale: 0 none, 1–4 high, 5 medium, 6–9 low.
    public var priority: Int
    public var completed: Bool
    /// When it was ticked off (EventKit's `completionDate`); nil while open.
    public var completedAt: Date?
    public var repeats: Bool
    public var readOnly: Bool
    /// It has an alert (a time or a place); Someday leaves such reminders out, since they will come up by themselves.
    public var hasAlarm: Bool
    /// The due date carries a time of day. Nil: not known, so a due at local midnight counts as a day only (the app's
    /// convention everywhere else).
    public var dueHasTime: Bool?
    /// How it repeats, when it does and the rule could be read; Later moves a repeating one only when this says it is safe.
    public var repeatRule: RepeatRule?

    public init(id: String, title: String, list: String = "", due: Date? = nil, created: Date? = nil, notes: String = "",
                priority: Int = 0, completed: Bool = false, completedAt: Date? = nil, repeats: Bool = false, readOnly: Bool = false,
                hasAlarm: Bool = false, dueHasTime: Bool? = nil, repeatRule: RepeatRule? = nil) {
        self.id = id; self.title = title; self.list = list; self.due = due; self.created = created; self.notes = notes
        self.priority = priority; self.completed = completed; self.completedAt = completedAt; self.repeats = repeats || repeatRule != nil
        self.readOnly = readOnly; self.hasAlarm = hasAlarm; self.dueHasTime = dueHasTime; self.repeatRule = repeatRule
    }

    /// The reminder as remindctl prints it, which is what `ReminderView` reads.
    public var raw: RawReminder {
        RawReminder(id: id, title: title, listName: list, dueDate: due.map(Self.stamp), creationDate: created.map(Self.stamp),
                    notes: notes, priority: Self.priorityName(priority), isCompleted: completed,
                    recurrenceRule: repeats ? .string("repeats") : nil)
    }

    /// remindctl's priority names.
    public static func priorityName(_ p: Int) -> String {
        switch p {
        case 1...4: "high"
        case 5: "medium"
        case 6...9: "low"
        default: "none"
        }
    }

    /// `2026-12-01T09:30:00Z`: UTC, as `ReminderView.timestamp` reads it.
    static func stamp(_ d: Date) -> String {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        let x = c.dateComponents([.year, .month, .day, .hour, .minute, .second], from: d)
        return String(format: "%04d-%02d-%02dT%02d:%02d:%02dZ", x.year!, x.month!, x.day!, x.hour!, x.minute!, x.second!)
    }
}

public protocol ReminderStore: Sendable {
    func permission() async -> EventKitPermission
    /// Asks the system once (the app's own prompt); afterwards returns what was decided.
    func requestAccess() async -> EventKitPermission
    /// Every incomplete reminder in every list, read fresh.
    func openReminders() async throws -> [ReminderRecord]
    /// Reminders completed between `from` and `to`, every list. Read only while Upcoming shows completed items.
    func completedReminders(from: Date, to: Date) async throws -> [ReminderRecord]
    /// One reminder, open or completed.
    func reminder(id: String) async throws -> ReminderRecord?
    func setCompleted(id: String, _ done: Bool) async throws
    /// Gives a reminder a due day (no time, no alert), or takes it away with nil. The side panel's Someday only.
    func setDue(id: String, _ due: DateComponents?) async throws
    /// Later: moves a reminder's due date to `due` (a time of day only when `due.timed`). Its alerts at a fixed time and
    /// its start date move by the same amount, so nothing still fires at the old time; alerts relative to the due date
    /// follow by themselves. Undo is the same call with the date it had.
    func moveDue(id: String, to due: ReminderDue) async throws
    /// Fires when Reminders changes outside the app.
    func changes() async -> AsyncStream<Void>
}

/// Reminders held in memory: for tests, previews and the fixture app. Never reads the real store.
public actor InMemoryReminderStore: ReminderStore {
    public private(set) var records: [ReminderRecord]
    public private(set) var current: EventKitPermission
    public private(set) var requests = 0
    public private(set) var writes = 0
    /// Reads of completed reminders, so tests can check they happen only when wanted.
    public private(set) var completedReads = 0
    private let grantOnRequest: Bool
    private let clock: @Sendable () -> Date
    /// When set, writes report success but change nothing, so read-back fails.
    private var dropWrites = false
    private var listeners: [AsyncStream<Void>.Continuation] = []

    public init(_ records: [ReminderRecord], permission: EventKitPermission = .granted, grantOnRequest: Bool = true,
                clock: @escaping @Sendable () -> Date = { Date() }) {
        self.records = records; self.current = permission; self.grantOnRequest = grantOnRequest; self.clock = clock
    }

    public func permission() -> EventKitPermission { current }

    public func requestAccess() -> EventKitPermission {
        requests += 1
        if current == .notDetermined { current = grantOnRequest ? .granted : .denied }
        return current
    }

    public func openReminders() throws -> [ReminderRecord] {
        guard current == .granted else { throw RemindersError.notGranted }
        return records.filter { !$0.completed }
    }

    public func completedReminders(from: Date, to: Date) throws -> [ReminderRecord] {
        guard current == .granted else { throw RemindersError.notGranted }
        completedReads += 1
        return records.filter { r in r.completed && r.completedAt.map { $0 >= from && $0 <= to } == true }
    }

    public func reminder(id: String) throws -> ReminderRecord? {
        guard current == .granted else { throw RemindersError.notGranted }
        return records.first { $0.id == id }
    }

    public func setCompleted(id: String, _ done: Bool) throws {
        guard current == .granted else { throw RemindersError.notGranted }
        guard let i = records.firstIndex(where: { $0.id == id }) else { throw RemindersError.notFound }
        guard !records[i].readOnly else { throw RemindersError.readOnly }
        writes += 1
        if dropWrites { return }
        if done, records[i].repeats {
            // EventKit moves a repeating reminder on to its next occurrence and keeps it open.
            records[i].due = records[i].due.map { $0.addingTimeInterval(7 * 86400) }
        } else {
            records[i].completed = done
            records[i].completedAt = done ? clock() : nil
        }
    }

    public func setDue(id: String, _ due: DateComponents?) throws {
        guard current == .granted else { throw RemindersError.notGranted }
        guard let i = records.firstIndex(where: { $0.id == id }) else { throw RemindersError.notFound }
        guard !records[i].readOnly else { throw RemindersError.readOnly }
        writes += 1
        if dropWrites { return }
        records[i].due = due.flatMap { c in
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = c.timeZone ?? .current
            return cal.date(from: DateComponents(year: c.year, month: c.month, day: c.day))
        }
    }

    public func moveDue(id: String, to due: ReminderDue) throws {
        guard current == .granted else { throw RemindersError.notGranted }
        guard let i = records.firstIndex(where: { $0.id == id }) else { throw RemindersError.notFound }
        guard !records[i].readOnly else { throw RemindersError.readOnly }
        writes += 1
        if dropWrites { return }
        records[i].due = due.date
        records[i].dueHasTime = due.timed
    }

    public func changes() -> AsyncStream<Void> {
        let (stream, continuation) = AsyncStream<Void>.makeStream()
        listeners.append(continuation)
        return stream
    }

    // Test controls.
    public func setPermission(_ p: EventKitPermission) { current = p }
    public func setDropWrites(_ on: Bool) { dropWrites = on }
    /// Changes the store as if from the Reminders app, and tells listeners.
    public func replace(_ records: [ReminderRecord]) {
        self.records = records
        listeners.forEach { $0.yield() }
    }
}
