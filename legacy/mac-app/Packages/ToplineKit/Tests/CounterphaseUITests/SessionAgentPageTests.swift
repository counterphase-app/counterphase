// A session agent's page ordered by what matters now (Marc, 7 December 2026: "Latest is confusing"): Needs you, then
// Working now, then a quiet Recent list; a calm line when nothing waits or runs; titles and places that are never the
// owner's user or host name; rows that fade with age; keys. Synthetic sessions only (example names, the test
// machine's own user name read at run time). PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Foundation
import SwiftUI
import AppKit
import Testing
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct SessionAgentPageTests {
    static let now = Date(timeIntervalSince1970: 1_780_000_000)     // Thursday 28 May 2026, 20:26 UTC
    static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }
    static func ago(_ minutes: Double) -> Date { now.addingTimeInterval(-minutes * 60) }

    static func session(_ id: String, _ state: AgentStatus.State, minutes: Double, line: String = "Frost dates table",
                        project: String = "garden-planner", branch: String = "frost-dates") -> AgentStatus {
        var s = AgentStatus(id: "claude:" + id, source: .claude, thread: id, agent: "Claude Code", project: project, branch: branch,
                            line: line, state: state, ts: ago(minutes))
        s.host = .terminal
        s.model = "claude-opus-5-5"
        return s
    }

    static func model(_ items: [AgentStatus]) -> AgentsModel {
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { now }, calendar: calendar)
        m.page.connections = [AgentConnection(key: KnownAgent.claudeCode.key, name: "Claude Code", known: .claudeCode)]
        m.selectAgent(KnownAgent.claudeCode.key)
        return m
    }

    static func row(_ m: AgentsModel) throws -> AgentListRow {
        try #require(m.agentRows.first { $0.key == KnownAgent.claudeCode.key })
    }

    static func busy() -> AgentsModel {
        var ask = session("ask", .needsYou, minutes: 3, line: "Seed order export")
        ask.question = "Shall I push the branch?"
        return model([
            ask,
            session("run", .running, minutes: 1, line: "Planting calendar printout"),
            session("done1", .replied, minutes: 20, line: "Frost dates table"),
            session("done2", .replied, minutes: 60 * 5, line: "Water butt labels"),
            session("done3", .replied, minutes: 60 * 26, line: "Allotment rota"),
        ])
    }

    static func calm() -> AgentsModel {
        model([
            session("done1", .replied, minutes: 60 * 3, line: "Frost dates table"),
            session("done2", .replied, minutes: 60 * 30, line: "Allotment rota"),
        ])
    }

    // MARK: Order

    @Test func needsYouThenWorkingThenRecent() throws {
        let m = Self.busy()
        let s = m.sessionSections(of: try Self.row(m))
        #expect(s.order == [.needsYou, .working, .recent])
        #expect(s.needsYou.map(\.id) == ["claude:ask"])
        #expect(s.working.map(\.id) == ["claude:run"])
        #expect(s.recent.map(\.id) == ["claude:done1", "claude:done2", "claude:done3"])
        #expect(!s.calm)
    }

    @Test func sectionsWithNothingAreAbsent() throws {
        let m = Self.model([Self.session("run", .running, minutes: 2)])
        #expect(m.sessionSections(of: try Self.row(m)).order == [.working])
    }

    @Test func finishedWorkIsNeverACardOnlyAListRow() throws {
        let m = Self.model([Self.session("only", .replied, minutes: 1)])
        let row = try Self.row(m)
        let s = m.sessionSections(of: row)
        // Even a session that finished a minute ago is a Recent row, not a card above the page.
        #expect(s.order == [.recent] && s.recent.map(\.id) == ["claude:only"])
        #expect(s.calm, "nothing needs you, nothing runs: the calm line leads")
        // No Earlier rail beside it: one column, the list is the page.
        #expect(m.earlierLines(of: row).count == 0 || row.kind == .coding)
        #expect(AgentsPageLayout.columns(pane: 1_400, earlier: false).rail == nil)
    }

    // MARK: Calm

    @Test func calmLineSaysWhenItWasLastActive() throws {
        let m = Self.calm()
        let s = m.sessionSections(of: try Self.row(m))
        #expect(s.calm)
        #expect(s.calmLine == "Nothing needs you. Last active 3 h ago.")
        let old = Self.model([Self.session("old", .replied, minutes: 60 * 26)])
        #expect(old.sessionSections(of: try Self.row(old)).calmLine == "Nothing needs you. Last active Wed 18:26.")
    }

    @Test func calmLineWithNothingAtAll() throws {
        let m = Self.model([])
        m.page.connections = [AgentConnection(key: KnownAgent.claudeCode.key, name: "Claude Code", known: .claudeCode)]
        guard let row = m.agentRows.first(where: { $0.key == KnownAgent.claudeCode.key }) else { return }
        #expect(m.sessionSections(of: row).calmLine == "Nothing needs you. Nothing from Claude Code in the last two days.")
    }

    @Test func runningIsNotCalm() throws {
        let m = Self.model([Self.session("run", .running, minutes: 2), Self.session("d", .replied, minutes: 30)])
        #expect(!m.sessionSections(of: try Self.row(m)).calm)
    }

    // MARK: Titles and places

    @Test func neverTheOwnersUserOrHostNameAsTitleOrPlace() {
        let user = NSUserName()
        // Marc's report: "Untitled · <user name>" for a session run in the home folder with no title.
        var s = Self.session("home", .replied, minutes: 5, line: "(untitled)", project: user, branch: "")
        s.projectRoot = NSHomeDirectory()
        #expect(s.title == "Chat in your home folder")
        #expect(s.whereLabel == "Home folder")
        #expect(!s.title.contains("Untitled"))
        #expect(!s.title.lowercased().contains(user.lowercased()))
        #expect(!SessionRecentRow.meta(s).lowercased().contains(user.lowercased()))
        #expect(!CodingEntryView.meta(s, model: Self.calm()).lowercased().contains(user.lowercased()))
        #expect(!EarlierLine(status: s).detail.lowercased().contains(user.lowercased()))

        // "Untitled" written in the title slot, and a counted tab name, are not titles either.
        for slot in ["Untitled", "\(user)-74", "zsh"] {
            var t = Self.session("slot", .replied, minutes: 5, line: slot, project: user, branch: "")
            t.projectRoot = NSHomeDirectory()
            #expect(t.title == "Chat in your home folder", "\(slot)")
        }
        // The opening prompt wins over the place.
        var opened = s
        opened.opening = "Tidy the seed catalogue notes\nand more"
        #expect(opened.title == "Tidy the seed catalogue notes")
    }

    @Test func whereLabelFallsBackToTheFolderNeverAUserOrHost() {
        let owner: Set<String> = ["synthuser", "synth-mbp"]
        let home = "/Users/synthuser"
        func w(_ project: String, _ branch: String = "", folder: String? = nil, root: String? = nil) -> String {
            AgentStatus.whereLabel(project: project, branch: branch, folder: folder, root: root, home: home, owner: owner)
        }
        #expect(w("garden-planner", "frost-dates") == "garden-planner · frost-dates")
        #expect(w("synthuser") == "Home folder")
        #expect(w("Users", folder: "synthuser") == "Home folder")
        #expect(w("notes", root: home) == "Home folder")
        #expect(w("synth-mbp", folder: "seed-notes", root: "/Volumes/Work/seed-notes") == "seed-notes")
        #expect(w("t3-0a1b2c3d4e5f", folder: "allotment") == "allotment")
        #expect(w("synth-mbp") == "")
        #expect(w("") == "")
    }

    @Test func noProjectAndNoPromptNamesTheAgent() {
        let s = AgentStatus(id: "codex:x", source: .codex, agent: "Codex", project: "", line: "", state: .replied, ts: Self.now)
        #expect(s.title == "Codex chat")
        #expect(s.isUntitled)
    }

    @Test func aPastedFirstPromptIsStillTheOpening() {
        let pasted = "<pasted_content id=\"b05a\">\n<config>\nseed list\n</pasted_content id=\"b05a\">\nSummarise this list"
        #expect(ClaudeCodeReader.typedWords(pasted) == "Summarise this list")
        let onlyPaste = "<pasted_content id=\"c1\">\n<marketplace>\nPlant rota for spring\n</pasted_content id=\"c1\">"
        #expect(ClaudeCodeReader.typedWords(onlyPaste) == "Pasted: Plant rota for spring")
        #expect(ClaudeCodeReader.typedWords("<command-name>/model</command-name>") == nil)
        #expect(ClaudeCodeReader.typedWords("  Fix the frost table ") == "Fix the frost table")

        func line(_ content: String) -> String {
            let o: [String: Any] = ["type": "user", "message": ["role": "user", "content": content]]
            return String(decoding: try! JSONSerialization.data(withJSONObject: o), as: UTF8.self)
        }
        let head = [#"{"type":"permission-mode"}"#, line("<local-command-stdout>ok</local-command-stdout>"), line(pasted)].joined(separator: "\n")
        #expect(ClaudeCodeReader.opening(head) == "Summarise this list")
    }

    // MARK: Ageing and New

    @Test func rowsFadeWithAge() {
        #expect(SessionAge.of(Self.ago(59), now: Self.now) == .fresh)
        #expect(SessionAge.of(Self.ago(61), now: Self.now) == .today)
        #expect(SessionAge.of(Self.ago(11 * 60 + 59), now: Self.now) == .today)
        #expect(SessionAge.of(Self.ago(12 * 60 + 1), now: Self.now) == .old)
        #expect(SessionAge.fresh.opacity > SessionAge.today.opacity && SessionAge.today.opacity > SessionAge.old.opacity)
        #expect(SessionAge.when(Self.ago(120), now: Self.now, calendar: Self.calendar) == "2 h ago")
        #expect(SessionAge.when(Self.ago(13 * 60), now: Self.now, calendar: Self.calendar) == "07:26")
        #expect(SessionAge.when(Self.ago(26 * 60), now: Self.now, calendar: Self.calendar) == "Wed 18:26")
    }

    @Test func newDotUntilSeenAndOnlyForTheLastTwelveHours() {
        let fresh = Self.session("fresh", .replied, minutes: 120)
        let old = Self.session("old", .replied, minutes: 13 * 60)
        let m = Self.model([fresh, old])
        #expect(m.isNewSession(fresh))
        #expect(!m.isNewSession(old))
        m.markSessionsSeen([fresh, old])
        #expect(!m.isNewSession(fresh))
        // A later turn in the same chat is new again.
        var later = fresh
        later.ts = Self.ago(10)
        #expect(m.isNewSession(later))
    }

    @Test func recentGroupsTodayYesterdayEarlier() {
        let list = [Self.session("a", .replied, minutes: 30), Self.session("b", .replied, minutes: 60 * 22),
                    Self.session("c", .replied, minutes: 60 * 45)]
        let g = SessionRecentBlock.groups(list, now: Self.now, calendar: Self.calendar)
        #expect(g.map(\.title) == ["Today", "Yesterday", "Earlier"])
        #expect(g.map { $0.rows.map(\.id) } == [["claude:a"], ["claude:b"], ["claude:c"]])
    }

    // MARK: Keys

    @Test func keysWalkTheListOpenAndArchive() throws {
        let m = Self.busy()
        #expect(m.handlePage(.right, single: false))
        #expect(m.page.sessionFocus == "claude:run", "→ enters at the first live row")
        _ = m.handlePage(.down, single: false)
        #expect(m.page.sessionFocus == "claude:done1")
        _ = m.handlePage(.char("e"), single: false)
        #expect(m.finished(of: KnownAgent.claudeCode.key).map(\.id) == ["claude:done2", "claude:done3"])
        #expect(m.page.sessionFocus == "claude:done2", "focus moves to the next row")
        _ = m.handlePage(.up, single: false)
        #expect(m.page.sessionFocus == "claude:run")
        _ = m.handlePage(.up, single: false)
        #expect(m.page.sessionFocus == nil, "above the first row: ↑/↓ move between agents again")
        _ = m.handlePage(.right, single: false)
        _ = m.handlePage(.escape, single: false)
        #expect(m.page.sessionFocus == nil)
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
        let dir = URL(fileURLWithPath: root).appendingPathComponent("session-agent-page")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: dir.appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func busyAndCalmPages(_ scheme: ColorScheme) throws {
        try render("busy-1320", scheme: scheme, size: CGSize(width: 1_135, height: 760), AgentsTab(model: Self.busy()))
        try render("calm-1320", scheme: scheme, size: CGSize(width: 1_135, height: 520), AgentsTab(model: Self.calm()))
        try render("busy-900", scheme: scheme, size: CGSize(width: 715, height: 760), AgentsTab(model: Self.busy()))
    }
}
