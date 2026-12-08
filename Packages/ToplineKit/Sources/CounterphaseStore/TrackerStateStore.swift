// Local marks on the Tracking panel's trackers (`tracker_state`): Received, Hide, Not a delivery, and the cached model
// answers (verdicts and item names) per tracker key. Nothing here touches a mailbox.

import Foundation
import GRDB
import CounterphaseCore

public struct TrackerStateStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    public enum Namespace {
        public static func sender(_ org: String) -> String { "sender|" + org }
        public static func verdict(_ key: String) -> String { "model|" + key }
        public static func name(_ key: String) -> String { "name|" + key }
    }

    /// Every row: key → (state, at).
    public func all() throws -> [String: (state: String, at: Timestamp)] {
        try db.read { db in
            var out: [String: (state: String, at: Timestamp)] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT key, state, at FROM tracker_state") { out[r["key"]] = (r["state"], r["at"]) }
            return out
        }
    }

    public func state(_ key: String) throws -> String? {
        try db.read { try String.fetchOne($0, sql: "SELECT state FROM tracker_state WHERE key = ?", arguments: [key]) }
    }

    public func set(_ key: String, state: String, at: Timestamp) throws {
        try db.write {
            try $0.execute(sql: "INSERT OR REPLACE INTO tracker_state(key, state, at) VALUES (?, ?, ?)", arguments: [key, state, at])
        }
    }

    public func remove(_ key: String) throws {
        try db.write { try $0.execute(sql: "DELETE FROM tracker_state WHERE key = ?", arguments: [key]) }
    }
}
