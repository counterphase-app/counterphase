// The store's side of per-message attribution (CounterphaseCore/MailAttribution.swift): what a pass reads (headers and
// where the live copies are, never text), the last pass's outcome per message, the owner's corrections, and the lists
// Agents and Mail's Sent section show. Every query is indexed by account, agent or date; nothing scans per item.

import CounterphaseCore
import Foundation
import GRDB

/// One message listed under an agent, or in Mail's Sent section.
public struct AttributedMailRow: Sendable, Hashable, Identifiable {
    public var id: Int64
    public var mid: String
    public var account: String
    public var fromName: String
    public var fromAddr: String
    public var toAddrs: String
    public var subject: String
    public var ts: Int
    /// The first unquoted line, else the preview.
    public var line: String
    /// The account sent it.
    public var sent: Bool
    public var attribution: Attribution?

    public init(id: Int64, mid: String, account: String, fromName: String, fromAddr: String, toAddrs: String, subject: String,
                ts: Int, line: String, sent: Bool, attribution: Attribution?) {
        self.id = id; self.mid = mid; self.account = account; self.fromName = fromName; self.fromAddr = fromAddr
        self.toAddrs = toAddrs; self.subject = subject; self.ts = ts; self.line = line; self.sent = sent; self.attribution = attribution
    }
}

/// How attributed mail is listed (Marc's screenshot, 7 December 2026: Muse's "What it sent" showed the owner's own
/// message to Muse twice, the iCloud Sent copy and the copy received in the agent's Gmail).
public enum AgentMailList {
    /// "What it sent": only mail the agent itself wrote. Never the owner's message to it (`to_agent`, any copy), and
    /// never a message from one of the owner's addresses unless that address is the agent's own or the message carries
    /// the agent's stamp (an agent sending through the owner's mailbox). Replies from others to the agent's mail stay.
    /// One row per Message-ID.
    public static func whatItSent(_ rows: [AttributedMailRow], owner: Set<String>, agentAddresses: Set<String>) -> [AttributedMailRow] {
        let mine = Set(owner.map { $0.lowercased() }).subtracting(agentAddresses.map { $0.lowercased() })
        return unique(rows.filter { r in
            guard r.attribution?.source != .toAgent else { return false }
            if mine.contains(r.fromAddr.lowercased()) && r.attribution?.source != .stamp { return false }
            return true
        })
    }

    /// Newest first, the two copies of one message (two accounts, or Sent and a received copy) listed once: the first
    /// of each Message-ID in that order. Rows without a Message-ID are all kept.
    public static func unique(_ rows: [AttributedMailRow]) -> [AttributedMailRow] {
        var seen = Set<String>()
        return rows.sorted { ($0.ts, $0.id) > ($1.ts, $1.id) }.filter { r in
            let key = r.mid.trimmingCharacters(in: CharacterSet(charactersIn: "<> ")).lowercased()
            return key.isEmpty || seen.insert(key).inserted
        }
    }
}

/// The high-water marks of what an attribution pass reads.
public struct AttributionMarks: Sendable, Hashable, CustomStringConvertible {
    public var messages = 0, topID: Int64 = 0, locations = 0, seen = 0, gone = 0, live = 0, overrides = 0, overrideAt = 0
    public init(messages: Int = 0, topID: Int64 = 0, locations: Int = 0, seen: Int = 0, gone: Int = 0, live: Int = 0,
                overrides: Int = 0, overrideAt: Int = 0) {
        self.messages = messages; self.topID = topID; self.locations = locations; self.seen = seen; self.gone = gone
        self.live = live; self.overrides = overrides; self.overrideAt = overrideAt
    }
    public var description: String { "\(messages)|\(topID)|\(locations)|\(seen)|\(gone)|\(live)|\(overrides)|\(overrideAt)" }
}

/// The inputs of the last pass, kept in memory so the next pass reads only new or changed messages (a handful after a
/// sync) instead of every message on the accounts. A full read when the accounts or agent folders change, or when
/// messages were removed.
public final class AttributionInputCache: @unchecked Sendable {
    private var key = ""
    private var marks: AttributionMarks?
    private var inputs: [Int64: AttributionMessage] = [:]
    /// How many messages the last read took from the store (tests and timing).
    public private(set) var lastRead = 0

