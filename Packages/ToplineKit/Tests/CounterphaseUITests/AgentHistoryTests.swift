// History on the Agents page (docs/proposals/2026-12-04-agents-layout-fable.md, slice 2): one short line per
// workstream per day, a later finish replacing it, kept 30 days (and at most 2,000 lines) in `agent_history`, never a
// reply or a body; Settings → Agents → History only chooses how much shows. Synthetic data only; no window opens.

import Foundation
import GRDB
import Testing
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct AgentHistoryTests {
    static let now = Date(timeIntervalSince1970: 1_780_000_000)
    var utc: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }

    func entry(_ stream: String, minutes: Double, line: String, agent: String = "codex", daysAgo: Double = 0) -> AgentHistoryEntry {
        let ts = Self.now.addingTimeInterval(-daysAgo * 86_400 - minutes * 60)
        return AgentHistoryEntry(agent: agent, stream: stream, day: AgentHistoryEntry.day(ts, calendar: utc), ts: ts, line: line,
                                 title: "garden-planner", ref: stream)
    }

    @Test func clockLabelsUseTheSuppliedCalendarAcrossMidnight() throws {
        let midnight = try #require(utc.date(from: DateComponents(year: 2026, month: 12, day: 7)))
        let previous = midnight.addingTimeInterval(-60)
        var ahead = utc
        ahead.timeZone = try #require(TimeZone(secondsFromGMT: 3600))
        #expect(AgentsModel.clock(previous, now: midnight, calendar: utc) == "Sun 23:59")
        #expect(AgentsModel.rowTime(previous, now: midnight, calendar: utc) == "Sun")
        #expect(AgentsModel.clock(previous, now: midnight, calendar: ahead) == "00:59")
        #expect(AgentHistory.dayTitle(previous, now: midnight, calendar: ahead) == "Today")
        #expect(AgentHistory.dayTitle(previous, now: midnight, calendar: utc) == "Yesterday")
        let older = midnight.addingTimeInterval(-7 * 86_400)
        #expect(AgentsModel.clock(older, now: midnight, calendar: utc, includeOlderTime: true) == "30 Nov 2026, 00:00")
        #expect(AgentsModel.rowTime(older, now: midnight, calendar: utc) == "30 Nov")
        #expect(AgentHistory.dayTitle(older, now: midnight, calendar: utc) == "30 November")
    }

    // MARK: The store

    @Test func aLaterFinishInTheSameChatTheSameDayReplacesItsLine() throws {
        let store = try CounterphaseStore.inMemory()
        try store.recordAgentHistory([entry("codex:c1", minutes: 50, line: "Added the frost-date lookup")], now: Self.now)
        try store.recordAgentHistory([entry("codex:c1", minutes: 10, line: "Fixed the export's time zones")], now: Self.now)
        var rows = try store.agentHistory(since: .distantPast)
        #expect(rows.count == 1, "one line per chat per day")
        #expect(rows[0].line == "Fixed the export's time zones" && rows[0].turns == 2)
        #expect(rows[0].ts == Self.now.addingTimeInterval(-600))

        // The same finish again (each refresh writes it) counts nothing; its line may arrive later.
        try store.recordAgentHistory([entry("codex:c1", minutes: 10, line: "Export time zones fixed")], now: Self.now)
        rows = try store.agentHistory(since: .distantPast)
        #expect(rows[0].turns == 2 && rows[0].line == "Export time zones fixed")
        // An older finish changes nothing.
        try store.recordAgentHistory([entry("codex:c1", minutes: 40, line: "Older")], now: Self.now)
        #expect(try store.agentHistory(since: .distantPast)[0].line == "Export time zones fixed")

        // Another chat, or the same chat another day, is its own line.
        try store.recordAgentHistory([entry("codex:c2", minutes: 5, line: "Renamed the beds"),
                                      entry("codex:c1", minutes: 5, line: "Yesterday's turn", daysAgo: 1)], now: Self.now)
        #expect(try store.agentHistoryCount() == 3)
    }

    @Test func onlyTheShortLineAndAReferenceAreKept() throws {
        let store = try CounterphaseStore.inMemory()
        let columns = try store.db.read { db in try Row.fetchAll(db, sql: "PRAGMA table_info(agent_history)").map { $0["name"] as String } }
        #expect(Set(columns) == ["agent", "stream", "day", "ts", "line", "title", "ref", "turns", "project_root", "chat_title"], "no reply, prompt, log or body column")

        // An answered request through the model: its reply and its question never reach the table.
        let reply = "SYNTHETIC-REPLY-TEXT " + String(repeating: "long answer ", count: 50)
        let m = AgentsModel(now: { Self.now }, calendar: utc)
        m.page.fixtureExchanges = [AgentExchange(id: "q1", agent: "hermes", agentName: "Hermes", asked: Self.now.addingTimeInterval(-600),
                                                 prompt: "SYNTHETIC-QUESTION-TEXT", item: nil, state: .answered,
                                                 answered: Self.now.addingTimeInterval(-300), reply: reply, line: "Two dates matter")]
        m.page.recordHistory = { entries, since in
            try? store.recordAgentHistory(entries, now: Self.now)
            return (try? store.agentHistory(since: since)) ?? []
        }
        m.recordHistory()
        let all = try store.db.read { db in try String.fetchAll(db, sql: "SELECT agent || stream || day || line || title || ref FROM agent_history") }
        #expect(all.count == 1)
        #expect(!all[0].contains("SYNTHETIC-REPLY") && !all[0].contains("SYNTHETIC-QUESTION"))
        let row = try #require(try store.agentHistory(since: .distantPast).first)
        #expect(row.stream == "request:q1" && row.ref == "q1" && row.title == "" && row.line == "Two dates matter")
        #expect(AgentHistoryEntry(agent: "a", stream: "s", day: "d", ts: Self.now, line: String(repeating: "x", count: 400), ref: "r").line.count == 110)
    }

    @Test func linesOlderThanThirtyDaysGoAndAtMostTwoThousandStay() throws {
        let store = try CounterphaseStore.inMemory()
        try store.recordAgentHistory([entry("old", minutes: 0, line: "Thirty-one days ago", daysAgo: 31),
                                      entry("recent", minutes: 0, line: "Twenty-nine days ago", daysAgo: 29)], now: Self.now)
        #expect(try store.agentHistory(since: .distantPast).map(\.line) == ["Twenty-nine days ago"])

        try store.clearAgentHistory()
        let many = (0..<2_001).map { i in entry("s\(i)", minutes: Double(i), line: "Line \(i)") }
        try store.recordAgentHistory(many, now: Self.now)
        #expect(try store.agentHistoryCount() == 2_000)
        #expect(try !store.agentHistory(since: .distantPast).contains { $0.stream == "s2000" }, "the oldest goes first")
    }

    // MARK: What the model writes

    @Test func finishedTurnsAndAnswersAreWrittenQuestionsAndHelpersAreNot() {
        let t = { (m: Double) in Self.now.addingTimeInterval(-m * 60) }
        var helper = AgentStatus(id: "codex:h", source: .codex, agent: "Codex", project: "garden-planner", line: "Helper done", state: .done, ts: t(2))
        helper.parentID = "codex:c1"
        let items = [
            AgentStatus(id: "codex:c1", source: .codex, agent: "Codex", project: "garden-planner", line: "Added the frost-date lookup",
                        state: .replied, ts: t(3)),
            AgentStatus(id: "t3:q", source: .t3, agent: "T3 Code", project: "garden-planner", line: "Which calendar?", state: .needsYou, ts: t(4)),
            AgentStatus(id: "t3:r", source: .t3, agent: "T3 Code", project: "garden-planner", line: "Building", state: .running, ts: t(1)),
            helper,
        ]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { Self.now }, calendar: utc)
        var failed = AgentExchange(id: "p1", agent: "hermes", agentName: "Hermes", asked: t(9), prompt: "Failed one", item: nil,
                                   state: .problem("Hermes couldn't finish"))
        failed.couldNotFinish = true
        m.page.fixtureExchanges = [
            AgentExchange(id: "w1", agent: "hermes", agentName: "Hermes", asked: t(1), prompt: "Still going", item: nil, state: .waiting),
            failed,
        ]
        let streams = m.finishedEntries.map(\.stream)
        #expect(streams == ["codex:c1"], "a finished turn counts; questions, work in progress, helpers and failures do not")
        #expect(m.finishedEntries.first?.agent == "codex" && m.finishedEntries.first?.title == "garden-planner")
    }

    // MARK: Settings → Agents → History → Show

    func stored(_ store: CounterphaseStore) -> AgentsModel {
        let m = AgentsModel(now: { Self.now }, calendar: utc)
        m.page.loadHistoryShow = { AgentHistoryShow.load(from: store) }
        m.page.recordHistory = { entries, since in
            try? store.recordAgentHistory(entries, now: Self.now)
            return (try? store.agentHistory(since: since)) ?? []
        }
        return m
    }

    @Test func showChoosesHowMuchShowsAndNeverDeletes() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(AgentHistoryShow.load(from: store) == 2, "2 days by default")
        #expect(AgentHistoryShow.choices.map(AgentHistoryShow.title) == ["Off", "Today", "2 days", "A week", "A month"])
        // Minutes from midnight UTC so "today" is unambiguous.
        let midnight = utc.startOfDay(for: Self.now)
        let minutes = Self.now.timeIntervalSince(midnight) / 60
        try store.recordAgentHistory([entry("today", minutes: minutes / 2, line: "Today's line"),
                                      entry("yesterday", minutes: minutes / 2, line: "Yesterday's line", daysAgo: 1),
                                      entry("lastweek", minutes: minutes / 2, line: "Five days ago", daysAgo: 5)], now: Self.now)
        let m = stored(store)
        m.recordHistory()
        #expect(m.historyLines(days: m.historyDays).map(\.line.line) == ["Today's line", "Yesterday's line"])

        AgentHistoryShow.save(1, to: store)
        m.recordHistory()
        #expect(m.historyLines(days: m.historyDays).map(\.line.line) == ["Today's line"])
        #expect(m.historySummary == "1 finished today")
        #expect(try store.agentHistoryCount() == 3, "Today hides yesterday without deleting it")

        AgentHistoryShow.save(7, to: store)
        m.recordHistory()
        #expect(m.historyLines(days: m.historyDays).count == 3)
        #expect(m.historyEmpty == "Nothing finished in the last week.")
    }

    @Test func offHidesHistoryAndWritesNothing() throws {
        let store = try CounterphaseStore.inMemory()
        AgentHistoryShow.save(0, to: store)
        let items = [AgentStatus(id: "codex:c1", source: .codex, agent: "Codex", project: "garden-planner", line: "Done",
                                 state: .replied, ts: Self.now.addingTimeInterval(-60))]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { Self.now }, calendar: utc)
        m.page.loadHistoryShow = { AgentHistoryShow.load(from: store) }
        m.page.recordHistory = { entries, since in
            try? store.recordAgentHistory(entries, now: Self.now)
            return (try? store.agentHistory(since: since)) ?? []
        }
        m.recordHistory()
        #expect(m.historyDays == 0 && m.historySummary == "off")
        #expect(try store.agentHistoryCount() == 0)
        m.selectHistory()
        #expect(!m.page.history, "no History row to select")
        #expect(m.historyLines(days: m.historyDays).isEmpty)
    }

    @Test func aStoredLineNamesItsAgentAndOpensTheLiveThing() throws {
        let store = try CounterphaseStore.inMemory()
        try store.recordAgentHistory([entry("codex:c1", minutes: 20, line: "First turn"),
                                      entry("codex:c1", minutes: 5, line: "Second turn"),
                                      AgentHistoryEntry(agent: "hermes", stream: "request:q1", day: AgentHistoryEntry.day(Self.now, calendar: utc),
                                                        ts: Self.now.addingTimeInterval(-120), line: "Two dates matter", ref: "q1")], now: Self.now)
        let m = stored(store)
        m.recordHistory()
        let lines = m.historyLines(days: 2)
        #expect(lines.map(\.agent) == ["Hermes", "Codex"])
        #expect(lines[0].line.target == .exchange("q1") && lines[0].line.line == "Two dates matter" && lines[0].line.detail.isEmpty)
        #expect(lines[1].line.target == .status("codex:c1") && lines[1].line.detail == "garden-planner · 2 turns" && lines[1].line.coding)
    }
}

