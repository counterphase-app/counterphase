// R3-A Agents: the Codex and Claude Code readers on invented fixture databases and files, T3 Code schema drift and
// freshness, the state mapping (Replied is never done), hook lines and their merge, Mark done persistence, the Brief's
// filter, and the hook snippets run through jq. Every id, title, folder and text here is invented.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "r3a-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

/// 1 December 2026, 15:00 UTC.
private let now = Date(timeIntervalSince1970: 1_796_137_200)
private func secs(_ minutesAgo: Double) -> Int64 { Int64(now.timeIntervalSince1970 - minutesAgo * 60) }
private let secret = "PRIVATE-PROMPT-TEXT"

private func noSecret(_ items: [AgentStatus]) -> Bool {
    items.allSatisfy { s in ![s.line, s.detail, s.project, s.branch, s.agent].contains { $0.contains(secret) } }
}

// MARK: - Codex

@Suite struct CodexReaderTests {
    /// `state_5.sqlite` and `thread_history_1.sqlite` with the columns the reader uses, plus the ones it must not read.
    static func fixture(history: Bool = true, driftThreads: Bool = false, driftHistory: Bool = false) throws -> URL {
        let dir = try tempDir("codex")
        let state = try DatabaseQueue(path: dir.appending(path: "state_5.sqlite").path)
        try state.write { db in
            try db.execute(sql: """
                CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT,
                  cwd TEXT, title TEXT, archived INTEGER NOT NULL DEFAULT 0, archived_at INTEGER, \(driftThreads ? "" : "git_branch TEXT,")
                  first_user_message TEXT, preview TEXT, updated_at_ms INTEGER, thread_source TEXT, originator TEXT)
                """)
            func thread(_ id: String, _ title: String, updated: Double, source: String = "cli", threadSource: String? = "user",
                        originator: String = "codex-tui", archived: Bool = false) throws {
                let cols = driftThreads ? "" : "git_branch, "
                try db.execute(sql: """
                    INSERT INTO threads (id, rollout_path, created_at, updated_at, source, cwd, title, archived, archived_at, \(cols)
                      first_user_message, preview, updated_at_ms, thread_source, originator)
                    VALUES (?, '/tmp/rollout.jsonl', ?, ?, ?, '/Users/reader/Code/bird-log', ?, ?, ?, \(driftThreads ? "" : "'count-arrivals',") ?, ?, ?, ?, ?)
                    """, arguments: [id, secs(updated + 10), secs(updated), source, title, archived ? 1 : 0, archived ? secs(updated) : nil,
                                     secret, secret, secs(updated) * 1000, threadSource, originator])
            }
            try thread("c-replied", "Count the spring arrivals", updated: 30)
            try thread("c-running", "Add a nest box map", updated: 2)
            try thread("c-failed", "Fix the export", updated: 50)
            try thread("c-interrupted", "Rename the tables", updated: 60)
            try thread("c-archived", "Old cleanup", updated: 90, archived: true)
            try thread("c-stale", "Long job", updated: 20 * 60)
            try thread("c-sub", "A helper", updated: 3, source: #"{"subagent":{"thread_spawn":{"depth":1}}}"#, threadSource: "subagent")
            try thread("c-guardian", "Review", updated: 3, threadSource: "guardian_review")
            try thread("c-t3", "Started from T3", updated: 3, originator: "T3 Code")
            try thread("c-noturn", "Never ran", updated: 3)
        }
        try state.close()
        guard history else { return dir }
        let h = try DatabaseQueue(path: dir.appending(path: "thread_history_1.sqlite").path)
        try h.write { db in
            try db.execute(sql: """
                CREATE TABLE thread_turns (thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, rollout_ordinal INTEGER NOT NULL,
                  \(driftHistory ? "state" : "status") TEXT NOT NULL, error_json TEXT, started_at INTEGER, completed_at INTEGER);
                CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_json TEXT);
                """)
            try db.execute(sql: "INSERT INTO thread_items VALUES ('c-replied', 't1', ?)", arguments: [secret])
            func turn(_ thread: String, _ ordinal: Int, _ status: String, started: Double, completed: Double?) throws {
                try db.execute(sql: "INSERT INTO thread_turns VALUES (?, ?, ?, ?, NULL, ?, ?)",
                               arguments: [thread, "\(thread)-\(ordinal)", ordinal, status, secs(started), completed.map(secs)])
            }
            try turn("c-replied", 1, "inProgress", started: 200, completed: nil)   // an older turn does not count
            try turn("c-replied", 2, "completed", started: 40, completed: 30)
            try turn("c-running", 1, "inProgress", started: 2, completed: nil)
            try turn("c-failed", 1, "failed", started: 55, completed: 50)
            try turn("c-interrupted", 1, "interrupted", started: 65, completed: 60)
            try turn("c-stale", 1, "inProgress", started: 20 * 60, completed: nil)
            try turn("c-sub", 1, "inProgress", started: 3, completed: nil)
        }
        try h.close()
        return dir
    }

    @Test func readsThreadsAndTurnStatesWithoutText() throws {
        let items = try CodexReader.read(folder: Self.fixture(), now: now)
        let byID = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        #expect(Set(byID.keys) == ["codex:c-replied", "codex:c-running", "codex:c-failed", "codex:c-interrupted", "codex:c-archived", "codex:c-stale"])
        let replied = try #require(byID["codex:c-replied"])
        #expect(replied.state == .replied && replied.detail == "Finished")
        #expect(replied.agent == "Codex" && replied.project == "bird-log" && replied.branch == "count-arrivals")
        #expect(replied.line == "Count the spring arrivals" && replied.link == nil)
        #expect(byID["codex:c-running"]?.state == .running)
        #expect(byID["codex:c-failed"]?.state == .stopped)
        #expect(byID["codex:c-interrupted"]?.state == .replied && byID["codex:c-interrupted"]?.detail == "Stopped early")
        #expect(byID["codex:c-archived"]?.state == .done)
        #expect(byID["codex:c-stale"]?.state == .unavailable)
        #expect(noSecret(items))
    }

    @Test func missingHistoryMeansStatusUnavailable() throws {
        let items = try CodexReader.read(folder: Self.fixture(history: false), now: now)
        #expect(!items.isEmpty)
        #expect(items.filter { $0.state != .done }.allSatisfy { $0.state == .unavailable && $0.detail == "Status unavailable" })
        let drifted = try CodexReader.read(folder: Self.fixture(driftHistory: true), now: now)
        #expect(drifted.filter { $0.state != .done }.allSatisfy { $0.state == .unavailable })
    }

    @Test func threadSchemaDriftIsReportedPlainly() throws {
        let dir = try Self.fixture(driftThreads: true)
        #expect(throws: AgentReadError.schema("Codex threads")) { try CodexReader.read(folder: dir, now: now) }
        let snap = AgentSnapshot.read(AgentSourceSettings(codex: GrantedPath(path: dir.path)), now: now, calendar: .current)
        #expect(snap.items.isEmpty)
        #expect(snap.problems == ["Codex: Status unavailable. Its storage format has changed, so Counterphase stopped reading it."])
    }
}

// MARK: - Claude Code

@Suite struct ClaudeCodeReaderTests {
    static func fixture() throws -> URL {
        let root = try tempDir("claude")
        let sessions = root.appending(path: "sessions"), project = root.appending(path: "projects/-Users-reader-Code-recipe-site")
        try FileManager.default.createDirectory(at: sessions, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        func session(_ pid: Int, _ id: String, status: String, minutes: Double, entrypoint: String = "cli") throws {
            let json = """
                {"pid":\(pid),"sessionId":"\(id)","cwd":"/Users/reader/Code/recipe-site","name":"tidy-styles","status":"\(status)",
                 "statusUpdatedAt":\(secs(minutes) * 1000),"updatedAt":\(secs(minutes) * 1000),"entrypoint":"\(entrypoint)","kind":"interactive",
                 "messagingSocketPath":"/tmp/x.sock","peerFeatures":[]}
                """
            try json.write(to: sessions.appending(path: "\(pid).json"), atomically: true, encoding: .utf8)
        }
        func log(_ id: String, _ lines: [String]) throws {
            try (lines.joined(separator: "\n") + "\n").write(to: project.appending(path: "\(id).jsonl"), atomically: true, encoding: .utf8)
        }
        try session(101, "s-waiting", status: "idle", minutes: 3)
        try log("s-waiting", [
            #"{"type":"user","gitBranch":"print-styles","message":{"role":"user","content":"\#(secret)"}}"#,
            #"{"type":"custom-title","customTitle":"Tidy the print stylesheet"}"#,
            #"{"type":"assistant","gitBranch":"print-styles","message":{"role":"assistant","stop_reason":"tool_use","content":[{"type":"text","text":"\#(secret)"}]}}"#,
            "not json",
        ])
        try session(102, "s-replied", status: "idle", minutes: 20)
        try log("s-replied", [
            #"{"type":"assistant","gitBranch":"main","message":{"stop_reason":"end_turn","content":"\#(secret)"}}"#,
        ])
        try session(103, "s-busy", status: "busy", minutes: 1)
        try session(104, "s-gone", status: "busy", minutes: 1)
        try session(105, "s-t3", status: "busy", minutes: 1, entrypoint: "t3-code")
        try "{\"unexpected\":true}".write(to: sessions.appending(path: "106.json"), atomically: true, encoding: .utf8)
        return root
    }

    @Test func readsLiveSessionsAndOnlyMetadataKeys() throws {
        let items = try ClaudeCodeReader.read(folder: Self.fixture(), now: now, isAlive: { $0 != 104 })
        let byID = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        #expect(Set(byID.keys) == ["claude:s-waiting", "claude:s-replied", "claude:s-busy", "claude:s-t3"])
        #expect(byID["claude:s-t3"]?.host == .t3Code && byID["claude:s-busy"]?.host == .terminal, "Open knows the host")
        let waiting = try #require(byID["claude:s-waiting"])
        #expect(waiting.state == .needsYou && waiting.line == "Tidy the print stylesheet" && waiting.branch == "print-styles")
        #expect(waiting.project == "recipe-site" && waiting.agent == "Claude Code")
        #expect(abs(waiting.ts.timeIntervalSince(now.addingTimeInterval(-180))) < 1)
        #expect(byID["claude:s-replied"]?.state == .replied && byID["claude:s-replied"]?.line == "tidy-styles")
        #expect(byID["claude:s-busy"]?.state == .running)
        #expect(noSecret(items))
    }

    @Test func tailKeepsTheLastValues() {
        let t = ClaudeCodeReader.tail("""
            {"type":"assistant","gitBranch":"a","message":{"stop_reason":"tool_use"}}
            {"type":"user","gitBranch":"b","message":{"content":"x"}}
            """)
        #expect(t.branch == "b" && t.title == nil && t.lastType == "user" && t.lastStop == nil)
        #expect(t.lines == ["You: x"], "the owner's prompt is a log line; an assistant line with no text adds none")
    }

    @Test func unreadableSessionsAreSchemaDrift() throws {
        let root = try tempDir("claude-drift")
        try FileManager.default.createDirectory(at: root.appending(path: "sessions"), withIntermediateDirectories: true)
        try #"{"pid":1,"state":"idle"}"#.write(to: root.appending(path: "sessions/1.json"), atomically: true, encoding: .utf8)
        #expect(throws: AgentReadError.schema("Claude Code sessions")) { try ClaudeCodeReader.read(folder: root, now: now, isAlive: { _ in true }) }
    }
}

// MARK: - T3 Code drift and freshness

@Suite struct T3DriftTests {
    @Test func missingRunsTableIsSchemaDrift() throws {
        let dir = try tempDir("t3-drift")
        let path = dir.appending(path: "statev2.sqlite")
        let q = try DatabaseQueue(path: path.path)
        try q.write { try $0.execute(sql: """
            CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, updated_at TEXT,
              archived_at TEXT, deleted_at TEXT)
            """) }
        try q.close()
        #expect(throws: AgentReadError.schema("T3 Code threads or runs")) { try T3StateReader.read(path: path.path, now: now) }
        let snap = AgentSnapshot.read(AgentSourceSettings(t3: GrantedPath(path: dir.path)), now: now, calendar: .current)
        #expect(snap.problems == ["T3 Code: Status unavailable. Its storage format has changed, so Counterphase stopped reading it."])
    }

