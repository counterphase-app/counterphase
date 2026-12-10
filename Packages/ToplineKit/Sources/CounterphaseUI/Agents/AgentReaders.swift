// R3-A Agents readers: T3 Code, Codex (CLI and desktop) and Claude Code, each from a folder the user granted.
// Every database is opened read-only, its layout is checked by table and column presence before any query, and only
// the columns needed are selected. When a layout has drifted or the latest writes cannot be seen, rows say "Status
// unavailable". Attention first (owner, 3 December 2026): the readers now also take the agent's pending question and
// the last ~40 log lines (bounded: SQL LIMITs and substr, transcripts read only in their last 64 KB), for the
// Needs you cards and the one-line status summary. Helpers (T3 Code subagent threads, Claude Code's own subagents)
// are read too and name their parent.

import CounterphaseAgentKit
import Foundation
import SQLite3

public enum AgentReadError: Error, Equatable, Sendable {
    case cannotOpen(String)
    /// The tables or columns we rely on are missing: the app changed its format.
    case schema(String)
    case query(String)
}

// MARK: - Read-only SQLite

/// A SQLite file opened read-only with `mode=ro`, which also reads the -wal file (hence folder grants: the -wal and
/// -shm neighbours must be readable). Never `immutable=1`: on a file another app is writing, SQLite documents that an
/// immutable open can return wrong results or corruption errors, so a failed open is reported as "Status unavailable"
/// (the Agents tab keeps the last good read) instead.
final class ReadOnlySQLite {
    let db: OpaquePointer
    /// Always true: the only way to open sees the latest committed writes. Kept for the readers' freshness checks.
    let fresh = true

    private init(db: OpaquePointer) { self.db = db }
    deinit { sqlite3_close(db) }

    /// The URI used to open `path`: read-only, never immutable.
    static func uri(_ path: String) -> String { URL(fileURLWithPath: path).absoluteString + "?mode=ro" }

    static func open(_ path: String) throws -> ReadOnlySQLite {
        guard FileManager.default.fileExists(atPath: path) else { throw AgentReadError.cannotOpen("missing") }
        var handle: OpaquePointer?
        guard sqlite3_open_v2(uri(path), &handle, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK, let db = handle else {
            let why = handle.map { String(cString: sqlite3_errmsg($0)) } ?? "open failed"
            sqlite3_close(handle)
            throw AgentReadError.cannotOpen(why)
        }
        sqlite3_busy_timeout(db, 2000)
        let conn = ReadOnlySQLite(db: db)
        // Opening is lazy; a first read proves the file is a database we can see (WAL neighbours included).
        do { _ = try conn.rows("SELECT count(*) FROM sqlite_master") } catch { throw AgentReadError.cannotOpen("\(error)") }
        return conn
    }

    /// Column names of a table; empty when it does not exist. Reads only the schema.
    func columns(_ table: String) -> Set<String> {
        Set(((try? rows("SELECT name FROM pragma_table_info(?)", [table])) ?? []).compactMap { $0[0] as? String })
    }

    /// Rows as positional values: String, Int64, Double or nil.
    func rows(_ sql: String, _ binds: [Any?] = []) throws -> [[Any?]] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let st = stmt else {
            throw AgentReadError.query(String(cString: sqlite3_errmsg(db)))
        }
        defer { sqlite3_finalize(st) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (i, b) in binds.enumerated() {
            let idx = Int32(i + 1)
            switch b {
            case let s as String: sqlite3_bind_text(st, idx, s, -1, transient)
            case let n as Int: sqlite3_bind_int64(st, idx, Int64(n))
            case let n as Int64: sqlite3_bind_int64(st, idx, n)
            case let d as Double: sqlite3_bind_double(st, idx, d)
            default: sqlite3_bind_null(st, idx)
            }
        }
        var out: [[Any?]] = []
        let n = sqlite3_column_count(st)
        while true {
            let rc = sqlite3_step(st)
            if rc == SQLITE_DONE { break }
            guard rc == SQLITE_ROW else { throw AgentReadError.query(String(cString: sqlite3_errmsg(db))) }
            out.append((0..<n).map { i -> Any? in
                switch sqlite3_column_type(st, i) {
                case SQLITE_INTEGER: sqlite3_column_int64(st, i)
                case SQLITE_FLOAT: sqlite3_column_double(st, i)
                case SQLITE_TEXT: sqlite3_column_text(st, i).map { String(cString: $0) }
                default: nil
                }
            })
        }
        return out
    }
}

/// Shared rules for every reader.
enum AgentWindows {
    /// Replied and done rows are kept this long (Recent).
    static let recent: TimeInterval = 48 * 3600
    /// A run that has not changed for this long is not trusted to be running.
    static let staleRun: TimeInterval = 30 * 60
    /// A Codex rollout file untouched this long after an assistant reply is treated as replied, not still working.
    static let codexIdleReply: TimeInterval = 3 * 60
    /// A Codex rollout file untouched this long with no reply is treated as stale, not working.
    static let codexIdleStale: TimeInterval = 15 * 60

    static func project(fromPath path: String?) -> String {
        guard let path, !path.isEmpty else { return "" }
        return (path as NSString).lastPathComponent
    }

    static func text(_ v: Any?) -> String? {
        switch v {
        case let s as String: s
        case let n as Int64: String(n)
        case let d as Double: String(d)
        default: nil
        }
    }
}

// MARK: - T3 Code

/// T3 Code's `statev2.sqlite`, in the granted `~/.t3/userdata` folder.
public enum T3StateReader {
    public typealias ReadError = AgentReadError
    static let live: Set<String> = ["queued", "preparing", "starting", "running", "waiting"]

    static let threads = "orchestration_v2_projection_threads", runs = "orchestration_v2_projection_runs"
    static let requests = "orchestration_v2_projection_runtime_requests", projects = "projection_projects"
    static let items = "orchestration_v2_projection_turn_items"
    /// Threads whose question and log are read in one pass (the newest).
    static let detailCap = 30

    struct Row: Sendable, Hashable {
        var id: String, title: String, updated: String, archived: String?, project: String?, branch: String?
        var prNumber: String?, prURL: String?, status: String?, done: String?, asks: [String]
        var root: String? = nil
        var worktree: String? = nil
        var parent: String? = nil
        var model: String? = nil
        /// The pending request's own words (a question, or what it asks to approve).
        var question: String? = nil
        /// Plain log lines, newest last.
        var tail: [String] = []
        /// The last assistant message, when the turn ended with one.
        var lastReply: String? = nil
        /// Every pending request in full, newest first.
        var requests: [AgentRequest] = []
        /// Why a failed run stopped, from its last error item: T3 Code's failure class ("usage_limit") and title.
        var failureClass: String? = nil
        var failureTitle: String? = nil
        /// When a usage limit lifts, if T3 Code knows.
        var retryAt: Date? = nil
        /// T3 Code's settle state from `payload_json`.
        var settledAt: String? = nil
        var settledOverride: String? = nil
        var unsettledAt: String? = nil
    }

