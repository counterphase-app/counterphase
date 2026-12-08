// Mail in two panes (owner, 3 December 2026). The layout comes from the tab's width alone, never from selection;
// opening the tab selects the first mail; nothing left shows "All caught up"; the list's width is kept across
// launches; side panels give way so the two panes keep fitting. Snapshots: two panes light and dark, "All caught up"
// and the narrow fallback. Synthetic data only; PNGs are written only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct MailSplitTests {
    func model(_ items: [MailItem] = MailFixtures.items) -> MailViewModel {
        MailViewModel(items: items, actions: PreviewMailActions(), clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    func freshDefaults() -> UserDefaults {
        let name = "counterphase.tests.mailsplit.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    /// Mail that only waits under Held back: no Matters now, nothing in Still to do or Worth reading.
    static var heldOnly: [MailItem] {
        MailFixtures.items.filter { ($0.tier == .held || $0.tier == .heldOld) && !$0.isWorthReading && !$0.todo && $0.later == nil }
    }

    // MARK: Layout from width

    @Test func theLayoutComesFromTheWidthAlone() {
        #expect(MailSplitLayout.mode(width: 1400) == .split)
        #expect(MailSplitLayout.mode(width: MailSplitLayout.splitMin) == .split)
        #expect(MailSplitLayout.mode(width: MailSplitLayout.splitMin - 1) == .single)
        #expect(MailSplitLayout.mode(width: 715) == .single, "the smallest window (900) less the menu")
        #expect(MailSplitLayout.mode(width: 0) == .split, "unmeasured counts as the desktop default")
        // The two panes fit at the threshold: the list at its minimum or more, the reader at its floor.
        let list = MailSplitLayout.listWidth(stored: ResizablePanel.mailList.limits.standard, content: MailSplitLayout.splitMin)
        #expect(list >= ResizablePanel.mailList.limits.min)
        #expect(MailSplitLayout.splitMin - list - PanelLayout.divider >= MailSplitLayout.readerMin)
    }

    @Test func selectionNeverChangesTheLayout() async throws {
        let m = model()
        m.setLayout(.split)
        let before = m.rows.map(\.id)
        for key: ShellKey in [.char("j"), .char("j"), .down, .char("k"), .enter, .char(" "), .char(" "), .escape, .escape] {
            m.handle(key)
            #expect(m.layout == .split, "after \(key)")
        }
        #expect(m.rows.map(\.id) == before, "moving through mail reflows nothing: opened mail keeps its place")
        m.handle(.char("e"))
        await m.pending?.value
        #expect(m.layout == .split && m.isReading, "archive moves the reader on; the layout stays")

        let single = model()
        single.select("i:1")
        single.activate()
        #expect(single.layout == .single && single.isReading, "one column: opening pushes the reader, the layout stays")
    }

    @Test func twoPanesShowTheSelectedMailAndEscKeepsTheReader() throws {
        let m = model()
        m.setLayout(.split)
        let first = try #require(m.openItem)
        m.handle(.char("j"))
        let second = try #require(m.selectedRow?.item)
        #expect(second.id != first.id && m.openItem?.id == second.id, "J changes only the reader's mail")
        #expect(m.handle(.escape) == false, "Esc has nothing to close in two panes")
        #expect(m.openItem?.id == second.id)

        // One column: Esc is Back.
        let s = model()
        s.activate("i:1")
        #expect(s.isReading)
        #expect(s.handle(.escape))
        #expect(!s.isReading)
    }

    // MARK: First mail and All caught up

    @Test func openingTheTabSelectsTheFirstMail() throws {
        let m = model()
        #expect(m.selectedID == "g:todo", "the list alone starts on the first selectable line")
        m.setLayout(.split)
        let first = try #require(m.rows.first { $0.item != nil && $0.isSelectable })
        #expect(m.selectedID == first.id)
        #expect(m.openItem?.id == first.item?.id, "the reader is never empty")

        // Back on the tab later: the mail selected before shows again.
        m.handle(.char("j"))
        let kept = m.selectedID
        m.setLayout(.single)         // the tab left the screen
        m.closeReader()              // as switching tabs does
        m.setLayout(.split)
        #expect(m.selectedID == kept && m.openItem?.id == m.selectedRow?.item?.id)
    }

    @Test func nothingLeftShowsAllCaughtUp() throws {
        let held = Self.heldOnly
        try #require(!held.isEmpty)
        let m = model(held)
        m.setLayout(.split)
        #expect(m.openItem == nil, "no mail outside Held back: nothing to show")
        let summary = MailCaughtUp.of(m.rows)
        #expect(summary.heldCount == held.count)
        #expect(summary.subtitle == "Nothing new needs you.")
        #expect(summary.heldLine?.hasPrefix("\(held.count) held back: ") == true)

        m.openHeldBack()
        let open = try #require(m.openItem, "Open Held back shows its first mail")
        #expect(m.selectedRow?.item?.id == open.id)
        #expect(m.expanded.contains(try #require(summary.held.first).cat))
    }

    @Test func archivingTheLastMailLeavesAllCaughtUp() async throws {
        let visible = Array(MailFixtures.items.filter { $0.tier == .new && !$0.todo }.prefix(2))
        try #require(visible.count == 2)
        let m = model(visible + Self.heldOnly)
        m.setLayout(.split)
        #expect(m.openItem?.id == visible[0].id)
        m.perform(.archive)
        #expect(m.openItem?.id == visible[1].id, "the next mail opens in the same call")
        m.perform(.archive)
        #expect(m.openItem == nil && m.layout == .split, "the reader shows All caught up")
        #expect(MailCaughtUp.of(m.rows).heldCount == Self.heldOnly.count)
        await m.pending?.value
    }

    @Test func caughtUpCountsWhatIsStillToDo() {
        let todo = MailGroup(cat: "todo", label: "Still to do", items: Array(MailFixtures.items.filter(\.todo).prefix(2)),
                             peek: "", showsCount: false, hue: .grey, open: false)
        let news = MailGroup(cat: "newsletter", label: "Newsletters", items: Array(MailFixtures.items.prefix(3)), peek: "",
                             showsCount: true, hue: .grey, open: false)
        let rows = [MailRow(id: "g:todo", kind: .group(todo)), MailRow(id: "h:new", kind: .head(.new, empty: "Nothing new needs you.")),
                    MailRow(id: "h:rest", kind: .head(.held, empty: nil)), MailRow(id: "g:newsletter", kind: .group(news))]
        let s = MailCaughtUp.of(rows)
        #expect(s.waiting.map(\.cat) == ["todo"] && s.held.map(\.cat) == ["newsletter"])
        #expect(s.subtitle == "Nothing new. 2 mails still to do.")
        #expect(s.heldLine == "3 held back: newsletters.")
    }

    // MARK: Peek and Held back in two panes

    @Test func mattersNowRowsPeekBesideTheReader() throws {
        let m = model()
        m.setLayout(.split)
        let card = try #require(m.rows.first { if case .card = $0.kind { true } else { false } })
        m.select(card.id)
        #expect(m.handle(.char(" ")), "a Matters now row opens in place too")
        #expect(m.peekID == card.id && m.openItem?.id == card.item?.id)
        m.handle(.char("j"))
        #expect(m.peekID == nil, "moving folds it back")
    }

    @Test func heldBackGroupKeysWorkBesideTheReader() throws {
        let m = model()
        m.setLayout(.split)
        let group = try #require(m.rows.first { $0.group.map { HeldBulk.eligible($0.cat) } ?? false })
        m.select(group.id)
        #expect(m.isReading, "the reader keeps the last mail")
        #expect(m.selectedHeldGroup?.cat == group.group?.cat, "E and H act on the selected group")
    }

    // MARK: List width

    @Test func theListWidthIsKeptAndResets() {
        let d = freshDefaults()
        let w = PanelWidths(store: d)
        #expect(w.mailList == 420)
        w.set(.mailList, 512)
        w.commit(.mailList)
        #expect(PanelWidths(store: d).mailList == 512, "restored on launch")
        w.set(.mailList, 2000)
        #expect(w.mailList == ResizablePanel.mailList.limits.max)
        w.reset(.mailList)
        #expect(w.mailList == 420 && d.object(forKey: "counterphase.panelWidth.mailList") == nil)
        d.set(10.0, forKey: "counterphase.panelWidth.mailList")
        #expect(PanelWidths(store: d).mailList == ResizablePanel.mailList.limits.min, "clamped on launch")
    }

    @Test func theListGivesWayToTheReader() {
        #expect(MailSplitLayout.listWidth(stored: 420, content: 1400) == 420)
        #expect(MailSplitLayout.listWidth(stored: 600, content: 1000) == 1000 - 1 - MailSplitLayout.readerMin)
        #expect(MailSplitLayout.listWidth(stored: 600, content: 700) == ResizablePanel.mailList.limits.min)
        #expect(MailSplitLayout.listMax(content: 1400) == ResizablePanel.mailList.limits.max)
    }

    // MARK: Side panels

    @Test func theRightPanelGivesWayToKeepTwoPanes() {
        let summary = ResizablePanel.summary.limits
        // 1,500: 184 + 2 + 360 leaves 954 ≥ 880; nothing moves.
        var f = PanelLayout.fit(window: 1500, menu: 184, right: (360, summary), preferred: MailSplitLayout.splitMin)
        #expect(f.menu == 184 && f.right == 360)
        // 1,400: the Summary panel narrows to 334 so the content keeps 880.
        f = PanelLayout.fit(window: 1400, menu: 184, right: (360, summary), preferred: MailSplitLayout.splitMin)
        #expect(f.menu == 184 && f.right == 1400 - 184 - 2 - MailSplitLayout.splitMin)
        // 1,300: even at its minimum the panel leaves too little; it keeps its width and Mail shows one column.
        f = PanelLayout.fit(window: 1300, menu: 184, right: (360, summary), preferred: MailSplitLayout.splitMin)
        #expect(f.menu == 184 && f.right == 360)
        // Dragging the panel wider stops where two panes would no longer fit.
        let dragged = PanelLayout.dragMax(.summary, window: 1500, others: 186, preferred: MailSplitLayout.splitMin)
        #expect(dragged == 1500 - 186 - MailSplitLayout.splitMin, "434 pt, not its 640 maximum")
        #expect(PanelLayout.dragMax(.summary, window: 1500, others: 186) == 640, "other tabs keep the plain floor")
    }

    @Test func trackingStaysBesideTheReaderInTwoPanes() {
        let s = TrackingFixtures.shell()
        s.select(.mail)
        s.mail.setLayout(.split)
        #expect(s.mail.isReading)
        #expect(s.trackingAllowedHere, "two panes: Tracking sits right of the reader")
        #expect(s.contentPreferred == MailSplitLayout.splitMin)
        s.mail.setLayout(.single)
        #expect(s.mail.isReading && !s.trackingAllowedHere, "one column: it steps aside for the pushed reader")
    }

    // MARK: Snapshots

    func write(_ name: String, _ view: some View, width: CGFloat, height: CGFloat, scheme: ColorScheme) throws {
        let framed = view.counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    func shell(_ items: [MailItem] = MailFixtures.items, layout: MailLayout) -> ShellModel {
        let mail = model(items)
        let s = ShellModel(tab: .mail, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: PreviewMailActions()))
        mail.setLayout(layout)
        return s
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func twoPanes(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        let m = shell(layout: .split)
        m.mail.handle(.char("j"))
        try write("mail-split-\(s)", ShellView(model: m), width: 1320, height: 860, scheme: scheme)

        let caught = shell(Self.heldOnly, layout: .split)
        try write("mail-split-caught-up-\(s)", ShellView(model: caught), width: 1320, height: 700, scheme: scheme)
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func narrowFallback(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        let list = shell(layout: .single)
        try write("mail-single-list-\(s)", ShellView(model: list), width: 980, height: 760, scheme: scheme)
        let pushed = shell(layout: .single)
        pushed.mail.activate("i:1")
        try write("mail-single-reader-\(s)", ShellView(model: pushed), width: 980, height: 760, scheme: scheme)
    }
}
