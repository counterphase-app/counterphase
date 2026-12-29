import CounterphaseCore
import Foundation
import GRDB

extension CounterphaseStore {
    /// Add a batch without reading existing rows or retaining individual reading sessions.
    public func mergeReadingStats(_ stats: [ReadingStat]) throws {
        guard !stats.isEmpty else { return }
        try db.write { db in
            let upsert = try db.cachedStatement(sql: """
                INSERT INTO reading_stat(day, area, category, seconds) VALUES (?, ?, ?, ?)
                ON CONFLICT(day, area, category) DO UPDATE SET seconds = seconds + excluded.seconds
                """)
            for stat in stats where stat.seconds > 0 {
                try upsert.execute(arguments: [stat.day, stat.area.rawValue, stat.category, stat.seconds])
            }
        }
    }

    /// Retain the local day containing the 365-day cutoff and every day after it.
    public func pruneStats(now: Date, calendar: Calendar = ReadingStats.localCalendar()) throws {
        guard let cutoff = calendar.date(byAdding: .day, value: -365, to: now) else { return }
        let firstDay = ReadingStats.day(cutoff, calendar: calendar)
        try db.write { db in
            try db.execute(sql: "DELETE FROM reading_stat WHERE day < ?", arguments: [firstDay])
            try db.execute(sql: "DELETE FROM stats_mail_action WHERE day < ?", arguments: [firstDay])
        }
    }

    /// Refresh only while the widget is visible and limit each read to its display range.
    public func observeStats(from firstDay: String, through lastDay: String) -> AsyncThrowingStream<StatsSnapshot, any Error> {
        let values = ValueObservation.tracking { db in
            try Self.stats(db, from: firstDay, through: lastDay)
        }.removeDuplicates().values(in: db)
        return AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            let task = Task {
                do {
                    for try await snapshot in values { continuation.yield(snapshot) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func stats(from firstDay: String, through lastDay: String) throws -> StatsSnapshot {
        try db.read { try Self.stats($0, from: firstDay, through: lastDay) }
    }

    private static func stats(_ db: Database, from firstDay: String, through lastDay: String) throws -> StatsSnapshot {
        let reading = try Row.fetchAll(db, sql: """
            SELECT day, area, category, seconds FROM reading_stat WHERE day BETWEEN ? AND ?
            ORDER BY day, area, category
            """, arguments: [firstDay, lastDay]).compactMap { row -> ReadingStat? in
                guard let area = ReadingArea(rawValue: row["area"]) else { return nil }
                return ReadingStat(day: row["day"], area: area, category: row["category"], seconds: row["seconds"])
            }
        let mail = try Row.fetchAll(db, sql: """
            SELECT day, action, count FROM stats_mail_action WHERE day BETWEEN ? AND ?
            ORDER BY day, action
            """, arguments: [firstDay, lastDay]).compactMap { row -> MailActionStat? in
                guard let action = StatsMailAction(rawValue: row["action"]) else { return nil }
                return MailActionStat(day: row["day"], action: action, count: row["count"])
            }
        return StatsSnapshot(reading: reading, mail: mail)
    }
}
