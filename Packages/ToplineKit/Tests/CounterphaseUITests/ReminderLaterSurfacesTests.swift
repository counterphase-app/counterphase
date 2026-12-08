// Later on reminder rows in the Brief's Today and in Agenda (8 December 2026): one chooser, one command list, the row
// leaves at once and Undo brings it back. Events' Later is in EventLaterTests. Synthetic reminders and events only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct ReminderLaterSurfacesTests {
    /// A shell whose Brief shows the same reminders as Agenda (as the runtime feeds it), with the fixture events.
    func shell() async -> (ShellModel, RemindersViewModel) {
        let reminders = RemindersViewModel.fixtures()
        await reminders.refresh(requestAccess: true)
        var inputs = BriefFixtures.inputs
        inputs.reminders = reminders.items
        let actions = PreviewMailActions()
        let brief = BriefFixtures.model(mailActions: actions, inputs: inputs)
        let s = ShellModel(tab: .brief, mail: MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock),
                           reminders: reminders, brief: brief, upcoming: .fixtures(reminders: reminders))
        return (s, reminders)
    }

    @Test func briefTodayRowMovesOutAtOnceAndAgendaShowsItOnItsNewDay() async throws {
        let (s, reminders) = await shell()
        #expect(s.brief.cards.contains { $0.id == "r:R-PLUMBER" }, "due today at 12:00")
        s.brief.select("r:R-PLUMBER")
        s.handle(.char("l"))
        #expect(reminders.choosingLater && reminders.laterTarget?.id == "R-PLUMBER", "the shared chooser")
        #expect(!s.brief.choosingLater, "not Mail's chooser")
        #expect(s.handle(.char("2")))
        #expect(s.tab == .brief, "2 is tomorrow while choosing, not a tab")
        // The same tick: the Brief's Today and the shared reminders (which Agenda buckets) both changed.
        #expect(!s.brief.cards.contains { $0.id == "r:R-PLUMBER" })
        #expect(reminders.items.first { $0.id == "R-PLUMBER" }?.dueText == "tomorrow")
        await reminders.pending?.value
        #expect(s.brief.status == "Moved to Wed 2 Dec, 12:00 · Z to undo")
        // Agenda: off today, on Wednesday.
        await s.upcoming.start()
        await s.upcoming.settle()
        #expect(!s.upcoming.rows.contains { $0.reminder?.id == "R-PLUMBER" })
        s.upcoming.setFocus(1)
        #expect(s.upcoming.rows.contains { $0.reminder?.id == "R-PLUMBER" })
        // Z on the Brief puts the old date back, and the row returns.
        s.handle(.char("z"))
        await s.brief.pending?.value
        await reminders.pending?.value
        #expect(reminders.items.first { $0.id == "R-PLUMBER" }?.dueText == "today")
        #expect(s.brief.cards.contains { $0.id == "r:R-PLUMBER" })
        #expect(s.brief.status == "Back on its old date")
    }

    @Test func aRefusalBringsTheBriefRowBack() async {
        let (s, reminders) = await shell()
        #expect(s.brief.cards.contains { $0.id == "r:R-PLANTS" })
        s.brief.select("r:R-PLANTS")      // repeats
        s.handle(.char("l"))
        s.handle(.char("4"))
        await reminders.pending?.value
        #expect(s.brief.cards.contains { $0.id == "r:R-PLANTS" })
        #expect(s.brief.status == "Repeating reminders move in Reminders")
        #expect(reminders.laterNotice?.kind == .repeats)
    }

    @Test func lWorksOnASelectedAgendaReminderRow() async throws {
        let (s, reminders) = await shell()
        s.select(.reminders)
        await s.upcoming.start()
        await s.upcoming.settle()
        let slides = try #require(s.upcoming.rows.first { $0.reminder?.id == "R-SLIDES" })
        s.upcoming.select(slides.id)
        s.handle(.char("l"))
        #expect(reminders.choosingLater && reminders.laterTarget?.id == "R-SLIDES")
        s.handle(.char("3"))
        await reminders.pending?.value
        await s.upcoming.settle()
        #expect(reminders.status == "Moved to Sat 5 Dec, 16:00 · Z to undo")
        #expect(!s.upcoming.rows.contains { $0.reminder?.id == "R-SLIDES" })
    }

    @Test func eventsWithoutACalendarWriterHaveNoLater() async throws {
        let (s, reminders) = await shell()
        let event = try #require(s.brief.cards.first { $0.event != nil })
        s.brief.select(event.id)
        #expect(!s.brief.handle(.char("l")), "no writer (fixtures): L is not an event's key")
        #expect(!reminders.choosingLater && !s.brief.choosingLater && !s.eventLater.choosing)
        let eventList = try #require(s.itemCommands)
        #expect(eventList.kind == .event && eventList.command("later") == nil, "events have their own list (EventLaterTests)")
        // A reminder card's list has Later on hover and in the menus.
        s.brief.select("r:R-PLUMBER")
        let list = try #require(s.itemCommands)
        #expect(list.kind == .reminder)
        #expect(list.hoverIDs == ["later"])
        #expect(Array(list.menuIDs.prefix(4)) == ["done", "later", "showInAgenda", "openInReminders"])
        #expect(list.command("later")?.spec.key == "L")
    }

    @Test func theAgendaListMatchesAndADoneReminderHasNoLater() {
        let r = ReminderItem(id: "R-1", title: "Synthetic", list: "Home", due: 1)
        let actions = ReminderCommands.Actions(done: {}, later: {}, open: {}, reopen: {})
        let open = ReminderCommands.list(r, actions: actions, services: ItemCommandServices())
        #expect(open.menuIDs == ["done", "later", "openInReminders"])
        #expect(open.command("openInReminders")?.spec.key == "↵", "↵ opens in Reminders in Agenda")
        let done = ReminderCommands.list(r, done: true, actions: actions, services: ItemCommandServices())
        #expect(done.menuIDs == ["reopen", "openInReminders"] && done.hover.isEmpty)
    }
}
