// R3-A: threads the user marked done in the Agents tab (table `agent_done`, migration "r3a-agent-done"). Keyed by
// source ("t3", "codex", "claude", "drop") and the thread id; the time lets newer activity bring a thread back.

import Foundation
import GRDB

extension CounterphaseStore {
    /// Marks a thread done now, replacing an earlier mark.
    public func markAgentDone(source: String, thread: String, at: Date) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO agent_done(source, thread_id, marked) VALUES (?, ?, ?)
                ON CONFLICT(source, thread_id) DO UPDATE SET marked = excluded.marked
                """, arguments: [source, thread, Int64(at.timeIntervalSince1970)])
        }
    }

    public func unmarkAgentDone(source: String, thread: String) throws {
        try db.write { try $0.execute(sql: "DELETE FROM agent_done WHERE source = ? AND thread_id = ?", arguments: [source, thread]) }
    }

    /// "source:thread" → when it was marked done. Marks older than `keep` are forgotten.
    public func agentDoneMarks(now: Date, keep: TimeInterval = 30 * 86_400) throws -> [String: Double] {
        try db.write { db in
            try db.execute(sql: "DELETE FROM agent_done WHERE marked < ?", arguments: [Int64(now.timeIntervalSince1970 - keep)])
            var out: [String: Double] = [:]
            for row in try Row.fetchAll(db, sql: "SELECT source, thread_id, marked FROM agent_done") {
                let source: String = row["source"], thread: String = row["thread_id"], marked: Int64 = row["marked"]
                out[source + ":" + thread] = Double(marked)
            }
            return out
        }
    }
}
