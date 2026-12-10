// Task apps on screen: the Add preview (⇧T; WorkingDots while the model writes, then title, due, project or list and
// note to edit, confirmed with ⌘↩), the Brief's compact Tasks section, the "Add to …" pill and menu item, and
// Settings → Task apps. Short titles; explanations on hover.

import SwiftUI
import AppKit
import CounterphaseCore

// MARK: - Environment

private struct TaskAppsKey: EnvironmentKey { static let defaultValue: TaskAppsModel? = nil }
extension EnvironmentValues {
    /// The shell's task apps, for the "Add to Todoist" pill and menu item. Nil: the verb is not shown.
    public var taskApps: TaskAppsModel? {
        get { self[TaskAppsKey.self] }
        set { self[TaskAppsKey.self] = newValue }
    }
}

/// "Add to Todoist" for an action row. Shows nothing until a task app is connected.
public struct TaskAddPill: View {
    @Environment(\.taskApps) private var tasks
    var subject: KnowledgeSubject
    var compact: Bool
    public init(_ subject: KnowledgeSubject, compact: Bool = false) { self.subject = subject; self.compact = compact }
    public var body: some View {
        if let tasks, let label = tasks.addLabel {
            PillButton(compact ? "Add task" : label, key: compact ? nil : "⇧T", compact: compact,
                       help: "A to-do from this item. You check the title, due day and project before it is added") {
                tasks.beginAdd(subject)
            }
            .fixedSize()
        }
    }
}

/// "Add to Todoist…" as a menu item (event tiles, context menus).
public struct TaskAddMenuItem: View {
    @Environment(\.taskApps) private var tasks
    var subject: KnowledgeSubject
    public init(_ subject: KnowledgeSubject) { self.subject = subject }
    public var body: some View {
        if let tasks, let label = tasks.addLabel { Button(label + "…") { tasks.beginAdd(subject) } }
    }
}

extension TaskAppsModel {
    /// A pill spec for rows built from `PillSpec`s (the Mail reader). Nil until a task app is connected.
    func addPill(_ subject: KnowledgeSubject) -> PillSpec? {
        addLabel.map { label in
            ActionCommand.addTask.spec(label, disabled: nil) { [weak self] in self?.beginAdd(subject) }
        }
    }
}

extension View {
    /// The Add preview as a sheet, and the model for the pills below.
    func taskAppsSheet(_ tasks: TaskAppsModel?) -> some View {
        self
            .environment(\.taskApps, tasks)
            .sheet(item: Binding(get: { tasks?.adding }, set: { if $0 == nil { tasks?.closeAdd() } })) { add in
                TaskAddSheet(model: add).counterphaseTheme()
            }
    }
}

// MARK: - The preview

