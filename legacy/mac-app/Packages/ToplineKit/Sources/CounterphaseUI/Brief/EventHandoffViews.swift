// R2-A: the event tile's menu (Remind me…, Run shortcut…) and its two small popovers.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

/// The "⋯" on an event row: its complete command list (Join, Done, Later…, Remind me…, Run shortcut…, Open in
/// Calendar, Counterphase, Leave by). Join stays the row's primary action.
struct EventTileMenu: View {
    @Environment(\.apPalette) private var p
    var list: ItemCommandList

    var body: some View {
        Menu {
            ItemCommandMenu(list, showsKeys: true)
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(p.dim)
                .frame(width: 24, height: 20)
                .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp("Later, remind me, run a shortcut and more")
        .accessibilityLabel("More for this event")
    }
}

/// Lead time and list, then "Remind me · on your iPhone".
struct RemindPopover: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var event: BriefEvent
    @State private var lead = EventReminderRequest.defaultLead
    @State private var listID: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Remind me").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
            Text(event.title + " · " + BriefText.hm(event.start, calendar: model.calendar))
                .font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(2)
            Stepper(value: $lead, in: 0...240, step: 5) {
                Text(lead == 0 ? "When it starts" : "\(lead) min before").font(.system(size: 13)).foregroundStyle(p.text)
            }
            if !model.reminderLists.isEmpty {
                Picker("List", selection: Binding(get: { listID ?? model.handoffs.reminderListID ?? model.reminderLists.first?.id },
                                                  set: { listID = $0 })) {
                    ForEach(model.reminderLists) { l in Text(l.title).tag(Optional(l.id)) }
                }
                .font(.system(size: 13))
            }
            Text("Adds a reminder with an alert in Apple Reminders; Reminders brings it to your iPhone.")
                .font(.system(size: 11.5)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                PillButton("Cancel") { model.cancelHandoff() }
                PillButton("Remind me · on your iPhone", primary: p.today) {
                    model.remind(event, leadMinutes: lead,
                                 listID: listID ?? model.handoffs.reminderListID ?? model.reminderLists.first?.id)
                }
            }
        }
        .padding(16)
        .frame(width: 340)
        .background(p.card)
    }
}

/// Asked once: which shortcut to run with the event's title and start.
struct ShortcutNamePopover: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var event: BriefEvent
    @State private var name = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Run a shortcut").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
            Text("Counterphase opens this shortcut in Shortcuts with the event's title and start time as text, so it can set an alarm or anything else on your side.")
                .font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            TextField("Shortcut name", text: $name)
                .textFieldStyle(.roundedBorder)
                .onSubmit { model.saveShortcutName(name, andRun: event) }
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                PillButton("Cancel") { model.cancelHandoff() }
                PillButton("Save and run", primary: p.today) { model.saveShortcutName(name, andRun: event) }
            }
        }
        .padding(16)
        .frame(width: 340)
        .background(p.card)
        .onAppear { name = model.handoffs.shortcutName ?? "" }
    }
}
