// Search over every stored message (4 December 2026, Marc: "Can we search archived emails too?"). The Mail list holds
// the inbox for a few days; the store keeps every synced folder (Archive, Archive/2025, Sent, …). Sender, address,
// subject and preview match for every message; body text only where it is still stored (inbox mail). Local only.

import CounterphaseCore
import Foundation
import GRDB

/// What to look for among the stored messages.
public struct StoredMailQuery: Sendable, Hashable {
    /// Each must match the sender, address, subject or preview (anywhere), or the body index (a word prefix).
    public var terms: [String]
    /// Each must match the sender's name or address.
    public var from: [String]
    /// Only messages with a link in the preview or the stored body.
    public var hasLink: Bool
    /// Only messages no longer in the inbox (`in:archive`).
    public var notInInbox: Bool
    /// Only messages in Sent (`in:sent`).
    public var sentOnly: Bool
    /// Each must match a recipient address (`to:name`).
    public var to: [String]
    /// Only messages dated at or after this (Ask reaches a few weeks back); nil reaches every stored message.
    public var since: Int?
    /// Only messages with a live copy in this folder or Gmail label (`in:receipts`, `in:"tax 2026"`), any case; a
    /// nested folder matches by its last part too ("Clients" finds "INBOX/Clients").
    public var folder: String?
    /// Leaves out an agent's mail (`mail_attribution`, owner 'agent'): Ask and AI prompts read only the owner's mail.
    /// Search sets it false and finds everything, with the agent's chip.
    public var ownerOnly = false
    /// At least one must match the sender, address, recipients, subject or preview, or the body index (Ask's
    /// widened search: the question's words and the terms the model gave for it).
    public var anyTerms: [String] = []

    public init(terms: [String] = [], from: [String] = [], to: [String] = [], hasLink: Bool = false,
                notInInbox: Bool = false, sentOnly: Bool = false, since: Int? = nil) {
        self.terms = terms; self.from = from; self.to = to; self.hasLink = hasLink
        self.notInInbox = notInInbox; self.sentOnly = sentOnly; self.since = since
    }

    public init(terms: [String] = [], from: [String] = [], to: [String] = [], hasLink: Bool = false,
                notInInbox: Bool = false, sentOnly: Bool = false, since: Int? = nil, folder: String?) {
        self.init(terms: terms, from: from, to: to, hasLink: hasLink, notInInbox: notInInbox, sentOnly: sentOnly, since: since)
        self.folder = folder
    }
}

/// One stored message that matched, with where its live copy is now.
public struct StoredMailHit: Sendable, Hashable {
    public var id: Int64
    public var mid: String
    public var account: String
    public var fromName: String
    public var fromAddr: String
    public var toAddrs: String = ""
    public var subject: String
    /// Cc'd addresses (filled by `searchStored`).
    public var ccAddrs: String = ""
    public var ts: Int
    public var snippet: String
    public var unread: Bool
    public var pinned: Bool
    public var replied: Bool
    /// Still in the inbox (or a folder the feed shows), only older than the list keeps.
    public var inInbox: Bool
    /// True when the message is an outbound Sent copy.
    public var outbound: Bool = false
    /// The folder of the live copy (the inbox copy first); nil when no copy is left on the server.
    public var folder: String?
    public var role: FolderRole?
    /// Gmail labels on the live copy, space-separated.
    public var labels: String

    /// A draft: its copy is in Drafts (or Gmail's All Mail with the Draft label), not sent.
    public var isDraft: Bool {
        role == .drafts || (role == .all && (" " + labels + " ").contains(" \\Draft "))
    }
}

public struct StoredAssistantTurn: Sendable, Hashable {
    public var message: StoredMailHit
    public var replyLine: String?
    public var outbound: Bool
    public var question: String?
    public var askedAt: Int?
}

