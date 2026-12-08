// Agents, attention first (3 December 2026): the agent's own question (AgentQuestion), worktrees named by repository
// and branch (AgentWorkspace), `counterphase-agent ask` from hooks and Codex's notify, a question landing on its
// session's row, T3 Code's pending questions, log tails and helper threads, Claude Code's titles, opening prompts and
// own helpers, folding a session into its T3 Code thread, grouping helpers under their parent, the summary throttle,
// and Open by host app. Temporary folders and invented names only; no windows, no Keychain, no real agent's files.

import Testing
import Foundation
import GRDB
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// 1 December 2026, 15:00 UTC.
private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "attn-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func iso(_ minutesAgo: Double) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: now.addingTimeInterval(-minutesAgo * 60))
}

private func row(_ id: String, _ state: AgentStatus.State, minutes: Double = 1, source: AgentStatus.Source = .t3, title: String = "A task",
                 parent: String? = nil, folder: String? = nil, tail: [String] = []) -> AgentStatus {
    var s = AgentStatus(id: id, source: source, thread: id, agent: source == .t3 ? "T3 Code" : "Claude Code", project: "garden-planner",
                        line: title, state: state, ts: now.addingTimeInterval(-minutes * 60))
    s.parentID = parent
    s.folder = folder
    s.tail = tail
    return s
}

// MARK: - Questions and workspaces

@Suite struct AgentQuestionTests {
    @Test func onlyAnEndingThatAsksIsAQuestion() {
        #expect(AgentQuestion.extract("I fixed the export.\n\nShould I also update the README?") == "Should I also update the README?")
        #expect(AgentQuestion.extract("Why did it fail? The date parser.\n\nFixed and tested; all green.") == nil,
                "a question in the middle of a finished report is not a request")
        #expect(AgentQuestion.extract("Done. See https://example.com/x?y=1") == nil, "a ? in a link does not ask")
        let options = "Two ways:\n\n- Keep the old format\n- Switch to ISO dates\n\nWhich do you prefer?"
        #expect(AgentQuestion.extract(options) == "- Keep the old format\n- Switch to ISO dates\nWhich do you prefer?")
        #expect(AgentQuestion.extract("Here:\n```\nwhat?\n```\nAll done.") == nil, "code is skipped")
        #expect(AgentQuestion.extract("Please confirm the release goes out today.") != nil)
        let long = "Should I " + String(repeating: "really ", count: 100) + "go?"
        #expect(AgentQuestion.extract(long)!.unicodeScalars.count == AgentQuestion.maxLength)
    }

    @Test func worktreesAreNamedByRepositoryAndBranch() throws {
        let root = try tempDir("ws")
        let repo = root.appending(path: "seed-swap", directoryHint: .isDirectory)
        let gitDir = repo.appending(path: ".git/worktrees/t3-0219a7e7-534039f360ab4330", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: gitDir, withIntermediateDirectories: true)
        try "ref: refs/heads/main\n".write(to: repo.appending(path: ".git/HEAD"), atomically: true, encoding: .utf8)
        try "ref: refs/heads/frost-dates\n".write(to: gitDir.appending(path: "HEAD"), atomically: true, encoding: .utf8)
        let wt = root.appending(path: "t3-0219a7e7-534039f360ab4330", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: wt.appending(path: "src"), withIntermediateDirectories: true)
        try "gitdir: \(gitDir.path)\n".write(to: wt.appending(path: ".git"), atomically: true, encoding: .utf8)

        #expect(AgentWorkspace.describe(repo.path) == AgentWorkspace(project: "seed-swap", branch: "main", folder: "seed-swap", root: repo.standardizedFileURL.path))
        #expect(AgentWorkspace.describe(wt.path) == AgentWorkspace(project: "seed-swap", branch: "frost-dates", folder: "t3-0219a7e7-534039f360ab4330", root: repo.standardizedFileURL.path))
        #expect(AgentWorkspace.describe(wt.appending(path: "src").path).project == "seed-swap", "a subfolder looks upwards")
        // Without access: T3 Code's layout still names the repository.
        #expect(AgentWorkspace.describe("/nowhere/.t3/worktrees/bird-log/t3-1234abcd-99887766aa").project == "bird-log")
        #expect(AgentWorkspace.isMachineName("t3-373c4cbd-e643623f0a8ddbf1") && !AgentWorkspace.isMachineName("frost-dates"))
        var s = row("x", .running)
        s.project = "t3-373c4cbd-e643623f0a8ddbf1"
        s.branch = "t3/agents-attention"
        #expect(s.place == "t3/agents-attention", "a worktree's hash name is never shown")
    }

    @Test func theHostIsTheOutermostAppAboveTheProcess() {
        let paths: [Int32: String] = [30: "/bin/zsh", 20: "/usr/local/bin/node",
                                      10: "/Applications/Sample Code.app/Contents/Frameworks/Sample Helper.app/Contents/MacOS/Helper"]
        let parents: [Int32: Int32] = [30: 20, 20: 10, 10: 1]
        let ids = ["/Applications/Sample Code.app": "com.example.code"]
        let id = ProcessAncestry.hostBundle(30, parent: { parents[$0] }, path: { paths[$0] }, bundleID: { ids[$0] })
        #expect(id == "com.example.code")
        #expect(ProcessAncestry.hostBundle(30, skipping: ["com.example.code"], parent: { parents[$0] }, path: { paths[$0] }, bundleID: { ids[$0] }) == nil)
        #expect(ProcessAncestry.outermostApp("/Applications/A.app/Contents/B.app/x") == "/Applications/A.app")
    }
}

