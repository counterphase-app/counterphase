// Quick add on screen, at the top of Upcoming: one field (⌘N), then inline, never a sheet: working dots while the
// model reads, one short question at a time with quick-pick chips, the booking found in mail with its source, the
// confirmation card (title, when, calendar or list, Add ⌘↩), and "Added … · Undo". Short titles; explanations on hover.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

struct QuickAddBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: QuickAddModel
    @FocusState private var fieldFocused: Bool
    @FocusState private var answerFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            field
            switch model.phase {
            case .idle:
                if !model.note.isEmpty { noteLine(model.note) }
            case .thinking, .looking, .asking:
                conversation
            case .confirming, .adding:
                // Not `Binding($model.draft)`: that binding force-unwraps, and Add clears the draft while the card
                // is still updating, which crashed the app (3 December 2026). This one keeps the last draft instead.
                if let current = model.draft {
                    QuickAddCard(model: model, draft: Binding(get: { model.draft ?? current }, set: { model.draft = $0 }))
                }
            case .added(let a):
                addedLine(a)
            }
        }
        .onChange(of: model.focusRequest) { _, _ in fieldFocused = true }
        .onChange(of: model.answerFocusRequest) { _, _ in answerFocused = true }
    }

    // MARK: The field

    private var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "plus.circle.fill").font(.system(size: 14)).foregroundStyle(p.today)
            if staticRendering {
                Text(model.text.isEmpty ? Self.placeholder : model.text).font(.system(size: 13.5))
                    .foregroundStyle(model.text.isEmpty ? p.faint : p.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                TextField(Self.placeholder, text: $model.text)
                    .textFieldStyle(.plain).font(.system(size: 13.5)).foregroundStyle(p.ink)
                    .focused($fieldFocused)
                    .onSubmit { model.submit() }
                    .onExitCommand { model.cancel(); fieldFocused = false }
                    .accessibilityLabel(Text("Quick add"))
            }
            if model.phase == .thinking {
                WorkingDots(tint: p.today).accessibilityLabel(Text("Reading"))
            } else if model.isActive {
                Button { model.cancel() } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(p.dim)
                }
                .buttonStyle(.plain)
                .apHelp("Cancel; nothing is added (esc)")
                .accessibilityLabel(Text("Cancel"))
            } else {
                KeyCap("⌘N")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(fieldFocused ? p.today.opacity(0.55) : p.line, lineWidth: 1))
        .apHelp("Type a reminder or an event in your own words. The assistant model works out the day and time and asks if something is missing; you check it before anything is added.")
    }

    static let placeholder = "Add in your own words: “remind me to call mum on Friday”, “lunch with Mike on Wednesday”"

    // MARK: The mini-conversation

    private var conversation: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(model.turns) { t in
                HStack(spacing: 6) {
                    if t.mine {
                        Text(t.text).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.text)
                    } else {
                        WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 11, height: 11)
                        Text(t.text).font(.system(size: 12.5)).foregroundStyle(p.dim)
                    }
                }
                .lineLimit(2)
            }
            switch model.phase {
            case .thinking:
                working("Reading that…", phrase: true)
            case .looking:
                working("Looking in your mail for a booking…")
            case .asking(let q):
                ask(q)
            default:
                EmptyView()
            }
            if !model.note.isEmpty { noteLine(model.note) }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
    }

    /// `phrase`: a model is reading, so the working phrase says where (Components/WorkingIndicator.swift).
    private func working(_ line: String, phrase: Bool = false) -> some View {
        HStack(spacing: 8) {
            WorkingDots(tint: p.voice)
            Text(line).font(.system(size: 12.5)).foregroundStyle(p.dim)
            if phrase { WorkingPhraseLine(leading: "· ") }
        }
    }

    private func ask(_ q: QuickAddQuestion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 13, height: 13)
                Text(q.text).font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            FlowRow(spacing: 6) {
                ForEach(q.chips) { chip in
                    PillButton(chip.label, primary: chip.answer == .useContext ? p.today : nil, compact: true,
                               help: chip.help.isEmpty ? nil : chip.help) { model.choose(chip) }
                }
                if !q.placeholder.isEmpty && !staticRendering {
                    TextField(q.placeholder, text: $model.answer)
                        .textFieldStyle(.plain).font(.system(size: 12.5))
                        .padding(.horizontal, 9).padding(.vertical, 3)
                        .background(Capsule().fill(p.card))
                        .overlay(Capsule().strokeBorder(answerFocused ? p.voice.opacity(0.5) : p.line, lineWidth: 1))
                        .frame(width: 210)
                        .focused($answerFocused)
                        .onSubmit { model.submitAnswer() }
                        .onExitCommand { model.cancel() }
                }
            }
        }
    }

    private func noteLine(_ line: String) -> some View {
        Text(line).font(.system(size: 12)).foregroundStyle(p.faint).padding(.leading, 4)
    }

    // MARK: Added

    private func addedLine(_ a: QuickAddModel.Added) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill").font(.system(size: 12.5)).foregroundStyle(p.today)
            Text(a.line).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
            if a.undoID != nil {
                PillButton("Undo", key: "Z", compact: true, help: "Remove it again") { model.undo() }
            }
            Spacer(minLength: 0)
            Button { model.dismissAdded() } label: {
                Image(systemName: "xmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(p.faint)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Close"))
        }
        .padding(.horizontal, 4)
    }
}

