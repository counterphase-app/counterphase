// What the guarded writer (M6) keeps locally: the content-free write log, the one undo token, local snoozes, and
// location changes after a verified archive or flag change. Uses the v1 tables `write_log`, `undo_token` and `snooze`;
// no schema change.

import CounterphaseCore
import Foundation
import GRDB

/// One row of `write_log`: when, where and what, and how it ended. Never a subject, sender or text.
public struct WriteLogEntry: Sendable, Hashable {
    public var ts: Timestamp
    public var account: String
    public var folder: String
    public var uid: Int64?
    /// e.g. "+Flagged", "-Seen", "move->Archive", "copy<-INBOX", "-InboxLabel", "draft".
    public var action: String
    /// "ok", "verified" or "failed: <fixed reason>".
    public var result: String
    public init(ts: Timestamp, account: String, folder: String, uid: Int64?, action: String, result: String) {
        self.ts = ts; self.account = account; self.folder = folder; self.uid = uid; self.action = action; self.result = result
    }
}

extension CounterphaseStore {
    // MARK: - Write log

    public func appendWriteLog(_ e: WriteLogEntry, statsAction: StatsMailAction? = nil,
                               timeZone: TimeZone = .autoupdatingCurrent) throws {
        try db.write { db in
            try db.execute(sql: "INSERT INTO write_log(ts, account, folder, uid, action, result) VALUES (?, ?, ?, ?, ?, ?)",
                           arguments: [e.ts, e.account, e.folder, e.uid, e.action, e.result])
            if let statsAction, e.result == "ok" {
                let day = ReadingStats.day(Date(timeIntervalSince1970: TimeInterval(e.ts)),
                                           calendar: ReadingStats.localCalendar(timeZone: timeZone))
                try db.execute(sql: """
                    INSERT INTO stats_mail_action(day, action, count) VALUES (?, ?, 1)
                    ON CONFLICT(day, action) DO UPDATE SET count = count + 1
                    """, arguments: [day, statsAction.rawValue])
            }
        }
    }

    /// Reverse the original day's count once, after the mailbox has been put back. The write log also supports
    /// undo tokens created before counts were reversible.
    public func reverseMailAction(_ action: StatsMailAction, at source: LocationKey, write: String, now: Timestamp) throws {
        try db.write { db in
            guard let row = try Row.fetchOne(db, sql: """
                SELECT id, ts FROM write_log WHERE account = ? AND folder = ? AND uid = ? AND action = ? AND result = 'ok'
                ORDER BY id DESC LIMIT 1
                """, arguments: [source.account, source.folder, source.uid, write]) else { return }
            let id: Int64 = row["id"]
            let receipt = "undo-stat:\(id)"
            guard (try Bool.fetchOne(db, sql: "SELECT EXISTS (SELECT 1 FROM write_log WHERE action = ?)",
                                     arguments: [receipt])) != true else { return }
            let ts: Timestamp = row["ts"]
            let day = ReadingStats.day(Date(timeIntervalSince1970: TimeInterval(ts)), calendar: ReadingStats.localCalendar())
            try db.execute(sql: "UPDATE stats_mail_action SET count = MAX(0, count - 1) WHERE day = ? AND action = ?",
                           arguments: [day, action.rawValue])
            try db.execute(sql: "INSERT INTO write_log(ts, account, folder, uid, action, result) VALUES (?, ?, ?, ?, ?, 'ok')",
                           arguments: [now, source.account, source.folder, source.uid, receipt])
        }
    }