extension AgentHistoryTests {
    /// Exercises the sidebar and History footer that are present before a conversation is selected.
    /// Synthetic model reads only, on the main actor. Timings are informational across build configurations.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_PERF"] != nil))
    func agentSidebarAndHistoryTimings() {
        let now = Self.now
        let statuses = (0..<120).map { i in
            var row = AgentStatus(id: "session-\(i)", source: .t3, agent: "T3 Code", project: "Garden",
                                  line: "Session \(i)", state: .needsYou, ts: now)
            if i >= 20 { row.parentID = "session-\(i % 20)" }
            return row
        }
        let model = AgentsModel(snapshot: AgentSnapshot(items: statuses), now: { now }, calendar: utc)
        model.page.fixtureExchanges = (0..<100).map { i in
            AgentExchange(id: "e\(i)", agent: "garden", agentName: "Garden", asked: now, prompt: "Review the planting plan",
                          state: .answered, answered: now, reply: "Reviewed.")
        }
        model.page.historyEntries = (0..<300).map { i in
            AgentHistoryEntry(agent: "garden", stream: "request:e\(i)", day: "2026-05-28",
                              ts: now, line: "Finished", ref: "e\(i)")
        }
        var counts: [Double] = [], histories: [Double] = [], clocks: [Double] = []
        for _ in 0..<7 {
            let start = ContinuousClock.now
            let count = model.needsYouCount
            let afterCount = ContinuousClock.now
            let summary = model.historySummary
            let afterHistory = ContinuousClock.now
            for i in 0..<120 { _ = AgentsModel.clock(now.addingTimeInterval(-Double(i) * 3600), now: now, calendar: utc) }
            counts.append(PanePerformanceTests.ms(afterCount - start))
            histories.append(PanePerformanceTests.ms(afterHistory - afterCount))
            clocks.append(PanePerformanceTests.ms(ContinuousClock.now - afterHistory))
            #expect(count == 20)
            #expect(summary == "300 finished today")
        }
        PanePerformanceTests.report("[agents] sidebar count, 20 parents and 100 waiting helpers", counts)
        PanePerformanceTests.report("[agents] footer, 300 history entries and 100 live exchanges", histories)
        PanePerformanceTests.report("[agents] clock labels, 120 dates", clocks)
    }
}
