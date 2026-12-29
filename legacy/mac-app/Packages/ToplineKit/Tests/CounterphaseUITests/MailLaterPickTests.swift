// 7 December 2026: Mail's Later gets Pick… (5), a day and a time, like the reminder and event choosers. The four
// existing times, their keys and the snooze store are unchanged. Synthetic data; no window.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct MailLaterPickTests {
    let actions = PreviewMailActions()

    func model() -> MailViewModel {
        MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    /// Thu 3 Dec 2026, 14:15 in London (the fixture clock is Tue 1 Dec, 10:30).
    func date(day: Int, hour: Int, minute: Int) throws -> Date {
        try #require(MailFixtures.clock.calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)))
    }

    @Test func fivePicksADayAndTimeAndHidesTheMailUntilThen() async throws {
        let m = model()
        m.select("i:4")
        m.handle(.char("l"))
        #expect(m.status == LaterChoice.keysHint && m.status.contains("5 to pick a time"))
        #expect(m.laterChoices.map(\.number) == [1, 2, 3, 4], "1–4 keep their times; Pick… is 5, as for reminders and events")
        m.handle(.char("5"))
        #expect(m.choosingLater && m.pickingLater)
        #expect(m.laterPickFrom == (try date(day: 1, hour: 8, minute: 0)), "the picker opens a day on: tomorrow 08:00")

        // The picker has the keyboard: digits and letters are not Later's.
        #expect(m.handle(.char("2")) == false && m.pickingLater && m.choosingLater)

        let picked = try date(day: 3, hour: 14, minute: 15)
        m.pickLater(picked)
        #expect(!m.choosingLater && !m.pickingLater && m.laterTarget == nil && m.status.isEmpty)
        #expect(!m.rows.contains { $0.id == "i:4" }, "it leaves the list at once")
        await m.pending?.value
        let calls = await actions.calls
        #expect(calls.count == 1 && calls[0].0 == .later(until: Timestamp(picked.timeIntervalSince1970)) && calls[0].1 == 4)
    }

    @Test func aTimeAlreadyGoneIsRefusedWithAPlainLine() async throws {
        let m = model()
        m.select("i:4")
        m.handle(.char("l"))
        m.beginPickLater()
        m.pickLater(try date(day: 1, hour: 9, minute: 0))               // earlier today
        #expect(m.status == LaterChoice.pastLine)
        #expect(m.choosingLater && m.pickingLater && m.laterTarget?.id == 4, "the picker stays open to try again")
        m.pickLater(MailFixtures.clock.now)                              // now is not later
        #expect(m.status == LaterChoice.pastLine)
        await m.pending?.value
        #expect(await actions.calls.isEmpty, "nothing was hidden")
    }

    @Test func escClosesThePickerThenTheChooser() {
        let m = model()
        m.select("i:4")
        m.handle(.char("l"))
        m.handle(.char("5"))
        #expect(m.handle(.escape))
        #expect(m.choosingLater && !m.pickingLater, "Esc closes the picker; the chooser stays")
        m.handle(.escape)
        #expect(!m.choosingLater && m.laterTarget == nil)
        m.handle(.char("l"))
        #expect(!m.pickingLater, "a fresh chooser opens without the picker")
    }

    @Test func undoAfterPickIsTheSameUndo() async throws {
        let m = model()
        m.select("i:4")
        m.handle(.char("l"))
        m.handle(.char("5"))
        m.pickLater(try date(day: 8, hour: 7, minute: 45))
        await m.pending?.value
        m.handle(.char("z"))
        await m.pending?.value
        #expect(await actions.undos == 1, "Z undoes a picked Later like any other")
    }

    @Test func briefMailCardsPickToo() async throws {
        let actions = PreviewMailActions()
        let m = BriefFixtures.model(mailActions: actions)
        let card = try #require(m.content.mail.first { $0.id == 6 })
        m.beginLater(for: card)
        m.handle(.char("5"))
        #expect(m.pickingLater)
        m.pickLater(Date(timeIntervalSince1970: 0))
        #expect(m.status == LaterChoice.pastLine && m.choosingLater)
        let picked = m.mailClock.now.addingTimeInterval(2 * 86_400)
        m.pickLater(picked)
        await m.pending?.value
        let calls = await actions.calls
        #expect(calls.count == 1 && calls[0].0 == .later(until: Timestamp(picked.timeIntervalSince1970)) && calls[0].1 == 6)
        #expect(!m.choosingLater && !m.pickingLater)
    }

    /// One chooser, one set of words: Pick… reads the same for mail, reminders and events.
    @Test func theThreeChoosersShareTheWords() {
        #expect(EventLaterModel.keysHint == LaterChoice.keysHint)
        #expect(LaterChoice.reminderKeysHint.contains("5 to pick a day"))
        #expect(LaterChoice.pickTitle == "Pick…")
        #expect(LaterChoice.pickWhen(time: true) == "a time" && LaterChoice.pickWhen(time: false) == "a day")
        #expect(LaterChoice.pickHelp(time: true) == "Pick a day and time" && LaterChoice.pickHelp(time: false) == "Pick a day")
        #expect(EventLaterModel.prompt == LaterChoice.reminderPrompt)
    }
}