// MARK: - The helper's ask

@Suite struct AgentAskTests {
    func cli(_ home: URL, stdin: String = "") -> AgentCLI {
        AgentCLI(env: ["COUNTERPHASE_HOME": home.path, "COUNTERPHASE_HOST": ""], stdin: { Data(stdin.utf8) }, out: { _ in }, err: { _ in },
                 now: { now }, executable: nil)
    }

    func inbox(_ home: URL) throws -> [AgentEnvelope] {
        let dir = AgentHome(home: home).inbox
        return try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
            .compactMap { try? AgentEnvelopeCheck.decode(Data(contentsOf: $0)).get() }
    }

    @Test func aPermissionPromptAsksInTheAgentsOwnWords() throws {
        let home = try tempDir("ask")
        let payload = #"{"session_id":"s1","cwd":"/Users/example/garden-planner","notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"}"#
        #expect(cli(home, stdin: payload).run(["ask", "--agent", "claude-code", "--from-hook", "--quiet"]) == 0)
        let post = try #require(try inbox(home).first { $0.event == .post }?.post)
        #expect(post.kind == .needsInput && post.title == "Claude needs your permission to use Bash")
        #expect(post.session == "s1" && post.project == "garden-planner" && post.folder == "garden-planner")
    }

    @Test func aTurnThatEndsWithAQuestionAsksAndOneThatDoesNotIsIdle() throws {
        let dir = try tempDir("transcript")
        let transcript = dir.appending(path: "s2.jsonl")
        let asking = #"{"type":"assistant","message":{"role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"The export works.\n\nShall I open a pull request?"}]}}"#
        try ("{\"type\":\"user\",\"message\":{\"content\":\"go\"}}\n" + asking + "\n").write(to: transcript, atomically: true, encoding: .utf8)
        let home = try tempDir("ask-stop")
        let payload = #"{"session_id":"s2","cwd":"/tmp/garden","transcript_path":"\#(transcript.path)"}"#
        #expect(cli(home, stdin: payload).run(["ask", "--agent", "claude-code", "--from-hook", "--if-question", "--quiet"]) == 0)
        #expect(try inbox(home).first { $0.event == .post }?.post?.title == "Shall I open a pull request?")

        let quiet = try tempDir("ask-idle")
        let done = #"{"type":"assistant","message":{"content":[{"type":"text","text":"All done; tests pass."}]}}"#
        try (done + "\n").write(to: transcript, atomically: true, encoding: .utf8)
        #expect(cli(quiet, stdin: payload).run(["ask", "--agent", "claude-code", "--from-hook", "--if-question", "--quiet"]) == 0)
        let e = try inbox(quiet)
        #expect(!e.contains { $0.event == .post } && e.first { $0.event == .status }?.status?.state == .idle)
    }

