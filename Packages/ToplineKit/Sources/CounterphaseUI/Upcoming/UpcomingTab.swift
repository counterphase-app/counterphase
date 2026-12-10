// The Upcoming tab: a horizontal runway of days, the focused one largest (today by default), then week and month
// tiles; under it the "No date yet" shelf and the reference lists kept aside; above it, once, the suggestion to keep
// reference lists aside. A focus move resizes the columns with one short spring, or at once under Reduce Motion.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
#if os(macOS)
import AppKit
#endif

public struct UpcomingTab: View {
    @Environment(\.apPalette) private var p
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var model: UpcomingModel
    /// False while the side panel's Someday section lists the undated reminders.
    var shelf: Bool
    /// With the shelf hidden: how many undated reminders wait in the side panel's Someday, and how to show them there.
    var someday: SomedayPointer?
    @State private var quickAddOpen = false

    public init(model: UpcomingModel, shelf: Bool = true, someday: SomedayPointer? = nil) {
        self.model = model; self.shelf = shelf; self.someday = someday
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                SectionHeader(icon: .upcoming, title: "Agenda", subtitle: "What is coming, nearest first.", tint: p.today)
                AgendaStepper(model: model)
                ShowCompletedControl(model: model)
            }
            // One unified bar (like Mail & Feeds): typing finds events/reminders, ↩ asks or adds; `+` (⌘N) opens Quick Add.
            HStack(spacing: 8) {
                OmnibarField(model: model.omni, ask: model.ask, title: "Find, ask or add",
                             example: model.ask.placeholderExample, tint: p.today, quickAdd: model.quickAdd)
                    .background { shortcuts }
                if let quickAdd = model.quickAdd {
                    Button {
                        quickAddOpen = true
                        quickAdd.focus()
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(p.today)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(p.card))
                            .overlay(Circle().strokeBorder(p.line))
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .help("Quick add event or reminder (⌘N)")
                    .accessibilityLabel("Quick add")
                }
                #if os(macOS)
                if let review = model.agendaReview { ScreenshotButton(model: review) }
                #endif
            }
            .zIndex(1)      // a long request in the bar drops over Agenda, never under it
            if let quickAdd = model.quickAdd, quickAddOpen || quickAdd.isActive || !quickAdd.note.isEmpty {
                QuickAddBar(model: quickAdd)
                    .onChange(of: quickAdd.isActive) { _, active in
                        if !active, quickAdd.note.isEmpty, quickAdd.text.isEmpty { quickAddOpen = false }
                    }
            }
            OmnibarMatchList(items: model.omniMatches, picked: model.omniPick, tint: p.today) { model.openOmniMatch($0) }
            AskBar(model: model.ask, tint: p.today, field: false)
            if !model.suggestion.isEmpty { ReferenceSuggestionCard(model: model) }
            if case .unavailable(let why) = model.calendarState, !why.isEmpty {
                Label(why, systemImage: "calendar.badge.exclamationmark")
                    .font(.system(size: 12.5)).foregroundStyle(p.dim)
            }
            GeometryReader { geo in
                UpcomingRunwayView(model: model, size: geo.size)
                    .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.12), value: model.focus)
            }
            .frame(minHeight: 280)
            UpcomingFooter(model: model, shelf: shelf, someday: someday)
        }
        .padding(.horizontal, 22).padding(.top, 10).padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(p.background)
        #if os(macOS)
        .screenshotIntake(model.agendaReview)
        #endif
        .onChange(of: model.parcels().map(\.key)) { _, _ in model.parcelsChanged() }
        .onChange(of: model.quickAdd?.focusRequest ?? 0) { _, _ in
            if model.quickAdd != nil { quickAddOpen = true }
        }
    }
}

extension UpcomingTab {
    /// ⌘F and ⌘K put the keyboard in the bar; ⌘N opens Quick Add.
    var shortcuts: some View {
        ZStack {
            Button("Find") { model.omni.focus() }.keyboardShortcut("f", modifiers: .command)
            Button("Find or ask") { model.omni.focus() }.keyboardShortcut("k", modifiers: .command)
            if let quickAdd = model.quickAdd {
                Button("Quick add") {
                    quickAddOpen = true
                    quickAdd.focus()
                }.keyboardShortcut("n", modifiers: .command)
            }
        }
        .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
    }
}

