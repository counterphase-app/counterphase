// The `summary` table (schema v1). Summaries are keyed by message and prompt version, as the prototype's `summaries`.
// The `usage` table and its ledger live in Usage/UsageLedger.swift.

import CounterphaseStore
import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

/// One summary as stored in `summary.data`. Field names follow the prototype's JSON, so its rows read unchanged.
/// Schema v3 (R2-B) adds the gist, topic, ask, where the content is, the chosen link and a deadline; a v2 row decodes
/// with `schema == 2` and its summary as the gist.
public struct MailSummary: Sendable, Hashable, Codable {
    /// The text the rules and older screens read. For v3 it is the gist.
    public var summary: String
    public var senderType: String
    public var relevance: String
    public var needs: String
    public var action: String
    public var topics: [String]
    public var commercial: Bool
    /// The first answer failed the fact check and was asked again.
    public var retried: Bool
    /// How many unverified details were dropped (the action counts as one).
    public var dropped: Int
    /// Nothing survived the fact check, or the model refused: the screen shows no summary.
    public var fallback: Bool
    /// The model declined this message. Cached, so it is not sent again for this prompt version.
    public var refused: Bool

    // MARK: v3
    /// 2 for rows written before R2-B, 3 after.
    public var schema: Int
    /// One sentence, at most 16 words, to "you", leading with what changed.
    public var gist: String
    /// 2–4 word noun phrase in the reader's terms ("your remortgage").
    public var topic: String
    /// reply | act | check | read | none.
    public var ask: String
    /// At most 8 words ("check the case").
    public var askText: String
    /// in_mail | behind_link | attachment.
    public var contentLocation: String
    /// Index into the candidate list built in code (`SummaryInput.links`); nil for none. The model never writes a URL.
    public var linkIndex: Int?
    /// An ISO date the mail itself supports, or nil.
    public var deadline: String?

    // MARK: v4
    /// Up to two reply candidates (`{label, stance, body}`), only for mail from a person waiting for an answer. Rows
    /// written before v4 decode with none.
    public var replies: [ReplyCandidate] = []

    // MARK: v5
    /// The person who wrote the latest message, as the model named them and the message or From header confirms
    /// ("Chris"); empty when unknown and on rows written before v5.
    public var writer: String = ""

    enum CodingKeys: String, CodingKey {
        case summary, relevance, needs, action, topics, commercial, retried, dropped, fallback, refused, schema, gist, topic, ask, deadline, replies, writer
        case senderType = "sender_type", askText = "ask_text", contentLocation = "content_location", linkIndex = "link_index"
    }

