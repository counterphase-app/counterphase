// Track (W): the `mail_followup` table (Schema.swift, migration "mail-followup-1"). Local only, like Later: nothing here
// touches a mailbox. The watcher's message read is one indexed query per open conversation (`message_root`).

import Foundation
import GRDB
import CounterphaseCore

public struct MailFollowUpStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }
    public init(store: CounterphaseStore) { self.db = store.db }

    // MARK: Writing

    /// Adds a tracker and returns it with its id. An open tracker for the same conversation and mode is replaced
    /// (one timer per mail), so tracking twice moves the check-in instead of stacking cards.
    @discardableResult
    public func track(_ f: MailFollowUp) throws -> MailFollowUp {
        try db.write { db in
            if !f.threadRoot.isEmpty {
                try db.execute(sql: """
                    DELETE FROM mail_followup WHERE account = ? AND thread_root = ? AND mode = ? AND status = 'waiting'
                    """, arguments: [f.account, f.threadRoot, f.mode.rawValue])
            }
            try db.execute(sql: "DELETE FROM mail_followup WHERE account = ? AND msg_id = ? AND mode = ? AND status = 'waiting'",
                           arguments: [f.account, f.msgID, f.mode.rawValue])
            try db.execute(sql: """
                INSERT INTO mail_followup(account, msg_id, thread_root, mail_id, subject, counterparty, counterparty_addr, mode, due_at,
                  created_at, since_at, status, reminder_id, snooze_count, note, resolved_mid, resolved_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, arguments: [f.account, f.msgID, f.threadRoot, f.mailID, f.subject, f.counterparty, f.counterpartyAddr,
                                 f.mode.rawValue, f.dueAt, f.createdAt, f.sinceAt, f.status.rawValue, f.reminderID, f.snoozeCount,
                                 f.note, f.resolvedMid, f.resolvedAt])
            var out = f
            out.id = db.lastInsertedRowID
            return out
        }
    }

    /// Puts a tracker back exactly as it was (Undo of Done or Still waiting).
    public func restore(_ f: MailFollowUp) throws {
        try db.write { db in
            try db.execute(sql: """
                UPDATE mail_followup SET due_at = ?, since_at = ?, status = ?, reminder_id = ?, snooze_count = ?, note = ?,
                  resolved_mid = ?, resolved_at = ? WHERE id = ?
                """, arguments: [f.dueAt, f.sinceAt, f.status.rawValue, f.reminderID, f.snoozeCount, f.note, f.resolvedMid,
                                 f.resolvedAt, f.id])
        }
    }

    public func remove(_ id: Int64) throws {
        try db.write { try $0.execute(sql: "DELETE FROM mail_followup WHERE id = ?", arguments: [id]) }
    }

    public func setStatus(_ id: Int64, _ status: MailFollowUpStatus, resolvedMid: String? = nil, at: Timestamp? = nil) throws {
        try db.write { db in
            try db.execute(sql: "UPDATE mail_followup SET status = ?, resolved_mid = ?, resolved_at = ? WHERE id = ?",
                           arguments: [status.rawValue, resolvedMid, at, id])
        }
    }

    /// Still waiting: the check-in moves on and the count of check-ins goes up.
    public func stillWaiting(_ id: Int64, until: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: "UPDATE mail_followup SET due_at = ?, snooze_count = snooze_count + 1 WHERE id = ?",
                           arguments: [until, id])
        }
    }

    /// Change the check-in (the chooser on a tracked mail, Agenda's Later).
    public func move(_ id: Int64, to due: Timestamp) throws {
        try db.write { try $0.execute(sql: "UPDATE mail_followup SET due_at = ? WHERE id = ?", arguments: [due, id]) }
    }

    public func setReminder(_ id: Int64, reminderID: String?) throws {
        try db.write { try $0.execute(sql: "UPDATE mail_followup SET reminder_id = ? WHERE id = ?", arguments: [reminderID, id]) }
    }

    /// The watcher's changes, in one transaction. Returns the trackers a real reply closed.
    @discardableResult
    public func apply(_ changes: [FollowUpChange]) throws -> [Int64] {
        guard !changes.isEmpty else { return [] }
        return try db.write { db in
            var resolved: [Int64] = []
            for c in changes {
                switch c {
                case .resolve(let id, let by, let at):
                    try db.execute(sql: "UPDATE mail_followup SET status = 'resolved', resolved_mid = ?, resolved_at = ? WHERE id = ? AND status = 'waiting'",
                                   arguments: [by, at, id])
                    if db.changesCount > 0 { resolved.append(id) }
                case .reanchor(let id, let since):
                    try db.execute(sql: "UPDATE mail_followup SET since_at = ? WHERE id = ? AND status = 'waiting'", arguments: [since, id])
                case .expire(let id):
                    try db.execute(sql: "UPDATE mail_followup SET status = 'expired' WHERE id = ? AND status = 'waiting'", arguments: [id])
                }
            }
            return resolved
        }
    }

    // MARK: Reading

    public func get(_ id: Int64) throws -> MailFollowUp? {
        try db.read { try Row.fetchOne($0, sql: "SELECT * FROM mail_followup WHERE id = ?", arguments: [id]).map(Self.followUp) }
    }

    /// Every open tracker, soonest check-in first.
    public func open() throws -> [MailFollowUp] {
        try db.read { try Row.fetchAll($0, sql: "SELECT * FROM mail_followup WHERE status = 'waiting' ORDER BY due_at, id").map(Self.followUp) }
    }

    /// Open trackers whose check-in has arrived.
    public func due(now: Timestamp) throws -> [MailFollowUp] {
        try db.read {
            try Row.fetchAll($0, sql: "SELECT * FROM mail_followup WHERE status = 'waiting' AND due_at <= ? ORDER BY due_at, id",
                             arguments: [now]).map(Self.followUp)
        }
    }

    /// Every tracker on a message or its conversation (any status), newest first.
    public func forMessage(mid: String, account: String? = nil) throws -> [MailFollowUp] {
        try db.read { db in
            let sql = account == nil
                ? "SELECT * FROM mail_followup WHERE msg_id = ? ORDER BY id DESC"
                : "SELECT * FROM mail_followup WHERE msg_id = ? AND account = ? ORDER BY id DESC"
            return try Row.fetchAll(db, sql: sql, arguments: account == nil ? [mid] : [mid, account!]).map(Self.followUp)
        }
    }

    /// The replies that closed a tracker since `since`: Mail tags them "The reply you were waiting for".
    public func resolvedReplies(since: Timestamp) throws -> Set<String> {
        try db.read {
            Set(try String.fetchAll($0, sql: """
                SELECT resolved_mid FROM mail_followup WHERE status = 'resolved' AND resolved_mid IS NOT NULL AND resolved_at >= ?
                """, arguments: [since]))
        }
    }

    /// What the watcher reads for these trackers: messages in their conversations, and thread-less mail from the
    /// addresses they wait on, newer than the oldest `sinceAt`. `own` are the owner's addresses; a Sent copy is mine too.
    public func watchMessages(for trackers: [MailFollowUp], own: Set<String>) throws -> [FollowUpMessage] {
        let open = trackers.filter { $0.isOpen && $0.mode == .waitingForReply }
        guard let since = open.map(\.sinceAt).min() else { return [] }
        let own = Set(own.map { $0.lowercased() })
        return try db.read { db in
            var seen = Set<String>()
            var out: [FollowUpMessage] = []
            func read(_ sql: String, _ args: StatementArguments) throws {
                for r in try Row.fetchAll(db, sql: sql, arguments: args) {
                    let account: String = r["account"], mid: String = r["mid"]
                    guard seen.insert(account + "|" + mid).inserted else { continue }
                    let from = ((r["from_addr"] as String?) ?? "").lowercased()
                    let facts = ReplyFacts(fromAddr: from, fromName: r["from_name"] ?? "", subject: r["subject"] ?? "",
                                           snippet: r["snippet"] ?? "", autoSubmitted: r["auto_submitted"] ?? "",
                                           precedence: r["precedence"] ?? "", autoFlags: r["auto_flags"] ?? 0,
                                           listID: r["list_id"] ?? "", listUnsub: r["list_unsub"] ?? false)
                    let sent: Bool = r["sent"] ?? false
                    out.append(FollowUpMessage(mid: mid, account: account, root: r["root"] ?? "", ts: r["ts"],
                                               mine: sent || own.contains(from), facts: facts))
                }
            }
            let columns = """
                m.mid, m.account, m.root, m.ts, m.from_addr, m.from_name, m.subject, m.snippet, m.auto_submitted, m.precedence,
                m.auto_flags, m.list_id, m.list_unsub,
                EXISTS(SELECT 1 FROM location l WHERE l.msg_id = m.id AND (\(CounterphaseStore.sentFilter))) AS sent
                """
            for t in open {
                if !t.threadRoot.isEmpty {
                    try read("SELECT \(columns) FROM message m WHERE m.account = ? AND m.root = ? AND m.ts > ?",
                             [t.account, t.threadRoot, t.sinceAt])
                }
                if !t.counterpartyAddr.isEmpty {
                    try read("SELECT \(columns) FROM message m WHERE lower(m.from_addr) = ? AND m.account = ? AND m.ts > ?",
                             [t.counterpartyAddr, t.account, max(since, t.sinceAt)])
                }
            }
            return out
        }
    }

    static func followUp(_ r: Row) -> MailFollowUp {
        MailFollowUp(id: r["id"], account: r["account"] ?? "", msgID: r["msg_id"], threadRoot: r["thread_root"] ?? "",
                     mailID: r["mail_id"], subject: r["subject"] ?? "", counterparty: r["counterparty"] ?? "",
                     counterpartyAddr: r["counterparty_addr"] ?? "",
                     mode: MailFollowUpMode(rawValue: r["mode"] ?? "") ?? .waitingForReply, dueAt: r["due_at"],
                     createdAt: r["created_at"], sinceAt: r["since_at"],
                     status: MailFollowUpStatus(rawValue: r["status"] ?? "") ?? .waiting, reminderID: r["reminder_id"],
                     snoozeCount: r["snooze_count"] ?? 0, note: r["note"] ?? "", resolvedMid: r["resolved_mid"], resolvedAt: r["resolved_at"])
    }
}
