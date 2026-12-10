// The review sheet for events and reminders read from a screenshot or a brain-dump (0.1.2; shared 9 December 2026),
// and the Agenda bar's image intake (a quiet photo button, drop and ⌘V). The model is Upcoming/AgendaReviewModel.swift;
// nothing is added until Add is pressed, and Undo takes it back. The sheet hangs at the window's root
// (`agendaReviewSheet`), so a dump from any page's bar opens it over that page.

import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore
import CounterphaseMail
#if os(macOS)
import AppKit
#endif

struct AgendaReviewSheet: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: AgendaReviewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label(model.title, systemImage: model.source.isBrainDump ? "text.badge.plus" : "photo.badge.plus")
                    .font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                Spacer()
            }
            content
        }
        .padding(20)
        .frame(minWidth: 620, idealWidth: 680, minHeight: 240, idealHeight: 520)
        .background(p.background)
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .idle:
            EmptyView()
        case .reading:
            VStack(spacing: 10) {
                HStack(spacing: 8) {
                    WorkingDots(tint: p.today)
                    Text(model.readingLine).font(.system(size: 13)).foregroundStyle(p.dim)
                    WorkingPhraseLine()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            footer(primary: nil)
        case .failed(let why):
            Text(why).font(.system(size: 13)).foregroundStyle(p.text)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
                .multilineTextAlignment(.center)
            footer(primary: nil, closeTitle: "Done")
        case .added(let why):
            VStack(spacing: 10) {
                Text(why).font(.system(size: 13)).foregroundStyle(p.text).multilineTextAlignment(.center)
                if model.canUndo || model.undoing {
                    Button { Task { await model.undo() } } label: {
                        Label("Undo", systemImage: "arrow.uturn.backward")
                    }
                    .keyboardShortcut("z", modifiers: .command)
                    .disabled(!model.canUndo)
                    .help("Take back everything just added (⌘Z)")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
            footer(primary: nil, closeTitle: "Done")
        case .review:
            if let note = model.note {
                Label(note, systemImage: "info.circle").font(.system(size: 12)).foregroundStyle(p.dim)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !model.events.isEmpty { eventsSection }
                    if !model.reminders.isEmpty { remindersSection }
                }
            }
            footer(primary: model.addTitle)
        }
    }

    // MARK: Events

    private var eventsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Events").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                Spacer()
                Picker("Add to", selection: $model.eventDestination) {
                    Text(LocalCalendar.choice.title).tag(AgendaReviewModel.EventDestination.local)
                    ForEach(model.calendars) { c in Text(c.title).tag(AgendaReviewModel.EventDestination.calendar(c.id)) }
                }
                .pickerStyle(.menu).fixedSize()
                .help("Counterphase only keeps events in this app, never in iCloud, Google or Outlook. Other calendars are your own.")
                allToggle(on: model.selectedEvents == model.events.count) { model.setAllEvents($0) }
            }
            ForEach($model.events) { $row in
                EventReviewRow(row: $row, localOnly: model.eventDestination == .local)
            }
        }
    }

    // MARK: Reminders

    private var remindersSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Reminders").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                Spacer()
                if !model.lists.isEmpty {
                    Picker("List", selection: $model.reminderListID) {
                        ForEach(model.lists) { l in Text(l.title).tag(Optional(l.id)) }
                    }
                    .pickerStyle(.menu).fixedSize()
                }
                allToggle(on: model.selectedReminders == model.reminders.count) { model.setAllReminders($0) }
            }
            ForEach($model.reminders) { $row in
                ReminderReviewRow(row: $row, zone: model.timeZone, roughTimes: model.roughTimes, now: model.now)
            }
        }
    }

    private func allToggle(on: Bool, set: @escaping (Bool) -> Void) -> some View {
        Button(on ? "Untick all" : "Tick all") { set(!on) }
            .buttonStyle(.borderless).font(.system(size: 12)).foregroundStyle(p.dim)
    }

    // MARK: Footer

    private func footer(primary: String?, closeTitle: String = "Cancel") -> some View {
        HStack {
            if primary != nil {
                Text("Nothing is added until you press \(primary ?? "Add").")
                    .font(.system(size: 11.5)).foregroundStyle(p.faint)
            }
            Spacer()
            Button(closeTitle) { model.close() }.keyboardShortcut(.cancelAction)
            if let primary {
                Button(primary) { Task { await model.approve() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!model.canAdd)
            }
        }
    }
}

