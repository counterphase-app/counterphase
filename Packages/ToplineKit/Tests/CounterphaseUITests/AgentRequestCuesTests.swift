// The cues for a request in flight (owner, 4 December 2026): the chip's state per run status, the toast's words, the
// sidebar's dots and unseen dot, and the Brief's line from the one line-writer. Synthetic hosts, requests and replies;
// no window opens.

import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor
@Suite struct AgentRequestCuesTests {
    let host = "hermes-\(UUID().uuidString.prefix(8).lowercased()).example.ts.net"
    nonisolated static let start = Date(timeIntervalSince1970: 1_800_000_000)

    final class Clock: @unchecked Sendable {
        private let lock = NSLock()
        private var t = Date(timeIntervalSince1970: 1_800_000_000)
        var now: Date { lock.withLock { t } }
        func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
    }

    /// A model over an in-memory store with one Hermes connection; rows are written straight into the store.
    func model(clock: Clock = Clock()) throws -> (AgentSendModel, CounterphaseStore) {
        let store = try CounterphaseStore.inMemory()
        let secrets = MemorySecrets()
        let make: DispatchEngine.ConnectorFactory = { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: SendStubHermes.configuration()),
                                token: { try secrets.get(c.keyAccount) })
        }
        let engine = DispatchEngine(store: store, now: { clock.now }, make: make)
        let m = AgentSendModel(store: store, engine: engine, secrets: secrets, make: make, now: { clock.now })
        m.form.name = "Hermes"
        m.form.url = "https://\(host)"
        m.form.token = "synthetic-token-1"
        m.saveConnection()
        return (m, store)
    }

    func row(_ id: String, status: DispatchStatus = .sent, run: String? = nil, reply: String? = nil, item: String? = nil,
             title: String = "Read the Bentham paper and tell me what matters", at: Date = start) -> DispatchSend {
        DispatchSend(id: id, agent: "hermes", origin: "https://\(host)", endpoint: "https://\(host)", title: title, item: item,
                     body: Data("{}".utf8), status: status, created: at, firstSent: status == .sent ? at : nil,
                     runID: status == .sent ? "run_\(id)" : nil, runStatus: run, reply: reply)
    }

    // MARK: Chip state

    @Test func chipStatePerRunStatus() {
        let now = Self.start.addingTimeInterval(60)
        func cue(_ s: DispatchSend, at: Date = now) -> AgentRequestCue { .of(s, agent: "Hermes", line: "Three points on consent", now: at) }

        let sent = cue(row("a"))
        #expect(sent.phase == .working && sent.inFlight && !sent.showsView)
        #expect(sent.chipTitle == "With Hermes")
        #expect(cue(row("b", run: "running")).phase == .working)
        #expect(cue(row("b2", run: "started")).phase == .working)

        let done = cue(row("c", run: "completed", reply: "Long synthetic answer"))
        #expect(done.phase == .answered && done.finished && done.showsView)
        #expect(done.chipTitle == "Hermes answered")
        #expect(done.line == "Three points on consent")

        for status in ["failed", "interrupted", "cancelled", "unknown"] {
            let c = cue(row("d-\(status)", run: status))
            #expect(c.phase == .couldNotFinish, "\(status)")
            #expect(c.chipTitle == "Hermes couldn't finish")
            #expect(c.line == nil, "no answer line without an answer")
        }
        #expect(cue(row("u", run: "unknown")).problem == "Hermes no longer knows this request.")

        // Still running after the 24-hour window: stuck, said calmly.
        let stuck = cue(row("e", run: "running"), at: Self.start.addingTimeInterval(DispatchLimits.replayWindow + 1))
        #expect(stuck.phase == .couldNotFinish)
        #expect(stuck.problem == "No answer after a day.")

        #expect(cue(row("f", status: .queued)).phase == .sending)
        #expect(cue(row("f", status: .queued)).chipTitle == "With Hermes")
        #expect(cue(row("g", status: .held)).chipTitle == "Not sent to Hermes")
        #expect(cue(row("h", status: .failed)).phase == .notSent)
        #expect(cue(row("i", status: .check)).chipTitle == "Check with Hermes")
    }

    @Test func chipHoverSaysWhenAndWhatAClickDoes() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let c = AgentRequestCue.of(row("a"), agent: "Hermes", now: Self.start.addingTimeInterval(30))
        // 1_800_000_000 is 15 January 2027, 08:00 UTC.
        #expect(c.help(now: Self.start.addingTimeInterval(30), calendar: cal) == "Sent 08:00 · Hermes is working on it. Click to see it in Agents.")
        let done = AgentRequestCue.of(row("b", run: "completed", reply: "x"), agent: "Hermes", line: "Booked for Friday", now: Self.start)
        #expect(done.help(now: Self.start, calendar: cal) == "Sent 08:00 · Hermes answered: Booked for Friday. Click to read the answer in Agents.")
    }

    @Test func itemChipFollowsTheLatestRequestForThatItem() throws {
        let (m, store) = try model()
        try store.insertDispatch(row("old", run: "completed", reply: "x", item: "mid-1", at: Self.start.addingTimeInterval(-60)))
        try store.insertDispatch(row("new", item: "mid-1"))
        m.reloadLog()
        #expect(m.cue(forItem: "mid-1")?.sendID == "new")
        #expect(m.cue(forItem: "mid-1")?.phase == .working)
        #expect(m.cue(forItem: "mid-2") == nil)
    }

    // MARK: Toast

    @Test func stripSaysWhatHappensNextAndOffersToOpenIt() async throws {
        let (m, store) = try model()
        let s = m.compose(nil)
        s.prompt = "Summarise the Bentham paper"
        m.send()
        let slot = HandoverSlotKey.brief
        for _ in 0..<300 {
            if m.pending[slot] == nil, case .request = m.slotState(slot) { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        guard case .request(let cue) = m.slotState(slot) else { Issue.record("no request in the slot"); return }
        let strip = try #require(HandoverStripContent.of(m.slotState(slot), model: m))
        #expect(strip.text.hasPrefix("Hermes is working on "))
        #expect(strip.actions == [.viewInAgents])
        #expect(strip.dots)
        #expect(!strip.text.localizedCaseInsensitiveContains("telegram") && !strip.text.localizedCaseInsensitiveContains("email"))
        let id = cue.sendID
        #expect(try store.dispatchSend(id)?.status == .sent)

        var shown: String?
        m.showRequest = { shown = $0 }
        m.view(id)
        #expect(shown == id, "View goes through the one entry point (the shell's showAnswer)")
    }

    // MARK: Sidebar

    @Test func sidebarCountsRequestsInFlight() throws {
        let (m, store) = try model()
        var lines: [String?] = []
        m.activityChanged = { lines.append($0) }
        #expect(lines == [nil], "set: says at once that nothing runs")
        try store.insertDispatch(row("a", run: "running"))
        m.reloadLog()
        #expect(m.activityLine == "Hermes is working on 1 request")
        try store.insertDispatch(row("b", status: .queued))
        try store.insertDispatch(row("c", run: "completed", reply: "x"))
        // Counterphase's own set-up request has its own cue in Settings.
        try store.insertDispatch(row("d", run: "running", title: AgentMailSetup.title))
        m.reloadLog()
        #expect(m.inFlightCount == 2)
        #expect(lines.last == "Hermes is working on 2 requests")
        var done = try #require(try store.dispatchSend("a")); done.runStatus = "completed"
        try store.updateDispatch(done)
        var q = try #require(try store.dispatchSend("b")); q.status = .failed
        try store.updateDispatch(q)
        m.reloadLog()
        #expect(m.activityLine == nil)
        #expect(lines.last == .some(nil))
    }

    @Test func anUnseenAnswerDotsAgentsUntilViewed() throws {
        let (m, store) = try model()
        // Answers that existed before this feature count as seen: no old dot after an update.
        try store.insertDispatch(row("before", run: "completed", reply: "x"))
        m.reloadLog()
        #expect(!m.hasUnviewedAnswer)

        try store.insertDispatch(row("now", run: "running"))
        m.reloadLog()
        #expect(!m.hasUnviewedAnswer, "a request still running is not an answer")
        var r = try #require(try store.dispatchSend("now")); r.runStatus = "completed"; r.reply = "Synthetic answer"
        try store.updateDispatch(r)
        m.reloadLog()
        #expect(m.hasUnviewedAnswer)
        #expect(m.unviewedAnswers.map(\.sendID) == ["now"])

        m.view("now")
        #expect(!m.hasUnviewedAnswer)
        // Kept across launches.
        let again = AgentSendModel(store: store, engine: DispatchEngine(store: store, make: { _ in throw ConnectorError.missingToken }),
                                   secrets: MemorySecrets(), make: { _ in throw ConnectorError.missingToken })
        again.reloadLog()
        #expect(!again.hasUnviewedAnswer)

        // A run that could not finish also dots Agents until the log is seen.
        try store.insertDispatch(row("failed", run: "failed"))
        m.reloadLog()
        #expect(m.hasUnviewedAnswer)
        m.markViewed(m.log.map(\.id))
        #expect(!m.hasUnviewedAnswer)
    }

    // MARK: Brief

    @Test func briefLineIsTheLineWritersNeverTheRawAnswer() async throws {
        let (m, store) = try model()
        m.writeLine = { input in
            #expect(input.kind == "reply")
            return AgentPushJudgement(title: "Three points on consent and surveillance", signal: .done, why: "")
        }
        try store.insertDispatch(row("run", run: "running"))
        m.reloadLog()
        #expect(m.briefRequests.map(\.briefText) == ["Hermes · working on ‘Read the Bentham paper and…’"])

        let raw = "RAW SYNTHETIC ANSWER: a long reply about the panopticon that must never lead on the Brief."
        var r = try #require(try store.dispatchSend("run")); r.runStatus = "completed"; r.reply = raw
        try store.updateDispatch(r)
        m.reloadLog()
        for _ in 0..<200 where m.replyLines["run"] == nil { try? await Task.sleep(for: .milliseconds(10)) }
        let line = try #require(m.briefRequests.first)
        #expect(line.briefText == "Hermes · Three points on consent and surveillance")
        #expect(!line.briefText.contains("RAW"))

        // Seen: it leaves the Brief; the Agents log keeps it.
        m.view("run")
        #expect(m.briefRequests.isEmpty)
        #expect(m.log.count == 1)
    }

    @Test func briefShowsNothingOldOrSettled() throws {
        let clock = Clock()
        let (m, store) = try model(clock: clock)
        try store.insertDispatch(row("seen", run: "completed", reply: "x"))
        m.reloadLog()                   // seeded as seen
        try store.insertDispatch(row("held", status: .held))
        m.reloadLog()
        #expect(m.briefRequests.isEmpty)
        try store.insertDispatch(row("old", run: "running"))
        clock.advance(DispatchLimits.replayWindow + 60)
        m.reloadLog()
        #expect(m.briefRequests.isEmpty, "older than a day: not on the Brief")
    }

    @Test func briefExtrasShowYourAgentsForARequest() {
        #expect(BriefExtras(sentRequests: true).showsAgents)
        #expect(!BriefExtras(sentRequests: true).showsSetupHint)
        #expect(!BriefExtras().showsAgents)
    }
}
