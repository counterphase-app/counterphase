// The side panel (owner's decision, 3 December 2026): one calm, scrollable column of collapsible sections, each
// switchable in the panel's ⋯ menu and Settings → Appearance. Needs a hand shows only when something is broken (coral
// for needs you, amber for degraded); Tracking is the parcels as before; Spending, Someday and Quick note follow, then
// Focus timer, Sound and Bonsai (moved here from the Brief the same day; Side/FocusSections.swift, BonsaiSection.swift). When
// all is well the foot says "Everything's connected", which unfolds to a read-only list with a dot each.
// Same width and toggle as Tracking had (`]`, the title-strip button); the panel never opens itself.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

struct ExtrasPanel: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var shell: ShellModel

    private var extras: ExtrasModel { shell.extras }
    private var tracking: TrackingModel { shell.tracking }

    var body: some View {
        let report = extras.report
        VStack(alignment: .leading, spacing: 0) {
            header
            if staticRendering {
                content(report)       // snapshots cannot draw a scroll view's content
                Spacer(minLength: 0)
            } else {
                ScrollViewReader { proxy in
                    ScrollView(.vertical) { content(report) }.scrollIndicators(.never)
                        .onChange(of: extras.scrollTarget) { _, target in
                            guard let target else { return }
                            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(target, anchor: .top) }
                            extras.scrollTarget = nil
                        }
                        .onChange(of: extras.catalogueOpen) { _, open in
                            if open { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(AddSectionRow.anchor, anchor: .bottom) } }
                        }
                }
            }
            if let hidden = extras.hiddenNotice {
                TrackingUndoBar(undo: TrackingUndo(label: "\(hidden.title) hidden", key: "extras.hide." + hidden.rawValue),
                                action: { withAnimation(.snappy(duration: 0.2)) { extras.undoHide() } }, close: { extras.dismissHideNotice() })
                    .padding(.horizontal, 14).padding(.bottom, 12)
                    .task(id: hidden) {
                        guard !staticRendering else { return }
                        try? await Task.sleep(for: .seconds(8))
                        if extras.hiddenNotice == hidden { extras.dismissHideNotice() }
                    }
            }
            if let undo = tracking.undo {
                TrackingUndoBar(undo: undo, action: { tracking.undoLast() }, close: { tracking.dismissUndo() })
                    .padding(.horizontal, 14).padding(.bottom, 12)
                    .task(id: undo.label + undo.key) {
                        guard !staticRendering else { return }
                        try? await Task.sleep(for: .seconds(8))
                        if tracking.undo == undo { tracking.dismissUndo() }
                    }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(p.background)
    }

    @ViewBuilder private func content(_ report: HealthReport) -> some View {
        // A plain stack for the sections (a lazy one gave an empty section a gap of its own); the long lists inside
        // them (orders, Someday, notes) are the lazy ones.
        VStack(alignment: .leading, spacing: 18) {
            // In the reader's order: drag a header, or right-click it to move it (also Settings → Appearance).
            ForEach(extras.ordered.filter(extras.shows)) { section in
                switch section {
                case .needsAHand:
                    if !report.issues.isEmpty || report.offline { NeedsAHandSection(extras: extras, report: report) }
                case .clocks, .weather, .markets, .countdowns, .trips:
                    GlanceSection(shell: shell, section: section).id(section)
                case .calendar: MiniCalendarSection(extras: extras).id(section)
                case .tracking: TrackingSection(shell: shell)
                case .spending: SpendingSection(extras: extras, openMail: { shell.openMail(id: $0) })
                case .stats: StatsSection(shell: shell).id(section)
                case .someday: SomedaySection(extras: extras, reminders: shell.reminders)
                case .notes: NotesSection(extras: extras)
                case .focusTimer: FocusTimerSection(extras: extras, tools: shell.focusTools)
                case .sound: SoundSection(extras: extras, session: shell.ambient)
                case .bonsai: BonsaiSection(extras: extras, bonsai: shell.bonsai, weather: shell.brief.settings.weather)
                }
            }
            if extras.shows(.needsAHand) { ConnectionsLine(extras: extras, report: report, perform: { extras.perform($0) }) }
            AddSectionRow(shell: shell).id(AddSectionRow.anchor)
        }
        .padding(.horizontal, 14).padding(.bottom, 18).padding(.top, 2)
        .environment(\.extrasOrder, extras)
        .environment(\.extrasSettings, { [weak shell] in shell?.openSettings?(.appearance) })
    }

    private var header: some View {
        HStack(spacing: 9) {
            Image(systemName: "square.stack.3d.up.fill").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.voice)
                .frame(width: 22, height: 22)
                .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(p.voice.opacity(0.15)))
            Text("Extras").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                .apHelp("Little extras beside your work, on every tab: what needs a hand, parcels, spending, someday reminders, quick notes, a focus timer, a calming sound and a bonsai. Each section folds, and ⋯ adds or hides one.")
            Spacer(minLength: 0)
            ExtrasMenu(extras: extras, openSettings: { shell.openSettings?(.appearance) })
        }
        .padding(EdgeInsets(top: 14, leading: 18, bottom: 10, trailing: 12))
    }
}