    /// Top-level threads and their helpers touched in the last week, as statuses.
    public static func read(path: String, now: Date) throws -> [AgentStatus] {
        let db = try ReadOnlySQLite.open(path)
        var rows = try query(db, since: now.addingTimeInterval(-7 * 86_400))
        details(db, &rows, now: now)
        return classify(rows, now: now, fresh: db.fresh, environment: environment(beside: path))
    }

    /// T3 Code's local environment id, the `environment-id` file beside `statev2.sqlite`; nil when it cannot be read.
    static func environment(beside path: String) -> String? {
        let file = (path as NSString).deletingLastPathComponent + "/environment-id"
        guard let text = try? String(contentsOfFile: file, encoding: .utf8) else { return nil }
        let id = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return id.isEmpty || id.count > 128 ? nil : id
    }

    static func query(_ db: ReadOnlySQLite, since: Date) throws -> [Row] {
        let t = db.columns(threads), r = db.columns(runs), q = db.columns(requests), p = db.columns(projects)
        let needT: Set = ["thread_id", "project_id", "title", "updated_at", "archived_at", "deleted_at"]
        let needR: Set = ["thread_id", "ordinal", "status", "completed_at"]
        guard needT.isSubset(of: t), needR.isSubset(of: r) else { throw AgentReadError.schema("T3 Code threads or runs") }
        let payload = t.contains("payload_json")
        func json(_ key: String) -> String { payload ? "json_extract(t.payload_json, '$.\(key)')" : "NULL" }
        let asks = ["thread_id", "kind", "status"].allSatisfy(q.contains)
            ? "(SELECT group_concat(kind, ',') FROM \(requests) q WHERE q.thread_id = t.thread_id AND q.status = 'pending')" : "NULL"
        let join = ["project_id", "title"].allSatisfy(p.contains)
        let sql = """
            SELECT t.thread_id, t.title, t.updated_at, t.archived_at, \(join ? "p.title" : "NULL"),
              \(json("branch")), \(json("linkedPullRequest.number")), \(json("linkedPullRequest.url")),
              (SELECT status FROM \(runs) r WHERE r.thread_id = t.thread_id ORDER BY ordinal DESC LIMIT 1),
              (SELECT completed_at FROM \(runs) r WHERE r.thread_id = t.thread_id ORDER BY ordinal DESC LIMIT 1),
              \(asks), \(json("worktreePath")),
              CASE WHEN \(json("lineage.relationshipToParent")) = 'subagent' THEN \(json("lineage.parentThreadId")) END,
              \(join && p.contains("workspace_root") ? "p.workspace_root" : "NULL"),
              \(json("modelSelection.model")),
              \(json("settledAt")), \(json("settledOverride")), \(json("unsettledAt"))
            FROM \(threads) t \(join ? "LEFT JOIN \(projects) p ON p.project_id = t.project_id" : "")
            WHERE t.deleted_at IS NULL AND t.updated_at >= ?
            ORDER BY t.updated_at DESC LIMIT 160
            """
        let sinceText = AgentDates.iso(since).replacingOccurrences(of: "Z", with: "")
        return try db.rows(sql, [sinceText]).map { v in
            Row(id: AgentWindows.text(v[0]) ?? "", title: AgentWindows.text(v[1]) ?? "", updated: AgentWindows.text(v[2]) ?? "",
                archived: AgentWindows.text(v[3]), project: AgentWindows.text(v[4]), branch: AgentWindows.text(v[5]),
                prNumber: AgentWindows.text(v[6]), prURL: AgentWindows.text(v[7]), status: AgentWindows.text(v[8]),
                done: AgentWindows.text(v[9]), asks: (AgentWindows.text(v[10]) ?? "").split(separator: ",").map(String.init),
                root: AgentWindows.text(v[13]), worktree: AgentWindows.text(v[11]), parent: AgentWindows.text(v[12]),
                model: AgentWindows.text(v[14]),
                settledAt: AgentWindows.text(v[15]), settledOverride: AgentWindows.text(v[16]), unsettledAt: AgentWindows.text(v[17]))
        }
    }

    /// The pending question and the log tail of the newest open threads. Best effort: a drifted turn-items table only
    /// leaves rows without them.
    static func details(_ db: ReadOnlySQLite, _ rows: inout [Row], now: Date) {
        let c = db.columns(items)
        guard ["thread_id", "type", "payload_json"].allSatisfy(c.contains) else { return }
        let q = db.columns(requests)
        let canAsk = ["runtime_request_id", "thread_id", "status"].allSatisfy(q.contains)
        // Pending requests are read for every thread that has one, whatever the detail cap (agent questions, slice 2).
        if canAsk {
            for i in rows.indices where rows[i].archived == nil && !rows[i].asks.isEmpty {
                rows[i].requests = pendingRequests(db, thread: rows[i].id)
            }
        }
        // Why a run failed is read for every failed thread, so the card can say "Usage limit reached" and not just "failed".
        for i in rows.indices where rows[i].archived == nil && rows[i].status == "failed" {
            (rows[i].failureClass, rows[i].failureTitle, rows[i].retryAt) = failure(db, thread: rows[i].id)
        }
        var done = 0
        for i in rows.indices where rows[i].archived == nil {
            guard done < detailCap else { break }
            guard let updated = AgentDates.parse(rows[i].updated), now.timeIntervalSince(updated) < AgentWindows.recent else { continue }
            done += 1
            if canAsk, !rows[i].asks.isEmpty { rows[i].question = pendingQuestion(db, thread: rows[i].id) }
            (rows[i].tail, rows[i].lastReply) = tail(db, thread: rows[i].id)
        }
    }

    /// The newest error item of a thread: its failure class, title and reset time. Never the provider's own message,
    /// which can carry links and upsell text.
    static func failure(_ db: ReadOnlySQLite, thread: String) -> (String?, String?, Date?) {
        let sql = """
            SELECT json_extract(payload_json, '$.failure.class'), substr(json_extract(payload_json, '$.title'), 1, 120),
              json_extract(payload_json, '$.failure.resetAt')
            FROM \(items) WHERE thread_id = ? AND type = 'error' ORDER BY rowid DESC LIMIT 1
            """
        guard let v = (try? db.rows(sql, [thread]))?.first else { return (nil, nil, nil) }
        return (AgentWindows.text(v[0]), AgentWindows.text(v[1]), AgentDates.parse(v[2]))
    }

