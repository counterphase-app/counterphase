// Edit and delete in the detail popover (owner, 4 December 2026): Edit turns the popover into a small form, Delete
// asks in place with one line ("Delete 'Dentist'?"). A repeating event asks once, "This event" or "All future events".
// EventKit cannot undo, so a delete is confirmed rather than offered Undo. A failed write keeps the form open and says
// why in one line. The writes go through `ItemEditing` (CounterphaseMail/EventKit/ItemEditing.swift); one session
// belongs to each of the Agenda and the Brief and follows whichever popover is open.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail

@MainActor @Observable
final class ItemEditSession {
    enum Mode: Equatable { case view, edit, confirmDelete }
    /// Whether a row menu offers Delete, and whether it is an invite's Remove.
    struct DeleteOffer: Equatable { var guest: Bool }

    /// The popover this session is following (`ItemDetailSubject.key`).
    private(set) var key: String?
    private(set) var mode: Mode = .view
    /// A repeating event waits for "This event" or "All future events" before the save goes.
    private(set) var askingSpan = false
    private(set) var event: EditableEvent?
    private(set) var reminder: EditableReminder?
    /// The form while editing.
    var eventForm: EventEdit?
    var reminderForm: ReminderEdit?
    private(set) var calendars: [CalendarChoice] = []
    private(set) var lists: [ReminderListChoice] = []
    /// One line under the form or the confirm when a write fails.
    private(set) var error: String?
    private(set) var busy = false

    /// Nil (fixtures, previews without a fake): no Edit and no Delete.
    @ObservationIgnored var editor: (any ItemEditing)?
    /// After a save or delete: read Calendar (true) or Reminders (false) again.
    @ObservationIgnored var changed: @MainActor (_ event: Bool) async -> Void = { _ in }
    /// After a save or delete: a short status line ("Saved", "Deleted").
    @ObservationIgnored var announce: @MainActor (String) -> Void = { _ in }
    @ObservationIgnored let calendar: Calendar
    /// E or ⌫ pressed before the item was read: the mode to open in once it is.
    @ObservationIgnored private var wanted: Mode?

    init(calendar: Calendar = .current) { self.calendar = calendar }

    // MARK: Following the popover

    /// The keyboard: open the next popover for `key` straight in `mode`.
    func prepare(key: String, mode: Mode) {
        reset(key)
        wanted = mode
    }

    /// The popover for `subject` appeared: read what may be done to it.
    func load(_ subject: ItemDetailSubject) async {
        if key != subject.key { reset(subject.key) }
        guard let editor else { wanted = nil; return }
        switch subject {
        case .event(let e):
            guard let k = EventDetailKey.split(e.id) else { return }
            event = await editor.event(id: k.id, occurrence: k.start)
        case .reminder(let r, _):
            reminder = await editor.reminder(id: r.id)
        }
        guard key == subject.key else { return }
        let w = wanted
        wanted = nil
        switch w {
        case .edit: await beginEdit()
        case .confirmDelete: askDelete()
        default: break
        }
    }

    /// The popover closed.
    func close() { reset(nil) }

    private func reset(_ key: String?) {
        self.key = key
        mode = .view; askingSpan = false; event = nil; reminder = nil; eventForm = nil; reminderForm = nil
        error = nil; busy = false; wanted = nil
    }

    // MARK: What may be done

    var isEvent: Bool { event != nil }
    var readOnly: ReadOnlyReason? { event?.readOnly ?? reminder?.readOnly }
    /// Edit shows: the item was read and its calendar or list can be changed.
    var canEdit: Bool { (event != nil || reminder != nil) && readOnly == nil }
    var canDelete: Bool { canEdit }
    var repeats: Bool { event?.repeats ?? false }
    var guest: Bool { event?.invite.isGuest ?? false }
    var organiser: String { if case .guest(let o) = event?.invite { o } else { "" } }
    var title: String { event?.values.title ?? reminder?.values.title ?? "" }