    public init(summary: String, senderType: String = "other", relevance: String = "none", needs: String = "none", action: String = "",
                topics: [String] = [], commercial: Bool = false, retried: Bool = false, dropped: Int = 0, fallback: Bool = false,
                refused: Bool = false, schema: Int = 2, gist: String? = nil, topic: String = "", ask: String = "none", askText: String = "",
                contentLocation: String = "in_mail", linkIndex: Int? = nil, deadline: String? = nil) {
        self.summary = summary; self.senderType = senderType; self.relevance = relevance; self.needs = needs; self.action = action
        self.topics = topics; self.commercial = commercial; self.retried = retried; self.dropped = dropped; self.fallback = fallback
        self.refused = refused; self.schema = schema; self.gist = gist ?? summary; self.topic = topic; self.ask = ask
        self.askText = askText; self.contentLocation = contentLocation; self.linkIndex = linkIndex; self.deadline = deadline
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        senderType = try c.decodeIfPresent(String.self, forKey: .senderType) ?? "other"
        relevance = try c.decodeIfPresent(String.self, forKey: .relevance) ?? "none"
        needs = try c.decodeIfPresent(String.self, forKey: .needs) ?? "none"
        action = try c.decodeIfPresent(String.self, forKey: .action) ?? ""
        topics = try c.decodeIfPresent([String].self, forKey: .topics) ?? []
        commercial = try c.decodeIfPresent(Bool.self, forKey: .commercial) ?? false
        retried = try c.decodeIfPresent(Bool.self, forKey: .retried) ?? false
        dropped = try c.decodeIfPresent(Int.self, forKey: .dropped) ?? 0
        refused = try c.decodeIfPresent(Bool.self, forKey: .refused) ?? false
        let gist = try c.decodeIfPresent(String.self, forKey: .gist)
        schema = try c.decodeIfPresent(Int.self, forKey: .schema) ?? (gist == nil ? 2 : 3)
        self.gist = gist ?? summary
        if summary.isEmpty, let gist { summary = gist }
        fallback = try c.decodeIfPresent(Bool.self, forKey: .fallback) ?? summary.isEmpty
        topic = try c.decodeIfPresent(String.self, forKey: .topic) ?? ""
        ask = try c.decodeIfPresent(String.self, forKey: .ask) ?? Self.ask(fromNeeds: needs)
        askText = try c.decodeIfPresent(String.self, forKey: .askText) ?? ""
        contentLocation = try c.decodeIfPresent(String.self, forKey: .contentLocation) ?? "in_mail"
        linkIndex = try c.decodeIfPresent(Int.self, forKey: .linkIndex)
        deadline = try c.decodeIfPresent(String.self, forKey: .deadline)
        replies = (try? c.decodeIfPresent([ReplyCandidate].self, forKey: .replies)) ?? []
        writer = (try? c.decodeIfPresent(String.self, forKey: .writer)) ?? ""
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(summary, forKey: .summary); try c.encode(senderType, forKey: .senderType); try c.encode(relevance, forKey: .relevance)
        try c.encode(needs, forKey: .needs); try c.encode(action, forKey: .action); try c.encode(topics, forKey: .topics)
        try c.encode(commercial, forKey: .commercial); try c.encode(retried, forKey: .retried); try c.encode(dropped, forKey: .dropped)
        try c.encode(fallback, forKey: .fallback); try c.encode(refused, forKey: .refused)
        guard schema >= 3 else { return }      // v2 rows keep the prototype's shape
        try c.encode(schema, forKey: .schema); try c.encode(gist, forKey: .gist); try c.encode(topic, forKey: .topic)
        try c.encode(ask, forKey: .ask); try c.encode(askText, forKey: .askText); try c.encode(contentLocation, forKey: .contentLocation)
        try c.encodeIfPresent(linkIndex, forKey: .linkIndex); try c.encodeIfPresent(deadline, forKey: .deadline)
        if !replies.isEmpty { try c.encode(replies, forKey: .replies) }
        if !writer.isEmpty { try c.encode(writer, forKey: .writer) }
    }

    /// The v2 `needs` as a v3 ask.
    static func ask(fromNeeds needs: String) -> String { needs == "reply" ? "reply" : needs == "action" ? "act" : "none" }
    /// The v3 ask as the v2 `needs` the rules read.
    static func needs(fromAsk ask: String) -> String { ask == "reply" ? "reply" : ask == "act" ? "action" : "none" }

    static let refusal = MailSummary(summary: "", fallback: true, refused: true, schema: 3)

    /// The model only said the email has no text, or that it cannot summarise it (8 December 2026). Never shown; a
    /// stored one reads as missing, so the mail is summarised again.
    public var isNonSummary: Bool { NonSummary.matches(gist) || (summary != gist && NonSummary.matches(summary)) }
}

/// The `summary` table. Since R2-B rows are keyed by message, prompt version and model (migration
/// "r2b-summary-v3"), so switching back to a model shows its summaries at once. Reads prefer, in order: this
/// model's row for the current version, any model's row for the current version (newest), then a v2 row.
public struct SummaryStore: Sendable {
    let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    /// Versions read as a fallback when there is no row for the current one.
    public static let readable = [SummaryPrompt.version, "v4", "v3", "v2"]

    /// The row for exactly this version and model (any model when `model` is nil, newest first).
    public func summary(messageID: Int64, version: String = SummaryPrompt.version, model: String? = nil) throws -> MailSummary? {
        try db.read { db in
            if let model {
                return try String.fetchOne(db, sql: "SELECT data FROM summary WHERE msg_id = ? AND version = ? AND model = ?",
                                           arguments: [messageID, version, model])
            }
            return try String.fetchOne(db, sql: "SELECT data FROM summary WHERE msg_id = ? AND version = ? ORDER BY created DESC LIMIT 1",
                                       arguments: [messageID, version])
        }.map { try JSONDecoder().decode(MailSummary.self, from: Data($0.utf8)) }.flatMap { $0.isNonSummary ? nil : $0 }
    }