/// ⋯: two commands (4 December 2026): Add a section… and Side panel settings…. A section is hidden from its own title.
struct ExtrasMenu: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var extras: ExtrasModel
    var openSettings: () -> Void

    var body: some View {
        Group {
            if staticRendering {
                label
            } else {
                Menu {
                    Button("Add a section…") { extras.catalogueOpen = true }
                    Button("Side panel settings…", action: openSettings)
                } label: { label }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            }
        }
        .frame(width: 24, height: 22)
        .apHelp("Add a section, or open the side panel's settings. To hide or move a section, use the ⋯ on its title.")
        .accessibilityLabel(Text("Side panel"))
    }

    private var label: some View {
        Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim).frame(width: 24, height: 22)
    }
}

/// A section's title row: it folds the section. Hover says what the section holds.
extension EnvironmentValues {
    /// The panel's model, so a section header can move its section (drag, or right-click). Nil in snapshots and tests.
    @Entry var extrasOrder: ExtrasModel? = nil
    /// A section title's "Settings…": Settings → Appearance → Side panel.
    @Entry var extrasSettings: (@MainActor @Sendable () -> Void)? = nil
}

struct ExtrasSectionHeader<Accessory: View>: View {
    @Environment(\.apPalette) private var p
    @Environment(\.extrasOrder) private var order
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    @State private var dropTarget = false
    var section: ExtrasSection
    var count: Int?
    var tint: Color
    var folded: Bool
    var toggle: () -> Void
    /// The section's own "Add…" (a glance section's "+"), offered in its ⋯ menu too.
    var add: (() -> Void)? = nil
    @ViewBuilder var accessory: () -> Accessory
    @State private var rowHover = false

    var body: some View {
        HStack(spacing: 6) {
            Button(action: toggle) {
                HStack(spacing: 7) {
                    Image(systemName: section.symbol).font(.system(size: 10, weight: .semibold)).foregroundStyle(tint)
                        .frame(width: 18, height: 18)
                        .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(tint.opacity(0.14)))
                    Text(section.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.text).lineLimit(1)
                    if let source = section.source {
                        Text(source).font(.system(size: 11)).foregroundStyle(p.faint).lineLimit(1)
                    }
                    if let count, count > 0 {
                        Text("\(count)").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint)
                    }
                    Image(systemName: folded ? "chevron.right" : "chevron.down")
                        .font(.system(size: 8.5, weight: .bold)).foregroundStyle(hover ? p.dim : p.faint)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hover = $0 }
            .apHelp((folded ? "Show " : "Fold ") + section.title + ". " + section.help)
            .accessibilityLabel(Text(section.title + (folded ? ", folded" : "")))
            accessory()
            if let order, !staticRendering {
                SectionTitleMenu(section: section, order: order, add: add)
                    .opacity(rowHover ? 1 : 0)
            }
        }
        .onHover { rowHover = $0 }
        .padding(.leading, 2)
        .overlay(alignment: .top) {
            if dropTarget { Capsule().fill(p.voice).frame(height: 2).offset(y: -6) }
        }
        .modifier(ExtrasReorder(section: section, order: staticRendering ? nil : order, dropTarget: $dropTarget))
    }
}