    /// The card's words for a failed run: "Stopped: usage limit reached · resets at 04:29", else T3 Code's own title,
    /// else "The run failed".
    static func failedDetail(_ r: Row, now: Date) -> String {
        let reason: String? = if r.failureClass == "usage_limit" { "usage limit reached" }
            else { r.failureTitle.map { $0.prefix(1).lowercased() + $0.dropFirst() } }
        guard let reason, !reason.isEmpty else { return AgentStatus.defaultDetail(.stopped) }
        var d = "Stopped: " + reason
        if let at = r.retryAt, at > now {
            let f = DateFormatter(); f.dateStyle = .none; f.timeStyle = .short
            d += Calendar.current.isDate(at, inSameDayAs: now) ? " · resets at " + f.string(from: at)
                : " · resets " + at.formatted(.dateTime.weekday(.abbreviated).hour().minute())
        }
        return d
    }

    static func pendingQuestion(_ db: ReadOnlySQLite, thread: String) -> String? {
        let sql = """
            SELECT substr(coalesce(json_extract(t.payload_json, '$.questions[0].question'), json_extract(t.payload_json, '$.prompt'),
                                   json_extract(t.payload_json, '$.title')), 1, 1200)
            FROM \(requests) r JOIN \(items) t ON t.thread_id = r.thread_id
              AND t.type IN ('user_input_request', 'approval_request', 'secret_request')
              AND json_extract(t.payload_json, '$.requestId') = r.runtime_request_id
            WHERE r.thread_id = ? AND r.status = 'pending' ORDER BY r.rowid DESC LIMIT 1
            """
        guard let text = (try? db.rows(sql, [thread]))?.first.flatMap({ AgentWindows.text($0[0]) }), !text.isEmpty else { return nil }
        return AgentQuestion.clip(text)
    }

    /// Every pending request of a thread with its turn item, newest first (at most 8; payloads cut at 64 KB, so a cut
    /// one is marked clipped and offers Open only).
    static func pendingRequests(_ db: ReadOnlySQLite, thread: String) -> [AgentRequest] {
        let q = db.columns(requests)
        let created = q.contains("created_at") ? "r.created_at" : "NULL"
        let capability = q.contains("payload_json") ? "json_extract(r.payload_json, '$.responseCapability.type')" : "NULL"
        let sql = """
            SELECT r.runtime_request_id, r.kind, \(created), \(capability), substr(t.payload_json, 1, \(AgentRequestParse.payloadCap)),
              length(t.payload_json)
            FROM \(requests) r JOIN \(items) t ON t.thread_id = r.thread_id
              AND t.type IN ('user_input_request', 'approval_request', 'secret_request')
              AND json_extract(t.payload_json, '$.requestId') = r.runtime_request_id
            WHERE r.thread_id = ? AND r.status = 'pending' ORDER BY r.rowid DESC LIMIT 8
            """
        guard let rows = try? db.rows(sql, [thread]) else { return [] }
        return rows.compactMap { v in
            guard let id = AgentWindows.text(v[0]), let json = AgentWindows.text(v[4]) else { return nil }
            let length = (v[5] as? Int64).map(Int.init) ?? json.utf8.count
            guard var r = AgentRequestParse.t3(item: json, kind: AgentWindows.text(v[1]), requestID: id, created: AgentDates.parse(v[2]),
                                               truncated: length > AgentRequestParse.payloadCap) else { return nil }
            // A request T3 Code cannot resume (its provider session ended) can only be opened there.
            if AgentWindows.text(v[3]) == "not_resumable" { r.clipped = true }
            return r
        }
    }

    /// The last 40 turn items as plain lines, and the last assistant message's text.
    static func tail(_ db: ReadOnlySQLite, thread: String) -> ([String], String?) {
        let sql = """
            SELECT type, substr(coalesce(json_extract(payload_json, '$.text'), json_extract(payload_json, '$.summary'),
                                         json_extract(payload_json, '$.message')), 1, 1500),
              substr(json_extract(payload_json, '$.input'), 1, 200), json_extract(payload_json, '$.fileName'),
              json_extract(payload_json, '$.toolName'), substr(json_extract(payload_json, '$.title'), 1, 200)
            FROM \(items) WHERE thread_id = ? AND type NOT IN ('reasoning', 'checkpoint', 'compaction', 'handoff')
            ORDER BY rowid DESC LIMIT 40
            """
        guard let rows = try? db.rows(sql, [thread]) else { return ([], nil) }
        var lines: [String] = []
        var lastReply: String?
        for v in rows {
            let type = AgentWindows.text(v[0]) ?? "", text = AgentWindows.text(v[1]), input = AgentWindows.text(v[2])
            let file = AgentWindows.text(v[3]), tool = AgentWindows.text(v[4]), title = AgentWindows.text(v[5])
            // Newest first: an assistant message before any other line is how the turn ended.
            if lines.isEmpty, type == "assistant_message", let text, !text.isEmpty { lastReply = text }
            let line: String? = switch type {
            case "assistant_message": text.map { AgentLogLines.one($0) }
            case "user_message": text.map { "You: " + AgentLogLines.one($0, max: 120) }
            case "command_execution": "Ran " + AgentLogLines.one(input ?? title ?? "a command", max: 100)
            case "file_change": "Changed " + ((file ?? "").isEmpty ? "files" : (file! as NSString).lastPathComponent)
            case "dynamic_tool": "Used " + (tool ?? title ?? "a tool")
            case "subagent": "Started a helper" + (title.map { ": " + AgentLogLines.one($0, max: 80) } ?? "")
            case "web_search": "Searched the web"
            case "user_input_request": "Asked you a question"
            case "approval_request": "Asked for approval"
            case "notification", "system_notice", "error": (text ?? title).map { AgentLogLines.one($0) }
            default: title.map { AgentLogLines.one($0) }
            }
            if let line, !line.isEmpty { lines.append(line) }
        }
        return (lines.reversed(), lastReply)
    }