/// One detected event: tick, title, date, start–end, time zone, alert, the call pill and "Already on your calendar".
private struct EventReviewRow: View {
    @Environment(\.apPalette) private var p
    @Binding var row: AgendaReviewModel.EventRow
    var localOnly: Bool = false

    private var zone: TimeZone { TimeZone(identifier: row.event.timeZone) ?? .current }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Toggle("", isOn: $row.include).labelsHidden().toggleStyle(.checkbox)
                TextField("Title", text: $row.event.title).textFieldStyle(.plain).font(.system(size: 13, weight: .medium))
                if let platform = row.event.callPlatform {
                    Text(platform.short)
                        .font(.system(size: 10.5, weight: .medium)).foregroundStyle(p.agents)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Capsule().fill(p.agents.opacity(0.12)))
                        .fixedSize()
                        .help("\(platform.rawValue) call")
                }
            }
            HStack(spacing: 8) {
                DatePicker("", selection: dayBinding, displayedComponents: .date).labelsHidden().fixedSize()
                if row.event.allDay {
                    Text("All day").font(.system(size: 12)).foregroundStyle(p.dim)
                } else {
                    DatePicker("", selection: timeBinding(\.startTime), displayedComponents: .hourAndMinute).labelsHidden().fixedSize()
                    Text("–").foregroundStyle(p.faint)
                    DatePicker("", selection: timeBinding(\.endTime), displayedComponents: .hourAndMinute).labelsHidden().fixedSize()
                }
                Picker("", selection: $row.event.timeZone) {
                    ForEach(ReviewZones.choices(including: row.event.timeZone), id: \.self) { id in Text(ReviewZones.label(id)).tag(id) }
                }
                .labelsHidden().pickerStyle(.menu).fixedSize()
                .help("The time zone shown in the screenshot. Changing it keeps the clock times.")
                Spacer(minLength: 4)
                EventAlertMenu(alert: $row.alert, compact: true, localOnly: localOnly)
            }
            .environment(\.timeZone, zone)
            .padding(.leading, 24)
            if row.duplicate {
                Label("Already on your calendar", systemImage: "exclamationmark.circle")
                    .font(.system(size: 11.5)).foregroundStyle(p.mail)
                    .padding(.leading, 24)
            }
            if row.checkDate {
                Label("Check the date", systemImage: "calendar.badge.exclamationmark")
                    .font(.system(size: 11.5)).foregroundStyle(p.mail)
                    .padding(.leading, 24)
                    .help("This date is in the past or more than two years away. Tick the row once it is right.")
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(p.line))
        .opacity(row.include ? 1 : 0.55)
    }

    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    private var dayBinding: Binding<Date> {
        Binding(get: { row.event.interval()?.start ?? Date() }, set: { new in
            let c = calendar.dateComponents([.year, .month, .day], from: new)
            row.event.date = String(format: "%04d-%02d-%02d", c.year ?? 2026, c.month ?? 1, c.day ?? 1)
        })
    }

    private func timeBinding(_ key: WritableKeyPath<ExtractedEvent, String?>) -> Binding<Date> {
        Binding(get: {
            let span = row.event.interval()
            return (key == \ExtractedEvent.startTime ? span?.start : span?.end) ?? Date()
        }, set: { new in
            let c = calendar.dateComponents([.hour, .minute], from: new)
            row.event[keyPath: key] = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        })
    }
}

/// Quiet inline bell menu for picking a new event's alert (shared by `AgendaReviewSheet` and `QuickAddCard`).
struct EventAlertMenu: View {
    @Environment(\.apPalette) private var p
    @Binding var alert: EventAlertSetting
    var compact: Bool = true
    var localOnly: Bool = false

    var body: some View {
        Menu {
            ForEach(EventAlertSetting.options(including: alert), id: \.self) { option in
                Toggle(option.title, isOn: Binding(get: { alert == option }, set: { if $0 { alert = option } }))
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: alert.symbol)
                    .font(.system(size: compact ? 11 : 11.5))
                Text(compact ? alert.shortTitle : alert.title)
                    .font(.system(size: compact ? 11.5 : 12.5))
            }
            .foregroundStyle(alert == .calendarDefault || alert == .none ? p.dim : p.ink)
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help(localOnly ? "\(alert.helpText) (applies when added to Calendar)" : alert.helpText)
        .accessibilityLabel("Event alert: \(alert.title)")
    }
}

