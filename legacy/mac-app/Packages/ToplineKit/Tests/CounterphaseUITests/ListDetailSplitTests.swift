// A list beside its reader, the same on every tab (owner, 3 December 2026): the shared `ListDetailSplit`. Clamping,
// a width kept per tab, the double-click reset, which tabs have one, and the cost of a drag: a body-count harness in an
// NSHostingView (never put in a window) shows a drag step lays the list out again without rebuilding it, and the
// Reading list's ranking (`sections`) never runs because the width changed. Synthetic data only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ListDetailSplitTests {
    func freshDefaults() -> UserDefaults {
        let name = "counterphase.tests.split.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: Which tabs

    @Test func everyTabWithAListBesideAReaderHasItsOwnWidth() {
        #expect(ShellTab.mail.splitPanel == .mailList)
        #expect(ShellTab.social.splitPanel == .feedList)
        #expect(ShellTab.saved.splitPanel == .readingList)
        #expect(ShellTab.agents.splitPanel == .agentList, "Agents: the list beside a conversation (4 December 2026)")
        for tab in [ShellTab.brief, .reminders] { #expect(tab.splitPanel == nil, "\(tab) has no list beside a reader") }
        let panels = ShellTab.allCases.compactMap(\.splitPanel)
        #expect(Set(panels).count == panels.count, "no two tabs share a width")
        #expect(Set(panels.map(\.defaultsKey)).count == panels.count)
    }

    // MARK: Clamping

    @Test func theListIsClampedToItsLimitsAndTheReadersFloor() {
        for panel in [ResizablePanel.mailList, .feedList, .readingList, .agentList] {
            let l = panel.limits, reader = SplitLayout.readerMin(panel)
            #expect(SplitLayout.listWidth(panel, stored: 10, content: 1600) == l.min, "\(panel) not below its minimum")
            #expect(SplitLayout.listWidth(panel, stored: 5000, content: 1600) == l.max, "\(panel) not above its maximum")
            #expect(SplitLayout.listWidth(panel, stored: l.standard, content: 1600) == l.standard)
            #expect(SplitLayout.listWidth(panel, stored: .nan, content: 1600) == l.standard, "nonsense: the standard")
            // A narrower tab: the reader keeps its floor, the list gives way down to its minimum, never below.
            let content: CGFloat = l.max + PanelLayout.divider + reader - 50
            #expect(SplitLayout.listWidth(panel, stored: l.max, content: content) == l.max - 50)
            #expect(SplitLayout.listWidth(panel, stored: l.max, content: 300) == l.min)
            #expect(SplitLayout.listMax(panel, content: 0) == l.max, "unmeasured: the maximum")
            // The two panes fit at the floor the shell keeps for them.
            let floor = SplitLayout.floor(panel)
            #expect(floor - SplitLayout.listWidth(panel, stored: l.standard, content: floor) - PanelLayout.divider >= reader)
        }
        #expect(SplitLayout.floor(.mailList) == MailSplitLayout.splitMin)
        #expect(SplitLayout.floor(.readingList) == 720)
    }

    @Test func theShellKeepsRoomForTheTwoPanes() {
        let shell = ShellModel.fixtures(tab: .saved)
        #expect(shell.contentPreferred == SplitLayout.floor(.readingList))
        shell.tab = .mail
        #expect(shell.contentPreferred == MailSplitLayout.splitMin)
        shell.tab = .brief
        #expect(shell.contentPreferred == PanelLayout.contentMin)
    }

    // MARK: Persistence

    @Test func eachTabKeepsItsOwnWidth() {
        let d = freshDefaults()
        let w = PanelWidths(store: d)
        #expect(w.readingList == ResizablePanel.readingList.limits.standard)
        w.set(.readingList, 500); w.commit(.readingList)
        w.set(.mailList, 380); w.commit(.mailList)
        w.set(.feedList, 560); w.commit(.feedList)
        let again = PanelWidths(store: d)
        #expect(again.readingList == 500 && again.mailList == 380 && again.feedList == 560, "restored on launch, per tab")
        d.set(5.0, forKey: ResizablePanel.readingList.defaultsKey)
        #expect(PanelWidths(store: d).readingList == ResizablePanel.readingList.limits.min, "clamped on launch")
    }

    @Test func feedsStartFromMailsOldWidthOnce() {
        let d = freshDefaults()
        d.set(510.0, forKey: ResizablePanel.mailList.defaultsKey)           // before 3 December the two shared it
        let w = PanelWidths(store: d)
        #expect(w.feedList == 510 && w.mailList == 510)
        w.set(.feedList, 400); w.commit(.feedList)
        #expect(PanelWidths(store: d).feedList == 400 && PanelWidths(store: d).mailList == 510, "then they part")
        w.reset(.feedList)
        #expect(PanelWidths(store: d).feedList == 420, "a reset stays the standard, not Mail's width")
    }

    @Test func doubleClickResetsToTheStandard() {
        let d = freshDefaults()
        let w = PanelWidths(store: d)
        w.set(.readingList, 600); w.commit(.readingList)
        w.reset(.readingList)
        #expect(w.readingList == ResizablePanel.readingList.limits.standard)
        #expect(d.object(forKey: ResizablePanel.readingList.defaultsKey) == nil)
        #expect(PanelWidths(store: d).readingList == ResizablePanel.readingList.limits.standard)
    }

    @Test func aDragWritesTheWidthOnceAtTheEnd() {
        let d = freshDefaults()
        let w = PanelWidths(store: d), drag = SplitDrag()
        for x in stride(from: 440.0, through: 700, by: 4) { drag.move(.readingList, to: x, content: 1100) }
        #expect(drag.live == SplitLayout.listMax(.readingList, content: 1100), "clamped while dragging: 1100 - 1 - 360")
        #expect(w.readingList == ResizablePanel.readingList.limits.standard, "nothing written while dragging")
        drag.end(.readingList, in: w)
        w.commit(.readingList)
        #expect(drag.live == nil && w.readingList == 620 && PanelWidths(store: d).readingList == 620)
    }

    // MARK: Cost of a drag

    /// Counts bodies. A class, so the counting is not itself observed.
    @MainActor final class Counts {
        var list = 0, detail = 0, layouts = 0
        var listWidth: CGFloat = 0
    }

    /// A pane that counts its body, and its layouts at a new width through a GeometryReader (which runs per layout,
    /// not per body). Holds a focus binding as Mail's and Feeds' lists do.
    struct Pane: View {
        let counts: Counts
        let isList: Bool
        var focus: FocusState<Bool>.Binding
        var body: some View {
            if isList { counts.list += 1 } else { counts.detail += 1 }
            return GeometryReader { geo in
                let _ = { if isList { counts.layouts += 1; counts.listWidth = geo.size.width } }()
                Color.clear
            }
        }
    }

    /// The shape before 3 December: the tab's split read the stored width, and each drag step wrote it there.
    struct Before: View {
        var widths: PanelWidths
        let counts: Counts
        @FocusState private var focus: Bool
        var body: some View {
            let w = SplitLayout.listWidth(.mailList, stored: widths.mailList, content: 1200)
            HStack(spacing: 0) {
                Pane(counts: counts, isList: true, focus: $focus).frame(width: w)
                Rectangle().frame(width: 1)
                Pane(counts: counts, isList: false, focus: $focus).frame(maxWidth: .infinity)
            }
        }
    }

    struct After: View {
        var widths: PanelWidths
        let drag: SplitDrag
        let counts: Counts
        @FocusState private var focus: Bool
        var body: some View {
            ListDetailSplit(widths: widths, panel: .mailList, content: 1200, drag: drag) {
                Pane(counts: counts, isList: true, focus: $focus)
            } detail: {
                Pane(counts: counts, isList: false, focus: $focus)
            }
        }
    }

    /// Lets SwiftUI apply what changed, as the run loop would between two mouse events.
    func settle(_ host: NSView) {
        RunLoop.main.run(until: Date().addingTimeInterval(0.005))
        host.layoutSubtreeIfNeeded()
    }

    func host<V: View>(_ view: V) -> NSView {
        let h = NSHostingView(rootView: view.frame(width: 1200, height: 700))
        h.frame = CGRect(x: 0, y: 0, width: 1200, height: 700)
        h.layoutSubtreeIfNeeded()
        for _ in 0..<4 { settle(h) }                    // the first passes (environment, focus) are not the drag's
        return h
    }

    static let steps = 60

    @Test func aDragStepLaysTheListOutWithoutRebuildingIt() {
        // Before: each step wrote the observed width.
        let before = Counts(), widthsBefore = PanelWidths()
        let a = host(Before(widths: widthsBefore, counts: before))
        let startBefore = (before.list, before.detail, before.layouts)
        for n in 0..<Self.steps { widthsBefore.set(.mailList, 360 + CGFloat(n) * 3); settle(a) }
        let costBefore = (list: before.list - startBefore.0, detail: before.detail - startBefore.1,
                          layouts: before.layouts - startBefore.2)

        // After: each step moves the split's own drag width.
        let after = Counts(), widthsAfter = PanelWidths(), drag = SplitDrag()
        let b = host(After(widths: widthsAfter, drag: drag, counts: after))
        let startAfter = (after.list, after.detail, after.layouts)
        for n in 0..<Self.steps { drag.move(.mailList, to: 360 + CGFloat(n) * 3, content: 1200); settle(b) }
        let costAfter = (list: after.list - startAfter.0, detail: after.detail - startAfter.1,
                         layouts: after.layouts - startAfter.2)

        print("Split drag, \(Self.steps) steps: before list bodies \(costBefore.list), reader bodies \(costBefore.detail), "
              + "list layouts \(costBefore.layouts); after list bodies \(costAfter.list), reader bodies \(costAfter.detail), "
              + "list layouts \(costAfter.layouts)")
        #expect(costAfter.layouts >= Self.steps - 1, "the list follows the divider (it was laid out at each width)")
        #expect(after.listWidth == 360 + CGFloat(Self.steps - 1) * 3)
        #expect(costAfter.list <= 1, "no list body per drag step")
        #expect(costAfter.detail <= 1, "no reader body per drag step")
        #expect(widthsAfter.mailList == ResizablePanel.mailList.limits.standard, "nothing observed by the shell changed")

        // The end of the drag writes the width once; the panes still are not rebuilt.
        drag.end(.mailList, in: widthsAfter); settle(b)
        #expect(widthsAfter.mailList == 360 + CGFloat(Self.steps - 1) * 3)
        #expect(after.list - startAfter.0 <= 1 && after.listWidth == widthsAfter.mailList)
    }

    /// Mail's own list (fixtures), the shape before and after: the time a drag step takes to apply. Printed, not
    /// checked: wall-clock time varies with the machine's load.
    struct MailBefore: View {
        var widths: PanelWidths
        var model: MailViewModel
        @FocusState private var focus: Bool
        var body: some View {
            let w = MailSplitLayout.listWidth(stored: widths.mailList, content: 1200)
            HStack(spacing: 0) {
                MailListPane(model: model, layout: .split).frame(width: w)
                Rectangle().frame(width: 1)
                Color.clear.frame(maxWidth: .infinity)
            }
        }
    }

    struct MailAfter: View {
        var widths: PanelWidths
        var model: MailViewModel
        let drag: SplitDrag
        @FocusState private var focus: Bool
        var body: some View {
            ListDetailSplit(widths: widths, panel: .mailList, content: 1200, drag: drag) {
                MailListPane(model: model, layout: .split)
            } detail: {
                Color.clear
            }
        }
    }

    @Test func mailsListDragTiming() {
        func mail() -> MailViewModel {
            let m = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                                  body: { MailFixtures.body($0) })
            m.setLayout(.split)
            return m
        }
        let clock = ContinuousClock()
        let wb = PanelWidths(), a = host(MailBefore(widths: wb, model: mail()).counterphaseTheme())
        let before = clock.measure { for n in 0..<Self.steps { wb.set(.mailList, 360 + CGFloat(n) * 3); settle(a) } }
        let wa = PanelWidths(), drag = SplitDrag(), b = host(MailAfter(widths: wa, model: mail(), drag: drag).counterphaseTheme())
        let after = clock.measure { for n in 0..<Self.steps { drag.move(.mailList, to: 360 + CGFloat(n) * 3, content: 1200); settle(b) } }
        // Each step includes the 5 ms the run loop is given; the difference is the work.
        print("Mail list drag, \(Self.steps) steps (each with a 5 ms run-loop turn): before \(before), after \(after)")
    }

    @Test func aWidthChangeDoesNotRankTheReadingListAgain() throws {
        let model = ReadingListModel(store: try CounterphaseStore.inMemory(), now: { MailFixtures.now })
        let now = MailFixtures.now
        for n in 0..<80 {
            let item = SavedItem(ref: "feed:1:\(n)", kind: n % 5 == 0 ? .video : .article, title: "Saved item number \(n)",
                                 source: "Example Weekly", url: URL(string: "https://example.test/\(n)"), feedID: 1, feedItemID: Int64(n),
                                 text: "", saved: now.addingTimeInterval(-Double(n) * 3_600), gist: "A short gist.", minutes: 5)
            _ = try model.store.saveForLater(item, now: item.saved)
        }
        model.reload()
        #expect(model.items.count == 80)
        let widths = PanelWidths(), drag = SplitDrag()
        let h = host(ListDetailSplit(widths: widths, panel: .readingList, content: 1200, drag: drag) {
            ReadingListColumn(model: model)
        } detail: {
            Color.clear
        }.counterphaseTheme())
        let built = model.sectionsBuilt, asked = model.sectionsAsked
        #expect(built > 0, "the list was drawn")
        for n in 0..<Self.steps { drag.move(.readingList, to: 330 + CGFloat(n) * 4, content: 1200); settle(h) }
        drag.end(.readingList, in: widths); settle(h)
        print("Reading list, \(Self.steps) drag steps and the drop: the list asked for its sections "
              + "\(model.sectionsAsked - asked) times, ranked \(model.sectionsBuilt - built) times")
        #expect(model.sectionsBuilt == built, "a resize never ranks the list again, even when the list's body runs")
        // The cache follows the things that change the sections.
        model.filter = .watch
        _ = model.sections
        #expect(model.sectionsBuilt == built + 1, "a new filter: ranked again")
        _ = model.sections
        #expect(model.sectionsBuilt == built + 1)
        #expect(widths.readingList == 330 + CGFloat(Self.steps - 1) * 4)
    }

    // MARK: Measured, printed (wall-clock time varies with load, so nothing here is a gate)

    @MainActor @Observable final class Width { var w: CGFloat = 450 }
    struct Sized<V: View>: View {
        let width: Width
        let content: V
        var body: some View { content.frame(width: width.w, height: 900) }
    }

    /// The Mail reader re-laid out at 1 pt steps of a resize, alone. The translation popover used to wrap the whole
    /// reader (≈ 9–10 ms a step at 450–620 pt on an M-series Mac); hung off a background anchor it is ≈ 2.7 ms.
    @Test func mailReaderResizeStep() {
        let shell = ShellModel.fixtures(tab: .mail), m = shell.mail
        m.setLayout(.split); m.keepReaderFilled()
        guard let item = m.openItem else { Issue.record("no mail open"); return }
        let width = Width()
        let h = host(Sized(width: width, content: MailReaderView(item: item, model: m).environment(\.mailReaderShowsClose, false)
            .counterphaseTheme()))
        let clock = ContinuousClock()
        let idle = clock.measure { for _ in 0..<40 { settle(h) } } / 40
        let step = clock.measure { for n in 0..<175 { width.w = 450 + CGFloat(n); settle(h) } } / 175 - idle
        print("Mail reader, one 1 pt resize step at 450–624 pt: \(step)")
    }

    /// The whole window on each tab with a list beside a reader: a 1 pt list-divider step, a 1 pt menu-divider step and
    /// opening or closing the side panel.
    @Test func windowResizeSteps() {
        for tab in [ShellTab.mail, .social, .saved] {
            let s = ShellModel.fixtures(tab: tab)
            s.mail.setLayout(.split); s.mail.keepReaderFilled()
            let h = host(CounterphaseRootView(model: s).counterphaseTheme())
            s.widths.window = 1200
            for _ in 0..<4 { settle(h) }
            let clock = ContinuousClock(), panel = tab.splitPanel!
            let idle = clock.measure { for _ in 0..<30 { settle(h) } } / 30
            let list = clock.measure { for n in 0..<40 { s.widths.set(panel, panel.limits.min + CGFloat(n)); settle(h) } } / 40 - idle
            let menu = clock.measure { for n in 0..<40 { s.resize(.menu, to: 180 + CGFloat(n)); settle(h) } } / 40 - idle
            let toggle = clock.measure { for _ in 0..<10 { s.toggleRightPanel(); settle(h); settle(h) } } / 10 - idle * 2
            print("Window 1200 pt, \(tab.title): list step \(list), menu step \(menu), side panel toggle \(toggle)")
        }
    }
}