    @Test func codexNotifyPassesItsTurnAsAnArgument() throws {
        let home = try tempDir("notify")
        let turn = #"{"type":"agent-turn-complete","thread-id":"c-7","cwd":"/tmp/bird-log","last-assistant-message":"Counted 41 arrivals.\n\nDo you want the chart too?"}"#
        #expect(cli(home).run(["ask", "--agent", "codex", "--from-hook", "--if-question", "--quiet", turn]) == 0)
        let post = try #require(try inbox(home).first { $0.event == .post }?.post)
        #expect(post.title == "Do you want the chart too?" && post.session == "c-7" && post.project == "bird-log")
    }

    @Test func askByHandNeedsAQuestion() throws {
        let home = try tempDir("hand")
        #expect(cli(home).run(["ask", "Which colour for the seed packets?", "--agent", "garden-bot"]) == 0)
        #expect(try inbox(home).first { $0.event == .post }?.post?.kind == .needsInput)
        #expect(cli(home).run(["ask", "--agent", "garden-bot"]) == 1)
    }
}

// MARK: - Pushed questions

@Suite struct PushedQuestionTests {
    @Test func aQuestionLandsOnItsSessionsRowAndWorkClearsIt() throws {
        let h = try PushHarness()
        h.helper("install", "claude-code")
        h.engine.drain()
        h.engine.allow("claude-code")
        h.helper("status", "working", "--agent", "claude-code", "--from-hook", "--quiet",
                 stdin: #"{"session_id":"s1","cwd":"/Users/example/seed-swap/t3-0219a7e7-534039f360ab4330"}"#)
        h.helper("ask", "--agent", "claude-code", "--from-hook", "--quiet",
                 stdin: #"{"session_id":"s1","cwd":"/Users/example/seed-swap/t3-0219a7e7-534039f360ab4330","message":"Which branch should I merge into?"}"#,
                 at: now.addingTimeInterval(5))
        h.engine.drain()
        let s = try #require(PushStatusBook.load(from: h.store).rows["claude:s1"]?.status)
        #expect(s.state == .needsYou && s.question == "Which branch should I merge into?" && s.request != nil)
        #expect(s.folder == "t3-0219a7e7-534039f360ab4330", "the worktree folder travels to match a T3 Code thread")
        #expect(s.place == "seed-swap", "named by the folder above; its machine name is never shown")

        h.helper("status", "working", "--agent", "claude-code", "--session", "s1", at: now.addingTimeInterval(9))
        h.engine.drain()
        let after = try #require(PushStatusBook.load(from: h.store).rows["claude:s1"]?.status)
        #expect(after.state == .running && after.question == nil)
    }
}

// MARK: - Readers

@MainActor @Suite struct T3ActivityRefreshTests {
    @Test func readingOffsetFollowsOnlyTheSameVisibleRow() {
        let viewport = CGRect(x: 0, y: 200, width: 500, height: 300)
        let before = AgentReadingAnchor(id: "t3:helper", frame: CGRect(x: 0, y: 250, width: 500, height: 40))
        let moved = AgentReadingAnchor(id: before.id, frame: before.frame.offsetBy(dx: 0, dy: -80))
        #expect(moved.offset(from: before, viewport: viewport) == 120)
        #expect(before.offset(from: before, viewport: viewport) == nil)
        #expect(moved.offset(from: before, viewport: viewport.offsetBy(dx: 0, dy: 300)) == nil)
        #expect(AgentReadingAnchor(id: "t3:other", frame: moved.frame).offset(from: before, viewport: viewport) == nil)
    }