private struct ReminderReviewRow: View {
    @Environment(\.apPalette) private var p
    @Binding var row: AgendaReviewModel.ReminderRow
    var zone: TimeZone
    var roughTimes: QuickAddSettings
    var now: @MainActor () -> Date
    @State private var editingTime = false

    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    var body: some View {
        HStack(spacing: 8) {
            Toggle("", isOn: $row.include).labelsHidden().toggleStyle(.checkbox)
            TextField("Title", text: $row.reminder.title).textFieldStyle(.plain).font(.system(size: 13))
            if let due = row.reminder.due(zone: zone) {
                if let time = row.reminder.dueTime {
                    Button { editingTime = true } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "bell.fill").font(.system(size: 10.5)).foregroundStyle(p.today)
                            Text(due, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated).hour().minute())
                                .font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text)
                                .environment(\.timeZone, zone)
                        }
                        .padding(.horizontal, 7).padding(.vertical, 3)
                        .background(Capsule().fill(p.today.opacity(0.10)))
                    }
                    .buttonStyle(.plain)
                    .help("Notifies at \(time) in Reminders")
                    .accessibilityLabel("Due \(time), notifies in Reminders")
                } else {
                    Button { editingTime = true } label: {
                        Text(due, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated))
                            .font(.system(size: 12, design: .monospaced)).foregroundStyle(p.dim)
                            .environment(\.timeZone, zone)
                    }
                    .buttonStyle(.plain)
                    .help("Due on the day, no alert. Click to pick a time.")
                    Button { editingTime = true } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "bell").font(.system(size: 10.5))
                            Text("Add time").font(.system(size: 11, weight: .medium))
                        }
                        .foregroundStyle(p.dim)
                        .padding(.horizontal, 7).padding(.vertical, 2.5)
                        .background(Capsule().fill(p.card2))
                        .overlay(Capsule().strokeBorder(p.line))
                    }
                    .buttonStyle(.plain)
                    .help("Pick a time so Apple Reminders notifies you")
                    .accessibilityLabel("Add alert time")
                }
                Button { row.reminder.dueDate = nil; row.reminder.dueTime = nil } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).foregroundStyle(p.faint).help("No due date")
            } else {
                Button { editingTime = true } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "calendar.badge.plus").font(.system(size: 10.5))
                        Text("No date").font(.system(size: 11.5))
                    }
                    .foregroundStyle(p.faint)
                }
                .buttonStyle(.plain)
                .help("Add a due date and alert time")
            }
            if row.checkDate {
                Image(systemName: "calendar.badge.exclamationmark").foregroundStyle(p.mail)
                    .help("Check the date: it is in the past or more than two years away")
                    .accessibilityLabel("Check the date")
            }
        }
        .popover(isPresented: $editingTime, arrowEdge: .bottom) { reminderTimePopover }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(p.line))
        .opacity(row.include ? 1 : 0.55)
    }

    private var reminderTimePopover: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Due & alert").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
            HStack(spacing: 6) {
                ForEach(QuickAddMoment.allCases, id: \.self) { m in
                    let t = roughTimes.time(for: m)
                    let active = row.reminder.dueTime == t.text
                    Button {
                        ensureDate()
                        row.reminder.dueTime = t.text
                        editingTime = false
                    } label: {
                        VStack(spacing: 1) {
                            Text(m.title).font(.system(size: 10.5, weight: .medium))
                            Text(t.text).font(.system(size: 11, design: .monospaced))
                        }
                        .foregroundStyle(active ? p.ink : p.text)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                        .background(RoundedRectangle(cornerRadius: 6).fill(active ? p.today.opacity(0.18) : p.card))
                        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(active ? p.today.opacity(0.45) : p.line))
                    }
                    .buttonStyle(.plain)
                    .help("Set alert for \(t.text) (\(m.title.lowercased()))")
                }
            }
            HStack(spacing: 8) {
                Text("Date").font(.system(size: 12)).foregroundStyle(p.dim).frame(width: 42, alignment: .leading)
                DatePicker("", selection: dayBinding, displayedComponents: .date)
                    .labelsHidden().fixedSize()
                Spacer(minLength: 0)
            }
            .environment(\.timeZone, zone)
            HStack(spacing: 8) {
                Toggle("Time", isOn: hasTimeBinding)
                    .toggleStyle(.checkbox).font(.system(size: 12)).foregroundStyle(p.dim)
                if row.reminder.dueTime != nil {
                    DatePicker("", selection: timeBinding, displayedComponents: .hourAndMinute)
                        .labelsHidden().fixedSize()
                }
                Spacer(minLength: 0)
            }
            .environment(\.timeZone, zone)
            if let time = row.reminder.dueTime {
                Label("Notifies at \(time) in Reminders", systemImage: "bell.fill")
                    .font(.system(size: 11)).foregroundStyle(p.today)
            } else if row.reminder.dueDate != nil {
                Text("Due on the day, no alert in Reminders.")
                    .font(.system(size: 11)).foregroundStyle(p.dim)
            } else {
                Text("Pick a date or time above.")
                    .font(.system(size: 11)).foregroundStyle(p.dim)
            }
            HStack(spacing: 8) {
                if row.reminder.dueTime != nil {
                    Button("Clear time") { row.reminder.dueTime = nil }
                        .buttonStyle(.borderless).font(.system(size: 11.5)).foregroundStyle(p.dim)
                }
                if row.reminder.dueDate != nil {
                    Button("No date") {
                        row.reminder.dueDate = nil
                        row.reminder.dueTime = nil
                        editingTime = false
                    }
                    .buttonStyle(.borderless).font(.system(size: 11.5)).foregroundStyle(p.dim)
                }
                Spacer(minLength: 0)
                Button("Done") { editingTime = false }
                    .keyboardShortcut(.defaultAction)
                    .controlSize(.small)
            }
        }
        .padding(12)
        .frame(width: 256)
    }

    private func ensureDate() {
        guard row.reminder.dueDate == nil else { return }
        let c = calendar.dateComponents([.year, .month, .day], from: now())
        row.reminder.dueDate = String(format: "%04d-%02d-%02d", c.year ?? 2026, c.month ?? 1, c.day ?? 1)
    }

    private var dayBinding: Binding<Date> {
        Binding(get: { row.reminder.due(zone: zone) ?? now() }, set: { new in
            let c = calendar.dateComponents([.year, .month, .day], from: new)
            row.reminder.dueDate = String(format: "%04d-%02d-%02d", c.year ?? 2026, c.month ?? 1, c.day ?? 1)
        })
    }

    private var hasTimeBinding: Binding<Bool> {
        Binding(get: { row.reminder.dueTime != nil }, set: { on in
            if on {
                ensureDate()
                if row.reminder.dueTime == nil { row.reminder.dueTime = roughTimes.morning.text }
            } else {
                row.reminder.dueTime = nil
            }
        })
    }

    private var timeBinding: Binding<Date> {
        Binding(get: { row.reminder.due(zone: zone) ?? now() }, set: { new in
            ensureDate()
            let c = calendar.dateComponents([.hour, .minute], from: new)
            row.reminder.dueTime = String(format: "%02d:%02d", c.hour ?? 9, c.minute ?? 0)
        })
    }
}