    /// The row menus' "Delete from Calendar…" / "Delete from Reminders…" for the item with `key`, decided before the
    /// item is read: nil with no writer, or once this item was read and its calendar or list cannot be changed.
    /// `guest` names it "Remove from Calendar…" once it is known to be an invite.
    func deleteOffer(key k: String) -> DeleteOffer? {
        guard editor != nil else { return nil }
        guard key == k, event != nil || reminder != nil else { return DeleteOffer(guest: false) }
        return canDelete ? DeleteOffer(guest: guest) : nil
    }

    /// "Delete 'Dentist'?", or for an invite "Remove 'Dentist' from your calendar?".
    var confirmLine: String {
        let t = title.isEmpty ? "this" : "‘\(title)’"
        return guest ? "Remove \(t) from your calendar?" : "Delete \(t)?"
    }

    /// The button that deletes. An invite is removed, not deleted: EventKit has no decline.
    var deleteTitle: String { guest ? "Remove from my calendar" : "Delete" }

    /// Under the confirm for an invite: whether the organiser is told.
    var inviteNote: String? {
        guard let e = event, e.invite.isGuest else { return nil }
        return InviteRemovalText.removeNote(e.account, organiser: organiser)
    }

    /// Under the form: who else the change reaches, or why only the alert can change.
    var formNote: String? {
        switch event?.invite {
        case .guest(let o): InviteRemovalText.guestNote(organiser: o)
        case .organiser: InviteRemovalText.organiserNote
        default: nil
        }
    }

    // MARK: Edit

    func beginEdit() async {
        guard canEdit, let editor else { return }
        error = nil
        if let e = event {
            eventForm = e.values
            do {
                calendars = try await editor.calendars()
            } catch {
                calendars = []
                self.error = (error as? LocalizedError)?.errorDescription ?? "Calendar could not be read."
            }
            // The event's own calendar stays in the menu even when it is not one new events go to.
            if !calendars.contains(where: { $0.id == e.values.calendarID }) {
                calendars.insert(CalendarChoice(id: e.values.calendarID, title: e.calendarTitle), at: 0)
            }
        } else if let r = reminder {
            reminderForm = r.values
            do {
                lists = try await editor.reminderLists()
            } catch {
                lists = []
                self.error = (error as? LocalizedError)?.errorDescription ?? "Reminders could not be read."
            }
            if !lists.contains(where: { $0.id == r.values.listID }) {
                lists.insert(ReminderListChoice(id: r.values.listID, title: r.listTitle), at: 0)
            }
        }
        mode = .edit
        askingSpan = false
    }

    /// Esc or Cancel: back to the details, nothing written.
    func cancel() {
        mode = .view; askingSpan = false; error = nil; eventForm = nil; reminderForm = nil
    }

    /// Cancel on the repeat question: back to the form as it was being edited.
    func cancelSpan() { askingSpan = false }

    /// What stops the form from saving, in one line.
    func problem() -> String? {
        if let f = eventForm {
            if !guest, f.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Give it a title." }
            if !guest, !f.allDay, f.end < f.start { return "It ends before it starts." }
            if !guest, f.allDay, calendar.startOfDay(for: f.end) < calendar.startOfDay(for: f.start) { return "It ends before it starts." }
        }
        if let f = reminderForm, f.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Give it a title." }
        return nil
    }

    /// Return or Save. A repeating event asks how far first; returns true once written.
    @discardableResult
    func save() async -> Bool {
        guard mode == .edit, !busy, !askingSpan else { return false }
        if let p = problem() { error = p; return false }
        if eventForm != nil, repeats, !guest { askingSpan = true; error = nil; return false }
        return await save(span: .thisEvent)
    }

