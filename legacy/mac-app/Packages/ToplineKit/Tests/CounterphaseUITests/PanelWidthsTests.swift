// Resizable side panels (owner, 3 December 2026): clamping maths, persistence round trip, double-click reset, and the
// Summary panel's toolbar toggle that replaced its close button. Model-level; no window.

import Testing
import Foundation
import CoreGraphics
@testable import CounterphaseUI

@MainActor
@Suite struct PanelWidthsTests {
    /// A throwaway defaults domain per test.
    func freshDefaults() -> UserDefaults {
        let name = "counterphase.tests.panels.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: Clamping maths

    @Test func limitsClampEachPanel() {
        #expect(ResizablePanel.menu.limits.clamp(100) == 170)
        #expect(ResizablePanel.menu.limits.clamp(900) == 300)
        #expect(ResizablePanel.summary.limits.clamp(200) == 320)
        #expect(ResizablePanel.summary.limits.clamp(700) == 640)
        #expect(ResizablePanel.tracking.limits.clamp(250) == 260)
        #expect(ResizablePanel.tracking.limits.clamp(481) == 480)
        #expect(ResizablePanel.tracking.limits.clamp(.nan) == 300, "nonsense falls back to the default")
    }

    @Test func aWideWindowKeepsTheStoredWidths() {
        let f = PanelLayout.fit(window: 1600, menu: 220, right: (500, ResizablePanel.summary.limits))
        #expect(f.menu == 220 && f.right == 500)
    }

    @Test func theRightPanelGivesWayBeforeTheMenu() {
        // 220 + 1 + 420 + 1 + 500 = 1142: a 1,100 pt window is 42 over, all taken from the Summary panel.
        let f = PanelLayout.fit(window: 1100, menu: 220, right: (500, ResizablePanel.summary.limits))
        #expect(f.menu == 220 && f.right == 458)
        #expect(f.menu + f.right! + 2 + PanelLayout.contentMin == 1100)
    }

    @Test func thenTheMenuShrinks() {
        // Summary at its minimum (320) still leaves 220 + 1 + 420 + 1 + 320 = 962: a 950 pt window takes 12 from the menu.
        let f = PanelLayout.fit(window: 950, menu: 220, right: (500, ResizablePanel.summary.limits))
        #expect(f.right == 320 && f.menu == 208)
    }

    @Test func aWindowTooSmallLeavesEveryPanelAtItsMinimum() {
        let f = PanelLayout.fit(window: 700, menu: 300, right: (640, ResizablePanel.summary.limits))
        #expect(f.menu == 170 && f.right == 320, "panels never go below their minimum; the content takes what is left")
        let none = PanelLayout.fit(window: 500, menu: 300, right: nil)
        #expect(none.menu == 170 && none.right == nil)
    }

    @Test func anUnmeasuredWindowChangesNothing() {
        let f = PanelLayout.fit(window: 0, menu: 250, right: (400, ResizablePanel.tracking.limits))
        #expect(f.menu == 250 && f.right == 400)
    }

    @Test func dragMaxKeepsTheContentFloor() {
        // 1,200 window, menu 184 + two dividers: Summary may take 1200 − 186 − 420 = 594.
        #expect(PanelLayout.dragMax(.summary, window: 1200, others: 186) == 594)
        #expect(PanelLayout.dragMax(.summary, window: 2000, others: 186) == 640, "never past the maximum")
        #expect(PanelLayout.dragMax(.summary, window: 800, others: 186) == 320, "never below the minimum")
    }

    @Test func draggingIsClampedByTheShell() {
        let shell = ShellModel.fixtures(tab: .brief)
        let w = PanelWidths()
        let s = ShellModel(tab: .brief, sideOpen: true, mail: shell.mail, brief: shell.brief, widths: w)
        w.window = 1200
        #expect(s.besideContent == .tracking)
        s.resize(.tracking, to: 1000)
        #expect(w.tracking == 480 && s.trackingWidth == 480)
        s.resize(.tracking, to: 10)
        #expect(w.tracking == 260)
        s.resize(.menu, to: 290)
        #expect(w.menu == 290)
        // A smaller window: 1200 → 900 squeezes Tracking first (290 + 1 + 420 + 1 = 712, so 188 left: Tracking at 260
        // leaves 72 to take from the menu, which stops at 218).
        s.resize(.tracking, to: 480)
        w.window = 900
        #expect(s.trackingWidth == 260 && s.menuWidth == 218)
        #expect(w.tracking == 480 && w.menu == 290, "the stored widths come back when the window grows")
        w.window = 1600
        #expect(s.trackingWidth == 480 && s.menuWidth == 290)
    }

    // MARK: Persistence

    @Test func widthsRoundTripThroughDefaults() {
        let d = freshDefaults()
        let w = PanelWidths(store: d)
        #expect(w.menu == 184 && w.summary == 360 && w.tracking == 300, "defaults on first launch")
        w.set(.menu, 240); w.commit(.menu)
        w.set(.summary, 520); w.commit(.summary)
        w.set(.tracking, 410)                          // dragged but not released: not saved
        let again = PanelWidths(store: d)
        #expect(again.menu == 240 && again.summary == 520 && again.tracking == 300)
    }

    @Test func aSavedWidthOutsideTheLimitsIsClampedOnLaunch() {
        let d = freshDefaults()
        d.set(9000.0, forKey: "counterphase.panelWidth.summary")
        d.set(12.0, forKey: "counterphase.panelWidth.menu")
        let w = PanelWidths(store: d)
        #expect(w.summary == 640 && w.menu == 170)
    }

    // MARK: Reset

    @Test func doubleClickResetsToTheDefaultAndForgetsTheSavedWidth() {
        let d = freshDefaults()
        let w = PanelWidths(store: d)
        w.set(.summary, 600); w.commit(.summary)
        w.set(.tracking, 450); w.commit(.tracking)
        w.reset(.summary)
        #expect(w.summary == 360 && w.tracking == 450, "only that panel")
        #expect(d.object(forKey: "counterphase.panelWidth.summary") == nil)
        #expect(PanelWidths(store: d).summary == 360 && PanelWidths(store: d).tracking == 450)
    }

    // MARK: Summary toggle (replaces the panel's ✕)

    @Test func theToolbarTogglesTheSummaryLikeS() {
        let shell = ShellModel.fixtures(tab: .mail)
        shell.knowledge.services = MemoryKnowledgeServices()
        shell.knowledge.platform = .inert
        shell.widths.window = 1400
        let first = shell.mail.rows.first { $0.item != nil }!
        shell.mail.select(first.id)
        #expect(shell.summaryToggleAvailable && !shell.summaryOpen)
        shell.toggleSummaryPanel()
        #expect(shell.summaryOpen && shell.knowledge.panel?.subject.mailID == first.item!.id)
        #expect(shell.besideContent == .summary && !shell.showsSidePanel, "one right-hand panel at a time")
        shell.toggleSummaryPanel()
        #expect(!shell.summaryOpen)
    }

    @Test func trackingTakesTheSummarysPlace() {
        let shell = ShellModel.fixtures(tab: .mail)
        shell.knowledge.services = MemoryKnowledgeServices()
        shell.knowledge.platform = .inert
        shell.sideOpen = false
        let first = shell.mail.rows.first { $0.item != nil }!
        shell.mail.select(first.id)
        shell.toggleSummaryPanel()
        #expect(shell.summaryOpen && shell.trackingToggleAvailable)
        shell.handle(.char("]"))
        #expect(!shell.summaryOpen && shell.showsSidePanel && shell.besideContent == .tracking)
    }
}
