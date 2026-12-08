// Edit and delete from the detail popover (owner, 4 December 2026: "Agenda should be able to edit events and delete
// them"). Read-only calendars hide both, a repeating event asks once and the answer maps to EKSpan, delete confirms in
// place, an invite is removed (never retimed), a failed write keeps the form open with one line, and E / ⌫ act only on
// the Agenda's selection and never while a text field has the keyboard. A fake writer only: no real calendar is read
// or written. Snapshots of the form and the confirm, light and dark, when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import Foundation
import SwiftUI
import AppKit
import EventKit
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite(.serialized) struct ItemEditTests {
    static let now = MailFixtures.now
    static var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }
    static let start = now.addingTimeInterval(3600)

    static func dentist(repeats: Bool = false, readOnly: ReadOnlyReason? = nil, invite: InviteRole = .none,
                        account: CalendarAccount = .iCloud) -> EditableEvent {
        EditableEvent(id: "EV-DENTIST", occurrence: start,
                      values: EventEdit(title: "Dentist", start: start, end: start.addingTimeInterval(1800), location: "High Street",
                                        notes: "Bring the form", calendarID: "CAL-HOME", alert: 15),
                      calendarTitle: "Home", repeats: repeats, readOnly: readOnly, invite: invite, account: account)
    }

    static let plants = EditableReminder(id: "R-PLANTS", values: ReminderEdit(title: "Water the plants", due: now, timed: true,
                                                                              notes: "Twice a week", listID: "LIST-HOME", priority: 5),
                                         listTitle: "Home")

    static var dentistSubject: ItemDetailSubject {
        .event(BriefEvent(id: "EV-DENTIST:\(Timestamp(start.timeIntervalSince1970))", title: "Dentist",
                          start: Timestamp(start.timeIntervalSince1970), end: Timestamp(start.timeIntervalSince1970) + 1800,
                          location: "High Street", calendar: "Home", color: "#3366CC"))
    }

    static var plantsSubject: ItemDetailSubject {
        .reminder(ReminderItem(id: "R-PLANTS", title: "Water the plants", list: "Home", due: stamp))
    }

    func session(_ editor: InMemoryItemEditor) -> (ItemEditSession, Log) {
        let s = ItemEditSession(calendar: MailFixtures.clock.calendar)
        let log = Log()
        s.editor = editor
        s.announce = { log.lines.append($0) }
        s.changed = { log.changed.append($0) }
        return (s, log)
    }

    @MainActor final class Log { var lines: [String] = []; var changed: [Bool] = [] }

    // MARK: Read-only

    @Test func readOnlyCalendarsAndListsShowNoEditAndNoDelete() async {
        for reason in [ReadOnlyReason.subscribed, .birthdays, .calendar] {
            let editor = InMemoryItemEditor(events: [Self.dentist(readOnly: reason)])
            let (s, _) = session(editor)
            await s.load(Self.dentistSubject)
            #expect(s.event != nil && s.readOnly == reason)
            #expect(!s.canEdit && !s.canDelete)
            await s.beginEdit()
            s.askDelete()
            #expect(s.mode == .view, "\(reason): neither the keys nor a stray call reach a form or a confirm")
            #expect(!reason.help.isEmpty)
        }
        let list = InMemoryItemEditor(reminders: [EditableReminder(id: "R-PLANTS", values: Self.plants.values, readOnly: .list)])
        let (r, _) = session(list)
        await r.load(Self.plantsSubject)
        #expect(!r.canEdit && r.readOnly?.help == "This Reminders list is read-only.")
        // Without a writer (fixtures) nothing shows either.
        let bare = ItemEditSession()
        await bare.load(Self.dentistSubject)
        #expect(!bare.canEdit)
    }

    @Test func aCalendarsOriginDecidesWhyItIsReadOnly() {
        #expect(ReadOnlyReason.forCalendar(writable: true, origin: .ordinary) == nil)
        #expect(ReadOnlyReason.forCalendar(writable: false, origin: .ordinary) == .calendar)
        #expect(ReadOnlyReason.forCalendar(writable: true, origin: .subscribed) == .subscribed, "holidays and .ics feeds")
        #expect(ReadOnlyReason.forCalendar(writable: true, origin: .birthdays) == .birthdays)
        #expect(ReadOnlyReason.birthdays.help.contains("Contacts"))
    }

    @Test func thePopoverOffersEditOnlyWhenItCan() async {
        let editor = InMemoryItemEditor(events: [Self.dentist()])
        let (s, _) = session(editor)
        await s.load(Self.dentistSubject)
        #expect(s.canEdit && s.canDelete && s.mode == .view)
        let other = ItemEditSession()
        other.editor = InMemoryItemEditor(events: [Self.dentist(readOnly: .subscribed)])
        await other.load(Self.dentistSubject)
        #expect(!other.canEdit)
    }

    // MARK: Repeating events and EKSpan

    @Test func repeatChoicesMapToEKSpan() {
        #expect(EditSpan.thisEvent.ekSpan == .thisEvent)
        #expect(EditSpan.futureEvents.ekSpan == .futureEvents)
        #expect(EditSpan.allCases.map(\.title) == ["This event", "All future events"])
    }

    @Test func aRepeatingEventAsksOnceBeforeSaving() async {
        let editor = InMemoryItemEditor(events: [Self.dentist(repeats: true)])
        let (s, log) = session(editor)
        await s.load(Self.dentistSubject)
        await s.beginEdit()
        s.eventForm?.title = "Dentist check-up"
        #expect(await s.save() == false)
        #expect(s.askingSpan && s.mode == .edit)
        #expect(await editor.writes.isEmpty, "nothing is written until the choice")
        #expect(await s.save() == false, "a second Return while asking does nothing")
        s.cancelSpan()
        #expect(!s.askingSpan && s.eventForm?.title == "Dentist check-up", "Cancel goes back to the form as edited")
        await s.save()
        #expect(await s.save(span: .futureEvents))
        let writes = await editor.writes
        guard case .saveEvent(let id, let edit, let span) = writes.first else { Issue.record("no save"); return }
        #expect(id == "EV-DENTIST" && edit.title == "Dentist check-up" && span == .futureEvents)
        #expect(log.lines == ["Saved"] && log.changed == [true])
        #expect(s.key == nil && s.mode == .view, "the popover closes after a save")
    }

    @Test func aRepeatingEventsDeleteOffersTheSameTwoChoices() async {
        let editor = InMemoryItemEditor(events: [Self.dentist(repeats: true)])
        let (s, _) = session(editor)
        await s.load(Self.dentistSubject)
        s.askDelete()
        #expect(s.deleteChoices == [.thisEvent, .futureEvents])
        #expect(await s.delete(span: .thisEvent))
        #expect(await editor.writes == [.deleteEvent("EV-DENTIST", .thisEvent)])
    }

    // MARK: Delete confirm

    @Test func deleteConfirmsInPlaceThenDeletes() async {
        let editor = InMemoryItemEditor(events: [Self.dentist()])
        let (s, log) = session(editor)
        await s.load(Self.dentistSubject)
        #expect(await s.delete() == false, "no delete without the confirm")
        s.askDelete()
        #expect(s.mode == .confirmDelete && s.confirmLine == "Delete ‘Dentist’?" && s.deleteTitle == "Delete")
        #expect(s.deleteChoices == [.thisEvent])
        #expect(s.inviteNote == nil)
        s.cancel()
        #expect(s.mode == .view)
        #expect(await editor.writes.isEmpty)
        s.askDelete()
        #expect(await s.delete())
        #expect(await editor.writes == [.deleteEvent("EV-DENTIST", .thisEvent)])
        #expect(log.lines == ["Deleted ‘Dentist’"] && log.changed == [true])
    }

    @Test func aReminderDeletesWithTheSameConfirm() async {
        let editor = InMemoryItemEditor(reminders: [Self.plants])
        let (s, log) = session(editor)
        await s.load(Self.plantsSubject)
        s.askDelete()
        #expect(s.confirmLine == "Delete ‘Water the plants’?" && s.deleteChoices == [.thisEvent])
        #expect(await s.delete())
        #expect(await editor.writes == [.deleteReminder("R-PLANTS")])
        #expect(log.changed == [false], "Reminders is read again, not Calendar")
    }

    // MARK: Invites

    @Test func anInviteIsRemovedHonestlyAndNeverRetimed() async {
        let editor = InMemoryItemEditor(events: [Self.dentist(invite: .guest(organiser: "Sam Example"))])
        let (s, _) = session(editor)
        await s.load(Self.dentistSubject)
        #expect(s.guest && s.deleteTitle == "Remove from my calendar")
        s.askDelete()
        #expect(s.confirmLine == "Remove ‘Dentist’ from your calendar?")
        #expect(s.inviteNote == "Sam Example is usually told you declined.")
        s.cancel()
        await s.beginEdit()
        #expect(s.formNote?.contains("Only the alert") == true)
        s.eventForm?.start = Self.start.addingTimeInterval(7200)
        s.eventForm?.title = "Moved"
        s.eventForm?.alert = 60
        #expect(await s.save(), "an invite saves without the repeat question and keeps its time")
        let kept = await editor.events["EV-DENTIST"]
        #expect(kept?.values.start == Self.start && kept?.values.title == "Dentist" && kept?.values.alert == 60)
        #expect(InviteRemovalText.removeNote(.exchange, organiser: "Sam").contains("may not be told"))
        #expect(InviteRemovalText.removeNote(.local, organiser: "").hasPrefix("The organiser"))
    }

    @Test func anOrganisersEditSaysThePeopleInvitedHearOfIt() async {
        let (s, _) = session(InMemoryItemEditor(events: [Self.dentist(invite: .organiser)]))
        await s.load(Self.dentistSubject)
        await s.beginEdit()
        #expect(s.formNote == InviteRemovalText.organiserNote)
    }

    // MARK: Failures

    @Test func aFailedWriteKeepsTheFormOpenAndSaysWhy() async {
        let editor = InMemoryItemEditor(events: [Self.dentist()])
        let (s, log) = session(editor)
        await s.load(Self.dentistSubject)
        await s.beginEdit()
        s.eventForm?.location = "Market Square"
        await editor.fail(next: .calendarGone)
        #expect(await s.save() == false)
        #expect(s.mode == .edit && s.eventForm?.location == "Market Square")
        #expect(s.error == "That calendar or list is gone. Pick another.")
        #expect(log.lines.isEmpty)
        #expect(await s.save(), "a second try goes through")
        s.askDelete()   // after a save the session is closed: nothing to confirm
        #expect(s.mode == .view)

        let (d, _) = session(InMemoryItemEditor(events: [Self.dentist()]))
        await d.load(Self.dentistSubject)
        d.askDelete()
        await (d.editor as? InMemoryItemEditor)?.fail(next: .calendarAccessOff)
        #expect(await d.delete() == false)
        #expect(d.mode == .confirmDelete && d.error?.hasPrefix("Calendar access is off") == true)
    }

    @Test func theFormChecksTitleAndTimes() async {
        let (s, _) = session(InMemoryItemEditor(events: [Self.dentist()], reminders: [Self.plants]))
        await s.load(Self.dentistSubject)
        await s.beginEdit()
        s.eventForm?.title = "  "
        #expect(await s.save() == false && s.error == "Give it a title.")
        s.eventForm?.title = "Dentist"
        s.eventForm?.end = Self.start.addingTimeInterval(-60)
        #expect(await s.save() == false && s.error == "It ends before it starts.")
        s.cancel()
        #expect(s.mode == .view && s.error == nil && s.eventForm == nil, "Esc leaves it as it was")
    }

    @Test func aReminderEditsTitleDueNotesListAndPriority() async {
        let editor = InMemoryItemEditor(reminders: [Self.plants], lists: [ReminderListChoice(id: "LIST-HOME", title: "Home"),
                                                                          ReminderListChoice(id: "LIST-GARDEN", title: "Garden")])
        let (s, _) = session(editor)
        await s.load(Self.plantsSubject)
        await s.beginEdit()
        #expect(s.lists.map(\.title) == ["Home", "Garden"])
        s.reminderForm?.title = "Water the ferns"
        s.reminderForm?.listID = "LIST-GARDEN"
        s.reminderForm?.priority = 1
        s.reminderForm?.timed = false
        s.reminderForm?.notes = ""
        #expect(await s.save())
        let saved = await editor.reminders["R-PLANTS"]?.values
        #expect(saved?.title == "Water the ferns" && saved?.listID == "LIST-GARDEN" && saved?.priority == 1 && saved?.notes == "")
        #expect(saved?.due == MailFixtures.clock.calendar.startOfDay(for: Self.now), "a day without a time is the day's start")
        #expect(PriorityChoice.normalised(3) == 1 && PriorityChoice.normalised(7) == 9 && PriorityChoice.title(5) == "Medium")
        #expect(AlertChoice.options(current: 45).last == 45 && AlertChoice.title(45) == "45 minutes before")
        #expect(AlertChoice.title(1440) == "1 day before" && AlertChoice.title(nil) == "None")
    }

    // MARK: The Agenda's keys

    func agenda(_ editor: InMemoryItemEditor) async -> UpcomingModel {
        let m = UpcomingModel.fixtures()
        m.setEditor(editor)
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        return m
    }

    static func builder(_ m: UpcomingModel) -> UpcomingItem? { m.rows.first { $0.title == "Call with the builder" } }

    func editable(for item: UpcomingItem) -> EditableEvent {
        let k = EventDetailKey.split(item.event!.id)!
        var e = Self.dentist()
        e.id = k.id
        e.values.title = item.title
        return e
    }

    @Test func eOpensTheFormAndBackspaceTheConfirm() async throws {
        let first = UpcomingModel.fixtures()
        await first.reminders.refresh(requestAccess: true)
        await first.start(); await first.settle()
        let item = try #require(Self.builder(first))
        let editor = InMemoryItemEditor(events: [editable(for: item)])
        let m = await agenda(editor)
        let row = try #require(Self.builder(m))
        let subject = try #require(row.detailSubject)
        #expect(!m.handle(.char("e")), "E with nothing selected is not the Agenda's")
        m.select(row.id)
        #expect(m.handle(.char("e")))
        #expect(m.detailID == row.id && m.edit.key == subject.key)
        await m.edit.load(subject)            // what the popover does as it opens
        #expect(m.edit.mode == .edit && m.edit.eventForm?.title == "Call with the builder")
        m.edit.cancel()
        #expect(m.handle(.char("\u{7F}")))
        #expect(m.edit.mode == .confirmDelete, "⌫ on an open popover switches it to the confirm in place")
        #expect(m.edit.confirmLine == "Delete ‘Call with the builder’?")
        #expect(await m.edit.delete())
        #expect(m.detailID == nil && m.status == "Deleted ‘Call with the builder’")
        // The footer keeps about five keys (7 December 2026); E and ⌫ are on the popover's own buttons.
        let hints = UpcomingModel.keyHints.map(\.0)
        #expect(hints.contains("X") && hints.count <= 5)
    }

    @Test func eOnAReadOnlyEventOpensOnlyItsDetails() async throws {
        let first = UpcomingModel.fixtures()
        await first.reminders.refresh(requestAccess: true)
        await first.start(); await first.settle()
        var e = editable(for: try #require(Self.builder(first)))
        e.readOnly = .subscribed
        let m = await agenda(InMemoryItemEditor(events: [e]))
        let row = try #require(Self.builder(m))
        m.select(row.id)
        m.handle(.char("e"))
        await m.edit.load(try #require(row.detailSubject))
        #expect(m.detailID == row.id && m.edit.mode == .view && !m.edit.canEdit)
    }

    @Test func theKeysNeverActWhileATextFieldHasTheKeyboard() async throws {
        let first = UpcomingModel.fixtures()
        await first.reminders.refresh(requestAccess: true)
        await first.start(); await first.settle()
        let item = try #require(Self.builder(first))
        let m = await agenda(InMemoryItemEditor(events: [editable(for: item)]))
        let shell = ShellModel(tab: .reminders, sideOpen: false, mail: MailViewModel(items: [], actions: PreviewMailActions()), upcoming: m)
        let row = try #require(Self.builder(m))
        m.select(row.id)
        #expect(!shell.handlePlain(.char("e"), textHasKeyboard: true))
        #expect(!shell.handlePlain(.char("\u{7F}"), textHasKeyboard: true))
        #expect(m.detailID == nil && m.edit.key == nil, "typing in a field never opens the form or the confirm")
        #expect(shell.handlePlain(.char("e"), textHasKeyboard: false))
        #expect(m.detailID == row.id)
        // A parcel has no popover: E and ⌫ are not the Agenda's there.
        #expect(UpcomingItem(id: "p:1", kind: .parcel, title: "Parcel").detailSubject == nil)
    }

    @Test func theBriefsPopoverCarriesTheSameSession() throws {
        let event = BriefEvent(id: "EV-1:\(Self.stamp + 3600)", title: "Design review", start: Self.stamp + 3600, end: Self.stamp + 7200)
        let m = BriefFixtures.model(inputs: BriefInputs(calendar: .events([event])))
        let card = try #require(m.cards.first { $0.event != nil })
        #expect(m.detailActions(card).edit === m.edit)
    }

    // MARK: Snapshots

    enum Shot: String, CaseIterable { case editEvent = "edit-event", editReminder = "edit-reminder", delete = "delete-confirm",
                                           deleteRepeating = "delete-repeating", removeInvite = "remove-invite", askSpan = "edit-repeating" }

    func prepared(_ shot: Shot) async -> (ItemEditSession, ItemDetailSubject) {
        let event: EditableEvent = switch shot {
        case .deleteRepeating, .askSpan: Self.dentist(repeats: true)
        case .removeInvite: Self.dentist(invite: .guest(organiser: "Sam Example"))
        default: Self.dentist()
        }
        let editor = InMemoryItemEditor(events: [event], reminders: [Self.plants])
        let s = ItemEditSession(calendar: MailFixtures.clock.calendar)
        s.editor = editor
        let subject = shot == .editReminder ? Self.plantsSubject : Self.dentistSubject
        await s.load(subject)
        switch shot {
        case .editEvent, .editReminder: await s.beginEdit()
        case .askSpan: await s.beginEdit(); await s.save()
        case .delete, .deleteRepeating, .removeInvite: s.askDelete()
        }
        return (s, subject)
    }

    @Test(arguments: Shot.allCases)
    func snapshot(_ shot: Shot) async throws {
        for dark in [false, true] {
            let (s, subject) = await prepared(shot)
            let details = InMemoryCalendarDetails(
                reminders: [ReminderDetail(id: "R-PLANTS", title: "Water the plants", list: "Home", due: Self.now, dueHasTime: true,
                                           notes: "Twice a week", priority: 5)],
                events: [EventDetail(id: "EV-DENTIST", title: "Dentist", start: Self.start, end: Self.start.addingTimeInterval(1800),
                                     location: "High Street", calendar: "Home", colour: "#3366CC", notes: "Bring the form",
                                     organiser: shot == .removeInvite ? "Sam Example" : "")])
            let view = ItemDetailPopover(subject: subject, calendar: MailFixtures.clock.calendar, now: Self.now,
                                         actions: ItemDetailActions(openInCalendar: {}, edit: s), close: {})
                .environment(\.calendarDetails, details)
                .counterphaseTheme()
                .environment(\.colorScheme, dark ? .dark : .light)
            let host = NSHostingView(rootView: AnyView(view))
            let size = host.fittingSize
            #expect(size.width >= ItemDetailPopover.width - 0.5 && size.height > 80, "\(shot): \(size)")
            // A window that is never ordered front: AppKit's fields, pickers and menus draw only inside one.
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.contentView = host
            spin(0.25)
            host.layoutSubtreeIfNeeded()
            let fitted = host.fittingSize
            window.setContentSize(fitted)
            spin(0.1)
            #expect(s.key == subject.key, "\(shot): the popover's own load keeps the session")
            let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            window.close()
            guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { continue }
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let data = try #require(rep.representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("item-\(shot.rawValue)-\(dark ? "dark" : "light").png"))
        }
    }

    private func spin(_ seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    }
}
