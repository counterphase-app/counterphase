// The Counterphase store: one SQLite file in Application Support. Owner: M2.
// Everything read from mail lives here and nowhere else; full text only while a message is in the inbox.

import CounterphaseCore
import Foundation
import GRDB

/// Thread-safe; share one instance app-wide. On disk it is a WAL `DatabasePool`, so UI reads never wait for sync.
public final class CounterphaseStore: Sendable {
    /// The underlying database, for other Counterphase targets that own their own tables (classification, decision, …).
    public let db: any DatabaseWriter

    /// On-disk store. Creates the folder, owner-only.
    public init(url: URL) throws {
        let folder = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        var config = Configuration()
        config.foreignKeysEnabled = true
        db = try DatabasePool(path: url.path, configuration: config)
        try CounterphaseSchema.migrator.migrate(db)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    /// In-memory store for tests and previews.
    public static func inMemory() throws -> CounterphaseStore {
        var config = Configuration()
        config.foreignKeysEnabled = true
        return try CounterphaseStore(writer: DatabaseQueue(configuration: config))
    }

    private init(writer: any DatabaseWriter) throws {
        db = writer
        try CounterphaseSchema.migrator.migrate(db)
    }

    /// `~/Library/Application Support/Counterphase/counterphase.sqlite`, inside the container when sandboxed (brief
    /// §7.5). A folder from before the rename (`Antiphase/antiphase.sqlite`) is moved into place first (`Brand`).
    public static func defaultURL() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return Brand.supportFolder(in: base).appending(path: Brand.storeFileName)
    }

    // MARK: - Messages and locations

    /// Record fetched messages and their locations in one transaction. Returns how many messages were new.
    /// A message already known by Message-ID gains a location; its snippet is filled in if it had none.
    @discardableResult
    public func record(_ messages: [FetchedMessage], now: Timestamp, replacingOldUIDs: Bool = false) throws -> Int {
        try db.write { db in
            var fresh = 0
            for m in messages {
                let (id, isNew) = try Self.upsert(m.header, fromSent: m.role == .sent || m.labels.contains("\\Sent"), db)
                if isNew { fresh += 1 }
                try db.execute(sql: """
                    INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, ts, first_seen, last_seen, gone_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                    ON CONFLICT(account, folder, uidvalidity, uid) DO UPDATE SET
                      msg_id = excluded.msg_id, role = excluded.role, flags = excluded.flags, labels = excluded.labels,
                      ts = excluded.ts, last_seen = excluded.last_seen, gone_at = NULL
                    """, arguments: [id, m.location.account, m.location.folder, m.role.rawValue, m.location.uidvalidity,
                                     m.location.uid, m.flags.joined(separator: " "), m.labels.joined(separator: " "),
                                     m.header.ts, now, now])
                if replacingOldUIDs {
                    // The account and Message-ID resolved to the original row, so all its local state follows the new UID.
                    try db.execute(sql: """
                        UPDATE location SET gone_at = ?
                        WHERE msg_id = ? AND account = ? AND folder = ?
                          AND uidvalidity NOT IN (0, ?) AND gone_at IS NULL
                        """, arguments: [now, id, m.location.account, m.location.folder, m.location.uidvalidity])
                }
                // Once the real Sent copy syncs, retire any provisional local-sent location (uidvalidity = 0).
                if m.location.uidvalidity != 0, (m.role == .sent || m.labels.contains("\\Sent")) {
                    try db.execute(sql: """
                        UPDATE location SET gone_at = ? WHERE msg_id = ? AND account = ? AND uidvalidity = 0 AND gone_at IS NULL
                        """, arguments: [now, id, m.location.account])
                }
            }
            return fresh
        }
    }

    /// Resolves the canonical conversation root: follows the parent's stored root when `inReplyTo` is known on the
    /// same account, otherwise falls back to `ConversationRoot.compute`.
    static func resolveRoot(account: String, mid: String, inReplyTo: String, refs: String, in db: Database) -> String {
        let cleanParent = inReplyTo.trimmingCharacters(in: CharacterSet(charactersIn: " <>\t\r\n")).lowercased()
        if !cleanParent.isEmpty,
           let parentRoot = try? String.fetchOne(db, sql: "SELECT root FROM message WHERE account = ? AND mid = ? AND root <> '' LIMIT 1",
                                                 arguments: [account, cleanParent]),
           !parentRoot.isEmpty {
            return parentRoot
        }
        return ConversationRoot.compute(mid: mid, inReplyTo: inReplyTo, refs: refs) ?? ""
    }