    /// Needs you (pending requests, or a finished turn whose last message asks something), Stopped (failed), Running,
    /// Replied (completed or interrupted: the turn ended), Done (archived). Without the WAL, nothing is trusted: rows
    /// say "Status unavailable". Helper threads name their parent.
    static func classify(_ rows: [Row], now: Date, fresh: Bool = true, environment: String? = nil) -> [AgentStatus] {
        rows.compactMap { r in
            let updated = AgentDates.parse(r.updated) ?? now
            let done = r.done.flatMap { AgentDates.parse($0) }
            var s = AgentStatus(id: "t3:" + r.id, source: .t3, thread: r.id, agent: "T3 Code", project: r.project ?? "",
                                branch: r.branch ?? "", line: r.title.isEmpty ? "(untitled)" : r.title, state: .replied, ts: updated,
                                link: environment.flatMap { AgentLinks.t3Thread(environment: $0, thread: r.id) } ?? AgentLinks.t3App)
            s.pullRequest = r.prNumber.map { "#" + $0 } ?? (r.prURL == nil ? nil : "PR")
            s.host = .t3Code
            s.tail = r.tail
            s.parentID = r.parent.map { "t3:" + $0 }
            s.model = r.model
            s.folder = r.worktree.map { ($0 as NSString).lastPathComponent }
            if let path = r.root ?? r.worktree, !path.isEmpty {
                let workspace = AgentWorkspace.describe(path)
                s.projectRoot = workspace.root
                if s.project.isEmpty || AgentWorkspace.isMachineName(s.project) { s.project = workspace.project }
            }
            if let a = r.archived {
                let at = AgentDates.parse(a) ?? updated
                guard r.parent != nil || now.timeIntervalSince(at) < AgentWindows.recent else { return nil }
                s.ts = at
                return s.with(.done, detail: "Archived")
            }
            let status = r.status ?? ""
            if r.asks.isEmpty, !live.contains(status), let settled = Self.settledDate(r, fallback: updated) {
                guard r.parent != nil || now.timeIntervalSince(settled) < AgentWindows.recent else { return nil }
                s.ts = settled
                return s.with(.done, detail: "Settled")
            }
            if !r.asks.isEmpty {
                let secret = r.asks.allSatisfy { $0 == "secret" }
                s = s.with(.needsYou, detail: r.asks.contains("user_input") ? "Asks a question" : secret ? "Needs private input" : "Waiting for approval")
                s.question = r.requests.first?.headline ?? r.question
                s.requests = r.requests
                s.request = r.requests.first?.id ?? s.request
            } else if status == "failed" {
                s.ts = done ?? updated
                s = s.with(.stopped, detail: failedDetail(r, now: now))
            } else if live.contains(status) {
                s = now.timeIntervalSince(updated) < AgentWindows.staleRun ? s.with(.running)
                    : s.with(.unavailable, detail: "Status unavailable: no change for 30 minutes")
            } else if ["completed", "interrupted", "cancelled"].contains(status) {
                s.ts = done ?? updated
                // A helper's parent controls where this work is shown. Keep finished helpers from the bounded
                // thread query even after their own timestamp passes the stand-alone Recent window.
                guard r.parent != nil || now.timeIntervalSince(s.ts) < AgentWindows.recent else { return nil }
                if status == "completed", r.parent == nil, let q = r.lastReply.flatMap(AgentQuestion.extract) {
                    // A closing message that asks something is a guess: New, not Needs you (decision 8), until the
                    // model also says it asks (AgentsModel.applyAskChecks).
                    s = s.with(.replied, detail: AgentStatus.asksDetail)
                    s.guess = q
                } else {
                    s = s.with(.replied, detail: status == "completed" ? nil : "Stopped early")
                }
                if status == "completed", r.parent == nil { s.closing = AgentStatus.closingTail(r.lastReply) }
            } else {
                return nil
            }
            if !fresh { s = s.with(.unavailable, detail: "Status unavailable: the latest changes could not be read") }
            return s
        }
    }

    /// Returns the timestamp when a T3 thread was settled, or nil if it is currently active/unsettled.
    static func settledDate(_ r: Row, fallback: Date) -> Date? {
        if r.settledOverride == "unsettled" { return nil }
        if r.settledOverride == "settled" {
            return r.settledAt.flatMap(AgentDates.parse) ?? fallback
        }
        guard let settled = r.settledAt.flatMap(AgentDates.parse) else { return nil }
        if let unsettled = r.unsettledAt.flatMap(AgentDates.parse), unsettled >= settled {
            return nil
        }
        return settled
    }

