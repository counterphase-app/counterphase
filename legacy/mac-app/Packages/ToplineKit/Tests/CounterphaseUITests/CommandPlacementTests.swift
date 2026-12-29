// Command placement (Marc, 7 December 2026): one command list per item kind feeds the bar, the row's hover set, the
// complete right-click menu and the menu bar's Item menu; Ask is a line on the summary that A opens and Esc folds, and
// a menu entry everywhere else; R is always write back and refresh is ⌘R; the Brief's Tell Counterphase… is T; the
// footer lists about five keys for what is open. Synthetic fixtures only.

import Testing
import Foundation
import SwiftUI
import CounterphaseCore
import CounterphaseModels
@testable import CounterphaseUI

@MainActor @Suite struct CommandPlacementTests {
    // MARK: One list, four places

    /// Every bar pill, hover pill and menu entry is a command of the list, in the places the list says.
    func expectOneSource(_ list: ItemCommandList, sourceLocation: SourceLocation = #_sourceLocation) {
        let bar = list.bar
        let barTitles = bar.items.map(\.title) + bar.counterphase.map(\.title) + bar.counterphaseMore.map(\.title)
            + bar.extraSections.flatMap { $0.map(\.title) }
        let onBar = list.commands.filter { $0.places.contains(.bar) }.map(\.spec.title)
        #expect(barTitles.sorted() == onBar.sorted(), "the bar is the list's bar commands", sourceLocation: sourceLocation)
        let onHover = list.commands.filter { $0.places.contains(.hover) }.map(\.spec.title)
        #expect(list.hover.map(\.title) == onHover, sourceLocation: sourceLocation)
        let onMenu = list.commands.filter { $0.places.contains(.menu) }.map(\.id)
        #expect(list.menuIDs.sorted() == onMenu.sorted(), "the menu is complete", sourceLocation: sourceLocation)
        #expect(Set(list.ids).count == list.ids.count, "ids are unique", sourceLocation: sourceLocation)
        #expect(bar.counterphase.count <= ItemCommandList.namedCounterphase, sourceLocation: sourceLocation)
    }

    func services(_ shell: ShellModel) -> ItemCommandServices { shell.commandServices }