/// Moving a section: drag its header onto another header (it lands above it), or right-click for Move to top/up/down/bottom.
private struct ExtrasReorder: ViewModifier {
    var section: ExtrasSection
    var order: ExtrasModel?
    @Binding var dropTarget: Bool

    func body(content: Content) -> some View {
        if let order {
            content
                .draggable(section.rawValue)
                .dropDestination(for: String.self) { names, _ in
                    guard let s = names.first.flatMap(ExtrasSection.init(rawValue:)) else { return false }
                    withAnimation(.snappy(duration: 0.2)) { order.move(s, before: section) }
                    return true
                } isTargeted: { dropTarget = $0 }
                .contextMenu {
                    Button("Move to top") { withAnimation(.snappy(duration: 0.2)) { order.move(section, .top) } }
                        .disabled(!order.canMove(section, .top))
                    Button("Move up") { withAnimation(.snappy(duration: 0.2)) { order.move(section, .up) } }
                        .disabled(!order.canMove(section, .up))
                    Button("Move down") { withAnimation(.snappy(duration: 0.2)) { order.move(section, .down) } }
                        .disabled(!order.canMove(section, .down))
                    Button("Move to bottom") { withAnimation(.snappy(duration: 0.2)) { order.move(section, .bottom) } }
                        .disabled(!order.canMove(section, .bottom))
                    Divider()
                    Button("Hide \(section.title)") { withAnimation(.snappy(duration: 0.2)) { order.hide(section) } }
                }
        } else {
            content
        }
    }
}

/// A section title's ⋯ (shown while the pointer is on the title): Add…, Settings…, Move up, Move down, Hide. Hide keeps
/// the section's items and settings; one line with Undo follows, and "Add a section…" brings it back as it was.
struct SectionTitleMenu: View {
    @Environment(\.apPalette) private var p
    @Environment(\.extrasSettings) private var settings
    var section: ExtrasSection
    var order: ExtrasModel
    var add: (() -> Void)?

    var body: some View {
        Menu {
            if let add { Button("Add…", action: add) }
            if let settings { Button("Settings…") { settings() } }
            Divider()
            Button("Move up") { withAnimation(.snappy(duration: 0.2)) { order.move(section, .up) } }
                .disabled(!order.canMove(section, .up))
            Button("Move down") { withAnimation(.snappy(duration: 0.2)) { order.move(section, .down) } }
                .disabled(!order.canMove(section, .down))
            Divider()
            Button("Hide") { withAnimation(.snappy(duration: 0.2)) { order.hide(section) } }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint).frame(width: 22, height: 20)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .apHelp("\(section.title): add, settings, move or hide")
        .accessibilityLabel(Text("\(section.title) options"))
    }
}

extension ExtrasSectionHeader where Accessory == EmptyView {
    init(section: ExtrasSection, count: Int?, tint: Color, folded: Bool, toggle: @escaping () -> Void) {
        self.init(section: section, count: count, tint: tint, folded: folded, toggle: toggle) { EmptyView() }
    }
}

/// A fix as a pill that never wraps.
struct FixPill: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: HealthAction
    var tint: Color
    var primary: Bool
    var run: () -> Void

    var body: some View {
        Button(action: run) {
            Text(action.label).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(primary ? tint : p.text)
                .lineLimit(1).fixedSize()
                .padding(.horizontal, 10).frame(height: 24)
                .background(Capsule().fill(primary ? tint.opacity(hover ? 0.22 : 0.14) : (hover ? p.card2 : p.card)))
                .overlay(Capsule().strokeBorder(primary ? tint.opacity(0.35) : p.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(action.help)
    }
}

// MARK: - Needs a hand

struct NeedsAHandSection: View {
    @Environment(\.apPalette) private var p
    var extras: ExtrasModel
    var report: HealthReport

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .needsAHand, count: report.issues.count, tint: report.needsHand ? p.overdue : p.mail,
                                folded: extras.isFolded(.needsAHand)) { extras.toggleFold(.needsAHand) }
            if !extras.isFolded(.needsAHand) {
                if report.offline {
                    HStack(spacing: 7) {
                        Image(systemName: "wifi.slash").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.dim)
                        Text("Offline. Everything picks up when you're back.").font(.system(size: 12)).foregroundStyle(p.dim)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, 4)
                    .apHelp("This Mac has no network. Mail, feeds and the assistant try again by themselves; nothing needs doing.")
                }
                ForEach(report.issues) { issue in
                    HealthCard(issue: issue, perform: { extras.perform($0) })
                }
            }
        }
    }
}