    @Test func withoutTheLatestChangesNothingIsTrusted() {
        let row = T3StateReader.Row(id: "x", title: "Plant list", updated: AgentDates.iso(now.addingTimeInterval(-60)), archived: nil,
                                    project: "garden-planner", branch: "main", prNumber: "42", prURL: nil, status: "running", done: nil, asks: [])
        let fresh = T3StateReader.classify([row], now: now, fresh: true)
        #expect(fresh.first?.state == .running && fresh.first?.pullRequest == "#42" && fresh.first?.branch == "main")
        let stale = T3StateReader.classify([row], now: now, fresh: false)
        #expect(stale.first?.state == .unavailable && stale.first?.detail.hasPrefix("Status unavailable") == true)
        var asks = row
        asks.asks = ["user_input"]
        #expect(T3StateReader.classify([asks], now: now).first?.detail == "Asks a question")
    }

    @Test func aFailedRunSaysWhyItStopped() {
        var row = T3StateReader.Row(id: "x", title: "Plant list", updated: AgentDates.iso(now.addingTimeInterval(-60)), archived: nil,
                                    project: "garden-planner", branch: "main", prNumber: nil, prURL: nil, status: "failed",
                                    done: AgentDates.iso(now.addingTimeInterval(-60)), asks: [])
        #expect(T3StateReader.classify([row], now: now).first?.detail == "The run failed")
        row.failureClass = "usage_limit"
        row.failureTitle = "Usage limit reached"
        #expect(T3StateReader.classify([row], now: now).first?.detail == "Stopped: usage limit reached")
        row.retryAt = now.addingTimeInterval(3_600)
        #expect(T3StateReader.classify([row], now: now).first?.detail.contains("· resets") == true)
        row.failureClass = nil; row.retryAt = nil
        row.failureTitle = "Provider error"
        #expect(T3StateReader.classify([row], now: now).first?.detail == "Stopped: provider error")
    }
}

// MARK: - State mapping, hooks, merge

@Suite struct AgentStateMappingTests {
    @Test func wordsMapToStatesAndAFinishedTurnIsNeverDone() {
        let cases: [(String, AgentStatus.State)] = [
            ("idle", .replied), ("replied", .replied), ("interrupted", .replied), ("ended", .replied),
            ("awaiting_review", .needsYou), ("awaiting-review", .needsYou), ("needs_you", .needsYou),
            ("failed", .stopped), ("error", .stopped), ("running", .running), ("busy", .running),
            ("finished", .done), ("completed", .done),
        ]
        for (word, state) in cases { #expect(AgentStatus.State(word: word) == state, "\(word)") }
        #expect(AgentStatus(id: "x", agent: "A", project: "", line: "L", state: .replied, ts: now).detail == "Finished")
    }

    @Test func hookLinesNeedNoTextAndCarryRequests() {
        let text = """
            {"source":"claude-code","session":"s-1","state":"needs_you","kind":"question","request":"s-1-100","project":"recipe-site","ts":1796137000}
            {"source":"codex","session":"c-1","state":"idle","ts":1796137100}
            {"agent":"Hermes","task":"review","state":"awaiting_review","line":"Drafts to check","ts":1796137100}
            {"agent":"Hermes","state":"idle","ts":1796137100}
            """
        let r = AgentDropFolder.parse(text, file: "hooks")
        #expect(r.skipped == 1)   // a non-hook line still needs a line
        let byID = Dictionary(uniqueKeysWithValues: r.items.map { ($0.id, $0) })
        let q = byID["claude:s-1"]
        #expect(q?.state == .needsYou && q?.agent == "Claude Code" && q?.line == "Asks you a question" && q?.detail == "Asks a question")
        #expect(q?.request == "s-1-100" && q?.hooked == true && q?.doneKey == "claude:s-1")
        #expect(byID["codex:c-1"]?.state == .replied && byID["codex:c-1"]?.line == "Replied")
        #expect(byID["drop:hermes:review"]?.state == .needsYou && byID["drop:hermes:review"]?.detail == "Awaiting your review")
    }

    @Test func hookAndReaderMergeNewestStateWithTheReadersTitle() {
        let reader = AgentStatus(id: "claude:s-1", source: .claude, thread: "s-1", agent: "Claude Code", project: "recipe-site",
                                 branch: "print-styles", line: "Tidy the print stylesheet", state: .running, ts: now.addingTimeInterval(-300))
        var hook = AgentStatus(id: "claude:s-1", source: .claude, thread: "s-1", agent: "Claude Code", project: "recipe-site",
                               line: "Waiting for your approval", state: .needsYou, ts: now.addingTimeInterval(-60), request: "r1")
        hook.hooked = true
        let merged = AgentSnapshot.merge([reader, hook])
        #expect(merged.count == 1)
        #expect(merged[0].state == .needsYou && merged[0].line == "Tidy the print stylesheet" && merged[0].branch == "print-styles")
        // An older hook line loses to a newer reader state.
        hook.ts = now.addingTimeInterval(-600)
        #expect(AgentSnapshot.merge([reader, hook])[0].state == .running)
    }
}

// MARK: - Mark done, Brief, dismissal by request

@MainActor @Suite struct AgentsModelR3ATests {
    func item(_ id: String, _ state: AgentStatus.State, _ minutes: Double, request: String? = nil) -> AgentStatus {
        AgentStatus(id: "t3:" + id, source: .t3, thread: id, agent: "T3 Code", project: "garden-planner", line: id, state: state,
                    ts: now.addingTimeInterval(-minutes * 60), request: request)
    }

