// What Ask was asked, by kind (8 December 2026), for Settings → Learning & You. Only the kind of request and when it was
// made are kept (mail lookup, email drafted, reminder…), never the words, in one small bounded meta value: the last
// 90 days, at most 600 entries. Reset clears it; the remembered facts themselves live in the knowledge store.

import Foundation
import GRDB
import CounterphaseCore

public struct AskLearningStore: Sendable {
    public static let key = "ask.learning"
    /// How long a signal is kept.
    public static let keep: TimeInterval = 90 * 86_400
    public static let maxEntries = 600

    struct Entry: Codable, Equatable {
        var k: String
        var t: Int64
    }

    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    /// Adds one signal (old and surplus ones drop off).
    public func record(_ signal: AskSignal, now: Date) throws {
        let at = Int64(now.timeIntervalSince1970), oldest = at - Int64(Self.keep)
        try db.write { db in
            var entries = try Self.read(db).filter { $0.t >= oldest }
            entries.append(Entry(k: signal.rawValue, t: at))
            if entries.count > Self.maxEntries { entries.removeFirst(entries.count - Self.maxEntries) }
            let json = String(decoding: try JSONEncoder().encode(entries), as: UTF8.self)
            try db.execute(sql: "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                           arguments: [Self.key, json])
        }
    }

    /// The signals since `since`, by kind.
    public func counts(since: Date) throws -> [AskSignal: Int] {
        let from = Int64(since.timeIntervalSince1970)
        return try db.read { db in
            var out: [AskSignal: Int] = [:]
            for e in try Self.read(db) where e.t >= from {
                if let s = AskSignal(rawValue: e.k) { out[s, default: 0] += 1 }
            }
            return out
        }
    }

    /// Forgets every signal (the remembered facts stay; Settings forgets those one by one).
    public func reset() throws {
        try db.write { db in try db.execute(sql: "DELETE FROM meta WHERE key = ?", arguments: [Self.key]) }
    }

    static func read(_ db: Database) throws -> [Entry] {
        guard let s = try String.fetchOne(db, sql: "SELECT value FROM meta WHERE key = ?", arguments: [key]) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: Data(s.utf8))) ?? []
    }
}
