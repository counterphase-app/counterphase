// Agent questions (docs/proposals/2026-12-04-agent-questions-fable.md; MEMORY.md 2026-12-04 "Agent questions decisions"):
// requests read in full, the three states, the question card's rules, replies to T3 Code and Hermes with a 5-second Undo,
// and History lines. Synthetic questions, temporary folders and invented names only; no windows, no Keychain, no network.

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
    let url = FileManager.default.temporaryDirectory.appending(path: "aq-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func iso(_ minutesAgo: Double) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: now.addingTimeInterval(-minutesAgo * 60))
}

/// A T3 Code store with one thread per entry of `requests`: (thread, [(request id, kind, turn item payload)]).
func t3Store(_ threads: [(String, [(String, String, String)])], resolved: [String] = []) throws -> URL {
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
        var n = 0
        for (thread, reqs) in threads {
            try db.execute(sql: "INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p1', ?, ?, ?, NULL, NULL, '{}')",
                           arguments: [thread, "Planting calendar", iso(10), iso(2)])
            try db.execute(sql: "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 1, 'running', ?, NULL, '{}')",
                           arguments: [thread + "-1", thread, iso(30)])
            for (id, kind, payload) in reqs {
                n += 1
                let status = resolved.contains(id) ? "resolved" : "pending"
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, ?, ?, ?, ?)",
                               arguments: [id, thread, kind, status, iso(3), #"{"responseCapability":{"type":"live"}}"#])
                let type = kind == "user_input" ? "user_input_request" : kind == "approval" ? "approval_request" : "secret_request"
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, 'waiting', ?, ?)",
                               arguments: ["i\(n)", thread, n, type, iso(3), payload])
            }
        }
    }
    try q.close()
    return path
}

// MARK: - Slice 2: requests in full