    @Test func briefShowsOnlyUnresolvedRequestsAndStopped() {
        let items = [item("ask", .needsYou, 5), item("stop", .stopped, 30), item("run", .running, 1), item("reply", .replied, 10),
                     item("done", .done, 10), item("unknown", .unavailable, 10), item("old-stop", .stopped, 60 * 30)]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { now })
        #expect(m.briefItems.map(\.thread) == ["ask", "stop"])
        #expect(m.tiers.map(\.tier) == [.needsYou, .running, .unavailable, .recent])
        m.dismiss(items[0])
        #expect(m.briefItems.map(\.thread) == ["stop"])
    }

    @Test func markDonePersistsAndNewerActivityBringsItBack() throws {
        let store = try CounterphaseStore.inMemory()
        let reply = item("reply", .replied, 10)
        let m = AgentsModel(snapshot: AgentSnapshot(items: [reply, item("ask", .needsYou, 5)], configured: true), now: { now })
        m.saveDone = { try? store.markAgentDone(source: $0.rawValue, thread: $1, at: $2) }
        m.recentExpanded = true
        m.markDone(m.briefItems[0])
        #expect(m.briefItems.isEmpty)
        #expect(m.tiers.map(\.tier) == [.recent])
        #expect(Set(m.tiers[0].items.map(\.state)) == [.replied, .done])
        // A new model (a relaunch) reads the marks back from the store.
        let marks = try store.agentDoneMarks(now: now)
        #expect(marks.keys.sorted() == ["t3:ask"])
        let again = AgentsModel(snapshot: AgentSnapshot(items: [item("ask", .needsYou, 5)], configured: true), doneMarks: marks, now: { now })
        #expect(again.briefItems.isEmpty && again.tiers[0].items[0].detail == "Marked done")
        // The agent asks again later: back under Needs you.
        let later = AgentsModel(snapshot: AgentSnapshot(items: [item("ask", .needsYou, -5)], configured: true), doneMarks: marks,
                                now: { now.addingTimeInterval(600) })
        #expect(later.briefItems.map(\.thread) == ["ask"])
        // Old marks are forgotten; unmark removes one.
        try store.unmarkAgentDone(source: "t3", thread: "ask")
        #expect(try store.agentDoneMarks(now: now).isEmpty)
    }