    private static func upsert(_ h: MessageHeader, fromSent: Bool, _ db: Database) throws -> (Int64, Bool) {
        if let row = try Row.fetchOne(db, sql: "SELECT id, snippet, reply_line, root FROM message WHERE account = ? AND mid = ?",
                                      arguments: [h.account, h.mid]) {
            let id: Int64 = row["id"]
            let snippet: String? = row["snippet"]
            if !h.snippet.isEmpty, (snippet ?? "").isEmpty {
                try db.execute(sql: "UPDATE message SET snippet = ? WHERE id = ?", arguments: [h.snippet, id])
            }
            // The stamp comes only from the account's own Sent copy, so a stranger resending a known Message-ID with the
            // header can't stamp it. Delivery headers are never filled in from a later copy.
            if fromSent, !h.agentStamp.isEmpty {
                try db.execute(sql: "UPDATE message SET agent_stamp = ? WHERE id = ? AND agent_stamp = ''", arguments: [h.agentStamp, id])
            }
            if let line = h.replyLine, (row["reply_line"] as String?) == nil {
                try db.execute(sql: "UPDATE message SET reply_line = ? WHERE id = ?", arguments: [line, id])
            }
            let existingRoot: String = row["root"] ?? ""
            if existingRoot.isEmpty {
                let root = resolveRoot(account: h.account, mid: h.mid, inReplyTo: h.inReplyTo, refs: h.refs, in: db)
                if !root.isEmpty {
                    try db.execute(sql: "UPDATE message SET root = ? WHERE id = ?", arguments: [root, id])
                }
            }
            return (id, false)
        }
        let root = resolveRoot(account: h.account, mid: h.mid, inReplyTo: h.inReplyTo, refs: h.refs, in: db)
        try db.execute(sql: """
            INSERT INTO message(mid, account, ts, hdr_ts, from_name, from_addr, to_addrs, cc_addrs, reply_to, subject, in_reply_to, refs,
              list_unsub, list_id, precedence, auto_submitted, esp, return_path, size, snippet, list_unsub_post, list_unsub_host, list_unsub_url, reply_line, root,
              agent_stamp, delivered_to, original_to, auto_flags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, arguments: [h.mid, h.account, h.ts, h.hdrTs, h.fromName, h.fromAddr, h.toAddrs, h.ccAddrs, h.replyTo, h.subject,
                             h.inReplyTo, h.refs, h.listUnsub, h.listID, h.precedence, h.autoSubmitted, h.esp, h.returnPath,
                             h.size, h.snippet, h.listUnsubPost, h.listUnsubHost, h.listUnsubURL, h.replyLine, root,
                             fromSent ? h.agentStamp : "", h.deliveredTo, h.originalTo, h.autoFlags])
        return (db.lastInsertedRowID, true)
    }

    /// A message by Message-ID (normalised as stored). When `account` is named, prefers that account's copy; otherwise
    /// returns the newest copy.
    public func message(mid: String, account: String? = nil) throws -> (id: Int64, header: MessageHeader)? {
        try db.read { db in
            if let account, let r = try Row.fetchOne(db, sql: "SELECT * FROM message WHERE account = ? AND mid = ?",
                                                     arguments: [account, mid]) {
                return (r["id"], Self.header(r))
            }
            guard let r = try Row.fetchOne(db, sql: "SELECT * FROM message WHERE mid = ? ORDER BY ts DESC, id DESC LIMIT 1",
                                           arguments: [mid]) else { return nil }
            return (r["id"], Self.header(r))
        }
    }

    public func message(id: Int64) throws -> MessageHeader? {
        try db.read { db in
            try Row.fetchOne(db, sql: "SELECT * FROM message WHERE id = ?", arguments: [id]).map(Self.header)
        }
    }

    private static func header(_ r: Row) -> MessageHeader {
        var h = MessageHeader(mid: r["mid"], account: r["account"], ts: r["ts"], hdrTs: r["hdr_ts"], fromName: r["from_name"] ?? "",
                      fromAddr: r["from_addr"] ?? "", toAddrs: r["to_addrs"] ?? "", ccAddrs: r["cc_addrs"] ?? "",
                      replyTo: r["reply_to"] ?? "", subject: r["subject"] ?? "", inReplyTo: r["in_reply_to"] ?? "",
                      refs: r["refs"] ?? "", listUnsub: r["list_unsub"] ?? false, listID: r["list_id"] ?? "",
                      precedence: r["precedence"] ?? "", autoSubmitted: r["auto_submitted"] ?? "", esp: r["esp"] ?? false,
                      returnPath: r["return_path"] ?? "", size: r["size"], snippet: r["snippet"] ?? "",
                      listUnsubPost: r["list_unsub_post"] ?? false, listUnsubHost: r["list_unsub_host"] ?? "",
                      listUnsubURL: r["list_unsub_url"] ?? "", replyLine: r["reply_line"])
        h.agentStamp = r["agent_stamp"] ?? ""
        h.deliveredTo = r["delivered_to"] ?? ""
        h.originalTo = r["original_to"] ?? ""
        h.autoFlags = r["auto_flags"] ?? 0
        return h
    }

    public func messageCount() throws -> Int {
        try db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM message") ?? 0 }
    }

    /// UIDs still present in a folder under this UIDVALIDITY, with the time each message carries.
    public func knownUIDs(account: String, folder: String, uidvalidity: Int64) throws -> [Int64: Timestamp] {
        try db.read { db in
            let rows = try Row.fetchAll(db, sql: """
                SELECT uid, ts FROM location WHERE account = ? AND folder = ? AND uidvalidity = ? AND gone_at IS NULL
                """, arguments: [account, folder, uidvalidity])
            return Dictionary(rows.map { ($0["uid"], $0["ts"] ?? 0) }, uniquingKeysWith: { a, _ in a })
        }
    }

    /// Shared SQL predicate for a Sent location (iCloud/Outlook Sent folder or Gmail All Mail with `\Sent`).
    public static let sentFilter = "l.role = 'sent' OR (l.role = 'all' AND instr(' ' || l.labels || ' ', ' \\Sent ') > 0)"

    /// Retention window for authored Sent message bodies (90 days).
    public static let sentBodyRetentionDays = 90

    /// Whether the folder has real locations from an earlier UID generation to remap.
    public func hasOtherValidities(account: String, folder: String, keeping uidvalidity: Int64) throws -> Bool {
        try db.read { db in
            try Bool.fetchOne(db, sql: """
                SELECT EXISTS (SELECT 1 FROM location
                WHERE account = ? AND folder = ? AND uidvalidity NOT IN (0, ?) AND gone_at IS NULL)
                """, arguments: [account, folder, uidvalidity]) ?? false
        }
    }

    /// A changed UIDVALIDITY invalidates every UID remembered for the folder (skipping provisional local-sent rows).
    @discardableResult
    public func retireOtherValidities(account: String, folder: String, keeping uidvalidity: Int64, now: Timestamp) throws -> Int {
        try db.write { db in
            try db.execute(sql: """
                UPDATE location SET gone_at = ? WHERE account = ? AND folder = ? AND uidvalidity <> ? AND uidvalidity <> 0 AND gone_at IS NULL
                """, arguments: [now, account, folder, uidvalidity])
            return db.changesCount
        }
    }

    /// Messages that left a folder (archived, moved or deleted elsewhere). Provisional local-sent rows (uidvalidity 0) are untouched.
    @discardableResult
    public func markGone(account: String, folder: String, uidvalidity: Int64, uids: some Collection<Int64>, now: Timestamp) throws -> Int {
        guard !uids.isEmpty, uidvalidity != 0 else { return 0 }
        return try db.write { db in
            var n = 0
            for uid in uids {
                try db.execute(sql: """
                    UPDATE location SET gone_at = ? WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ? AND gone_at IS NULL
                    """, arguments: [now, account, folder, uidvalidity, uid])
                n += db.changesCount
            }
            return n
        }
    }

    /// Refresh flags (read, flagged, answered elsewhere). Returns how many locations changed.
    @discardableResult
    public func updateFlags(account: String, folder: String, uidvalidity: Int64, _ flags: [Int64: [String]], now: Timestamp) throws -> Int {
        guard !flags.isEmpty else { return 0 }
        return try db.write { db in
            var n = 0
            for (uid, values) in flags {
                let joined = values.joined(separator: " ")
                try db.execute(sql: """
                    UPDATE location SET flags = ?, last_seen = ?
                    WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ? AND flags <> ?
                    """, arguments: [joined, now, account, folder, uidvalidity, uid, joined])
                n += db.changesCount
            }
            return n
        }
    }

    /// Refresh flags and Gmail labels together (All Mail, where the labels say where a message is filed). Returns how
    /// many locations changed.
    @discardableResult
    public func updateFlags(account: String, folder: String, uidvalidity: Int64, _ flags: [Int64: [String]], labels: [Int64: [String]],
                            now: Timestamp) throws -> Int {
        guard !flags.isEmpty || !labels.isEmpty else { return 0 }
        return try db.write { db in
            var n = 0
            for uid in Set(flags.keys).union(labels.keys) {
                let f = flags[uid].map { $0.joined(separator: " ") }
                let l = labels[uid].map { $0.joined(separator: " ") }
                try db.execute(sql: """
                    UPDATE location SET flags = COALESCE(?, flags), labels = COALESCE(?, labels), last_seen = ?
                    WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ?
                      AND (flags <> COALESCE(?, flags) OR labels <> COALESCE(?, labels))
                    """, arguments: [f, l, now, account, folder, uidvalidity, uid, f, l])
                n += db.changesCount
            }
            return n
        }
    }

    /// Every live location in a folder leaves (the folder is no longer read, e.g. Gmail's INBOX once All Mail and its
    /// labels say what is in the inbox). Returns how many locations retired.
    @discardableResult
    public func retireFolder(account: String, folder: String, now: Timestamp) throws -> Int {
        try db.write { db in
            try db.execute(sql: "UPDATE location SET gone_at = ? WHERE account = ? AND folder = ? AND gone_at IS NULL",
                           arguments: [now, account, folder])
            return db.changesCount
        }
    }

    /// Mail held for accounts that are no longer set up leaves every screen (5 December 2026): each live copy recorded
    /// for an account outside `configured` is retired, and that account's shown folders are forgotten. Removing an
    /// account used to leave its mail in Mail, the Brief, Spending, Search, Agents and Newsletters, because everything
    /// that looks for mail asks for a live copy (`gone_at IS NULL`) and these still had one. Nothing is sent to a
    /// server: only this Mac's record of where the copies were changes. Adding the account again reads its mail
    /// afresh (`record` brings a retired copy back). Returns how many copies were retired; writes nothing when there
    /// are none.
    @discardableResult
    public func retireMail(exceptAccounts configured: Set<String>, now: Timestamp = Int(Date().timeIntervalSince1970)) throws -> Int {
        let strangers = try db.read { db in
            try String.fetchAll(db, sql: """
                SELECT DISTINCT account FROM location WHERE gone_at IS NULL
                UNION SELECT DISTINCT account FROM feed_folder
                """).filter { !configured.contains($0) }
        }
        guard !strangers.isEmpty else { return 0 }
        return try db.write { db in
            var n = 0
            for account in strangers {
                try db.execute(sql: "UPDATE location SET gone_at = ? WHERE account = ? AND gone_at IS NULL", arguments: [now, account])
                n += db.changesCount
                try db.execute(sql: "DELETE FROM feed_folder WHERE account = ?", arguments: [account])
            }
            return n
        }
    }

    /// Flags of one location, or nil when unknown.
    public func flags(at key: LocationKey) throws -> [String]? {
        try db.read { db in
            try String.fetchOne(db, sql: """
                SELECT flags FROM location WHERE account = ? AND folder = ? AND uidvalidity = ? AND uid = ?
                """, arguments: [key.account, key.folder, key.uidvalidity, key.uid])
        }.map { $0.split(separator: " ").map(String.init) }
    }

    // MARK: - Inbox

    /// Live copies that show in the feed: the inbox (iCloud or Gmail INBOX, Gmail All Mail with the Inbox label), and
    /// since 3 December 2026 the account's shown filed folders (`feed_folder`), as folders or, on Gmail, as labels on
    /// All Mail. Done folders never show, whatever `feed_folder` holds. Gmail mail you sent, and drafts, never show.
    static let inboxFilter = """
        l.gone_at IS NULL AND (l.role = 'inbox'
          OR (l.role = 'all' AND (' ' || l.labels || ' ') LIKE '% \\Inbox %')
          OR (l.role NOT IN ('inbox', 'all', 'archive', 'sent', 'drafts', 'junk', 'trash')
              AND EXISTS (SELECT 1 FROM feed_folder f WHERE f.account = l.account AND f.folder = l.folder))
          OR (l.role = 'all' AND (' ' || l.labels || ' ') NOT LIKE '% \\Sent %' AND (' ' || l.labels || ' ') NOT LIKE '% \\Draft %'
              AND EXISTS (SELECT 1 FROM feed_folder f WHERE f.account = l.account
                          AND instr(' ' || l.labels || ' ', ' ' || f.folder || ' ') > 0)))
        """

    /// 0 for a copy in the inbox itself, 1 for a filed copy: the inbox copy wins when a message is in both.
    static let inboxFirst = """
        CASE WHEN l.role = 'inbox' OR (l.role = 'all' AND (' ' || l.labels || ' ') LIKE '% \\Inbox %') THEN 0 ELSE 1 END
        """

    /// msg_id → where the message shows from now: the inbox (iCloud or Gmail INBOX, or Gmail All Mail with the Inbox
    /// label), else a shown filed folder. One location per message (the same Message-ID is one message): the inbox copy
    /// first, then the first filed folder. Between equal places, the copy in the account whose header is stored wins, so
    /// its body is the one read and actions reach that account (5 December 2026).
    public func inboxLocations() throws -> [Int64: InboxLocation] {
        try db.read { db in
            let shown = try Self.feedFolders(db)
            var out: [Int64: InboxLocation] = [:]
            for r in try Row.fetchAll(db, sql: """
                SELECT l.msg_id, l.account, l.folder, l.uidvalidity, l.uid, l.role, l.flags, l.labels, \(Self.inboxFirst) AS filed
                FROM location l JOIN message m ON m.id = l.msg_id
                WHERE \(Self.inboxFilter) ORDER BY filed, (l.account <> m.account), l.account, l.folder, l.uid
                """) {
                let id: Int64 = r["msg_id"]
                guard out[id] == nil else { continue }
                let role = FolderRole(rawValue: r["role"]) ?? .inbox
                let account: String = r["account"], folder: String = r["folder"]
                var filedIn: String?
                if (r["filed"] as Int) == 1 {
                    if role == .all {
                        let labels = " " + ((r["labels"] as String?) ?? "") + " "
                        filedIn = (shown[account] ?? []).sorted().first { labels.contains(" " + $0 + " ") }
                    } else {
                        filedIn = folder
                    }
                }
                out[id] = InboxLocation(msgID: id, location: LocationKey(account: account, folder: folder,
                                                                         uidvalidity: r["uidvalidity"], uid: r["uid"]),
                                        role: role, flags: (r["flags"] as String? ?? "").split(separator: " ").map(String.init),
                                        filedIn: filedIn)
            }
            return out
        }
    }

    // MARK: - Shown folders

    /// account → the filed folders (or Gmail labels) whose mail shows in the feed.
    public func feedFolders() throws -> [String: Set<String>] {
        try db.read(Self.feedFolders)
    }

    static func feedFolders(_ db: Database) throws -> [String: Set<String>] {
        var out: [String: Set<String>] = [:]
        for r in try Row.fetchAll(db, sql: "SELECT account, folder FROM feed_folder") {
            out[r["account"], default: []].insert(r["folder"])
        }
        return out
    }

    /// Replaces one account's shown folders. Unchanged sets write nothing, so the feed's observers stay quiet.
    public func setFeedFolders(account: String, _ folders: Set<String>) throws {
        try db.write { db in
            let have = Set(try String.fetchAll(db, sql: "SELECT folder FROM feed_folder WHERE account = ?", arguments: [account]))
            guard have != folders else { return }
            try db.execute(sql: "DELETE FROM feed_folder WHERE account = ?", arguments: [account])
            for f in folders.sorted() {
                try db.execute(sql: "INSERT INTO feed_folder(account, folder) VALUES (?, ?)", arguments: [account, f])
            }
        }
    }

    /// The inbox, newest first, one row per message.
    public func inboxRows() throws -> [InboxRow] {
        try db.read(Self.inboxRows)
    }

    /// The inbox, emitted now and after every change that affects it (sync, flag refresh, a message leaving).
    public func observeInbox() -> AsyncThrowingStream<[InboxRow], any Error> {
        let values = ValueObservation.tracking(Self.inboxRows).removeDuplicates().values(in: db)
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await rows in values { continuation.yield(rows) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private static func inboxRows(_ db: Database) throws -> [InboxRow] {
        var seen = Set<Int64>()
        return try Row.fetchAll(db, sql: """
            SELECT m.id, m.mid, m.account, l.folder, m.from_name, m.from_addr, m.subject, m.ts, m.snippet, l.flags,
                   (b.msg_id IS NOT NULL) AS has_body
            FROM location l JOIN message m ON m.id = l.msg_id LEFT JOIN body b ON b.msg_id = m.id
            WHERE \(inboxFilter) ORDER BY m.ts DESC, m.id DESC, \(inboxFirst)
            """).compactMap { r in
            let id: Int64 = r["id"]
            guard seen.insert(id).inserted else { return nil }
            let flags = (r["flags"] as String? ?? "").split(separator: " ").map(String.init)
            return InboxRow(id: id, mid: r["mid"], account: r["account"], folder: r["folder"], fromName: r["from_name"] ?? "",
                            fromAddr: r["from_addr"] ?? "", subject: r["subject"] ?? "", ts: r["ts"], snippet: r["snippet"] ?? "",
                            unread: !flags.contains("\\Seen"), pinned: flags.contains("\\Flagged"),
                            replied: flags.contains("\\Answered"), hasBody: r["has_body"])
        }
    }

    /// A live copy in the account that supplied the indexed message.
    public func readingLocation(messageID: Int64, account: String) throws -> LocationKey? {
        try db.read { db in
            try Row.fetchOne(db, sql: """
                SELECT folder, uidvalidity, uid FROM location
                WHERE msg_id = ? AND account = ? AND gone_at IS NULL
                ORDER BY CASE role WHEN 'inbox' THEN 0 WHEN 'all' THEN 1 ELSE 2 END, last_seen DESC, folder
                LIMIT 1
                """, arguments: [messageID, account]).map { row in
                LocationKey(account: account, folder: row["folder"], uidvalidity: row["uidvalidity"], uid: row["uid"])
            }
        }
    }

    // MARK: - Bodies

    public func bodyIDs() throws -> Set<Int64> {
        try db.read { Set(try Int64.fetchAll($0, sql: "SELECT msg_id FROM body")) }
    }

    public func saveBody(_ b: StoredBody) throws {
        let attachments = String(decoding: try JSONEncoder().encode(b.attachments), as: UTF8.self)
        try db.write { db in
            try db.execute(sql: """
                INSERT OR REPLACE INTO body(msg_id, raw, text, kind, rich, attachments, truncated, fetched, account)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, arguments: [b.msgID, b.raw, b.text, b.kind, b.rich, attachments, b.truncated, b.fetched, b.account])
        }
    }

    public func bodyText(msgID: Int64) throws -> String? {
        try db.read { try String.fetchOne($0, sql: "SELECT text FROM body WHERE msg_id = ?", arguments: [msgID]) }
    }

    public func body(msgID: Int64) throws -> StoredBody? {
        try db.read { db in
            guard let r = try Row.fetchOne(db, sql: "SELECT * FROM body WHERE msg_id = ?", arguments: [msgID]) else { return nil }
            let attachments = (r["attachments"] as String?).flatMap { try? JSONDecoder().decode([String].self, from: Data($0.utf8)) }
            return StoredBody(msgID: msgID, raw: r["raw"] ?? Data(), text: r["text"] ?? "", kind: r["kind"] ?? "", rich: r["rich"],
                              attachments: attachments ?? [], truncated: r["truncated"], fetched: r["fetched"], account: r["account"])
        }
    }

    /// Where a reply to this message comes from (5 December 2026). One Message-ID can sit in two connected accounts, and
    /// the store keeps the first copy's header. So the reply is sent from the account whose copy supplied that header,
    /// its recipients come from that header, and it quotes only text read from that same copy: the stored body when it
    /// was read there (or, from before bodies named their account, when no other account holds the message), else the
    /// header's own snippet. `location` is that account's live shown copy, for \Answered; nil when it has none.
    public func replySource(msgID: Int64) throws -> ReplySource? {
        guard let header = try message(id: msgID) else { return nil }
        let pick = try inboxLocations()[msgID]
        let location = pick?.location.account == header.account ? pick?.location : nil
        let others = try db.read { db in
            try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM location WHERE msg_id = ? AND account <> ? AND gone_at IS NULL",
                             arguments: [msgID, header.account]) ?? 0
        }
        let body = try body(msgID: msgID)
        let ownCopy = body.map { $0.account == header.account || ($0.account == nil && others == 0) } ?? false
        let text = ownCopy ? body?.text : nil
        return ReplySource(header: header, account: header.account, location: location,
                           quoteText: (text?.isEmpty == false ? text : nil) ?? header.snippet)
    }

    /// Drop full text of messages no longer in any inbox. Returns how many bodies were removed. A mail on the Reading
    /// list keeps its body while it is saved there (the owner asked to read it later), then goes like any other.
    /// A newsletter's links are kept first (`newsletter_link`), so Feeds still knows what it covered.
    /// Recent delivery and receipt mail keeps its body while within `Trackers.windowDays` so archived parcels retain
    /// their tracking link, ParcelDelivery markup, ETA and order numbers.
    @discardableResult
    public func pruneBodies(now: Timestamp = Int(Date().timeIntervalSince1970)) throws -> Int {
        let trackerCutoff = now - Trackers.windowDays * 86_400
        let sentCutoff = now - Self.sentBodyRetentionDays * 86_400
        return try db.write { db in
            try Self.noteNewsletterLinks(db)       // what is read from the text is kept before the text goes
            let prunable = """
                msg_id NOT IN (SELECT l.msg_id FROM location l WHERE \(Self.inboxFilter))
                  AND msg_id NOT IN (SELECT mail_id FROM saved_item WHERE status = 'saved' AND mail_id IS NOT NULL)
                  AND msg_id NOT IN (
                      SELECT d.msg_id FROM decision d JOIN message m ON m.id = d.msg_id
                      WHERE d.category IN ('delivery', 'receipt') AND m.ts >= ?
                  )
                  AND msg_id NOT IN (
                      SELECT l.msg_id FROM location l JOIN message m ON m.id = l.msg_id
                      WHERE l.gone_at IS NULL AND (\(Self.sentFilter)) AND m.ts >= ?
                  )
                """
            // Older saves could hold only the preview. Keep any fuller Done text before its cache entry goes.
            let snapshots = try Row.fetchAll(db, sql: """
                SELECT s.id, b.text FROM saved_item s JOIN body b ON b.msg_id = s.mail_id
                WHERE s.status = 'done' AND length(b.text) > length(s.text) AND \(prunable)
                """, arguments: [trackerCutoff, sentCutoff])
            for row in snapshots {
                let text: String = row["text"]
                guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                try db.execute(sql: "UPDATE saved_item SET text = ?, minutes = ? WHERE id = ?",
                               arguments: [String(text.prefix(ReadingListCopy.maxSnapshotText)),
                                           ReadingListCopy.readingMinutes(text), row["id"] as Int64])
            }
            try db.execute(sql: "DELETE FROM body WHERE \(prunable)", arguments: [trackerCutoff, sentCutoff])
            return db.changesCount
        }
    }

    /// Recent (within `Trackers.windowDays`) delivery and receipt messages in this folder that have no body yet,
    /// newest first, bounded by `limit`. Used so archived order mail gets its full body (tracking link, markup, ETA).
    public func trackerBodyCandidates(account: String, folder: String, uidvalidity: Int64, now: Timestamp,
                                      limit: Int) throws -> [(uid: Int64, msgID: Int64)] {
        guard limit > 0 else { return [] }
        let cutoff = now - Trackers.windowDays * 86_400
        return try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT l.uid, l.msg_id
                FROM location l
                JOIN message m ON m.id = l.msg_id
                JOIN decision d ON d.msg_id = m.id
                LEFT JOIN body b ON b.msg_id = m.id
                WHERE l.account = ? AND l.folder = ? AND l.uidvalidity = ? AND l.gone_at IS NULL
                  AND d.category IN ('delivery', 'receipt')
                  AND m.ts >= ?
                  AND b.msg_id IS NULL
                ORDER BY m.ts DESC, l.uid DESC
                LIMIT ?
                """, arguments: [account, folder, uidvalidity, cutoff, limit]).map { ($0["uid"], $0["msg_id"]) }
        }
    }

    // MARK: - Handled

    /// Marks a mail handled on this Mac (a reply was sent). The screens treat it as replied from now on, whatever the
    /// next sync reads, until the server's \Answered confirms it.
    public func markHandled(msgID: Int64, how: String = "replied", at: Timestamp = Int(Date().timeIntervalSince1970)) throws {
        try db.write { db in
            try db.execute(sql: "INSERT OR REPLACE INTO handled(msg_id, how, at) VALUES (?, ?, ?)", arguments: [msgID, how, at])
        }
    }

    public func unmarkHandled(msgID: Int64) throws {
        try db.write { try $0.execute(sql: "DELETE FROM handled WHERE msg_id = ?", arguments: [msgID]) }
    }

    /// Every mail marked handled (replied) here. Mail hidden in Counterphase is not handled.
    public func handledIDs() throws -> Set<Int64> {
        try db.read { Set(try Int64.fetchAll($0, sql: "SELECT msg_id FROM handled WHERE how <> ?", arguments: [Self.hiddenHow])) }
    }

    // MARK: - Hidden in Counterphase

    /// `handled.how` for mail hidden in Counterphase (Held back's Hide, 2 December 2026): it leaves every screen here;
    /// the mailbox is not touched.
    public static let hiddenHow = "hidden"

    /// A row of `handled`, kept so a hide can be taken back exactly.
    public struct HandledMark: Equatable, Sendable {
        public var msgID: Int64
        public var how: String
        public var at: Timestamp
        public init(msgID: Int64, how: String, at: Timestamp) { self.msgID = msgID; self.how = how; self.at = at }
    }

    /// Hides these mails in Counterphase. Returns the marks it replaced (a reply sent from here), so `unhide` can put
    /// them back.
    @discardableResult
    public func hide(msgIDs: [Int64], at: Timestamp = Int(Date().timeIntervalSince1970)) throws -> [HandledMark] {
        guard !msgIDs.isEmpty else { return [] }
        return try db.write { db in
            var replaced: [HandledMark] = []
            for id in msgIDs {
                if let r = try Row.fetchOne(db, sql: "SELECT how, at FROM handled WHERE msg_id = ?", arguments: [id]),
                   (r["how"] as String) != Self.hiddenHow {
                    replaced.append(HandledMark(msgID: id, how: r["how"], at: r["at"]))
                }
                try db.execute(sql: "INSERT OR REPLACE INTO handled(msg_id, how, at) VALUES (?, ?, ?)", arguments: [id, Self.hiddenHow, at])
            }
            return replaced
        }
    }

    /// Takes a hide back: these mails show again, and the marks the hide replaced are restored.
    public func unhide(msgIDs: [Int64], restoring previous: [HandledMark] = []) throws {
        try db.write { db in
            for id in msgIDs {
                try db.execute(sql: "DELETE FROM handled WHERE msg_id = ? AND how = ?", arguments: [id, Self.hiddenHow])
            }
            for m in previous {
                try db.execute(sql: "INSERT OR REPLACE INTO handled(msg_id, how, at) VALUES (?, ?, ?)", arguments: [m.msgID, m.how, m.at])
            }
        }
    }

    /// Every mail hidden in Counterphase.
    public func hiddenIDs() throws -> Set<Int64> {
        try db.read { Set(try Int64.fetchAll($0, sql: "SELECT msg_id FROM handled WHERE how = ?", arguments: [Self.hiddenHow])) }
    }

    // MARK: - Feedback

    /// Append a feedback event. The payload is any JSON-encodable value (an object by convention).
    @discardableResult
    public func appendFeedback(kind: String, msgID: Int64? = nil, sender: String? = nil, payload: some Encodable & Sendable,
                               now: Timestamp = Int(Date().timeIntervalSince1970)) throws -> Int64 {
        let json = String(decoding: try JSONEncoder.sorted.encode(payload), as: UTF8.self)
        return try appendFeedback(kind: kind, msgID: msgID, sender: sender, json: json, now: now)
    }

    @discardableResult
    public func appendFeedback(kind: String, msgID: Int64? = nil, sender: String? = nil, json: String = "{}",
                               now: Timestamp = Int(Date().timeIntervalSince1970)) throws -> Int64 {
        try db.write { db in
            try db.execute(sql: "INSERT INTO feedback(ts, kind, msg_id, sender, payload) VALUES (?, ?, ?, ?, ?)",
                           arguments: [now, kind, msgID, sender, json])
            return db.lastInsertedRowID
        }
    }

    /// Feedback events in order, optionally of one kind or for one message.
    public func feedback(kind: String? = nil, msgID: Int64? = nil) throws -> [FeedbackEvent] {
        try db.read { db in
            var sql = "SELECT * FROM feedback WHERE 1"
            var args: StatementArguments = []
            if let kind { sql += " AND kind = ?"; args += [kind] }
            if let msgID { sql += " AND msg_id = ?"; args += [msgID] }
            return try Row.fetchAll(db, sql: sql + " ORDER BY id", arguments: args).map {
                FeedbackEvent(id: $0["id"], ts: $0["ts"], kind: $0["kind"], msgID: $0["msg_id"], sender: $0["sender"], payload: $0["payload"])
            }
        }
    }

    // MARK: - Settings and meta

    public func setting(_ key: String) throws -> String? {
        try db.read { try String.fetchOne($0, sql: "SELECT value FROM setting WHERE key = ?", arguments: [key]) }
    }

    /// Set a setting; nil removes it.
    public func setSetting(_ key: String, _ value: String?) throws {
        try db.write { db in
            if let value {
                try db.execute(sql: "INSERT INTO setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                               arguments: [key, value])
            } else {
                try db.execute(sql: "DELETE FROM setting WHERE key = ?", arguments: [key])
            }
        }
    }

    public func setting<T: Decodable>(_ key: String, as type: T.Type) throws -> T? {
        try setting(key).map { try JSONDecoder().decode(T.self, from: Data($0.utf8)) }
    }

    public func setSetting(_ key: String, json value: some Encodable) throws {
        try setSetting(key, String(decoding: try JSONEncoder.sorted.encode(value), as: UTF8.self))
    }

    /// Internal bookkeeping (sync cursors and the like), JSON values.
    public func meta<T: Decodable>(_ key: String, as type: T.Type) throws -> T? {
        try db.read { try String.fetchOne($0, sql: "SELECT value FROM meta WHERE key = ?", arguments: [key]) }
            .map { try JSONDecoder().decode(T.self, from: Data($0.utf8)) }
    }

    public func setMeta(_ key: String, _ value: some Encodable) throws {
        let json = String(decoding: try JSONEncoder.sorted.encode(value), as: UTF8.self)
        try db.write { db in
            try db.execute(sql: "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                           arguments: [key, json])
        }
    }

    // MARK: - Sync runs

    public func recordSyncRun(_ r: SyncRun) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO sync_run(ts, account, folder, first_pull, in_window, new_messages, flag_updates, gone, bodies,
                  unread_before, unread_after, unread_lost, fault, error, skipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, arguments: [r.ts, r.account, r.folder, r.firstPull, r.inWindow, r.newMessages, r.flagUpdates, r.gone, r.bodies,
                                 r.unreadBefore, r.unreadAfter, r.unreadLost, r.fault, r.error, r.skipped])
        }
    }

    /// The most recent sync runs, newest first.
    public func syncRuns(limit: Int = 50) throws -> [SyncRun] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM sync_run ORDER BY id DESC LIMIT ?", arguments: [limit]).map {
                SyncRun(ts: $0["ts"], account: $0["account"], folder: $0["folder"], firstPull: $0["first_pull"], inWindow: $0["in_window"],
                        newMessages: $0["new_messages"], flagUpdates: $0["flag_updates"], gone: $0["gone"], bodies: $0["bodies"],
                        unreadBefore: $0["unread_before"], unreadAfter: $0["unread_after"], unreadLost: $0["unread_lost"],
                        fault: $0["fault"], error: $0["error"], skipped: $0["skipped"] ?? false)
            }
        }
    }
}

extension JSONEncoder {
    static var sorted: JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return e
    }
}
