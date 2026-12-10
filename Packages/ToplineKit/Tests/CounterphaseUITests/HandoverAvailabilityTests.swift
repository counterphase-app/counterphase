// Hand to agent shows only with an agent here or in use (Marc, 3 December 2026): the pure rule, detection by bundle id
// with an injected Launch Services, the sheet's and the Send to agent window's target lists, the Settings switch, and
// every surface (pill, verbs, menu item, newsletter overflow, ⇧A) leaving the verb out when hidden. Synthetic data only;
// no window opens and no app is looked up for real.

import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor
@Suite struct HandoverAvailabilityTests {
    // MARK: The rule

    @Test func nothingHereHidesTheVerb() {
        #expect(!HandoverAvailability.none.shows, "off by default for new installs")
        #expect(HandoverAvailability.none.reason.contains("Off."))
    }

    @Test func installedAppsAloneStayOffUntilOptedIn() {
        #expect(!HandoverAvailability(installed: [.codex]).shows, "opt-in: installed apps alone do not turn it on")
        #expect(!HandoverAvailability(hasFolder: true).shows)
        #expect(!HandoverAvailability(usedBefore: true).shows)
        #expect(!HandoverAvailability(personalAgents: true).shows)
        #expect(HandoverAvailability(installed: [.claude, .codex], enabled: true).reason == "Claude and Codex are on this Mac.")
    }

