// Agents page polish (docs/proposals/2026-12-04-agents-polish-fable.md, with Astra's Archive lifecycle; owner's
// decisions in MEMORY.md, 4 December 2026): the block that the pane measures, section structure, row and title copy,
// Earlier, and Archive / Undo / Restore / Delete. Snapshots at 900, 1,320 and 1,800 pt windows, light and dark, side
// panel open and closed, with long synthetic titles and project names. Synthetic data only (example.org); nothing
// opens a window. PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Foundation
import SwiftUI
import AppKit
import Testing
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct AgentsPolishTests {
    static let now = Date(timeIntervalSince1970: 1_780_000_000)

    // MARK: Slice 1 · the block

    @Test func theBlockNeverOverflowsThePane() {
        for w in stride(from: CGFloat(300), through: 2_000, by: 1) {
            for earlier in [true, false] {
                let c = AgentsPageLayout.columns(pane: w, earlier: earlier)
                #expect(c.padding * 2 + c.block <= w || w < 2 * c.padding, "pane \(w)")
                #expect(c.conversation <= AgentsPageLayout.measure)
                #expect(c.block <= AgentsPageLayout.block)
                let inner = w - 2 * c.padding
                if earlier, inner >= AgentsPageLayout.railFrom { #expect(c.rail == 300, "pane \(w)") } else { #expect(c.rail == nil, "pane \(w)") }
            }
        }
        #expect(AgentsPageLayout.block == 1_060 && AgentsPageLayout.railFrom == 860)
    }

    /// Window → the detail pane, with the 184 pt menu, 1 pt dividers and a 300 pt list (the side panel takes 301 when open).
    static func pane(window: CGFloat, sidePanel: Bool) -> CGFloat {
        let content = window - 185 - (sidePanel ? 301 : 0)
        let list = SplitLayout.listWidth(.agentList, stored: 300, content: content)
        return AgentsPageLayout.detail(content: content, list: list)
    }

    @Test func theThreeWidthsFromTheProposal() {
        // 1,320, side panel closed: pane 834, conversation 720, Earlier under Latest, 50 spare.
        let mid = AgentsPageLayout.columns(pane: Self.pane(window: 1_320, sidePanel: false))
        #expect(mid.rail == nil && mid.conversation == 720 && mid.padding == 32)
        // 1,800 closed: 720 │ 40 │ 300, the header's trailing edge is the block's (1,060), not the window's.
        let wide = AgentsPageLayout.columns(pane: Self.pane(window: 1_800, sidePanel: false))
        #expect(wide.rail == 300 && wide.conversation == 720 && wide.block == 1_060)
        // 1,800 open: pane 1,013, inner 949: 609 │ 40 │ 300.
        let wideOpen = AgentsPageLayout.columns(pane: Self.pane(window: 1_800, sidePanel: true))
        #expect(wideOpen.rail == 300 && wideOpen.conversation == 609)
        // 900 closed: one column, the action row folds Copy and Open item into ⋯ so no pill wraps.
        let narrow = AgentsPageLayout.columns(pane: Self.pane(window: 900, sidePanel: false))
        #expect(narrow.rail == nil && narrow.folds)
        #expect(AgentsPageLayout.folds(conversation: 376) && !AgentsPageLayout.folds(conversation: 520) && !AgentsPageLayout.folds(conversation: 720))
        // No Earlier: no rail, whatever the width.
        #expect(AgentsPageLayout.columns(pane: 1_314, earlier: false).rail == nil)
    }

    // MARK: Long synthetic content

    static let longProject = "community-allotment-planting-calendar-and-frost-alerts"

    /// Hermes with long answers over three days, Codex with a long chat title and project, T3 Code waiting on a question.
    static func longModel() -> AgentsModel {
        let t = { (m: Double) in now.addingTimeInterval(-m * 60) }
        var codex = AgentStatus(id: "codex:long", source: .codex, thread: "long", agent: "Codex", project: longProject, branch: "frost-dates",
                                line: "Frost lookup for the planting calendar, with the regional tables and a test for each zone",
                                state: .replied, ts: t(20))
        codex.tail = ["Ran swift test", "Edited FrostTable.swift", "Read PlantingCalendar.swift", "Ran git push origin frost-dates"]
        let items = [
            AgentStatus(id: "t3:ask", source: .t3, agent: "T3 Code", project: longProject, line: "Export the planting calendar as a printable sheet",
                        state: .needsYou, ts: t(4)),
            codex,
        ]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { now })
        // The summaries model's line for the Codex turn, as the cache holds it.
        var book = AgentSummaryBook()
        book.entries[codex.id] = AgentSummaryEntry(digest: AgentSummaryPlan.digest(codex),
                                                   text: "Added the frost dates table and the lookup; all tests pass", at: now)
        m.restore(book: book)
        let long = "Two dates to act on before the committee meets, and nothing else in this newsletter needs you"
        m.page.fixtureExchanges = [
            AgentExchange(id: "lx-1", agent: "hermes", agentName: "Hermes", asked: t(8),
                          prompt: "What matters in this one? Keep it short and tell me only what I have to do and by when.",
                          item: ExchangeItem(key: "<renewal@fieldnotes.example.org>", kind: "Email",
                                             title: "Allotment renewal and the new water butt labelling rules for the spring season",
                                             author: "Field Notes Allotment Association", date: "2026-12-01 09:12"),
                          state: .answered, answered: t(6), reply: AgentExchange.fixtures(now: now)[0].reply, line: long),
            AgentExchange(id: "lx-2", agent: "hermes", agentName: "Hermes", asked: t(1), prompt: "Find a free evening next week for the book club",
                          state: .waiting),
            AgentExchange(id: "lx-3", agent: "hermes", agentName: "Hermes", asked: t(190), prompt: "Summarise this morning's newsletters",
                          state: .answered, answered: t(185), reply: "Six items. **Two** worth reading today.",
                          line: "Morning digest: six items, two of them worth reading over lunch today"),
            AgentExchange(id: "lx-4", agent: "hermes", agentName: "Hermes", asked: t(60 * 22), prompt: "Can the seed order wait?",
                          item: ExchangeItem(key: "<catalogue@seeds.example.org>", kind: "Email", title: "Spring catalogue from the seed cooperative"),
                          state: .answered, answered: t(60 * 22 - 3), reply: "Yes, until February.",
                          line: "The seed order can wait until February without losing the early-bird price"),
        ]
        m.page.fixtureViewed = ["lx-3", "lx-4"]
        m.page.connections = [
            AgentConnection(key: "hermes", name: "Hermes", known: .hermes,
                            dispatch: [DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!, created: now)]),
            AgentConnection(key: KnownAgent.codex.key, name: "Codex", known: .codex),
            AgentConnection(key: KnownAgent.t3Code.key, name: "T3 Code", known: .t3Code),
        ]
        return m
    }

    // MARK: Slice 2 · copy, rows, Earlier

    /// Every string a row, Earlier and History show for the long fixture.
    static func visibleStrings(_ m: AgentsModel) -> [String] {
        var out: [String] = []
        for r in m.agentRows {
            out += [r.name, r.state.word, r.line, r.accessibilityLabel]
            out += m.earlierLines(of: r).flatMap { [$0.line, $0.detail] }
        }
        out += m.historyLines(days: 2).flatMap { [$0.line.line, $0.line.detail] }
        return out
    }

    @Test func noReadyNoRepliedNoNotMarkedDoneNoEllipsis() throws {
        let m = Self.longModel()
        for text in Self.visibleStrings(m) {
            #expect(!text.contains("Ready"), "\(text)")
            #expect(!text.lowercased().contains("replied"), "\(text)")
            #expect(!text.contains("not marked done"), "\(text)")
            #expect(!text.hasSuffix("…"), "\(text)")
        }
        let codex = try #require(m.agentRows.first { $0.key == KnownAgent.codex.key })
        #expect(codex.state == .ready && codex.latest != nil, "a quiet row shows the time it was last heard from instead")
        #expect(codex.stateHelp.hasPrefix("Last heard from Codex at"))
        #expect(codex.line == "Added the frost dates table and the lookup; all tests pass")
        #expect(AgentStatus.defaultDetail(.replied) == "Finished")
    }

    @Test func aNewAnswerWithoutALineShowsTheReplyFirstLineNeverTheQuestionOrAGenericLine() throws {
        let m = Self.longModel()
        m.page.fixtureExchanges[0].line = nil
        let hermes = try #require(m.agentRows.first { $0.key == "hermes" })
        #expect(hermes.newAnswer)
        #expect(hermes.line == "What to do", "shows the reply's first line, not the question")
        #expect(hermes.accessibilityLabel == "Hermes, new answer, What to do")
        #expect(AgentExchange.replyFirstLine("The renewal moved to 14 December.\nPay online.") == "The renewal moved to 14 December.")
        #expect(AgentExchange.questionTitle("") == "Answer")
        let long = String(repeating: "word ", count: 40)
        let cut = AgentExchange.questionTitle(long)
        #expect(cut.count <= 90 && cut.hasSuffix("word") && !cut.hasSuffix("…"), "cut on a whole word")
        #expect(AgentUpdateLine.isGeneric("Hermes replied", agent: "Hermes") && AgentUpdateLine.isGeneric("Replied", agent: "Hermes"))
        #expect(AgentUpdateLine.isGeneric("Hermes answered", agent: "Hermes"))
        #expect(!AgentUpdateLine.isGeneric("The landlord replied", agent: "Hermes"))
        #expect(AgentUpdateLine.unclipped("Two dates to act…") == "Two dates to act")
    }

    @Test func theOutboxNeverReturnsAGenericLineAndAsksAgain() async throws {
        let (send, store) = try AgentSendTests().model()
        send.reloadLog()
        try store.insertDispatch(AgentsPageTests().send("g1", input: "Which date changed?", reply: "The 14th.", minutes: 3))
        // A model that answers with nothing useful: no line is kept, and the views show the question.
        send.writeLine = { _ in AgentPushJudgement(title: "Replied", signal: .held, why: "") }
        send.reloadLog()
        for _ in 0..<200 where send.isWritingLine("g1") { try await Task.sleep(for: .milliseconds(5)) }
        #expect(send.replyLine(try #require(send.log.first { $0.id == "g1" })) == nil)
        // Asked again on the next refresh, and a real line is kept.
        send.writeLine = { _ in AgentPushJudgement(title: "The renewal moved to the 14th", signal: .held, why: "") }
        send.reloadLog()
        for _ in 0..<200 where send.replyLine(send.log.first { $0.id == "g1" }!) == nil { try await Task.sleep(for: .milliseconds(5)) }
        #expect(send.replyLine(try #require(send.log.first { $0.id == "g1" })) == "The renewal moved to the 14th")
        let m = AgentsModel(now: { Self.now })
        m.dispatch = send
        #expect(m.exchange("g1")?.title == "The renewal moved to the 14th")
    }

    @Test func aCodingCardShowsAtMostThreePlainStepsAndNoTranscript() {
        let m = Self.longModel()
        let s = m.visible.first { $0.id == "codex:long" }!
        let steps = CodingEntryView.steps(s)
        #expect(steps.count == 3)
        #expect(!steps.contains { $0.contains("swift test") || $0.contains("git push") }, "plain verbs, not raw shell")
        #expect(CodingEntryView.line(s, model: m) == "Added the frost dates table and the lookup; all tests pass")
        #expect(CodingEntryView.meta(s, model: m).hasPrefix(Self.longProject))
    }

    @Test func earlierHoldsStillAndKeepsConversationHistoryBeyondTwoDays() throws {
        let m = Self.longModel()
        let row = try #require(m.agentRows.first { $0.key == "hermes" })
        let before = m.earlierLines(of: row).map(\.id)
        #expect(before == ["lx-3", "lx-4"], "read older exchanges stay in the agent's conversation history")
        let older = try #require(m.earlierLines(of: row).last)
        #expect(older.question == "Can the seed order wait?")
        m.openEarlier(older)
        #expect(m.latest(of: "hermes")?.id == "lx-4")
        #expect(m.earlierLines(of: row).map(\.id) == before, "opening an entry leaves the list's order and count unchanged")
        // The item is demoted to its own line; the title never shares it.
        #expect(older.detail == "Spring catalogue from the seed cooperative" && older.line.hasPrefix("The seed order can wait"))
        // Personal agent conversation history stays even when coding History is set to Today only.
        m.page.historyShow = 1
        #expect(m.earlierLines(of: row).map(\.id) == before)
    }

    // MARK: Slice 3 · Archive, Undo, Restore, Delete

    /// An outbox with two answers, the newer one unread, created just now (so the Brief's "Your agents" can show it).
    func outbox(now t: Date = Date()) throws -> (AgentsModel, AgentSendModel, CounterphaseStore) {
        let (send, store) = try AgentSendTests().model()
        send.reloadLog()
        func row(_ id: String, _ minutes: Double, _ prompt: String, _ reply: String) -> DispatchSend {
            let body = try! JSONSerialization.data(withJSONObject: ["input": prompt, "instructions": "x"])
            return DispatchSend(id: id, agent: "hermes", origin: "https://hermes.example.ts.net", title: prompt, item: nil, body: body,
                                status: .sent, created: t.addingTimeInterval(-minutes * 60), runID: "run-\(id)", runStatus: "completed",
                                reply: reply, checked: t.addingTimeInterval(-minutes * 60 + 30))
        }
        try store.insertDispatch(row("old", 30, "Can the seed order wait?", "Yes, until February."))
        send.reloadLog()
        send.markViewed(["old"])
        try store.insertDispatch(row("new", 3, "Which date changed?", "The renewal moved to the 14th."))
        send.reloadLog()
        let m = AgentsModel(now: { t })
        m.dispatch = send
        m.page.archived = AgentArchive.load(from: store)
        m.page.saveArchived = { AgentArchive.save($0, to: store) }
        m.page.deleteHistory = { a, st, d in try? store.deleteAgentHistory(agent: a, stream: st, day: d) }
        return (m, send, store)
    }

    @Test func archiveClearsEveryCueAndUndoBringsThemBack() throws {
        let (m, send, store) = try outbox()
        let key = m.rowKey(dispatch: "hermes")
        #expect(m.latest(of: key)?.id == "new" && m.isUnviewed(requestID: "new"))
        #expect(send.hasUnviewedAnswer && send.briefRequests.contains { $0.sendID == "new" })
        #expect(m.agentRows.first { $0.key == key }?.newAnswer == true)
        m.archive(requestID: "new")
        #expect(m.page.undo?.text == "Answer archived.")
        #expect(!send.hasUnviewedAnswer, "the sidebar dot goes")
        #expect(!send.briefRequests.contains { $0.sendID == "new" }, "the Brief's line goes")
        #expect(m.agentRows.first { $0.key == key }?.newAnswer == false, "the row's dot goes")
        #expect(m.latest(of: key)?.id == "old", "the next unarchived answer takes Latest")
        let historyAfterArchive = m.earlierLines(of: m.agentRows.first { $0.key == key }!)
        #expect(historyAfterArchive.map(\.id) == ["new"] && historyAfterArchive.first?.archived == true,
                "the archived answer stays reachable in the agent's conversation history")
        #expect(AgentArchive.load(from: store)[AgentArchive.key(request: "new")] != nil, "kept on this Mac (relaunch)")
        let kept = try store.dispatchSend("new")
        #expect(m.exchange("new") != nil && kept != nil, "the outbox row stays")
        m.undoLast()
        #expect(m.page.undo == nil && !m.isArchived(requestID: "new"))
        #expect(send.hasUnviewedAnswer && send.briefRequests.contains { $0.sendID == "new" } && m.isUnviewed(requestID: "new"),
                "Undo restores exactly what was there, New included")
        #expect(m.latest(of: key)?.id == "new")
        #expect(AgentArchive.load(from: store).isEmpty)
    }

    /// R follows up on the answer (a follow-up is a reply; R is write back everywhere, 7 December 2026).
    @Test func rFollowsUpAndTheItemMenuSaysSo() throws {
        let (m, _, _) = try outbox()
        let key = m.rowKey(dispatch: "hermes")
        m.selectAgent(key)
        #expect(m.handlePage(.char("r"), single: false))
        #expect(m.page.barFollowUp?.agent == key, "the follow-up field opens for this agent")
        let entry = try #require(m.latest(of: key))
        let list = AgentAnswerCommands.list(entry, model: m)
        #expect(list.command("followUp")?.spec.title == "Follow up…" && list.command("followUp")?.spec.key == "R")
        #expect(list.command("archive")?.spec.key == "E" && list.command("delete")?.slot == .lasting)
    }

    @Test func archivingTheLastResultIsAllCaughtUpAndKeepsHistoryBelow() throws {
        let (m, _, _) = try outbox()
        let key = m.rowKey(dispatch: "hermes")
        m.selectAgent(key)
        #expect(m.handlePage(.char("e"), single: false), "E archives the newest result")
        #expect(m.latest(of: key)?.id == "old", "next unarchived result takes Latest")
        #expect(m.handlePage(.char("e"), single: false), "E archives the last unarchived result")
        #expect(m.latest(of: key) == nil, "all archived: Latest shows All caught up")
        #expect(m.isArchived(requestID: "new") && m.isArchived(requestID: "old"))
        let row = try #require(m.agentRows.first { $0.key == key })
        #expect(m.earlierLines(of: row).map(\.id) == ["new", "old"], "All caught up never replaces the conversation history")
        #expect(!m.handlePage(.char("e"), single: false), "nothing unarchived left: E falls through")
        // Clicking an entry in history opens the full message with Restore.
        let archivedLine = try #require(m.earlierLines(of: row).first { $0.id == "new" })
        m.openEarlier(archivedLine)
        #expect(m.latest(of: key)?.id == "new" && m.latest(of: key)?.reply == "The renewal moved to the 14th." && m.isArchived(requestID: "new"))
        m.restore(requestID: "new")
        #expect(!m.isArchived(requestID: "new") && !m.isUnviewed(requestID: "new"), "restored as seen")
        m.backToLatest()
        #expect(m.latest(of: key)?.id == "new")
    }

    @Test func zAndCommandZUndoAndAWaitingRequestCannotBeArchived() throws {
        let m = Self.longModel()
        m.selectAgent("hermes")
        #expect(!m.canArchive(m.exchange("lx-2")!), "a request still waiting")
        m.archive(requestID: "lx-2")
        #expect(m.page.undo == nil)
        _ = m.handlePage(.char("e"), single: false)
        #expect(m.isArchived(requestID: "lx-1") && m.latest(of: "hermes")?.id == "lx-3", "next unarchived answer takes Latest")
        #expect(m.handlePage(.char("z"), single: false))
        #expect(!m.isArchived(requestID: "lx-1") && m.latest(of: "hermes")?.id == "lx-1")
        #expect(!m.handlePage(.char("z"), single: false), "no bar, Z is not taken")
    }

    @Test func aFailedWriteKeepsTheAnswerOpen() {
        let m = Self.longModel()
        m.page.saveArchived = { _ in false }
        m.archive(requestID: "lx-1")
        #expect(!m.isArchived(requestID: "lx-1") && m.page.undo == nil)
        #expect(m.latest(of: "hermes")?.id == "lx-1")
        #expect(m.page.notice == "Couldn't archive it. Try again.")
    }

    @Test func deleteWaitsForTheBarAndUndoDeletesNothing() throws {
        let (m, send, store) = try outbox()
        let key = m.rowKey(dispatch: "hermes")
        try store.recordAgentHistory(m.finishedEntries, now: Date())
        #expect(try store.agentHistoryCount() == 2)
        m.delete(requestID: "new")
        #expect(m.page.undo?.text == "Deleted from this Mac.")
        #expect(m.exchange("new") == nil && m.latest(of: key)?.id == "old", "hidden at once; older unarchived answer takes Latest")
        m.undoLast()
        let stillThere = try store.dispatchSend("new")
        let lines = try store.agentHistoryCount()
        #expect(m.exchange("new") != nil && stillThere != nil && lines == 2, "Undo within the bar deletes nothing")
        m.delete(requestID: "new")
        m.dismissUndo()
        let gone = try store.dispatchSend("new")
        #expect(gone == nil && !send.log.contains { $0.id == "new" }, "gone once the bar goes")
        #expect(try store.agentHistoryCount() == 1, "its History line too")
    }

    @Test func quittingCommitsThePendingAnswerDeleteSynchronously() throws {
        let now = Self.now
        let (m, _, store) = try outbox(now: now)
        try store.recordAgentHistory(m.finishedEntries, now: now)
        let centre = NotificationCenter()
        let token = m.observePendingDeleteOnQuit(in: centre)
        defer { centre.removeObserver(token) }

        m.delete(requestID: "new")
        #expect(m.page.pendingDelete == "new")
        #expect(try store.dispatchSend("new") != nil)
        centre.post(name: NSApplication.willTerminateNotification, object: nil)

        #expect(try store.dispatchSend("new") == nil)
        #expect(try store.dispatchSend("old") != nil)
        #expect(try store.agentHistoryCount() == 1)
        #expect(m.page.pendingDelete == nil && m.page.undo == nil)
    }

    @Test func aCodingTurnIsArchivedByItsIdentityAndALaterTurnComesBack() throws {
        let m = Self.longModel()
        let key = KnownAgent.codex.key
        let s = try #require(m.finished(of: key).first)
        m.selectAgent(key)
        _ = m.handlePage(.char("e"), single: false)
        #expect(m.finished(of: key).isEmpty && m.hasArchivedTurn(of: key))
        #expect(m.page.archived.keys.contains("turn:codex:long@\(Int(s.ts.timeIntervalSince1970))"))
        #expect(m.doneMarks.isEmpty, "separate from Codex's own Mark done")
        // A later turn in the same chat is a new result.
        var later = s
        later.ts = s.ts.addingTimeInterval(300)
        m.show(AgentSnapshot(items: [later], configured: true))
        #expect(m.finished(of: key).first?.id == s.id)
    }

    // MARK: Snapshots

    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let root = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        let dir = URL(fileURLWithPath: root).appendingPathComponent("agents-polish")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: dir.appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func pageAtThreeWidthsSidePanelOpenAndClosed(_ scheme: ColorScheme) throws {
        for window in [900.0, 1_320, 1_800] {
            for side in [false, true] {
                let content = window - 185 - (side ? 301 : 0)
                let m = Self.longModel()
                m.selectAgent("hermes")
                let name = "\(Int(window))-\(side ? "side-open" : "side-closed")"
                try render(name + "-hermes", scheme: scheme, size: CGSize(width: content, height: 1_000), AgentsTab(model: m))
                m.selectAgent(KnownAgent.codex.key)
                try render(name + "-codex", scheme: scheme, size: CGSize(width: content, height: 700), AgentsTab(model: m))
            }
        }
        let archived = Self.longModel()
        archived.selectAgent("hermes")
        archived.archive(requestID: "lx-1")
        try render("1320-archived-undo", scheme: scheme, size: CGSize(width: 1_135, height: 900), AgentsTab(model: archived))
        archived.archive(requestID: "lx-3")
        archived.archive(requestID: "lx-4")
        try render("1320-all-caught-up", scheme: scheme, size: CGSize(width: 1_135, height: 600), AgentsTab(model: archived))
        archived.selectHistory()
        try render("1320-history-restore", scheme: scheme, size: CGSize(width: 1_135, height: 700), AgentsTab(model: archived))
        let history = Self.longModel()
        history.selectHistory()
        try render("1320-history", scheme: scheme, size: CGSize(width: 1_135, height: 700), AgentsTab(model: history))
    }
}
