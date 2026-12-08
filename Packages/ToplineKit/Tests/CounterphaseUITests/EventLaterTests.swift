// Later on calendar events (7 December 2026): who may move an event, the times (length kept, days on the calendar),
// the Brief and Agenda rows moving at once, Undo putting the exact times back, only this occurrence of a repeating
// event, the confirm before Calendar writes to guests, and the one command list. Synthetic events and a fake writer
// (InMemoryItemEditor) only: nothing reaches Calendar.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct EventLaterTests {
    static let cal = MailFixtures.clock.calendar
    static let now = MailFixtures.now          // Tuesday 1 December 2026, 10:30 London

    /// The Brief's card id for an event read from Calendar: its content repeats the start ("e:<id>:<start>:<start>").
    static func card(_ e: BriefEvent) -> String { "e:" + e.id + ":" + String(e.start) }

    static func at(_ minutes: Int) -> Date { now.addingTimeInterval(TimeInterval(minutes * 60)) }
    static func stamp(_ d: Date) -> Timestamp { Timestamp(d.timeIntervalSince1970) }

    /// A synthetic event as the Brief and Agenda see it ("<id>:<start>") and as Calendar holds it.
    static func event(_ id: String, _ title: String, start: Date, minutes: Int = 30, repeats: Bool = false, readOnly: ReadOnlyReason? = nil,
                      invite: InviteRole = .none, others: Int = 0) -> (BriefEvent, EditableEvent) {
        let end = start.addingTimeInterval(TimeInterval(minutes * 60))
        let brief = BriefEvent(id: id + ":" + String(stamp(start)), title: title, start: stamp(start), end: stamp(end), calendar: "Home")
        let edit = EditableEvent(id: id, occurrence: start, values: EventEdit(title: title, start: start, end: end, calendarID: "CAL-HOME"),
                                 calendarTitle: "Home", repeats: repeats, readOnly: readOnly, invite: invite, others: others)
        return (brief, edit)
    }

    // MARK: Who may move it

    @Test func onlyTheOwnersEventsMove() {
        let start = Self.at(60)
        #expect(EventLaterPlan.movability(Self.event("A", "Swim", start: start).1) == .movable)
        #expect(EventLaterPlan.movability(Self.event("B", "Planning", start: start, invite: .organiser, others: 3).1) == .confirm(people: 3))
        #expect(EventLaterPlan.movability(Self.event("C", "Solo", start: start, invite: .organiser, others: 0).1) == .movable)
        guard case .fixed(let invite) = EventLaterPlan.movability(Self.event("D", "Their meeting", start: start, invite: .guest(organiser: "Ana")).1)
        else { Issue.record("an invitation must not move"); return }
        #expect(invite == "An invitation moves when Ana changes it.")
        #expect(!EventLaterPlan.movability(Self.event("E", "Bank holiday", start: start, readOnly: .subscribed).1).canMove)
        #expect(!EventLaterPlan.movability(Self.event("F", "Birthday", start: start, readOnly: .birthdays).1).canMove)
        #expect(!EventLaterPlan.movability(Self.event("G", "Shared", start: start, readOnly: .calendar).1).canMove)
        #expect(!EventLaterPlan.movability(Self.event("H", "Guests, no organiser", start: start, others: 2).1).canMove)
        #expect(EventLaterPlan.confirmLine(people: 3) == "Move it and send the update to 3 people?")
        #expect(EventLaterPlan.confirmLine(people: 1) == "Move it and send the update to 1 person?")
    }

    // MARK: Times

    @Test func everyChoiceKeepsTheLength() {
        let t = EventTime(start: Self.at(60), end: Self.at(105))       // 11:30–12:15 today
        let c = Self.cal
        #expect(EventLaterPlan.choices(t, now: Self.now, calendar: c) == [.hourLater, .evening, .nextDay, .nextWeek])
        for choice in [EventLater.hourLater, .evening, .nextDay, .nextWeek, .at(Self.at(3 * 1440 + 30))] {
            let to = EventLaterPlan.target(choice, from: t, now: Self.now, calendar: c)
            #expect(to.end.timeIntervalSince(to.start) == 45 * 60, "\(choice)")
        }
        let hm = { (d: Date) in c.dateComponents([.day, .hour, .minute], from: d) }
        #expect(hm(EventLaterPlan.target(.hourLater, from: t, now: Self.now, calendar: c).start) == DateComponents(day: 1, hour: 12, minute: 30))
        #expect(hm(EventLaterPlan.target(.evening, from: t, now: Self.now, calendar: c).start) == DateComponents(day: 1, hour: 18, minute: 0))
        #expect(hm(EventLaterPlan.target(.nextDay, from: t, now: Self.now, calendar: c).start) == DateComponents(day: 2, hour: 11, minute: 30))
        #expect(hm(EventLaterPlan.target(.nextWeek, from: t, now: Self.now, calendar: c).start) == DateComponents(day: 8, hour: 11, minute: 30))
        #expect(EventLaterPlan.title(.nextDay, from: t, now: Self.now, calendar: c) == "Tomorrow")
        #expect(EventLaterPlan.whenText(EventLaterPlan.target(.nextDay, from: t, now: Self.now, calendar: c), now: Self.now, calendar: c)
                == "tomorrow 11:30")
    }

    @Test func tomorrowsEventHasNoEveningAndItsNextDayIsNamedPlainly() {
        let t = EventTime(start: Self.at(1440 + 75), end: Self.at(1440 + 135))     // Wednesday 11:45–12:45
        #expect(EventLaterPlan.choices(t, now: Self.now, calendar: Self.cal) == [.hourLater, .nextDay, .nextWeek])
        #expect(EventLaterPlan.title(.nextDay, from: t, now: Self.now, calendar: Self.cal) == "Next day")
        let to = EventLaterPlan.target(.nextDay, from: t, now: Self.now, calendar: Self.cal)
        #expect(EventLaterPlan.whenText(to, now: Self.now, calendar: Self.cal) == "Thu 3 Dec, 11:45")
    }

    @Test func summerTimeKeepsTheClockTime() throws {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = try #require(TimeZone(identifier: "Europe/London"))
        let start = try #require(c.date(from: DateComponents(year: 2027, month: 3, day: 27, hour: 10)))     // the day before the change
        let t = EventTime(start: start, end: start.addingTimeInterval(3600))
        let to = EventLaterPlan.target(.nextDay, from: t, now: start.addingTimeInterval(-86400), calendar: c)
        #expect(c.component(.hour, from: to.start) == 10 && c.component(.hour, from: to.end) == 11)
    }

    @Test func allDayEventsMoveByDaysOnly() throws {
        let day = Self.cal.startOfDay(for: Self.now)
        let next = try #require(Self.cal.date(byAdding: .day, value: 2, to: day))     // a two-day event
        let t = EventTime(start: day, end: next, allDay: true)
        #expect(EventLaterPlan.choices(t, now: Self.now, calendar: Self.cal) == [.nextDay, .nextWeek])
        let picked = EventLaterPlan.target(.at(Self.at(5 * 1440 + 200)), from: t, now: Self.now, calendar: Self.cal)
        #expect(Self.cal.dateComponents([.day, .hour], from: picked.start) == DateComponents(day: 6, hour: 0))
        #expect(Self.cal.dateComponents([.day], from: picked.start, to: picked.end).day == 2, "still two days")
        #expect(EventLaterPlan.whenText(picked, now: Self.now, calendar: Self.cal) == "Sun 6 Dec")
    }

    // MARK: The Brief

    /// A shell whose Brief shows these events (today and tomorrow), with the fake writer on the shared event model.
    func shell(_ events: [(BriefEvent, EditableEvent)]) async -> (ShellModel, InMemoryItemEditor) {
        let editor = InMemoryItemEditor(events: events.map(\.1))
        var inputs = BriefFixtures.inputs
        inputs.calendar = .events(events.map(\.0))
        let actions = PreviewMailActions()
        let brief = BriefFixtures.model(mailActions: actions, inputs: inputs)
        let reminders = RemindersViewModel.fixtures()
        let s = ShellModel(tab: .brief, mail: MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock),
                           reminders: reminders, brief: brief, upcoming: .fixtures(reminders: reminders))
        s.eventLater.editor = editor
        for e in events { await s.eventLater.check(e.0) }
        return (s, editor)
    }

    @Test func briefNextUpRowMovesAtOnceAndUndoPutsTheExactTimesBack() async throws {
        let (chess, record) = Self.event("EV-CHESS", "Chess class", start: Self.at(1440 + 75), minutes: 60)    // tomorrow 11:45
        let (s, editor) = await shell([(chess, record)])
        #expect(s.brief.cards.contains { $0.id == Self.card(chess) })
        s.brief.select(Self.card(chess))
        #expect(s.handle(.char("l")))
        #expect(s.eventLater.choosing && s.eventLater.target?.title == "Chess class")
        #expect(s.eventLater.choices.map(\.number) == [1, 3, 4], "no evening for tomorrow's event")
        #expect(s.handle(.char("4")))
        #expect(s.tab == .brief, "4 is next week while choosing, not a tab")
        #expect(!s.brief.cards.contains { $0.event?.title == "Chess class" }, "past tomorrow: off the Brief in the same tick")
        await s.eventLater.pending?.value
        let writes = await editor.writes
        let moved = try #require(Self.at(8 * 1440 + 75) as Date?)
        #expect(writes == [.moveEvent("EV-CHESS", occurrence: record.values.start, start: moved, end: moved.addingTimeInterval(3600), .thisEvent)])
        #expect(s.brief.status == "Moved to Wed 9 Dec, 11:45 · Z to undo")
        #expect(s.eventLater.notice == EventLaterNotice(text: "Moved to Wed 9 Dec, 11:45", title: "Chess class"))
        // Z on the Brief: the exact old start and end, and the row is back.
        s.handle(.char("z"))
        await s.eventLater.pending?.value
        let back = try #require(await editor.event(id: "EV-CHESS", occurrence: record.values.start))
        #expect(back.values.start == record.values.start && back.values.end == record.values.end)
        #expect(s.brief.cards.contains { $0.id == Self.card(chess) })
        #expect(s.brief.status == "Back at its old time")
    }

    @Test func aMoveWithinTheBriefShowsTheRowAtItsNewTime() async throws {
        let (pickup, record) = Self.event("EV-PICKUP", "School pickup", start: Self.at(285))      // today 15:15
        let (s, _) = await shell([(pickup, record)])
        s.brief.beginEventLater(pickup)
        s.eventLater.choose(1)                                                                  // an hour later
        let moved = try #require(s.brief.cards.first { $0.event?.title == "School pickup" }?.event)
        #expect(moved.start == pickup.start + 3600 && moved.end == pickup.end + 3600)
        #expect(EventDetailKey.normal(moved.id) == "EV-PICKUP:" + String(pickup.start + 3600))
        await s.eventLater.pending?.value
        #expect(s.brief.status == "Moved to today 16:15 · Z to undo")
    }

    @Test func aRepeatingEventMovesOnlyThisOccurrence() async throws {
        let (yoga, record) = Self.event("EV-YOGA", "Yoga", start: Self.at(1440 + 30), repeats: true)
        let (s, editor) = await shell([(yoga, record)])
        s.brief.beginEventLater(yoga)
        s.eventLater.choose(3)
        await s.eventLater.pending?.value
        let writes = await editor.writes
        guard case .moveEvent(_, _, _, _, let span)? = writes.first else { Issue.record("no move"); return }
        #expect(span == .thisEvent)
    }

    @Test func invitationsAndReadOnlyCalendarsAreNeverOffered() async throws {
        let (invite, inviteRecord) = Self.event("EV-INVITE", "Their meeting", start: Self.at(120), invite: .guest(organiser: "Ana"), others: 4)
        let (holiday, holidayRecord) = Self.event("EV-HOL", "Bank holiday drinks", start: Self.at(180), readOnly: .subscribed)
        let (s, editor) = await shell([(invite, inviteRecord), (holiday, holidayRecord)])
        for e in [invite, holiday] {
            #expect(!s.brief.offersLater(e))
            let list = BriefEventCommands.list(e, model: s.brief, services: ItemCommandServices())
            #expect(list.command("later") == nil && list.hover.isEmpty)
        }
        s.brief.select(Self.card(invite))
        s.handle(.char("l"))
        #expect(!s.eventLater.choosing)
        #expect(s.brief.status == "An invitation moves when Ana changes it.")
        #expect(await editor.writes.isEmpty, "never touched")
    }

    @Test func anEventWithGuestsAsksFirst() async throws {
        let (plan, record) = Self.event("EV-PLAN", "Planning", start: Self.at(120), invite: .organiser, others: 3)
        let (s, editor) = await shell([(plan, record)])
        #expect(s.brief.offersLater(plan))
        s.brief.beginEventLater(plan)
        s.handle(.char("3"))
        #expect(s.eventLater.confirming != nil)
        #expect(s.brief.status == "Move it and send the update to 3 people?")
        #expect(s.brief.cards.contains { $0.id == Self.card(plan) }, "nothing moves before the answer")
        s.handle(.escape)
        #expect(s.eventLater.confirming == nil && s.brief.status == "Not moved")
        #expect(await editor.writes.isEmpty)
        // Again, and Move.
        s.brief.beginEventLater(plan)
        s.handle(.char("3"))
        s.handle(.enter)
        await s.eventLater.pending?.value
        #expect(await editor.writes.count == 1)
        #expect(s.brief.status == "Moved to tomorrow 12:30 · Z to undo")
    }

    @Test func aRefusalPutsTheRowBack() async throws {
        let (gym, record) = Self.event("EV-GYM", "Gym", start: Self.at(1440 + 60))
        let (s, editor) = await shell([(gym, record)])
        await editor.fail(next: .notAccepted("Calendar did not accept the new time."))
        s.brief.beginEventLater(gym)
        s.eventLater.choose(4)
        #expect(!s.brief.cards.contains { $0.id == Self.card(gym) })
        await s.eventLater.pending?.value
        #expect(s.brief.cards.contains { $0.id == Self.card(gym) })
        #expect(s.brief.status == "Calendar did not accept the new time.")
        #expect(!s.eventLater.canUndo)
    }

    // MARK: One command list

    @Test func theEventListHasLaterOnHoverAndRemindMeOnlyInTheMenus() async throws {
        let (chess, record) = Self.event("EV-CHESS", "Chess class", start: Self.at(1440 + 75))
        let (s, _) = await shell([(chess, record)])
        s.brief.select(Self.card(chess))
        let list = try #require(s.itemCommands)
        #expect(list.kind == .event)
        #expect(list.hoverIDs == ["later"], "the clock is Later; Remind me is never the clock")
        #expect(list.command("later")?.spec.key == "L")
        #expect(Array(list.menuIDs.prefix(5)) == ["done", "later", "remindMe", "runShortcut", "openInCalendar"])
        #expect(list.command("remindMe")?.places == .menu)
        #expect(FooterHints.brief(card: .event).contains { $0 == ("L", "later") })
    }

    @Test func everyReminderRowOnTheBriefHasLater() async throws {
        let reminders = RemindersViewModel.fixtures()
        await reminders.refresh(requestAccess: true)
        var inputs = BriefFixtures.inputs
        inputs.reminders = reminders.items
        let brief = BriefFixtures.model(inputs: inputs)
        let s = ShellModel(tab: .brief, mail: MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock),
                           reminders: reminders, brief: brief, upcoming: .fixtures(reminders: reminders))
        let rows = s.brief.content.agenda.flatMap(\.cards).compactMap(\.reminder)
        #expect(!rows.isEmpty)
        for r in rows {
            let list = BriefReminderCommands.list(r, model: s.brief, services: ItemCommandServices())
            #expect(list.hoverIDs == ["later"] && list.menuIDs.contains("later"), "\(r.title)")
        }
    }

    // MARK: Agenda

    @Test func agendaEventRowMovesToItsNewDayAndUndoes() async throws {
        let start = Self.at(1440 + 75)                                   // Wednesday 11:45
        let record = EventRecord(id: "EV-AGENDA", title: "Chess class", start: start, end: start.addingTimeInterval(3600), calendar: "Home")
        let editor = InMemoryItemEditor(events: [EditableEvent(id: "EV-AGENDA", occurrence: start,
                                                               values: EventEdit(title: "Chess class", start: start, end: start.addingTimeInterval(3600),
                                                                                 calendarID: "CAL-HOME"))])
        let reminders = RemindersViewModel.fixtures()
        let upcoming = UpcomingModel.fixtures(reminders: reminders, events: [record])
        let s = ShellModel(tab: .reminders, mail: MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock),
                           reminders: reminders, upcoming: upcoming)
        s.eventLater.editor = editor
        // Agenda reads Calendar again after a move: here Calendar is the fake writer's events.
        upcoming.loadEvents = { from, to in
            await editor.events.values.map { e in
                EventRecord(id: e.id, title: e.values.title, start: e.values.start, end: e.values.end, calendar: "Home")
            }.filter { $0.end > from && $0.start < to }
        }
        await upcoming.start()
        await upcoming.settle()
        upcoming.setFocus(1)
        let row = try #require(upcoming.rows.first { $0.event?.title == "Chess class" })
        await s.eventLater.check(try #require(row.event))
        #expect(upcoming.offersLater(row))
        let list = UpcomingEventCommands.list(try #require(row.event), item: row, model: upcoming, services: ItemCommandServices())
        #expect(list.hoverIDs == ["later"])
        upcoming.select(row.id)
        #expect(s.handle(.char("l")))
        #expect(s.eventLater.choosing)
        s.handle(.char("3"))                                             // Thursday, same time
        await upcoming.settle()
        #expect(!upcoming.rows.contains { $0.event?.title == "Chess class" }, "off Wednesday at once")
        await s.eventLater.pending?.value
        #expect(upcoming.status == "Moved to Thu 3 Dec, 11:45 · Z to undo")
        s.handle(.char("z"))
        await s.eventLater.pending?.value
        await upcoming.settle()
        #expect(upcoming.rows.contains { $0.event?.title == "Chess class" }, "back on Wednesday")
        let back = try #require(await editor.event(id: "EV-AGENDA", occurrence: start))
        #expect(back.values.start == start && back.values.end == start.addingTimeInterval(3600))
    }
}
