// The Agents page as a list beside a conversation (docs/proposals/2026-12-04-agents-layout-fable.md, slice 1): the
// widths, an exchange read from the outbox, answer rendering, the agent rows, selection and View, what has been seen
// (one set, the outbox's), health, the rename, and snapshots. Synthetic data only; nothing opens a window.

import Foundation
import SwiftUI
import AppKit
import Testing
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct AgentsPageTests {
    static let now = Date(timeIntervalSince1970: 1_780_000_000)

    // MARK: Widths

    @Test func twoPanesFromSevenHundred() {
        #expect(AgentsPageLayout.mode(content: 0) == .split, "unmeasured counts as wide")
        #expect(AgentsPageLayout.mode(content: 699) == .single)
        #expect(AgentsPageLayout.mode(content: 700) == .split)
        #expect(SplitLayout.floor(.agentList) == 700)
        #expect(SplitLayout.readerMin(.agentList) == 440)
        #expect(ResizablePanel.agentList.limits == PanelLimits(standard: 300, min: 248, max: 400))
        // 900 window, side panel closed: content 715.
        let narrow = SplitLayout.listWidth(.agentList, stored: 300, content: 715)
        #expect(narrow >= 248 && AgentsPageLayout.detail(content: 715, list: narrow) >= 440)
        // 1,100: content 915, list 300, detail 614: one column, Earlier under Latest (see AgentsPolishTests for the grid).
        #expect(SplitLayout.listWidth(.agentList, stored: 300, content: 915) == 300)
        #expect(AgentsPageLayout.detail(content: 915, list: 300) == 614)
        #expect(AgentsPageLayout.columns(pane: 614).rail == nil)
    }

    @Test func theAgentListKeepsItsOwnSavedWidth() throws {
        let defaults = try #require(UserDefaults(suiteName: "agents-page-\(UUID().uuidString)"))
        let w = PanelWidths(store: defaults)
        #expect(w.agentList == 300)
        w.set(.agentList, 360)
        w.commit(.agentList)
        #expect(PanelWidths(store: defaults).agentList == 360, "restored on launch")
        w.reset(.agentList)
        #expect(w.agentList == 300 && PanelWidths(store: defaults).agentList == 300, "double-click resets")
        #expect(ShellTab.agents.splitPanel == .agentList)
    }

    // MARK: An exchange

    func body(_ input: String) -> Data { try! JSONSerialization.data(withJSONObject: ["input": input, "instructions": "x"]) }

    func send(_ id: String, input: String, reply: String? = nil, run: String? = "completed", item: String? = nil, minutes: Double = 5,
              status: DispatchStatus = .sent, title: String? = nil) -> DispatchSend {
        DispatchSend(id: id, agent: "hermes", origin: "https://hermes.example.ts.net", title: title ?? DispatchEngine.title(input), item: item,
                     body: body(input), status: status, created: Self.now.addingTimeInterval(-minutes * 60), runID: "run-\(id)", runStatus: run,
                     reply: reply, checked: Self.now.addingTimeInterval(-minutes * 60 + 60))
    }

    @Test func aPacketGivesThePromptAndTheItemWithoutCopyingAnything() {
        let subject = KnowledgeSubject(key: "<renewal@fieldnotes.example.org>", kind: .mail, title: "Allotment renewal", author: "Field Notes",
                                       address: "news@fieldnotes.example.org", date: Self.now)
        let packet = HandoverPacket.markdown(HandoverItem(subject: subject, body: "Body text."), includes: .defaults(for: .mail),
                                             prompt: "What matters in this one?\nBe brief.", targetLabel: "Hermes", now: Self.now)
        let read = DispatchPacket.read(input: packet)
        #expect(read.prompt == "What matters in this one?\nBe brief.")
        #expect(read.item?.title == "Allotment renewal")
        #expect(read.item?.kind == "Email")
        #expect(read.item?.author == "Field Notes")
        #expect(DispatchPacket.read(input: "Book the vet").prompt == "Book the vet")
        #expect(DispatchPacket.read(Data("not json".utf8)).prompt == nil)
    }

    @Test func anExchangeIsReadFromItsOutboxRow() throws {
        let e = try #require(AgentExchange.from(send("a", input: "Which date changed?", reply: "The 14th."), name: "Hermes", line: "The 14th"))
        #expect(e.state == .answered && e.hasAnswer && e.reply == "The 14th." && e.line == "The 14th" && !e.shortened)
        #expect(e.prompt == "Which date changed?")
        let waiting = try #require(AgentExchange.from(send("b", input: "x", run: "running"), name: "Hermes", line: nil))
        #expect(waiting.state == .waiting)
        let long = String(repeating: "a", count: DispatchLimits.replyCharacters)
        #expect(AgentExchange.from(send("c", input: "x", reply: long), name: "Hermes", line: nil)?.shortened == true, "a cut reply says so")
        #expect(AgentExchange.from(send("d", input: "x", title: AgentMailSetup.title), name: "Hermes", line: nil) == nil,
                "the email set-up request is not an exchange")
        let failed = try #require(AgentExchange.from(send("e", input: "x", run: "failed"), name: "Hermes", line: nil))
        #expect(failed.couldNotFinish)
        #expect(DispatchLimits.replyCharacters == 16_000)
    }

    // MARK: Rendering

    @Test func anAnswerRendersHeadingsListsBoldLinksAndCode() {
        let blocks = AgentPostBody.parse("""
            ## What to do
            Two **dates** and `PLOT-14B` see [details](https://fieldnotes.example.org/a).

            - one
            - two

            ```
            let x = 1
                indented()
            ```
            | a | b |
            | - | - |
            """)
        #expect(blocks.first == .heading([.text("What to do")]))
        guard case .paragraph(let runs) = blocks[1] else { Issue.record("no paragraph"); return }
        #expect(runs.contains(.bold("dates")) && runs.contains(.code("PLOT-14B")))
        #expect(runs.contains { if case .link(_, _, let d) = $0 { d == "example.org" } else { false } })
        #expect(blocks[2] == .bullets([[.text("one")], [.text("two")]]))
        #expect(blocks[3] == .code("let x = 1\n    indented()"), "code keeps its indentation")
        #expect(blocks[4] == .code("| a | b |\n| - | - |"), "a table stays monospaced text")
        #expect(AgentPostBody.plain(blocks).contains("What to do"))
        // The reply's sanitiser keeps code's indentation; HTML stays inert.
        #expect(DispatchEngine.plain("```\n    four\n```\n<b>x</b>") == "```\n    four\n```\nx")
    }

    // MARK: Rows

    func hermesOnly() -> AgentsModel {
        let m = AgentsModel(now: { Self.now })
        m.page.connections = [AgentConnection(key: "hermes", name: "Hermes", known: .hermes,
                                              dispatch: [DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!,
                                                                            created: Self.now)])]
        return m
    }

    @Test func hermesConnectedOnlyForRequestsHasARowReadyToAsk() throws {
        let m = hermesOnly()
        let row = try #require(m.agentRows.first)
        #expect(m.agentRows.count == 1)
        #expect(row.name == "Hermes" && row.kind == .requests && row.state == .ready)
        #expect(row.ask == .agent("hermes"), "Ask Hermes… shows although it has never sent an update")
    }

    /// Hermes with answers, Codex working, T3 Code waiting on a question.
    func mixed() -> AgentsModel {
        let t = { (m: Double) in Self.now.addingTimeInterval(-m * 60) }
        let items = [
            AgentStatus(id: "t3:a", source: .t3, agent: "T3 Code", project: "garden-planner", line: "Export the planting calendar",
                        state: .needsYou, ts: t(4)),
            AgentStatus(id: "codex:c1", source: .codex, agent: "Codex", project: "garden-planner", line: "Add the frost-date lookup",
                        state: .running, ts: t(1)),
        ]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { Self.now })
        m.page.fixtureExchanges = AgentExchange.fixtures(now: Self.now)
        m.page.fixtureViewed = ["fx-answer-0"]
        return m
    }

    @Test func aNewAnswerShowsItsDotAndLineWithoutMovingTheRow() throws {
        let m = mixed()
        let rows = m.agentRows
        #expect(Set(rows.map(\.key)).count == rows.count, "every agent appears once")
        let hermes = try #require(rows.first { $0.key == "hermes" })
        #expect(hermes.newAnswer)
        #expect(hermes.kind == .requests)
        #expect(hermes.line == "What to do")
        #expect(hermes.accessibilityLabel == "Hermes, new answer, What to do")
        // Two fixed sections (9 December 2026): Personal (Hermes), then Coding in the known agents' own order.
        #expect(rows.map(\.key) == ["hermes", KnownAgent.codex.key, KnownAgent.t3Code.key])
        #expect(rows.map(\.family) == [.personal, .coding, .coding])
        m.markSeen(requestID: "fx-answer-1")
        let after = try #require(m.agentRows.first { $0.key == "hermes" })
        #expect(!after.newAnswer && after.asking, "seen: the dot goes; the waiting request still shows its dots")
        #expect(after.line == "What to do")
    }

    @Test func theListNeverReordersWhenStateChanges() {
        let m = mixed()
        let before = m.agentRows.map(\.key)
        m.markSeen(requestID: "fx-answer-1")
        #expect(m.agentRows.map(\.key) == before, "reading an answer moves nothing")
        m.setPushed([AgentStatus(id: "codex:c2", source: .codex, agent: "Codex", project: "garden-planner", line: "Which branch?",
                                 state: .needsYou, ts: Self.now)])
        #expect(m.agentRows.map(\.key) == before, "an agent that needs you keeps its place; the word and the dot say so")
    }

    // MARK: Selection and View

    @Test func openingThePageShowsTheNewAnswerWithoutAClick() throws {
        let m = AgentsModel(now: { Self.now })
        m.page.fixtureExchanges = AgentExchange.fixtures(now: Self.now)
        m.choosePageSelection()
        #expect(m.selectedRow?.key == "hermes")
        #expect(m.latest(of: "hermes")?.id == "fx-answer-1")
        #expect(m.earlier(of: "hermes").map(\.id) == ["fx-answer-0"])
    }

    @Test func showAnswerSelectsTheAgentAndOpensThatEntry() throws {
        let m = AgentsModel.fixtures(now: Self.now)
        m.showAnswer(requestID: "fx-answer-0", from: .mail)
        #expect(m.selectedRow?.key == "hermes")
        #expect(m.page.opened == "fx-answer-0", "an older answer opens in Latest's place")
        #expect(m.latest(of: "hermes")?.id == "fx-answer-0")
        #expect(m.page.cameFrom == .mail && m.page.showingDetail && m.page.scrollTarget == "fx-answer-0")
        var back: ShellTab?
        m.goBack = { back = $0 }
        #expect(m.handlePage(.escape, single: false), "Esc first returns to Latest")
        #expect(m.page.opened == nil)
        #expect(m.handlePage(.escape, single: false))
        #expect(back == .mail, "then back to the item's tab")
        m.showAnswer(requestID: "fx-answer-1")
        #expect(m.page.opened == nil, "the newest answer is Latest itself")
    }

    @Test func theShellsShowAnswerSwitchesToAgentsAndRemembersWhereItCameFrom() {
        let shell = ShellModel.fixtures(tab: .mail)
        shell.showAnswer(requestID: "fx-answer-1")
        #expect(shell.tab == .agents)
        #expect(shell.agents.page.cameFrom == .mail)
        #expect(shell.agents.selectedRow?.key == "hermes")
    }

    @Test func keysMoveThroughAgentsAndHistoryAndOneColumnGoesBack() {
        let m = AgentsModel.fixtures(now: Self.now)
        let rows = m.agentRows
        m.selectAgent(rows[0].key)
        #expect(m.handlePage(.char("j"), single: false))
        #expect(m.selectedRow?.key == rows[1].key)
        m.selectAgent(rows.last!.key)
        _ = m.handlePage(.down, single: false)
        #expect(m.page.history, "past the last agent: History")
        _ = m.handlePage(.char("k"), single: false)
        #expect(!m.page.history && m.selectedRow?.key == rows.last!.key)
        m.page.showingDetail = true
        _ = m.handlePage(.left, single: true)
        #expect(!m.page.showingDetail, "one column: ← returns to the list")
        _ = m.handlePage(.enter, single: true)
        #expect(m.page.showingDetail)
    }

    @Test func copyAndSaveToReadingList() throws {
        let m = AgentsModel.fixtures(now: Self.now)
        let e = try #require(m.exchange("fx-answer-1"))
        var copied = ""
        m.copyText = { copied = $0 }
        m.copy(e)
        #expect(copied == e.reply)
        m.copy(e, withQuestion: true)
        #expect(copied.hasPrefix("**You asked:** What matters in this one?"))
        var saved: SavedItem?
        m.saveAnswer = { saved = $0; return "Saved" }
        m.saveToReadingList(e)
        #expect(saved?.ref == "agent-answer:fx-answer-1")
        #expect(saved?.title == "Hermes: Two dates to act on, nothing else")
        #expect(saved?.text.contains("You asked: What matters in this one?") == true)
        var opened: String?
        m.openItemKey = { opened = $0 }
        m.openItem(e)
        #expect(opened == "<renewal@fieldnotes.example.org>")
    }

    // MARK: Seen: one set, the outbox's

    func outbox() throws -> (AgentSendModel, CounterphaseStore) {
        let (m, store) = try AgentSendTests().model()
        return (m, store)
    }

    @Test func seenIsTheOutboxsOneSetAndSurvivesRelaunch() throws {
        let (send, store) = try outbox()
        send.reloadLog()      // first load: nothing finished yet, the baseline is empty
        try store.insertDispatch(self.send("r1", input: "What matters?", reply: "Two dates.", minutes: 3))
        send.reloadLog()
        let m = AgentsModel(now: { Self.now })
        m.dispatch = send
        #expect(m.isUnviewed(requestID: "r1"))
        #expect(send.hasUnviewedAnswer, "the sidebar dot reads the same set")
        m.markSeen(requestID: "r1")
        #expect(!m.isUnviewed(requestID: "r1") && !send.hasUnviewedAnswer)
        // A new model on the same store: still seen.
        let again = AgentSendModel(store: store, engine: DispatchEngine(store: store, make: { _ in throw ConnectorError.unreadable }),
                                   secrets: MemorySecrets(), make: { _ in throw ConnectorError.unreadable })
        #expect(again.isViewed("r1"))
        m.markNew(requestID: "r1")
        #expect(m.isUnviewed(requestID: "r1"), "Mark as new brings the dot back")
    }

    @Test func viewOnACueGoesThroughTheOneEntryPoint() throws {
        let (send, store) = try outbox()
        send.reloadLog()
        try store.insertDispatch(self.send("r2", input: "Which date?", reply: "The 14th.", minutes: 2))
        send.reloadLog()
        var shown: String?
        send.showRequest = { shown = $0 }
        send.view("r2")
        #expect(shown == "r2" && send.isViewed("r2"))
    }

    @Test func followUpGoesToTheSameAgentsBarWithTheSameItem() throws {
        let (send, store) = try outbox()
        try store.insertDispatch(self.send("r3", input: "What matters?", reply: "Two dates.", item: "<renewal@fieldnotes.example.org>"))
        send.reloadLog()
        let m = AgentsModel(now: { Self.now })
        m.dispatch = send
        let e = try #require(m.exchange("r3"))
        let focus = m.page.barFocus
        m.followUp(e)
        // No window: the same agent is selected and the keyboard is in its bar, with the item still attached.
        #expect(m.page.selectedAgent == m.rowKey(dispatch: "hermes"))
        #expect(m.page.barFocus == focus + 1)
        let followUp = try #require(m.page.barFollowUp)
        #expect(followUp.agent == m.rowKey(dispatch: "hermes"))
        #expect(followUp.item?.subject.key == "<renewal@fieldnotes.example.org>")
        #expect(followUp.placeholder.hasPrefix("Follow up on"))
        #expect(send.session == nil, "nothing floats over the page")
        // Another agent selected: the follow-up does not travel with the bar.
        m.selectAgent("someone-else")
        #expect(m.page.barFollowUp == nil)
    }

    // MARK: Conversation history persistence, sidebar reply line, and pagination

    @Test func readAnswerPersistsAcrossRelaunchAndSidebarShowsReplyFirstLine() throws {
        let (send, store) = try outbox()
        send.reloadLog()
        try store.insertDispatch(self.send("q-old", input: "What is the seed budget?", reply: "Forty pounds for the spring order.\nDetails in notes.", minutes: 60))
        try store.insertDispatch(self.send("q-new", input: "What is the last bookmark we saved?", reply: "The allotment frost chart from Field Notes.\nSaved yesterday evening.", minutes: 4))
        send.reloadLog()

        let firstLaunch = AgentsModel(now: { Self.now })
        firstLaunch.dispatch = send
        firstLaunch.page.saveArchived = { AgentArchive.save($0, to: store) }
        let key = firstLaunch.rowKey(dispatch: "hermes")
        firstLaunch.selectAgent(key)
        #expect(firstLaunch.latest(of: key)?.id == "q-new")
        firstLaunch.markSeen(requestID: "q-new")
        firstLaunch.markSeen(requestID: "q-old")

        // Archive the latest answer too. Reading and handling leave the same stored exchange in the history.
        firstLaunch.archive(requestID: "q-new")

        // Rebuild both models over the same store, as on relaunch.
        let fixedNow = Self.now
        let relaunchedSend = AgentSendModel(store: store, engine: DispatchEngine(store: store, make: { _ in throw ConnectorError.unreadable }),
                                            secrets: MemorySecrets(), make: { _ in throw ConnectorError.unreadable }, now: { fixedNow })
        relaunchedSend.reloadLog()
        let relaunched = AgentsModel(now: { Self.now })
        relaunched.dispatch = relaunchedSend
        relaunched.page.archived = AgentArchive.load(from: store)
        relaunched.selectAgent(key)

        #expect(relaunched.latest(of: key)?.id == "q-old")
        #expect(!relaunched.isUnviewed(requestID: "q-new"))

        let row = try #require(relaunched.agentRows.first { $0.key == key })
        #expect(row.line == "The allotment frost chart from Field Notes.")

        let history = relaunched.earlierLines(of: row)
        let archived = try #require(history.first)
        #expect(history.map(\.id) == ["q-new"])
        #expect(archived.question == "What is the last bookmark we saved?")
        #expect(archived.line == "The allotment frost chart from Field Notes.")
        #expect(archived.asked != nil && archived.archived)

        relaunched.openEarlier(archived)
        #expect(relaunched.latest(of: key)?.reply == "The allotment frost chart from Field Notes.\nSaved yesterday evening.")
    }

    @Test func dispatchHistoryIsCappedAtFiftyPerAgent() throws {
        let (send, store) = try outbox()
        for i in 1...55 {
            try store.insertDispatch(self.send("r-\(i)", input: "Question \(i)?", reply: "Reply line \(i).\nMore text.", minutes: Double(80 - i)))
            var other = self.send("other-\(i)", input: "Other question?", reply: "Other reply.", minutes: Double(i) / 4)
            other.agent = "test-agent"
            try store.insertDispatch(other)
        }
        send.reloadLog()

        let m = AgentsModel(now: { Self.now })
        m.dispatch = send
        let key = m.rowKey(dispatch: "hermes")
        let otherKey = m.rowKey(dispatch: "test-agent")
        #expect(m.hasMoreExchanges(of: key) && m.hasMoreExchanges(of: otherKey))
        #expect(m.conversationHistory(of: key).count == 50)
        #expect(m.conversationHistory(of: key).first?.id == "r-55")

        m.loadMoreExchanges(of: key)
        #expect(!m.hasMoreExchanges(of: key))
        #expect(m.conversationHistory(of: key).count == 55)
        #expect(m.conversationHistory(of: key).last?.id == "r-1")
        #expect(m.conversationHistory(of: otherKey).count == 50)
    }

    // MARK: Health

    @Test func oneFailedReadShowsNothingThreeShowNotUpdating() {
        let m = AgentsModel(now: { Self.now })
        m.page.connections = [AgentConnection(key: "codex", name: "Codex", known: .codex)]
        m.page.noteFailures([.codex], now: Self.now)
        #expect(m.agentRows.first?.state == .ready, "a single failed read shows nothing")
        m.page.noteFailures([.codex], now: Self.now)
        m.page.noteFailures([.codex], now: Self.now)
        let row = m.agentRows.first
        #expect(row?.state == .notUpdating && row?.fix == "Choose folder again…")
        #expect(row?.stateHelp.contains("Asking Codex still works") == true)
        m.page.noteFailures([], now: Self.now)
        #expect(m.agentRows.first?.state == .ready, "the next good read clears it")
    }

    // MARK: Snapshots

    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_AGENTS_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("agents-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func pageSnapshots(_ scheme: ColorScheme) throws {
        // Content widths for 1,100 and 1,800 pt windows with the side panel closed, and a narrow one-column page.
        for (name, width) in [("1100", 915.0), ("1800", 1615.0)] {
            let m = AgentsModel.fixtures(now: Self.now)
            m.choosePageSelection()
            m.selectAgent("hermes")
            try render(name, scheme: scheme, size: CGSize(width: width, height: 900), AgentsTab(model: m))
        }
        let narrow = AgentsModel.fixtures(now: Self.now)
        narrow.selectAgent("hermes")
        try render("narrow-detail", scheme: scheme, size: CGSize(width: 520, height: 900), AgentsTab(model: narrow))
        narrow.backToList()
        try render("narrow-list", scheme: scheme, size: CGSize(width: 520, height: 900), AgentsTab(model: narrow))
        let history = AgentsModel.fixtures(now: Self.now)
        history.selectHistory()
        try render("history", scheme: scheme, size: CGSize(width: 1100, height: 700), AgentsTab(model: history))
    }
}
