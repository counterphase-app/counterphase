// 3 December 2026, owner feedback on Mail and Feeds:
// 1. "The Later button doesn't seem to do anything in email": the pill only set a waiting mode with a status-bar
//    hint. Now it shows a chooser with four real times; a click or 1–4 hides the mail, which leaves the list at once.
// 2. Read later takes the mail or feed item out of the list (with Undo, which also takes the save back).
// 3. A checkmark on each row dismisses it: Archive, or Delete (moves to Trash) for mail per Settings → Mail.
// Synthetic data; no window, no web view, no media.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct LaterAndDismissTests {
    let actions = PreviewMailActions()

    func model() -> MailViewModel {
        MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    static var london: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }

    // MARK: Later

    /// The regression: a click on the Later pill must show something to click, and the click must act.
    @Test func laterPillShowsFourTimesAndAClickHidesThatMail() async throws {
        let m = model()
        let item = try #require(MailFixtures.items.first { $0.id == 4 })
        m.beginLater(for: item)                                   // the card's or the reader's pill
        #expect(m.choosingLater && m.laterTarget?.id == 4)
        #expect(m.status == LaterChoice.keysHint)
        let choices = m.laterChoices
        #expect(choices.map(\.title) == ["This evening", "Tomorrow", "This weekend", "Next week"])
        #expect(choices.map(\.when) == ["18:00", "Wed 2 Dec, 08:00", "Sat 5 Dec, 09:00", "Mon 7 Dec, 08:00"])
        #expect(choices.map(\.until) == (1...4).map(MailFixtures.clock.later))

        m.select("i:1")                                            // the selection moves before the click
        m.chooseLater(3)
        #expect(!m.choosingLater && m.laterTarget == nil && m.status.isEmpty)
        #expect(!m.rows.contains { $0.id == "i:4" }, "it leaves its place at once")
        #expect(m.rows.contains { $0.id == "g:later" }, "into Held back's Later group")
        await m.pending?.value
        let calls = await actions.calls
        #expect(calls.count == 1 && calls[0].0 == .later(until: MailFixtures.clock.later(3)) && calls[0].1 == 4,
                "the mail Later was asked for, not the new selection")
    }

    @Test func laterKeysStillWorkAndAnyOtherKeyCancels() async {
        let m = model()
        m.select("i:4")
        m.handle(.char("l"))
        #expect(m.choosingLater && m.laterTarget?.id == 4)
        m.handle(.char("j"))
        #expect(!m.choosingLater && m.laterTarget == nil && m.selectedID == "i:4", "the key cancels and does nothing else")
        m.handle(.char("l"))
        m.handle(.char("1"))
        await m.pending?.value
        #expect(await actions.calls.map(\.0) == [.later(until: MailFixtures.clock.later(1))])
    }

    /// `clock` is refreshed on reload only: "this evening" from a stale 17:50 would be in the past at 18:05.
    @Test func laterTimesComeFromTheRealTimeNotTheLastReload() async throws {
        let cal = Self.london
        let stale = try #require(cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 17, minute: 50)))
        let real = stale.addingTimeInterval(15 * 60)
        let m = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailClock(now: stale, calendar: cal))
        m.laterNow = { real }
        let item = try #require(MailFixtures.items.first { $0.id == 4 })
        m.beginLater(for: item)
        let evening = try #require(m.laterChoices.first)
        #expect(evening.title == "In 3 hours" && evening.until == Timestamp(real.timeIntervalSince1970) + 3 * 3600)
        m.chooseLater(1)
        await m.pending?.value
        #expect(await actions.calls.map(\.0) == [.later(until: evening.until)])
    }

    @Test func laterWithNothingToActOnShowsNoChooser() {
        let m = MailViewModel(items: [], actions: actions, clock: MailFixtures.clock)
        m.beginLater()
        #expect(!m.choosingLater && m.laterTarget == nil)
        m.chooseLater(2)                                           // a stray click does nothing
        #expect(m.pending == nil)
    }

    @Test func briefLaterChooserActsOnTheCardItWasAskedFor() async throws {
        let actions = PreviewMailActions()
        let m = BriefFixtures.model(mailActions: actions)
        let card = try #require(m.content.mail.first { $0.id == 6 })
        m.beginLater(for: card)
        #expect(m.choosingLater && m.laterTarget?.id == 6 && m.laterChoices.count == 4)
        m.chooseLater(2)
        await m.pending?.value
        let calls = await actions.calls
        #expect(calls.count == 1 && calls[0].1 == 6)
        #expect(!m.choosingLater && m.laterTarget == nil)
        m.beginLater(for: card)
        m.cancelLater()
        #expect(!m.choosingLater && m.status.isEmpty)
    }

    // MARK: Read later takes it out

    @Test func readLaterTakesTheMailOutAndUndoBringsItBackUnsaved() async throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let row = try #require(shell.mail.rows.first { $0.item != nil && $0.id.hasPrefix("i:") })
        let mail = try #require(row.item)
        shell.mail.select(row.id)
        #expect(shell.handle(.char("q")))
        #expect(!shell.mail.items.contains { $0.id == mail.id }, "out of Mail at once")
        #expect(shell.mail.selectedID != row.id && shell.mail.selectedRow?.item != nil, "the next mail is selected")
        await shell.mail.pending?.value
        #expect(shell.readingList.saved.first?.mailID == mail.id)
        #expect(shell.mail.bulkNotice?.text == "Saved to Reading list" && shell.mail.bulkNotice?.canUndo == true)

        shell.mail.undo()
        await shell.mail.pending?.value
        #expect(shell.mail.items.contains { $0.id == mail.id }, "back in Mail")
        #expect(shell.readingList.saved.isEmpty, "and off the Reading list")
        #expect(shell.mail.bulkNotice?.text == "Back in Mail and off the Reading list")
    }

    @Test func readLaterOpenInTheReaderOpensTheNextMail() async throws {
        let m = model()
        m.layout = .single
        let item = try #require(MailFixtures.items.first { $0.id == 4 })
        m.select("i:4")
        m.open(item)
        var undone = false
        m.setAside(item, notice: "Saved to Reading list") { undone = true; return "Back in Mail" }
        #expect(m.openItem != nil && m.openItem?.id != 4, "the next mail opens in its place")
        await m.pending?.value
        #expect(await actions.hidden == [[4]], "hidden in Counterphase only")
        m.undo()
        await m.pending?.value
        #expect(undone && m.items.contains { $0.id == 4 })
        #expect(await actions.unhidden == [[4]])
    }

    @Test func readLaterTakesTheFeedItemOutWithoutANotForMeSignal() throws {
        let shell = ShellModel.fixtures(tab: .social)
        var signals: [FeedSignal] = []
        shell.social.recordSignals = { signals += $0 }
        let video = try #require(shell.social.items.first { $0.kind == .video })
        shell.social.select("i:\(video.id)")
        #expect(shell.handle(.char("q")))
        #expect(!shell.social.items.contains { $0.id == video.id }, "out of Feeds at once")
        #expect(shell.readingList.saved.contains { $0.feedItemID == video.id })
        #expect(shell.social.bulkNotice?.canUndo == true)
        #expect(!signals.contains { $0.kind == .archivedUnopened || $0.kind == .cleared }, "saving is not 'not for me'")
        #expect(signals.contains { $0.kind == .saved })

        shell.social.undoArchive()
        #expect(shell.social.items.contains { $0.id == video.id })
        #expect(!shell.readingList.saved.contains { $0.feedItemID == video.id })
        #expect(shell.social.bulkNotice?.text == "Back in Feeds and off the Reading list")
    }

    @Test func undoOfAnAlreadySavedItemKeepsItSaved() throws {
        let shell = ShellModel.fixtures(tab: .social)
        let item = try #require(shell.social.items.first)
        _ = shell.readingList.save(SavedDraft.feed(item))
        shell.saveForLater(item)                                   // already there: it still leaves Feeds
        #expect(!shell.social.items.contains { $0.id == item.id })
        shell.social.undoArchive()
        #expect(shell.social.items.contains { $0.id == item.id })
        #expect(shell.readingList.saved.contains { $0.feedItemID == item.id }, "the earlier save stands")
        #expect(shell.social.bulkNotice?.text == "Back in Feeds")
    }

    // MARK: The checkmark

    @Test func checkmarkArchivesByDefaultAndDeletesWhenSet() async throws {
        let m = model()
        let a = try #require(MailFixtures.items.first { $0.id == 4 })
        m.dismiss(a)
        #expect(!m.items.contains { $0.id == 4 }, "the row leaves at once")
        await m.pending?.value
        m.checkmark = .delete
        let b = try #require(m.items.first { $0.id == 1 })
        m.dismiss(b)
        await m.pending?.value
        #expect(await actions.calls.map(\.0) == [.archive, .delete])
        #expect(await actions.calls.map(\.1) == [4, 1])
    }

    @Test func deleteIsRefusedForMailShownThroughAGmailLabel() async throws {
        var item = try #require(MailFixtures.items.first { $0.id == 4 })
        item.filedByLabel = true
        let m = MailViewModel(items: [item], actions: actions, clock: MailFixtures.clock)
        m.checkmark = .delete
        m.dismiss(item)
        await m.pending?.value
        #expect(await actions.calls.isEmpty)
        #expect(m.status.contains("Trash"))
    }

    @Test func checkmarkWordsAndTheSetting() throws {
        #expect(MailCheckmark.allCases.map(\.title) == ["Archive", "Delete (moves to Trash)"])
        #expect(MailCheckmark.titled("Delete (moves to Trash)") == .delete)
        #expect(MailOptimism.apply(.delete, to: MailFixtures.items[0]) == nil)
        #expect(MailOptimism.failure(.delete, MailActionError("No Trash")) == "No Trash · the mail is back in the inbox")
        // Older files have no checkmark: Archive.
        let old = try JSONDecoder().decode(MailPreferences.self, from: Data(#"{"markReadOnOpen":true}"#.utf8))
        #expect(old.checkmark == .archive)
        var p = MailPreferences()
        p.checkmark = .delete
        let back = try JSONDecoder().decode(MailPreferences.self, from: JSONEncoder().encode(p))
        #expect(back.checkmark == .delete)
    }

    @Test func feedCheckmarkArchivesWithUndo() throws {
        let shell = ShellModel.fixtures(tab: .social)
        let item = try #require(shell.social.items.first)
        shell.social.archive(item)                                 // the checkmark's action
        #expect(!shell.social.items.contains { $0.id == item.id })
        #expect(shell.social.bulkNotice?.canUndo == true)
        #expect(shell.handle(.char("z")))
        #expect(shell.social.items.contains { $0.id == item.id })
    }
}
