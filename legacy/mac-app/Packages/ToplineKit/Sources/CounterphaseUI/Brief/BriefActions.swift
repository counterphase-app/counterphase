// What the Brief can ask for besides mail actions (which go through M5's `MailActions`): completing a
// reminder (M7 implements the real one on EventKit) and storing a Tune note as a `refine` feedback event.

import Foundation
import CounterphaseCore
import CounterphaseStore

/// X on a reminder tile. M7 implements it on EventKit: complete, read back, undoable.
public protocol ReminderCompletion: Sendable {
    /// Marks the reminder done. The outcome is one status-bar line, as for mail.
    func complete(_ item: ReminderItem) async throws -> MailActionOutcome
    /// Reopens the last completed reminder.
    func undo() async throws -> MailActionOutcome
}

/// What F stores: the typed text and what it is about (`mail:writer`, `event:Work`, `reminder:Home`).
/// The payload matches the prototype's `feedback('refine', id, {text, scope})`.
public struct RefineNote: Codable, Sendable, Hashable {
    public var text: String
    public var scope: String
    public init(text: String, scope: String) { self.text = text; self.scope = scope }
}

/// Stores Tune notes. Text is kept for the next model update; nothing changes now.
public protocol BriefFeedback: Sendable {
    func refine(_ note: RefineNote, msgID: Int64?) async throws
}

/// Appends `refine` events to the store's feedback table.
public struct StoreBriefFeedback: BriefFeedback {
    let store: CounterphaseStore
    public init(store: CounterphaseStore) { self.store = store }
    public func refine(_ note: RefineNote, msgID: Int64?) async throws {
        try store.appendFeedback(kind: "refine", msgID: msgID, payload: note)
    }
}

/// Changes nothing; records what was asked. The fixture app and the tests use it until M7.
public actor PreviewReminderCompletion: ReminderCompletion {
    public private(set) var completed: [String] = []
    public private(set) var undos = 0
    public init() {}
    public func complete(_ item: ReminderItem) async throws -> MailActionOutcome {
        completed.append(item.id)
        return MailActionOutcome(message: "Done: preview only, Reminders was not changed", undoable: false)
    }
    public func undo() async throws -> MailActionOutcome {
        undos += 1
        return MailActionOutcome(message: "Nothing to undo", undoable: false)
    }
}

/// Records Tune notes in memory.
public actor PreviewBriefFeedback: BriefFeedback {
    public private(set) var notes: [(RefineNote, Int64?)] = []
    public init() {}
    public func refine(_ note: RefineNote, msgID: Int64?) async throws { notes.append((note, msgID)) }
}
