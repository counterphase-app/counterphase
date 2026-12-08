// What Counterphase knows, on disk (migration "knowledge-1"). Records change only through this type, and every change
// appends a revision with the record before and after, grouped in a batch: one save (a rule with its new list and
// interests) is one batch and one undo. Undo restores the "before" of each revision in the batch and appends its own
// batch, so history only grows. The context revision is the highest revision number: anything cached under it (the
// alias index, mention indexes) is rebuilt when it moves.

import CounterphaseCore
import Foundation
import GRDB

/// One change to one record.
public struct KnowledgeRevision: Sendable, Hashable, Identifiable {
    public var seq: Int64
    public var batch: String
    public var record: String
    public var ts: Timestamp
    /// "create", "update", "pause", "resume", "retire", "delete", "confirm", "undo".
    public var action: String
    public var before: KnowledgeRecord?
    public var after: KnowledgeRecord?
    /// For an undo: the batch it took back.
    public var undoes: String?
    public var id: Int64 { seq }
}

/// What the indexer stored for one mail.
public struct StoredMentions: Sendable, Hashable {
    public var facts: MailFacts?
    public var mentions: [MentionHit]
    /// The context revision the mentions were matched under.
    public var rev: Int
    public init(facts: MailFacts?, mentions: [MentionHit], rev: Int) { self.facts = facts; self.mentions = mentions; self.rev = rev }
}

/// The records that decided one mail (`know_decision`).
public struct KnowledgeDecisionRow: Sendable, Hashable {
    public var outcome: String
    public var lane: String
    public var records: [String]
    public var why: String
    public init(outcome: String, lane: String, records: [String], why: String) {
        self.outcome = outcome; self.lane = lane; self.records = records; self.why = why
    }
}

