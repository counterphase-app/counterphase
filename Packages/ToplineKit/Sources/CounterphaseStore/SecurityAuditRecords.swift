// Slice G: persistence for the content-free security audit log shown in Settings → Privacy.
// Stored as a bounded JSON ring buffer in the `setting` table (no schema migration required).

import CounterphaseCore
import Foundation
import GRDB

extension CounterphaseStore {
    private static let securityAuditKey = "security.audit.log"
    private static let securityAuditLimit = 200

    /// Appends one content-free security audit entry, keeping the most recent 200 entries.
    /// Collapses duplicate `(source, action, target, score, signals)` entries recorded within 60 seconds so
    /// re-opening the same flagged item does not flood the log.
    public func appendSecurityAudit(_ entry: SecurityAuditEntry) throws {
        try db.write { db in
            var entries: [SecurityAuditEntry] = []
            if let raw = try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?", arguments: [Self.securityAuditKey]),
               let decoded = try? JSONDecoder().decode([SecurityAuditEntry].self, from: Data(raw.utf8)) {
                entries = decoded
            }
            if let last = entries.last,
               last.source == entry.source,
               last.action == entry.action,
               last.target == entry.target,
               last.score == entry.score,
               last.signals == entry.signals,
               abs(entry.ts - last.ts) < 60 {
                return
            }
            entries.append(entry)
            if entries.count > Self.securityAuditLimit {
                entries = Array(entries.suffix(Self.securityAuditLimit))
            }
            let json = String(decoding: try JSONEncoder.sorted.encode(entries), as: UTF8.self)
            try db.execute(
                sql: "INSERT INTO setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                arguments: [Self.securityAuditKey, json]
            )
        }
    }

    /// Content-free security audit entries, oldest first.
    public func securityAuditLog() throws -> [SecurityAuditEntry] {
        guard let entries = try setting(Self.securityAuditKey, as: [SecurityAuditEntry].self) else { return [] }
        return entries
    }

    /// Removes all recorded security audit entries.
    public func clearSecurityAuditLog() throws {
        try setSetting(Self.securityAuditKey, nil)
    }
}
