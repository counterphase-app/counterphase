// Reply style on disk (migration "reply-style-1"). Samples of how the owner writes live in `style_sample`; the card per
// language is the knowledge record "style:<language>" (kind `style`), so it has history and undo like every other
// record. Nothing here calls a model or leaves this Mac.

import CounterphaseCore
import Foundation
import GRDB

/// A Sent mail message waiting for its ownership check (`state = 'staged'`).
public struct StagedSentText: Sendable, Hashable {
    public var ref: String
    public var mid: String
    public var account: String
    public var text: String
    public init(ref: String, mid: String, account: String = "", text: String) {
        self.ref = ref; self.mid = mid; self.account = account; self.text = text
    }
}

public struct StyleStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    /// Sent mail kept for learning, at most (the newest).
    public static let sentCap = 200
    /// Whether Sent mail should be read for learning (written by the runtime from the settings and the assistant
    /// route; read by the mail sync).
    public static let sentWantedKey = "style.sentWanted"

    // MARK: Samples

    /// Adds a sample; a ref already stored is left alone. Returns whether it was new.
    @discardableResult
    public func add(_ s: StyleSample, account: String = "", now: Timestamp) throws -> Bool {
        try db.write { db in
            try db.execute(sql: """
                INSERT OR IGNORE INTO style_sample(kind, ref, account, language, contact, domain, proposed, text, ts, created, state)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready')
                """, arguments: [s.kind.rawValue, s.ref, account, s.language, s.contact, s.domain, s.proposed, s.text, s.ts, now])
            return db.changesCount > 0
        }
    }

    static func sample(_ r: Row) -> StyleSample? {
        guard let kind = StyleSampleKind(rawValue: r["kind"]) else { return nil }
        return StyleSample(kind: kind, ref: r["ref"], language: r["language"], contact: r["contact"], proposed: r["proposed"],
                           text: r["text"], ts: r["ts"])
    }

    /// Ready samples in a language, newest first.
    public func samples(language: String, limit: Int = 400) throws -> [StyleSample] {
        try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT * FROM style_sample WHERE state = 'ready' AND language = ? ORDER BY ts DESC, id DESC LIMIT ?
                """, arguments: [language, limit]).compactMap(Self.sample)
        }
    }

    /// Ready samples to one contact, newest first.
    public func samples(contact: String, limit: Int = 10) throws -> [StyleSample] {
        try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT * FROM style_sample WHERE state = 'ready' AND contact = ? ORDER BY ts DESC, id DESC LIMIT ?
                """, arguments: [contact.lowercased(), limit]).compactMap(Self.sample)
        }
    }

    /// Ready samples per language.
    public func counts() throws -> [String: Int] {
        try db.read { db in
            var out: [String: Int] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT language, COUNT(*) AS n FROM style_sample WHERE state = 'ready' GROUP BY language") {
                out[r["language"]] = r["n"]
            }
            return out
        }
    }

    /// Ready samples in a language stored after `since` (the card's last distillation).
    public func newSamples(language: String, since: Timestamp) throws -> Int {
        try db.read {
            try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM style_sample WHERE state = 'ready' AND language = ? AND created > ?",
                             arguments: [language, since]) ?? 0
        }
    }

    /// Every sample goes (Reset). Sent mail already looked at stays marked, so it is not fetched again.
    public func deleteAll() throws {
        try db.write { db in
            try db.execute(sql: "DELETE FROM style_sample WHERE kind <> 'sent'")
            try db.execute(sql: "UPDATE style_sample SET state = 'skipped', text = '', proposed = NULL, language = '', contact = '', domain = '' WHERE kind = 'sent'")
        }
    }

    /// Samples in one language go (Reset of that card).
    public func delete(language: String) throws {
        try db.write { db in
            try db.execute(sql: "DELETE FROM style_sample WHERE kind <> 'sent' AND language = ?", arguments: [language])
            try db.execute(sql: """
                UPDATE style_sample SET state = 'skipped', text = '', proposed = NULL, language = '', contact = '', domain = ''
                WHERE kind = 'sent' AND language = ?
                """, arguments: [language])
        }
    }

    // MARK: Sent mail

    /// Messages in one Sent folder copy (account, folder, uidvalidity) not looked at yet, newest first: their uid and
    /// Message-ID. Once `sentCap` are kept, only mail newer than the oldest kept one.
    public func sentCandidates(account: String, folder: String, uidvalidity: Int64, limit: Int) throws -> [(uid: Int64, mid: String, ts: Timestamp)] {
        try db.read { db in
            let kept = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM style_sample WHERE kind = 'sent' AND state <> 'skipped'") ?? 0
            let floor = kept >= Self.sentCap
                ? (try Int.fetchOne(db, sql: "SELECT MIN(ts) FROM style_sample WHERE kind = 'sent' AND state <> 'skipped'") ?? 0) : 0
            return try Row.fetchAll(db, sql: """
                SELECT l.uid, m.mid, m.ts FROM location l JOIN message m ON m.id = l.msg_id
                WHERE l.account = ? AND l.folder = ? AND l.uidvalidity = ? AND l.gone_at IS NULL AND l.role = 'sent' AND m.ts > ?
                  AND NOT EXISTS (SELECT 1 FROM style_sample s WHERE s.ref = 'sent:' || m.mid)
                ORDER BY m.ts DESC LIMIT ?
                """, arguments: [account, folder, uidvalidity, floor, limit]).map { ($0["uid"], $0["mid"], $0["ts"]) }
        }
    }

    /// Keeps a Sent message's text until the ownership check (`resolveStaged`).
    public func stage(mid: String, account: String, text: String, ts: Timestamp, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT OR IGNORE INTO style_sample(kind, ref, account, text, ts, created, state) VALUES ('sent', ?, ?, ?, ?, ?, 'staged')
                """, arguments: ["sent:" + mid, account, String(text.prefix(ReplyStyleText.maxChars * 2)), ts, now])
        }
    }

    public func staged(limit: Int = 50) throws -> [StagedSentText] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT ref, account, text FROM style_sample WHERE state = 'staged' ORDER BY ts DESC LIMIT ?", arguments: [limit])
                .map { r in
                    let ref: String = r["ref"]
                    return StagedSentText(ref: ref, mid: String(ref.dropFirst("sent:".count)), account: r["account"] ?? "", text: r["text"])
                }
        }
    }

    /// The check's outcome: the sample (ready) or nil (skipped: not the owner's, or nothing authored). Keeps at most
    /// `sentCap` Sent samples; older ones are skipped.
    public func resolve(ref: String, as sample: StyleSample?, now: Timestamp) throws {
        try db.write { db in
            if let s = sample {
                try db.execute(sql: """
                    UPDATE style_sample SET state = 'ready', language = ?, contact = ?, domain = ?, text = ?, ts = ?, created = ?
                    WHERE ref = ?
                    """, arguments: [s.language, s.contact, s.domain, s.text, s.ts, now, ref])
            } else {
                try db.execute(sql: "UPDATE style_sample SET state = 'skipped', text = '' WHERE ref = ?", arguments: [ref])
            }
            try db.execute(sql: """
                UPDATE style_sample SET state = 'skipped', text = '', proposed = NULL WHERE kind = 'sent' AND state = 'ready' AND id NOT IN
                  (SELECT id FROM style_sample WHERE kind = 'sent' AND state = 'ready' ORDER BY ts DESC LIMIT ?)
                """, arguments: [Self.sentCap])
        }
    }

    // MARK: Cards

    var knowledge: KnowledgeStore { KnowledgeStore(db) }

    /// The card record for a language, if any.
    public func cardRecord(_ language: String) throws -> KnowledgeRecord? {
        try knowledge.record(StyleBody.recordID(language))
    }

    /// Every card record, by language.
    public func cardRecords() throws -> [KnowledgeRecord] {
        try knowledge.records().filter { $0.kind == .style && $0.style != nil }
    }

    public func card(_ language: String) throws -> StyleBody? {
        guard let r = try cardRecord(language), r.state == .active else { return nil }
        return r.style
    }

    /// Writes a card as one revision: "learn" from background learning (never the page's "Undo last change"),
    /// "update" for the owner's edit.
    @discardableResult
    public func saveCard(_ body: StyleBody, origin: KnowledgeOrigin, action: String, now: Timestamp) throws -> String {
        let id = StyleBody.recordID(body.language)
        let old = try knowledge.record(id)
        let record = KnowledgeRecord(id: id, kind: .style, says: "Your writing style in " + StyleLanguage.name(body.language),
                                     state: old?.state ?? .active, origin: origin, created: old?.created ?? now, confirmed: now,
                                     confidence: body.userOwned ? 1 : 0.8, style: body)
        return try knowledge.save([record], now: now, action: old == nil && action == "update" ? "create" : action)
    }
}