struct HealthCard: View {
    @Environment(\.apPalette) private var p
    var issue: HealthIssue
    var perform: (HealthFix) -> Void

    private var tint: Color { issue.kind == .needsYou ? p.overdue : p.mail }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: issue.symbol).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(tint).frame(width: 16)
                Text(issue.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            Text(issue.why).font(.system(size: 12)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 24)
            FlowRow(spacing: 6) {
                ForEach(Array(issue.actions.enumerated()), id: \.offset) { i, a in
                    FixPill(action: a, tint: tint, primary: i == 0) { perform(a.fix) }
                }
            }
            .padding(.leading, 24).padding(.top, 2)
        }
        .padding(EdgeInsets(top: 10, leading: 10, bottom: 10, trailing: 10))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(tint.opacity(p.isDark ? 0.07 : 0.05)).allowsHitTesting(false))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: APRadius.group, bottomLeadingRadius: APRadius.group, style: .continuous)
                .fill(tint).frame(width: 3)
                .allowsHitTesting(false)
        }
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(tint.opacity(0.3)).allowsHitTesting(false))
        .help(issue.evidence.isEmpty ? issue.why : issue.evidence)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text((issue.kind == .needsYou ? "Needs you: " : "Still working: ") + issue.title))
    }
}

/// "Everything's connected" at the foot; unfolds to one read-only row per kind of connection, each opening its pane.
struct ConnectionsLine: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var extras: ExtrasModel
    var report: HealthReport
    var perform: (HealthFix) -> Void

    var body: some View {
        if !report.connections.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Button { extras.connectionsOpen.toggle() } label: {
                    HStack(spacing: 7) {
                        Image(systemName: report.issues.isEmpty ? "checkmark.circle.fill" : "circle.dashed")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(report.issues.isEmpty ? TrackingLayout.delivered : p.faint)
                        Text(title).font(.system(size: 12)).foregroundStyle(hover ? p.text : p.dim).lineLimit(1)
                        Image(systemName: extras.connectionsOpen ? "chevron.down" : "chevron.right")
                            .font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.faint)
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { hover = $0 }
                .apHelp(extras.connectionsOpen ? "Fold the list" : "What Counterphase is connected to, read from what it already checks. Nothing is tested to draw this.")
                if extras.connectionsOpen {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(report.connections) { c in ConnectionRow(row: c) { perform(.settings(c.pane)) } }
                    }
                    .padding(.leading, 4)
                }
            }
            .padding(.leading, 2).padding(.top, 2)
        }
    }

    private var title: String {
        if report.offline { return "Offline · connections" }
        return report.issues.isEmpty ? "Everything's connected" : "Everything else is connected"
    }
}

struct ConnectionRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var row: HealthConnection
    var open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                Circle().fill(colour).frame(width: 6, height: 6)
                Text(row.name).font(.system(size: 12, weight: .medium)).foregroundStyle(p.text).frame(width: 74, alignment: .leading)
                    .lineLimit(1)
                Text(row.detail).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 6).frame(height: 24)
            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(hover ? p.card2 : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(row.help + ". Opens its Settings pane.")
        .accessibilityLabel(Text("\(row.name): \(row.detail)"))
    }

    private var colour: Color {
        switch row.state {
        case .ok: TrackingLayout.delivered
        case .waiting: p.faint
        case .attention: p.overdue
        }
    }
}

// MARK: - Tracking

struct TrackingSection: View {
    @Environment(\.apPalette) private var p
    var shell: ShellModel