    @Test func aNewRequestBringsADismissedRowBack() {
        let first = item("ask", .needsYou, 5, request: "r1")
        let m = AgentsModel(snapshot: AgentSnapshot(items: [first], configured: true), now: { now })
        m.dismiss(first)
        #expect(m.briefItems.isEmpty)
        m.show(AgentSnapshot(items: [item("ask", .needsYou, 6, request: "r2")], configured: true))
        #expect(m.briefItems.count == 1)
    }

    @Test func recentHoldsAtMostFiveAndAgesOut() {
        let items = (0..<8).map { item("r\($0)", .replied, Double($0) * 60) } + [item("old", .replied, 60 * 49)]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { now })
        #expect(m.tiers.first { $0.tier == .recent }?.items.map(\.thread) == ["r0", "r1", "r2", "r3", "r4"])
        #expect(m.rows.isEmpty)
    }
}

// MARK: - Hook snippets

@Suite struct AgentHookSnippetTests {
    @Test(arguments: AgentHooks.Agent.allCases)
    func snippetIsValidJSONWithCommandHooks(_ agent: AgentHooks.Agent) throws {
        let text = AgentHooks.snippet(agent, folder: "/Users/reader/Agents/it's status")
        let obj = try #require(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        let hooks = try #require(obj["hooks"] as? [String: [[String: [[String: String]]]]])
        let expected: Set = agent == .claudeCode ? ["UserPromptSubmit", "PostToolUse", "Notification", "Stop", "SessionEnd"]
                                                 : ["UserPromptSubmit", "PostToolUse", "PermissionRequest", "Stop"]
        #expect(Set(hooks.keys) == expected)
        for (_, groups) in hooks {
            let h = try #require(groups.first?["hooks"]?.first)
            #expect(h["type"] == "command")
            let cmd = try #require(h["command"])
            #expect(cmd.hasPrefix("jq -c '") && cmd.hasSuffix("2>/dev/null || true"))
            #expect(cmd.contains(#"'/Users/reader/Agents/it'\''s status/\#(agent.logFile)'"#))
            #expect(!cmd.contains(".message") && !cmd.contains(".prompt") && !cmd.contains("transcript"))
        }
    }