    public init() {}

    /// `clock` is the current time in seconds: marks from this very second are kept one second back, so a write in
    /// the same second after this read is still seen next time.
    public func read(_ store: CounterphaseStore, accounts: [String], agentFolders: Set<String>,
                     marks now: AttributionMarks, clock: Int) throws -> [AttributionMessage] {
        var kept = now
        kept.seen = min(now.seen, clock - 1)
        kept.gone = min(now.gone, clock - 1)
        defer { marks = kept }
        let key = accounts.sorted().joined(separator: ",") + "#" + agentFolders.sorted().joined(separator: ",")
        if key == self.key, let old = marks, now.messages >= old.messages, now.topID >= old.topID {
            let changed = try store.attributionChangedIDs(accounts: accounts, since: old)
            // Every new message has a higher id; if fewer arrived than the count grew by (or one was removed outright
            // meanwhile), the cache can't be trusted: read everything once.
            if changed.filter({ $0 > old.topID }).count == now.messages - old.messages {
                let fresh = try store.attributionInputs(accounts: accounts, agentFolders: agentFolders, ids: changed)
                for id in changed { inputs[id] = nil }
                for m in fresh { inputs[m.id] = m }
                lastRead = fresh.count
                return inputs.values.sorted { $0.id < $1.id }
            }
        }
        let all = try store.attributionInputs(accounts: accounts, agentFolders: agentFolders)
        inputs = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        self.key = key
        lastRead = all.count
        return all
    }
}

extension CounterphaseStore {
    // MARK: Reading a pass's input

    /// A cheap fingerprint of what a pass over these accounts reads: unchanged means the last outcome still holds.
    public func attributionFingerprint(accounts: [String]) throws -> String {
        try attributionMarks(accounts: accounts).description
    }

    /// The high-water marks of what a pass reads (messages, their places, the owner's corrections). Two aggregate
    /// reads over the accounts' indexes.
    public func attributionMarks(accounts: [String]) throws -> AttributionMarks {
        guard !accounts.isEmpty else { return AttributionMarks() }
        let marks = Array(repeating: "?", count: accounts.count).joined(separator: ",")
        return try db.read { db in
            let m = try Row.fetchOne(db, sql: "SELECT count(*) AS n, max(id) AS top FROM message WHERE account IN (\(marks))",
                                     arguments: StatementArguments(accounts))
            let l = try Row.fetchOne(db, sql: """
                SELECT count(*) AS n, max(last_seen) AS seen, max(gone_at) AS gone, sum(gone_at IS NULL) AS live
                FROM location WHERE account IN (\(marks))
                """, arguments: StatementArguments(accounts))
            let o = try Row.fetchOne(db, sql: "SELECT count(*) AS n, max(at) AS at FROM attribution_override")
            return AttributionMarks(messages: m?["n"] ?? 0, topID: m?["top"] ?? 0, locations: l?["n"] ?? 0,
                                    seen: l?["seen"] ?? 0, gone: l?["gone"] ?? 0, live: l?["live"] ?? 0,
                                    overrides: o?["n"] ?? 0, overrideAt: o?["at"] ?? 0)
        }
    }

    /// Messages new or changed since `marks`: a higher id, or a place seen, changed or gone after it. Ids only.
    public func attributionChangedIDs(accounts: [String], since marks: AttributionMarks) throws -> Set<Int64> {
        guard !accounts.isEmpty else { return [] }
        let q = Array(repeating: "?", count: accounts.count).joined(separator: ",")
        return try db.read { db in
            Set(try Int64.fetchAll(db, sql: """
                SELECT id FROM message WHERE account IN (\(q)) AND id > ?
                UNION SELECT msg_id FROM location WHERE account IN (\(q)) AND (last_seen > ? OR gone_at > ?)
                """, arguments: StatementArguments(accounts) + [marks.topID] + StatementArguments(accounts) + [marks.seen, marks.gone]))
        }
    }