public struct TaskAddSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: TaskAddModel

    public init(model: TaskAddModel) { self.model = model }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Image(systemName: "checklist").foregroundStyle(p.today)
                Text(model.app.addLabel).font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink).fixedSize()
                Text(model.subject.title).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            if model.apps.count > 1, !added { appChoice }
            if model.phase == .proposing { proposing } else { fields }
            outcome
            buttons
        }
        .padding(20)
        .frame(width: 520)
        .background(p.background)
    }

    private var added: Bool { if case .added = model.phase { true } else { false } }

    private var appChoice: some View {
        HStack(spacing: 6) {
            ForEach(model.apps) { app in
                let on = model.app == app
                Button { model.app = app } label: {
                    Text(app.title).font(APType.pill).lineLimit(1).fixedSize()
                        .foregroundStyle(on ? p.ink : p.text)
                        .padding(.horizontal, 11).padding(.vertical, 4)
                        .background(Capsule().fill(on ? p.today.opacity(0.18) : p.card2))
                        .overlay(Capsule().strokeBorder(on ? p.today.opacity(0.5) : p.line))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .disabled(model.phase == .adding)
    }

    private var proposing: some View {
        HStack(spacing: 10) {
            WorkingDots(tint: p.today)
            Text("Writing the task…").font(.system(size: 13)).foregroundStyle(p.dim)
            Spacer()
            QuietButton(title: "Use the title") { model.useTitle() }
                .help("Skip the model and start from the item's title")
        }
        .padding(.vertical, 18)
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: 10) {
            GuidedField(label: "Title", placeholder: "What to do", text: $model.title)
            HStack(alignment: .bottom, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Due").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                    HStack(spacing: 8) {
                        GuidedSwitch("Give the task a due day", on: $model.hasDue).help("Give the task a due day")
                        if model.hasDue {
                            if staticRendering {
                                Text(TaskDay(model.dueDate, calendar: model.calendar).iso).font(.system(size: 13)).foregroundStyle(p.ink)
                            } else {
                                DatePicker("", selection: $model.dueDate, displayedComponents: .date).labelsHidden().fixedSize()
                            }
                        } else {
                            Text("None").font(.system(size: 13)).foregroundStyle(p.faint)
                        }
                    }
                    .frame(height: 30)
                }
                destination
                Spacer(minLength: 0)
            }
            GuidedField(label: "Note", placeholder: "One line of context (optional)", text: $model.note)
            if let link = model.link {
                Label(link.scheme == "message" ? "Link back to the mail" : (link.host() ?? "Link"), systemImage: "link")
                    .font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                    .help("Added to the task's notes: \(link.absoluteString)")
            }
            if !model.modelNote.isEmpty {
                Text(model.modelNote).font(.system(size: 12)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
            }
        }
        .disabled(model.phase == .adding || added)
    }

    @ViewBuilder private var destination: some View {
        if model.app == .todoist {
            VStack(alignment: .leading, spacing: 4) {
                Text("Project").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                if staticRendering {
                    Text(model.projects.first { $0.id == model.projectID }?.name ?? "Inbox").font(.system(size: 13)).foregroundStyle(p.ink)
                        .frame(height: 30)
                } else {
                    Picker("", selection: $model.projectID) {
                        Text("Inbox").tag(String?.none)
                        ForEach(model.projects) { Text($0.name).tag(String?.some($0.id)) }
                    }
                    .labelsHidden().fixedSize().frame(height: 30)
                }
            }
        } else {
            GuidedField(label: "List", placeholder: "Inbox", text: $model.listName, width: 200)
                .help("A Things project or area, by name. Empty: Inbox")
        }
    }

    @ViewBuilder private var outcome: some View {
        switch model.phase {
        case .added(let line):
            Label(line, systemImage: "checkmark.circle.fill").font(.system(size: 13, weight: .medium)).foregroundStyle(p.today)
        case .failed(let why):
            Text(why).font(.system(size: 12.5)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
        case .adding:
            HStack(spacing: 8) { WorkingDots(tint: p.today); Text("Adding…").font(.system(size: 12.5)).foregroundStyle(p.dim) }
        default:
            Text("Nothing is added until you confirm.").font(.system(size: 12)).foregroundStyle(p.faint)
        }
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            Spacer()
            if added {
                if model.openURL != nil {
                    PillButton("Open in \(model.app.title)") { model.open() }.fixedSize()
                }
                PillButton("Done", key: "esc") { model.cancel() }.fixedSize().keyboardShortcut(.cancelAction)
            } else {
                PillButton("Cancel", key: "esc") { model.cancel() }.fixedSize().keyboardShortcut(.cancelAction)
                PillButton(model.confirmLabel, key: "⌘↩", primary: p.today) { model.confirm() }
                    .fixedSize()
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!model.canConfirm)
                    .opacity(model.canConfirm ? 1 : 0.5)
            }
        }
    }
}

// MARK: - Brief

/// Today's and overdue to-dos from the connected apps, as a compact list under Today.
struct BriefTasksSection: View {
    @Environment(\.apPalette) private var p
    var model: TaskAppsModel
    var calendar: Calendar
    static let rows = 6

    var body: some View {
        let today = model.today
        let apps = model.settings.readable
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(icon: .reminders, title: "Tasks",
                          subtitle: "Due today or overdue in \(apps.map(\.title).joined(separator: " and ")). Read when the Brief refreshes, at most every ten minutes.",
                          tint: p.today,
                          link: model.due.count > Self.rows ? "\(model.due.count - Self.rows) more" : apps.count == 1 ? apps[0].title : nil,
                          onLink: { model.openTask(nil) })
            VStack(spacing: 0) {
                ForEach(Array(model.due.prefix(Self.rows).enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 46) }
                    row(t, today: today, showApp: apps.count > 1)
                }
            }
            .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.line))
            if let note = model.dueNote ?? (model.status.isEmpty ? nil : model.status) {
                Text(note).font(.system(size: 12.5)).foregroundStyle(p.faint).padding(.leading, 4)
            }
        }
        .padding(.top, 30)
    }

    private func row(_ t: DueTask, today: TaskDay, showApp: Bool) -> some View {
        let overdue = t.isOverdue(today: today)
        let sub = [t.project, showApp ? t.app.title : ""].filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(spacing: 12) {
            TickButton { model.complete(t) }
                .help("Complete in \(t.app.title)")
                .disabled(model.completing.contains(t.id))
            VStack(alignment: .leading, spacing: 2) {
                Text(t.title).font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                if !sub.isEmpty { Text(sub).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            WhenPill(text: t.whenText(today: today, calendar: calendar), foreground: overdue ? p.overdue : p.today,
                     background: (overdue ? p.overdue : p.today).opacity(0.14))
            PillButton("Open", compact: true, help: "Show it in \(t.app.title)") { model.openTask(t) }.fixedSize()
        }
        .padding(.vertical, 9).padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(overdue ? "Overdue" : "Due today"): \(t.title)"))
    }
}

// MARK: - Settings → Task apps

struct TaskAppsPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    var embedded = false

    var body: some View {
        if !embedded {
            GuidedTitle(symbol: "checklist", title: "Task apps",
                        subtitle: "Send items to Todoist or Things as to-dos (⇧T), and see what is due today in the Brief.", tint: tint)
        }
        if let tasks = model.services.taskApps {
            TaskAppsSettings(model: tasks, tint: tint)
                .onAppear { model.attachNotices(tasks) }
        } else {
            GuidedNote("Task apps are not available in this window.")
        }
    }
}