    var body: some View {
        let model = shell.tracking
        let extras = shell.extras
        // The cards are projected once per draw (they were projected three times: count, empty, groups).
        let groups = model.groups
        let active = groups.reduce(0) { $0 + $1.cards.filter { !$0.delivered }.count }
        VStack(alignment: .leading, spacing: 10) {
            ExtrasSectionHeader(section: .tracking, count: active, tint: p.today, folded: extras.isFolded(.tracking)) {
                extras.toggleFold(.tracking)
            }
            if !extras.isFolded(.tracking) {
                if groups.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "shippingbox").font(.system(size: 11, weight: .medium)).foregroundStyle(p.today)
                        Text("Nothing on the way. Parcels from your mail show up here.").font(.system(size: 12)).foregroundStyle(p.dim)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, 4)
                    if model.checking > 0 { CheckingLine(count: model.checking) }
                } else {
                    ForEach(groups, id: \.group) { g in
                        TrackingGroupView(model: model, group: g.group, cards: g.cards)
                    }
                    if model.checking > 0 { CheckingLine(count: model.checking) }
                }
            }
        }
    }
}

// MARK: - Spending

struct SpendingSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var extras: ExtrasModel
    var openMail: (Int64) -> Void

    private var tint: Color { ChipHue.blue.color(p) }

    var body: some View {
        let totals = extras.spending
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .spending, count: nil, tint: tint, folded: extras.isFolded(.spending)) { extras.toggleFold(.spending) }
            if !extras.isFolded(.spending) {
                VStack(spacing: 0) {
                    row("This week", totals.week, .week)
                    Rectangle().fill(p.line).frame(height: 1).padding(.horizontal, 10)
                    row("This month", totals.month, .month)
                }
                .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.line))
                if let open = extras.spendingOpen {
                    let period = open == .week ? totals.week : totals.month
                    MaybeLazyVStack(lazy: !staticRendering, spacing: 2) {
                        ForEach(period.orders) { o in OrderRow(order: o) { openMail(o.msgId) } }
                    }
                }
                Text("An estimate from your order mail, read on this Mac.")
                    .font(.system(size: 11)).foregroundStyle(p.faint).padding(.leading, 4)
                    .fixedSize(horizontal: false, vertical: true)
                    .apHelp("Amounts are read from order confirmations and receipts in your mail. One amount per order; refunds and returns are left out; currencies are never converted. Mail without a stated total is not counted.")
            }
        }
    }

    private func row(_ title: String, _ period: SpendingPeriod, _ kind: ExtrasModel.SpendingKind) -> some View {
        let open = extras.spendingOpen == kind
        return Button { if !period.isEmpty { extras.toggleSpending(kind) } } label: {
            HStack(spacing: 8) {
                Text(title).font(.system(size: 12.5)).foregroundStyle(p.text)
                Spacer(minLength: 6)
                Text(period.isEmpty ? "Nothing yet" : period.text).font(.system(size: 13, weight: .semibold).monospacedDigit())
                    .foregroundStyle(period.isEmpty ? p.faint : p.ink).lineLimit(1).truncationMode(.head)
                if !period.isEmpty {
                    Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.faint)
                }
            }
            .padding(.horizontal, 12).frame(height: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp(period.isEmpty ? "No orders with an amount \(title.lowercased())"
                : "\(period.orders.count) \(period.orders.count == 1 ? "order" : "orders") \(title.lowercased()). " + (open ? "Hide them" : "Show them"))
    }
}

struct OrderRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var order: SpendingOrder
    var open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(order.merchant).font(.system(size: 12, weight: .medium)).foregroundStyle(p.text).lineLimit(1)
                    Text(Self.day(order.ts)).font(.system(size: 11)).foregroundStyle(p.faint).lineLimit(1)
                }
                Spacer(minLength: 6)
                Text(order.amount.text).font(.system(size: 12, weight: .semibold).monospacedDigit()).foregroundStyle(p.ink).lineLimit(1)
            }
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hover ? p.card2 : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp("Open the mail: \(order.subject)")
    }

    static func day(_ ts: Timestamp) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "EEE d MMM"
        return f.string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }
}

// MARK: - Someday

struct SomedaySection: View {
    @Environment(\.apPalette) private var p
    var extras: ExtrasModel
    var reminders: RemindersViewModel

