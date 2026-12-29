// Sent text in the search index so Ask can find recent replies even when subjects are in another language.
// The read sync reads the first text part of recent Sent mail (BODY.PEEK, a few kilobytes) and writes it into
// `search_fts` only: no `body` row and no raw copy, so the reader, replies and the pipeline see nothing new. Kept for
// `sentBodyRetentionDays`, like the text of Sent mail the app wrote itself; `pruneSentText` takes it out after that.

import CounterphaseCore
import Foundation
import GRDB

extension CounterphaseStore {
    /// At most this many characters of a Sent message go into the index.
    public static let sentTextChars = 6_000

    /// Sent copies in this folder from the last `sentBodyRetentionDays` whose text is not in the index yet (no stored
    /// body, never read), newest first, at most `limit`.
    public func sentTextCandidates(account: String, folder: String, uidvalidity: Int64, now: Timestamp,
                                   limit: Int) throws -> [(uid: Int64, msgID: Int64)] {
        guard limit > 0 else { return [] }
        let cutoff = now - Self.sentBodyRetentionDays * 86_400
        return try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT l.uid, l.msg_id FROM location l JOIN message m ON m.id = l.msg_id
                WHERE l.account = ? AND l.folder = ? AND l.uidvalidity = ? AND l.gone_at IS NULL AND m.ts >= ?
                  AND NOT EXISTS (SELECT 1 FROM body b WHERE b.msg_id = m.id)
                  AND NOT EXISTS (SELECT 1 FROM sent_text s WHERE s.msg_id = m.id)
                ORDER BY m.ts DESC, m.id DESC LIMIT ?
                """, arguments: [account, folder, uidvalidity, cutoff, limit]).map { ($0["uid"], $0["msg_id"]) }
        }
    }

    /// Writes each message's text into the search index (and marks it read, even when empty, so it is not read again).
    /// A message that has a stored body meanwhile keeps the body's text.
    public func indexSentText(_ texts: [Int64: String], now: Timestamp) throws {
        guard !texts.isEmpty else { return }
        try db.write { db in
            for (id, raw) in texts {
                guard let ts = try Int.fetchOne(db, sql: "SELECT ts FROM message WHERE id = ?", arguments: [id]) else { continue }
                let hasBody = try Bool.fetchOne(db, sql: "SELECT EXISTS (SELECT 1 FROM body WHERE msg_id = ?)", arguments: [id]) ?? false
                let text = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.sentTextChars))
                if !hasBody, !text.isEmpty {
                    try db.execute(sql: "UPDATE search_fts SET body = ? WHERE rowid = ?", arguments: [text, id])
                }
                try db.execute(sql: "INSERT OR REPLACE INTO sent_text(msg_id, ts, fetched) VALUES (?, ?, ?)", arguments: [id, ts, now])
            }
        }
    }

    /// The indexed text of a message with no stored body (Sent mail read for the index), or nil.
    public func indexedText(msgID: Int64) throws -> String? {
        try db.read { db in
            guard try Bool.fetchOne(db, sql: "SELECT EXISTS (SELECT 1 FROM sent_text WHERE msg_id = ?)", arguments: [msgID]) == true
            else { return nil }
            let text = try String.fetchOne(db, sql: "SELECT body FROM search_fts WHERE rowid = ?", arguments: [msgID]) ?? ""
            return text.isEmpty ? nil : text
        }
    }

    /// Takes Sent text older than `sentBodyRetentionDays` out of the index (a stored body's text stays until the body
    /// itself is pruned). Returns how many left.
    @discardableResult
    public func pruneSentText(now: Timestamp) throws -> Int {
        let cutoff = now - Self.sentBodyRetentionDays * 86_400
        return try db.write { db in
            let old = try Int64.fetchAll(db, sql: "SELECT msg_id FROM sent_text WHERE ts < ?", arguments: [cutoff])
            guard !old.isEmpty else { return 0 }
            for id in old {
                let hasBody = try Bool.fetchOne(db, sql: "SELECT EXISTS (SELECT 1 FROM body WHERE msg_id = ?)", arguments: [id]) ?? false
                if !hasBody { try db.execute(sql: "UPDATE search_fts SET body = '' WHERE rowid = ?", arguments: [id]) }
            }
            try db.execute(sql: "DELETE FROM sent_text WHERE ts < ?", arguments: [cutoff])
            return old.count
        }
    }
}