/// The row of columns, sized from the slots: the focus about 40%, summaries 14%, slivers and the Later column the rest.
struct UpcomingRunwayView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: UpcomingModel
    var size: CGSize

    static let gap: CGFloat = 8

    var body: some View {
        let slots = model.slots
        let days = slots.filter { !$0.isTile }
        let tiles = slots.filter(\.isTile)
        let breakAfterToday = days.count > 1 && days[0].start == 0 && days[1].start > 1
        let gaps = CGFloat(days.count) * Self.gap + (breakAfterToday ? 10 : 0)
        let w = max(0, size.width - gaps)
        let f = UpcomingRunway.widths(slots)
        HStack(alignment: .top, spacing: Self.gap) {
            ForEach(Array(days.enumerated()), id: \.element.start) { n, slot in
                let zoom = slot.zoom ?? .sliver
                let share = zoom == .full ? f.full : zoom == .summary ? f.summary : f.sliver
                UpcomingDayColumn(model: model, day: model.day(slot.start), zoom: zoom)
                    .frame(width: w * share)
                if n == 0 && breakAfterToday {
                    Image(systemName: "ellipsis").font(.system(size: 10)).foregroundStyle(p.faint)
                        .frame(width: 10).frame(maxHeight: .infinity)
                        .help("Days in between; ← goes back through them")
                }
            }
            UpcomingLaterColumn(model: model, tiles: tiles).frame(width: w * f.later)
        }
        .frame(width: size.width, height: size.height, alignment: .topLeading)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 24).onEnded { g in
            let dx = g.translation.width
            guard abs(dx) > abs(g.translation.height), abs(dx) > 50 else { return }
            model.moveFocus(by: dx < 0 ? 1 : -1)
        })
        #if os(macOS)
        .background { if !staticRendering { HorizontalSwipeCatcher { model.moveFocus(by: $0) } } }
        #endif
    }
}

// MARK: - Show completed

/// The header's quiet "Completed" switch (⇧H), with a menu for where ticked-off reminders go.
struct ShowCompletedControl: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    var model: UpcomingModel

    var body: some View {
        let on = model.showCompleted
        HStack(spacing: 0) {
            Button { model.toggleShowCompleted() } label: {
                HStack(spacing: 5) {
                    Image(systemName: on ? "checkmark.circle.fill" : "checkmark.circle").font(.system(size: 12, weight: .semibold))
                    Text("Completed").font(.system(size: 12.5, weight: .medium))
                }
                .padding(.leading, 10).padding(.trailing, 6).padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(on ? "Hide what you have ticked off (⇧H)"
                  : "Show what you have ticked off in the last two weeks, struck through, and today's finished events, dimmed (⇧H)")
            .accessibilityLabel(Text("Show completed"))
            .accessibilityValue(Text(on ? "On" : "Off"))
            if staticRendering {
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).padding(.trailing, 10)
            } else {
            Menu {
                Toggle("Show completed (⇧H)", isOn: Binding(get: { model.showCompleted }, set: { model.setShowCompleted($0) }))
                Divider()
                Section("Show completed") {
                    ForEach(CompletedPlacement.allCases, id: \.self) { place in
                        Toggle(place.title, isOn: Binding(get: { model.completedPlacement == place },
                                                          set: { if $0 { model.setCompletedPlacement(place) } }))
                    }
                }
            } label: {
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .padding(.trailing, 8)
            .help("Where completed items show: in place, in a Completed section, or both")
            .accessibilityLabel(Text("Where completed items show"))
            }
        }
        .foregroundStyle(on ? p.today : p.dim)
        .background(Capsule().fill(on ? p.today.opacity(0.14) : hover ? p.card2 : .clear))
        .overlay(Capsule().strokeBorder(on ? p.today.opacity(0.35) : p.line, lineWidth: 1))
        .onHover { hover = $0 }
        .fixedSize()
    }
}

// MARK: - The suggestion card

/// Once: "These look like reference lists: … Keep them aside?" Keep aside, Not this one per list, Dismiss.
struct ReferenceSuggestionCard: View {
    @Environment(\.apPalette) private var p
    var model: UpcomingModel