    var body: some View {
        let items = reminders.someday
        let groups = extras.somedayGroups(items)
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .someday, count: items.count, tint: p.today, folded: extras.isFolded(.someday)) { extras.toggleFold(.someday) }
            if !extras.isFolded(.someday) {
                switch reminders.phase {
                case .denied:
                    note("Reminders is closed to Counterphase.", help: RemindersViewModel.deniedText)
                case .loading:
                    note("Reading Reminders…", help: "Reminders is being read on this Mac")
                case .failed(let why):
                    note(why, help: why)
                case .ready:
                    if groups.isEmpty {
                        note("Nothing waiting for a someday.", help: "Reminders with no date and no alert show here")
                    } else {
                        ForEach(groups) { g in SomedayList(extras: extras, reminders: reminders, group: g) }
                    }
                }
            }
        }
    }

    private func note(_ text: String, help: String) -> some View {
        Text(text).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 4).apHelp(help)
    }
}

struct SomedayList: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    var extras: ExtrasModel
    var reminders: RemindersViewModel
    var group: SomedayGroup

    var body: some View {
        let folded = extras.isListFolded(group.list)
        VStack(alignment: .leading, spacing: 2) {
            Button { extras.toggleList(group.list) } label: {
                HStack(spacing: 6) {
                    Image(systemName: folded ? "chevron.right" : "chevron.down").font(.system(size: 8, weight: .bold)).foregroundStyle(p.faint)
                        .frame(width: 10)
                    Text(group.list).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(hover ? p.text : p.dim).lineLimit(1)
                    Text("\(group.items.count)").font(.system(size: 11)).foregroundStyle(p.faint)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 4).frame(height: 20)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hover = $0 }
            .apHelp((folded ? "Show" : "Fold") + " the \(group.list) list")
            if !folded, !group.items.isEmpty {
                MaybeLazyVStack(lazy: !staticRendering, spacing: 2) {
                    ForEach(group.items) { item in SomedayRow(extras: extras, reminders: reminders, item: item) }
                }
            }
        }
    }
}

struct SomedayRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    @State private var picking = false
    @State private var day = Date()
    var extras: ExtrasModel
    var reminders: RemindersViewModel
    var item: ReminderItem

    var body: some View {
        HStack(spacing: 8) {
            Button { reminders.complete(item) } label: {
                Image(systemName: "circle").font(.system(size: 13, weight: .regular)).foregroundStyle(hover ? p.today : p.faint)
                    .frame(width: 18, height: 18).contentShape(Circle())
            }
            .buttonStyle(.plain)
            .apHelp("Complete it in Reminders")
            Text(item.title).font(.system(size: 12.5)).foregroundStyle(p.ink).lineLimit(2).truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
                .help(item.note.isEmpty ? item.title : item.title + "\n" + item.note)
            if hover || picking { dayMenu }
        }
        .padding(.horizontal, 6).padding(.vertical, 3)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hover ? p.card2 : .clear))
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .contextMenu { choices; Button("Open in Reminders") { reminders.openInReminders(item) } }
        .popover(isPresented: $picking, arrowEdge: .leading) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Give “\(item.title)” a day").font(.system(size: 12.5, weight: .semibold))
                DatePicker("", selection: $day, in: extras.calendar.startOfDay(for: extras.now())..., displayedComponents: .date)
                    .datePickerStyle(.graphical).labelsHidden()
                HStack {
                    Spacer()
                    Button("Cancel") { picking = false }
                    Button("Give it this day") { reminders.giveDay(item, day: day); picking = false }.keyboardShortcut(.defaultAction)
                }
            }
            .padding(14)
        }
    }

    @ViewBuilder private var choices: some View {
        ForEach(Array(extras.dayChoices().enumerated()), id: \.offset) { _, c in
            Button(c.label) { reminders.giveDay(item, day: c.day) }
        }
        Button("Choose a day…") { day = extras.now(); picking = true }
    }

    @ViewBuilder private var dayMenu: some View {
        if staticRendering {
            dayLabel
        } else {
            Menu { choices } label: { dayLabel }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .apHelp("Give it a day: it moves to Agenda")
        }
    }

    private var dayLabel: some View {
        Image(systemName: "calendar.badge.plus").font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
            .frame(width: 22, height: 20)
    }
}

// MARK: - Quick note

