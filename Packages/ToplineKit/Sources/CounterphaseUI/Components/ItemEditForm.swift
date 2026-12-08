// The detail popover's edit form and its delete confirm (Components/ItemEditSession.swift has the logic). Return
// saves, Esc cancels. Short labels; what each does is on hover.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

struct ItemEditForm: View {
    @Environment(\.apPalette) private var p
    @Bindable var session: ItemEditSession
    var colour: Color
    /// The popover closes after a save.
    var close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 2, style: .continuous).fill(colour).frame(width: 4, height: 16)
                Text(session.isEvent ? "Edit event" : "Edit reminder")
                    .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                    .accessibilityAddTraits(.isHeader)
            }
            if session.eventForm != nil { eventFields } else if session.reminderForm != nil { reminderFields }
            if let note = session.formNote {
                Text(note).font(.system(size: 11.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
            if let error = session.error { ErrorLine(text: error) }
            footer
        }
        .controlSize(.small)
        .font(.system(size: 12.5))
    }

    // MARK: Event

    @ViewBuilder private var eventFields: some View {
        let locked = session.guest
        TextField("Title", text: eventBinding(\.title, ""))
            .textFieldStyle(.roundedBorder).font(.system(size: 13.5, weight: .medium))
            .disabled(locked)
            .accessibilityLabel(Text("Title"))
        row("All day", help: "No start or end time; it fills the day") {
            Toggle("", isOn: eventBinding(\.allDay, false)).toggleStyle(.checkbox).labelsHidden().disabled(locked)
        }
        row("Starts", help: "When it starts; the end moves with it") {
            DatePicker("", selection: startBinding, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                .labelsHidden().datePickerStyle(.field).disabled(locked)
        }
        row("Ends", help: allDay ? "The last day" : "When it ends") {
            DatePicker("", selection: eventBinding(\.end, Date()), displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                .labelsHidden().datePickerStyle(.field).disabled(locked)
        }
        row("Where", help: "A place or a meeting link") {
            TextField("Location", text: eventBinding(\.location, "")).textFieldStyle(.roundedBorder).disabled(locked)
        }
        row("Calendar", help: "Calendars that can be changed; subscribed ones are left out") {
            Picker("", selection: eventBinding(\.calendarID, "")) {
                ForEach(session.calendars) { c in Text(c.title).tag(c.id) }
            }
            .labelsHidden().fixedSize().disabled(locked)
        }
        row("Alert", help: "When Calendar reminds you") {
            Picker("", selection: eventBinding(\.alert, nil)) {
                ForEach(AlertChoice.options(current: session.event?.values.alert), id: \.self) { m in Text(AlertChoice.title(m)).tag(m) }
            }
            .labelsHidden().fixedSize()
        }
        notesField(eventBinding(\.notes, "")).disabled(locked)
    }

    private var allDay: Bool { session.eventForm?.allDay ?? false }

    private func eventBinding<T>(_ path: WritableKeyPath<EventEdit, T>, _ fallback: T) -> Binding<T> {
        Binding(get: { session.eventForm?[keyPath: path] ?? fallback },
                set: { session.eventForm?[keyPath: path] = $0 })
    }

    /// Moving the start keeps the length.
    private var startBinding: Binding<Date> {
        Binding(get: { session.eventForm?.start ?? Date() }, set: { new in
            guard var f = session.eventForm else { return }
            let length = max(0, f.end.timeIntervalSince(f.start))
            f.start = new
            f.end = new.addingTimeInterval(length)
            session.eventForm = f
        })
    }

    // MARK: Reminder

    @ViewBuilder private var reminderFields: some View {
        TextField("Title", text: reminderBinding(\.title, ""))
            .textFieldStyle(.roundedBorder).font(.system(size: 13.5, weight: .medium))
            .accessibilityLabel(Text("Title"))
        row("Due", help: "The day it is due, and a time if it has one") {
            HStack(spacing: 8) {
                Toggle("", isOn: hasDue).toggleStyle(.checkbox).labelsHidden()
                if session.reminderForm?.due != nil {
                    DatePicker("", selection: dueBinding, displayedComponents: timed ? [.date, .hourAndMinute] : [.date])
                        .labelsHidden().datePickerStyle(.field)
                    Toggle("Time", isOn: reminderBinding(\.timed, false)).toggleStyle(.checkbox)
                        .apHelp("Due at a time, not any time that day")
                }
            }
        }
        row("List", help: "Reminders lists that can be changed") {
            Picker("", selection: reminderBinding(\.listID, "")) {
                ForEach(session.lists) { l in Text(l.title).tag(l.id) }
            }
            .labelsHidden().fixedSize()
        }
        row("Priority", help: "Its priority in Reminders") {
            Picker("", selection: priorityBinding) {
                ForEach(PriorityChoice.values, id: \.self) { v in Text(PriorityChoice.title(v)).tag(v) }
            }
            .labelsHidden().fixedSize()
        }
        notesField(reminderBinding(\.notes, ""))
    }

    private var timed: Bool { session.reminderForm?.timed ?? false }

    private func reminderBinding<T>(_ path: WritableKeyPath<ReminderEdit, T>, _ fallback: T) -> Binding<T> {
        Binding(get: { session.reminderForm?[keyPath: path] ?? fallback },
                set: { session.reminderForm?[keyPath: path] = $0 })
    }

    private var hasDue: Binding<Bool> {
        Binding(get: { session.reminderForm?.due != nil }, set: { on in
            guard var f = session.reminderForm else { return }
            f.due = on ? (f.due ?? session.calendar.startOfDay(for: Date())) : nil
            if !on { f.timed = false }
            session.reminderForm = f
        })
    }

    private var dueBinding: Binding<Date> {
        Binding(get: { session.reminderForm?.due ?? Date() }, set: { session.reminderForm?.due = $0 })
    }

    /// The menu shows 2–4 as High and 6–8 as Low; untouched, the stored value is kept.
    private var priorityBinding: Binding<Int> {
        Binding(get: { PriorityChoice.normalised(session.reminderForm?.priority ?? 0) }, set: { session.reminderForm?.priority = $0 })
    }

    // MARK: Pieces

    private func row<Content: View>(_ label: String, help: String, @ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                .frame(width: 58, alignment: .leading)
                .apHelp(help)
            content()
            Spacer(minLength: 0)
        }
    }

    private func notesField(_ text: Binding<String>) -> some View {
        TextField("Notes", text: text, axis: .vertical)
            .lineLimit(2...5)
            .textFieldStyle(.roundedBorder)
            .accessibilityLabel(Text("Notes"))
    }

    @ViewBuilder private var footer: some View {
        if session.askingSpan {
            VStack(alignment: .leading, spacing: 8) {
                Text("It repeats. Change only this event, or all future ones?")
                    .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    Spacer(minLength: 0)
                    PillButton("Cancel", help: "Back to the form (Esc)") { session.cancelSpan() }
                        .keyboardShortcut(.cancelAction)
                    PillButton(EditSpan.futureEvents.title, help: "This one and every later one") {
                        Task { if await session.save(span: .futureEvents) { close() } }
                    }
                    PillButton(EditSpan.thisEvent.title, primary: p.today, help: "Only this one (Return)") {
                        Task { if await session.save(span: .thisEvent) { close() } }
                    }
                    .keyboardShortcut(.defaultAction)
                }
            }
        } else {
            HStack(spacing: 6) {
                if session.busy { ProgressView().controlSize(.small) }
                Spacer(minLength: 0)
                PillButton("Cancel", help: "Leave it as it was (Esc)") { session.cancel() }
                    .keyboardShortcut(.cancelAction)
                PillButton("Save", symbol: "checkmark", primary: p.today, help: "Save the change (Return)") {
                    Task { if await session.save() { close() } }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(session.busy)
            }
            .padding(.top, 2)
        }
    }
}

/// The delete confirm, in place of the popover's buttons: one line, then Delete (or the two repeat choices) and Cancel.
struct ItemDeleteConfirm: View {
    @Environment(\.apPalette) private var p
    var session: ItemEditSession
    var close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(p.line).frame(height: 1)
            Text(session.confirmLine).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let note = session.inviteNote {
                Text(note).font(.system(size: 11.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            } else if session.isEvent {
                Text("Calendar cannot undo this.").font(.system(size: 11.5)).foregroundStyle(p.dim)
            } else {
                Text("Reminders cannot undo this.").font(.system(size: 11.5)).foregroundStyle(p.dim)
            }
            if let error = session.error { ErrorLine(text: error) }
            HStack(spacing: 6) {
                if session.busy { ProgressView().controlSize(.small) }
                Spacer(minLength: 0)
                PillButton("Cancel", help: "Keep it (Esc)") { session.cancel() }
                    .keyboardShortcut(.cancelAction)
                let choices = session.deleteChoices
                ForEach(Array(choices.enumerated()), id: \.element) { i, span in
                    let title = choices.count > 1 ? span.title : session.deleteTitle
                    PillButton(title, symbol: i == 0 ? "trash" : nil, primary: p.overdue,
                               help: choices.count > 1 ? (span == .thisEvent ? "Only this one" : "This one and every later one")
                                                       : (session.guest ? "Take it off your calendar" : "Delete it for good")) {
                        Task { if await session.delete(span: span) { close() } }
                    }
                    .modifier(DefaultActionIf(on: i == 0))
                    .disabled(session.busy)
                }
            }
        }
        .controlSize(.small)
    }
}

private struct DefaultActionIf: ViewModifier {
    var on: Bool
    func body(content: Content) -> some View {
        if on { content.keyboardShortcut(.defaultAction) } else { content }
    }
}

private struct ErrorLine: View {
    @Environment(\.apPalette) private var p
    var text: String
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "exclamationmark.circle").font(.system(size: 11)).foregroundStyle(p.overdue)
            Text(text).font(.system(size: 12, weight: .medium)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