    @Test func onAndOffDecideOutright() {
        #expect(HandoverAvailability(enabled: true).shows, "On shows it with nothing installed")
        #expect(!HandoverAvailability(installed: HandoverTarget.allCases, hasFolder: true, usedBefore: true, personalAgents: true,
                                      enabled: false).shows, "Off hides it whatever is here")
    }

    // MARK: Detection

    @Test func detectionGoesByBundleID() {
        func found(_ ids: Set<String>) -> [HandoverTarget] { HandoverAvailability.detect(hasApp: { ids.contains($0) }) }
        #expect(found([]).isEmpty)
        #expect(found(["com.apple.Terminal"]).isEmpty, "Terminal alone never counts")
        #expect(found(["com.anthropic.claudefordesktop"]) == [.claude], "the Claude chat app alone is Claude, not Claude Code")
        #expect(found(["com.anthropic.claude-code-url-handler"]) == [.claudeCode], "the CLI's link handler: Claude Code only")
        #expect(found(["com.openai.codex"]) == [.codex])
        #expect(found(["com.t3tools.t3code"]) == [.t3Code])
        #expect(found(["com.openai.codex", "com.t3tools.t3code", "com.anthropic.claudefordesktop"]) == [.claude, .codex, .t3Code])
        #expect(found(["com.anthropic.claude-code-url-handler", "com.anthropic.claudefordesktop"]) == [.claudeCode, .claude])
    }

    @Test func aLinkHandlerAlsoCounts() {
        let found = HandoverAvailability.detect(hasApp: { _ in false }, handler: { $0.scheme == "codex" ? URL(fileURLWithPath: "/Applications/X.app") : nil })
        #expect(found == [.codex])
    }

    // MARK: The sheet's list

    @Test func sheetListsOnlyInstalledAgentsThenFolderAndClipboard() {
        #expect(HandoverAvailability.sheetTargets(installed: []) == [.other, .clipboard])
        #expect(HandoverAvailability.sheetTargets(installed: [.t3Code, .codex]) == [.codex, .t3Code, .other, .clipboard], "in the usual order")
        #expect(HandoverTarget.other.label == "Other agent (folder)")
    }

    @Test func defaultIsTheFirstInstalledUnlessTheLastChoiceIsStillOffered() {
        #expect(HandoverAvailability.defaultTarget(remembered: .claudeCode, installed: [.codex, .t3Code]) == .codex, "Claude Code is gone")
        #expect(HandoverAvailability.defaultTarget(remembered: .t3Code, installed: [.codex, .t3Code]) == .t3Code)
        #expect(HandoverAvailability.defaultTarget(remembered: nil, installed: [.claude]) == .claude)
        #expect(HandoverAvailability.defaultTarget(remembered: .claudeCode, installed: []) == .other, "nothing installed: the folder")
        #expect(HandoverAvailability.defaultTarget(remembered: .clipboard, installed: [.codex]) == .clipboard, "a kept choice")
    }

    // MARK: The coordinator's cache

    final class Mac {
        var apps: Set<String> = []
        var lookups = 0
    }

    func center(_ mac: Mac, configure: (MemoryKnowledgeServices) -> Void = { _ in }) -> (KnowledgeCenter, MemoryKnowledgeServices) {
        let s = MemoryKnowledgeServices()
        configure(s)
        let c = KnowledgeCenter()
        c.services = s
        c.platform = KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in false },
                                       openApp: { _ in false }, reveal: { _ in },
                                       hasApp: { mac.lookups += 1; return mac.apps.contains($0) })
        return (c, s)
    }

    @Test func centreCachesDetectionAndRefreshesOnRequest() {
        let mac = Mac()
        let (c, _) = center(mac) { $0.settings.handoverEnabled = true }
        #expect(c.showsHandOver)
        let after = mac.lookups
        _ = (0..<50).map { _ in c.showsHandOver }
        #expect(mac.lookups == after, "reading it never asks Launch Services again")
        mac.apps = ["com.openai.codex"]
        #expect(c.availability.installed.isEmpty, "cached until the next refresh")
        c.refreshAvailability()   // the runtime calls this when the app becomes active
        #expect(c.showsHandOver && c.availability.installed == [.codex])
    }

    @Test func existingHistoryAndSavedSettingsMigrateToOnWhileFreshInstallsStayOff() {
        // Saved hand-over folder migrates existing install to On.
        let (folder, _) = center(Mac()) { $0.settings.handoverFolderPath = "/Users/tester/Hand-overs" }
        #expect(folder.showsHandOver)
        // Past hand-over history migrates existing install to On.
        let (used, _) = center(Mac()) { s in
            s.recordHandover(KnowledgeSubject(key: "k", kind: .feed, title: "T", date: Date(timeIntervalSince1970: 0)),
                             agent: "clipboard", file: nil, status: "copied", via: nil, ref: nil)
        }
        #expect(used.showsHandOver)
        // A fresh install with a connected personal agent but no hand-over history stays Off until opted in.
        let (personal, _) = center(Mac())
        personal.agentSignals = { (connected: true, sent: false) }
        #expect(!personal.showsHandOver)
        personal.setHandoverEnabled(true)
        #expect(personal.showsHandOver && personal.availability.reason == "A personal agent is connected.")
    }

    @Test func settingsSwitchIsSavedAndApplied() throws {
        let (c, s) = center(Mac())
        #expect(!c.showsHandOver && !c.handoverWarningSeen)
        c.setHandoverEnabled(true)
        #expect(s.settings.handoverEnabled && s.settings.handoverWarningSeen && c.showsHandOver)
        c.setHandoverEnabled(false)
        #expect(!s.settings.handoverEnabled && !c.showsHandOver && s.settings.handoverOptInMigrated)
        // Legacy settings decode safely: explicit on stays on, explicit off stays off, automatic waits for migration.
        let legacyAuto = try JSONDecoder().decode(KnowledgeSettings.self, from: Data(#"{"lastAgent":"codex"}"#.utf8))
        #expect(!legacyAuto.handoverEnabled && !legacyAuto.handoverOptInMigrated && legacyAuto.hasSavedHandoverSettings)
        let legacyOn = try JSONDecoder().decode(KnowledgeSettings.self, from: Data(#"{"showHandover":"on"}"#.utf8))
        #expect(legacyOn.handoverEnabled && legacyOn.handoverOptInMigrated)
        let legacyOff = try JSONDecoder().decode(KnowledgeSettings.self, from: Data(#"{"showHandover":"off"}"#.utf8))
        #expect(!legacyOff.handoverEnabled && legacyOff.handoverOptInMigrated)
        var saved = KnowledgeSettings(); saved.handoverEnabled = true; saved.handoverWarningSeen = true
        let roundTrip = try JSONDecoder().decode(KnowledgeSettings.self, from: JSONEncoder().encode(saved))
        #expect(roundTrip.handoverEnabled && roundTrip.handoverWarningSeen)
    }

    // MARK: The sheet and the window

    @Test func draftOffersOnlyWhatIsInstalled() {
        let mac = Mac()
        mac.apps = ["com.openai.codex"]
        let (c, s) = center(mac)
        #expect(s.settings.lastAgent == "claude_code", "the stored default")
        c.handOver(KnowledgeSubject(key: "k1", kind: .feed, title: "Piece", date: Date(timeIntervalSince1970: 0)))
        let d = try! #require(c.handover)
        #expect(d.targets == [.codex, .other, .clipboard])
        #expect(d.target == .codex, "the first installed agent, not the absent remembered one")
    }

    @Test func draftWithNothingInstalledButSwitchedOnOffersFolderAndClipboard() {
        let (c, _) = center(Mac()) { $0.settings.showHandover = .on }
        #expect(c.showsHandOver)
        c.handOver(KnowledgeSubject(key: "k2", kind: .feed, title: "Piece", date: Date(timeIntervalSince1970: 0)))
        let d = try! #require(c.handover)
        #expect(d.targets == [.other, .clipboard] && d.target == .other)
    }

    @Test func sendWindowListsInstalledCodingAgentsOnly() throws {
        let mac = Mac()
        mac.apps = ["com.t3tools.t3code"]
        let (c, _) = center(mac)
        let store = try CounterphaseStore.inMemory()
        let m = AgentSendModel(store: store, engine: DispatchEngine(store: store) { _ in throw ConnectorError.insecureEndpoint },
                               secrets: MemorySecrets(), make: { _ in throw ConnectorError.insecureEndpoint })
        m.knowledge = c
        #expect(m.targets == [.coding(.t3Code), .coding(.other), .coding(.clipboard)])
        #expect(m.label(.coding(.other)) == "Other agent (folder)")
        #expect(m.lastTarget == .coding(.claudeCode), "the stored default before a composer opens")
        #expect(m.compose(nil).target == .coding(.t3Code), "the composer moves off an app that is not here")
    }

    // MARK: Every surface

    @Test func hiddenVerbLeavesEverySurface() {
        let subject = KnowledgeSubject(key: "k3", kind: .feed, title: "Piece", date: Date(timeIntervalSince1970: 0))
        let hidden = KnowledgeActions(summarise: { _ in }, handOver: nil)
        let shown = KnowledgeActions(summarise: { _ in }, handOver: { _ in })
        #expect(!hidden.canHandOver && shown.canHandOver)
        let titles = { (k: KnowledgeActions) in CounterphaseVerbs.specs(subject, knowledge: k, taskApps: nil).map(\.title) }
        #expect(!titles(hidden).contains("Hand to agent"), "the pills, the reader's bar and the Focus toolbar")
        #expect(titles(shown).contains("Hand to agent"))
        // The newsletter overflow's "Hand to agent…".
        let actions = SmartActions(primary: SmartAction(.read, title: "Read"),
                                   overflow: [SmartAction(.summarise, title: "Summarise"), SmartAction(.handOver, title: "Hand to agent…")])
        #expect(SmartActionRow.offered(actions, handOver: false).overflow.map(\.title) == ["Summarise"])
        #expect(SmartActionRow.offered(actions, handOver: true) == actions)
    }

    @Test func shiftAPassesOnWhileHidden() {
        let shell = ShellModel.fixtures(tab: .mail)
        shell.knowledge.services = MemoryKnowledgeServices()
        shell.knowledge.platform = .inert   // no agent apps
        let first = shell.mail.rows.first { $0.item != nil }!
        shell.mail.select(first.id)
        #expect(!shell.knowledge.showsHandOver && !shell.knowledgeActions.canHandOver)
        #expect(!shell.handleKnowledgeKey(.char("A")) && shell.knowledge.handover == nil, "⇧A does nothing")
        shell.knowledge.setHandoverVisibility(.on)
        #expect(shell.knowledgeActions.canHandOver)
        #expect(shell.handleKnowledgeKey(.char("A")) && shell.knowledge.handover != nil)
    }
}