    @Test(arguments: ["completed", "failed"])
    func finishingParentAndHelperKeepsSelectedHelper(result: String) async throws {
        let path = try AttentionReaderTests.t3Fixture()
        defer { try? FileManager.default.removeItem(at: path.deletingLastPathComponent()) }
        let source = AgentSourceSettings(t3: GrantedPath(path: path.path))
        let db = try DatabaseQueue(path: path.path)
        defer { try? db.close() }
        try await db.write { db in
            try db.execute(sql: "DELETE FROM orchestration_v2_projection_runtime_requests")
            try db.execute(sql: """
                INSERT INTO orchestration_v2_projection_turn_items
                VALUES ('helper-update', 'helper', 1, 'assistant_message', 'completed', ?, '{"text":"The date parser accepts leap days."}')
                """, arguments: [iso(1)])
        }
        let model = AgentsModel(now: { now })
        model.load = { AgentSnapshot.read(source, now: now, calendar: .current) }
        await model.refresh()
        let key = KnownAgent.t3Code.key
        model.selectAgent(key)
        let parent = try #require(model.runningActivity(of: key).first)
        model.toggleHelpers(parent.id)
        let original = try #require(model.activityHelpers(of: parent.id, inLatest: false).first)
        model.selectActivity(original, parent: parent, inLatest: false)
        let helper = try #require(model.selected)
        #expect(helper.tail == ["The date parser accepts leap days."])

        try await db.write { db in
            try db.execute(sql: """
                UPDATE orchestration_v2_projection_runs
                SET status = CASE WHEN thread_id = 'helper' THEN ? ELSE 'completed' END, completed_at = ?
                WHERE thread_id IN ('main', 'helper')
                """, arguments: [result, iso(0)])
        }
        await model.refresh()

        #expect(model.selectedID == helper.id)
        #expect(model.selected?.state == (result == "failed" ? .stopped : .replied))
        #expect(model.selected?.tail == helper.tail)
        #expect(model.runningActivity(of: key).map(\.id) == [parent.id])
        #expect(model.activityHelpers(of: parent.id, inLatest: false).map(\.id) == [helper.id])
        #expect(model.activityHelpers(of: parent.id, inLatest: true).isEmpty)
        #expect(model.page.scrollTarget == nil)

        model.selectAgent(KnownAgent.codex.key)
        #expect(model.selectedID == nil)
        #expect(model.runningActivity(of: key).isEmpty)
        #expect(model.activityHelpers(of: parent.id, inLatest: true).map(\.id) == [helper.id])
    }

    @Test func selectedLatestHelperSurvivesANewerFinishAndBoundedSnapshot() throws {
        let key = KnownAgent.t3Code.key
        let parent = row("t3:parent", .replied, minutes: 5)
        let helper = row("t3:helper", .replied, parent: parent.id, tail: ["The frost dates are correct."])
        let other = row("t3:new", .replied, minutes: 0)
        let model = AgentsModel(snapshot: AgentSnapshot(items: [parent, helper]), now: { now })
        model.selectAgent(key)
        #expect(model.latestCodingActivity(of: key)?.id == parent.id)
        model.selectActivity(helper, parent: parent, inLatest: true)

        var cappedHelper = helper
        cappedHelper.tail = []
        model.show(AgentSnapshot(items: [other, parent, cappedHelper]))
        #expect(model.latestCodingActivity(of: key)?.id == parent.id)
        #expect(model.selected?.tail == helper.tail)

        model.show(AgentSnapshot())
        #expect(model.selectedRow?.key == key)
        #expect(model.latestCodingActivity(of: key)?.id == parent.id)
        #expect(model.activityHelpers(of: parent.id, inLatest: true).map(\.id) == [helper.id])
        #expect(model.selectedID == helper.id)
        #expect(model.selected?.tail == helper.tail)
        #expect(model.page.scrollTarget == nil)

        model.show(AgentSnapshot(items: [other]))
        model.selectHistory()
        #expect(model.selectedID == nil)
        #expect(model.latestCodingActivity(of: key)?.id == other.id)
    }