public struct KnowledgeStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    struct Body: Codable {
        var rule: RuleBody?
        var list: ListBody?
        var interest: InterestBody?
        var silence: SilenceBody?
        var style: StyleBody?
    }

    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return e
    }()

    static func json(_ v: some Encodable) -> String { String(decoding: (try? encoder.encode(v)) ?? Data("null".utf8), as: UTF8.self) }
    static func decode<T: Decodable>(_ t: T.Type, _ s: String?) -> T? {
        guard let s, !s.isEmpty, s != "null" else { return nil }
        return try? JSONDecoder().decode(t, from: Data(s.utf8))
    }

    // MARK: Reading

    static func record(_ r: Row) -> KnowledgeRecord? {
        guard let kind = KnowledgeKind(rawValue: r["kind"]), let state = KnowledgeState(rawValue: r["state"]),
              let origin = KnowledgeOrigin(rawValue: r["origin"]),
              let scopeKind = KnowledgeScope.Kind(rawValue: r["scope_kind"]) else { return nil }
        let body = decode(Body.self, r["body"]) ?? Body()
        return KnowledgeRecord(id: r["id"], kind: kind, says: r["says"],
                               scope: KnowledgeScope(scopeKind, key: r["scope_key"], label: r["scope_label"]),
                               state: state, origin: origin, created: r["created"], confirmed: r["confirmed"], confidence: r["confidence"],
                               examples: decode([KnowledgeExample].self, r["examples"]) ?? [], replaces: r["replaces"],
                               rule: body.rule, list: body.list, interest: body.interest, silence: body.silence, style: body.style)
    }

    /// Every record not deleted, oldest first. `states` limits it.
    public func records(states: Set<KnowledgeState>? = nil) throws -> [KnowledgeRecord] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM know_record ORDER BY created, id").compactMap(Self.record)
                .filter { states?.contains($0.state) ?? true }
        }
    }

    public func record(_ id: String) throws -> KnowledgeRecord? {
        try db.read { db in try Row.fetchOne(db, sql: "SELECT * FROM know_record WHERE id = ?", arguments: [id]).flatMap(Self.record) }
    }

    /// The context revision: the highest revision number, 0 before anything was taught. Writing-style cards
    /// ("style:…") never move it: they shape replies, not sorting, so learning one re-indexes no mail.
    public func revision() throws -> Int {
        try db.read {
            try Int.fetchOne($0, sql: "SELECT COALESCE(MAX(seq), 0) FROM know_revision WHERE record NOT LIKE 'style:%' AND record NOT LIKE 'ask:%'") ?? 0
        }
    }

    // MARK: Changing

    /// Writes the records (new or changed) as one batch. Returns the batch id, for Undo.
    @discardableResult
    public func save(_ records: [KnowledgeRecord], now: Timestamp, action: String? = nil) throws -> String {
        let batch = UUID().uuidString
        try db.write { db in
            for r in records {
                let before = try Row.fetchOne(db, sql: "SELECT * FROM know_record WHERE id = ?", arguments: [r.id]).flatMap(Self.record)
                try Self.write(r, now: now, db)
                try Self.revise(db, batch: batch, record: r.id, now: now, action: action ?? (before == nil ? "create" : "update"),
                                before: before, after: r)
            }
        }
        return batch
    }

    /// Pause, resume (active) or retire. Returns the batch id.
    @discardableResult
    public func setState(_ id: String, _ state: KnowledgeState, now: Timestamp) throws -> String? {
        guard var r = try record(id), r.state != state else { return nil }
        r.state = state
        let action = switch state {
        case .paused: "pause"
        case .active: "resume"
        case .retired: "retire"
        case .proposed: "update"
        }
        return try save([r], now: now, action: action)
    }

    /// The reader confirmed it still holds: moves "last confirmed".
    @discardableResult
    public func confirm(_ id: String, now: Timestamp) throws -> String? {
        guard var r = try record(id) else { return nil }
        r.confirmed = now
        return try save([r], now: now, action: "confirm")
    }

    /// Removes the record. Its history keeps it, so Undo brings it back.
    @discardableResult
    public func delete(_ ids: [String], now: Timestamp) throws -> String {
        let batch = UUID().uuidString
        try db.write { db in
            for id in ids {
                guard let before = try Row.fetchOne(db, sql: "SELECT * FROM know_record WHERE id = ?", arguments: [id]).flatMap(Self.record)
                else { continue }
                try db.execute(sql: "DELETE FROM know_record WHERE id = ?", arguments: [id])
                try Self.revise(db, batch: batch, record: id, now: now, action: "delete", before: before, after: nil)
            }
        }
        return batch
    }

    /// Takes back a batch: each record returns to what it was before the batch (or goes, if the batch created it).
    /// Appends its own batch. Returns it, or nil when the batch is unknown.
    @discardableResult
    public func undo(batch: String, now: Timestamp) throws -> String? {
        let undo = UUID().uuidString
        let done = try db.write { db -> Bool in
            let revs = try Row.fetchAll(db, sql: "SELECT * FROM know_revision WHERE batch = ? ORDER BY seq DESC", arguments: [batch])
            guard !revs.isEmpty else { return false }
            for rev in revs {
                let id: String = rev["record"]
                let current = try Row.fetchOne(db, sql: "SELECT * FROM know_record WHERE id = ?", arguments: [id]).flatMap(Self.record)
                let before = Self.decode(KnowledgeRecord.self, rev["before"])
                if let before { try Self.write(before, now: now, db) }
                else { try db.execute(sql: "DELETE FROM know_record WHERE id = ?", arguments: [id]) }
                try Self.revise(db, batch: undo, record: id, now: now, action: "undo", before: current, after: before, undoes: batch)
            }
            return true
        }
        return done ? undo : nil
    }

    /// The newest batch that is not itself an undo and has not been undone, for a plain ⌘Z on the knowledge page.
    /// Background learning ("learn") and the one-time migration ("migrate") are never the last change a person undoes.
    public func lastUndoableBatch() throws -> String? {
        try db.read { db in
            try String.fetchOne(db, sql: """
                SELECT batch FROM know_revision r WHERE action NOT IN ('undo', 'learn', 'migrate')
                  AND NOT EXISTS (SELECT 1 FROM know_revision u WHERE u.undoes = r.batch)
                ORDER BY seq DESC LIMIT 1
                """)
        }
    }

    /// One record's history, newest first.
    public func history(_ id: String, limit: Int = 50) throws -> [KnowledgeRevision] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM know_revision WHERE record = ? ORDER BY seq DESC LIMIT ?", arguments: [id, limit])
                .map(Self.revision)
        }
    }

    /// Every change, newest first.
    public func allHistory(limit: Int = 200) throws -> [KnowledgeRevision] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM know_revision ORDER BY seq DESC LIMIT ?", arguments: [limit]).map(Self.revision)
        }
    }

    static func revision(_ r: Row) -> KnowledgeRevision {
        KnowledgeRevision(seq: r["seq"], batch: r["batch"], record: r["record"], ts: r["ts"], action: r["action"],
                          before: decode(KnowledgeRecord.self, r["before"]), after: decode(KnowledgeRecord.self, r["after"]),
                          undoes: r["undoes"])
    }

    static func write(_ r: KnowledgeRecord, now: Timestamp, _ db: Database) throws {
        try db.execute(sql: """
            INSERT INTO know_record(id, kind, says, scope_kind, scope_key, scope_label, state, origin, created, confirmed, confidence,
                                    examples, replaces, body, updated)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, says = excluded.says, scope_kind = excluded.scope_kind,
              scope_key = excluded.scope_key, scope_label = excluded.scope_label, state = excluded.state, origin = excluded.origin,
              created = excluded.created, confirmed = excluded.confirmed, confidence = excluded.confidence,
              examples = excluded.examples, replaces = excluded.replaces, body = excluded.body, updated = excluded.updated
            """, arguments: [r.id, r.kind.rawValue, r.says, r.scope.kind.rawValue, r.scope.key, r.scope.label, r.state.rawValue,
                             r.origin.rawValue, r.created, r.confirmed, r.confidence, json(r.examples), r.replaces,
                             json(Body(rule: r.rule, list: r.list, interest: r.interest, silence: r.silence, style: r.style)), now])
    }

    static func revise(_ db: Database, batch: String, record: String, now: Timestamp, action: String, before: KnowledgeRecord?,
                       after: KnowledgeRecord?, undoes: String? = nil) throws {
        try db.execute(sql: """
            INSERT INTO know_revision(batch, record, ts, action, before, after, undoes) VALUES (?, ?, ?, ?, ?, ?, ?)
            """, arguments: [batch, record, now, action, before.map(json), after.map(json), undoes])
    }

    // MARK: Mention index (per mail)

    public func mentions(_ ids: some Collection<Int64>) throws -> [Int64: StoredMentions] {
        guard !ids.isEmpty else { return [:] }
        return try db.read { db in
            var out: [Int64: StoredMentions] = [:]
            for chunk in Array(ids).chunked(500) {
                for r in try Row.fetchAll(db, sql: "SELECT msg_id, facts, mentions, rev FROM item_mention WHERE msg_id IN (\(chunk.map(String.init).joined(separator: ",")))") {
                    out[r["msg_id"]] = StoredMentions(facts: Self.decode(MailFacts.self, r["facts"]),
                                                      mentions: Self.decode([MentionHit].self, r["mentions"]) ?? [], rev: r["rev"])
                }
            }
            return out
        }
    }

    public func saveMentions(_ rows: [Int64: StoredMentions], now: Timestamp) throws {
        guard !rows.isEmpty else { return }
        try db.write { db in
            for (id, m) in rows {
                try db.execute(sql: """
                    INSERT INTO item_mention(msg_id, facts, mentions, rev, updated) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(msg_id) DO UPDATE SET facts = excluded.facts, mentions = excluded.mentions, rev = excluded.rev,
                      updated = excluded.updated
                    """, arguments: [id, m.facts.map(Self.json), Self.json(m.mentions), m.rev, now])
            }
        }
    }

    // MARK: Decisions (per mail)

    public func decisions(_ ids: some Collection<Int64>) throws -> [Int64: KnowledgeDecisionRow] {
        guard !ids.isEmpty else { return [:] }
        return try db.read { db in
            var out: [Int64: KnowledgeDecisionRow] = [:]
            for chunk in Array(ids).chunked(500) {
                for r in try Row.fetchAll(db, sql: "SELECT * FROM know_decision WHERE msg_id IN (\(chunk.map(String.init).joined(separator: ",")))") {
                    out[r["msg_id"]] = KnowledgeDecisionRow(outcome: r["outcome"], lane: r["lane"],
                                                            records: Self.decode([String].self, r["records"]) ?? [], why: r["why"])
                }
            }
            return out
        }
    }

    /// Mail decided by a rule, for the classifier to skip.
    public func ruleDecided() throws -> Set<Int64> {
        try db.read { Set(try Int64.fetchAll($0, sql: "SELECT msg_id FROM know_decision WHERE outcome = 'rule'")) }
    }

    /// Replaces the stored decisions of `ids` with `rows` (mail in `ids` without a row loses its old one). Writes only
    /// what changed.
    public func saveDecisions(_ rows: [Int64: KnowledgeDecisionRow], for ids: Set<Int64>, now: Timestamp) throws {
        let old = try decisions(ids)
        let changed = rows.filter { old[$0.key] != $0.value }
        let gone = ids.filter { rows[$0] == nil && old[$0] != nil }
        guard !changed.isEmpty || !gone.isEmpty else { return }
        try db.write { db in
            for id in gone { try db.execute(sql: "DELETE FROM know_decision WHERE msg_id = ?", arguments: [id]) }
            for (id, r) in changed {
                try db.execute(sql: """
                    INSERT OR REPLACE INTO know_decision(msg_id, outcome, lane, records, why, updated) VALUES (?, ?, ?, ?, ?, ?)
                    """, arguments: [id, r.outcome, r.lane, Self.json(r.records), r.why, now])
            }
        }
    }

    // MARK: Fired counts (what you've taught)

    /// Notes that each rule decided each item, once per item per revision of the rule. Returns how many were new.
    @discardableResult
    public func fire(_ fires: [RuleFire], now: Timestamp) throws -> Int {
        guard !fires.isEmpty else { return 0 }
        return try db.write { db in
            var added = 0
            for f in fires {
                try db.execute(sql: "INSERT OR IGNORE INTO know_fire(record, rev, dest, item, ts) VALUES (?, ?, ?, ?, ?)",
                               arguments: [f.record, f.rev, f.destination.rawValue, f.item, now])
                added += db.changesCount
            }
            return added
        }
    }

    /// Per rule: how many items it decided (each item once per revision) and when it last did.
    public func fired() throws -> [String: (count: Int, last: Timestamp)] {
        try db.read { db in
            var out: [String: (Int, Timestamp)] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT record, COUNT(*) AS n, MAX(ts) AS last FROM know_fire GROUP BY record") {
                out[r["record"]] = (r["n"], r["last"])
            }
            return out
        }
    }

    /// Per rule: how many items it decided since `since` (the Learning card's "this month"; uses `know_fire_ts`).
    public func fired(since: Timestamp) throws -> [String: Int] {
        try db.read { db in
            var out: [String: Int] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT record, COUNT(*) AS n FROM know_fire WHERE ts >= ? GROUP BY record", arguments: [since]) {
                out[r["record"]] = r["n"]
            }
            return out
        }
    }

    /// The items a rule decided most recently (its row shows a few).
    public func recentFires(_ record: String, limit: Int = 3) throws -> [String] {
        try db.read { try String.fetchAll($0, sql: "SELECT item FROM know_fire WHERE record = ? ORDER BY ts DESC LIMIT ?", arguments: [record, limit]) }
    }

    /// Rules only (kind rule), not retired, newest edit first.
    public func rules() throws -> [KnowledgeRecord] {
        try records().filter { $0.kind == .rule && $0.state != .retired }
    }

    // MARK: Model verdicts on suggestions

    /// Cached verdicts for (mail, key): key names the records the question was asked about.
    public func judgements(_ ids: some Collection<Int64>) throws -> [Int64: [String: Bool]] {
        guard !ids.isEmpty else { return [:] }
        return try db.read { db in
            var out: [Int64: [String: Bool]] = [:]
            for chunk in Array(ids).chunked(500) {
                for r in try Row.fetchAll(db, sql: "SELECT msg_id, key, verdict FROM know_judgement WHERE msg_id IN (\(chunk.map(String.init).joined(separator: ",")))") {
                    out[r["msg_id"], default: [:]][r["key"]] = (r["verdict"] as Int) != 0
                }
            }
            return out
        }
    }

    public func saveJudgement(msgID: Int64, key: String, verdict: Bool, reason: String, model: String, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT OR REPLACE INTO know_judgement(msg_id, key, verdict, reason, model, created) VALUES (?, ?, ?, ?, ?, ?)
                """, arguments: [msgID, key, verdict, String(reason.prefix(200)), model, now])
        }
    }
}

extension Array {
    func chunked(_ size: Int) -> [[Element]] {
        stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}