@Suite struct AgentRequestReadingTests {
    static let frost = #"""
    {"type":"user_input_request","requestId":"r1","questions":[{"id":"q-frost","header":"Frost","question":"Which frost table should the calendar use?","multiSelect":false,
      "options":[{"label":"Regional averages","description":"Works offline"},{"label":"Nearest station","description":"More exact"},{"label":"Both, with a switch"}]}]}
    """#

    @Test func repeatedQuestionIdsAreNotAnswerableAndDoNotTrap() {
        let q = AgentRequestQuestion(id: "q", text: "Which one?", options: [AgentRequestOption(label: "A")])
        let r = AgentRequest(id: "r", kind: .question, questions: [q, q])
        #expect(!r.answerable, "answers are keyed by question id")
        #expect(QuestionDraft().answers(r).isEmpty)
    }

    @Test func aQuestionWithThreeOptionsIsReadInFull() throws {
        let items = try T3StateReader.read(path: t3Store([("t1", [("r1", "user_input", Self.frost)])]).path, now: now)
        let s = try #require(items.first { $0.id == "t3:t1" })
        #expect(s.state == .needsYou && s.request == "r1")
        let r = try #require(s.requests.first)
        #expect(r.kind == .question && r.answerable && !r.clipped)
        #expect(r.questions.map(\.id) == ["q-frost"] && r.questions[0].header == "Frost")
        #expect(r.questions[0].options.map(\.label) == ["Regional averages", "Nearest station", "Both, with a switch"])
        #expect(r.questions[0].options[0].description == "Works offline")
        #expect(s.question == "Which frost table should the calendar use?", "the row's words are the first question")
    }

    @Test func twoQuestionsAndMultiSelect() throws {
        let p = #"{"type":"user_input_request","requestId":"r2","questions":[{"id":"a","question":"Name the file?","options":[{"label":"notes.txt"},{"label":"draft.txt"}]},{"id":"b","question":"Which sections?","multiSelect":true,"options":[{"label":"Intro"},{"label":"Body"},{"label":"End"}]}]}"#
        let s = try #require(try T3StateReader.read(path: t3Store([("t2", [("r2", "user_input", p)])]).path, now: now).first)
        let r = try #require(s.requests.first)
        #expect(r.questions.count == 2 && !r.questions[0].multiSelect && r.questions[1].multiSelect)
    }

    @Test func twoRequestsOnOneThreadAreBothKept() throws {
        let a = #"{"type":"user_input_request","requestId":"r3","questions":[{"id":"x","question":"First?"}]}"#
        let b = #"{"type":"user_input_request","requestId":"r4","questions":[{"id":"y","question":"Second?"}]}"#
        let s = try #require(try T3StateReader.read(path: t3Store([("t3", [("r3", "user_input", a), ("r4", "user_input", b)])]).path, now: now).first)
        #expect(Set(s.requests.map(\.id)) == ["r3", "r4"])
    }

    @Test func anApprovalIsReadWholeAndNeverAnswerable() throws {
        let long = String(repeating: "swift run export-seeds --out build/exports ", count: 40)
        let p = #"{"type":"approval_request","requestId":"r5","requestKind":"command","prompt":"\#(long)","reason":"Clear old exports"}"#
        let s = try #require(try T3StateReader.read(path: t3Store([("t5", [("r5", "approval", p)])]).path, now: now).first)
        let r = try #require(s.requests.first)
        #expect(r.kind == .approval && r.approval?.prompt == long && r.approval?.reason == "Clear old exports")
        #expect(!r.answerable, "approvals stay in the agent's own app for this release")
        #expect(s.detail == "Waiting for approval")
    }

    @Test func aSecretRequestHasNoReplyRoute() throws {
        let p = #"{"type":"secret_request","requestId":"r6","label":"Registry token","reason":"To publish"}"#
        let s = try #require(try T3StateReader.read(path: t3Store([("t6", [("r6", "secret", p)])]).path, now: now).first)
        let r = try #require(s.requests.first)
        #expect(r.kind == .secret && !r.answerable && r.secret?.label == "Registry token")
        #expect(s.detail == "Needs private input")
    }

    @Test func aDriftedPayloadIsClippedNotGuessed() {
        let r = AgentRequestParse.t3(item: "{not json", kind: "user_input", requestID: "r7", created: nil)
        #expect(r?.clipped == true && r?.answerable == false)
        let cut = AgentRequestParse.t3(item: Self.frost, kind: "user_input", requestID: "r8", created: nil, truncated: true)
        #expect(cut?.clipped == true, "a payload cut at 64 KB offers Open only")
        let many = (1...12).map { #"{"label":"Option \#($0)"}"# }.joined(separator: ",")
        let wide = AgentRequestParse.t3(item: #"{"type":"user_input_request","questions":[{"id":"q","question":"Pick?","options":[\#(many)]}]}"#,
                                        kind: "user_input", requestID: "r9", created: nil)
        #expect(wide?.questions.first?.options.count == AgentRequestParse.optionCap && wide?.clipped == true)
    }

    @Test func claudeCodesQuestionToolIsKeptWhole() throws {
        let line = #"{"type":"assistant","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_1","name":"AskUserQuestion","input":{"questions":[{"question":"Which badge?","header":"Badge","multiSelect":false,"options":[{"label":"Keep both","description":"Two badges"},{"label":"Only the new one"}]}]}}]}}"#
        let t = ClaudeCodeReader.tail(line)
        let ask = try #require(t.ask)
        #expect(ask.questions.first?.options.map(\.label) == ["Keep both", "Only the new one"])
        let s = ClaudeCodeReader.Session(pid: 1, sessionId: "s1", cwd: "/tmp/x", name: nil, status: "idle", statusUpdatedAt: nil,
                                         updatedAt: now.timeIntervalSince1970 * 1000, entrypoint: "cli")
        let row = ClaudeCodeReader.classify(s, tail: t, now: now)
        #expect(row.state == .needsYou && row.requests.first?.id == "toolu_1" && row.question == "Which badge?")
    }

    @Test func aGuessedHookQuestionIsNewNotNeedsYou() {
        var p = PushedStatus(id: "claude:s9", source: .claude, thread: "s9", agent: "Claude Code", project: "seed-swap", line: "Sign-up form",
                             state: .needsYou, detail: "Needs your input", ts: now, link: nil, request: "e1", hooked: false, owner: "claude-code",
                             question: "Should the email field be required?")
        #expect(p.status.state == .needsYou, "a confirmed ask needs you")
        p.guessed = true
        #expect(p.status.state == .replied && p.status.guess == "Should the email field be required?")
    }

    @Test func aPushedQuestionCarriesItsOptionIDs() {
        var p = PushedStatus(id: "drop:hermes:post-e2", source: .drop, thread: "post-e2", agent: "Hermes", project: "", line: "Table for Friday",
                             state: .needsYou, detail: "Asks a question", ts: now, link: nil, request: "e2", hooked: false, owner: "hermes",
                             question: "Which time?")
        p.askText = "Which time?"
        p.options = [AgentPushOption(id: "1900", label: "19:00"), AgentPushOption(id: "2030", label: "20:30")]
        let r = p.status.requests.first
        #expect(r?.id == "e2" && r?.questions.first?.options.map(\.id) == ["1900", "2030"])
    }
}

// MARK: - Slice 3: three states

@MainActor @Suite struct AgentThreeStateTests {
    static func status(_ id: String, _ state: AgentStatus.State, minutes: Double = 2, request: AgentRequest? = nil,
                       guess: String? = nil, source: AgentStatus.Source = .t3) -> AgentStatus {
        var s = AgentStatus(id: id, source: source, thread: String(id.split(separator: ":").last!), agent: "T3 Code", project: "garden-planner",
                            line: "Planting calendar", state: state, ts: now.addingTimeInterval(-minutes * 60))
        if let request { s.requests = [request]; s.request = request.id; s.question = request.headline }
        s.guess = guess
        return s
    }

    static func question(_ id: String) -> AgentRequest {
        AgentRequest(id: id, kind: .question, questions: [AgentRequestQuestion(id: "q", text: "Which frost table?",
                                                                               options: [.init(label: "Regional"), .init(label: "Station")])])
    }

    @Test func eachStateByRule() {
        #expect(AgentItemState.of(Self.status("t3:a", .needsYou, request: Self.question("r1")), seen: false, now: now) == .needsYou)
        #expect(AgentItemState.of(Self.status("t3:b", .stopped, minutes: 30), seen: false, now: now) == .needsYou)
        #expect(AgentItemState.of(Self.status("t3:c", .stopped, minutes: 2_000), seen: false, now: now) == .handled)
        #expect(AgentItemState.of(Self.status("t3:d", .replied, guess: "Shall I group them?"), seen: false, now: now) == .new)
        #expect(AgentItemState.of(Self.status("t3:d", .replied, guess: "Shall I group them?"), seen: true, now: now) == .handled)
        #expect(AgentItemState.of(Self.status("t3:e", .replied), seen: false, now: now) == .handled)
        #expect(AgentItemState.of(Self.status("t3:f", .running), seen: false, now: now) == .handled, "working asks nothing of the owner")
    }

    @Test func needsYouOutranksNewOnTheSidebar() {
        let m = AgentsModel(snapshot: AgentSnapshot(items: [Self.status("t3:d", .replied, guess: "Shall I group them?")], configured: true), now: { now })
        #expect(m.sidebarCue.count == 0 && m.sidebarCue.dot != nil, "a guessed question is a plain dot")
        m.show(AgentSnapshot(items: [Self.status("t3:d", .replied, guess: "Shall I group them?"),
                                     Self.status("t3:a", .needsYou, request: Self.question("r1"))], configured: true))
        #expect(m.sidebarCue.count == 1 && m.sidebarCue.dot == nil, "one cue at a time")
        let s = m.visible.first { $0.id == "t3:d" }!
        m.markGuessSeen(s)
        #expect(m.itemState(m.visible.first { $0.id == "t3:d" }!) == .handled)
    }

    @Test func aRowWithTwoWaitingCountsTwo() {
        var s = Self.status("t3:a", .needsYou, request: Self.question("r1"))
        s.requests.append(Self.question("r2"))
        let m = AgentsModel(snapshot: AgentSnapshot(items: [s], configured: true), now: { now })
        #expect(m.needsYouCount == 2)
        #expect(m.agentRows.first { $0.key == KnownAgent.t3Code.key }?.needsCount == 2)
    }

    @Test func answeredInT3CodeIsHandledOnceWithItsHistoryLine() {
        let m = AgentsModel(snapshot: AgentSnapshot(items: [Self.status("t3:a", .needsYou, request: Self.question("r1"))], configured: true), now: { now })
        m.noteHandledRequests()
        #expect(m.page.waiting["r1"] != nil && m.page.handledEntries.isEmpty)
        m.show(AgentSnapshot(items: [Self.status("t3:a", .running)], configured: true))
        m.noteHandledRequests()
        #expect(m.page.handledEntries.map(\.line) == ["Answered in T3 Code"])
        #expect(m.page.handledEntries.first?.stream == "question:r1" && m.page.handledEntries.first?.title == "Planting calendar")
        m.noteHandledRequests()
        #expect(m.page.handledEntries.count == 1, "written once")
        #expect(m.finishedEntries.contains { $0.stream == "question:r1" }, "History stores it")
    }

    @Test func aFailedReadAnswersNothing() {
        let m = AgentsModel(snapshot: AgentSnapshot(items: [Self.status("t3:a", .needsYou, request: Self.question("r1"))], configured: true), now: { now })
        m.noteHandledRequests()
        var failed = AgentSnapshot(items: [], configured: true)
        failed.failed = [.t3]
        m.show(failed)
        m.noteHandledRequests()
        #expect(m.page.handledEntries.isEmpty && m.page.waiting["r1"] != nil, "a failed read never counts as an answer")
    }

    @Test func aReplacedQuestionHandlesTheOldOne() {
        let m = AgentsModel(snapshot: AgentSnapshot(items: [Self.status("t3:a", .needsYou, request: Self.question("r1"))], configured: true), now: { now })
        m.noteHandledRequests()
        m.show(AgentSnapshot(items: [Self.status("t3:a", .needsYou, request: Self.question("r2"))], configured: true))
        m.noteHandledRequests()
        #expect(m.page.handledEntries.map(\.stream) == ["question:r1"] && m.page.waiting["r2"] != nil)
    }

    @Test func whatCounterphaseSentIsItsOwnLine() {
        let m = AgentsModel(snapshot: AgentSnapshot(items: [Self.status("t3:a", .needsYou, request: Self.question("r1"))], configured: true), now: { now })
        m.noteHandledRequests()
        m.page.sentAnswers["r1"] = "Answered: Station"
        m.show(AgentSnapshot(items: [Self.status("t3:a", .running)], configured: true))
        m.noteHandledRequests()
        #expect(m.page.handledEntries.map(\.line) == ["Answered: Station"])
    }

    @Test func aReadAnswerStaysVisibleAfterMovingOnAndInHistory() throws {
        let m = AgentsModel.fixtures(now: now)
        let key = try #require(m.agentRows.first { $0.kind == .requests }?.key)
        m.selectAgent(key)
        let first = try #require(m.latest(of: key))
        m.page.fixtureViewed.remove(first.id)
        #expect(m.latest(of: key)?.id == first.id && m.isUnviewed(requestID: first.id))
        m.markSeen(requestID: first.id)
        #expect(m.latest(of: key)?.id == first.id && !m.isUnviewed(requestID: first.id), "read here, the dot clears and the answer stays")
        m.selectAgent(KnownAgent.t3Code.key)
        m.selectAgent(key)
        #expect(m.latest(of: key)?.id == first.id, "switching away and back keeps the read answer visible")
        #expect(m.historyLines(days: 2).contains { if case .exchange(let id) = $0.line.target { id == first.id } else { false } })
    }
}

// MARK: - Slices 4–6: the card, Send with Undo, T3 Code and Hermes replies

/// A fake T3 Code: records what was sent and answers with a fixed outcome. Never a network call.
final class FakeT3: @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [(thread: String, request: String, answers: [String: T3Answer])] = []
    let outcome: T3ReplyOutcome
    let waiting: Bool?
    init(_ outcome: T3ReplyOutcome = .accepted, waiting: Bool? = true) { self.outcome = outcome; self.waiting = waiting }
    var calls: [(thread: String, request: String, answers: [String: T3Answer])] { lock.withLock { sent } }
    var replier: T3Replier {
        T3Replier(respond: { thread, request, answers in
            self.lock.withLock { self.sent.append((thread, request, answers)) }
            return self.outcome
        }, stillWaiting: { _, _ in self.waiting })
    }
}

@MainActor @Suite struct AgentReplyTests {
    static func twoQuestions(_ id: String = "r1") -> AgentRequest {
        AgentRequest(id: id, kind: .question, questions: [
            AgentRequestQuestion(id: "frost", text: "Which frost table?", options: [.init(label: "Regional"), .init(label: "Station")]),
            AgentRequestQuestion(id: "name", text: "What should the bed be called?")])
    }

    static func model(_ request: AgentRequest = twoQuestions(), t3: FakeT3? = FakeT3(), pause: Duration = .milliseconds(20))
        -> (AgentsModel, AgentStatus) {
        let s = AgentThreeStateTests.status("t3:thread-a", .needsYou, request: request)
        let m = AgentsModel(snapshot: AgentSnapshot(items: [s], configured: true), now: { now })
        m.t3Replier = t3?.replier
        m.replyPause = pause
        m.replyOutcomeSeconds = .seconds(30)
        return (m, s)
    }

    /// Answers every question of `twoQuestions`.
    static func answerAll(_ m: AgentsModel, _ r: AgentRequest) {
        m.choose("Station", question: r.questions[0], in: r)
        m.type("North bed", question: r.questions[1], in: r)
    }

    func settled(_ m: AgentsModel) async {
        for _ in 0..<300 {
            if let p = m.page.reply?.phase, p != .waiting, p != .sending { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    @Test func choosingNeverSends() async {
        let t3 = FakeT3()
        let (m, _) = Self.model(t3: t3)
        let r = Self.twoQuestions()
        m.choose("Station", question: r.questions[0], in: r)
        try? await Task.sleep(for: .milliseconds(120))
        #expect(t3.calls.isEmpty && m.page.reply == nil)
        #expect(m.draft(r).isChosen("Station", in: r.questions[0]))
    }

    @Test func sendStaysOffUntilEveryQuestionHasAnAnswer() {
        let (m, s) = Self.model()
        let r = Self.twoQuestions()
        #expect(!m.canSend(s, r))
        m.choose("Station", question: r.questions[0], in: r)
        #expect(!m.canSend(s, r), "T3 Code takes a partial answer, so Counterphase checks")
        m.type("North bed", question: r.questions[1], in: r)
        #expect(m.canSend(s, r))
        m.type("", question: r.questions[1], in: r)
        #expect(!m.canSend(s, r))
    }

    @Test func withoutAllowRepliesTheCardIsOpenOnly() {
        let (m, s) = Self.model(t3: nil)
        let r = Self.twoQuestions()
        Self.answerAll(m, r)
        #expect(m.replyRoute(s, r) == nil && !m.canSend(s, r))
        #expect(m.openOnlyReason(s, r).contains("Allow replies"))
    }

    @Test func approvalsSecretsAndGuessesHaveNoRoute() {
        let (m, s) = Self.model()
        let approval = AgentRequest(id: "a1", kind: .approval, approval: AgentApproval(kind: "command", prompt: "rm -rf build"))
        let secret = AgentRequest(id: "s1", kind: .secret, secret: AgentSecretAsk(label: "Registry token"))
        var guess = Self.twoQuestions("g1")
        guess.confirmed = false
        #expect(m.replyRoute(s, approval) == nil && m.replyRoute(s, secret) == nil && m.replyRoute(s, guess) == nil)
        #expect(m.openOnlyReason(s, secret).contains("never handles"))
        var claude = s
        claude.source = .claude
        #expect(m.replyRoute(claude, Self.twoQuestions()) == nil, "Claude Code and Codex are answered where they run")
    }

    @Test func undoWithinTheFiveSecondsSendsNothingAndKeepsTheDraft() async {
        let t3 = FakeT3()
        let (m, s) = Self.model(t3: t3, pause: .milliseconds(200))
        let r = Self.twoQuestions()
        Self.answerAll(m, r)
        m.send(s, r)
        #expect(m.page.reply?.phase == .waiting && m.page.reply?.line == "Sending to T3 Code…" && m.isReplying(r))
        m.choose("Regional", question: r.questions[0], in: r)
        #expect(m.draft(r).isChosen("Station", in: r.questions[0]), "the card is locked while it waits")
        m.undoReply()
        try? await Task.sleep(for: .milliseconds(400))
        #expect(t3.calls.isEmpty && m.page.reply == nil)
        #expect(m.draft(r).isComplete(r), "choices and text come back as they were")
    }

    @Test func anAcceptedReplySendsOnceAndWritesItsHistoryLine() async {
        let t3 = FakeT3()
        let (m, s) = Self.model(Self.twoQuestions(), t3: t3)
        let r = Self.twoQuestions()
        m.noteHandledRequests()
        Self.answerAll(m, r)
        m.send(s, r)
        await settled(m)
        #expect(m.page.reply?.phase == .sent && m.page.reply?.line == "Sent to T3 Code.")
        #expect(t3.calls.count == 1 && t3.calls.first?.thread == "thread-a" && t3.calls.first?.request == "r1")
        #expect(t3.calls.first?.answers == ["frost": .options(["Station"]), "name": .text("North bed")])
        #expect(m.page.drafts["r1"] == nil)
        m.show(AgentSnapshot(items: [AgentThreeStateTests.status("t3:thread-a", .running)], configured: true))
        m.noteHandledRequests()
        #expect(m.page.handledEntries.map(\.line) == ["Replied"], "the owner's own words are never stored")
    }

    @Test func aChoiceOnlyReplyNamesTheChoiceInHistory() {
        var d = QuestionDraft()
        let r = AgentThreeStateTests.question("r9")
        d.choose("Station", in: r.questions[0])
        #expect(d.historyLine(r) == "Answered: Station")
    }

    @Test func anAnswerGivenInT3CodeMeanwhileWins() async {
        let t3 = FakeT3(waiting: false)
        let (m, s) = Self.model(t3: t3)
        let r = Self.twoQuestions()
        Self.answerAll(m, r)
        m.send(s, r)
        await settled(m)
        #expect(t3.calls.isEmpty, "never sent over an answer given there")
        #expect(m.page.reply?.line == "Already answered in T3 Code.")
    }

    @Test(arguments: [
        (T3ReplyOutcome.notRunning, "Couldn't send. T3 Code isn't running."),
        (.unauthorised, "Couldn't send. Turn on Allow replies again in Settings → Agents."),
        (.refused("Request input is invalid."), "Couldn't send. Request input is invalid."),
        (.unclear, "Not confirmed. Check in T3 Code."),
    ])
    func aFailureKeepsTheDraftInOneLine(outcome: T3ReplyOutcome, line: String) async {
        let t3 = FakeT3(outcome)
        let (m, s) = Self.model(t3: t3)
        let r = Self.twoQuestions()
        Self.answerAll(m, r)
        m.send(s, r)
        await settled(m)
        #expect(m.replyProblem(r) == line)
        #expect(m.draft(r).isComplete(r), "what was typed is kept")
        #expect(!m.isReplying(r) && m.canSend(s, r))
        try? await Task.sleep(for: .milliseconds(100))
        #expect(t3.calls.count == 1, "never sent twice on its own, even when unclear")
    }

    @Test func aHermesReplyCarriesTheEventAndOptionIDOnce() {
        let r = AgentRequestParse.pushed(id: "evt-42", text: "Which route for the walk?", options: [("o1", "Coast path"), ("o2", "Ridge")], asked: now)
        let q = r.questions[0]
        let chosen: [String: T3Answer] = [q.id: .options(["Ridge"])]
        let packet = AgentsModel.runsReply(request: r, answers: chosen)
        #expect(packet == "In reply to evt-42:\no2 · Ridge")
        #expect(packet.components(separatedBy: "evt-42").count == 2 && packet.components(separatedBy: "o2").count == 2)
        #expect(AgentsModel.runsReply(request: r, answers: [q.id: .text("Whichever is drier")]) == "In reply to evt-42:\nWhichever is drier")
    }

    @Test func aPostedQuestionWithoutOptionsHasNoRoute() {
        let (m, _) = Self.model()
        var s = AgentStatus(id: "post:p1", source: .drop, thread: "agent-1:post-1", agent: "Hermes", project: "", line: "Walk",
                            state: .needsYou, ts: now)
        let withOptions = AgentRequestParse.pushed(id: "post-1", text: "Which route?", options: [("o1", "Coast path")], asked: now)
        s.requests = [withOptions]
        #expect(m.replyRoute(s, withOptions).map { if case .post = $0 { true } else { false } } == true)
        #expect(m.replyRoute(s, withOptions)?.takesText == false, "its answer file takes a choice only")
        let bare = AgentRequestParse.pushed(id: "post-2", text: "Anything else?", options: [], asked: now)
        #expect(m.replyRoute(s, bare) == nil)
    }

    @Test func stillWaitingReadsT3CodesStore() throws {
        let payload = #"{"questions":[{"id":"q","header":"Frost","question":"Which frost table?","options":[{"label":"Regional"}]}]}"#
        let path = try t3Store([("thread-a", [("r1", "user_input", payload), ("r2", "user_input", payload)])], resolved: ["r2"])
        #expect(T3StateReader.isPending(path: path.path, thread: "thread-a", request: "r1") == true)
        #expect(T3StateReader.isPending(path: path.path, thread: "thread-a", request: "r2") == false)
        #expect(T3StateReader.isPending(path: path.path, thread: "thread-a", request: "gone") == false)
        #expect(T3StateReader.isPending(path: path.path, thread: "other", request: "r1") == false, "the right chat only")
        #expect(T3StateReader.isPending(path: "/nonexistent/statev2.sqlite", thread: "thread-a", request: "r1") == nil)
    }
}

// MARK: - Slice 5: Settings → Agents → T3 Code → Allow replies

@MainActor @Suite struct T3AllowRepliesTests {
    static let key = "synthetic-key-0123456789"

    func t3Settings(_ h: SettingsHarness, check: T3ReplyOutcome? = nil) throws -> SettingsModel {
        var s = h.services
        s.chooseAgentFolder = { _, _ in URL(fileURLWithPath: "/Users/example/.t3/userdata") }
        if let check { s.checkT3ReplyKey = { _, _ in check } }
        let m = SettingsModel(services: s)
        m.addKnownAgent(.t3Code)
        m.showActivity(try #require(m.agentRows.first))
        return m
    }

    @Test func aPastedKeyIsCleanedOrRefused() {
        #expect(T3ReplyKey.clean("  \(Self.key)\n") == Self.key)
        #expect(T3ReplyKey.clean("") == nil && T3ReplyKey.clean("two words") == nil)
        #expect(T3ReplyKey.issueCommand.contains("orchestration:operate") && T3ReplyKey.issueCommand.contains("--token-only"))
    }

    @Test func savingKeepsTheKeyInTheKeychainOnlyAndOffForgetsIt() async throws {
        let h = try SettingsHarness()
        let m = try t3Settings(h, check: .accepted)
        #expect(!m.agentsState.t3Replies.on)
        m.setT3Replies(true)
        #expect(m.agentsState.t3Replies.pasting)
        m.agentsState.t3Replies.draft = "  \(Self.key) "
        await m.saveT3ReplyKey()
        #expect(h.secrets.all[T3ReplyKey.account] == Self.key)
        #expect(m.agentsState.t3Replies.on && !m.agentsState.t3Replies.pasting)
        #expect(!String(describing: m.agentsState).contains(Self.key), "the key is not kept anywhere but the Keychain")
        m.setT3Replies(false)
        #expect(h.secrets.all[T3ReplyKey.account] == nil && !m.agentsState.t3Replies.on)
    }

    @Test func aRefusedKeyIsNotSaved() async throws {
        let h = try SettingsHarness()
        let m = try t3Settings(h, check: .unauthorised)
        m.setT3Replies(true)
        m.agentsState.t3Replies.draft = Self.key
        await m.saveT3ReplyKey()
        #expect(h.secrets.all[T3ReplyKey.account] == nil && !m.agentsState.t3Replies.on)
        #expect(m.agentsState.t3Replies.line?.hasPrefix("T3 Code didn't accept that key") == true)
    }

    @Test func stoppingT3CodeForgetsTheKey() async throws {
        let h = try SettingsHarness()
        let m = try t3Settings(h)
        m.setT3Replies(true)
        m.agentsState.t3Replies.draft = Self.key
        await m.saveT3ReplyKey()
        #expect(h.secrets.all[T3ReplyKey.account] == Self.key)
        m.hideActivity(try #require(m.agentRows.first))
        #expect(h.secrets.all[T3ReplyKey.account] == nil)
    }

    @Test func theKeyIsReloadedAsOnWithoutBeingRead() throws {
        let h = try SettingsHarness(secrets: MemorySecrets([T3ReplyKey.account: Self.key]))
        let m = try t3Settings(h)
        m.reload()
        #expect(m.agentsState.t3Replies.on && m.agentsState.t3Replies.draft.isEmpty)
    }
}

extension AgentReplyTests {
    @Test func hermesSetUpExplainsTheReplyLine() {
        let hermes = AgentMailSetup.request(name: "Hermes", address: "owner@example.com", hermes: true)
        #expect(hermes.contains("\"In reply to <event_id>:\"") && hermes.contains("<option id> · <label>"))
        #expect(!AgentMailSetup.request(name: "Ops bot", address: "owner@example.com", hermes: false).contains("In reply to"))
    }
}