    @Test func finishedHelpersFollowTheirParentBeyondRecent() throws {
        let path = try AttentionReaderTests.t3Fixture()
        defer { try? FileManager.default.removeItem(at: path.deletingLastPathComponent()) }
        let db = try DatabaseQueue(path: path.path)
        try db.write { db in
            try db.execute(sql: """
                UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = 'helper';
                UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE thread_id = 'helper'
                """, arguments: [iso(3 * 24 * 60), iso(3 * 24 * 60)])
        }
        try db.close()

        let statuses = try T3StateReader.read(path: path.path, now: now)
        let model = AgentsModel(snapshot: AgentSnapshot(items: statuses), now: { now })
        let helper = try #require(model.activityHelpers(of: "t3:main", inLatest: false).first)
        #expect(helper.id == "t3:helper" && helper.state == .replied)
        #expect(AgentTier.of(helper, now: now) == nil)
    }
}

@Suite struct AttentionReaderTests {
    static func t3Fixture() throws -> URL {
        let dir = try tempDir("t3")
        let path = dir.appending(path: "statev2.sqlite")
        let q = try DatabaseQueue(path: path.path)
        try q.write { db in
            try db.execute(sql: """
                CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
                CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
                  status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL);
                CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
                  kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
                CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
                  type TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
                CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL);
                INSERT INTO projection_projects VALUES ('p1', 'garden-planner', '/tmp/garden');
                """)
            func thread(_ id: String, _ title: String, updated: Double, payload: String) throws {
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p1', ?, ?, ?, NULL, NULL, ?)",
                               arguments: [id, title, iso(updated + 5), iso(updated), payload])
            }
            func run(_ thread: String, _ status: String, done: Double?) throws {
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 1, ?, ?, ?, '{}')",
                               arguments: [thread + "-1", thread, status, iso(30), done.map(iso)])
            }
            var n = 0
            func item(_ thread: String, _ type: String, _ payload: String) throws {
                n += 1
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, 'completed', ?, ?)",
                               arguments: ["i\(n)", thread, n, type, iso(10), payload])
            }
            try thread("main", "Plan the frost-date export", updated: 2, payload: #"{"worktreePath":"/x/.t3/worktrees/garden-planner/t3-aaaa1111-bbbb2222"}"#)
            try run("main", "running", done: nil)
            try db.execute(sql: "INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('r1', 'main', 'user_input', 'pending', ?, '{}')", arguments: [iso(2)])
            try item("main", "user_message", #"{"text":"Export the frost dates"}"#)
            try item("main", "command_execution", #"{"input":"swift test --filter Frost"}"#)
            try item("main", "file_change", #"{"fileName":"/x/Sources/Export.swift"}"#)
            try item("main", "reasoning", #"{"text":"hidden thoughts"}"#)
            try item("main", "user_input_request", #"{"requestId":"r1","questions":[{"question":"CSV or JSON for the export?"}]}"#)
            try thread("helper", "Check the date parser", updated: 3,
                       payload: #"{"lineage":{"relationshipToParent":"subagent","parentThreadId":"main"}}"#)
            try run("helper", "running", done: nil)
            try thread("asked", "Tidy the seed list", updated: 20, payload: "{}")
            try run("asked", "completed", done: 20)
            try item("asked", "assistant_message", #"{"text":"Sorted by month.\n\nWould you like me to group by family as well?"}"#)
        }
        try q.close()
        return path
    }

    @Test func t3QuestionsTailsAndHelpers() throws {
        let items = try T3StateReader.read(path: Self.t3Fixture().path, now: now)
        let by = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        let main = try #require(by["t3:main"])
        #expect(main.state == .needsYou && main.question == "CSV or JSON for the export?")
        #expect(main.tail == ["You: Export the frost dates", "Ran swift test --filter Frost", "Changed Export.swift", "Asked you a question"],
                "reasoning is left out; newest last")
        #expect(main.folder == "t3-aaaa1111-bbbb2222" && main.host == .t3Code)
        #expect(by["t3:helper"]?.parentID == "t3:main")
        let asked = try #require(by["t3:asked"])
        #expect(asked.state == .replied && asked.guess == "Would you like me to group by family as well?" && asked.detail == "Asks you",
                "a finished turn whose last message asks something is a guess: New, not Needs you (decision 8)")
    }

    @Test func claudeTitlesOpeningsQuestionsAndHelpers() throws {
        let root = try tempDir("claude")
        let sessions = root.appending(path: "sessions"), project = root.appending(path: "projects/-tmp-seed-swap")
        try FileManager.default.createDirectory(at: sessions, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: project.appending(path: "s-a/subagents"), withIntermediateDirectories: true)
        func session(_ pid: Int, _ id: String, _ status: String) throws {
            try #"{"pid":\#(pid),"sessionId":"\#(id)","cwd":"/tmp/seed-swap","status":"\#(status)","updatedAt":\#(Int(now.timeIntervalSince1970 - 60) * 1000),"entrypoint":"cli"}"#
                .write(to: sessions.appending(path: "\(pid).json"), atomically: true, encoding: .utf8)
        }
        try session(201, "s-a", "idle")
        try [#"{"type":"summary","summary":"Seed swap sign-up form"}"#,
             #"{"type":"user","message":{"content":"Build the sign-up form"}}"#,
             #"{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Form is in.\n\nShould the email field be required?"}]}}"#]
            .joined(separator: "\n").write(to: project.appending(path: "s-a.jsonl"), atomically: true, encoding: .utf8)
        try #"{"agentType":"Explore","description":"Find the form styles","finished":true}"#
            .write(to: project.appending(path: "s-a/subagents/agent-x1.meta.json"), atomically: true, encoding: .utf8)
        try #"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"Found them"}]}}"#
            .write(to: project.appending(path: "s-a/subagents/agent-x1.jsonl"), atomically: true, encoding: .utf8)
        try session(202, "s-b", "busy")
        try [#"{"type":"user","message":{"content":"Make the swap calendar printable"}}"#,
             #"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm run build"}}]}}"#]
            .joined(separator: "\n").write(to: project.appending(path: "s-b.jsonl"), atomically: true, encoding: .utf8)

        let items = try ClaudeCodeReader.read(folder: root, now: now, isAlive: { _ in true })
        let by = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        let a = try #require(by["claude:s-a"])
        #expect(a.title == "Seed swap sign-up form" && a.state == .replied && a.guess == "Should the email field be required?",
                "only the transcript says it asks: New, not Needs you (decision 8)")
        #expect(a.project == "seed-swap" && a.host == .terminal && a.pid == 201)
        let helper = try #require(by["claude:s-a/agent-x1"])
        #expect(helper.parentID == "claude:s-a" && helper.line == "Find the form styles" && helper.state == .done)
        #expect(helper.tail == ["Found them"])
        let b = try #require(by["claude:s-b"])
        #expect(b.needsTitle && b.opening == "Make the swap calendar printable" && b.title == "Make the swap calendar printable")
        #expect(b.lastActivity == "Ran npm run build" && b.state == .running)
    }
}

// MARK: - Folding, grouping, summaries, Open

@Suite struct AttentionModelTests {
    @Test func aSessionFoldsIntoItsT3ThreadWithItsQuestion() {
        let thread = row("t3:main", .running, minutes: 3, title: "Plan the export", folder: "t3-aaaa1111-bbbb2222")
        var session = row("claude:s1", .needsYou, minutes: 1, source: .claude, title: "Waiting for your approval", folder: "t3-aaaa1111-bbbb2222")
        session.question = "Claude needs your permission to use Bash"
        let helper = row("claude:s1/agent-1", .running, source: .claude, title: "Read the parser", parent: "claude:s1")
        var orphan = row("claude:s9", .running, source: .claude, title: "x", folder: "t3-cccc")
        orphan.host = .t3Code
        let out = AgentSnapshot.merge([thread, session, helper, orphan], t3Covers: true)
        let by = Dictionary(uniqueKeysWithValues: out.map { ($0.id, $0) })
        #expect(Set(by.keys) == ["t3:main", "claude:s1/agent-1"], "the session is its thread; a T3-hosted session with no thread is left out")
        #expect(by["t3:main"]?.state == .needsYou && by["t3:main"]?.question == "Claude needs your permission to use Bash")
        #expect(by["t3:main"]?.title == "Plan the export")
        #expect(by["claude:s1/agent-1"]?.parentID == "t3:main", "its helpers move under the thread")
    }

    @MainActor @Test func helpersSitUnderTheirParentAndOneWaitingIsRaised() {
        let m = AgentsModel(snapshot: AgentSnapshot(items: [
            row("t3:p", .running, title: "Ship the reader fix"),
            row("t3:h1", .running, title: "Run the tests", parent: "t3:p"),
            row("t3:h2", .done, title: "Read the logs", parent: "t3:p"),
            row("t3:h3", .needsYou, title: "Check the merge", parent: "t3:p"),
        ], configured: true), now: { now })
        let tiers = Dictionary(uniqueKeysWithValues: m.tiers.map { ($0.tier, $0.items.map(\.id)) })
        #expect(tiers[.running] == ["t3:p"] && tiers[.needsYou] == ["t3:h3"])
        #expect(m.helperLine(of: "t3:p") == "3 helpers: 1 working, 1 waiting on you, 1 done")
        #expect(m.parentTitle(m.tiers.first { $0.tier == .needsYou }!.items[0]) == "Ship the reader fix")
        #expect(!m.rows.contains { $0.id == "t3:h1" })
        m.toggleHelpers("t3:p")
        #expect(m.rows.map(\.id).contains("t3:h1"), "an open parent's helpers join the keys' rows")
    }

    @Test func summariesOnlyWhenTheTailChangedAndNotTooOften() {
        let s = row("t3:a", .running, tail: ["Ran swift test"])
        var book = AgentSummaryBook()
        #expect(AgentSummaryPlan.due([s], book: book, now: now).map(\.id) == ["t3:a"])
        book.entries["t3:a"] = AgentSummaryEntry(digest: AgentSummaryPlan.digest(s), text: "Running the tests", at: now)
        #expect(AgentSummaryPlan.due([s], book: book, now: now.addingTimeInterval(600)).isEmpty, "same activity: nothing to write")
        var changed = s
        changed.tail.append("Edited Export.swift")
        #expect(AgentSummaryPlan.due([changed], book: book, now: now.addingTimeInterval(30)).isEmpty, "at most once a minute")
        #expect(AgentSummaryPlan.due([changed], book: book, now: now.addingTimeInterval(61)).count == 1)
        #expect(AgentSummaryPlan.shown(changed, book: book, now: now.addingTimeInterval(60)) == "Running the tests")
        #expect(AgentSummaryPlan.shown(changed, book: book, now: now.addingTimeInterval(400)) == nil, "then the rule's line")
        #expect(AgentSummaryPlan.shown(changed, book: book, now: now.addingTimeInterval(400), pending: true) == "Running the tests",
                "kept while a new one loads")
        #expect(AgentSummaryPlan.due([row("t3:d", .done, tail: ["x"])], book: AgentSummaryBook(), now: now).isEmpty)
        #expect(AgentSummaryPlan.clean("\"Merging the fix; tests running.\"\nMore") == "Merging the fix; tests running")
    }

    @MainActor @Test func theModelWritesStatusLinesAndTitles() async {
        var untitled = row("claude:u", .running, source: .claude, title: "(untitled)", tail: ["Ran npm run build"])
        untitled.opening = "Make the swap calendar printable please"
        let m = AgentsModel(snapshot: AgentSnapshot(items: [untitled], configured: true), now: { now })
        m.summarise = { input in input.lines.isEmpty ? nil : "Building the calendar" }
        m.nameThread = { _, _ in "Printable swap calendar." }
        var saved: AgentSummaryBook?
        m.saveBook = { saved = $0 }
        m.scheduleModelWork()
        for _ in 0..<200 where saved == nil { await Task.yield() }
        let s = m.tiers.flatMap(\.items).first { $0.id == "claude:u" }
        #expect(s?.title == "Printable swap calendar" && s?.summary == "Building the calendar")
        #expect(m.statusLine(s!) == "Building the calendar")
    }

    @MainActor @Test func openBringsTheHostAppForward() {
        var activated: [URL] = []
        let apps = ["com.t3tools.t3code": URL(fileURLWithPath: "/Applications/T3.app"), "com.apple.Terminal": URL(fileURLWithPath: "/Applications/Terminal.app"),
                    "com.mitchellh.ghostty": URL(fileURLWithPath: "/Applications/Ghostty.app")]
        let opener = AgentAppOpener(appURL: { apps[$0] }, running: { ["com.mitchellh.ghostty"] }, owner: { _ in nil }, activate: { activated.append($0) })
        #expect(opener.open(.t3Code, pid: nil) == nil && activated.last?.lastPathComponent == "T3.app")
        #expect(opener.open(.terminal, pid: 42) == nil && activated.last?.lastPathComponent == "Ghostty.app", "the terminal that is open")
        #expect(opener.open(.app("com.example.none"), pid: nil) != nil)

        let m = AgentsModel(snapshot: AgentSnapshot(items: [{ var s = row("t3:x", .running); s.host = .t3Code; return s }()], configured: true), now: { now })
        var asked: [AgentHost] = []
        m.openApp = { host, _ in asked.append(host); return nil }
        m.open(m.tiers[0].items[0])
        #expect(asked == [.t3Code])
    }

    @MainActor @Test func aT3CodeChatOpensOnThatChat() throws {
        let link = try #require(AgentLinks.t3Thread(environment: "env-1", thread: "thread:task%3Aa/b"))
        #expect(link.absoluteString == "t3code://threads/env-1/thread:task%253Aa%2Fb")
        #expect(AgentLinks.isT3Thread(link) && !AgentLinks.isT3Thread(AgentLinks.t3App))
        #expect(AgentLinks.t3Thread(environment: "", thread: "x") == nil)

        var s = row("t3:x", .replied); s.host = .t3Code; s.link = link
        let m = AgentsModel(snapshot: AgentSnapshot(items: [s], configured: true), now: { now })
        var opened: [URL] = [], asked: [AgentHost] = []
        m.openAppLink = { opened.append($0) }
        m.openApp = { host, _ in asked.append(host); return nil }
        m.open(m.tiers[0].items[0])
        #expect(opened == [link] && asked.isEmpty, "the chat, not just the app")
    }

    @Test func theHookSnippetsAsk() throws {
        let json = AttentionHooks.snippet(.claudeCode)
        let obj = try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        let hooks = try #require(obj["hooks"] as? [String: Any])
        #expect(Set(hooks.keys) == ["Notification", "Stop", "UserPromptSubmit"])
        #expect(json.contains("ask --agent claude-code --from-hook --if-question") && json.contains("ask --agent claude-code --from-hook --quiet"))
        #expect(AttentionHooks.codexNotify.hasPrefix("notify = [") && AttentionHooks.codexNotify.contains("\"--if-question\""))
    }
}