    /// The headers and live places of every message on these accounts (or only `ids`). `agentFolders` are matched
    /// against Gmail labels too (a label may hold spaces, so it is matched as a whole run of the stored labels).
    public func attributionInputs(accounts: [String], agentFolders: Set<String> = [], ids: Set<Int64>? = nil) throws -> [AttributionMessage] {
        guard !accounts.isEmpty else { return [] }
        if let ids, ids.isEmpty { return [] }
        let marks = Array(repeating: "?", count: accounts.count).joined(separator: ",")
        var only = ""
        var args = StatementArguments(accounts)
        if let ids {
            only = " AND m.id IN (SELECT value FROM json_each(?))"
            args += ["[" + ids.map(String.init).joined(separator: ",") + "]"]
        }
        return try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.id, m.account, m.mid, m.root, m.in_reply_to, m.refs, m.from_addr, m.reply_to, m.to_addrs, m.cc_addrs,
                       m.delivered_to, m.original_to, m.agent_stamp, m.subject, m.ts,
                       group_concat(l.folder, char(10)) AS folders, group_concat(l.labels, char(10)) AS labels,
                       max(CASE WHEN (\(Self.sentFilter)) THEN 1 ELSE 0 END) AS sent
                FROM message m JOIN location l ON l.msg_id = m.id AND l.gone_at IS NULL AND l.role NOT IN ('trash', 'junk', 'drafts')
                WHERE m.account IN (\(marks))\(only)
                GROUP BY m.id
                """, arguments: args).map { r in
                func words(_ k: String) -> [String] { ((r[k] as String?) ?? "").split(separator: " ").map(String.init) }
                var folders = Set(((r["folders"] as String?) ?? "").split(separator: "\n").map(String.init))
                if !agentFolders.isEmpty {
                    let labels = ((r["labels"] as String?) ?? "").split(separator: "\n").map { " " + $0 + " " }
                    for f in agentFolders where labels.contains(where: { $0.contains(" " + f + " ") }) { folders.insert(f) }
                }
                return AttributionMessage(id: r["id"], account: r["account"], mid: r["mid"] ?? "", root: r["root"] ?? "",
                                          inReplyTo: r["in_reply_to"] ?? "", refs: words("refs"), from: r["from_addr"] ?? "",
                                          replyTo: words("reply_to"), recipients: words("to_addrs") + words("cc_addrs"),
                                          deliveredTo: r["delivered_to"] ?? "", originalTo: r["original_to"] ?? "", stamp: r["agent_stamp"] ?? "",
                                          sent: (r["sent"] as Int? ?? 0) == 1, folders: folders, subject: r["subject"] ?? "",
                                          ts: r["ts"] ?? 0)
            }
        }
    }

    // MARK: The last pass's outcome

    /// Replaces the stored outcome by diff: rows for accounts outside `accounts` go, changed rows are rewritten,
    /// unchanged ones are left. Returns whether anything changed.
    @discardableResult
    public func saveAttributions(_ result: [Int64: Attribution], accounts: [String], now: Int) throws -> Bool {
        try db.write { db in
            var changed = false
            let marks = Array(repeating: "?", count: accounts.count).joined(separator: ",")
            if accounts.isEmpty {
                try db.execute(sql: "DELETE FROM mail_attribution")
            } else {
                try db.execute(sql: "DELETE FROM mail_attribution WHERE account NOT IN (\(marks))", arguments: StatementArguments(accounts))
            }
            changed = changed || db.changesCount > 0
            guard !accounts.isEmpty else { return changed }
            var have: [Int64: Attribution] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT * FROM mail_attribution WHERE account IN (\(marks))", arguments: StatementArguments(accounts)) {
                have[r["msg_id"]] = Self.attribution(r)
            }
            for id in have.keys where result[id] == nil {
                try db.execute(sql: "DELETE FROM mail_attribution WHERE msg_id = ?", arguments: [id])
                changed = true
            }
            for (id, a) in result where have[id] != a {
                try db.execute(sql: """
                    INSERT INTO mail_attribution(msg_id, account, owner, agent, source, maybe, agent_account, at)
                    SELECT id, account, ?, ?, ?, ?, ?, ? FROM message WHERE id = ?
                    ON CONFLICT(msg_id) DO UPDATE SET owner = excluded.owner, agent = excluded.agent, source = excluded.source,
                      maybe = excluded.maybe, agent_account = excluded.agent_account, at = excluded.at
                    """, arguments: [a.owner.rawValue, a.agent, a.source?.rawValue, a.maybe, a.agentAccount, now, id])
                changed = true
            }
            return changed
        }
    }

    /// The stored outcome: message id → attribution (only messages with something to say).
    public func attributions() throws -> [Int64: Attribution] {
        try db.read { db in
            var out: [Int64: Attribution] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT * FROM mail_attribution") { out[r["msg_id"]] = Self.attribution(r) }
            return out
        }
    }

    static func attribution(_ r: Row) -> Attribution {
        Attribution(owner: Attribution.Owner(rawValue: r["owner"]) ?? .me, agent: r["agent"],
                    source: (r["source"] as String?).flatMap(AttributionSource.init(rawValue:)), maybe: r["maybe"],
                    agentAccount: r["agent_account"])
    }

    // MARK: The owner's corrections

    public func attributionOverrides() throws -> [AttributionOverride] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM attribution_override").compactMap { r in
                guard let kind = AttributionOverride.Kind(rawValue: r["kind"]) else { return nil }
                return AttributionOverride(kind: kind, account: r["account"], key: r["key"], agent: r["agent"], at: r["at"])
            }
        }
    }

    /// Sets a correction and returns the one it replaced (for Undo).
    @discardableResult
    public func setAttributionOverride(_ o: AttributionOverride) throws -> AttributionOverride? {
        try db.write { db in
            let before = try Row.fetchOne(db, sql: "SELECT * FROM attribution_override WHERE kind = ? AND account = ? AND key = ?",
                                          arguments: [o.kind.rawValue, o.account, o.key]).map { r in
                AttributionOverride(kind: o.kind, account: r["account"], key: r["key"], agent: r["agent"], at: r["at"])
            }
            try db.execute(sql: """
                INSERT INTO attribution_override(kind, account, key, agent, at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(kind, account, key) DO UPDATE SET agent = excluded.agent, at = excluded.at
                """, arguments: [o.kind.rawValue, o.account, o.key, o.agent, o.at])
            return before
        }
    }

    public func removeAttributionOverride(kind: AttributionOverride.Kind, account: String, key: String) throws {
        try db.write { db in
            try db.execute(sql: "DELETE FROM attribution_override WHERE kind = ? AND account = ? AND key = ?",
                           arguments: [kind.rawValue, account, key.lowercased()])
        }
    }

    /// The key a thread correction is stored under: the message's conversation root, else its own Message-ID.
    public func threadKey(msgID: Int64) throws -> (account: String, key: String, sender: String)? {
        try db.read { db in
            guard let r = try Row.fetchOne(db, sql: "SELECT account, mid, root, from_addr FROM message WHERE id = ?", arguments: [msgID]) else { return nil }
            let root: String = r["root"] ?? ""
            let mid: String = r["mid"] ?? ""
            return (r["account"], root.isEmpty ? mid : root, ((r["from_addr"] as String?) ?? "").lowercased())
        }
    }

    // MARK: Lists

    private static func rows(_ db: Database, sql: String, _ args: StatementArguments) throws -> [AttributedMailRow] {
        try Row.fetchAll(db, sql: sql, arguments: args).map { r in
            let line = ((r["reply_line"] as String?) ?? "").isEmpty ? ((r["snippet"] as String?) ?? "") : ((r["reply_line"] as String?) ?? "")
            return AttributedMailRow(id: r["id"], mid: r["mid"] ?? "", account: r["account"] ?? "", fromName: r["from_name"] ?? "",
                                     fromAddr: r["from_addr"] ?? "", toAddrs: r["to_addrs"] ?? "", subject: r["subject"] ?? "",
                                     ts: r["ts"] ?? 0, line: line, sent: (r["sent"] as Int? ?? 0) == 1,
                                     attribution: (r["owner"] as String?) == nil ? nil : attribution(r))
        }
    }

    /// An agent's mail (what it sent, and the replies), newest first: "What it sent" under the agent in Agents.
    public func agentMail(agent: String, limit: Int) throws -> [AttributedMailRow] {
        guard limit > 0 else { return [] }
        return try db.read { db in
            try Self.rows(db, sql: """
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.to_addrs, m.subject, m.ts, m.snippet, m.reply_line,
                       a.msg_id, a.owner, a.agent, a.source, a.maybe, a.agent_account,
                       EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(Self.sentFilter))) AS sent
                FROM mail_attribution a JOIN message m ON m.id = a.msg_id
                WHERE a.agent = ? AND a.owner IN ('agent', 'shared') AND (\(Self.liveMail))
                ORDER BY m.ts DESC, m.id DESC LIMIT ?
                """, [agent.lowercased(), limit])
        }
    }

    /// Mail the owner sent since `since`, newest first, at most `limit`: Mail's quiet Sent section. An agent's mail
    /// (attributed `agent`) is left out; shared threads stay.
    public func sentRows(since: Int, limit: Int) throws -> [AttributedMailRow] {
        guard limit > 0 else { return [] }
        return try db.read { db in
            try Self.rows(db, sql: """
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.to_addrs, m.subject, m.ts, m.snippet, m.reply_line,
                       a.owner, a.agent, a.source, a.maybe, a.agent_account, 1 AS sent
                FROM message m LEFT JOIN mail_attribution a ON a.msg_id = m.id
                WHERE m.ts >= ? AND (a.owner IS NULL OR a.owner <> 'agent')
                  AND EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(Self.sentFilter)))
                  AND NOT EXISTS (SELECT 1 FROM handled h WHERE h.msg_id = m.id AND h.how = '\(Self.hiddenHow)')
                ORDER BY m.ts DESC, m.id DESC LIMIT ?
                """, [since, limit])
        }
    }
}

// MARK: - Agent exchanges kept out of the inbox (7 December 2026)

/// One live copy of an agent-exchange message: where it is, and how old the message is.
public struct AgentMailCopy: Sendable, Hashable {
    public var msgID: Int64
    public var key: LocationKey
    public var role: FolderRole
    public var labels: [String]
    /// The message's own time.
    public var ts: Int
    public init(msgID: Int64, key: LocationKey, role: FolderRole, labels: [String], ts: Int) {
        self.msgID = msgID; self.key = key; self.role = role; self.labels = labels; self.ts = ts
    }
}

extension CounterphaseStore {
    /// Live copies of the mail exchanged with agents, on every account: messages attributed to an agent as its update,
    /// as the owner's own message to it (`to_agent`), or in such a thread with a "[Counterphase]" subject; and `extra`
    /// (updates the intake filed), unless the owner said they are theirs. Never a message the owner keeps (owner 'me')
    /// or shares with an agent ('shared').
    public func agentExchangeCopies(extra: Set<Int64> = []) throws -> [AgentMailCopy] {
        try db.read { db in
            let extraIDs = extra.isEmpty ? "" : " OR m.id IN (\(extra.map(String.init).joined(separator: ",")))"
            return try Row.fetchAll(db, sql: """
                SELECT l.msg_id, l.account, l.folder, l.uidvalidity, l.uid, l.role, l.labels, m.ts
                FROM message m JOIN location l ON l.msg_id = m.id LEFT JOIN mail_attribution a ON a.msg_id = m.id
                WHERE l.gone_at IS NULL AND (m.id IN (
                    SELECT x.msg_id FROM mail_attribution x JOIN message y ON y.id = x.msg_id
                    WHERE x.owner = 'agent' AND (x.source IN ('update', 'to_agent')
                          OR (x.source IN ('thread', 'stamp', 'folder') AND instr(lower(y.subject), '[counterphase]') > 0)))\(extraIDs))
                  AND (a.owner IS NULL OR a.owner = 'agent')
                ORDER BY l.msg_id, l.account, l.folder
                """).map { r in
                AgentMailCopy(msgID: r["msg_id"],
                              key: LocationKey(account: r["account"], folder: r["folder"], uidvalidity: r["uidvalidity"], uid: r["uid"]),
                              role: FolderRole(rawValue: r["role"]) ?? .inbox,
                              labels: ((r["labels"] as String?) ?? "").split(separator: " ").map(String.init), ts: r["ts"])
            }
        }
    }
}

/// One reply email from an agent in the thread of an owner's send (7 December 2026).
public struct AgentThreadReply: Sendable, Hashable {
    public var msgID: Int64
    /// The reply's own Message-ID (without brackets, lower case).
    public var mid: String
    /// The owner's send Message-ID it answers (without brackets, lower case).
    public var answers: String
    public var subject: String
    /// Stored body text when synced, else reply_line or snippet.
    public var text: String
    public var ts: Timestamp

    public init(msgID: Int64, mid: String, answers: String, subject: String, text: String, ts: Timestamp) {
        self.msgID = msgID; self.mid = mid; self.answers = answers; self.subject = subject; self.text = text; self.ts = ts
    }
}

extension CounterphaseStore {
    /// For each Message-ID (without brackets, lower case): when a message from one of `senders` that answers it in its
    /// thread (its In-Reply-To or References name it) arrived first. "Sent · Muse answered" only on a reply in the
    /// thread of that send (7 December 2026), never on any later update.
    /// `excluding`: Message-IDs of replies that are only a receipt ("received", set-up revision 6), not the answer.
    public func threadReplies(to mids: [String], from senders: Set<String>, excluding: Set<String> = []) throws -> [String: Timestamp] {
        let wanted = mids.map { $0.lowercased() }.filter { !$0.isEmpty }
        guard !wanted.isEmpty, !senders.isEmpty else { return [:] }
        func json(_ s: some Sequence<String>) -> String {
            "[" + s.map { "\"" + $0.lowercased().replacingOccurrences(of: "\"", with: "") + "\"" }.joined(separator: ",") + "]"
        }
        let from = json(senders), skip = json(excluding)
        return try db.read { db in
            var out: [String: Timestamp] = [:]
            for mid in wanted {
                let ts = try Int.fetchOne(db, sql: """
                    SELECT min(ts) FROM message
                    WHERE lower(from_addr) IN (SELECT value FROM json_each(?))
                      AND instr(lower(coalesce(in_reply_to, '') || ' ' || coalesce(refs, '')), ?) > 0
                      AND lower(trim(mid, '<> ')) NOT IN (SELECT value FROM json_each(?))
                    """, arguments: [from, mid, skip])
                if let ts { out[mid] = ts }
            }
            return out
        }
    }

    /// Reply emails from `senders` in the threads of `mids`, one per reply Message-ID (oldest first). Used to link
    /// existing posts whose thread record predates `answers` and to render answers that weren't ingested as posts.
    public func threadReplyMessages(to mids: [String], from senders: Set<String>, excluding: Set<String> = []) throws -> [AgentThreadReply] {
        let wanted = mids.map { $0.lowercased() }.filter { !$0.isEmpty }
        guard !wanted.isEmpty, !senders.isEmpty else { return [] }
        func json(_ s: some Sequence<String>) -> String {
            "[" + s.map { "\"" + $0.lowercased().replacingOccurrences(of: "\"", with: "") + "\"" }.joined(separator: ",") + "]"
        }
        let from = json(senders), skip = json(excluding)
        return try db.read { db in
            var seen: [String: AgentThreadReply] = [:]
            var order: [String] = []
            for ownerMid in wanted {
                let rows = try Row.fetchAll(db, sql: """
                    SELECT m.id, lower(trim(m.mid, '<> ')) AS clean_mid, m.subject, m.ts, m.snippet, m.reply_line, b.text AS body_text
                    FROM message m LEFT JOIN body b ON b.msg_id = m.id
                    WHERE lower(m.from_addr) IN (SELECT value FROM json_each(?))
                      AND instr(lower(coalesce(m.in_reply_to, '') || ' ' || coalesce(m.refs, '')), ?) > 0
                      AND lower(trim(m.mid, '<> ')) NOT IN (SELECT value FROM json_each(?))
                    ORDER BY m.ts ASC, m.id ASC
                    """, arguments: [from, ownerMid, skip])
                for r in rows {
                    let msgID: Int64 = r["id"]
                    let cleanMid: String = r["clean_mid"] ?? ""
                    let key = cleanMid.isEmpty ? "id:\(msgID)" : "\(ownerMid)|\(cleanMid)"
                    let bodyText: String = r["body_text"] ?? ""
                    let replyLine: String = r["reply_line"] ?? ""
                    let snippet: String = r["snippet"] ?? ""
                    let text = !bodyText.isEmpty ? bodyText : (!replyLine.isEmpty ? replyLine : snippet)
                    let item = AgentThreadReply(msgID: msgID, mid: cleanMid, answers: ownerMid, subject: r["subject"] ?? "", text: text, ts: r["ts"] ?? 0)
                    if let existing = seen[key] {
                        // Prefer the copy with full body text.
                        if existing.text.count < item.text.count { seen[key] = item }
                    } else {
                        seen[key] = item
                        order.append(key)
                    }
                }
            }
            return order.compactMap { seen[$0] }.sorted { ($0.ts, $0.msgID) < ($1.ts, $1.msgID) }
        }
    }
}

/// Where the owner's message to an agent arrived (7 December 2026): its copy in a connected account other than the one it
/// was sent from, i.e. the agent's own mailbox when that is one of the owner's accounts (Muse reads the owner's Gmail).
public struct DeliveredCopy: Sendable, Hashable {
    public var account: String
    /// When sync first saw it there.
    public var firstSeen: Timestamp?
    /// The copy carries \Seen.
    public var seen: Bool
    /// Counterphase itself set \Seen on it (the write log): not the agent reading it.
    public var seenByCounterphase: Bool
    public init(account: String, firstSeen: Timestamp?, seen: Bool, seenByCounterphase: Bool) {
        self.account = account; self.firstSeen = firstSeen; self.seen = seen; self.seenByCounterphase = seenByCounterphase
    }
}

extension CounterphaseStore {
    /// For each Message-ID (without brackets, lower case) and the account it was sent from: its received copy in another
    /// connected account (never a Sent, Drafts, Junk or Trash copy). Read-only; what normal sync already stored.
    public func deliveredCopies(of sends: [(mid: String, from: String)]) throws -> [String: DeliveredCopy] {
        let wanted = sends.filter { !$0.mid.isEmpty }
        guard !wanted.isEmpty else { return [:] }
        return try db.read { db in
            var out: [String: DeliveredCopy] = [:]
            for s in wanted {
                let rows = try Row.fetchAll(db, sql: """
                    SELECT l.account, l.folder, l.uid, l.flags, l.first_seen FROM message m JOIN location l ON l.msg_id = m.id
                    WHERE lower(trim(m.mid, '<> ')) = ? AND l.account <> ? AND l.role NOT IN ('sent', 'drafts', 'junk', 'trash')
                    ORDER BY l.first_seen
                    """, arguments: [s.mid.lowercased(), s.from])
                guard let first = rows.first else { continue }
                let account: String = first["account"]
                var seen = false, ours = false
                for r in rows where (r["account"] as String) == account {
                    let flags: String = r["flags"] ?? ""
                    guard flags.contains("\\Seen") else { continue }
                    seen = true
                    let mine = try Bool.fetchOne(db, sql: """
                        SELECT EXISTS (SELECT 1 FROM write_log WHERE account = ? AND folder = ? AND uid = ? AND action = '+Seen'
                                       AND result IN ('ok', 'verified'))
                        """, arguments: [account, r["folder"] as String, r["uid"] as Int64]) ?? false
                    if mine { ours = true }
                }
                out[s.mid.lowercased()] = DeliveredCopy(account: account, firstSeen: first["first_seen"], seen: seen, seenByCounterphase: ours)
            }
            return out
        }
    }
}
