// R4 Personal agents: the store side (migration "r4-personal-agents"). Paired agents, imported posts with their
// status, items keyed per agent and series, per-series settings and the feedback events. Keys are never stored here
// (the Keychain holds them); payloads are the sanitised post as JSON.

import Foundation
import GRDB
import CounterphaseCore

public struct PersonalAgent: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// Kinds this agent may post. Others are rejected.
    public var kinds: [AgentPostKind]
    /// Series this agent may post; empty allows any.
    public var series: [String]
    /// "Local folder, unsigned allowed": posts need no signature. Off by default.
    public var unsignedAllowed: Bool
    public var dailyBudget: Int
    public var created: Date
    public var revoked: Date?

    public init(id: String, name: String, kinds: [AgentPostKind] = AgentPostKind.allCases, series: [String] = [], unsignedAllowed: Bool = false,
                dailyBudget: Int = AgentPostLimits.dailyBudget, created: Date, revoked: Date? = nil) {
        self.id = id; self.name = name; self.kinds = kinds; self.series = series; self.unsignedAllowed = unsignedAllowed
        self.dailyBudget = dailyBudget; self.created = created; self.revoked = revoked
    }

    public var active: Bool { revoked == nil }

    /// Keychain account for the agent's key.
    public static func keyAccount(_ id: String) -> String { "personal-agent.\(id)" }

    /// "Hermes" → "hermes"; "My Home Bot" → "my-home-bot". Pairing adds a number when the id is taken.
    public static func slug(_ name: String) -> String {
        let lowered = name.lowercased().folding(options: [.diacriticInsensitive], locale: nil)
        var s = lowered.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) && $0.isASCII ? String($0) : "-" }.joined()
        while s.contains("--") { s = s.replacingOccurrences(of: "--", with: "-") }
        s = s.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return String((s.isEmpty ? "agent" : s).prefix(32))
    }
}

public enum AgentPostStatus: String, Codable, Sendable, CaseIterable {
    case accepted, held, expired, rejected
}

public struct StoredAgentPost: Sendable, Hashable, Identifiable {
    public var agent: String
    public var postID: String
    public var digest: String
    public var status: AgentPostStatus
    public var reason: String?
    public var ts: Date
    public var expires: Date?
    public var imported: Date
    public var file: String
    /// A newer edition of the series (or a post naming this one in `replaces`) took its place.
    public var superseded: Bool
    public var dismissed: Bool
    /// The option id chosen for a question.
    public var answer: String?
    /// The sanitised post; nil for a rejected file.
    public var post: AgentPost?
    public var id: String { agent + ":" + postID }

    public init(agent: String, postID: String, digest: String, status: AgentPostStatus, reason: String? = nil, ts: Date, expires: Date? = nil,
                imported: Date, file: String, superseded: Bool = false, dismissed: Bool = false, answer: String? = nil, post: AgentPost? = nil) {
        self.agent = agent; self.postID = postID; self.digest = digest; self.status = status; self.reason = reason; self.ts = ts
        self.expires = expires; self.imported = imported; self.file = file; self.superseded = superseded; self.dismissed = dismissed
        self.answer = answer; self.post = post
    }
}

public struct StoredAgentItem: Sendable, Hashable {
    public var agent: String
    public var series: String
    public var key: String
    public var postID: String
    public var digest: String
    public var firstSeen: Date
    public var lastSeen: Date
    /// The latest edition changed this item ("updated").
    public var changed: Bool
    /// "dismissed" or "answered".
    public var state: String?
    /// "useful" or "not_useful".
    public var verdict: String?

    public init(agent: String, series: String, key: String, postID: String, digest: String, firstSeen: Date, lastSeen: Date, changed: Bool,
                state: String? = nil, verdict: String? = nil) {
        self.agent = agent; self.series = series; self.key = key; self.postID = postID; self.digest = digest
        self.firstSeen = firstSeen; self.lastSeen = lastSeen; self.changed = changed; self.state = state; self.verdict = verdict
    }
}

