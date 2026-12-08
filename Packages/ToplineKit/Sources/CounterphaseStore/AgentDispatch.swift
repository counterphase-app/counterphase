// Agent dispatch, send-only (migration "r5-agent-dispatch"): one row per request sent to a personal agent. The row is
// written before any network call and holds the exact body bytes, so a retry replays identical bytes under the same
// Idempotency-Key (the row id). No token is ever stored here; replies are kept only as sanitised plain text.

import Foundation
import GRDB

/// Where a request stands. Only `queued` rows are sent without a click.
public enum DispatchStatus: String, Codable, Sendable, CaseIterable {
    /// Saved; sent automatically while its 15-minute window is open.
    case queued
    /// Never sent and its window has passed (the Mac was asleep or offline): sending needs a click.
    case held
    /// The agent acknowledged it (a run id came back).
    case sent
    /// The agent refused it (key, address, request), or it was cancelled.
    case failed
    /// It may have reached the agent but no acknowledgement came back, and the automatic window has passed. A click
    /// replays the identical bytes within 24 hours of the first attempt; after that only the agent can say.
    case check
}

public struct DispatchSend: Sendable, Hashable, Identifiable {
    /// Also the Idempotency-Key.
    public var id: String
    /// The connection id ("hermes").
    public var agent: String
    /// "https://hermes.example.ts.net": where it goes, shown in the log.
    public var origin: String
    /// The connection's full normalised base URL (scheme, host, port and path) when the request was written
    /// (migration "r8-dispatch-endpoint"). The request goes only there; nil on rows from before, which bound the origin
    /// alone and are held for the owner's confirmation.
    public var endpoint: String?
    /// The first line of the prompt, short.
    public var title: String
    /// The handed-over item's key, when an item went with it.
    public var item: String?
    /// The exact request body.
    public var body: Data
    public var status: DispatchStatus
    public var created: Date
    /// Start of the automatic-send window: creation, or the click that asked to send it later.
    public var windowStart: Date
    /// The first attempt that may have reached the agent (a reply, or a failure after the request left).
    public var firstSent: Date?
    public var lastAttempt: Date?
    /// An attempt had started and its outcome was not recorded (the app quit mid-request).
    public var inFlight: Bool
    public var attempts: Int
    public var nextAt: Date
    public var runID: String?
    /// The agent's own run status from the last check ("completed", "failed", …).
    public var runStatus: String?
    /// The run's final text, sanitised to plain text.
    public var reply: String?
    /// The last problem, in plain words. Never contains a token.
    public var error: String?
    public var checked: Date?

    public init(id: String, agent: String, origin: String, endpoint: String? = nil, title: String, item: String? = nil, body: Data,
                status: DispatchStatus = .queued,
                created: Date, windowStart: Date? = nil, firstSent: Date? = nil, lastAttempt: Date? = nil, inFlight: Bool = false,
                attempts: Int = 0, nextAt: Date? = nil, runID: String? = nil, runStatus: String? = nil, reply: String? = nil,
                error: String? = nil, checked: Date? = nil) {
        self.id = id; self.agent = agent; self.origin = origin; self.endpoint = endpoint; self.title = title; self.item = item; self.body = body
        self.status = status; self.created = created; self.windowStart = windowStart ?? created; self.firstSent = firstSent
        self.lastAttempt = lastAttempt; self.inFlight = inFlight; self.attempts = attempts; self.nextAt = nextAt ?? created
        self.runID = runID; self.runStatus = runStatus; self.reply = reply; self.error = error; self.checked = checked
    }
}

extension CounterphaseStore {
    /// Metadata columns only: `body` (up to 1 MB) is excluded from list, conversation and polling reads and loaded only
    /// when a request is actually sent (`dispatchBody`).
    private static let metadataColumns = """
        id, agent, origin, title, item, status, created, window_start, first_sent, last_attempt,
        in_flight, attempts, next_at, run_id, run_status, reply, error, checked, endpoint
        """