    /// "This event" or "All future events" after Save on a repeating event; also the save itself.
    @discardableResult
    func save(span: EditSpan) async -> Bool {
        guard mode == .edit, !busy, let editor else { return false }
        if let p = problem() { error = p; askingSpan = false; return false }
        busy = true
        defer { busy = false }
        do {
            if let e = event, var f = eventForm {
                f.title = f.title.trimmingCharacters(in: .whitespacesAndNewlines)
                if f.allDay {
                    // EventKit's all-day event runs from the first day's start to the last day's end.
                    f.start = calendar.startOfDay(for: f.start)
                    let last = calendar.startOfDay(for: f.end)
                    f.end = calendar.date(byAdding: DateComponents(day: 1, second: -1), to: last) ?? last
                }
                try await editor.saveEvent(id: e.id, occurrence: e.occurrence, f, span: span)
                await finish("Saved", event: true)
            } else if let r = reminder, var f = reminderForm {
                f.title = f.title.trimmingCharacters(in: .whitespacesAndNewlines)
                if let due = f.due, !f.timed { f.due = calendar.startOfDay(for: due) }
                try await editor.saveReminder(id: r.id, f)
                await finish("Saved", event: false)
            } else {
                return false
            }
            return true
        } catch {
            askingSpan = false
            self.error = (error as? LocalizedError)?.errorDescription ?? "It could not be saved."
            return false
        }
    }

    // MARK: Delete

    /// ⌫ or the quiet delete button: one line asks in place.
    func askDelete() {
        guard canDelete else { return }
        mode = .confirmDelete
        askingSpan = false
        error = nil
    }

    /// The confirm's buttons: "This event" / "All future events" for a repeating event, else one Delete.
    var deleteChoices: [EditSpan] { repeats ? [.thisEvent, .futureEvents] : [.thisEvent] }

    @discardableResult
    func delete(span: EditSpan = .thisEvent) async -> Bool {
        guard mode == .confirmDelete, !busy, let editor else { return false }
        busy = true
        defer { busy = false }
        let name = title
        do {
            if let e = event {
                try await editor.deleteEvent(id: e.id, occurrence: e.occurrence, span: span)
                await finish(guest ? "Removed ‘\(name)’ from your calendar" : "Deleted ‘\(name)’", event: true)
            } else if let r = reminder {
                try await editor.deleteReminder(id: r.id)
                await finish("Deleted ‘\(name)’", event: false)
            } else {
                return false
            }
            return true
        } catch {
            self.error = (error as? LocalizedError)?.errorDescription ?? "It could not be deleted."
            return false
        }
    }

    private func finish(_ line: String, event: Bool) async {
        reset(nil)
        announce(line)
        await changed(event)
    }
}

/// The alert menu: minutes before the start.
enum AlertChoice {
    static let minutes: [Int?] = [nil, 0, 5, 10, 15, 30, 60, 120, 1440, 2880]

    /// The menu for an event whose alert is `current`: the usual choices, plus its own when it is another.
    static func options(current: Int?) -> [Int?] {
        minutes.contains(current) ? minutes : minutes + [current]
    }

    static func title(_ m: Int?) -> String {
        guard let m else { return "None" }
        switch m {
        case 0: return "At the time"
        case ..<0: return "\(-m) minutes after"
        case 1: return "1 minute before"
        case 2..<60: return "\(m) minutes before"
        case 60: return "1 hour before"
        case 61..<1440 where m % 60 == 0: return "\(m / 60) hours before"
        case 1440: return "1 day before"
        default:
            if m % 1440 == 0 { return "\(m / 1440) days before" }
            return "\(m) minutes before"
        }
    }
}

/// The reminder priority menu, on EventKit's scale.
enum PriorityChoice {
    static let values = [0, 9, 5, 1]

    static func title(_ p: Int) -> String {
        switch p {
        case 0: "None"
        case 1...4: "High"
        case 5: "Medium"
        default: "Low"
        }
    }

    /// The menu value for a stored priority (2–4 read as High, 6–8 as Low).
    static func normalised(_ p: Int) -> Int {
        switch p { case 0: 0; case 1...4: 1; case 5: 5; default: 9 }
    }
}