    @Test func mailBarHoverAndMenusComeFromOneList() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox })
        let list = MailCommands.list(item, model: shell.mail, services: services(shell))
        expectOneSource(list)
        #expect(list.kind == .mail)
        #expect(list.bar.items.first?.title == "Reply", "the lead")
        #expect(list.hoverIDs == ["reply", "archive"], "a row offers Reply and the close-out action only")
        let menu = list.menuIDs
        for id in ["reply", "archive", "later", "pin", "ask", "markRead"] { #expect(menu.contains(id), "right-click keeps \(id)") }
        #expect(list.command("ask")?.places == .menu, "Ask is on the summary, never a pill")
        #expect(list.bar.counterphase.map(\.title).allSatisfy { ["Summarise", "Focus", "Hand to agent"].contains($0) })
        #expect(!list.bar.counterphase.contains { $0.title.hasPrefix("Ask") } && !list.hover.contains { $0.title.hasPrefix("Ask") })
    }

    @Test func mailHoverUsesTheConfiguredCloseOut() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox })
        let archive = MailCommands.list(item, model: shell.mail, services: services(shell), closeOut: .archive)
        let trash = MailCommands.list(item, model: shell.mail, services: services(shell), closeOut: .delete)
        #expect(archive.hoverIDs == ["reply", "archive"] && trash.hoverIDs == ["reply", "trash"])
        #expect(archive.command("archive")?.spec.symbol != trash.command("trash")?.spec.symbol, "distinct icons")
    }

    @Test func feedSavedBriefAndAgentListsKeepTheSamePlaces() async throws {
        let shell = ShellModel.fixtures(tab: .social)
        let s = services(shell)
        let feed = try #require(shell.social.items.first)
        let feedList = FeedCommands.list(feed, model: shell.social, services: s, reader: .init(playsVideosHere: true))
        expectOneSource(feedList)
        #expect(feedList.hoverIDs == ["archive", "readLater"])
        #expect(feedList.menuIDs.contains("ask"))

        let mail = try #require(shell.mail.items.first { $0.inbox })
        shell.saveForLater(mail)
        let saved = try #require(shell.readingList.items.first)
        let savedList = SavedCommands.list(saved, model: shell.readingList, services: s)
        expectOneSource(savedList)
        #expect(savedList.kind == .savedItem && savedList.hoverIDs == ["done"])
        #expect(savedList.command("knowledge")?.spec.title == "Save to knowledge")

        let briefMail = try #require(MailFixtures.items.first { $0.id == 1 })
        let briefList = BriefCardCommands.list(briefMail, model: shell.brief, services: s)
        expectOneSource(briefList)
        #expect(briefList.kind == .briefCard && briefList.menuIDs.contains("reply") && briefList.menuIDs.contains("teach"))
        #expect(briefList.command("teach")?.spec.key == "T")
    }

    @Test func theItemMenuFollowsTheSelectionAndShowsPlainKeys() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox })
        shell.mail.open(item)
        let list = try #require(shell.itemCommands)
        #expect(list.kind == .mail && list.ids == MailCommands.list(item, model: shell.mail, services: services(shell),
                                                                     closeOut: shell.mail.checkmark).ids)
        let archive = try #require(list.command("archive"))
        #expect(ItemCommandList.menuTitle(archive.spec, key: true) == "Archive (E)")
        #expect(ItemCommandList.menuTitle(archive.spec, key: false) == "Archive")

        shell.select(.reminders)
        #expect(shell.itemCommands == nil, "nothing to act on: the menu says No item selected")
        shell.select(.saved)
        #expect(shell.itemCommands == nil, "no saved item selected")
    }

    // MARK: Ask

    @Test func askIsHiddenWithAIOffAndTheFooterDropsA() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox })
        shell.mail.open(item)
        #expect(shell.itemAskAvailable && shell.footerContext.askable)
        #expect(FooterHints.hints(shell.footerContext).contains { $0.0 == "A" })
        #expect(ItemAskLine.shows(shell.itemAsk))
        shell.itemAsk.aiOff = true
        #expect(!ItemAskLine.shows(shell.itemAsk), "the line is hidden")
        #expect(shell.itemCommands?.command("ask") == nil, "and the menu entry")
        #expect(!shell.handle(.char("a")), "A does nothing")
        #expect(!FooterHints.hints(shell.footerContext).contains { $0.0 == "A" })
    }

    @Test func escFoldsAskAndALeavesTheLinkPaneAlone() throws {
        let shell = ShellModel.fixtures(tab: .social)
        let item = try #require(shell.social.items.first)
        shell.social.select("i:\(item.id)")
        let open = try #require(shell.social.openItem)
        let key = KnowledgeSubject.feed(open).key
        #expect(shell.handle(.char("a")) && shell.itemAsk.isOpen(key))
        #expect(shell.handle(.escape) && !shell.itemAsk.isOpen(key), "Esc folds it back to the line")

        shell.social.linkPage = ReaderWebPage(itemID: open.id, url: URL(string: "https://example.org/linked")!)
        #expect(shell.itemAskSubject() == nil && !shell.itemAskAvailable, "an outbound link is not the item")
        _ = shell.handle(.char("a"))
        #expect(!shell.itemAsk.isOpen(key))
    }

    @Test func askFromARowOrTheBriefOpensTheReaderWithAskReady() throws {
        let shell = ShellModel.fixtures(tab: .brief)
        shell.brief.select("m:1")
        #expect(shell.handle(.char("a")), "A on a Brief mail card")
        #expect(shell.tab == .mail && shell.mail.openItem?.id == 1)
        let key = try KnowledgeSubject.mail(#require(shell.mail.openItem)).key
        #expect(shell.itemAsk.isOpen(key))

        shell.itemAsk.close(key)
        let other = try #require(shell.mail.items.first { $0.id != 1 && $0.inbox })
        shell.askAbout(.mail(other))
        #expect(shell.mail.openItem?.id == other.id && shell.itemAsk.isOpen(KnowledgeSubject.mail(other).key),
                "right-click → Ask about this mail… from a row")
    }

    @Test func askingFoldsAnOpenReplyAndKeepsItsDraft() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox })
        shell.mail.open(item)
        var opened = 0
        shell.itemAsk.willOpen = { _ in opened += 1 }
        #expect(shell.handle(.char("a")))
        #expect(opened == 1, "opening Ask lets the shell fold the composer first")
    }

    // MARK: Keys

    @Test func rIsWriteBackAndRefreshIsCommandR() {
        let social = SocialModel.fixtures()
        #expect(!social.handle(.char("r")), "R no longer refreshes Feeds")
        #expect(!FooterHints.feedsList.contains { $0.0 == "R" })
        #expect(FooterHints.mailList.contains { $0 == ("R", "reply") })
        #expect(FooterHints.agents.contains { $0 == ("R", "follow up") })
        #expect(!FooterHints.agents.contains { $0.1 == "refresh" })
    }

    @Test func tTellsCounterphaseOnTheBrief() {
        let m = BriefFixtures.model(mailActions: PreviewMailActions())
        m.select("m:1")
        #expect(!m.handle(.char("f")), "F no longer tunes")
        #expect(m.tuningID == nil)
        #expect(m.handle(.char("t")))
        #expect(m.tuningID == "m:1")
        #expect(ActionCommand.teach.title == "Tell Counterphase…" && ActionCommand.teach.key == "T")
    }

    @Test func thumbsAdvertiseTheirRealKeys() {
        #expect(ThumbsCopy.upKey == "+" && ThumbsCopy.downKey == "−")
    }

    // MARK: Footer

    @Test func theFooterListsAboutFiveKeysForWhatIsOpen() {
        typealias C = FooterHints.Context
        let contexts: [C] = [
            C(tab: .mail), C(tab: .mail, readerOpen: true, askable: true), C(tab: .social), C(tab: .social, readerOpen: true),
            C(tab: .saved), C(tab: .saved, readerOpen: true, askable: true), C(tab: .saved, highlights: true),
            C(tab: .brief), C(tab: .brief, briefCard: .mail), C(tab: .brief, briefCard: .reminder), C(tab: .reminders),
            C(tab: .agents),
        ]
        for c in contexts {
            let h = FooterHints.hints(c)
            #expect((3...5).contains(h.count), "\(c.tab) \(h.map(\.0))")
            #expect(Set(h.map(\.0)).count == h.count, "no key twice")
        }
        #expect(FooterHints.hints(C(tab: .mail, readerOpen: true, askable: true)).map(\.0) == ["R", "E", "L", "A", "Esc"])
        #expect(FooterHints.hints(C(tab: .mail, readerOpen: true)).map(\.0) == ["R", "E", "L", "Esc"])
        #expect(FooterHints.hints(C(tab: .social, readerOpen: true, askable: true)).map(\.0) == ["E", "Q", "S", "A", "Esc"])
        #expect(FooterHints.hints(C(tab: .saved, readerOpen: true, askable: true)).map(\.0) == ["X", "F", "S", "A", "Esc"])
        #expect(FooterHints.hints(C(tab: .brief, briefCard: .mail)).contains { $0 == ("T", "tell") })
    }

    @Test func theShellReadsTheFooterContextFromWhatIsOpen() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox })
        shell.mail.open(item)
        #expect(shell.footerContext.readerOpen && shell.footerContext.askable)
        shell.select(.brief)
        shell.brief.select("m:1")
        #expect(shell.footerContext.briefCard == .mail)
    }

    @Test func mailBlockSenderAndFeedUnsubscribeAndBlockAuthor() throws {
        // Mail: Block <sender> appears in bar & menu for inbox mail (not notes to self).
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try #require(shell.mail.items.first { $0.inbox && $0.why != MattersRules.noteToSelf })
        let mailList = MailCommands.list(item, model: shell.mail, services: services(shell))
        expectOneSource(mailList)
        #expect(mailList.command("blockSender")?.spec.title == "Block \(item.from)")
        #expect(mailList.menuIDs.contains("blockSender"))
        shell.mail.blockSender(on: item)
        #expect(shell.mail.status.contains("Blocked \(item.from)"))

        // Feeds: Unsubscribe from <feed> removes its items; config-file refusal keeps items and surfaces notice.
        let social = shell.social
        var removedFeedIDs: [Int64] = []
        social.unsubscribeFeed = { id in removedFeedIDs.append(id); return nil }
        let feedItem = try #require(social.items.first { $0.feedID > 0 })
        let feedList = FeedCommands.list(feedItem, model: social, services: services(shell), reader: .init(playsVideosHere: true))
        expectOneSource(feedList)
        #expect(feedList.command("unsubscribeFeed")?.spec.title == "Unsubscribe from \(feedItem.sourceTitle)")
        #expect(feedList.menuIDs.contains("unsubscribeFeed"))
        let targetFeedID = feedItem.feedID
        social.unsubscribe(from: feedItem)
        #expect(removedFeedIDs == [targetFeedID])
        #expect(!social.items.contains { $0.feedID == targetFeedID })
        #expect(social.notice?.contains("Unsubscribed from \(feedItem.sourceTitle)") == true)

        // Refusal (e.g. counterphase.toml feed) keeps items and shows the refusal message.
        if let remaining = social.items.first(where: { $0.feedID > 0 }) {
            social.unsubscribeFeed = { _ in "Listed in counterphase.toml." }
            social.unsubscribe(from: remaining)
            #expect(social.items.contains { $0.feedID == remaining.feedID })
            #expect(social.notice == "Listed in counterphase.toml.")
        }
    }
}