/// The time zones the row offers: the one read, this Mac's, and a few common ones.
enum ReviewZones {
    static let common = ["UTC", "Europe/London", "Europe/Paris", "Europe/Zurich", "America/New_York", "America/Chicago",
                         "America/Los_Angeles", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"]

    static func choices(including id: String) -> [String] {
        var out: [String] = []
        for z in [id, TimeZone.current.identifier] + common where !out.contains(z) { out.append(z) }
        return out
    }

    static func label(_ id: String) -> String {
        guard let z = TimeZone(identifier: id) else { return id }
        let city = id.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? id
        return "\(city) (\(z.abbreviation() ?? id))"
    }
}

// MARK: - Intake: button, drop and paste

#if os(macOS)
enum ScreenshotIntake {
    static let dropTypes: [UTType] = [.image, .fileURL]

    /// Asks for an image file; read into memory, never copied.
    @MainActor static func pick(_ model: AgendaReviewModel) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.png, .jpeg, .heic, .tiff, .image]
        panel.allowsMultipleSelection = false
        panel.message = "Choose a screenshot of a calendar, an invitation or a to-do list."
        guard panel.runModal() == .OK, let url = panel.url, let data = try? Data(contentsOf: url) else { return }
        model.start(data)
    }

    /// The first image among dropped or pasted items.
    @MainActor static func take(_ providers: [NSItemProvider], into model: AgendaReviewModel) -> Bool {
        guard let provider = providers.first(where: {
            $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) || $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        }) else { return false }
        let deliver: @Sendable (Data?) -> Void = { data in
            guard let data else { return }
            Task { @MainActor in model.start(data) }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                guard let url, let type = UTType(filenameExtension: url.pathExtension), type.conforms(to: .image) else { return deliver(nil) }
                deliver(try? Data(contentsOf: url))
            }
        } else {
            _ = provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in deliver(data) }
        }
        return true
    }
}