    /// Saves a new request. Fails if the id exists (ids are fresh UUIDs).
    public func insertDispatch(_ s: DispatchSend) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO dispatch_send(id, agent, origin, title, item, body, status, created, window_start, first_sent, last_attempt,
                  in_flight, attempts, next_at, run_id, run_status, reply, error, checked, endpoint)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, arguments: StatementArguments(Self.dispatchValues(s)))
        }
    }

    /// Replaces the metadata fields of an existing request, and also replaces `body` when `s.body` is non-empty.
    /// Metadata-loaded rows carry an empty `body`, so they never wipe a queued request's stored payload.
    public func updateDispatch(_ s: DispatchSend) throws {
        if s.body.isEmpty {
            try updateDispatchMetadata(s, clearBody: false)
            return
        }
        try db.write { db in
            var args = Array(Self.dispatchValues(s).dropFirst())
            args.append(s.id)
            try db.execute(sql: """
                UPDATE dispatch_send SET agent = ?, origin = ?, title = ?, item = ?, body = ?, status = ?, created = ?, window_start = ?,
                  first_sent = ?, last_attempt = ?, in_flight = ?, attempts = ?, next_at = ?, run_id = ?, run_status = ?, reply = ?,
                  error = ?, checked = ?, endpoint = ? WHERE id = ?
                """, arguments: StatementArguments(args))
        }
    }

    /// Replaces metadata columns only, leaving `body` untouched unless `clearBody` is true (in which case `body` is
    /// emptied in the same write, e.g. immediately once a request is sent).
    public func updateDispatchMetadata(_ s: DispatchSend, clearBody: Bool = false) throws {
        try db.write { db in
            var args = Self.dispatchMetadataValues(s)
            args.append(s.id)
            let bodyClause = clearBody ? ", body = X''" : ""
            try db.execute(sql: """
                UPDATE dispatch_send SET agent = ?, origin = ?, title = ?, item = ?, status = ?, created = ?, window_start = ?,
                  first_sent = ?, last_attempt = ?, in_flight = ?, attempts = ?, next_at = ?, run_id = ?, run_status = ?, reply = ?,
                  error = ?, checked = ?, endpoint = ?\(bodyClause) WHERE id = ?
                """, arguments: StatementArguments(args))
        }
    }

    /// The step before a request leaves: writes `s` (its in-flight mark and attempt count) only if the stored row is
    /// still queued, not in flight and bound to `s.endpoint`. False when the row changed under us (another attempt took
    /// it, it was removed or re-bound); then nothing may be sent. Throws when the write fails, so nothing is sent either.
    /// Metadata only: preserves the stored `body` bytes.
    public func beginDispatchAttempt(_ s: DispatchSend) throws -> Bool {
        try db.write { db in
            var args = Self.dispatchMetadataValues(s)
            args.append(s.id)
            args.append(DispatchStatus.queued.rawValue)
            args.append(s.endpoint)
            try db.execute(sql: """
                UPDATE dispatch_send SET agent = ?, origin = ?, title = ?, item = ?, status = ?, created = ?, window_start = ?,
                  first_sent = ?, last_attempt = ?, in_flight = ?, attempts = ?, next_at = ?, run_id = ?, run_status = ?, reply = ?,
                  error = ?, checked = ?, endpoint = ? WHERE id = ? AND status = ? AND in_flight = 0 AND endpoint IS ?
                """, arguments: StatementArguments(args))
            return db.changesCount == 1
        }
    }

    /// Loads one request's metadata (never `body`; call `dispatchBody(_:)` only when sending).
    public func dispatchSend(_ id: String) throws -> DispatchSend? {
        try db.read {
            try Row.fetchOne($0, sql: "SELECT \(Self.metadataColumns) FROM dispatch_send WHERE id = ?", arguments: [id]).map(Self.dispatchMetadataRow)
        }
    }

    /// Loads the stored request body bytes for one row. Call only when sending (or editing an unsent request).
    public func dispatchBody(_ id: String) throws -> Data? {
        try db.read { try Data.fetchOne($0, sql: "SELECT body FROM dispatch_send WHERE id = ?", arguments: [id]) }
    }

    /// True when at least one dispatch row carried an item (used by the Hand to agent opt-in migration).
    public func hasDispatchWithItem() throws -> Bool {
        try db.read { try Int.fetchOne($0, sql: "SELECT 1 FROM dispatch_send WHERE item IS NOT NULL LIMIT 1") != nil }
    }

    /// Newest first, metadata columns only (`body` is empty).
    public func dispatchSends(limit: Int = 50) throws -> [DispatchSend] {
        try db.read {
            try Row.fetchAll($0, sql: "SELECT \(Self.metadataColumns) FROM dispatch_send ORDER BY created DESC, rowid DESC LIMIT ?", arguments: [limit])
                .map(Self.dispatchMetadataRow)
        }
    }

    /// Each agent's latest exchanges, with one extra row to detect another page, metadata columns only. Setup uses the
    /// same outbox, but its control messages do not belong in the conversation.
    public func dispatchConversations(excludingTitle: String, pageSize: Int, limits: [String: Int]) throws -> [String: [DispatchSend]] {
        try db.read { db in
            let agents = try String.fetchAll(db, sql: "SELECT DISTINCT agent FROM dispatch_send")
            var conversations: [String: [DispatchSend]] = [:]
            for agent in agents {
                let rows = try Row.fetchAll(db, sql: """
                    SELECT \(Self.metadataColumns) FROM dispatch_send WHERE agent = ? AND title <> ?
                    ORDER BY CASE WHEN status = 'sent' AND reply <> ''
                        THEN COALESCE(checked, last_attempt, created) ELSE created END DESC, rowid DESC
                    LIMIT ?
                    """, arguments: [agent, excludingTitle, (limits[agent] ?? pageSize) + 1])
                conversations[agent] = rows.map(Self.dispatchMetadataRow)
            }
            return conversations
        }
    }

    /// Requests in a state that the engine may act on without a click (queued), oldest first, metadata columns only.
    public func dispatchQueued() throws -> [DispatchSend] {
        try db.read {
            try Row.fetchAll($0, sql: "SELECT \(Self.metadataColumns) FROM dispatch_send WHERE status = ? ORDER BY created",
                             arguments: [DispatchStatus.queued.rawValue])
                .map(Self.dispatchMetadataRow)
        }
    }

    /// Clears `body` on rows already sent or past the 24-hour replay window, and deletes rows older than `maxAge`.
    public func pruneDispatch(now: Date, replayWindow: TimeInterval = 24 * 3600, maxAge: TimeInterval = 30 * 86_400) throws {
        let replayCutoff = Self.secs(now.addingTimeInterval(-replayWindow))!
        let ageCutoff = Self.secs(now.addingTimeInterval(-maxAge))!
        try db.write { db in
            // 1. Sent rows never replay: clear their bodies.
            try db.execute(sql: "UPDATE dispatch_send SET body = X'' WHERE status = ? AND length(body) > 0",
                           arguments: [DispatchStatus.sent.rawValue])
            // 2. Rows past the 24-hour replay window cannot be replayed safely: clear their bodies.
            try db.execute(sql: """
                UPDATE dispatch_send SET body = X''
                WHERE in_flight = 0 AND length(body) > 0 AND COALESCE(first_sent, created) < ?
                """, arguments: [replayCutoff])
            // 3. Age-prune old rows beyond retention.
            try db.execute(sql: "DELETE FROM dispatch_send WHERE in_flight = 0 AND created < ?", arguments: [ageCutoff])
        }
    }

    public func deleteDispatch(_ id: String) throws {
        try db.write { try $0.execute(sql: "DELETE FROM dispatch_send WHERE id = ?", arguments: [id]) }
    }

    private static func secs(_ d: Date?) -> Int64? { d.map { Int64($0.timeIntervalSince1970.rounded(.down)) } }
    private static func date(_ v: Int64?) -> Date? { v.map { Date(timeIntervalSince1970: TimeInterval($0)) } }

    private static func dispatchValues(_ s: DispatchSend) -> [(any DatabaseValueConvertible)?] {
        [s.id, s.agent, s.origin, s.title, s.item, s.body, s.status.rawValue, secs(s.created), secs(s.windowStart), secs(s.firstSent),
         secs(s.lastAttempt), s.inFlight, s.attempts, secs(s.nextAt), s.runID, s.runStatus, s.reply, s.error, secs(s.checked), s.endpoint]
    }

    private static func dispatchMetadataValues(_ s: DispatchSend) -> [(any DatabaseValueConvertible)?] {
        [s.agent, s.origin, s.title, s.item, s.status.rawValue, secs(s.created), secs(s.windowStart), secs(s.firstSent),
         secs(s.lastAttempt), s.inFlight, s.attempts, secs(s.nextAt), s.runID, s.runStatus, s.reply, s.error, secs(s.checked), s.endpoint]
    }

    private static func dispatchMetadataRow(_ r: Row) -> DispatchSend {
        DispatchSend(id: r["id"], agent: r["agent"], origin: r["origin"], endpoint: r["endpoint"], title: r["title"], item: r["item"], body: Data(),
                     status: DispatchStatus(rawValue: r["status"]) ?? .failed, created: date(r["created"])!,
                     windowStart: date(r["window_start"]), firstSent: date(r["first_sent"]), lastAttempt: date(r["last_attempt"]),
                     inFlight: r["in_flight"], attempts: r["attempts"], nextAt: date(r["next_at"]), runID: r["run_id"],
                     runStatus: r["run_status"], reply: r["reply"], error: r["error"], checked: date(r["checked"]))
    }
}