    var body: some View {
        let lists = model.suggestion
        HStack(alignment: .top, spacing: 12) {
            WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 16, height: 16).padding(.top, 2)
            VStack(alignment: .leading, spacing: 9) {
                Text("These look like reference lists: \(lists.joined(separator: ", ")). Keep them aside?")
                    .font(.system(size: 14, weight: .medium)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .help("Large, mostly without dates, nothing repeating and nothing added lately: collections rather than tasks. Kept aside, they leave Agenda; anything with a date still shows on its day.")
                HStack(spacing: 6) {
                    ForEach(lists, id: \.self) { list in
                        HStack(spacing: 5) {
                            Text(list).font(APType.chip).foregroundStyle(p.voice)
                            Button { model.notThisOne(list) } label: {
                                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.voice.opacity(0.8))
                            }
                            .buttonStyle(.plain)
                            .help("Not this one: \(list) stays a task list")
                            .accessibilityLabel(Text("Not this one: \(list)"))
                        }
                        .padding(.horizontal, 9).padding(.vertical, 3)
                        .background(Capsule().fill(p.voice.opacity(0.14)))
                    }
                }
                HStack(spacing: 8) {
                    PillButton("Keep aside", icon: .check, primary: p.today,
                               help: "Fold these lists into one quiet line; their undated items stay in Reminders") { model.keepAside() }
                    PillButton("Dismiss", help: "Leave every list as it is and do not ask again") { model.dismissSuggestion() }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Footer: the shelf and the lists kept aside

struct UpcomingFooter: View {
    @Environment(\.apPalette) private var p
    var model: UpcomingModel
    /// The "No date yet" shelf: only while the side panel's Someday section is not showing them (3 December 2026).
    var shelf = true
    var someday: SomedayPointer?

    var body: some View {
        let shelf = model.shelf
        VStack(alignment: .leading, spacing: 8) {
            if model.showCompleted && model.completedPlacement.showsSection {
                CompletedSectionView(model: model)
            }
            if self.shelf, !shelf.isEmpty {
                HStack(alignment: .top, spacing: 10) {
                    Text("No date yet").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
                        .padding(.top, 4).fixedSize()
                        .help("Reminders without a date from your task lists, newest first")
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 260), spacing: 6, alignment: .leading)],
                              alignment: .leading, spacing: 6) {
                        ForEach(shelf.visible) { item in ShelfChip(model: model, item: item) }
                        if shelf.more > 0 {
                            Button("+\(shelf.more) more") { model.openRemindersApp() }
                                .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.today)
                                .padding(.horizontal, 10).padding(.vertical, 4)
                                .help("Open Reminders for the rest")
                        }
                    }
                }
            }
            if let someday, someday.count > 0 {
                SomedayPointerLine(pointer: someday)
            }
            if !model.keptAside.isEmpty {
                KeptAsideLine(model: model)
            }
        }
    }
}

