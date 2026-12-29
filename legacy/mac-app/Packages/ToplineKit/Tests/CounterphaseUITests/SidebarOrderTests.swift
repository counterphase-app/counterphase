// The left menu's order (3 December 2026): moves, drops, hidden Agents, the number keys, the stored record and Settings.
// No window is opened.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct SidebarOrderTests {
    @Test func movesKeepEveryTabOnceAndMissingTabsFollow() {
        var p = SidebarPreferences()
        #expect(p.ordered == ShellTab.allCases && p.isStandard)
        let all = ShellTab.allCases
        p.order = p.moving(.saved, .top, visible: all)
        #expect(p.ordered == [.saved, .brief, .mail, .reminders, .agents, .social])
        p.order = p.moving(.saved, .down, visible: p.ordered)
        #expect(Array(p.ordered.prefix(2)) == [.brief, .saved])
        p.order = p.moving(.brief, .bottom, visible: p.ordered)
        #expect(p.ordered.last == .brief && Set(p.ordered).count == all.count)
        #expect(p.moving(.brief, .down, visible: p.ordered) == p.ordered, "already last")
        p.order = [.social]
        #expect(p.ordered == [.social, .brief, .mail, .reminders, .agents, .saved], "missing tabs follow in the default order")
    }

    @Test func dropsLandAboveOrBelowTheRow() {
        let p = SidebarPreferences()
        let all = ShellTab.allCases
        #expect(p.dropping(.saved, on: .mail, after: false, visible: all) == [.brief, .saved, .mail, .reminders, .agents, .social])
        #expect(p.dropping(.brief, on: .saved, after: true, visible: all) == [.mail, .reminders, .agents, .social, .saved, .brief],
                "the lower half of the last row puts it at the bottom")
        #expect(p.dropping(.mail, on: .mail, after: true, visible: all) == all, "onto itself: nothing changes")
    }

    @Test func hiddenAgentsKeepsItsPlaceAndMovesStillMove() {
        let p = SidebarPreferences()
        let visible = ShellTab.allCases.filter { $0 != .agents }
        // Feeds up past where Agents would be: it moves above Upcoming in the menu as shown.
        let moved = p.moving(.social, .up, visible: visible)
        #expect(moved.filter { $0 != .agents } == [.brief, .mail, .social, .reminders, .saved])
        #expect(moved.contains(.agents) && moved.count == ShellTab.allCases.count)
    }

    @Test func numberKeysFollowTheMenuAsShown() {
        let shell = ShellModel.fixtures()
        var saved: [SidebarPreferences] = []
        shell.saveSidebar = { saved.append($0) }
        #expect(shell.key(for: .brief) == "1" && shell.key(for: .saved) == "6")
        shell.moveTab(.saved, .top)
        #expect(shell.tabs.first == .saved && shell.key(for: .saved) == "1" && shell.key(for: .brief) == "2")
        #expect(saved.last?.ordered.first == .saved, "each move is saved")
        #expect(shell.handle(.char("1")) && shell.tab == .saved)
        #expect(shell.handle(.char("2")) && shell.tab == .brief)
        #expect(!shell.canMoveTab(.saved, .up) && shell.canMoveTab(.saved, .down))

        shell.dropTab(.mail, on: .saved, after: false)
        #expect(Array(shell.tabs.prefix(2)) == [.mail, .saved])
        shell.agentsConnected = false
        #expect(shell.key(for: .agents) == nil && shell.tabs.count == 5)
        shell.handle(.char("6"))
        #expect(shell.tab != .agents, "no sixth tab while Agents is hidden")
        shell.agentsConnected = true

        shell.resetTabOrder()
        #expect(shell.tabs == ShellTab.allCases && shell.sidebar.order.isEmpty && saved.last?.order == [])
        let count = saved.count
        shell.resetTabOrder()
        #expect(saved.count == count, "no change, nothing written")
    }

    @Test func theRecordRoundTripsAndToleratesOthers() throws {
        let p = SidebarPreferences(order: [.saved, .social])
        let back = try JSONDecoder().decode(SidebarPreferences.self, from: JSONEncoder().encode(p))
        #expect(back.ordered.prefix(2) == [.saved, .social])
        let future = try JSONDecoder().decode(SidebarPreferences.self, from: Data(#"{"order":["inbox","mail"],"pinned":true}"#.utf8))
        #expect(future.ordered.first == .mail && future.ordered.count == ShellTab.allCases.count, "an unknown tab is dropped")
        let empty = try JSONDecoder().decode(SidebarPreferences.self, from: Data("{}".utf8))
        #expect(empty.isStandard)
        let wrong = try JSONDecoder().decode(SidebarPreferences.self, from: Data(#"{"order":"mail"}"#.utf8))
        #expect(wrong.isStandard, "a malformed order reads as the standard one")
    }

    @Test func dragNamesStayApartFromSidePanelSections() {
        #expect(ShellTab(dragName: ShellTab.mail.dragName) == .mail)
        #expect(ShellTab(dragName: "mail") == nil && ShellTab(dragName: "notes") == nil)
        #expect(ExtrasSection(rawValue: ShellTab.saved.dragName) == nil)
    }

    @Test func settingsMovesStartFromWhatIsStored() throws {
        let h = try SettingsHarness()
        let m = h.model
        #expect(m.sidebar.isStandard)
        // The menu moved Reading list to the top while Settings was open.
        try h.store.setSetting(SidebarPreferences.key, json: SidebarPreferences(order: [.saved]))
        m.moveSidebarTab(.social, .up)
        let stored = h.store.preference(SidebarPreferences.key, default: SidebarPreferences())
        #expect(stored.ordered == [.saved, .brief, .mail, .reminders, .social, .agents])
        #expect(m.sidebar == stored && h.calls.contains("prefs"))
        m.resetSidebar()
        #expect(h.store.preference(SidebarPreferences.key, default: SidebarPreferences()).isStandard)
        #expect(h.reopened().sidebar.isStandard)
    }

    @Test func settingsSavesTheSidePanelOrderToo() throws {
        let h = try SettingsHarness()
        let m = h.model
        m.extras.order = ExtrasModel.moved(m.extras.ordered, .notes, .up)
        let stored = h.store.preference(ExtrasPreferences.key, default: ExtrasPreferences())
        #expect(stored.ordered.last != .notes, "the arrows in Settings → Side panel are kept")
    }
}