public struct AgentSeriesSetting: Sendable, Hashable {
    public var agent: String
    public var series: String
    public var muted: Bool
    /// "HH:MM": expected daily by then.
    public var expected: String?
    public init(agent: String, series: String, muted: Bool = false, expected: String? = nil) {
        self.agent = agent; self.series = series; self.muted = muted; self.expected = expected
    }
}

/// One line of counterphase-out/<agent>/feedback.jsonl. Opaque ids only, never content.
public struct AgentFeedbackEvent: Codable, Sendable, Hashable {
    public enum Event: String, Codable, Sendable, CaseIterable { case useful, not_useful, muted, dismissed, answered }
    public var agent: String
    public var ts: Date
    public var event: Event
    public var series: String?
    public var item: String?
    public var post: String?
    public var option: String?

    public init(agent: String, ts: Date, event: Event, series: String? = nil, item: String? = nil, post: String? = nil, option: String? = nil) {
        self.agent = agent; self.ts = ts; self.event = event; self.series = series; self.item = item; self.post = post; self.option = option
    }
}

extension CounterphaseStore {
    // MARK: Agents

    public func personalAgents() throws -> [PersonalAgent] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM pa_agent ORDER BY created, id").map { r in
                let kinds = (try? JSONDecoder().decode([String].self, from: Data((r["kinds"] as String).utf8))) ?? []
                let series = (try? JSONDecoder().decode([String].self, from: Data((r["series"] as String).utf8))) ?? []
                let revoked: Int64? = r["revoked"]
                return PersonalAgent(id: r["id"], name: r["name"], kinds: kinds.compactMap(AgentPostKind.init(rawValue:)), series: series,
                                     unsignedAllowed: (r["unsigned_ok"] as Int64) != 0, dailyBudget: Int(r["daily_budget"] as Int64),
                                     created: Date(timeIntervalSince1970: Double(r["created"] as Int64)),
                                     revoked: revoked.map { Date(timeIntervalSince1970: Double($0)) })
            }
        }
    }

    public func savePersonalAgent(_ a: PersonalAgent) throws {
        let kinds = String(decoding: try JSONEncoder.sorted.encode(a.kinds.map(\.rawValue)), as: UTF8.self)
        let series = String(decoding: try JSONEncoder.sorted.encode(a.series), as: UTF8.self)
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO pa_agent(id, name, kinds, series, unsigned_ok, daily_budget, created, revoked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name = excluded.name, kinds = excluded.kinds, series = excluded.series,
                  unsigned_ok = excluded.unsigned_ok, daily_budget = excluded.daily_budget, revoked = excluded.revoked
                """, arguments: [a.id, a.name, kinds, series, a.unsignedAllowed ? 1 : 0, a.dailyBudget,
                                 Int64(a.created.timeIntervalSince1970), a.revoked.map { Int64($0.timeIntervalSince1970) }])
        }
    }

    /// Removes a revoked agent with its posts, items, series and feedback.
    public func deletePersonalAgent(_ id: String) throws {
        try db.write { db in
            for table in ["pa_post", "pa_item", "pa_feedback"] {
                try db.execute(sql: "DELETE FROM \(table) WHERE agent = ?", arguments: [id])
            }
            try db.execute(sql: "DELETE FROM pa_agent WHERE id = ?", arguments: [id])
        }
    }

    // MARK: Series

    public func agentSeries(_ agent: String? = nil) throws -> [AgentSeriesSetting] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM pa_series" + (agent == nil ? "" : " WHERE agent = ?") + " ORDER BY agent, series",
                             arguments: agent.map { [$0] } ?? []).map {
                AgentSeriesSetting(agent: $0["agent"], series: $0["series"], muted: ($0["muted"] as Int64) != 0, expected: $0["expected"])
            }
        }
    }

    public func saveAgentSeries(_ s: AgentSeriesSetting) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO pa_series(agent, series, muted, expected) VALUES (?, ?, ?, ?)
                ON CONFLICT(agent, series) DO UPDATE SET muted = excluded.muted, expected = excluded.expected
                """, arguments: [s.agent, s.series, s.muted ? 1 : 0, s.expected])
        }
    }

    // MARK: Posts

    static func post(_ r: Row) -> StoredAgentPost {
        let payload: String? = r["payload"]
        let expires: Int64? = r["expires"]
        return StoredAgentPost(agent: r["agent"], postID: r["id"], digest: r["digest"],
                               status: AgentPostStatus(rawValue: r["status"]) ?? .rejected, reason: r["reason"],
                               ts: Date(timeIntervalSince1970: Double(r["ts"] as Int64)),
                               expires: expires.map { Date(timeIntervalSince1970: Double($0)) },
                               imported: Date(timeIntervalSince1970: Double(r["imported"] as Int64)), file: r["file"],
                               superseded: (r["superseded"] as Int64) != 0, dismissed: (r["dismissed"] as Int64) != 0, answer: r["answer"],
                               post: payload.flatMap { try? JSONDecoder().decode(AgentPost.self, from: Data($0.utf8)) })
    }

    public func agentPost(agent: String, id: String) throws -> StoredAgentPost? {
        try db.read { try Row.fetchOne($0, sql: "SELECT * FROM pa_post WHERE agent = ? AND id = ?", arguments: [agent, id]).map(Self.post) }
    }

    /// Newest first.
    public func agentPosts(agent: String? = nil, limit: Int = 500) throws -> [StoredAgentPost] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM pa_post" + (agent == nil ? "" : " WHERE agent = ?") + " ORDER BY ts DESC, imported DESC LIMIT ?",
                             arguments: StatementArguments((agent.map { [$0 as any DatabaseValueConvertible] } ?? []) + [limit])).map(Self.post)
        }
    }

    public func insertAgentPost(_ p: StoredAgentPost) throws {
        let payload = try p.post.map { String(decoding: try JSONEncoder.sorted.encode($0), as: UTF8.self) }
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO pa_post(agent, id, digest, series, kind, ts, expires, replaces, payload, status, reason, imported, file, superseded)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(agent, id) DO UPDATE SET digest = excluded.digest, series = excluded.series, kind = excluded.kind,
                  ts = excluded.ts, expires = excluded.expires, replaces = excluded.replaces, payload = excluded.payload,
                  status = excluded.status, reason = excluded.reason, imported = excluded.imported, file = excluded.file,
                  superseded = excluded.superseded
                """, arguments: [p.agent, p.postID, p.digest, p.post?.series, p.post?.kind.rawValue, Int64(p.ts.timeIntervalSince1970),
                                 p.expires.map { Int64($0.timeIntervalSince1970) }, p.post?.replaces, payload, p.status.rawValue, p.reason,
                                 Int64(p.imported.timeIntervalSince1970), p.file, p.superseded ? 1 : 0])
        }
    }

    public func setAgentPostStatus(agent: String, id: String, _ status: AgentPostStatus, reason: String?) throws {
        try db.write { try $0.execute(sql: "UPDATE pa_post SET status = ?, reason = ? WHERE agent = ? AND id = ?",
                                      arguments: [status.rawValue, reason, agent, id]) }
    }

    public func setAgentPostSuperseded(agent: String, id: String, _ on: Bool = true) throws {
        try db.write { try $0.execute(sql: "UPDATE pa_post SET superseded = ? WHERE agent = ? AND id = ?", arguments: [on ? 1 : 0, agent, id]) }
    }

    /// Dismissed (Dismiss, Clear) or back (their Undo).
    public func setAgentPostDismissed(agent: String, id: String, dismissed: Bool = true) throws {
        try db.write { try $0.execute(sql: "UPDATE pa_post SET dismissed = ? WHERE agent = ? AND id = ?", arguments: [dismissed ? 1 : 0, agent, id]) }
    }

    public func setAgentPostAnswer(agent: String, id: String, option: String) throws {
        try db.write { try $0.execute(sql: "UPDATE pa_post SET answer = ? WHERE agent = ? AND id = ?", arguments: [option, agent, id]) }
    }

    /// Accepted posts of an agent whose time falls in [from, to).
    public func acceptedAgentPostCount(agent: String, from: Date, to: Date) throws -> Int {
        try db.read {
            try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM pa_post WHERE agent = ? AND status = 'accepted' AND ts >= ? AND ts < ?",
                             arguments: [agent, Int64(from.timeIntervalSince1970), Int64(to.timeIntervalSince1970)]) ?? 0
        }
    }

    // MARK: Items

    static func item(_ r: Row) -> StoredAgentItem {
        StoredAgentItem(agent: r["agent"], series: r["series"], key: r["key"], postID: r["post_id"], digest: r["digest"],
                        firstSeen: Date(timeIntervalSince1970: Double(r["first_seen"] as Int64)),
                        lastSeen: Date(timeIntervalSince1970: Double(r["last_seen"] as Int64)),
                        changed: (r["changed"] as Int64) != 0, state: r["state"], verdict: r["verdict"])
    }

    public func agentItems(agent: String? = nil) throws -> [StoredAgentItem] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM pa_item" + (agent == nil ? "" : " WHERE agent = ?"), arguments: agent.map { [$0] } ?? [])
                .map(Self.item)
        }
    }

    /// Records an item seen in an accepted edition. A changed digest marks it updated; state and verdict are kept.
    /// `at` is the edition's time: an older edition imported later leaves the item as the newer one left it.
    public func upsertAgentItem(agent: String, series: String, key: String, postID: String, digest: String, at: Date) throws {
        try db.write { db in
            let t = Int64(at.timeIntervalSince1970)
            if let row = try Row.fetchOne(db, sql: "SELECT digest, last_seen FROM pa_item WHERE agent = ? AND series = ? AND key = ?",
                                          arguments: [agent, series, key]) {
                let old: String = row["digest"], seen: Int64 = row["last_seen"]
                guard t >= seen else { return }      // an older edition arriving late does not overwrite a newer one
                try db.execute(sql: "UPDATE pa_item SET post_id = ?, digest = ?, last_seen = ?, changed = ? WHERE agent = ? AND series = ? AND key = ?",
                               arguments: [postID, digest, t, old == digest ? 0 : 1, agent, series, key])
            } else {
                try db.execute(sql: """
                    INSERT INTO pa_item(agent, series, key, post_id, digest, first_seen, last_seen, changed) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
                    """, arguments: [agent, series, key, postID, digest, t, t])
            }
        }
    }

    public func setAgentItemState(agent: String, series: String, key: String, state: String?) throws {
        try db.write { try $0.execute(sql: "UPDATE pa_item SET state = ? WHERE agent = ? AND series = ? AND key = ?",
                                      arguments: [state, agent, series, key]) }
    }

    public func setAgentItemVerdict(agent: String, series: String, key: String, verdict: String?) throws {
        try db.write { try $0.execute(sql: "UPDATE pa_item SET verdict = ? WHERE agent = ? AND series = ? AND key = ?",
                                      arguments: [verdict, agent, series, key]) }
    }

    // MARK: Feedback

    public func appendAgentFeedback(_ e: AgentFeedbackEvent) throws {
        try db.write { db in
            try db.execute(sql: "INSERT INTO pa_feedback(agent, ts, event, series, item, post, option) VALUES (?, ?, ?, ?, ?, ?, ?)",
                           arguments: [e.agent, Int64(e.ts.timeIntervalSince1970), e.event.rawValue, e.series, e.item, e.post, e.option])
        }
    }

    /// Oldest first; the last `limit` events.
    public func agentFeedback(agent: String, limit: Int = 500) throws -> [AgentFeedbackEvent] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM (SELECT * FROM pa_feedback WHERE agent = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq",
                             arguments: [agent, limit]).compactMap { r in
                guard let e = AgentFeedbackEvent.Event(rawValue: r["event"]) else { return nil }
                return AgentFeedbackEvent(agent: r["agent"], ts: Date(timeIntervalSince1970: Double(r["ts"] as Int64)), event: e,
                                          series: r["series"], item: r["item"], post: r["post"], option: r["option"])
            }
        }
    }
}
