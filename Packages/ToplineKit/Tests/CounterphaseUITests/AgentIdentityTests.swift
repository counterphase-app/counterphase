// Which agent, on which model (7 December 2026): the model each source reports (Claude Code transcripts, Codex rows
// and rollouts, T3 Code threads, hooks), ids as short names, machine and tab names never used as titles, approvals
// that say what they want, and the Brief card's line "Claude Code · Opus 5.5 · place · asked 16:14".
// Every id, name, path and text here is invented.

import Testing
import Foundation
import GRDB
import CounterphaseAgentKit
import CounterphaseCore
@testable import CounterphaseUI

private let now = MailFixtures.now

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "identity-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func iso(_ minutesAgo: Double) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: now.addingTimeInterval(-minutesAgo * 60))
}

// MARK: - Names

@Suite struct AgentModelNameTests {
    @Test(arguments: [
        ("claude-opus-5-5", "Opus 5.5"), ("claude-fable-5-2", "Fable 5.2"), ("claude-sonnet-5-5", "Sonnet 5.5"),
        ("claude-haiku-5-5", "Haiku 5.5"), ("gpt-6.2-sol", "GPT-6.2 Sol"), ("gemini-4-neon", "Gemini 4 Neon"),
        ("claude-opus-5-5[1m]", "Opus 5.5"), ("us.anthropic.claude-sonnet-5-5-v1:0", "Sonnet 5.5"),
        ("claude-haiku-5-5-20261001", "Haiku 5.5"), ("anthropic/claude-opus-5-5", "Opus 5.5"),
        ("claude-3-5-sonnet-20241022", "Claude 3.5 Sonnet"), ("gpt-4o", "GPT-4o"), ("qwen3-coder-30b", "Qwen3 Coder 30b"),
    ])
    func idsBecomeShortNames(_ id: String, _ name: String) {
        #expect(AgentModelFormat.display(id) == name)
    }

    @Test func nothingOrASyntheticIdIsNoName() {
        #expect(AgentModelFormat.display(nil) == nil && AgentModelFormat.display("  ") == nil && AgentModelFormat.display("<synthetic>") == nil)
    }

    @Test func whoNamesTheAgentAndItsModel() {
        var s = AgentStatus(id: "claude:s1", source: .claude, agent: "Claude Code", project: "seed-swap", line: "Sort the seeds", state: .running, ts: now)
        #expect(s.who == "Claude Code")
        s.model = "claude-opus-5-5"
        #expect(s.who == "Claude Code · Opus 5.5")
    }
}

// MARK: - Titles

@Suite struct MachineTitleTests {
    @Test func theMacsOwnNamesAndTabDefaultsAreNotTitles() {
        let owner: Set<String> = ["sampleuser", "samples-mac-mini"]
        #expect(AgentWorkspace.isMachineName("sampleuser-74", owner: owner))
        #expect(AgentWorkspace.isMachineName("sampleuser", owner: owner))
        #expect(AgentWorkspace.isMachineName("Samples-Mac-mini.local", owner: owner))
        #expect(AgentWorkspace.isMachineName("samples-mac-mini (2)", owner: owner))
        #expect(AgentWorkspace.isMachineName("sampleuser@samples-mac-mini: ~/Code/app", owner: owner))
        #expect(!AgentWorkspace.isMachineName("seed-swap", owner: owner) && !AgentWorkspace.isMachineName("release-2", owner: owner),
                "a repository or branch with a number is still a name")
        for t in ["zsh", "~/Code/seed-swap", "✳ Claude Code", "Ghostty", "-bash"] { #expect(AgentWorkspace.isDefaultTabTitle(t), "\(t)") }
        #expect(!AgentWorkspace.isDefaultTabTitle("Plan the shell rewrite"))
    }

