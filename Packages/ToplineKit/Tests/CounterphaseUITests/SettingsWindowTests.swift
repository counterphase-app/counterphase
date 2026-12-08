// 3 December 2026: Settings closed or went behind the main window after a folder grant, a sign-in or a permission
// prompt. The anchor rule for sheets and panels, and the pane Settings keeps, on fakes.

import Testing
import Foundation
@testable import CounterphaseUI

/// A window as the rule sees it.
final class AnchorFakeWindow {
    let name: String
    let facts: AnchorWindowFacts
    init(_ name: String, _ facts: AnchorWindowFacts = AnchorWindowFacts(visible: true)) { self.name = name; self.facts = facts }
}

private func pick(key: AnchorFakeWindow? = nil, keyParent: AnchorFakeWindow? = nil, settings: AnchorFakeWindow? = nil, main: AnchorFakeWindow? = nil,
                  ordered: [AnchorFakeWindow] = [], preferSettings: Bool = false) -> String? {
    WindowAnchor.pick(key: key, keyParent: keyParent, settings: settings, main: main, ordered: ordered,
                      preferSettings: preferSettings, facts: { $0.facts })?.name
}

@Suite struct WindowAnchorTests {
    let main = AnchorFakeWindow("main")
    let settings = AnchorFakeWindow("settings")

    @Test func settingsFlowsAttachToSettingsEvenWhenTheMainWindowIsKey() {
        #expect(pick(key: main, settings: settings, main: main, ordered: [main, settings], preferSettings: true) == "settings")
        #expect(pick(key: settings, settings: settings, main: main, ordered: [settings, main], preferSettings: true) == "settings")
    }

    @Test func withNoKeyWindowSettingsWinsOverTheMainWindow() {
        // After a picker, a sign-in or a permission prompt there is often no key window: the old fallback
        // (`windows.first`, `mainWindow`) was the main window, which the sheet then brought in front of Settings.
        #expect(pick(settings: settings, main: main, ordered: [main, settings]) == "settings")
    }

    @Test func theKeyWindowWinsForFlowsThatDoNotBelongToSettings() {
        #expect(pick(key: main, settings: settings, main: main, ordered: [main, settings]) == "main")
    }

    @Test func aKeyPanelOrSheetGivesWayToTheWindowItBelongsTo() {
        let sheet = AnchorFakeWindow("sheet", AnchorWindowFacts(visible: true, panel: true))
        #expect(pick(key: sheet, keyParent: settings, settings: settings, main: main) == "settings")
        #expect(pick(key: sheet, keyParent: main, main: main) == "main")
    }

    @Test func closedOrMinimisedWindowsAreSkipped() {
        let closedSettings = AnchorFakeWindow("settings", AnchorWindowFacts(visible: false))
        #expect(pick(settings: closedSettings, main: main, ordered: [main], preferSettings: true) == "main")
        let hiddenMain = AnchorFakeWindow("main", AnchorWindowFacts(visible: false))
        let other = AnchorFakeWindow("other")
        let overlay = AnchorFakeWindow("overlay", AnchorWindowFacts(visible: true, titled: false))
        #expect(pick(main: hiddenMain, ordered: [hiddenMain, overlay, other]) == "other", "the frontmost ordinary window")
        #expect(pick(main: hiddenMain, ordered: [hiddenMain]) == nil)
    }
}

@MainActor @Suite struct SettingsPaneMemoryTests {
    @Test func aReloadKeepsThePane() throws {
        let h = try SettingsHarness()
        h.model.pane = .agents
        h.model.reload()
        #expect(h.model.pane == .agents)
    }

    @Test func thePaneTheReaderChoosesIsRememberedAndKeptWhenSettingsReappears() throws {
        let h = try SettingsHarness()
        var remembered: SettingsPane = .accounts
        var made = 0
        let make = { made += 1; return h.reopened() }
        let first = CounterphaseSettingsScene.opened(nil, pane: remembered, remember: { remembered = $0 }, make: make)
        #expect(first.pane == .accounts && remembered == .accounts, "opening does not report a change")

        first.pane = .knowledge                         // the reader moves to Knowledge and grants a folder
        #expect(remembered == .knowledge)

        // The window appears again (a picker, a sign-in, or closed and reopened): same model, same pane.
        let again = CounterphaseSettingsScene.opened(first, pane: remembered, remember: { remembered = $0 }, make: make)
        #expect(again === first && again.pane == .knowledge && made == 1)

        // A link elsewhere asks for a pane: Settings opens on it.
        let asked = CounterphaseSettingsScene.opened(first, pane: .models, remember: { remembered = $0 }, make: make)
        #expect(asked.pane == .models && remembered == .knowledge, "the requested pane is not reported back as a choice")
    }
}