extension CounterphaseStore {
    /// A word as an FTS5 prefix query: quoted (so punctuation is literal) with a trailing `*`. "£120" finds "120…",
    /// "2026" finds "2026", "inv" finds "invoice". Nil when the word has no letter or digit.
    public static func ftsPrefixQuery(_ term: String) -> String? {
        let cleaned = term.replacingOccurrences(of: "\"", with: "")
        guard cleaned.contains(where: { $0.isLetter || $0.isNumber }) else { return nil }
        return "\"" + cleaned + "\"*"
    }

    /// `%term%` for LIKE, with `%`, `_` and `\` taken literally (ESCAPE '\').
    static func likeContains(_ term: String) -> String {
        var out = "%"
        for c in term {
            if c == "%" || c == "_" || c == "\\" { out.append("\\") }
            out.append(c)
        }
        return out + "%"
    }

    /// A page of assistant replies and unanswered sent mail. Pair a reply with its indexed Sent parent only when
    /// the account, Message-ID and recipient agree. A mail without those headers remains independently readable.
    /// Archived turns stay; a turn with no copy left on the server, or only one in Trash, leaves the conversation.
    public func assistantTurns(senders: [String], limit: Int) throws -> [StoredAssistantTurn] {
        let senders = Array(Set(senders)).sorted()
        guard !senders.isEmpty, limit > 0 else { return [] }
        let marks = senders.indices.map { ":sender\($0)" }.joined(separator: ", ")
        let addressed = senders.indices.map { "instr(' ' || lower(COALESCE(m.to_addrs, '')) || ' ', ' ' || :sender\($0) || ' ') > 0" }
            .joined(separator: " OR ")
        let sent = """
            l.role = 'sent' OR (l.role = 'all' AND instr(' ' || l.labels || ' ', ' \\Sent ') > 0)
            """
        let kept = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND l.role <> 'trash')"
        var values: [String: any DatabaseValueConvertible] = ["limit": limit]
        for (index, sender) in senders.enumerated() { values["sender\(index)"] = sender }
        return try db.read { db in
            try Row.fetchAll(db, sql: """
                WITH recent AS (
                    SELECT m.id, 0 AS outbound FROM message m WHERE lower(m.from_addr) IN (\(marks)) AND \(kept)
                    UNION ALL
                    SELECT m.id, 1 AS outbound FROM message m
                    WHERE (\(addressed)) AND lower(COALESCE(m.from_addr, '')) NOT IN (\(marks))
                      AND EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(sent)))
                      AND NOT EXISTS (SELECT 1 FROM message reply WHERE reply.account = m.account
                                      AND reply.in_reply_to = m.mid AND lower(reply.from_addr) IN (\(marks))
                                      AND instr(' ' || lower(m.to_addrs) || ' ', ' ' || lower(reply.from_addr) || ' ') > 0)
                ), page AS (
                    SELECT recent.id, recent.outbound FROM recent JOIN message m ON m.id = recent.id
                    ORDER BY m.ts DESC, m.id DESC LIMIT :limit
                )
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.subject, m.ts, m.snippet, page.outbound,
                    COALESCE(NULLIF(m.reply_line, ''), NULLIF(substr(b.text, 1, 300), '')) AS raw_preview,
                    p.ts AS asked_at, COALESCE(NULLIF(p.snippet, ''), p.subject) AS question,
                    (SELECT l.flags FROM location l WHERE l.msg_id = m.id AND \(Self.inboxFilter)
                     ORDER BY \(Self.inboxFirst), l.folder LIMIT 1) AS inbox_flags
                FROM page JOIN message m ON m.id = page.id
                LEFT JOIN body b ON b.msg_id = m.id
                LEFT JOIN message p ON page.outbound = 0 AND p.account = m.account AND p.mid = NULLIF(m.in_reply_to, '')
                    AND instr(' ' || lower(p.to_addrs) || ' ', ' ' || lower(m.from_addr) || ' ') > 0
                    AND EXISTS (SELECT 1 FROM location l WHERE l.msg_id = p.id AND (\(sent)))
                ORDER BY m.ts DESC, m.id DESC
                """, arguments: StatementArguments(values)).map { r in
                let flags: String? = r["inbox_flags"]
                let hit = StoredMailHit(id: r["id"], mid: r["mid"], account: r["account"], fromName: r["from_name"] ?? "",
                                        fromAddr: r["from_addr"] ?? "", subject: r["subject"] ?? "", ts: r["ts"], snippet: r["snippet"] ?? "",
                                        unread: flags.map { !$0.contains("\\Seen") } ?? false, pinned: false,
                                        replied: flags?.contains("\\Answered") ?? false, inInbox: flags != nil,
                                        folder: nil, role: nil, labels: "")
                return StoredAssistantTurn(message: hit, replyLine: r["raw_preview"], outbound: r["outbound"],
                                           question: r["question"], askedAt: r["asked_at"])
            }
        }
    }

    /// A message that is still mail: a copy left on the server outside Trash and Junk, and not hidden in Counterphase.
    /// Deleted mail keeps its row here (its id is referred to elsewhere) but is found by nothing that looks for mail.
    /// SQL over a `message m`.
    public static let liveMail = """
        EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND l.role NOT IN ('trash', 'junk'))
        AND NOT EXISTS (SELECT 1 FROM handled h WHERE h.msg_id = m.id AND h.how = '\(hiddenHow)')
        """

    /// Stored messages that match, newest first, leaving out `excluding` (the list already has them), at most `limit`.
    /// Walks the messages newest first and stops at the limit, so a common word costs no more than a rare one. Only
    /// live mail (`liveMail`): deleted, trashed, junk and hidden mail is never a result.
    public func searchStored(_ q: StoredMailQuery, excluding: Set<Int64> = [], limit: Int) throws -> [StoredMailHit] {
        guard limit > 0 else { return [] }
        return try db.read { db in
            var conditions: [String] = ["(" + Self.liveMail + ")"]
            var args: [any DatabaseValueConvertible] = []
            for term in q.terms {
                let like = Self.likeContains(term)
                // Recipients too, so a name finds the mail you sent them (Sent).
                var parts = ["m.subject LIKE ? ESCAPE '\\'", "m.from_name LIKE ? ESCAPE '\\'", "m.from_addr LIKE ? ESCAPE '\\'",
                             "m.snippet LIKE ? ESCAPE '\\'", "m.to_addrs LIKE ? ESCAPE '\\'", "m.cc_addrs LIKE ? ESCAPE '\\'"]
                args += [like, like, like, like, like, like]
                if let fts = Self.ftsPrefixQuery(term) {
                    parts.append("m.id IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?)")
                    args.append(fts)
                }
                conditions.append("(" + parts.joined(separator: " OR ") + ")")
            }
            // Any of these (Ask's search by meaning, 8 December 2026): one walk for every word the question became.
            var any: [String] = []
            for term in q.anyTerms {
                let like = Self.likeContains(term)
                for column in ["m.subject", "m.from_name", "m.from_addr", "m.snippet", "m.to_addrs", "m.cc_addrs"] {
                    any.append("\(column) LIKE ? ESCAPE '\\'")
                    args.append(like)
                }
                if let fts = Self.ftsPrefixQuery(term) {
                    any.append("m.id IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?)")
                    args.append(fts)
                }
            }
            if !any.isEmpty { conditions.append("(" + any.joined(separator: " OR ") + ")") }
            for f in q.from {
                let like = Self.likeContains(f)
                conditions.append("(m.from_name LIKE ? ESCAPE '\\' OR m.from_addr LIKE ? ESCAPE '\\')")
                args += [like, like]
            }
            for recipient in q.to {
                let like = Self.likeContains(recipient)
                conditions.append("(m.to_addrs LIKE ? ESCAPE '\\' OR m.cc_addrs LIKE ? ESCAPE '\\')")
                args += [like, like]
            }
            if q.hasLink {
                conditions.append("""
                    (m.snippet LIKE '%http://%' OR m.snippet LIKE '%https://%' OR m.snippet LIKE '%www.%'
                     OR m.id IN (SELECT msg_id FROM body WHERE text LIKE '%http://%' OR text LIKE '%https://%'))
                    """)
            }
            let inInbox = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND \(Self.inboxFilter))"
            let isSent = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(Self.sentFilter)))"
            if q.sentOnly {
                conditions.append(isSent)
            } else if q.notInInbox {
                conditions.append("NOT " + inInbox)
                conditions.append("NOT " + isSent)
            }
            if let since = q.since { conditions.append("m.ts >= ?"); args.append(since) }
            if q.ownerOnly {
                conditions.append("NOT EXISTS (SELECT 1 FROM mail_attribution a WHERE a.msg_id = m.id AND a.owner = 'agent')")
            }
            if let folder = q.folder?.trimmingCharacters(in: .whitespaces).lowercased(), !folder.isEmpty {
                conditions.append("""
                    EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL
                      AND (lower(l.folder) = ? OR lower(l.folder) LIKE ? ESCAPE '\\' OR lower(l.folder) LIKE ? ESCAPE '\\'
                           OR instr(' ' || lower(l.labels) || ' ', ' ' || ? || ' ') > 0))
                    """)
                let tail = String(Self.likeContains(folder).dropFirst().dropLast())
                args += [folder, "%/" + tail, "%." + tail, folder]
            }
            let whereClause = "WHERE " + conditions.joined(separator: " AND ")
            let cursor = try Row.fetchCursor(db, sql: """
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.to_addrs, m.cc_addrs, m.subject, m.ts, m.snippet,
                       \(inInbox) AS in_inbox, \(isSent) AS is_sent
                FROM message m \(whereClause) ORDER BY m.ts DESC, m.id DESC
                """, arguments: StatementArguments(args))
            var hits: [StoredMailHit] = []
            while let r = try cursor.next() {
                let id: Int64 = r["id"]
                if excluding.contains(id) { continue }
                hits.append(StoredMailHit(id: id, mid: r["mid"] ?? "", account: r["account"] ?? "", fromName: r["from_name"] ?? "",
                                          fromAddr: r["from_addr"] ?? "", toAddrs: r["to_addrs"] ?? "",
                                          subject: r["subject"] ?? "", ts: r["ts"],
                                          snippet: r["snippet"] ?? "", unread: false, pinned: false, replied: false,
                                          inInbox: r["in_inbox"], outbound: r["is_sent"], folder: nil, role: nil, labels: ""))
                hits[hits.count - 1].ccAddrs = r["cc_addrs"] ?? ""
                if hits.count >= limit { break }
            }
            guard !hits.isEmpty else { return hits }
            return try Self.hydratePlaces(hits, in: db)
        }
    }

    /// Returns the indexed conversation root and account for a stored message, or nil if unset.
    public func conversationRoot(msgID: Int64) throws -> (root: String, account: String)? {
        try db.read { db in
            guard let r = try Row.fetchOne(db, sql: "SELECT root, account FROM message WHERE id = ?", arguments: [msgID]) else { return nil }
            let root: String = r["root"] ?? ""
            guard !root.isEmpty else { return nil }
            return (root, r["account"] ?? "")
        }
    }

    /// Every live message (inbound and Sent) sharing `root` on `account`, oldest first.
    public func conversation(root: String, account: String) throws -> [StoredMailHit] {
        guard !root.isEmpty else { return [] }
        return try db.read { db in
            let inInbox = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND \(Self.inboxFilter))"
            let isSent = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(Self.sentFilter)))"
            let rows = try Row.fetchAll(db, sql: """
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.to_addrs, m.subject, m.ts, m.snippet,
                       \(inInbox) AS in_inbox, \(isSent) AS is_sent
                FROM message m
                WHERE m.account = ? AND m.root = ? AND (\(Self.liveMail)) AND NOT \(Self.draftOnly)
                ORDER BY m.ts ASC, m.id ASC
                """, arguments: [account, root])
            let hits = rows.map { r in
                StoredMailHit(id: r["id"], mid: r["mid"] ?? "", account: r["account"] ?? "", fromName: r["from_name"] ?? "",
                              fromAddr: r["from_addr"] ?? "", toAddrs: r["to_addrs"] ?? "",
                              subject: r["subject"] ?? "", ts: r["ts"],
                              snippet: r["snippet"] ?? "", unread: false, pinned: false, replied: false,
                              inInbox: r["in_inbox"], outbound: r["is_sent"], folder: nil, role: nil, labels: "")
            }
            guard !hits.isEmpty else { return hits }
            return try Self.hydratePlaces(hits, in: db)
        }
    }

    /// One stored message by id, with where its live copy is now, or nil if unknown. Used to open archived or non-inbox
    /// mail (e.g. a delivery tracker card) in the reader through the same path as search results.
    public func storedHit(id: Int64) throws -> StoredMailHit? { try storedHit(where: "m.id = ?", [id]) }

    /// The same by Message-ID (an agent's answer names its mail that way); the newest when several accounts hold it.
    public func storedHit(mid: String) throws -> StoredMailHit? {
        mid.isEmpty ? nil : try storedHit(where: "m.mid = ?", [mid])
    }

    private func storedHit(where condition: String, _ arguments: StatementArguments) throws -> StoredMailHit? {
        try db.read { db in
            let inInbox = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND \(Self.inboxFilter))"
            let isSent = "EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(Self.sentFilter)))"
            guard let r = try Row.fetchOne(db, sql: """
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.to_addrs, m.subject, m.ts, m.snippet,
                       \(inInbox) AS in_inbox, \(isSent) AS is_sent
                FROM message m WHERE \(condition) ORDER BY m.ts DESC, m.id DESC LIMIT 1
                """, arguments: arguments) else { return nil }
            let hit = StoredMailHit(id: r["id"], mid: r["mid"] ?? "", account: r["account"] ?? "", fromName: r["from_name"] ?? "",
                                    fromAddr: r["from_addr"] ?? "", toAddrs: r["to_addrs"] ?? "",
                                    subject: r["subject"] ?? "", ts: r["ts"],
                                    snippet: r["snippet"] ?? "", unread: false, pinned: false, replied: false,
                                    inInbox: r["in_inbox"], outbound: r["is_sent"], folder: nil, role: nil, labels: "")
            return try Self.hydratePlaces([hit], in: db).first
        }
    }

    private static func hydratePlaces(_ hits: [StoredMailHit], in db: Database) throws -> [StoredMailHit] {
        // Where each one is now: the shown copy first (the inbox, a shown folder), then the inbox-first order; a copy
        // in Trash or Junk last, so mail with a kept copy is never labelled by its discarded one.
        var place: [Int64: Row] = [:]
        let ids = hits.map(\.id)
        for chunk in stride(from: 0, to: ids.count, by: 500).map({ Array(ids[$0..<min($0 + 500, ids.count)]) }) {
            let marks = Array(repeating: "?", count: chunk.count).joined(separator: ",")
            for r in try Row.fetchAll(db, sql: """
                SELECT l.msg_id, l.folder, l.role, l.flags, l.labels, (\(Self.inboxFilter)) AS shown, \(Self.inboxFirst) AS rank
                FROM location l WHERE l.gone_at IS NULL AND l.msg_id IN (\(marks))
                ORDER BY l.msg_id, shown DESC, (l.role IN ('trash', 'junk')), rank, l.folder
                """, arguments: StatementArguments(chunk)) {
                let id: Int64 = r["msg_id"]
                if place[id] == nil { place[id] = r }
            }
        }
        return hits.map { h in
            guard let r = place[h.id] else { return h }
            var h = h
            let flags = ((r["flags"] as String?) ?? "").split(separator: " ").map(String.init)
            h.unread = !flags.contains("\\Seen"); h.pinned = flags.contains("\\Flagged"); h.replied = flags.contains("\\Answered")
            h.folder = r["folder"]; h.role = (r["role"] as String?).flatMap(FolderRole.init(rawValue:))
            h.labels = r["labels"] ?? ""
            return h
        }
    }
}
