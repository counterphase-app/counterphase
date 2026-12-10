// The Counterphase-only calendar (0.1.2): events that live in this store alone, never synced to iCloud, Google or
// Outlook. Screenshot to Agenda adds to it by default for a batch, so a work week never pollutes a personal calendar.
// Agenda and the Brief read it beside EventKit (CounterphaseMail/EventKit/LocalCalendarEvents.swift).

import Foundation
import GRDB

public struct LocalEvent: Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var start: Date
    public var end: Date
    public var allDay: Bool
    /// IANA identifier the event was read in, or empty.
    public var timeZone: String
    public var location: String
    public var notes: String
    /// "Teams", "Zoom", "Google Meet", "Webex", or nil.
    public var callPlatform: String?
    /// Where it came from ("From a screenshot"), shown quietly in the detail.
    public var sourceNote: String
    public var createdAt: Date

    public init(id: String = UUID().uuidString, title: String, start: Date, end: Date, allDay: Bool = false, timeZone: String = "",
                location: String = "", notes: String = "", callPlatform: String? = nil, sourceNote: String = "", createdAt: Date = Date()) {
        self.id = id; self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.timeZone = timeZone
        self.location = location; self.notes = notes; self.callPlatform = callPlatform; self.sourceNote = sourceNote; self.createdAt = createdAt
    }
}

public enum LocalCalendarError: Error, Equatable, Sendable {
    case notFound
    case invalid(String)
}

/// Thread-safe through GRDB; cheap to make.
public struct LocalCalendarStore: Sendable {
    let db: any DatabaseWriter

    public init(db: any DatabaseWriter) { self.db = db }
    public init(store: CounterphaseStore) { self.db = store.db }

    public func insert(_ event: LocalEvent) throws {
        try Self.validate(event)
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO local_event(id, title, start_at, end_at, all_day, time_zone, location, notes, call_platform, source_note, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, arguments: Self.arguments(event))
        }
    }

    /// Every event overlapping `[from, to)`, soonest first.
    public func events(from: Date, to: Date) throws -> [LocalEvent] {
        guard to > from else { return [] }
        return try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT * FROM local_event WHERE start_at < ? AND end_at > ? ORDER BY start_at, id
                """, arguments: [Self.secs(to), Self.secs(from)]).map(Self.event)
        }
    }

    public func event(id: String) throws -> LocalEvent? {
        try db.read { db in try Row.fetchOne(db, sql: "SELECT * FROM local_event WHERE id = ?", arguments: [id]).map(Self.event) }
    }

    /// Replaces the fields of an existing event (its id and creation time stay).
    public func update(_ event: LocalEvent) throws {
        try Self.validate(event)
        try db.write { db in
            try db.execute(sql: """
                UPDATE local_event SET title = ?, start_at = ?, end_at = ?, all_day = ?, time_zone = ?, location = ?, notes = ?,
                  call_platform = ?, source_note = ? WHERE id = ?
                """, arguments: [event.title, Self.secs(event.start), Self.secs(event.end), event.allDay, event.timeZone,
                                 event.location, event.notes, event.callPlatform, event.sourceNote, event.id])
            guard db.changesCount > 0 else { throw LocalCalendarError.notFound }
        }
    }

    public func delete(id: String) throws {
        try db.write { db in
            try db.execute(sql: "DELETE FROM local_event WHERE id = ?", arguments: [id])
            guard db.changesCount > 0 else { throw LocalCalendarError.notFound }
        }
    }

    /// An event with the same title (case and spacing ignored) starting at the same minute is already here.
    public func hasDuplicate(title: String, start: Date) throws -> Bool {
        let key = Self.titleKey(title)
        let minute = Self.secs(start) / 60 * 60
        return try db.read { db in
            try String.fetchAll(db, sql: "SELECT title FROM local_event WHERE start_at >= ? AND start_at < ?",
                                arguments: [minute, minute + 60]).contains { Self.titleKey($0) == key }
        }
    }

    // MARK: Pieces

    public static func titleKey(_ title: String) -> String {
        title.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    static func validate(_ e: LocalEvent) throws {
        if e.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw LocalCalendarError.invalid("An event needs a title.") }
        if e.end < e.start { throw LocalCalendarError.invalid("An event cannot end before it starts.") }
    }

    static func secs(_ d: Date) -> Int64 { Int64(d.timeIntervalSince1970.rounded(.down)) }

    static func arguments(_ e: LocalEvent) -> StatementArguments {
        [e.id, e.title, secs(e.start), secs(e.end), e.allDay, e.timeZone, e.location, e.notes, e.callPlatform, e.sourceNote, secs(e.createdAt)]
    }

    static func event(_ row: Row) -> LocalEvent {
        LocalEvent(id: row["id"], title: row["title"], start: Date(timeIntervalSince1970: TimeInterval(row["start_at"] as Int64)),
                   end: Date(timeIntervalSince1970: TimeInterval(row["end_at"] as Int64)), allDay: row["all_day"],
                   timeZone: row["time_zone"], location: row["location"], notes: row["notes"], callPlatform: row["call_platform"],
                   sourceNote: row["source_note"], createdAt: Date(timeIntervalSince1970: TimeInterval(row["created_at"] as Int64)))
    }
}
