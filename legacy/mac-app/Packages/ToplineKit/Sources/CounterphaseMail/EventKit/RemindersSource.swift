// Apple Reminders for Counterphase: read live, never stored; complete, reopen and Later (a real due-date move, Undo puts
// the old date back) one reminder at a time, each read back. Port of tools/nc/nclib/reminders.py around `ReminderView` (M1). Owner: M7.

import Foundation
import CounterphaseCore

/// A reminder ticked off recently: shown struck through in Upcoming when the owner asks to see completed items. Never
/// part of `RemindersSource.items()`, so the Brief and the badge never count it.
public struct CompletedReminder: Sendable, Hashable, Identifiable {
    public var item: ReminderItem
    /// When it was completed.
    public var completed: Timestamp

    public init(item: ReminderItem, completed: Timestamp) { self.item = item; self.completed = completed }

    public var id: String { item.id }
}

public actor RemindersSource {
    /// How far back completed reminders are read.
    public static let completedDays = 14

    public static let snoozeKind = "reminder"

    public enum CompleteOutcome: Equatable, Sendable {
        case completed
        /// A repeating reminder moved on to its next occurrence instead of closing.
        case nextOccurrence
        case alreadyDone
    }

    private let store: any ReminderStore
    private let snoozes: any SnoozeStore
    private let timeZone: TimeZone
    private let clock: @Sendable () -> Date
    /// Open reminders with an alert, from the last read (`items()`): Someday leaves them out.
    public private(set) var alarmed: Set<String> = []

    public init(store: any ReminderStore, snoozes: any SnoozeStore, timeZone: TimeZone = .current,
                clock: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store; self.snoozes = snoozes; self.timeZone = timeZone; self.clock = clock
    }

    private var now: Timestamp { Timestamp(clock().timeIntervalSince1970) }

    public func permission() async -> EventKitPermission { await store.permission() }

    /// Shows the system prompt the first time; after that only reports what was decided.
    public func requestAccess() async -> EventKitPermission {
        let p = await store.permission()
        return p == .notDetermined ? await store.requestAccess() : p
    }

    public func changes() async -> AsyncStream<Void> { await store.changes() }

    /// Open reminders for the screen, through `ReminderView`: tiers, ranks and reasons.
    public func items() async throws -> [ReminderItem] {
        guard await store.permission() == .granted else { throw RemindersError.notGranted }
        let records = try await store.openReminders()
        alarmed = Set(records.filter(\.hasAlarm).map(\.id))
        let n = now
        clearLocalSnoozes()
        return ReminderView.view(records.map(\.raw), now: n, timeZone: timeZone)
    }

    /// Reminders completed since the start of the day `days - 1` days ago, newest first. Read only on request.
    public func completed(days: Int = RemindersSource.completedDays, calendar base: Calendar = .current) async throws -> [CompletedReminder] {
        guard await store.permission() == .granted else { throw RemindersError.notGranted }
        var cal = base
        cal.timeZone = timeZone
        let now = clock()
        let from = cal.date(byAdding: .day, value: -(max(1, days) - 1), to: cal.startOfDay(for: now)) ?? now
        let n = self.now
        return try await store.completedReminders(from: from, to: now.addingTimeInterval(60)).compactMap { r in
            guard let at = r.completedAt else { return nil }
            let due = r.due.map { Timestamp($0.timeIntervalSince1970) }
            let item = ReminderItem(id: r.id, title: r.title.isEmpty ? "(untitled)" : r.title, list: r.list, due: due,
                                    dueText: due.map { ReminderView.dateText($0, now: n, timeZone: timeZone) } ?? "",
                                    created: r.created.map { Timestamp($0.timeIntervalSince1970) },
                                    note: r.notes.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(200).description,
                                    repeats: r.repeats)
            return CompletedReminder(item: item, completed: Timestamp(at.timeIntervalSince1970))
        }
        .sorted { a, b in a.completed != b.completed ? a.completed > b.completed : a.item.title < b.item.title }
    }

    /// Completes one reminder, then reads Reminders again to confirm it is no longer open.
    public func complete(_ id: String) async throws -> CompleteOutcome {
        try Self.check(id)
        guard let before = try await store.reminder(id: id) else { throw RemindersError.notFound }
        if before.completed { return .alreadyDone }
        try await store.setCompleted(id: id, true)
        guard let still = try await store.openReminders().first(where: { $0.id == id }) else { return .completed }
        if before.repeats, still.due != before.due { return .nextOccurrence }
        throw RemindersError.notReadBack
    }

    /// Reopens one reminder (the undo of complete), then reads it back among the open ones.
    public func reopen(_ id: String) async throws {
        try Self.check(id)
        guard let before = try await store.reminder(id: id) else { throw RemindersError.notFound }
        if before.completed { try await store.setCompleted(id: id, false) }
        guard try await store.openReminders().contains(where: { $0.id == id }) else { throw RemindersError.notReadBack }
    }

    /// Gives an undated reminder a day (the side panel's Someday), then reads it back with that day. Only a reminder
    /// that has no date is changed; one with a date is left alone.
    public func giveDay(_ id: String, day: Date, calendar base: Calendar = .current) async throws {
        try Self.check(id)
        guard let before = try await store.reminder(id: id) else { throw RemindersError.notFound }
        guard before.due == nil else { return }
        var cal = base
        cal.timeZone = timeZone
        var c = cal.dateComponents([.year, .month, .day], from: day)
        c.timeZone = timeZone
        try await store.setDue(id: id, c)
        guard let after = try await store.reminder(id: id), let due = after.due,
              cal.isDate(due, inSameDayAs: day) else { throw RemindersError.notReadBack }
    }

    /// Later: moves the reminder's due date in Reminders to the choice (Mail's times; a time of day is kept), then reads
    /// it back. Every device sees the new date. A repeating reminder moves only when that moves just this occurrence
    /// (`ReminderLaterPlan.repeatMovesSafely`); otherwise `RemindersError.repeatsMoveInReminders`.
    public func later(_ id: String, _ choice: ReminderLater, calendar base: Calendar = .current) async throws -> ReminderMove {
        try Self.check(id)
        guard let before = try await store.reminder(id: id) else { throw RemindersError.notFound }
        guard !before.completed else { throw RemindersError.notFound }
        guard !before.readOnly else { throw RemindersError.readOnly }
        var cal = base
        cal.timeZone = timeZone
        let now = clock()
        let from = before.due.map { ReminderDue(date: $0, timed: before.dueHasTime ?? !Self.isMidnight($0, cal)) }
        let to = ReminderLaterPlan.target(choice, from: from, now: now, calendar: cal)
        guard to.timed ? to.date > now : to.date >= cal.startOfDay(for: now) else { throw RemindersError.invalidTime }
        if before.repeats, !ReminderLaterPlan.repeatMovesSafely(before.repeatRule, from: before.due, to: to.date, now: now, calendar: cal) {
            throw RemindersError.repeatsMoveInReminders
        }
        try await store.moveDue(id: id, to: to)
        guard let after = try await store.reminder(id: id), let due = after.due, abs(due.timeIntervalSince(to.date)) < 60 else {
            throw RemindersError.notReadBack
        }
        return ReminderMove(id: id, title: before.title, from: from, to: to)
    }

    /// Undo of Later: the exact due date it had (or none), read back.
    public func undoLater(_ move: ReminderMove) async throws {
        try Self.check(move.id)
        guard try await store.reminder(id: move.id) != nil else { throw RemindersError.notFound }
        if let from = move.from {
            try await store.moveDue(id: move.id, to: from)
            guard let after = try await store.reminder(id: move.id), let due = after.due, abs(due.timeIntervalSince(from.date)) < 60 else {
                throw RemindersError.notReadBack
            }
        } else {
            try await store.setDue(id: move.id, nil)
            guard let after = try await store.reminder(id: move.id), after.due == nil else { throw RemindersError.notReadBack }
        }
    }

    /// Before 8 December 2026 Later was a snooze kept only in Counterphase, so a reminder could be hidden here while
    /// Reminders and the iPhone showed it due. Those snoozes are dropped once: the reminders show again where they are due.
    private var snoozesCleared = false
    private func clearLocalSnoozes() {
        guard !snoozesCleared else { return }
        snoozesCleared = true
        for key in ((try? snoozes.snoozedKeys(kind: Self.snoozeKind, now: 0)) ?? [:]).keys {
            try? snoozes.clearSnooze(kind: Self.snoozeKind, key: key)
        }
    }

    static func isMidnight(_ d: Date, _ cal: Calendar) -> Bool {
        let c = cal.dateComponents([.hour, .minute, .second], from: d)
        return c.hour == 0 && c.minute == 0 && c.second == 0
    }

    /// The Reminders app's link to one reminder.
    public nonisolated static func openURL(_ id: String) -> URL? {
        guard (try? check(id)) != nil else { return nil }
        return URL(string: "x-apple-reminderkit://REMCDReminder/" + id)
    }

    /// Same rule as the prototype: identifiers are letters, digits and hyphens.
    static func check(_ id: String) throws {
        guard !id.isEmpty, id.allSatisfy({ ($0.isLetter || $0.isNumber) && $0.isASCII || $0 == "-" }) else {
            throw RemindersError.notFound
        }
    }
}