/// The quiet photo button beside Agenda's bar.
struct ScreenshotButton: View {
    @Environment(\.apPalette) private var p
    var model: AgendaReviewModel

    var body: some View {
        Button { ScreenshotIntake.pick(model) } label: {
            Image(systemName: "photo.badge.plus")
                .font(.system(size: 13, weight: .regular))
                .foregroundStyle(p.dim)
                .frame(width: 28, height: 28)
                .background(Circle().fill(p.card))
                .overlay(Circle().strokeBorder(p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help("Add from a screenshot: pick, drop or paste (⌘V) an image of a calendar or a to-do list")
        .accessibilityLabel("Add from a screenshot")
    }
}

extension ScreenshotIntake {
    /// Reads an image from the system pasteboard (copied screenshot, PNG/JPEG/TIFF, or copied image file in Finder).
    /// Returns nil when the clipboard holds only plain text, so text fields keep normal ⌘V paste.
    @MainActor static func pasteboardImageData(_ pb: NSPasteboard = .general) -> Data? {
        if let png = pb.data(forType: .png), !png.isEmpty { return png }
        let jpegType = NSPasteboard.PasteboardType(UTType.jpeg.identifier)
        if let jpg = pb.data(forType: jpegType), !jpg.isEmpty { return jpg }
        if let tiff = pb.data(forType: .tiff), !tiff.isEmpty { return tiff }
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] {
            for url in urls {
                if let type = UTType(filenameExtension: url.pathExtension), type.conforms(to: .image),
                   let data = try? Data(contentsOf: url), !data.isEmpty {
                    return data
                }
            }
        }
        return nil
    }
}

private final class PasteWindowBox: @unchecked Sendable {
    weak var window: NSWindow?
}

/// Captures ⌘V image paste anywhere on Agenda without requiring the scroll view to hold keyboard focus.
/// Plain text paste is untouched so search/omnibar text fields keep normal paste.
private struct ScreenshotPasteMonitor: ViewModifier {
    var model: AgendaReviewModel
    @State private var monitor: Any?
    @State private var windowBox = PasteWindowBox()

    func body(content: Content) -> some View {
        content
            .background(WindowAccessor { windowBox.window = $0 })
            .onAppear { install() }
            .onDisappear { remove() }
    }

    private func install() {
        guard monitor == nil else { return }
        let box = windowBox
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [model] event in
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            guard flags == .command, event.charactersIgnoringModifiers?.lowercased() == "v" else { return event }
            guard let keyWindow = NSApp.keyWindow, event.window === keyWindow, keyWindow.attachedSheet == nil else { return event }
            if let host = box.window, host !== keyWindow { return event }
            guard !model.isPresented else { return event }
            guard let data = ScreenshotIntake.pasteboardImageData() else { return event }
            model.start(data)
            return nil
        }
    }

    private func remove() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }
}

private struct WindowAccessor: NSViewRepresentable {
    var onWindow: (NSWindow?) -> Void
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        DispatchQueue.main.async { onWindow(v.window) }
        return v
    }
    func updateNSView(_ nsView: NSView, context: Context) {
        DispatchQueue.main.async { onWindow(nsView.window) }
    }
}

extension View {
    /// Agenda takes an image dropped anywhere on it or pasted with ⌘V (a text field keeps its own paste). The review
    /// sheet itself hangs at the window's root (`agendaReviewSheet`).
    @ViewBuilder func screenshotIntake(_ model: AgendaReviewModel?) -> some View {
        if let model {
            self
                .onDrop(of: ScreenshotIntake.dropTypes, isTargeted: nil) { ScreenshotIntake.take($0, into: model) }
                .onPasteCommand(of: [.png, .jpeg, .tiff, .image, .fileURL]) { providers in _ = ScreenshotIntake.take(providers, into: model) }
                .modifier(ScreenshotPasteMonitor(model: model))
        } else {
            self
        }
    }

    /// The one review sheet for the window: a screenshot read on Agenda or a brain-dump from any page's bar.
    @ViewBuilder func agendaReviewSheet(_ model: AgendaReviewModel?) -> some View {
        if let model {
            sheet(isPresented: Binding(get: { model.isPresented }, set: { if !$0 { model.close() } })) {
                AgendaReviewSheet(model: model)
            }
        } else {
            self
        }
    }
}
#endif
