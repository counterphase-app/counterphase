import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct MailViewModelTests {
    let actions = PreviewMailActions()

    func model() -> MailViewModel {
        MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    @Test func selectionStartsOnTheFirstSelectableRowAndSkipsHeaders() {
        let m = model()
        #expect(m.selectedID == "g:todo")
        m.handle(.char("j"))
        #expect(m.selectedID == "i:1", "J skips the Matters now header")
        m.handle(.char("k"))
        #expect(m.selectedID == "g:todo")
        m.handle(.up)
        #expect(m.selectedID == "g:todo", "nothing selectable above")
    }

    @Test func returnTogglesGroupsAndOpensMail() {
        let m = model()
        m.handle(.enter)
        #expect(m.expanded == ["todo"])
        #expect(m.selectedID == "g:todo")
        m.handle(.left)
        #expect(m.expanded.isEmpty)
        m.handle(.right)
        #expect(m.expanded == ["todo"])
        m.select("i:1")
        m.handle(.enter)
        #expect(m.openItem?.id == 1)
        #expect(m.isReading)
        m.handle(.escape)
        #expect(!m.isReading)
        #expect(m.handle(.escape) == false, "Esc with no reader is not Mail's")
    }

    @Test func movingWhileReadingOpensTheNextMail() {
        let m = model()
        m.activate("i:1")
        m.handle(.char("j"))
        #expect(m.openItem?.id == 4)
        m.handle(.char("j")); m.handle(.char("j"))
        #expect(m.selectedID == "g:newmore")
        #expect(m.openItem?.id == 5, "a group line leaves the reader on the last mail")
    }

    @Test func anOpenedMailKeepsItsPlaceUntilTheReaderCloses() {
        let m = model()
        m.activate("i:4")
        var changed = MailFixtures.items
        let n = changed.firstIndex { $0.id == 4 }!
        changed[n].unread = false
        changed[n].tier = .recent
        m.update(items: changed)
        #expect(m.rows.contains { $0.id == "i:4" && { if case .card = $0.kind { true } else { false } }($0) })
        m.closeReader()
        #expect(!m.rows.contains { $0.id == "i:4" && { if case .card = $0.kind { true } else { false } }($0) })
    }

    @Test func actionKeysReachTheProtocol() async {
        let m = model()
        let sink = PreviewMailFeedback()
        m.feedbackSink = sink
        m.select("i:1")
        for key in ["p", "m", "r", "+", "-", "I", "U"] {
            m.handle(.char(Character(key)))
            await m.pending?.value
        }
        #expect(m.isReading, "reply opens the reader")
        // Archive last: the mail leaves the list at once, before the mailbox answers, and the next mail opens.
        m.handle(.char("e"))
        #expect(!m.items.contains { $0.id == 1 } && m.isReading && m.openItem?.id != 1)
        await m.pending?.value
        m.handle(.char("z"))
        await m.pending?.value
        let calls = await actions.calls
        #expect(calls.map(\.0) == [.pin, .markRead, .reply, .archive])
        // + and − teach (one path with scopes and ⌘Z), not a mailbox action; ⇧I and ⇧U left Mail on 4 December 2026.
        #expect(await sink.applied.map(\.direction) == [.up, .down])
        #expect(calls.allSatisfy { $0.1 == 1 })
        #expect(await actions.undos == 1)
        #expect(m.status == "Nothing to undo")
    }

    @Test func pinAndReadToggleOnTheMailsState() async {
        let m = model()
        m.select("g:earlier")
        m.handle(.enter)
        m.select("i:earlier:3")        // pinned and read
        m.handle(.char("p")); await m.pending?.value
        m.handle(.char("m")); await m.pending?.value
        #expect(await actions.calls.map(\.0) == [.unpin, .markUnread])
    }

    @Test func laterAsksForATimeThenActs() async {
        let m = model()
        m.select("i:4")
        m.handle(.char("l"))
        #expect(m.choosingLater)
        #expect(m.status.hasPrefix("Later:"))
        m.handle(.char("2"))
        await m.pending?.value
        #expect(!m.choosingLater)
        #expect(await actions.calls.map(\.0) == [.later(until: MailFixtures.clock.later(2))])
        m.handle(.char("l"))
        m.handle(.escape)
        #expect(!m.choosingLater && m.status.isEmpty)
    }

    @Test func groupHeadersAreNotActedOn() async {
        let m = model()
        #expect(m.selectedID == "g:todo")
        m.handle(.char("e"))
        await m.pending?.value
        #expect(await actions.calls.isEmpty)
    }
}

@MainActor @Suite struct ShellModelTests {
    @Test func shellKeysSwitchTabsAndToggleTheSidePanel() {
        let s = ShellModel.fixtures(tab: .mail)
        #expect(s.tab == .mail && s.showsSidePanel)
        s.handle(.char("]"))
        #expect(!s.showsSidePanel && s.showsEdgeTab)
        s.handle(.char("]"))
        s.mail.activate("i:1")
        #expect(!s.showsSidePanel && !s.showsEdgeTab, "the reader takes the panel's place")
        s.handle(.char("1"))
        #expect(s.tab == .brief && !s.mail.isReading)
        s.handle(.char("3"))
        #expect(s.tab == .reminders && s.showsSidePanel, "Tracking, once open, stays open on every tab")
        #expect(s.handle(.char("j")), "the Reminders tab takes list keys (M7)")
        s.handle(.char("2"))
        #expect(s.tab == .mail)
    }

    @Test func laterChoiceWinsOverTabKeys() {
        let s = ShellModel.fixtures(tab: .mail)
        s.mail.select("i:1")
        s.handle(.char("l"))
        s.handle(.char("1"))
        #expect(s.tab == .mail, "1 picks 'this evening', not the Brief")
    }
}
