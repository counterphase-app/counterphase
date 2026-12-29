// Hover text and the Read later pill's state (3 December 2026, Marc: "buttons should have hover information… the
// save to read later button should be clearer and… become filled… If I go back and it's still in the read later list
// the indicator should show that"). The pill's hover text and both states of the Read later pill (pure); the Reading
// list's saved-key set across save, Done, Remove, Undo and a relaunch on the same store; the shell's toggle from Mail
// and Feeds; and AppKit tooltip rectangles in an action bar, hosted in a window that is never shown. Synthetic data.

import Foundation
import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReadLaterStateTests {
    static let now = Date(timeIntervalSince1970: 1_796_000_000)

    // MARK: Hover text

    @Test func pillHoverNamesTitleKeyAndWhatItDoes() {
        #expect(ActionPill.help(ActionCommand.archive.spec {}) == "Archive (E) · Out of the inbox; still in All Mail")
        #expect(ActionPill.help(PillSpec("Feed text", symbol: "text.alignleft", help: "Back to the text the feed gave") {})
                == "Feed text · Back to the text the feed gave")
        #expect(ActionPill.help(PillSpec("Open", key: "↩") {}) == "Open (↩)")
        #expect(ActionPill.help(PillSpec("Same", help: "Same") {}) == "Same")
        #expect(ActionPill.help(ActionCommand.archive.spec(disabled: "Already archived") {}) == "Already archived")
    }

    // MARK: The pill in both states

    @Test func readLaterPillShowsWhetherItIsOnTheList() {
        let tint = Color.blue
        let off = ReadLaterPill.spec(kind: .article, saved: false, tint: tint) {}
        #expect(off.title == "Read later" && off.symbol == "bookmark" && off.key == "Q" && off.primary == nil)
        #expect(ActionPill.help(off) == "Read later (Q) · Save it to your Reading list for later. It leaves this list; Undo brings it back")
        #expect(ReadLaterPill.spec(kind: .video, saved: false, tint: tint) {}.title == "Watch later")
        #expect(ReadLaterPill.spec(kind: .podcast, saved: false, tint: tint) {}.title == "Listen later")

        let on = ReadLaterPill.spec(kind: .video, saved: true, tint: tint) {}
        #expect(on.title == "In Reading list" && on.symbol == "bookmark.fill" && on.key == nil && on.primary == tint)
        #expect(ActionPill.help(on) == "In Reading list · Click to take it out")
        // The tab and the button share the bookmark.
        #expect(off.symbol == ReadingListCopy.symbol && on.symbol == ReadingListCopy.savedSymbol)
        #expect(ReadLaterMenuItem.title(kind: .mail, saved: false) == "Read later")
        #expect(ReadLaterMenuItem.title(kind: .mail, saved: true) == "Remove from Reading list")
    }

    // MARK: The saved-key set

    static func feedItem(_ n: Int64) -> SocialItem {
        SocialItem(id: n, feedID: 4, creator: "Writer", title: "Item \(n)", link: URL(string: "https://example.test/\(n)"),
                   published: now, text: "Calm words to read.", kind: .blog)
    }

    @Test func savedKeysFollowSaveDoneRemoveUndoAndRelaunch() throws {
        let store = try CounterphaseStore.inMemory()
        let m = ReadingListModel(store: store, now: { Self.now })
        let a = Self.feedItem(1), b = Self.feedItem(2)
        let keyA = KnowledgeSubject.feed(a).key, keyB = KnowledgeSubject.feed(b).key
        #expect(!m.isSaved(ref: keyA))

        m.save(SavedDraft.feed(a)); m.save(SavedDraft.feed(b))
        #expect(m.savedRefs == [keyA, keyB])

        let idA = try #require(m.items.first { $0.ref == keyA }?.id)
        m.toggleDone(idA)
        #expect(!m.isSaved(ref: keyA), "done is off the list")
        m.toggleDone(idA)
        #expect(m.isSaved(ref: keyA))

        #expect(m.remove(ref: keyB) == "Removed from your Reading list")
        #expect(!m.isSaved(ref: keyB))
        #expect(m.remove(ref: keyB) == nil, "nothing to remove twice")
        m.undo()
        #expect(m.isSaved(ref: keyB))

        // A relaunch: a new model on the same store sees the same list.
        let again = ReadingListModel(store: store, now: { Self.now })
        #expect(again.savedRefs == [keyA, keyB])
    }

    // MARK: From Mail and Feeds

    @Test func feedPillSavesAtOnceAndTakesItOut() throws {
        let shell = ShellModel.fixtures(tab: .social)
        let item = try #require(shell.social.items.first)
        let action = shell.readLaterAction
        let tint = Color.blue
        #expect(action.pill(item, tint: tint).title == SavedDraft.kind(item).saveLabel)

        action.pill(item, tint: tint).action()
        #expect(action.isSaved(item))
        #expect(action.pill(item, tint: tint).title == "In Reading list", "flips at once")
        #expect(shell.social.notice?.hasPrefix("Saved to Reading list") == true)

        #expect(!shell.social.items.contains { $0.id == item.id }, "out of Feeds (3 December 2026)")

        // "In Reading list" (the item still open somewhere): a click takes it off the list.
        action.pill(item, tint: tint).action()
        #expect(!action.isSaved(item))
        #expect(shell.social.notice == "Removed from your Reading list")

        // Q saves another; removing it in the Reading list clears the pill.
        let other = try #require(shell.social.items.first { $0.id != item.id })
        shell.social.select("i:\(other.id)")
        #expect(shell.handle(.char("q")))
        #expect(action.isSaved(other))
        let id = try #require(shell.readingList.saved.first { $0.feedItemID == other.id }?.id)
        shell.readingList.remove(id)
        #expect(!action.isSaved(other))
    }

    @Test func mailReaderAndCardsShowTheState() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let mail = try #require(shell.mail.items.first { $0.inbox })
        let action = shell.readLaterAction
        func pill(_ bar: MailReaderActions.Bar) -> PillSpec? { bar.items.first { $0.symbol?.hasPrefix("bookmark") == true } }
        var bar = MailReaderActions.bar(mail, model: shell.mail, palette: .light, focus: nil, knowledge: nil, taskApps: nil, readLater: action)
        #expect(pill(bar)?.title == "Read later")

        shell.saveForLater(mail)        // as the context menu or Q does
        bar = MailReaderActions.bar(mail, model: shell.mail, palette: .light, focus: nil, knowledge: nil, taskApps: nil, readLater: action)
        #expect(pill(bar)?.title == "In Reading list" && pill(bar)?.symbol == "bookmark.fill")
        var services = ItemCommandServices(); services.readLater = action
        let list = MailCommands.list(mail, model: shell.mail, services: services)
        #expect(MailQuickActions.pills(mail, list: list, act: { _ in }, dismiss: nil).last?.title == "In Reading list",
                "the row shows the saved marker beside Reply and Archive")

        pill(bar)?.action()
        #expect(!action.isSaved(mail))
        #expect(shell.mail.status == "Removed from your Reading list")
    }

    // MARK: AppKit tooltips

    func tooltipViews(_ v: NSView) -> [ToolTipView] { ((v as? ToolTipView).map { [$0] } ?? []) + v.subviews.flatMap(tooltipViews) }

    /// Lays a view out in a window that is never ordered in (nothing shows on screen).
    func hosted(_ view: some View, width: CGFloat, staticRendering: Bool = false) -> NSView {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 60), styleMask: [.borderless], backing: .buffered, defer: true)
        let h = NSHostingView(rootView: view.counterphaseTheme().environment(\.apStaticRendering, staticRendering).frame(width: width, height: 60))
        w.contentView = h
        h.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        return h
    }

    @Test func actionBarKeepsOneTooltipViewWithARectanglePerPill() throws {
        let bar = ActionBar(items: [ActionCommand.archive.spec {}, ActionCommand.save.spec {},
                                    ReadLaterPill.spec(kind: .article, saved: true, tint: .blue) {}],
                            counterphase: [ActionCommand.summarise.spec {}])
        for width in [700.0, 230.0] {      // all named, then folded into … and the wave menu (fold before shrinking)
            let views = tooltipViews(hosted(bar, width: width))
            #expect(views.count == 1, "one AppKit view per bar at \(width)")
            let v = try #require(views.first)
            let texts = v.regions.map(\.text)
            #expect(texts.contains("Archive (E) · Out of the inbox; still in All Mail"))
            #expect(texts.contains("Save as Markdown… (B) · Save it as a Markdown file in a folder you choose; it stays here too"))
            if width > 500 {
                #expect(texts.contains("In Reading list · Click to take it out"))
                #expect(texts.contains { $0.hasPrefix("Summarise (S)") })
            } else {
                #expect(texts.contains("More: In Reading list") && texts.contains("Counterphase: Summarise (S)"), "the menus name what they hold")
            }
            // Each rectangle answers with its own text, as AppKit asks for it.
            for r in v.regions {
                #expect(v.text(at: CGPoint(x: r.rect.midX, y: r.rect.midY)) == r.text)
            }
            #expect(v.hitTest(NSPoint(x: 5, y: 5)) == nil, "never takes a click")
        }
    }

    @Test func iconButtonOutsideABarGetsItsOwnTooltipAndImagesGetNone() throws {
        let star = FeedIconButton(symbol: "star", help: "Star Example: new items first") {}
        let v = try #require(tooltipViews(hosted(star, width: 100)).first)
        #expect(v.text(at: CGPoint(x: v.bounds.midX, y: v.bounds.midY)) == "Star Example: new items first")
        let tag = NSView.ToolTipTag(0)
        #expect(v.view(v, stringForToolTip: tag, point: .zero, userData: UnsafeMutableRawPointer(bitPattern: 1)) == "Star Example: new items first")

        let bar = ActionBar(items: [ActionCommand.archive.spec {}])
        #expect(tooltipViews(hosted(bar, width: 300, staticRendering: true)).isEmpty, "image renders draw no AppKit views")
    }
}
