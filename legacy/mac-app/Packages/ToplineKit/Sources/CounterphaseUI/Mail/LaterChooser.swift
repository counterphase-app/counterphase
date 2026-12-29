// Later's chooser (3 December 2026). Marc: "The Later button doesn't seem to do anything in email." The pill and L
// only set a waiting mode with a hint in the status bar, so a click showed nothing to click and the next key (often
// swallowed by the message body, which holds the keyboard after a click) decided. Now the four times show as buttons
// above the status bar, in the toasts' place, with their real times; 1–4 still work and Esc cancels.

import SwiftUI
import CounterphaseCore

struct LaterChooser: View {
    @Environment(\.apPalette) private var p
    /// What is being put off: a mail's subject (or sender) or a reminder's title.
    var subtitle: String?
    var choices: [LaterChoice]
    var choose: (Int) -> Void
    var cancel: () -> Void
    /// The chooser's line ("Hide it until…" for mail, "Move it to…" for a reminder).
    var prompt: String = LaterChoice.prompt
    /// Pick… (mail, reminders, events): the picker is open while this is true. Nil: no Pick….
    var picking: Binding<Bool>? = nil
    /// The picked day.
    var pickDay: (Date) -> Void = { _ in }
    /// The first day Pick… offers.
    var firstDay = Date()
    /// Pick… asks for a time as well as a day (an event), starting at `pickFrom`.
    var pickTime = false
    var pickFrom: Date? = nil
    /// The picker's confirm button: "Move" for a reminder or event, "Hide" for mail.
    var pickVerb = "Move"
    @State private var day = Date()

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: ActionCommand.later.symbol).foregroundStyle(p.mail)
            VStack(alignment: .leading, spacing: 1) {
                Text(prompt).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(.system(size: 11)).foregroundStyle(p.dim)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            .frame(maxWidth: 170, alignment: .leading)
            ForEach(choices) { c in
                Button { choose(c.number) } label: {
                    VStack(spacing: 1) {
                        Text(c.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.ink)
                        Text(c.when).font(.system(size: 10.5)).foregroundStyle(p.dim).monospacedDigit()
                    }
                    .lineLimit(1).fixedSize()
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Capsule().fill(p.card2))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .apHelp("\(c.title), \(c.when) (\(c.number))")
                .accessibilityLabel(Text("\(c.title), \(c.when)"))
            }
            if let picking {
                Button { picking.wrappedValue = true } label: {
                    VStack(spacing: 1) {
                        Text(LaterChoice.pickTitle).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.ink)
                        Text(LaterChoice.pickWhen(time: pickTime)).font(.system(size: 10.5)).foregroundStyle(p.dim)
                    }
                    .lineLimit(1).fixedSize()
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Capsule().fill(p.card2))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .apHelp("\(LaterChoice.pickHelp(time: pickTime)) (5)")
                .accessibilityLabel(LaterChoice.pickHelp(time: pickTime))
                .popover(isPresented: picking, arrowEdge: .top) { dayPicker }
            }
            Button(action: cancel) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
                    .frame(width: 18, height: 18).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp("Cancel (Esc)")
            .accessibilityLabel("Cancel")
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .fixedSize()
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.mail.opacity(0.45), lineWidth: 1))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Later: choose a time")
    }

    /// Pick…: a month to click a day in; Move keeps the reminder's time of day.
    private var dayPicker: some View {
        VStack(alignment: .trailing, spacing: 8) {
            DatePicker("Day", selection: $day, in: Calendar.current.startOfDay(for: firstDay)..., displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
            if pickTime {
                DatePicker("Time", selection: $day, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.field)
            }
            HStack(spacing: 8) {
                Button("Cancel") { picking?.wrappedValue = false }
                    .keyboardShortcut(.cancelAction)
                Button(pickVerb) { pickDay(day) }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(12)
        .onAppear {
            // An event starts from its own time a day on; a reminder from tomorrow; mail from tomorrow 08:00.
            let from = pickFrom ?? firstDay
            day = Calendar.current.date(byAdding: .day, value: 1, to: from) ?? from
        }
    }
}