struct ShelfChip: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    @State private var details = false
    var model: UpcomingModel
    var item: ReminderItem

    var body: some View {
        HStack(spacing: 7) {
            TickButton(size: 14) { model.complete(item) }
            Text(item.title).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 9).padding(.vertical, 5)
        .background(Capsule().fill(hover ? p.card : p.card.opacity(0.7)))
        .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
        .contentShape(Capsule())
        .onHover { hover = $0 }
        .onTapGesture { details = true }
        .itemDetailPopover(isPresented: $details, subject: .reminder(item), calendar: model.calendar, now: { model.now() },
                           actions: { model.detailActions(UpcomingItem(id: "r:" + item.id, kind: .reminder, title: item.title, reminder: item)) })
        .help([item.list, item.note].filter { !$0.isEmpty }.joined(separator: " · ") + " · click for details")
        .contextMenu {
            Button("Done") { model.complete(item) }
            Button("Open in Reminders") { model.reminders.openInReminders(item) }
            if !item.list.isEmpty {
                Divider()
                Button("Keep “\(item.list)” aside") { model.keepAside([item.list]) }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(item.title), no date, \(item.list)"))
    }
}

/// The Completed section: what was ticked off in the last 14 days, newest first, grouped Today, This week, Older.
struct CompletedSectionView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: UpcomingModel

    var body: some View {
        let section = model.completedSection
        HStack(alignment: .top, spacing: 10) {
            Label("Completed", systemImage: "checkmark.circle.fill")
                .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
                .labelStyle(CompletedLabelStyle(tint: p.today))
                .padding(.top, 4).fixedSize()
                .help("Reminders ticked off in the last two weeks, newest first. Click a tick to mark one not done.")
            if section.isEmpty {
                Text("Nothing ticked off in the last two weeks.").font(.system(size: 12.5)).foregroundStyle(p.faint).padding(.top, 5)
            } else {
                // One wrapping line: each group's name, then its chips, so the section stays a line or two high.
                let content = FlowRow(spacing: 6) {
                    ForEach(section.groups) { group in
                        // The group's name stays with its first chip, never alone at a line's end.
                        HStack(spacing: 6) {
                            Text(group.title).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.faint)
                                .padding(.leading, group.id == section.groups.first?.id ? 0 : 6)
                            if let first = group.items.first { CompletedChip(model: model, done: first) }
                        }
                        ForEach(group.items.dropFirst()) { done in CompletedChip(model: model, done: done) }
                    }
                    if section.more > 0 || model.completedExpanded {
                        Button(model.completedExpanded ? "Show less" : "Show \(section.more) more") { model.toggleCompletedExpanded() }
                            .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.today)
                            .padding(.horizontal, 6)
                            .help(model.completedExpanded ? "Back to the most recent" : "Everything ticked off in the last two weeks")
                    }
                }
                if staticRendering || !model.completedExpanded {
                    content
                } else {
                    ScrollView(.vertical) { content }.frame(maxHeight: 180).scrollIndicators(.automatic)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Completed, \(section.count) in the last two weeks"))
    }
}

private struct CompletedLabelStyle: LabelStyle {
    var tint: Color
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            configuration.icon.font(.system(size: 11.5)).foregroundStyle(tint)
            configuration.title
        }
    }
}

/// A ticked-off reminder: a filled tick that un-ticks it, the title struck through.
struct CompletedChip: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    @State private var details = false
    var model: UpcomingModel
    var done: CompletedReminder

    var body: some View {
        let item = done.item
        HStack(spacing: 7) {
            DoneTick(size: 14) { model.uncomplete(item) }
            Text(item.title).font(.system(size: 12.5)).foregroundStyle(p.dim)
                .strikethrough(true, color: p.dim.opacity(0.8)).lineLimit(1)
                .frame(maxWidth: 200, alignment: .leading)
        }
        .padding(.horizontal, 9).padding(.vertical, 5)
        .background(Capsule().fill(hover ? p.card : p.card.opacity(0.55)))
        .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
        .contentShape(Capsule())
        .onHover { hover = $0 }
        .onTapGesture { details = true }
        .itemDetailPopover(isPresented: $details, subject: .reminder(item, done: true), calendar: model.calendar, now: { model.now() },
                           actions: { model.detailActions(UpcomingItem(id: "r:" + item.id, kind: .reminder, title: item.title, reminder: item,
                                                                       completedAt: done.completed)) })
        .help(([UpcomingText.doneWhen(done.completed, now: model.now(), calendar: model.calendar), item.list]
               .filter { !$0.isEmpty }.joined(separator: " · ")) + " · click for details")
        .contextMenu {
            Button("Mark not done") { model.uncomplete(item) }
            Button("Open in Reminders") { model.reminders.openInReminders(item) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(item.title), done, \(UpcomingText.doneWhen(done.completed, now: model.now(), calendar: model.calendar))"))
    }
}

/// A filled tick in the reminder colour; clicking it marks the reminder not done (with Z to undo).
struct DoneTick: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var size: CGFloat = 18
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: hover ? "arrow.uturn.backward.circle" : "checkmark.circle.fill")
                .font(.system(size: size, weight: .regular))
                .foregroundStyle(p.today.opacity(hover ? 1 : 0.85))
                .frame(width: size, height: size)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help("Mark not done (X)")
        .accessibilityLabel("Mark not done")
    }
}

