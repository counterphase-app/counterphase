// The action bar (brief §2): the fold order, the Focus-offer rule, which zone each verb lands in, and renders of the
// bar and the reader, wide and narrow, light and dark. Synthetic values only. Always checks that it renders; writes
// PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct ActionBarTests {
    // MARK: Fold order

    typealias Stage = ActionBarFit.Stage

    /// Fold before shrinking (command placement, 7 December 2026; amends the 2 December order): verbs move into their
    /// menus, keeping lead and finish and one named Counterphase verb, before any pill loses its label.
    @Test func foldsBeforeShrinking() {
        func st(_ keys: Bool, _ iv: Int, _ cv: Int, itemIcon: Bool = false, cpIcon: Bool = false, folded: Bool = false) -> Stage {
            Stage(keys: keys, itemVisible: iv, counterphaseVisible: cv, itemIconOnly: itemIcon, counterphaseIconOnly: cpIcon,
                  counterphaseFolded: folded)
        }
        let s = ActionBarFit.stages(items: 4, counterphase: 3, hasKeys: true)
        #expect(s == [
            st(true, 4, 3),
            st(false, 4, 3),                                              // 1. keys
            st(false, 3, 3), st(false, 2, 3),                             // 2. item verbs into …, down to lead + finish
            st(false, 2, 2), st(false, 2, 1),                             // 3. Counterphase verbs into the wave menu
            st(false, 2, 1, itemIcon: true),                              // 4. only then icons
            st(false, 2, 1, itemIcon: true, cpIcon: true),
            st(false, 2, 1, itemIcon: true, cpIcon: true, folded: true),  // 5. one wave menu
            st(false, 1, 1, itemIcon: true, cpIcon: true, folded: true),  // 6. the finish verb folds too
        ])
        let firstIcon = s.firstIndex { $0.itemIconOnly || $0.counterphaseIconOnly }!
        #expect(s[..<firstIcon].allSatisfy { !$0.itemIconOnly && !$0.counterphaseIconOnly })
        #expect(s[firstIcon].itemVisible == 2 && s[firstIcon].counterphaseVisible == 1, "labels go only after the folding")
    }

    @Test func theLeadFoldsOnlyWhereAllowed() {
        let reply = ActionBarFit.stages(items: 3, counterphase: 2, hasKeys: false)
        #expect(!reply.contains { $0.allFolded })
        let feed = ActionBarFit.stages(items: 3, counterphase: 2, hasKeys: false, leadMayFold: true)
        #expect(feed.last?.allFolded == true)
    }

    @Test func theLeadNeverFoldsAndEachStepGivesUpOneThing() {
        for items in 0...6 {
            for cp in 0...4 {
                let s = ActionBarFit.stages(items: items, counterphase: cp, hasKeys: true)
                #expect(Set(s).count == s.count, "no stage repeats")
                #expect(s.allSatisfy { $0.itemVisible == items || ($0.itemVisible >= 1 && items > 0) })
                #expect(s.last?.counterphaseFolded == (cp > 0))
                if items > 0 { #expect(s.map(\.itemVisible).min() == 1) }
                if cp > 0 { #expect(s.map(\.counterphaseVisible).min() == 1) }
            }
        }
        #expect(ActionBarFit.stages(items: 1, counterphase: 0, hasKeys: false).count == 1, "nothing to give up")
    }

    @Test func showsTheMostKeptVerbsInScreenOrder() {
        #expect(ActionBarFit.shown(count: 4, visible: 2, priority: nil) == [0, 1])
        #expect(ActionBarFit.shown(count: 4, visible: 2, priority: [0, 3, 1, 2]) == [0, 3])
        #expect(ActionBarFit.shown(count: 4, visible: 3, priority: [0, 3, 1, 2]) == [0, 1, 3])
    }

    @Test func choosesTheFirstThatFitsElseTheLast() {
        let s = ActionBarFit.stages(items: 3, counterphase: 2, hasKeys: true)
        let width: (Stage) -> CGFloat = { st in
            CGFloat(st.itemVisible * 60 + (st.counterphaseFolded ? 30 : st.counterphaseIconOnly ? 60 : 80 * st.counterphaseVisible)
                    + (st.keys ? 50 : 0))
        }
        #expect(ActionBarFit.choose(s, available: 1_000, width: width) == s[0])
        #expect(ActionBarFit.choose(s, available: 290, width: width)?.keys == false)
        #expect(ActionBarFit.choose(s, available: 10, width: width) == s.last)
    }

    @Test func hoverNamesTheActionAndItsKey() {
        #expect(ActionPill.help(ActionCommand.archive.spec {}) == "Archive (E) · Out of the inbox; still in All Mail")
        #expect(ActionPill.help(ActionCommand.focus.spec(disabled: "Not here") {}) == "Not here")
        #expect(ActionPill.help(PillSpec("Yes, I can") {}) == "Yes, I can")
    }

    @Test func keysAreTheSameEverywhere() {
        #expect(ActionCommand.markUnread.key == "M" && ActionCommand.mute.key == "⇧M" && ActionCommand.summarise.key == "S")
        #expect(ActionCommand.focus.key == "F" && ActionCommand.handOver.key == "⇧A" && ActionCommand.addTask.key == "⇧T")
        #expect([ActionCommand.focus, .summarise, .handOver, .addTask].allSatisfy { $0.group == .counterphase })
        #expect([ActionCommand.reply, .replyAll, .archive, .pin, .later, .markUnread, .mute].allSatisfy { $0.group == .item })
        // No two commands on a surface share a key (Pin/Unpin and read/unread are one toggle each).
        let reader: [ActionCommand] = [.reply, .replyAll, .archive, .pin, .later, .markUnread, .focus, .summarise, .handOver, .addTask]
        let keys = reader.compactMap(\.key) + [ThumbsCopy.upKey, ThumbsCopy.downKey]
        #expect(Set(keys).count == keys.count)
    }

    // MARK: Focus only where it helps

    typealias Facts = FocusOffer.Facts

    @Test func focusIsOfferedForNewslettersArticlesAndLongReads() {
        #expect(FocusOffer.offered(Facts(category: .newsletter, lane: .needsYou)))
        #expect(FocusOffer.offered(Facts(category: .other, lane: .worthReading)))
        #expect(FocusOffer.offered(Facts(category: .other, lane: .needsYou, words: 900)), "a long read, whoever sent it")
        #expect(FocusOffer.offered(Facts(category: .other, lane: .needsYou, words: 320, headings: 3)), "article-shaped")
        #expect(FocusOffer.offered(Facts(category: .notification, lane: .needsYou, words: 300, viewInBrowser: true)))
    }

    @Test func focusIsNotOfferedForAShortPersonalMail() {
        #expect(!FocusOffer.offered(Facts(category: .other, lane: .needsYou)), "no body yet: category and lane decide")
        #expect(!FocusOffer.offered(Facts(category: .other, lane: .needsYou, words: 120)))
        #expect(!FocusOffer.offered(Facts(category: .other, lane: .needsYou, words: 140, headings: 2)), "too short to be worth it")
        #expect(!FocusOffer.offered(Facts(category: .promotion, lane: .held, words: 400, viewInBrowser: true)), "a sale is not an article")
    }

    @Test func factsComeFromTheBody() {
        let words = Array(repeating: "word", count: 300).joined(separator: " ")
        let html = "<p><a href='#'>View this email in your browser</a></p><h1>Title</h1><p>\(words)</p><h2>Part two</h2>"
        let item = MailFixtures.items[0]
        let f = FocusOffer.facts(item, html: html)
        #expect(f.headings == 2 && f.viewInBrowser && (f.words ?? 0) >= 300)
        #expect(FocusOffer.offered(item, html: html))
        #expect(!FocusOffer.offered(item, html: "<p>Can you come on Friday?</p>"))
    }

    // MARK: Zones

    func mail() -> MailViewModel {
        MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    @Test func readerZones() throws {
        let m = mail()
        let personal = try #require(MailFixtures.items.first { $0.id == 1 })
        let letter = try #require(MailFixtures.items.first { $0.id == 5 })
        let knowledge = KnowledgeActions(summarise: { _ in }, handOver: { _ in })
        let a = MailReaderActions.bar(personal, model: m, palette: .light, focus: {}, knowledge: knowledge, taskApps: nil)
        #expect(a.items.first?.title == "Reply" && a.items.allSatisfy { $0.group == .item })
        #expect(!a.items.contains { $0.title == "Matters" || $0.title == "Does not" }, "the thumbs replace them")
        #expect(!a.counterphase.contains { $0.title == "Focus" } && a.counterphaseMore.map(\.title) == ["Focus"],
                "Focus waits in the wave menu")
        #expect(a.extras.map(\.title) == ["Forward", "Mark read"], "… holds the item's own verbs")
        #expect(a.counterphase.allSatisfy { $0.group == .counterphase })
        let b = MailReaderActions.bar(letter, model: m, palette: .light, focus: {}, knowledge: knowledge, taskApps: nil)
        #expect(!b.extras.contains { $0.title == "Focus" } && !b.counterphaseMore.contains { $0.title == "Focus" })
        #expect(b.extras.contains { $0.title == "Block newsletters (keep orders)" })
        #expect(b.counterphase.map(\.title) == ["Summarise", "Focus", "Hand to agent"], "at most three, named")
    }

    @Test func feedVerbsUseTheSharedKeys() {
        let s = SocialActions.items(read: {}, save: {}, mute: {})
        #expect(s.map(\.key) == ["↩", "B", "⇧M"])
    }

    // MARK: Renders

    enum Look: String, CaseIterable { case light, dark }

    func write<V: View>(_ name: String, _ view: V, width: CGFloat, height: CGFloat, look: Look) throws {
        let content = view
            .counterphaseTheme()
            .environment(\.colorScheme, look == .light ? .light : .dark)
            .environment(\.apDarkStyle, .graphite)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height, alignment: .topLeading)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("actionbar-\(name)-\(look.rawValue).png"))
    }

    /// The bar at each width, one strip under another: wide, then each stage of giving way.
    struct Strips: View {
        @Environment(\.apPalette) private var p
        var body: some View {
            let items = [ActionCommand.reply.spec(primary: p.mail) {}, PillSpec("Yes, I can come", primary: p.voice) {},
                         ActionCommand.replyAll.spec {}, ActionCommand.archive.spec {}, ActionCommand.pin.spec {},
                         ActionCommand.later.spec {}, ActionCommand.markUnread.spec {}]
            let cp = [ActionCommand.focus.spec {}, ActionCommand.summarise.spec {}, ActionCommand.handOver.spec {},
                      ActionCommand.addTask.spec("Add to Things") {}]
            let thumbs = ActionThumbs(marked: .up, upHelp: "Should be higher", downHelp: "Should not be here") { _ in }
            VStack(alignment: .leading, spacing: 18) {
                ForEach([1240, 1000, 820, 640, 520, 420, 330], id: \.self) { (w: Int) in
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(w) pt").font(.system(size: 10)).foregroundStyle(p.faint)
                        ActionBar(items: items, counterphase: cp, thumbs: thumbs)
                            .frame(width: CGFloat(w), alignment: .leading)
                    }
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(p.background)
        }
    }

    @Test(arguments: Look.allCases)
    func barGivesWayInOrder(_ look: Look) throws {
        try write("strips", Strips(), width: 1290, height: 560, look: look)
    }

    func shell() -> ShellModel {
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        return ShellModel(tab: .mail, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: actions))
    }

    @Test(arguments: Look.allCases)
    func readerWideAndNarrow(_ look: Look) throws {
        let m = shell()
        m.mail.activate("i:5")                                       // a newsletter: Focus offered
        try write("reader-letter-wide", ShellView(model: m), width: 1440, height: 520, look: look)
        try write("reader-letter-narrow", ShellView(model: m), width: 980, height: 520, look: look)
        m.mail.activate("i:1")                                       // a short personal mail: Focus waits in …
        try write("reader-personal-wide", ShellView(model: m), width: 1440, height: 520, look: look)
        m.mail.giveFeedback(.up, on: m.mail.openItem!)               // the thumb fills; the scope chips show
        try write("reader-personal-marked", ShellView(model: m), width: 1440, height: 520, look: look)
    }
}

extension ActionBarTests {
    @Test func onlyAnOptedInLeadFoldsAndOnlyLast() {
        #expect(!ActionBarFit.stages(items: 3, counterphase: 2, hasKeys: true).contains { $0.allFolded }, "Reply never folds")
        let s = ActionBarFit.stages(items: 1, counterphase: 3, hasKeys: false, leadMayFold: true)
        #expect(s.last?.allFolded == true && s.dropLast().allSatisfy { !$0.allFolded } && s.dropLast().last?.counterphaseFolded == true)
    }
}
