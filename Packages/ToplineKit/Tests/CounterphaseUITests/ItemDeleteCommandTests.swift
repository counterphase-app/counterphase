// "Delete from Calendar…" and "Delete from Reminders…" in a row's `…`, right-click and the Item menu (9 December
// 2026). The entry sits in the lasting slot, only when a writer is wired and the item is not known to be read-only; it
// opens the row's details on the same inline confirm as ⌫, so a repeating event still asks "This event" or "All future
// events". A fake writer only: no real calendar or list is read or written.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite(.serialized) struct ItemDeleteCommandTests {
    static let now = MailFixtures.now
    static var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }

    // MARK: The shared lists

    @Test func eventsAndRemindersOfferDeleteInTheLastingSlotOnlyWhenWired() throws {
        let e = BriefEvent(id: "EV-PIANO:\(Self.stamp + 3600)", title: "Weekly piano lesson", start: Self.stamp + 3600, end: Self.stamp + 7200)
        var deleted = 0
        let wired = EventCommands.list(e, timeZone: .current, actions: EventCommands.Actions(openInCalendar: {}, delete: { deleted += 1 }),
                                       services: ItemCommandServices())
        let cmd = try #require(wired.command("delete"))
        #expect(cmd.slot == .lasting && cmd.places == .menu && cmd.spec.symbol == "trash")
        #expect(cmd.spec.title == "Delete from Calendar…")
        #expect(cmd.spec.help?.contains("all future") == true)
        #expect(wired.menuIDs.last == "delete" && !wired.hoverIDs.contains("delete"))
        cmd.spec.action()
        #expect(deleted == 1)
        let invite = EventCommands.list(e, timeZone: .current, actions: EventCommands.Actions(openInCalendar: {}, delete: {}, guest: true),
                                        services: ItemCommandServices())
        #expect(invite.command("delete")?.spec.title == "Remove from Calendar…")
        let bare = EventCommands.list(e, timeZone: .current, actions: EventCommands.Actions(openInCalendar: {}), services: ItemCommandServices())
        #expect(bare.command("delete") == nil)

        let r = ReminderItem(id: "R-BINS", title: "Put the bins out", list: "Home", due: Self.stamp, repeats: true)
        let withDelete = ReminderCommands.Actions(done: {}, later: {}, open: {}, reopen: {}, delete: {})
        for done in [false, true] {
            let l = ReminderCommands.list(r, done: done, actions: withDelete, services: ItemCommandServices())
            let d = try #require(l.command("delete"))
            #expect(d.slot == .lasting && d.places == .menu && d.spec.title == "Delete from Reminders…")
            #expect(d.spec.help?.contains("repeats") == true)
        }
        let none = ReminderCommands.list(r, actions: ReminderCommands.Actions(done: {}, later: {}, open: {}), services: ItemCommandServices())
        #expect(none.command("delete") == nil)
    }

    // MARK: The Brief

    static func piano(repeats: Bool, readOnly: ReadOnlyReason? = nil, invite: InviteRole = .none) -> (BriefEvent, EditableEvent) {
        let start = Self.now.addingTimeInterval(3600)
        let t = Timestamp(start.timeIntervalSince1970)
        let row = BriefEvent(id: "EV-PIANO:\(t)", title: "Weekly piano lesson", start: t, end: t + 1800, calendar: "Home")
        let editable = EditableEvent(id: "EV-PIANO", occurrence: start,
                                     values: EventEdit(title: "Weekly piano lesson", start: start, end: start.addingTimeInterval(1800),
                                                       calendarID: "CAL-HOME"),
                                     calendarTitle: "Home", repeats: repeats, readOnly: readOnly, invite: invite)
        return (row, editable)
    }

    /// The writer holds the event under the id the row's key names.
    static func keyed(_ e: EditableEvent, _ row: BriefEvent) -> EditableEvent {
        var e = e
        if let k = EventDetailKey.split(row.id) { e.id = k.id }
        return e
    }

    @Test func theBriefsEventDeleteOpensTheConfirmAndDeletesAllFutureEvents() async throws {
        let (picked, editable) = Self.piano(repeats: true)
        let m = BriefFixtures.model(inputs: BriefInputs(calendar: .events([picked])))
        let card = try #require(m.cards.first { $0.event != nil })
        let row = try #require(card.event)                // the row's event, as the Brief keys it
        #expect(BriefEventCommands.list(row, model: m, services: ItemCommandServices()).command("delete") == nil, "no writer, no Delete")
        let editor = InMemoryItemEditor(events: [Self.keyed(editable, row)])
        m.setEditor(editor)
        let list = BriefEventCommands.list(row, model: m, services: ItemCommandServices())
        let cmd = try #require(list.command("delete"))
        #expect(cmd.spec.title == "Delete from Calendar…" && cmd.slot == .lasting)
        cmd.spec.action()
        let subject = try #require(card.detailSubject)
        #expect(m.detailID == card.id && m.edit.key == subject.key, "the details open on this row")
        #expect(await editor.writes.isEmpty, "nothing is deleted before the confirm")
        await m.edit.load(subject)                         // what the popover does as it opens
        #expect(m.edit.mode == .confirmDelete && m.edit.deleteChoices == [.thisEvent, .futureEvents])
        #expect(await m.edit.delete(span: .futureEvents))
        #expect(await editor.writes == [.deleteEvent(try #require(EventDetailKey.split(row.id)).id, .futureEvents)])
        #expect(m.status == "Deleted ‘Weekly piano lesson’" && m.detailID == nil)
    }

    @Test func aReadOnlyEventLosesDeleteOnceReadAndAnInviteSaysRemove() async throws {
        let (picked, ro) = Self.piano(repeats: false, readOnly: .subscribed)
        let m = BriefFixtures.model(inputs: BriefInputs(calendar: .events([picked])))
        let card = try #require(m.cards.first { $0.event != nil })
        let row = try #require(card.event)
        m.setEditor(InMemoryItemEditor(events: [Self.keyed(ro, row)]))
        await m.edit.load(try #require(card.detailSubject))
        #expect(BriefEventCommands.list(row, model: m, services: ItemCommandServices()).command("delete") == nil)

        let (_, guest) = Self.piano(repeats: false, invite: .guest(organiser: "Sam Example"))
        m.setEditor(InMemoryItemEditor(events: [Self.keyed(guest, row)]))
        await m.edit.load(try #require(card.detailSubject))
        #expect(BriefEventCommands.list(row, model: m, services: ItemCommandServices()).command("delete")?.spec.title == "Remove from Calendar…")
    }

    @Test func theBriefsReminderDeleteGoesThroughTheConfirm() async throws {
        let m = BriefFixtures.model()
        let card = try #require(m.content.agenda.flatMap(\.cards).first { $0.reminder != nil })
        let r = try #require(card.reminder)
        let editor = InMemoryItemEditor(reminders: [EditableReminder(id: r.id, values: ReminderEdit(title: r.title, due: Self.now,
                                                                                               timed: false, listID: "LIST-HOME"),
                                                                     listTitle: "Home")])
        m.setEditor(editor)
        let cmd = try #require(BriefReminderCommands.list(r, model: m, services: ItemCommandServices()).command("delete"))
        #expect(cmd.spec.title == "Delete from Reminders…")
        cmd.spec.action()
        #expect(m.detailID == card.id)
        await m.edit.load(try #require(card.detailSubject))
        #expect(m.edit.mode == .confirmDelete && m.edit.deleteChoices == [.thisEvent])
        #expect(await m.edit.delete())
        #expect(await editor.writes == [.deleteReminder(r.id)])
    }

    // MARK: Agenda

    func agenda(_ editor: InMemoryItemEditor?) async -> UpcomingModel {
        let m = UpcomingModel.fixtures()
        if let editor { m.setEditor(editor) }
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        return m
    }

    @Test func agendaEventDeleteOpensTheConfirmOnThatRow() async throws {
        let first = await agenda(nil)
        let item = try #require(first.rows.first { $0.event != nil && $0.kind == .event })
        #expect(UpcomingEventCommands.list(item.event!, item: item, model: first, services: ItemCommandServices()).command("delete") == nil)
        let k = try #require(EventDetailKey.split(item.event!.id))
        var (_, editable) = Self.piano(repeats: true)
        editable.id = k.id
        editable.values.title = item.title
        let editor = InMemoryItemEditor(events: [editable])
        let m = await agenda(editor)
        let row = try #require(m.rows.first { $0.id == item.id })
        let cmd = try #require(UpcomingEventCommands.list(row.event!, item: row, model: m, services: ItemCommandServices()).command("delete"))
        #expect(cmd.spec.title == "Delete from Calendar…")
        cmd.spec.action()
        let subject = try #require(row.detailSubject)
        #expect(m.selectedID == row.id && m.detailID == row.id && m.edit.key == subject.key)
        await m.edit.load(subject)
        #expect(m.edit.mode == .confirmDelete && m.edit.deleteChoices == [.thisEvent, .futureEvents])
        #expect(await m.edit.delete(span: .thisEvent))
        #expect(await editor.writes == [.deleteEvent(k.id, .thisEvent)])
    }

    @Test func agendaReminderDeleteGoesThroughTheSameConfirm() async throws {
        let first = await agenda(nil)
        let item = try #require(first.rows.first { $0.reminder != nil && !$0.isDone })
        let r = item.reminder!
        let editor = InMemoryItemEditor(reminders: [EditableReminder(id: r.id, values: ReminderEdit(title: r.title, due: nil, timed: false,
                                                                                               listID: "LIST-HOME"),
                                                                    listTitle: "Home")])
        let m = await agenda(editor)
        let row = try #require(m.rows.first { $0.id == item.id })
        let cmd = try #require(UpcomingReminderCommands.list(row.reminder!, item: row, model: m, services: ItemCommandServices()).command("delete"))
        cmd.spec.action()
        #expect(m.detailID == row.id)
        await m.edit.load(try #require(row.detailSubject))
        #expect(m.edit.mode == .confirmDelete)
        #expect(await editor.writes.isEmpty)
        #expect(await m.edit.delete())
        #expect(await editor.writes == [.deleteReminder(r.id)])
    }
}