// MARK: - The confirmation card

struct QuickAddCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: QuickAddModel
    @Binding var draft: QuickAddDraft

    static let durations = [15, 30, 45, 60, 90, 120, 180, 240]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                kindSwitch
                TextField("Title", text: $draft.title)
                    .textFieldStyle(.plain).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    .padding(.horizontal, 9).padding(.vertical, 5)
                    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line))
                    .onSubmit { model.add() }
            }
            FlowRow(spacing: 10) {
                when
                if draft.kind == .event && draft.hasTime { duration }
                if draft.kind == .event { EventAlertMenu(alert: $draft.alert, compact: false) }
                destinationMenu
            }
            if draft.kind == .event {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "mappin.and.ellipse").font(.system(size: 11.5)).foregroundStyle(p.dim).padding(.top, 2)
                    LocationAutocompleteField(placeholder: "Place, address or postcode (optional)", text: $draft.place, font: .system(size: 13))
                }
            }
            if !draft.notes.isEmpty {
                Label(draft.notes, systemImage: "envelope").font(.system(size: 12)).foregroundStyle(p.dim)
                    .lineLimit(2)
                    .apHelp("Found in your mail on this Mac; it is added to the event's notes")
            }
            HStack(spacing: 8) {
                if !model.note.isEmpty {
                    Text(model.note).font(.system(size: 12)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
                } else if model.phase == .adding {
                    WorkingDots(tint: p.today)
                    Text("Adding…").font(.system(size: 12.5)).foregroundStyle(p.dim)
                } else {
                    Text("Nothing is added until you press Add.").font(.system(size: 12)).foregroundStyle(p.faint)
                }
                Spacer(minLength: 0)
                PillButton("Cancel", key: "esc", compact: true) { model.cancel() }
                    .keyboardShortcut(.cancelAction)
                PillButton("Add", key: "⌘↩", primary: p.today, help: "Add it to \(model.destinationTitle(model.destination))") { model.add() }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!model.canAdd)
                    .opacity(model.canAdd ? 1 : 0.5)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.today.opacity(0.35), lineWidth: 1))
        .disabled(model.phase == .adding)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Check before adding"))
    }

    private var kindSwitch: some View {
        HStack(spacing: 0) {
            ForEach(QuickAddKind.allCases, id: \.self) { k in
                let on = draft.kind == k
                Button { model.setKind(k) } label: {
                    Text(k.title).font(.system(size: 12, weight: .medium)).foregroundStyle(on ? p.ink : p.dim)
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(Capsule().fill(on ? p.today.opacity(0.18) : .clear))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.line))
        .fixedSize()
        .apHelp("A reminder goes to Reminders (or your task app); an event to Calendar")
    }

    @ViewBuilder private var when: some View {
        HStack(spacing: 6) {
            Image(systemName: "calendar").font(.system(size: 11.5)).foregroundStyle(p.dim)
            if staticRendering {
                Text(draft.whenText(calendar: model.calendar)).font(.system(size: 13)).foregroundStyle(p.ink)
            } else {
                if draft.kind == .reminder {
                    Toggle("Date", isOn: $draft.hasDate).toggleStyle(.checkbox).font(.system(size: 12.5))
                }
                if draft.hasDate {
                    DatePicker("", selection: $draft.start, displayedComponents: draft.hasTime ? [.date, .hourAndMinute] : [.date])
                        .labelsHidden().fixedSize()
                    if draft.kind == .reminder {
                        if draft.hasTime {
                            if case .reminders = model.destination {
                                let timeText = QuickAddPrompt.formatter("HH:mm", model.calendar).string(from: draft.start)
                                Image(systemName: "bell.fill")
                                    .font(.system(size: 11))
                                    .foregroundStyle(p.today)
                                    .apHelp("Notifies at \(timeText) in Reminders")
                                    .accessibilityLabel(Text("Notifies at \(timeText) in Reminders"))
                            }
                            Toggle("At a time", isOn: $draft.hasTime)
                                .toggleStyle(.checkbox).font(.system(size: 12.5))
                                .apHelp("Off: due on the day, no alert")
                        } else {
                            Menu {
                                ForEach(QuickAddMoment.allCases, id: \.self) { m in
                                    let t = model.settings.time(for: m)
                                    Button("\(m.title) (\(t.text))") { model.setDraftTime(t) }
                                }
                                Divider()
                                Button("Custom time…") { model.setDraftTime(model.settings.morning) }
                            } label: {
                                HStack(spacing: 3) {
                                    Image(systemName: "bell").font(.system(size: 10.5))
                                    Text("Add alert").font(.system(size: 11.5, weight: .medium))
                                }
                                .foregroundStyle(p.dim)
                                .padding(.horizontal, 7).padding(.vertical, 2.5)
                                .background(Capsule().fill(p.card))
                                .overlay(Capsule().strokeBorder(p.line))
                            }
                            .menuStyle(.borderlessButton)
                            .fixedSize()
                            .apHelp("Add a time so Apple Reminders notifies you")
                        }
                    } else {
                        Toggle("Time", isOn: $draft.hasTime)
                            .toggleStyle(.checkbox).font(.system(size: 12.5))
                            .apHelp("Off: an all-day event")
                    }
                }
            }
        }
        .fixedSize()
    }

    private var duration: some View {
        Menu {
            ForEach(Self.durations, id: \.self) { m in Button(Self.durationText(m)) { draft.minutes = m } }
        } label: {
            Label(Self.durationText(draft.minutes), systemImage: "clock").font(.system(size: 12.5))
        }
        .menuStyle(.borderlessButton).fixedSize()
        .apHelp("How long it lasts")
    }

    static func durationText(_ m: Int) -> String {
        m < 60 ? "\(m) min" : m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min"
    }

    private var destinationMenu: some View {
        Menu {
            Section(draft.kind == .event ? "Calendar" : "List") {
                ForEach(Array(model.destinationChoices(for: draft.kind).enumerated()), id: \.offset) { _, d in
                    Toggle(d.title, isOn: Binding(get: { d.chosen }, set: { if $0 { model.destination = d.destination } }))
                }
            }
        } label: {
            Label(model.destinationTitle(model.destination), systemImage: draft.kind == .event ? "calendar.badge.plus" : "checklist")
                .font(.system(size: 12.5))
        }
        .menuStyle(.borderlessButton).fixedSize()
        .apHelp(draft.kind == .event ? "Which calendar it goes to; the default is in Settings → Brief & Agenda"
                : "Which Reminders list (or task app) it goes to; the default is in Settings → Brief & Agenda")
    }
}