    /// Runs each hook command with jq on invented hook input and reads the lines back as the app would.
    @Test(arguments: AgentHooks.Agent.allCases)
    func commandsAppendLinesTheDropFolderReads(_ agent: AgentHooks.Agent) throws {
        guard FileManager.default.isExecutableFile(atPath: "/usr/bin/jq") else { return }
        let dir = try tempDir("hooks")
        let input: [String: String] = [
            "session_id": "sess-1", "cwd": "/Users/reader/Code/garden-planner", "hook_event_name": "x",
            "notification_type": "permission_prompt", "message": secret, "prompt": secret, "transcript_path": "/tmp/\(secret)",
        ]
        let stdin = try JSONSerialization.data(withJSONObject: input)
        for e in AgentHooks.events(agent) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/sh")
            p.arguments = ["-c", AgentHooks.command(agent, e, folder: dir.path)]
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = "/usr/bin:/bin"
            p.environment = env
            let pipe = Pipe(), out = Pipe()
            p.standardInput = pipe
            p.standardOutput = out
            try p.run()
            pipe.fileHandleForWriting.write(stdin)
            try pipe.fileHandleForWriting.close()
            p.waitUntilExit()
            #expect(p.terminationStatus == 0)
            #expect(out.fileHandleForReading.readDataToEndOfFile().isEmpty)   // nothing printed: no hook decision
        }
        let text = try String(contentsOf: dir.appending(path: agent.logFile), encoding: .utf8)
        #expect(!text.contains(secret))
        let lines = text.split(separator: "\n")
        #expect(lines.count == AgentHooks.events(agent).count)
        let parsed = AgentDropFolder.parse(text, file: agent.rawValue)
        #expect(parsed.skipped == 0)
        // Every line is the same session; the last event decides.
        #expect(parsed.items.count == 1)
        let item = try #require(parsed.items.first)
        #expect(item.id == (agent == .claudeCode ? "claude:sess-1" : "codex:sess-1") && item.project == "garden-planner")
        let needs = text.split(separator: "\n").map { AgentDropFolder.status(String($0), file: "x") }
            .compactMap { $0 }.filter { $0.state == .needsYou }
        #expect(needs.count == 1 && needs[0].request?.hasPrefix("sess-1-") == true && needs[0].detail == "Waiting for approval")
    }
}

// MARK: - Live schemas (opt-in, prints counts only)

@Suite struct AgentLiveSchemaTests {
    /// With COUNTERPHASE_R3A_LIVE=1, reads this Mac's real T3 Code, Codex and Claude Code state read-only and prints only
    /// counts per state, never titles or other contents.
    @Test func realSourcesReadOrDegradeGracefully() throws {
        guard ProcessInfo.processInfo.environment["COUNTERPHASE_R3A_LIVE"] == "1" else { return }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let s = AgentSourceSettings(t3: GrantedPath(path: home.appending(path: ".t3/userdata").path),
                                    codex: GrantedPath(path: home.appending(path: ".codex").path),
                                    claude: GrantedPath(path: home.appending(path: ".claude").path))
        let snap = AgentSnapshot.read(s, now: Date(), calendar: .current)
        var counts: [String: Int] = [:]
        for i in snap.items { counts["\(i.source.rawValue)/\(i.state.rawValue)", default: 0] += 1 }
        print("R3A-LIVE counts:", counts.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " "))
        print("R3A-LIVE problems:", snap.problems.count)
        #expect(snap.problems.isEmpty)
    }
}