    /// The write log in order, oldest first.
    public func writeLog() throws -> [WriteLogEntry] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM write_log ORDER BY id").map {
                WriteLogEntry(ts: $0["ts"], account: $0["account"], folder: $0["folder"], uid: $0["uid"], action: $0["action"],
                              result: $0["result"])
            }
        }
    }

    // MARK: - Undo token (one: the last undoable change)

    public func setUndoToken(_ token: String, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO undo_token(id, token, created) VALUES (1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET token = excluded.token, created = excluded.created
                """, arguments: [token, now])
        }
    }

    public func undoToken() throws -> String? {
        try db.read { try String.fetchOne($0, sql: "SELECT token FROM undo_token WHERE id = 1") }
    }

    public func clearUndoToken() throws {
        try db.write { try $0.execute(sql: "DELETE FROM undo_token") }
    }

    // MARK: - Later (local snooze)

    public func setSnooze(kind: String, key: String, until: Timestamp, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: "INSERT OR REPLACE INTO snooze(kind, key, until, created) VALUES (?, ?, ?, ?)",
                           arguments: [kind, key, until, now])
        }
    }

    public func removeSnooze(kind: String, key: String) throws {
        try db.write { try $0.execute(sql: "DELETE FROM snooze WHERE kind = ? AND key = ?", arguments: [kind, key]) }
    }

    public func nextSnoozeExpiry(after now: Timestamp) throws -> Timestamp? {
        try db.read { try Timestamp.fetchOne($0, sql: "SELECT MIN(until) FROM snooze WHERE until > ?", arguments: [now]) }
    }

    /// key → until, for snoozes that have not run out.
    public func snoozed(kind: String, now: Timestamp) throws -> [String: Timestamp] {
        try db.read { db in
            Dictionary(try Row.fetchAll(db, sql: "SELECT key, until FROM snooze WHERE kind = ? AND until > ?", arguments: [kind, now])
                .map { ($0["key"], $0["until"]) }, uniquingKeysWith: { a, _ in a })
        }
    }

    // MARK: - Locations after a verified write

    /// Replace the flags of one location (after they were read back from the server).
    public func setFlags(_ flags: [String], at key: LocationKey, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: """
                UPDATE location SET flags = ?, last_seen = ? WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ?
                """, arguments: [flags.joined(separator: " "), now, key.account, key.folder, key.uidvalidity, key.uid])
        }
    }

    /// Replace the Gmail labels of one location (after they were read back from the server).
    public func setLabels(_ labels: [String], at key: LocationKey, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: """
                UPDATE location SET labels = ?, last_seen = ? WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ?
                """, arguments: [labels.joined(separator: " "), now, key.account, key.folder, key.uidvalidity, key.uid])
        }
    }

    /// A message moved (verified copy, original removed): the old location is gone, the new one is recorded with the
    /// old one's flags, labels and time. One transaction.
    public func relocate(msgID: Int64, from old: LocationKey, to new: LocationKey, role: FolderRole, now: Timestamp) throws {
        try db.write { db in
            let row = try Row.fetchOne(db, sql: """
                SELECT flags, labels, ts FROM location WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ?
                """, arguments: [old.account, old.folder, old.uidvalidity, old.uid])
            try db.execute(sql: """
                UPDATE location SET gone_at = ? WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ?
                """, arguments: [now, old.account, old.folder, old.uidvalidity, old.uid])
            try db.execute(sql: """
                INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, ts, first_seen, last_seen, gone_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                ON CONFLICT(account, folder, uidvalidity, uid) DO UPDATE SET
                  msg_id = excluded.msg_id, role = excluded.role, flags = excluded.flags, labels = excluded.labels, last_seen = excluded.last_seen,
                  gone_at = NULL
                """, arguments: [msgID, new.account, new.folder, role.rawValue, new.uidvalidity, new.uid,
                                 (row?["flags"] as String?) ?? "", (row?["labels"] as String?) ?? "", (row?["ts"] as Timestamp?) ?? now,
                                 now, now])
        }
    }

    /// Records a sent message locally right after SMTP acceptance so it immediately appears in conversations and
    /// Sent search before the next IMAP sync. Uses a provisional location (`uidvalidity = 0`, negative `uid`) that
    /// `record(_:now:)` retires once the real Sent copy syncs.
    @discardableResult
    public func recordSent(mid: String, account: String, sentFolder: String?, from: String, to: String, cc: String = "",
                           subject: String, inReplyTo: String = "", refs: String = "", plainText: String,
                           ts: Timestamp) throws -> Int64 {
        let cleanMid = mid.trimmingCharacters(in: CharacterSet(charactersIn: " <>\t\r\n")).lowercased()
        let cleanInReplyTo = inReplyTo.trimmingCharacters(in: CharacterSet(charactersIn: " <>\t\r\n")).lowercased()
        let snippet = String(plainText.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(240))
        let folder = (sentFolder?.isEmpty == false ? sentFolder! : "Sent")
        return try db.write { db in
            let root = Self.resolveRoot(account: account, mid: cleanMid, inReplyTo: cleanInReplyTo, refs: refs, in: db)
            let msgID: Int64
            if let existing = try Int64.fetchOne(db, sql: "SELECT id FROM message WHERE account = ? AND mid = ?",
                                                 arguments: [account, cleanMid]) {
                msgID = existing
                try db.execute(sql: """
                    UPDATE message SET snippet = CASE WHEN snippet = '' THEN ? ELSE snippet END,
                                       root = CASE WHEN root = '' THEN ? ELSE root END
                    WHERE id = ?
                    """, arguments: [snippet, root, msgID])
            } else {
                try db.execute(sql: """
                    INSERT INTO message(mid, account, ts, hdr_ts, from_name, from_addr, to_addrs, cc_addrs, reply_to, subject,
                      in_reply_to, refs, list_unsub, list_id, precedence, auto_submitted, esp, return_path, size, snippet,
                      list_unsub_post, list_unsub_host, list_unsub_url, reply_line, root)
                    VALUES (?, ?, ?, ?, '', ?, ?, ?, '', ?, ?, ?, 0, '', '', '', 0, '', ?, ?, 0, '', '', NULL, ?)
                    """, arguments: [cleanMid, account, ts, ts, from.lowercased(), to.lowercased(), cc.lowercased(), subject,
                                     cleanInReplyTo, refs, plainText.utf8.count, snippet, root])
                msgID = db.lastInsertedRowID
            }
            // Store authored plain text so reopening the thread shows what you wrote immediately.
            try db.execute(sql: """
                INSERT INTO body(msg_id, raw, text, kind, rich, attachments, fetched) VALUES (?, NULL, ?, 'plain', 0, '[]', ?)
                ON CONFLICT(msg_id) DO UPDATE SET text = CASE WHEN length(excluded.text) > length(COALESCE(body.text, '')) THEN excluded.text ELSE body.text END,
                                                  fetched = excluded.fetched
                """, arguments: [msgID, plainText, ts])
            // Attach a provisional Sent location unless a real Sent location already exists for this message.
            let hasRealSent = (try Bool.fetchOne(db, sql: """
                SELECT EXISTS (SELECT 1 FROM location l WHERE l.msg_id = ? AND l.gone_at IS NULL AND l.uidvalidity <> 0 AND (\(Self.sentFilter)))
                """, arguments: [msgID])) ?? false
            if !hasRealSent {
                let minUID = (try Int64.fetchOne(db, sql: """
                    SELECT MIN(uid) FROM location WHERE account = ? AND folder = ? AND uidvalidity = 0
                    """, arguments: [account, folder])) ?? 0
                let provisionalUID = min(minUID - 1, -1)
                try db.execute(sql: """
                    INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, ts, first_seen, last_seen, gone_at)
                    VALUES (?, ?, ?, 'sent', 0, ?, '\\Seen', '\\Sent', ?, ?, ?, NULL)
                    ON CONFLICT(account, folder, uidvalidity, uid) DO NOTHING
                    """, arguments: [msgID, account, folder, provisionalUID, ts, ts, ts])
            }
            return msgID
        }
    }

    /// The current (not gone) location of a message in one folder, if any.
    public func location(msgID: Int64, account: String, folder: String) throws -> (key: LocationKey, role: FolderRole, flags: [String])? {
        try db.read { db in
            guard let r = try Row.fetchOne(db, sql: """
                SELECT account, folder, uidvalidity, uid, role, flags FROM location
                WHERE msg_id = ? AND account = ? AND folder = ? AND gone_at IS NULL ORDER BY uid DESC LIMIT 1
                """, arguments: [msgID, account, folder]) else { return nil }
            return (LocationKey(account: r["account"], folder: r["folder"], uidvalidity: r["uidvalidity"], uid: r["uid"]),
                    FolderRole(rawValue: r["role"]) ?? .inbox, (r["flags"] as String? ?? "").split(separator: " ").map(String.init))
        }
    }

    /// Addresses this account has sent from, most used first (messages seen in a sent folder).
    public func sentFromAddresses(account: String) throws -> [String] {
        try db.read { db in
            try String.fetchAll(db, sql: """
                SELECT m.from_addr FROM message m JOIN location l ON l.msg_id = m.id
                WHERE l.account = ? AND l.role = 'sent' AND m.from_addr <> '' GROUP BY m.from_addr ORDER BY COUNT(*) DESC
                """, arguments: [account])
        }
    }
}