// MARK: - Settings → Upcoming

struct QuickAddSettingsView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: QuickAddModel
    var tint: Color

    var body: some View {
        GuidedCard(tint: tint) {
            HStack(spacing: 8) {
                GuidedHeading("Where things go", tint: tint)
                InfoHover(text: "Quick add always shows a card to check first; you can pick another calendar or list there.")
                Spacer()
            }
            row("Events", width: 190) {
                picker(selection: model.settings.calendarID, options: [(nil, "Calendar's default")] + model.calendars.map { ($0.id, $0.title) }) {
                    model.setCalendar($0)
                }
            }
            row("Default alert for new events", width: 190) {
                Picker("Default alert for new events", selection: Binding(
                    get: { model.settings.defaultEventAlert },
                    set: { model.setDefaultEventAlert($0) }
                )) {
                    ForEach(EventAlertSetting.options(including: model.settings.defaultEventAlert), id: \.self) { option in
                        Text(option.title).tag(option)
                    }
                }
                .labelsHidden()
                .pickerStyle(.menu)
                .fixedSize()
            }
            .settingAnchor("brief.defaultEventAlert")
            .apHelp("Alert applied to new events from Quick Add, brain-dumps and screenshots. “Calendar's default” lets Calendar apply its own default alert.")
            row("Reminders", width: 190) {
                let options: [(QuickAddDestination, String)] = [(.reminders(nil), "Reminders' default list")]
                    + model.lists.map { (.reminders($0.id), $0.title) } + model.taskApps().map { (.task($0), $0.title) }
                Menu {
                    ForEach(Array(options.enumerated()), id: \.offset) { _, o in Button(o.1) { model.setReminderDestination(o.0) } }
                } label: {
                    Text(options.first { $0.0 == model.reminderDestination }?.1 ?? "Reminders' default list").font(.system(size: 13))
                }
                .menuStyle(.borderlessButton).fixedSize()
            }
            if model.taskApps().isEmpty {
                GuidedNote("Connect Things or Todoist in Settings → Accounts to send reminders there instead.")
            }
        }
        .task { model.loadDestinations(force: true) }
        GuidedCard(tint: tint) {
            HStack(spacing: 8) {
                GuidedHeading("Rough times", tint: tint)
                InfoHover(text: "When you say “Friday morning” or pick Morning, the reminder is set for this time.")
                Spacer()
            }
            ForEach(QuickAddMoment.allCases, id: \.self) { m in
                row(m.title) {
                    let current = model.settings.time(for: m)
                    Menu {
                        ForEach(Self.times(for: m), id: \.self) { t in Button(t.text) { model.setTime(t, for: m) } }
                    } label: {
                        Text(current.text).font(.system(size: 13, design: .monospaced))
                    }
                    .menuStyle(.borderlessButton).fixedSize()
                }
            }
        }
    }

    static func times(for m: QuickAddMoment) -> [ClockTime] {
        let hours: ClosedRange<Int> = switch m {
        case .morning: 6...11
        case .afternoon: 12...17
        case .evening: 17...22
        }
        return hours.flatMap { h in [0, 30].compactMap { ClockTime(hour: h, minute: $0) } }
    }

    private func row(_ title: String, width: CGFloat = 110, @ViewBuilder content: () -> some View) -> some View {
        HStack(spacing: 12) {
            Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(p.text).frame(width: width, alignment: .leading)
            content()
            Spacer(minLength: 0)
        }
    }

    private func picker(selection: String?, options: [(String?, String)], set: @escaping (String?) -> Void) -> some View {
        Menu {
            ForEach(Array(options.enumerated()), id: \.offset) { _, o in Button(o.1) { set(o.0) } }
        } label: {
            Text(options.first { $0.0 == selection }?.1 ?? options.first?.1 ?? "").font(.system(size: 13))
        }
        .menuStyle(.borderlessButton).fixedSize()
    }
}
