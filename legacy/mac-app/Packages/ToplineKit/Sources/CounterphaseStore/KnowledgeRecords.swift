// R4: the reader's note on an item, saves to the knowledge folder and hand-overs to agents (migration
// "r4-deep-summary"). Local only. A save keeps the file name it wrote, never the text; a hand-over keeps the item's
// title, the agent, the file name and what happened (migration "r7-handover-status") so the Agents tab and the item can
// say "Handed to Claude Code · 14:05". A personal agent's hand-over points at its send row (`ref`), whose live state
// comes back with it.

import CounterphaseCore
import Foundation
import GRDB

public struct KnowledgeSaveRecord: Sendable, Hashable {
    public var item: String
    public var ts: Timestamp
    public var file: String
    public var auto: Bool
}

public struct HandoverRecord: Sendable, Hashable, Identifiable {
    public var id: Int64
    public var item: String
    public var title: String
    /// The target's id ("claude_code", "codex" …).
    public var agent: String
    public var ts: Timestamp
    /// The hand-over file's name, when one was written.
    public var file: String?
    /// What happened: "saved", "opened", "copied", "failed"; for a personal agent the send row's state at the time.
    public var status: String
    /// The link that opened the agent ("claude-cli", "codex" …).
    public var via: String?
    /// A personal agent's send row id.
    public var ref: String?
    /// The send row's current state and run status, read with the record (personal agents only).
    public var dispatchStatus: String?
    public var runStatus: String?

    public init(id: Int64, item: String, title: String, agent: String, ts: Timestamp, file: String?, status: String = "saved",
                via: String? = nil, ref: String? = nil, dispatchStatus: String? = nil, runStatus: String? = nil) {
        self.id = id; self.item = item; self.title = title; self.agent = agent; self.ts = ts; self.file = file
        self.status = status; self.via = via; self.ref = ref; self.dispatchStatus = dispatchStatus; self.runStatus = runStatus
    }
}

extension CounterphaseStore {
    // MARK: Note

    /// The reader's own note on an item; "" when there is none.
    public func itemNote(_ item: String) throws -> String {
        try db.read { try String.fetchOne($0, sql: "SELECT text FROM item_note WHERE item = ?", arguments: [item]) } ?? ""
    }

    /// Saves the note; an empty note removes the row.
    public func setItemNote(_ item: String, _ text: String, now: Timestamp) throws {
        try db.write { db in
            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try db.execute(sql: "DELETE FROM item_note WHERE item = ?", arguments: [item])
            } else {
                try db.execute(sql: "INSERT OR REPLACE INTO item_note(item, text, updated) VALUES (?, ?, ?)", arguments: [item, text, now])
            }
        }
    }

    // MARK: Knowledge saves

    public func recordKnowledgeSave(item: String, file: String, auto: Bool, now: Timestamp) throws {
        try db.write {
            try $0.execute(sql: "INSERT INTO knowledge_save(item, ts, file, auto) VALUES (?, ?, ?, ?)", arguments: [item, now, file, auto])
        }
    }

    public func knowledgeSaves(item: String) throws -> [KnowledgeSaveRecord] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM knowledge_save WHERE item = ? ORDER BY ts, id", arguments: [item]).map {
                KnowledgeSaveRecord(item: $0["item"], ts: $0["ts"], file: $0["file"], auto: ($0["auto"] as Int) != 0)
            }
        }
    }

    // MARK: Hand-overs

    @discardableResult
    public func recordHandover(item: String, title: String, agent: String, file: String?, status: String = "saved", via: String? = nil,
                               ref: String? = nil, now: Timestamp) throws -> HandoverRecord {
        try db.write { db in
            try db.execute(sql: "INSERT INTO handover(item, title, agent, ts, file, status, via, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                           arguments: [item, title, agent, now, file, status, via, ref])
            return HandoverRecord(id: db.lastInsertedRowID, item: item, title: title, agent: agent, ts: now, file: file, status: status,
                                  via: via, ref: ref)
        }
    }

    static let handoverSelect = """
        SELECT h.*, d.status AS d_status, d.run_status AS d_run FROM handover h LEFT JOIN dispatch_send d ON d.id = h.ref
        """

    /// Hand-overs since `since`, newest first, with a personal agent's current state.
    public func handovers(since: Timestamp, limit: Int = 50) throws -> [HandoverRecord] {
        try db.read { db in
            try Row.fetchAll(db, sql: Self.handoverSelect + " WHERE h.ts >= ? ORDER BY h.ts DESC, h.id DESC LIMIT ?", arguments: [since, limit])
                .map(Self.handover)
        }
    }

    /// The latest hand-over of an item.
    public func lastHandover(item: String) throws -> HandoverRecord? {
        try db.read { db in
            try Row.fetchOne(db, sql: Self.handoverSelect + " WHERE h.item = ? ORDER BY h.ts DESC, h.id DESC LIMIT 1", arguments: [item])
                .map(Self.handover)
        }
    }

    static func handover(_ r: Row) -> HandoverRecord {
        HandoverRecord(id: r["id"], item: r["item"], title: r["title"], agent: r["agent"], ts: r["ts"], file: r["file"],
                       status: r["status"] ?? "saved", via: r["via"], ref: r["ref"], dispatchStatus: r["d_status"], runStatus: r["d_run"])
    }

    // MARK: Automatic highlights notes

    /// The file an item's highlights were last saved to automatically ("highlights:" + key in `knowledge_save`).
    public func autoHighlightsFile(item: String) throws -> String? {
        try db.read {
            try String.fetchOne($0, sql: "SELECT file FROM knowledge_save WHERE item = ? AND auto = 1 ORDER BY ts DESC, id DESC LIMIT 1",
                                arguments: ["highlights:" + item])
        }
    }

    public func recordAutoHighlights(item: String, file: String, now: Timestamp) throws {
        try recordKnowledgeSave(item: "highlights:" + item, file: file, auto: true, now: now)
    }
}