/// "Lists · 3 kept aside": opens Reminders; the menu brings a list back.
struct KeptAsideLine: View {
    @Environment(\.apPalette) private var p
    var model: UpcomingModel

    var body: some View {
        let lists = model.keptAside
        Button { model.openRemindersApp() } label: {
            HStack(spacing: 6) {
                Image(systemName: "tray.full").font(.system(size: 11.5))
                Text("Lists · \(lists.count) kept aside").font(.system(size: 12.5, weight: .medium))
                Image(systemName: "arrow.up.right").font(.system(size: 9.5, weight: .semibold))
            }
            .foregroundStyle(p.faint)
        }
        .buttonStyle(.plain)
        .help("\(lists.joined(separator: ", ")): collections kept in Reminders. Click to open Reminders; right-click to bring one back.")
        .contextMenu {
            ForEach(lists, id: \.self) { l in Button("Bring back “\(l)”") { model.bringBack(l) } }
        }
    }
}

// MARK: - Trackpad swipe

#if os(macOS)
/// A sideways two-finger swipe over the runway moves the focus a day at a time and snaps. A local monitor, so clicks and
/// vertical scrolling inside columns are untouched.
struct HorizontalSwipeCatcher: NSViewRepresentable {
    var onStep: @MainActor (Int) -> Void

    func makeNSView(context: Context) -> CatcherView {
        let v = CatcherView()
        v.onStep = onStep
        return v
    }

    func updateNSView(_ v: CatcherView, context: Context) { v.onStep = onStep }

    final class CatcherView: NSView {
        var onStep: (@MainActor (Int) -> Void)?
        private var monitor: Any?
        private var accumulated: CGFloat = 0
        /// Points of sideways travel per day.
        static let step: CGFloat = 70

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                nonisolated(unsafe) let e = event
                let used = MainActor.assumeIsolated { self?.handle(e) ?? false }
                return used ? nil : event
            }
        }

        /// Returns whether the event was a sideways swipe over the runway (then it is used up).
        private func handle(_ e: NSEvent) -> Bool {
            guard let window, e.window === window, bounds.contains(convert(e.locationInWindow, from: nil)) else { return false }
            let dx = e.scrollingDeltaX, dy = e.scrollingDeltaY
            if e.phase == .began { accumulated = 0 }
            guard abs(dx) > abs(dy) * 1.2 else { return false }
            if e.momentumPhase != [] { return true }                  // the glide after a swipe: one day per swipe
            accumulated += e.hasPreciseScrollingDeltas ? dx : dx * 20
            if accumulated <= -Self.step { accumulated = 0; onStep?(1) }
            else if accumulated >= Self.step { accumulated = 0; onStep?(-1) }
            return true
        }
    }
}
#endif

/// Where the undated reminders went: the side panel's Someday. Upcoming says so, once, at its foot.
public struct SomedayPointer {
    public var count: Int
    public var show: @MainActor () -> Void
    public init(count: Int, show: @escaping @MainActor () -> Void) { self.count = count; self.show = show }

    /// "194 reminders with no date are in Someday →"
    public var text: String { count == 1 ? "1 reminder with no date is in Someday" : "\(count) reminders with no date are in Someday" }
}

struct SomedayPointerLine: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var pointer: SomedayPointer

    var body: some View {
        Button(action: pointer.show) {
            HStack(spacing: 6) {
                Image(systemName: "tray").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.today)
                Text(pointer.text).font(.system(size: 12.5, weight: .medium)).foregroundStyle(hover ? p.ink : p.dim)
                Image(systemName: "arrow.right").font(.system(size: 9.5, weight: .bold)).foregroundStyle(p.faint)
            }
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(Capsule().fill(hover ? p.card2 : p.card))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .fixedSize()
        .apHelp("Reminders without a date or alert wait in Someday, in the side panel. Click to open it there. Give one a day and it comes here")
    }
}

/// ‹ Today › beside Agenda's title: the timeline can be walked a day at a time (owner, 3 December 2026). ⌥-click
/// moves a week. Clicking Today when already on today (or long-pressing Today, or clicking the calendar icon) opens a
/// mini calendar popover to jump straight to any day, month or year.
struct AgendaStepper: View {
    @Environment(\.apPalette) private var p
    var model: UpcomingModel
    @State private var showPicker = false