    /// The best summary to show for a message: this model's, else another model's of this version, else an older version's.
    public func best(messageID: Int64, model: String?) throws -> MailSummary? {
        if let model, let s = try summary(messageID: messageID, model: model) { return s }
        for v in Self.readable { if let s = try summary(messageID: messageID, version: v) { return s } }
        return nil
    }

    /// Every summary for one exact version (any model, newest wins), by message.
    public func all(version: String) throws -> [Int64: MailSummary] {
        try db.read { db in
            var out: [Int64: MailSummary] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT msg_id, data FROM summary WHERE version = ? ORDER BY created", arguments: [version]) {
                let s = try JSONDecoder().decode(MailSummary.self, from: Data((r["data"] as String).utf8))
                if !s.isNonSummary { out[r["msg_id"]] = s }
            }
            return out
        }
    }

    /// The best summary per message, as `best(messageID:model:)` decides.
    /// - Parameter ids: only these messages' rows (the inbox), when given.
    public func all(model: String? = nil, ids: Set<Int64>? = nil) throws -> [Int64: MailSummary] {
        if let ids, ids.isEmpty { return [:] }
        return try db.read { db in
            var ranked: [Int64: (rank: Int, created: Int, data: String)] = [:]
            let marks = Self.readable.map { _ in "?" }.joined(separator: ",")
            let only = ids.map { " AND msg_id IN (" + $0.map(String.init).joined(separator: ",") + ")" } ?? ""
            for r in try Row.fetchAll(db, sql: "SELECT msg_id, version, model, data, created FROM summary WHERE version IN (\(marks))" + only,
                                      arguments: StatementArguments(Self.readable)) {
                let id: Int64 = r["msg_id"], version: String = r["version"], m: String = r["model"], created: Int = r["created"]
                // The current version first (this model's, then any), then older versions newest-first (v3 before v2).
                let rank = version == SummaryPrompt.version ? (m == model ? 0 : 1) : 1 + (Self.readable.firstIndex(of: version) ?? Self.readable.count)
                if let have = ranked[id], (have.rank, -have.created) <= (rank, -created) { continue }
                ranked[id] = (rank, created, r["data"])
            }
            return try ranked.mapValues { try JSONDecoder().decode(MailSummary.self, from: Data($0.data.utf8)) }.filter { !$0.value.isNonSummary }
        }
    }

    /// Messages that have a current-version row from this model (so they need no request). A stored non-summary does
    /// not count: the mail is asked again.
    public func done(model: String) throws -> Set<Int64> {
        try db.read { db in
            var out = Set<Int64>()
            for r in try Row.fetchAll(db, sql: """
                SELECT msg_id, json_extract(data, '$.gist') AS gist, json_extract(data, '$.summary') AS summary FROM summary
                WHERE version = ? AND model = ?
                """, arguments: [SummaryPrompt.version, model]) {
                let gist = (r["gist"] as String?) ?? "", summary = (r["summary"] as String?) ?? ""
                if NonSummary.matches(gist) || (summary != gist && NonSummary.matches(summary)) { continue }
                out.insert(r["msg_id"])
            }
            return out
        }
    }

    public func save(_ s: MailSummary, messageID: Int64, version: String = SummaryPrompt.version, model: String, ms: Int,
                     now: Int = Int(Date().timeIntervalSince1970)) throws {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        let data = String(decoding: try e.encode(s), as: UTF8.self)
        try db.write { db in
            try db.execute(sql: "INSERT OR REPLACE INTO summary(msg_id, version, data, model, ms, created) VALUES (?, ?, ?, ?, ?, ?)",
                           arguments: [messageID, version, data, model, ms, now])
        }
    }

    /// Removes rows of versions other than `version`. Not called by the app since R2-B (v2 rows stay readable until a
    /// message is summarised again); kept for maintenance. Returns how many were removed.
    @discardableResult
    public func removeOtherVersions(keeping version: String = SummaryPrompt.version) throws -> Int {
        try db.write { db in
            try db.execute(sql: "DELETE FROM summary WHERE version <> ?", arguments: [version])
            return db.changesCount
        }
    }
}
