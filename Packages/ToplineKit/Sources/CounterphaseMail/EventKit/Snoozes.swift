// Later: a local snooze, kept only in the Counterphase store (`snooze` table). Nothing in Reminders or the mailbox
// changes. Port of `actions.later`, `unlater` and `snoozed` in tools/nc/nclib/actions.py. Owner: M7.

import Foundation
import Synchronization
import CounterphaseCore
import CounterphaseStore
import GRDB

public protocol SnoozeStore: Sendable {
    /// Keys still snoozed at `now`, with their end times.
    func snoozedKeys(kind: String, now: Timestamp) throws -> [String: Timestamp]
    func setSnooze(kind: String, key: String, until: Timestamp, now: Timestamp) throws
    func clearSnooze(kind: String, key: String) throws
}

// The store's own snooze methods (WriteRecords.swift, shared with mail Later) satisfy `setSnooze`; these two adapt names.
extension CounterphaseStore: SnoozeStore {
    public func snoozedKeys(kind: String, now: Timestamp) throws -> [String: Timestamp] { try snoozed(kind: kind, now: now) }
    public func clearSnooze(kind: String, key: String) throws { try removeSnooze(kind: kind, key: key) }
}

/// Snoozes in memory, for tests and the fixture app.
public final class MemorySnoozes: SnoozeStore {
    private let rows = Mutex<[String: [String: Timestamp]]>([:])

    public init() {}

    public func snoozedKeys(kind: String, now: Timestamp) throws -> [String: Timestamp] {
        rows.withLock { ($0[kind] ?? [:]).filter { $0.value > now } }
    }

    public func setSnooze(kind: String, key: String, until: Timestamp, now: Timestamp) throws {
        rows.withLock { $0[kind, default: [:]][key] = until }
    }

    public func clearSnooze(kind: String, key: String) throws {
        _ = rows.withLock { $0[kind]?.removeValue(forKey: key) }
    }
}