    @Test func aCountedNameIsAPlaceholderTitle() {
        for t in ["otheruser-74", "session-3", "zsh", "✳ Claude Code", "t3-0219a7e7-534039f360ab4330"] {
            #expect(AgentStatus.isPlaceholderTitle(t), "\(t)")
        }
        for t in ["Sort the seed list", "Fix 2 tests", "Release 2.1 notes"] { #expect(!AgentStatus.isPlaceholderTitle(t), "\(t)") }
    }

    @Test func aMachineTitleFallsBackToThePromptThenTheProject() {
        var s = AgentStatus(id: "claude:s1", source: .claude, agent: "Claude Code", project: "seed-swap", line: "otheruser-74", state: .needsYou, ts: now)
        #expect(s.needsTitleSource && s.ownTitle == "Chat in seed-swap")
        s.opening = "Check the containers on the lab box"
        #expect(s.ownTitle == "Check the containers on the lab box")
    }

    @Test func claudeCodeReadsTheOpeningForAMachineNamedSession() throws {
        let root = try tempDir("claude-title")
        let fm = FileManager.default
        try fm.createDirectory(at: root.appending(path: "sessions"), withIntermediateDirectories: true)
        try fm.createDirectory(at: root.appending(path: "projects/-x-seed-swap"), withIntermediateDirectories: true)
        try #"{"pid":42,"sessionId":"s-m","cwd":"/x/seed-swap","name":"otheruser-74","status":"busy","updatedAt":1796137000000}"#
            .write(to: root.appending(path: "sessions/42.json"), atomically: true, encoding: .utf8)
        try """
            {"type":"user","message":{"role":"user","content":"Check the containers on the lab box"}}
            {"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"text","text":"Looking."}]}}
            """.write(to: root.appending(path: "projects/-x-seed-swap/s-m.jsonl"), atomically: true, encoding: .utf8)
        let s = try #require(try ClaudeCodeReader.read(folder: root, now: now, isAlive: { _ in true }).first)
        #expect(s.title == "Check the containers on the lab box" && s.model == "claude-opus-5-5")
    }
}

// MARK: - Models, per source

@Suite struct AgentModelSourceTests {
    @Test func claudeCodeUsesTheNewestAssistantModel() {
        let t = ClaudeCodeReader.tail("""
            {"type":"assistant","message":{"model":"claude-sonnet-5-5","content":[{"type":"text","text":"First"}]}}
            {"type":"user","message":{"content":"go on"}}
            {"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"text","text":"Second"}]}}
            {"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"No response requested."}]}}
            """)
        #expect(t.model == "claude-opus-5-5", "it can change mid-session; synthetic lines name no model")
        #expect(AgentTranscripts.lastModel("""
            {"type":"assistant","message":{"model":"claude-sonnet-5-5"}}
            {"type":"assistant","message":{"model":"claude-fable-5-2"}}
            """) == "claude-fable-5-2")
    }

    @Test func codexReadsTheThreadRowAndTheNewestTurn() throws {
        let dir = try tempDir("codex")
        let rollout = dir.appending(path: "rollout.jsonl")
        try """
            {"type":"turn_context","payload":{"model":"gpt-6.2-sol","cwd":"/x/bird-log"}}
            {"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Counted."}]}}
            {"type":"turn_context","payload":{"model":"gpt-6.2-sol-mini","cwd":"/x/bird-log"}}
            """.write(to: rollout, atomically: true, encoding: .utf8)
        let state = try DatabaseQueue(path: dir.appending(path: "state_5.sqlite").path)
        let at = Int64(now.timeIntervalSince1970 - 120)
        try state.write { db in
            try db.execute(sql: """
                CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, updated_at INTEGER, source TEXT, cwd TEXT, title TEXT,
                  archived INTEGER NOT NULL DEFAULT 0, archived_at INTEGER, git_branch TEXT, thread_source TEXT, originator TEXT, model TEXT);
                """)
            try db.execute(sql: "INSERT INTO threads VALUES ('c1', ?, ?, 'cli', '/x/bird-log', 'Count arrivals', 0, NULL, 'main', 'user', 'codex-tui', 'gpt-6.2-sol')",
                           arguments: [rollout.path, at])
            try db.execute(sql: "INSERT INTO threads VALUES ('c2', '', ?, 'cli', '/x/bird-log', 'Map nests', 0, NULL, 'main', 'user', 'codex-tui', 'gemini-4-neon')",
                           arguments: [at])
        }
        try state.close()
        let history = try DatabaseQueue(path: dir.appending(path: "thread_history_1.sqlite").path)
        try history.write { db in
            try db.execute(sql: "CREATE TABLE thread_turns (thread_id TEXT, rollout_ordinal INTEGER, status TEXT, started_at INTEGER, completed_at INTEGER)")
            try db.execute(sql: "INSERT INTO thread_turns VALUES ('c1', 1, 'completed', ?, ?), ('c2', 1, 'completed', ?, ?)", arguments: [at, at, at, at])
        }
        try history.close()
        let by = Dictionary(uniqueKeysWithValues: try CodexReader.read(folder: dir, now: now).map { ($0.thread, $0) })
        #expect(by["c1"]?.model == "gpt-6.2-sol-mini", "the rollout's newest turn wins over the thread row")
        #expect(by["c2"]?.model == "gemini-4-neon" && by["c2"]?.modelName == "Gemini 4 Neon")
    }

    @Test func t3CodeReadsTheThreadsModelSelection() throws {
        let dir = try tempDir("t3")
        let path = dir.appending(path: "statev2.sqlite")
        let q = try DatabaseQueue(path: path.path)
        try q.write { db in
            try db.execute(sql: """
                CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
                CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
                  status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL);
                """)
            try db.execute(sql: "INSERT INTO orchestration_v2_projection_threads VALUES ('th', 'p', 'Plan the export', ?, ?, NULL, NULL, ?)",
                           arguments: [iso(5), iso(2), #"{"modelSelection":{"model":"claude-fable-5-2","providerInstanceId":"claude"}}"#])
            try db.execute(sql: "INSERT INTO orchestration_v2_projection_runs VALUES ('r', 'th', 1, 'running', ?, NULL, '{}')", arguments: [iso(2)])
        }
        try q.close()
        let s = try #require(try T3StateReader.read(path: path.path, now: now).first)
        #expect(s.model == "claude-fable-5-2" && s.who == "T3 Code · Fable 5.2")
    }

    @Test func aReaderRowLendsItsModelToAPushedRow() {
        var pushed = AgentStatus(id: "claude:s1", source: .claude, agent: "Claude Code", project: "seed-swap", line: "Sort", state: .needsYou,
                                 ts: now)
        var read = pushed
        read.ts = now.addingTimeInterval(-60)
        read.model = "claude-opus-5-5"
        pushed.fill(from: read)
        #expect(pushed.model == "claude-opus-5-5")
    }
}

// MARK: - Approvals

@Suite struct AgentApprovalTests {
    @Test func linesSayWhatItWantsApproved() {
        #expect(AgentApprovalLine.line(kind: "command", what: "ssh m2 'pct list'") == "Wants to run: ssh m2 'pct list'")
        #expect(AgentApprovalLine.line(kind: "file-change", what: "/x/lab/CONTEXT.md") == "Wants to edit: CONTEXT.md")
        #expect(AgentApprovalLine.line(kind: "web", what: "https://example.com/docs") == "Wants to open: example.com")
        #expect(AgentApprovalLine.line(kind: "tool", what: "") == "Waiting for your approval")
        let step = AgentApprovalLine.step(tool: "mcp__lab__restart_guest", input: [:])
        #expect(step.kind == "tool" && AgentApprovalLine.line(kind: step.kind, what: step.what) == "Wants to use: restart_guest")
    }

    @Test func claudeCodeWaitingAtAToolStepIsAnApproval() {
        let t = ClaudeCodeReader.tail("""
            {"type":"assistant","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"ssh m2 'pct list'"}}]}}
            """)
        let s = ClaudeCodeReader.classify(.init(sessionId: "s1", cwd: "/x/lab", status: "idle", updatedAt: now.timeIntervalSince1970 * 1000), tail: t, now: now)
        #expect(s.state == .needsYou && s.detail == "Waiting for approval")
        let r = s.requests.first
        #expect(r?.kind == .approval && r?.approval?.prompt == "ssh m2 'pct list'")
        #expect(s.question == "Wants to run: ssh m2 'pct list'" && AgentQuestionCard.kindLabel(r!) == "Approval")
    }

    @Test func aHooksPermissionPromptBecomesAnApprovalWithItsStep() throws {
        let h = try PushHarness()
        h.helper("install", "claude-code")
        h.engine.drain()
        h.engine.allow("claude-code")
        let transcript = try tempDir("hook").appending(path: "s1.jsonl")
        try """
            {"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","id":"tu9","name":"Edit","input":{"file_path":"/x/lab/CONTEXT.md","old_string":"a","new_string":"b"}}]}}
            """.write(to: transcript, atomically: true, encoding: .utf8)
        // A notification with no tool: the transcript's last tool step says what it wants.
        h.helper("ask", "--agent", "claude-code", "--from-hook", "--quiet",
                 stdin: #"{"session_id":"s1","cwd":"/x/lab","notification_type":"permission_prompt","message":"Claude needs your permission to use Edit","transcript_path":"\#(transcript.path)"}"#)
        // A permission request with its tool input.
        h.helper("ask", "--agent", "claude-code", "--from-hook", "--quiet",
                 stdin: #"{"session_id":"s2","cwd":"/x/lab","hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"ssh m2 'pct list'"}}"#)
        h.engine.drain()
        let rows = PushStatusBook.load(from: h.store).rows
        let one = try #require(rows["claude:s1"]?.status)
        #expect(one.requests.first?.kind == .approval && one.question == "Wants to edit: CONTEXT.md" && one.model == "claude-opus-5-5")
        #expect(one.who == "Claude Code · Opus 5.5" && one.detail == "Waiting for approval")
        let two = try #require(rows["claude:s2"]?.status)
        #expect(two.requests.first?.approval?.prompt == "ssh m2 'pct list'" && two.question == "Wants to run: ssh m2 'pct list'")
        #expect(AgentQuestionCard.kindLabel(two.requests[0]) == "Approval")
    }

    @Test func anOlderHooksWordsAreAnApprovalNotAQuestion() {
        let row = PushedStatus(id: "claude:s1", source: .claude, thread: "s1", agent: "Claude Code", project: "lab", line: "Asks you a question",
                               state: .needsYou, detail: "Needs your input", ts: now, link: nil, request: "e1", hooked: true, owner: "claude-code",
                               question: "Waiting for your approval")
        let s = row.status
        #expect(s.requests.first?.kind == .approval && AgentQuestionCard.kindLabel(s.requests[0]) == "Approval")
        var asks = row
        asks.question = "Which branch should I merge into?"
        #expect(asks.status.requests.first?.kind == .question && AgentQuestionCard.kindLabel(asks.status.requests[0]) == "Question")
    }

    @Test func aBareHookApprovalTakesTheReadersStep() {
        let bare = PushedStatus(id: "claude:s1", source: .claude, thread: "s1", agent: "Claude Code", project: "lab", line: "otheruser-74",
                                state: .needsYou, detail: "Needs your input", ts: now, link: nil, request: "e1", hooked: false, owner: "claude-code",
                                question: "Waiting for your approval").status
        var read = AgentStatus(id: "claude:s1", source: .claude, agent: "Claude Code", project: "lab", line: "otheruser-74", state: .needsYou,
                               ts: now.addingTimeInterval(-30))
        read.requests = [AgentRequest(id: "tu1", kind: .approval, approval: AgentApproval(kind: "command", prompt: "ssh m2 'pct list'"))]
        read.model = "claude-opus-5-5"
        let merged = AgentSnapshot.merge([bare, read]).first!
        #expect(merged.question == "Wants to run: ssh m2 'pct list'" && merged.model == "claude-opus-5-5")
    }
}

// MARK: - The Brief card

@Suite struct BriefAgentCardTests {
    @MainActor @Test func theCardNamesTheAgentItsModelThePlaceAndTheTime() {
        var s = AgentStatus(id: "claude:s1", source: .claude, agent: "Claude Code", project: "lab", branch: "master", line: "otheruser-74",
                            state: .needsYou, ts: now)
        s.model = "claude-opus-5-5"
        s.opening = "Check the containers on the lab box"
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let r = AgentRequest(id: "tu1", kind: .approval, approval: AgentApproval(kind: "command", prompt: "ssh m2 'pct list'"),
                             asked: now.addingTimeInterval(-60))
        let meta = AgentQuestionCard.meta(s, r, now: now, calendar: cal)
        #expect(meta.hasPrefix("Claude Code · Opus 5.5 · lab · master · asked "))
        #expect(s.ownTitle == "Check the containers on the lab box", "never the machine name")
        #expect(r.headline == "Wants to run: ssh m2 'pct list'")
    }
}