extension SettingsModel {
    /// Task apps' lines ("Todoist disconnected.") show in this window's notice bar.
    func attachNotices(_ tasks: TaskAppsModel) { tasks.notice = { [weak self] line in self?.notice = line } }
}

struct TaskAppsSettings: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: TaskAppsModel
    var tint: Color

    var body: some View {
        todoist
        things
        if model.settings.connected.count > 0 { general }
    }

    // MARK: Todoist

    private var todoist: some View {
        GuidedCard(tint: tint) {
            HStack(spacing: 8) {
                GuidedHeading("Todoist", tint: tint)
                InfoHover(text: "Uses Todoist's API at api.todoist.com with your personal token. Only the task you confirm is sent; today's and overdue tasks are read when the Brief refreshes.")
                Spacer()
                if model.settings.todoist { StatusPill(text: "Connected", color: p.today).fixedSize() }
            }
            if model.settings.todoist {
                statusLine(.todoist)
                HStack(spacing: 6) {
                    PillButton(model.testing.contains(.todoist) ? "Testing…" : "Test", compact: true) { model.test(.todoist) }
                        .help("Checks the token and counts your projects")
                    PillButton("Disconnect", compact: true) { model.disconnect(.todoist) }
                        .help("Deletes the token from the Keychain")
                    Spacer()
                }
            } else {
                GuidedNote("Paste your API token from Todoist → Settings → Integrations → Developer.")
                HStack(spacing: 8) {
                    GuidedField(label: nil, placeholder: "API token", text: $model.tokenField, secure: true, width: 300)
                    PillButton("Connect", primary: tint, compact: true) { model.saveTodoistToken() }
                        .help("Saves the token in the Keychain for api.todoist.com only, then tests it")
                    Spacer()
                }
                if let problem = model.problems[.todoist] { GuidedNote(problem, color: p.overdue) }
            }
        }
    }

    // MARK: Things

    private var things: some View {
        GuidedCard(tint: tint) {
            HStack(spacing: 8) {
                GuidedHeading("Things", tint: tint)
                InfoHover(text: "Things has no web API. Add opens a things:/// link in the background (Things asks once to enable links). Reading Today and completing to-dos use AppleScript, which macOS asks you to allow.")
                Spacer()
                if model.settings.things { StatusPill(text: "Connected", color: p.today).fixedSize() }
            }
            if model.settings.things {
                HStack(spacing: 10) {
                    GuidedSwitch("Read Today for the Brief", on: Binding(get: { model.settings.thingsReadsToday }, set: { model.setThingsReadsToday($0) }))
                    Text("Read Today for the Brief").font(.system(size: 13.5)).foregroundStyle(p.ink)
                    InfoHover(text: "macOS asks once whether Counterphase may control Things. Things is never opened for this: when it is closed, the Brief keeps its last list.")
                    Spacer()
                }
                if model.settings.thingsReadsToday { statusLine(.things) }
                else if let problem = model.problems[.things] { GuidedNote(problem, color: p.overdue) }
                HStack(spacing: 6) {
                    if model.settings.thingsReadsToday {
                        PillButton(model.testing.contains(.things) ? "Testing…" : "Test", compact: true) { model.test(.things) }
                            .help("Counts today's to-dos. May open Things.")
                    }
                    PillButton("Disconnect", compact: true) { model.disconnect(.things) }
                    Spacer()
                }
            } else {
                GuidedNote(model.hasThings ? "Things 3 is on this Mac." : "Things 3 is not installed on this Mac.")
                HStack {
                    PillButton("Connect", primary: tint, compact: true) { model.connectThings() }
                        .help("Lets Add send to-dos to Things")
                    Spacer()
                }
                if let problem = model.problems[.things] { GuidedNote(problem, color: p.overdue) }
            }
        }
    }

    // MARK: General

    private var general: some View {
        GuidedCard {
            HStack(spacing: 10) {
                GuidedSwitch("Due tasks in the Brief", on: Binding(get: { model.settings.showInBrief }, set: { model.setShowInBrief($0) }))
                Text("Due tasks in the Brief").font(.system(size: 13.5)).foregroundStyle(p.ink)
                InfoHover(text: "Today's and overdue to-dos, with Complete and Open. Read when the Brief refreshes, at most every ten minutes; Sync Now reads at once.")
                Spacer()
            }
            if model.settings.connected.count > 1 {
                HStack(spacing: 8) {
                    Text("Add sends to").font(.system(size: 13.5)).foregroundStyle(p.ink)
                    ForEach(model.settings.connected) { app in
                        let on = model.settings.preferred == app
                        PillButton(app.title, primary: on ? tint : nil, compact: true) { model.setSendTo(app) }
                    }
                    Spacer()
                }
                .help("The preview can still switch to the other app")
            }
        }
    }

    @ViewBuilder private func statusLine(_ kind: TaskAppKind) -> some View {
        if let problem = model.problems[kind] {
            GuidedNote(problem, color: p.overdue)
        } else if let line = model.settings.tested[kind.rawValue] {
            GuidedNote(line)
        }
    }
}