    private var calendar: Calendar { model.calendar }
    private var todayStart: Date { calendar.startOfDay(for: model.now()) }
    private var maxDate: Date { calendar.date(byAdding: .day, value: UpcomingRunway.maxFocus, to: todayStart) ?? todayStart }
    private var focusedDate: Date { calendar.date(byAdding: .day, value: model.focus, to: todayStart) ?? todayStart }

    private func jump(to date: Date) {
        let target = calendar.startOfDay(for: date)
        let days = calendar.dateComponents([.day], from: todayStart, to: target).day ?? 0
        model.setFocus(min(max(0, days), UpcomingRunway.maxFocus))
        showPicker = false
    }

    var body: some View {
        HStack(spacing: 2) {
            arrow("chevron.left", enabled: model.focus > 0, help: "Back a day (←). ⌥-click or ⇧← for a week") { week in
                model.moveFocus(by: week ? -7 : -1)
            }
            Button {
                if model.focus == 0 { showPicker.toggle() } else { model.setFocus(0) }
            } label: {
                Text("Today").font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(model.focus == 0 ? p.dim : p.today)
                    .padding(.horizontal, 8).frame(height: 26).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .simultaneousGesture(LongPressGesture(minimumDuration: 0.35).onEnded { _ in showPicker = true })
            .apHelp(model.focus == 0 ? "Jump to a date…" : "Back to today (T) · Hold to pick a date")
            Button { showPicker.toggle() } label: {
                Image(systemName: "calendar")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(showPicker ? p.today : p.dim)
                    .frame(width: 24, height: 26)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp("Jump to a date…")
            .popover(isPresented: $showPicker, arrowEdge: .bottom) {
                AgendaJumpCalendar(
                    calendar: calendar,
                    today: todayStart,
                    selected: focusedDate,
                    maxDate: maxDate,
                    onPick: { jump(to: $0) }
                )
            }
            arrow("chevron.right", enabled: model.focus < UpcomingRunway.maxFocus, help: "Forward a day (→). ⌥-click or ⇧→ for a week") { week in
                model.moveFocus(by: week ? 7 : 1)
            }
        }
        .padding(.horizontal, 3)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
        .fixedSize()
    }

    private func arrow(_ symbol: String, enabled: Bool, help: String, action: @escaping (Bool) -> Void) -> some View {
        AgendaArrow(symbol: symbol, enabled: enabled, help: help, action: action)
    }
}

/// Custom Counterphase mini calendar popover for Agenda date jumping (matches `MiniCalendarSection`).
private struct AgendaJumpCalendar: View {
    @Environment(\.apPalette) private var p
    var calendar: Calendar
    var today: Date
    var selected: Date
    var maxDate: Date
    var onPick: (Date) -> Void
    @State private var monthOffset = 0
    @State private var hoveredDay: Date? = nil

    private var baseMonth: Date {
        calendar.date(from: calendar.dateComponents([.year, .month], from: today)) ?? today
    }

    private var displayedMonth: Date {
        calendar.date(byAdding: .month, value: monthOffset, to: baseMonth) ?? baseMonth
    }

    private var maxMonthOffset: Int {
        calendar.dateComponents([.month], from: baseMonth, to: maxDate).month ?? 12
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 5) {
                jumpChip("Today") { onPick(today) }
                jumpChip("+1 mo") {
                    if let d = calendar.date(byAdding: .month, value: 1, to: today) { onPick(d) }
                }
                jumpChip("+3 mo") {
                    if let d = calendar.date(byAdding: .month, value: 3, to: today) { onPick(d) }
                }
                jumpChip("+6 mo") {
                    if let d = calendar.date(byAdding: .month, value: 6, to: today) { onPick(d) }
                }
            }
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 6) {
                Button { monthOffset = 0 } label: {
                    Text(monthTitle)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(p.ink)
                }
                .buttonStyle(.plain)
                Spacer(minLength: 4)
                Button { monthOffset = max(0, monthOffset - 1) } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(monthOffset > 0 ? p.dim : p.faint.opacity(0.4))
                        .frame(width: 22, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(monthOffset <= 0)
                Button { monthOffset = min(maxMonthOffset, monthOffset + 1) } label: {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(monthOffset < maxMonthOffset ? p.dim : p.faint.opacity(0.4))
                        .frame(width: 22, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(monthOffset >= maxMonthOffset)
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 7), spacing: 2) {
                ForEach(Array(orderedWeekdaySymbols.enumerated()), id: \.offset) { _, s in
                    Text(s)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(p.faint)
                        .frame(maxWidth: .infinity)
                }
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 7), spacing: 4) {
                ForEach(Array(monthCells.enumerated()), id: \.offset) { _, day in
                    if let day {
                        let selectable = day >= today && day <= maxDate
                        let isSelected = calendar.isDate(day, inSameDayAs: selected)
                        let isToday = calendar.isDate(day, inSameDayAs: today)
                        let isHover = hoveredDay.map { calendar.isDate($0, inSameDayAs: day) } ?? false
                        let num = calendar.component(.day, from: day)
                        Button {
                            if selectable { onPick(day) }
                        } label: {
                            Text("\(num)")
                                .font(.system(size: 12, weight: (isSelected || isToday) ? .semibold : .regular).monospacedDigit())
                                .foregroundStyle(
                                    isSelected ? Color.white
                                        : !selectable ? p.faint.opacity(0.4)
                                        : isToday ? p.today : p.ink
                                )
                                .frame(maxWidth: .infinity, minHeight: 24)
                                .background {
                                    if isSelected {
                                        Circle().fill(p.today).frame(width: 24, height: 24)
                                    } else if isToday {
                                        Circle().strokeBorder(p.today.opacity(0.6), lineWidth: 1).frame(width: 24, height: 24)
                                    } else if isHover && selectable {
                                        Circle().fill(p.card2).frame(width: 24, height: 24)
                                    }
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!selectable)
                        .onHover { over in hoveredDay = over ? day : (isHover ? nil : hoveredDay) }
                    } else {
                        Color.clear.frame(height: 24)
                    }
                }
            }
        }
        .padding(14)
        .frame(width: 244)
        .background(p.card)
        .onAppear {
            let selMonth = calendar.date(from: calendar.dateComponents([.year, .month], from: selected)) ?? baseMonth
            monthOffset = max(0, min(maxMonthOffset, calendar.dateComponents([.month], from: baseMonth, to: selMonth).month ?? 0))
        }
    }

    private func jumpChip(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(p.text)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
                .background(Capsule().fill(p.card2))
                .overlay(Capsule().strokeBorder(p.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var monthTitle: String {
        let f = DateFormatter()
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "MMMM yyyy"
        return f.string(from: displayedMonth)
    }

    private var orderedWeekdaySymbols: [String] {
        let base = calendar.veryShortStandaloneWeekdaySymbols
        let first = max(0, min(6, calendar.firstWeekday - 1))
        return Array(base[first...]) + Array(base[..<first])
    }

    private var monthCells: [Date?] {
        guard let range = calendar.range(of: .day, in: .month, for: displayedMonth),
              let firstOfMonth = calendar.date(from: calendar.dateComponents([.year, .month], from: displayedMonth)) else {
            return []
        }
        let weekday = calendar.component(.weekday, from: firstOfMonth)
        let leading = (weekday - calendar.firstWeekday + 7) % 7
        var out: [Date?] = Array(repeating: nil, count: leading)
        for day in range {
            if let d = calendar.date(byAdding: .day, value: day - 1, to: firstOfMonth) {
                out.append(d)
            }
        }
        return out
    }
}

private struct AgendaArrow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var symbol: String
    var enabled: Bool
    var help: String
    var action: (Bool) -> Void

    var body: some View {
        Button { action(NSEvent.modifierFlags.contains(.option)) } label: {
            Image(systemName: symbol).font(.system(size: 11.5, weight: .bold))
                .foregroundStyle(enabled ? (hover ? p.ink : p.dim) : p.faint.opacity(0.5))
                .frame(width: 26, height: 26)
                .background(Circle().fill(hover && enabled ? p.card2 : .clear))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(symbol == "chevron.left" ? "Previous day" : "Next day"))
    }
}