struct NotesSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @FocusState private var fieldFocused: Bool
    @Bindable var extras: ExtrasModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .notes, count: extras.notes.count, tint: p.voice, folded: extras.isFolded(.notes)) { extras.toggleFold(.notes) }
            if !extras.isFolded(.notes) {
                HStack(spacing: 6) {
                    if staticRendering {
                        // snapshots cannot draw a text field
                        Text(extras.draft.isEmpty ? "Jot something down…" : extras.draft).font(.system(size: 12.5))
                            .foregroundStyle(extras.draft.isEmpty ? p.faint : p.ink).frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        TextField("Jot something down…", text: $extras.draft, axis: .vertical)
                            .textFieldStyle(.plain).font(.system(size: 12.5)).lineLimit(1...4)
                            .focused($fieldFocused)
                            .onSubmit { extras.addNote() }
                    }
                    if !extras.draft.isEmpty {
                        Button { extras.addNote() } label: {
                            Image(systemName: "return").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.voice)
                        }
                        .buttonStyle(.plain).apHelp("Keep the note (↵)")
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(fieldFocused ? p.voice.opacity(0.5) : p.line))
                .apHelp("A line to keep (⌘⇧N). Stays on this Mac.")
                if !extras.notes.isEmpty {      // an empty stack would still take a gap
                    MaybeLazyVStack(lazy: !staticRendering, spacing: 8) {
                        ForEach(extras.notes) { n in NoteRow(extras: extras, note: n) }
                    }
                }
                if !extras.noteStatus.isEmpty {
                    HStack(spacing: 8) {
                        Text(extras.noteStatus).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(2)
                        if extras.deleted != nil {
                            Button("Undo") { extras.undoDelete() }.buttonStyle(.plain)
                                .font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.voice).apHelp("Bring the note back")
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.leading, 4)
                }
            }
        }
        .onChange(of: extras.noteFocusRequest) { _, _ in
            if extras.isFolded(.notes) { extras.toggleFold(.notes) }
            fieldFocused = true
        }
    }
}

struct NoteRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    var extras: ExtrasModel
    var note: QuickNote

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(note.text).font(.system(size: 12.5)).foregroundStyle(p.ink).lineLimit(4).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 6) {
                Text(Self.when(note.created, now: extras.now(), calendar: extras.calendar)).font(.system(size: 11)).foregroundStyle(p.faint)
                Spacer(minLength: 0)
                if hover {
                    icon("doc.on.doc", help: "Copy") { extras.copyNote(note.id) }
                    sendMenu
                    icon("trash", help: "Delete the note") { extras.deleteNote(note.id) }
                }
            }
            .frame(height: 20)
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(hover ? p.card2 : p.card))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(p.line))
        .onHover { hover = $0 }
        .contextMenu {
            Button("Copy") { extras.copyNote(note.id) }
            sendItems
            Divider()
            Button("Delete", role: .destructive) { extras.deleteNote(note.id) }
        }
    }

    @ViewBuilder private var sendItems: some View {
        ForEach(QuickNoteDestination.allCases, id: \.self) { d in
            if extras.canSend(d, note) { Button("Send to " + d.title) { extras.sendNote(note.id, to: d) } }
        }
    }

    @ViewBuilder private var sendMenu: some View {
        let label = Image(systemName: "paperplane").font(.system(size: 10.5, weight: .medium)).foregroundStyle(p.dim).frame(width: 22, height: 20)
        if staticRendering {
            label
        } else {
            Menu {
                Section("Send to") {
                    ForEach(QuickNoteDestination.allCases, id: \.self) { d in
                        Button(d.title) { extras.sendNote(note.id, to: d) }.disabled(!extras.canSend(d, note)).help(d.help)
                    }
                }
            } label: { label }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .apHelp("Send to the Reading list, your Knowledge folder, an agent or a reminder")
        }
    }

    private func icon(_ name: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name).font(.system(size: 10.5, weight: .medium)).foregroundStyle(p.dim).frame(width: 22, height: 20)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp(help)
    }

    static func when(_ d: Date, now: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = calendar.isDate(d, inSameDayAs: now) ? "HH:mm" : "EEE d MMM, HH:mm"
        return f.string(from: d)
    }
}
