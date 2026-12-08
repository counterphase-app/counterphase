// What agents finished (migration "agent-history-1", 4 December 2026): one short line per workstream per local day,
// kept 30 days on this Mac. A later finish the same day replaces the line and its time and counts a turn. Only the
// short line, the workstream's name, the time and a reference are kept: never a reply, a question, a log or a body;
// opening a line reads the live thing. Nothing here is synced.

import Foundation
import GRDB

public struct AgentHistoryEntry: Sendable, Hashable, Identifiable {
    /// The agent's row key ("hermes", "t3code").
    public var agent: String
    /// The workstream: a chat's id, "request:<id>".
    public var stream: String
    /// The local day, "2026-12-04".
    public var day: String
    public var ts: Date
    /// The short line (at most 110 characters).
    public var line: String
    /// The workstream's name, dim beside the line (at most 120); "" for a request, whose prompt is not copied.
    public var title: String
    /// What opening it reads: the chat or request id (at most 300).
    public var ref: String
    /// Finishes that day.
    public var projectRoot: String?
    public var chatTitle: String?
    public var turns: Int

    public var id: String { "\(agent)|\(stream)|\(day)" }

    public static let lineMax = 110, titleMax = 120, refMax = 300
    /// Kept this long, whatever is shown.
    public static let keep: TimeInterval = 30 * 86_400
    public static let cap = 2_000

    public init(agent: String, stream: String, day: String, ts: Date, line: String, title: String = "", ref: String, turns: Int = 1, projectRoot: String? = nil, chatTitle: String? = nil) {
        self.agent = agent; self.stream = stream; self.day = day; self.ts = ts
        self.line = String(line.prefix(Self.lineMax)); self.title = String(title.prefix(Self.titleMax)); self.ref = String(ref.prefix(Self.refMax))
        self.projectRoot = projectRoot
        self.chatTitle = chatTitle.map { String($0.prefix(Self.titleMax)) }
        self.turns = turns
    }

    /// "2026-12-04" in `calendar`'s time zone.
    public static func day(_ d: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

extension CounterphaseStore {
    /// Writes finishes: a new workstream-day adds a row; a later finish replaces its line, time and reference and
    /// counts a turn; the same finish again (same time) only refreshes its line (the line-writer's line arrives after the
    /// answer) and counts nothing; an older one changes nothing. Then prunes past 30 days and the cap.
    public func recordAgentHistory(_ entries: [AgentHistoryEntry], now: Date) throws {
        guard !entries.isEmpty else { return }
        try db.write { db in
            for e in entries {
                try db.execute(sql: """
                    INSERT INTO agent_history(agent, stream, day, ts, line, title, ref, turns, project_root, chat_title) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                    ON CONFLICT(agent, stream, day) DO UPDATE SET
                      line = excluded.line, title = excluded.title, ref = excluded.ref, ts = excluded.ts,
                      project_root = coalesce(excluded.project_root, agent_history.project_root), chat_title = coalesce(excluded.chat_title, agent_history.chat_title),
                      turns = turns + (excluded.ts > agent_history.ts)
                    WHERE excluded.ts >= agent_history.ts
                    """, arguments: [e.agent, e.stream, e.day, Int64(e.ts.timeIntervalSince1970), e.line, e.title, e.ref, e.projectRoot, e.chatTitle])
            }
            try Self.pruneAgentHistory(db, now: now)
        }
    }

    static func pruneAgentHistory(_ db: Database, now: Date) throws {
        try db.execute(sql: "DELETE FROM agent_history WHERE ts < ?", arguments: [Int64(now.timeIntervalSince1970 - AgentHistoryEntry.keep)])
        try db.execute(sql: """
            DELETE FROM agent_history WHERE rowid IN (SELECT rowid FROM agent_history ORDER BY ts DESC LIMIT -1 OFFSET ?)
            """, arguments: [AgentHistoryEntry.cap])
    }

    /// Prunes on its own (after launch).
    public func pruneAgentHistory(now: Date) throws { try db.write { try Self.pruneAgentHistory($0, now: now) } }

    /// Lines since `since`, newest first.
    public func agentHistory(since: Date) throws -> [AgentHistoryEntry] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM agent_history WHERE ts >= ? ORDER BY ts DESC", arguments: [Int64(since.timeIntervalSince1970)])
                .map { r in
                    AgentHistoryEntry(agent: r["agent"], stream: r["stream"], day: r["day"], ts: Date(timeIntervalSince1970: TimeInterval(r["ts"] as Int64)),
                                      line: r["line"], title: r["title"], ref: r["ref"], turns: r["turns"], projectRoot: r["project_root"], chatTitle: r["chat_title"])
                }
        }
    }

    /// One line (Remove from history).
    public func deleteAgentHistory(agent: String, stream: String, day: String) throws {
        try db.write { try $0.execute(sql: "DELETE FROM agent_history WHERE agent = ? AND stream = ? AND day = ?", arguments: [agent, stream, day]) }
    }

    /// Settings → Storage → Agent history: Clear.
    public func clearAgentHistory() throws { try db.write { try $0.execute(sql: "DELETE FROM agent_history") } }

    public func agentHistoryCount() throws -> Int { try db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM agent_history") ?? 0 } }
}