    /// On-demand chronological conversation turns for one T3 Code thread (user & assistant messages with folded tool counts).
    public static func timeline(path: String, thread: String, limit: Int = 24) -> [AgentTimelineTurn] {
        guard let db = try? ReadOnlySQLite.open(path) else { return [] }
        let c = db.columns(items)
        guard ["thread_id", "type", "payload_json"].allSatisfy(c.contains) else { return [] }
        let createdCol = c.contains("created_at") ? "created_at" : "json_extract(payload_json, '$.createdAt')"
        let sql = """
            SELECT rowid, type,
              substr(coalesce(json_extract(payload_json, '$.text'), json_extract(payload_json, '$.summary'),
                              json_extract(payload_json, '$.message')), 1, 6000),
              \(createdCol)
            FROM \(items)
            WHERE thread_id = ? AND type NOT IN ('reasoning', 'checkpoint', 'compaction', 'handoff', 'todo_list')
            ORDER BY rowid DESC LIMIT 240
            """
        guard let rows = try? db.rows(sql, [thread]) else { return [] }
        var turns: [AgentTimelineTurn] = []
        var pendingSteps = 0
        for v in rows.reversed() {
            let rowid = (v[0] as? Int64) ?? Int64(turns.count)
            let type = AgentWindows.text(v[1]) ?? ""
            let rawText = (AgentWindows.text(v[2]) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let ts = AgentDates.parse(v[3])
            switch type {
            case "user_message":
                guard !rawText.isEmpty else { continue }
                // Strip internal T3 wrapper tags if present.
                let cleaned = Self.stripInternalTags(rawText)
                guard !cleaned.isEmpty else { continue }
                turns.append(AgentTimelineTurn(id: "t3-u-\(rowid)", role: .user, text: cleaned, timestamp: ts, stepCount: 0))
                pendingSteps = 0
            case "assistant_message":
                guard !rawText.isEmpty else { continue }
                turns.append(AgentTimelineTurn(id: "t3-a-\(rowid)", role: .assistant, text: rawText, timestamp: ts, stepCount: pendingSteps))
                pendingSteps = 0
            case "command_execution", "file_change", "dynamic_tool", "web_search", "file_search", "subagent":
                pendingSteps += 1
            default:
                break
            }
        }
        if turns.count > limit { return Array(turns.suffix(limit)) }
        return turns
    }

    private static func stripInternalTags(_ text: String) -> String {
        if let start = text.range(of: "<user_request>"), let end = text.range(of: "</user_request>") {
            let inner = text[start.upperBound..<end.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
            if !inner.isEmpty { return inner }
        }
        return text
    }
}

/// One distilled turn in an observed agent conversation (T3 Code, Claude Code, Codex).
public struct AgentTimelineTurn: Identifiable, Hashable, Sendable {
    public enum Role: String, Hashable, Sendable { case user, assistant }
    public var id: String
    public var role: Role
    public var text: String
    public var timestamp: Date?
    public var stepCount: Int

    public init(id: String, role: Role, text: String, timestamp: Date? = nil, stepCount: Int = 0) {
        self.id = id; self.role = role; self.text = text; self.timestamp = timestamp; self.stepCount = stepCount
    }
}

// MARK: - Codex

/// Codex CLI and desktop share `~/.codex`: `state_5.sqlite` (threads) and, where present, `thread_history_1.sqlite`
/// (turn status). Subagent threads, and threads T3 Code started (shown by the T3 reader), are skipped.
public enum CodexReader {
    public static let stateFile = "state_5.sqlite", historyFile = "thread_history_1.sqlite"

    struct Thread {
        var id, title, cwd, branch, source, threadSource, originator: String; var archived: Bool; var updated: Date; var archivedAt: Date?
        var rollout: String = ""
        /// The thread's model, when the state table keeps one.
        var model: String?
    }
    struct Turn { var status: String; var started: Date?; var completed: Date? }

    public static func read(folder: URL, now: Date) throws -> [AgentStatus] {
        let state = try ReadOnlySQLite.open(folder.appending(path: stateFile).path)
        let threads = try self.threads(state, since: now.addingTimeInterval(-7 * 86_400))
        var turns: [String: Turn]?
        var fresh = state.fresh
        if let history = try? ReadOnlySQLite.open(folder.appending(path: historyFile).path) {
            turns = try? self.turns(history, ids: threads.map(\.id))
            fresh = fresh && history.fresh
        }
        var out = classify(threads, turns: turns, now: now, fresh: fresh)
        // The end of each open thread's rollout (inside the granted folder): its log and its last message.
        let rollouts = Dictionary(threads.map { ($0.id, $0.rollout) }, uniquingKeysWith: { a, _ in a })
        var read = 0
        for i in out.indices where out[i].state != .done && out[i].state != .unavailable && read < 20 {
            guard let path = rollouts[out[i].thread], !path.isEmpty, FileManager.default.isReadableFile(atPath: path) else { continue }
            read += 1
            let fileURL = URL(fileURLWithPath: path)
            let text = AgentFiles.tail(fileURL, bytes: AgentTranscripts.tailBytes)
            out[i].tail = rolloutLines(text)
            // The newest turn's model wins over the thread row's (it can change mid-thread).
            if let m = AgentTranscripts.lastModel(text) { out[i].model = m }
            // Catch Codex CLI/script turns whose history DB never recorded completion: check rollout mtime & last event.
            if out[i].state == .running,
               let mtime = (try? fileURL.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate {
                let idle = now.timeIntervalSince(mtime)
                let ended = rolloutEnded(text)
                if ended.explicit || (ended.replied && idle >= AgentWindows.codexIdleReply) {
                    out[i] = out[i].with(.replied)
                    out[i].ts = max(out[i].ts, mtime)
                } else if idle >= AgentWindows.codexIdleStale {
                    out[i] = out[i].with(.unavailable, detail: "Status unavailable: no recent activity")
                }
            }
            if out[i].state == .replied, out[i].detail == AgentStatus.defaultDetail(.replied) {
                let last = AgentTranscripts.lastAssistantText(text)
                out[i].closing = AgentStatus.closingTail(last)
                if let q = last.flatMap(AgentQuestion.extract) {
                    // Only the rollout says so: New, not Needs you (decision 8), until the model agrees.
                    out[i].detail = AgentStatus.asksDetail
                    out[i].guess = q
                }
            }
        }
        return out
    }

    /// Whether the rollout's last meaningful event shows the turn already finished or replied.
    static func rolloutEnded(_ text: String) -> (explicit: Bool, replied: Bool) {
        for raw in text.split(whereSeparator: \.isNewline).reversed() {
            guard let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
                  let p = obj["payload"] as? [String: Any], let type = p["type"] as? String else { continue }
            switch type {
            case "task_complete", "turn_aborted", "turn_complete": return (true, true)
            case "message":
                if p["role"] as? String == "assistant" { return (false, true) }
                return (false, false)
            case "function_call", "custom_tool_call", "local_shell_call":
                return (false, false)
            default: continue
            }
        }
        return (false, false)
    }

    /// A rollout's tail as plain lines, newest last.
    static func rolloutLines(_ text: String) -> [String] {
        var lines: [String] = []
        for raw in text.split(whereSeparator: \.isNewline) {
            guard let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
                  let p = obj["payload"] as? [String: Any], let type = p["type"] as? String else { continue }
            switch type {
            case "message":
                guard let text = AgentTranscriptText.blocks(p["content"]), !text.isEmpty else { continue }
                if p["role"] as? String == "assistant" { lines.append(AgentLogLines.one(text)) }
                else if p["role"] as? String == "user", !text.hasPrefix("<") { lines.append("You: " + AgentLogLines.one(text, max: 120)) }
            case "function_call", "custom_tool_call", "local_shell_call":
                let name = p["name"] as? String ?? "shell"
                var input: [String: Any] = [:]
                if let args = p["arguments"] as? String ?? p["input"] as? String {
                    input = ((try? JSONSerialization.jsonObject(with: Data(args.utf8))) as? [String: Any]) ?? ["command": args]
                }
                if let cmd = input["command"] as? [String] { input["command"] = cmd.joined(separator: " ") }
                lines.append(AgentLogLines.tool(name, input))
            default: continue
            }
        }
        return Array(lines.suffix(40))
    }

    static func host(originator: String, source: String) -> AgentHost {
        let o = originator.lowercased(), s = source.lowercased()
        if o.contains("desktop") || o.contains("codex_app") || o == "codex app" { return .app(AgentHost.codexBundle) }
        if o.contains("vscode") || s == "vscode" { return .app("com.microsoft.VSCode") }
        return .terminal
    }

    static func threads(_ db: ReadOnlySQLite, since: Date) throws -> [Thread] {
        let c = db.columns("threads")
        guard ["id", "title", "cwd", "git_branch", "source", "archived"].allSatisfy(c.contains),
              let updated = ["updated_at_ms", "updated_at"].first(where: c.contains) else { throw AgentReadError.schema("Codex threads") }
        func opt(_ col: String) -> String { c.contains(col) ? col : "NULL" }
        let sinceValue = updated.hasSuffix("_ms") ? Int64(since.timeIntervalSince1970 * 1000) : Int64(since.timeIntervalSince1970)
        let sql = """
            SELECT id, title, cwd, git_branch, source, archived, \(updated), \(opt("thread_source")), \(opt("originator")), \(opt("archived_at")),
              \(opt("rollout_path")), \(opt("model"))
            FROM threads WHERE \(updated) >= ? ORDER BY \(updated) DESC LIMIT 120
            """
        return try db.rows(sql, [sinceValue]).map { v in
            Thread(id: AgentWindows.text(v[0]) ?? "", title: AgentWindows.text(v[1]) ?? "", cwd: AgentWindows.text(v[2]) ?? "",
                   branch: AgentWindows.text(v[3]) ?? "", source: AgentWindows.text(v[4]) ?? "",
                   threadSource: AgentWindows.text(v[7]) ?? "", originator: AgentWindows.text(v[8]) ?? "",
                   archived: (v[5] as? Int64 ?? 0) != 0, updated: AgentDates.parse(v[6]) ?? .distantPast,
                   archivedAt: AgentDates.parse(v[9]), rollout: AgentWindows.text(v[10]) ?? "", model: AgentWindows.text(v[11]))
        }
    }

    static func turns(_ db: ReadOnlySQLite, ids: [String]) throws -> [String: Turn] {
        let c = db.columns("thread_turns")
        guard ["thread_id", "status"].allSatisfy(c.contains), let order = ["rollout_ordinal", "started_at"].first(where: c.contains)
        else { throw AgentReadError.schema("Codex turns") }
        guard !ids.isEmpty else { return [:] }
        func opt(_ col: String) -> String { c.contains(col) ? col : "NULL" }
        let marks = Array(repeating: "?", count: ids.count).joined(separator: ",")
        let sql = """
            SELECT thread_id, status, \(opt("started_at")), \(opt("completed_at")) FROM thread_turns t
            WHERE thread_id IN (\(marks)) AND \(order) = (SELECT MAX(\(order)) FROM thread_turns u WHERE u.thread_id = t.thread_id)
            """
        var out: [String: Turn] = [:]
        for v in try db.rows(sql, ids) {
            guard let id = AgentWindows.text(v[0]) else { continue }
            out[id] = Turn(status: AgentWindows.text(v[1]) ?? "", started: AgentDates.parse(v[2]), completed: AgentDates.parse(v[3]))
        }
        return out
    }

    static func isSubagent(_ t: Thread) -> Bool {
        let src = t.source.lowercased(), ts = t.threadSource.lowercased()
        return src.contains("subagent") || ["subagent", "guardian_review"].contains(ts)
    }

    /// `turns` nil: the history file is missing or its layout changed, so the state is unavailable.
    static func classify(_ threads: [Thread], turns: [String: Turn]?, now: Date, fresh: Bool) -> [AgentStatus] {
        threads.compactMap { t in
            if isSubagent(t) || t.originator == "T3 Code" { return nil }
            var s = AgentStatus(id: "codex:" + t.id, source: .codex, thread: t.id, agent: "Codex",
                                project: AgentWindows.project(fromPath: t.cwd), branch: t.branch,
                                line: t.title.isEmpty ? "(untitled)" : String(t.title.prefix(160)), state: .replied, ts: t.updated)
            if !t.cwd.isEmpty {
                let ws = AgentWorkspace.describe(t.cwd)
                s.project = ws.project
                s.projectRoot = ws.root
                s.folder = ws.folder
                if s.branch.isEmpty { s.branch = ws.branch ?? "" }
            }
            s.host = host(originator: t.originator, source: t.source)
            s.model = t.model.flatMap { $0.isEmpty ? nil : $0 }
            if t.archived {
                let at = t.archivedAt ?? t.updated
                guard now.timeIntervalSince(at) < AgentWindows.recent else { return nil }
                s.ts = at
                return s.with(.done, detail: "Archived")
            }
            guard let turns else {
                guard now.timeIntervalSince(t.updated) < AgentWindows.recent else { return nil }
                return s.with(.unavailable)
            }
            guard let turn = turns[t.id] else { return nil }
            s.ts = max(t.updated, turn.completed ?? turn.started ?? t.updated)
            switch turn.status.lowercased() {
            case "inprogress", "in_progress", "running":
                s = now.timeIntervalSince(s.ts) < AgentWindows.staleRun ? s.with(.running)
                    : s.with(.unavailable, detail: "Status unavailable: no change for 30 minutes")
            case "failed": s = s.with(.stopped)
            case "completed": s = s.with(.replied)
            case "interrupted", "cancelled": s = s.with(.replied, detail: "Stopped early")
            default: s = s.with(.unavailable)
            }
            if s.state == .replied, now.timeIntervalSince(s.ts) >= AgentWindows.recent { return nil }
            if !fresh { s = s.with(.unavailable, detail: "Status unavailable: the latest changes could not be read") }
            return s
        }
    }

    /// On-demand chronological conversation turns for one Codex thread from its rollout JSONL.
    public static func timeline(folder: URL, thread: String, limit: Int = 24) -> [AgentTimelineTurn] {
        guard let state = try? ReadOnlySQLite.open(folder.appending(path: stateFile).path),
              state.columns("threads").contains("rollout_path"),
              let rows = try? state.rows("SELECT rollout_path FROM threads WHERE id = ? LIMIT 1", [thread]),
              let path = rows.first.flatMap({ AgentWindows.text($0[0]) }), !path.isEmpty,
              FileManager.default.isReadableFile(atPath: path) else { return [] }
        let text = AgentFiles.tail(URL(fileURLWithPath: path), bytes: 256 * 1024)
        var turns: [AgentTimelineTurn] = []
        var pendingSteps = 0
        for (idx, rawLine) in text.split(separator: "\n").enumerated() {
            guard let data = rawLine.data(using: .utf8),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            let ts = (obj["timestamp"] as? String).flatMap(AgentDates.parse)
            if obj["type"] as? String == "event_msg", let payload = obj["payload"] as? [String: Any] {
                let pt = payload["type"] as? String ?? ""
                if pt == "user_message", let msg = (payload["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !msg.isEmpty {
                    turns.append(AgentTimelineTurn(id: "cx-u-\(idx)", role: .user, text: String(msg.prefix(6000)), timestamp: ts, stepCount: 0))
                    pendingSteps = 0
                } else if pt == "agent_message", let msg = (payload["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !msg.isEmpty {
                    turns.append(AgentTimelineTurn(id: "cx-a-\(idx)", role: .assistant, text: String(msg.prefix(6000)), timestamp: ts, stepCount: pendingSteps))
                    pendingSteps = 0
                } else if pt.contains("tool") || pt.contains("command") || pt.contains("exec") {
                    pendingSteps += 1
                }
            }
        }
        return turns.count > limit ? Array(turns.suffix(limit)) : turns
    }
}

// MARK: - Claude Code

/// Text blocks of a message's content.
enum AgentTranscriptText {
    static func blocks(_ content: Any?) -> String? {
        if let s = content as? String { return s }
        guard let list = content as? [[String: Any]] else { return nil }
        let texts = list.compactMap { b -> String? in
            guard let t = b["type"] as? String, t == "text" || t == "output_text" || t == "input_text" else { return nil }
            return b["text"] as? String
        }
        return texts.isEmpty ? nil : texts.joined(separator: "\n\n")
    }
}

/// Claude Code's `~/.claude`: one `sessions/<pid>.json` per live session (status idle or busy), the end of the
/// session's `projects/<folder>/<session>.jsonl` (its last 64 KB) and, for a session with no title, its first 16 KB
/// for the opening prompt. Its own helpers live in `projects/<folder>/<session>/subagents/agent-*.jsonl` with a
/// `.meta.json` beside each.
public enum ClaudeCodeReader {
    public static let tailBytes = AgentTranscripts.tailBytes
    static let headBytes = 16 * 1024
    /// Helpers shown per session, newest first.
    static let helperCap = 12

    struct Session: Decodable {
        var pid: Int32?
        var sessionId: String
        var cwd: String?
        var name: String?
        var status: String
        var statusUpdatedAt: Double?
        var updatedAt: Double?
        var entrypoint: String?
    }

    struct Tail: Equatable {
        var branch: String?
        var title: String?
        /// The latest `summary` record: Claude Code's own name for the conversation.
        var summary: String?
        var cwd: String?
        /// The last user or assistant line: ("assistant", "tool_use") means it asked to run a tool and is waiting.
        var lastType: String?
        var lastStop: String?
        /// The last assistant message's text, and the tool it asked to use.
        var lastText: String?
        var lastTool: String?
        /// The waiting `AskUserQuestion` call, in full.
        var ask: AgentRequest?
        /// The last tool call's id and what it would do ("command", "ssh m2 'pct list'"): what an approval approves.
        var lastToolID: String?
        var lastStep: AgentEnvelopeApproval?
        /// The newest assistant line's model ("claude-opus-5-5"); it can change mid-session.
        var model: String?
        var lines: [String] = []

        init(branch: String? = nil, title: String? = nil, lastType: String? = nil, lastStop: String? = nil) {
            self.branch = branch; self.title = title; self.lastType = lastType; self.lastStop = lastStop
        }
    }

    /// - Parameter isAlive: whether a session's process still runs; sessions whose process ended are skipped.
    public static func read(folder: URL, now: Date, isAlive: (Int32) -> Bool = ClaudeCodeReader.processAlive) throws -> [AgentStatus] {
        let sessionsDir = folder.appending(path: "sessions")
        let files = try FileManager.default.contentsOfDirectory(at: sessionsDir, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        let projectDirs = (try? FileManager.default.contentsOfDirectory(at: folder.appending(path: "projects"), includingPropertiesForKeys: nil)) ?? []
        var out: [AgentStatus] = []
        var drifted = 0
        for file in files.prefix(100) {
            guard let data = try? Data(contentsOf: file) else { continue }
            guard let s = try? JSONDecoder().decode(Session.self, from: data) else { drifted += 1; continue }
            if let pid = s.pid, !isAlive(pid) { continue }
            let transcript = projectDirs.lazy.map { $0.appending(path: s.sessionId + ".jsonl") }
                .first { FileManager.default.fileExists(atPath: $0.path) }
            let t = transcript.map { tail(AgentFiles.tail($0, bytes: tailBytes)) }
            var row = classify(s, tail: t, now: now)
            if row.needsTitleSource, let transcript { row.opening = opening(AgentFiles.head(transcript, bytes: headBytes)) }
            out.append(row)
            if let transcript { out += helpers(of: row, folder: transcript.deletingPathExtension(), now: now) }
        }
        if out.isEmpty && drifted > 0 { throw AgentReadError.schema("Claude Code sessions") }
        return out
    }

    public static func processAlive(_ pid: Int32) -> Bool {
        guard pid > 0 else { return false }
        return kill(pid, 0) == 0 || errno == EPERM
    }

    /// What the transcript's end says. Each line is decoded on its own; sidechain (helper) lines are skipped.
    /// - Parameter helper: a helper's own log, whose lines are all sidechain lines.
    static func tail(_ text: String, helper: Bool = false) -> Tail {
        var t = Tail()
        for raw in text.split(whereSeparator: \.isNewline) {
            guard let o = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] else { continue }
            let type = o["type"] as? String
            if let b = o["gitBranch"] as? String, !b.isEmpty { t.branch = b }
            if let c = o["cwd"] as? String, !c.isEmpty { t.cwd = c }
            if let title = o["customTitle"] as? String, !title.isEmpty { t.title = title }
            if type == "summary", let sum = o["summary"] as? String, !sum.isEmpty { t.summary = sum }
            guard type == "user" || type == "assistant", helper || (o["isSidechain"] as? Bool) != true else { continue }
            let m = o["message"] as? [String: Any]
            t.lastType = type
            t.lastStop = m?["stop_reason"] as? String
            let content = m?["content"]
            if type == "assistant" {
                t.lastTool = nil
                t.ask = nil
                t.lastStep = nil
                t.lastToolID = nil
                if let model = m?["model"] as? String, !model.isEmpty, !model.hasPrefix("<") { t.model = model }
                if let text = AgentTranscriptText.blocks(content), !text.isEmpty {
                    t.lastText = text
                    t.lines.append(AgentLogLines.one(text))
                }
                for b in (content as? [[String: Any]]) ?? [] where b["type"] as? String == "tool_use" {
                    let input = (b["input"] as? [String: Any]) ?? [:]
                    let line = AgentLogLines.tool(b["name"] as? String ?? "a tool", input)
                    t.lines.append(line)
                    t.lastTool = line
                    let step = AgentApprovalLine.step(tool: b["name"] as? String ?? "a tool", input: input)
                    t.lastStep = AgentEnvelopeApproval(kind: step.kind, what: String(step.what.prefix(AgentRequestParse.promptCap)))
                    t.lastToolID = b["id"] as? String
                    if b["name"] as? String == "AskUserQuestion", let input = b["input"] as? [String: Any] {
                        t.ask = AgentRequestParse.askUserQuestion(input, toolID: b["id"] as? String ?? "ask")
                    }
                }
            } else if let text = content as? String, !text.hasPrefix("<") {
                t.lines.append("You: " + AgentLogLines.one(text, max: 120))
                t.lastText = nil
            }
        }
        t.lines = Array(t.lines.suffix(40))
        return t
    }

    /// The first thing the owner typed, from the transcript's first 16 KB. A prompt that starts with pasted text
    /// (`<pasted_content id="…">…</pasted_content id="…">`) counts: the words typed around the paste, else the paste's
    /// first line. Before 7 December 2026 such a session read as "Untitled": its first prompt began with "<", so it was
    /// skipped like a command, and the next prompt was far beyond the head.
    static func opening(_ head: String) -> String? {
        for raw in head.split(whereSeparator: \.isNewline) {
            guard let o = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any], o["type"] as? String == "user",
                  (o["isSidechain"] as? Bool) != true, let m = o["message"] as? [String: Any],
                  let text = AgentTranscriptText.blocks(m["content"]).flatMap(typedWords), !text.isEmpty else { continue }
            return AgentQuestion.clip(text, 600)
        }
        return nil
    }

    /// What the owner typed in a user line: nil for a command or system line ("<command-name>…", "<local-command…>").
    static func typedWords(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.hasPrefix("<") else { return text }
        guard text.hasPrefix("<pasted_content") else { return nil }
        let block = #"<pasted_content\b[^>]*>([\s\S]*?)</pasted_content\b[^>]*>"#
        let typed = text.replacingOccurrences(of: block, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty, !typed.hasPrefix("<") { return typed }
        guard let r = text.range(of: block, options: .regularExpression) else { return nil }
        let inner = text[r].replacingOccurrences(of: #"</?pasted_content\b[^>]*>"#, with: "", options: .regularExpression)
        let first = inner.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty && !$0.hasPrefix("<") }
        return first.map { "Pasted: " + $0 }
    }

    static func host(_ s: Session) -> AgentHost {
        switch (s.entrypoint ?? "").lowercased() {
        case "t3-code": .t3Code
        case "claude-desktop", "desktop", "claude-app": .app(AgentHost.claudeBundle)
        case "claude-vscode", "vscode": .app("com.microsoft.VSCode")
        default: .terminal
        }
    }

    static func classify(_ s: Session, tail: Tail?, now: Date) -> AgentStatus {
        let ts = AgentDates.parse(s.statusUpdatedAt ?? s.updatedAt) ?? now
        let title = tail?.summary ?? tail?.title ?? s.name ?? ""
        let ws = (tail?.cwd ?? s.cwd).map { AgentWorkspace.describe($0) }
        var base = AgentStatus(id: "claude:" + s.sessionId, source: .claude, thread: s.sessionId, agent: "Claude Code",
                               project: ws?.project ?? AgentWindows.project(fromPath: s.cwd), branch: tail?.branch ?? ws?.branch ?? "",
                               line: title.isEmpty ? "(untitled)" : String(title.prefix(160)), state: .replied, ts: ts)
        base.host = host(s)
        base.pid = s.pid
        base.folder = ws?.folder
        base.projectRoot = ws?.root
        base.tail = tail?.lines ?? []
        base.model = tail?.model
        switch s.status.lowercased() {
        case "busy":
            return base.with(.running)
        case "idle":
            if tail?.lastType == "assistant" && tail?.lastStop == "tool_use" {
                if let ask = tail?.ask {
                    // Its question tool, waiting: the questions in full, answered in the terminal.
                    var w = base.with(.needsYou, detail: "Asks a question")
                    w.requests = [ask]
                    w.question = ask.headline
                    w.request = ask.id
                    return w
                }
                // A tool step waiting for approval: what it would do ("Wants to run: ssh m2 'pct list'"), read-only.
                var w = base.with(.needsYou, detail: "Waiting for approval")
                if let step = tail?.lastStep {
                    let r = AgentRequest(id: tail?.lastToolID ?? "tool", kind: .approval,
                                         approval: AgentApproval(kind: step.kind, prompt: step.what), asked: ts)
                    w.requests = [r]
                    w.request = r.id
                    w.question = r.headline
                } else {
                    w.question = tail?.lastText.flatMap(AgentQuestion.extract)
                }
                return w
            }
            if tail?.lastType == "assistant" { base.closing = AgentStatus.closingTail(tail?.lastText) }
            if tail?.lastType == "assistant", let q = tail?.lastText.flatMap(AgentQuestion.extract) {
                // Only the transcript says so: New, not Needs you (decision 8), until the model agrees.
                var w = base.with(.replied, detail: AgentStatus.asksDetail)
                w.guess = q
                return w
            }
            return base.with(.replied)
        default:
            return base.with(.unavailable)
        }
    }

    /// The session's own helpers (Claude Code's Agent tool), newest first, from their `.meta.json`.
    static func helpers(of parent: AgentStatus, folder: URL, now: Date) -> [AgentStatus] {
        let dir = folder.appending(path: "subagents")
        guard let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else { return [] }
        let metas = files.filter { $0.lastPathComponent.hasSuffix(".meta.json") }
        func modified(_ u: URL) -> Date { (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        let dated = metas.map { meta -> (URL, URL, Date) in
            let log = dir.appending(path: meta.lastPathComponent.replacingOccurrences(of: ".meta.json", with: ".jsonl"))
            return (meta, log, max(modified(meta), modified(log)))
        }
        .filter { now.timeIntervalSince($0.2) < AgentWindows.recent }
        .sorted { $0.2 > $1.2 }
        return dated.prefix(helperCap).compactMap { meta, log, at in
            guard let data = try? Data(contentsOf: meta), let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
            let name = meta.lastPathComponent.replacingOccurrences(of: ".meta.json", with: "")
            let finished = m["finished"] as? Bool ?? false
            let desc = (m["description"] as? String).map { AgentLogLines.one($0, max: 120) } ?? ""
            var h = AgentStatus(id: parent.id + "/" + name, source: .claude, thread: parent.thread + "/" + name, agent: "Claude Code",
                                project: parent.project, branch: parent.branch,
                                line: desc.isEmpty ? (m["agentType"] as? String ?? "Helper") : desc, state: .replied, ts: at)
            h.parentID = parent.id
            h.host = parent.host
            h.pid = parent.pid
            let ht = tail(AgentFiles.tail(log, bytes: 16 * 1024), helper: true)
            h.tail = Array(ht.lines.suffix(10))
            h.model = ht.model ?? parent.model
            if finished { return h.with(.done, detail: "Finished") }
            return parent.state == .running || now.timeIntervalSince(at) < 600 ? h.with(.running) : h.with(.replied)
        }
    }

    /// On-demand chronological conversation turns for one Claude Code session from its project JSONL transcript.
    public static func timeline(folder: URL, session: String, limit: Int = 24) -> [AgentTimelineTurn] {
        let projects = folder.appending(path: "projects")
        let dirs = (try? FileManager.default.contentsOfDirectory(at: projects, includingPropertiesForKeys: nil)) ?? []
        let targetName = session.split(separator: "/").first.map(String.init) ?? session
        guard let log = dirs.lazy.map({ $0.appending(path: targetName + ".jsonl") }).first(where: { FileManager.default.isReadableFile(atPath: $0.path) }) else {
            return []
        }
        let text = AgentFiles.tail(log, bytes: 256 * 1024)
        var turns: [AgentTimelineTurn] = []
        var pendingSteps = 0
        for (idx, rawLine) in text.split(separator: "\n").enumerated() {
            guard let data = rawLine.data(using: .utf8),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            let kind = obj["type"] as? String ?? ""
            let ts = (obj["timestamp"] as? String).flatMap(AgentDates.parse)
            guard let message = obj["message"] as? [String: Any] else { continue }
            if kind == "user" {
                let body = AgentTranscriptText.blocks(message["content"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                guard !body.isEmpty else { continue }
                turns.append(AgentTimelineTurn(id: "cc-u-\(idx)", role: .user, text: String(body.prefix(6000)), timestamp: ts, stepCount: 0))
                pendingSteps = 0
            } else if kind == "assistant" {
                if let blocks = message["content"] as? [[String: Any]] {
                    pendingSteps += blocks.filter { ($0["type"] as? String) == "tool_use" }.count
                }
                let body = AgentTranscriptText.blocks(message["content"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                guard !body.isEmpty else { continue }
                turns.append(AgentTimelineTurn(id: "cc-a-\(idx)", role: .assistant, text: String(body.prefix(6000)), timestamp: ts, stepCount: pendingSteps))
                pendingSteps = 0
            }
        }
        return turns.count > limit ? Array(turns.suffix(limit)) : turns
    }
}

extension AgentStatus {
    /// No title yet: the opening prompt is worth reading.
    var needsTitleSource: Bool {
        Self.isPlaceholderTitle(line)
    }
}
