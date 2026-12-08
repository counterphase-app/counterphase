// The Today strip (UX spec §3.1, plan §3.1): what is left of today, from the phone's own Calendar and Reminders, which
// are authoritative and live while the Mac sleeps. Snapping tiles, 148 pt wide, teal; the next event counts down.
// Reminders tick off in place with Undo. Tapping an event opens its details, with the Mac's prep note when one matched.
//
// Access is asked only when the owner taps "Show today's calendar". Denied: the strip shows the Mac's copy, says how old
// it is, and links to Settings; it never asks again.

import SwiftUI
import CounterphaseSync
import CounterphaseMobileCore
import CounterphaseMobileServices
#if os(iOS)
import UIKit
#endif

struct TodayStrip: View {
    @Environment(\.companionPalette) private var p
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.openURL) private var openURL
    let model: CompanionModel
    @State private var shown: EventCard?

    private var today: TodayModel { model.today }

    var body: some View {
        let content = today.content(mac: model.brief)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "sun.max").font(CompanionType.section).foregroundStyle(p.today)
                Text("Today").font(CompanionType.section).foregroundStyle(p.ink)
                Spacer(minLength: 8)
                if today.eventsFromMac, let b = model.brief, !content.events.isEmpty {
                    Text("From your Mac · \(model.clock(b.composed))").font(CompanionType.meta).foregroundStyle(p.faint)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            tiles(content)
            if let problem = today.problem {
                Text(problem).font(CompanionType.meta).foregroundStyle(p.overdue)
            }
        }
        .sheet(item: $shown) { e in
            EventDetail(event: e, model: model)
                .presentationDetents([.medium])
                .companionTheme()
        }
    }

    @ViewBuilder
    private func tiles(_ content: TodayStripContent) -> some View {
        let items = Group {
            accessTile
            ForEach(Self.timeline(content)) { item in
                switch item {
                case .event(let e):
                    Button { shown = e } label: { EventTile(event: e, next: e.id == content.next?.id, model: model) }
                        .buttonStyle(PressableCardStyle())
                case .reminder(let r):
                    ReminderTile(reminder: r, model: model)
                }
            }
            if content.isEmpty, today.ready, today.access.events.canRead || model.brief != nil {
                Tile(width: typeSize.isAccessibilitySize ? nil : 200) {
                    Image(systemName: "checkmark.circle").font(CompanionType.section).foregroundStyle(p.today)
                    Text("Nothing else today.").font(CompanionType.name).foregroundStyle(p.ink)
                }
            }
        }
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 10) { items }
        } else {
            HStrip { items }
        }
    }

    /// Events and reminders in one line of time: by start or due time, so an overdue reminder comes first.
    enum Item: Identifiable {
        case event(EventCard)
        case reminder(ReminderCard)

        var id: String {
            switch self {
            case .event(let e): "e:" + e.id
            case .reminder(let r): "r:" + r.id
            }
        }

        var at: Date {
            switch self {
            case .event(let e): e.start
            case .reminder(let r): r.due ?? .distantFuture
            }
        }
    }

    static func timeline(_ c: TodayStripContent) -> [Item] {
        (c.events.map(Item.event) + c.reminders.map(Item.reminder)).sorted { ($0.at, $0.id) < ($1.at, $1.id) }
    }

    /// The offer to show the phone's Calendar, or the way back when it is off. Nothing while access is granted.
    @ViewBuilder
    private var accessTile: some View {
        let access = today.access
        if today.ready, model.mode != .demo {
            if access.events == .notDetermined || access.reminders == .notDetermined {
                Button { Task { await today.requestAccess() } } label: {
                    Tile(width: typeSize.isAccessibilitySize ? nil : 232) {
                        Label("Show today's calendar", systemImage: "calendar.badge.plus")
                            .font(CompanionType.name).foregroundStyle(p.today)
                        Text("Read on this iPhone. Nothing leaves it.").font(CompanionType.meta).foregroundStyle(p.dim)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .buttonStyle(PressableCardStyle())
                .accessibilityHint("Asks once for Calendar and Reminders")
            } else if !access.events.canRead || !access.reminders.canRead {
                Button(action: openSettings) {
                    Tile(width: typeSize.isAccessibilitySize ? nil : 232) {
                        Label(offLine(access), systemImage: "calendar.badge.exclamationmark")
                            .font(CompanionType.name).foregroundStyle(p.ink)
                        Text(access.events == .restricted ? "Your device's settings block it." : "Turn it on in Settings")
                            .font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.today)
                    }
                }
                .buttonStyle(PressableCardStyle())
                .disabled(access.events == .restricted)
            }
        }
    }

    private func offLine(_ a: CalendarAccessState) -> String {
        switch (a.events.canRead, a.reminders.canRead) {
        case (false, false): "Calendar and Reminders are off"
        case (false, true): "Calendar is off"
        default: "Reminders are off"
        }
    }

    private func openSettings() {
        #if os(iOS)
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        #endif
    }
}

/// A row of cards that snaps as it scrolls, running to the screen's edge. With flat chrome (snapshots, which cannot
/// draw a scroll view) it lays the cards out and clips them at the edge instead.
struct HStrip<Content: View>: View {
    @Environment(\.companionFlatChrome) private var flat
    @ViewBuilder var content: Content

    var body: some View {
        if flat {
            // The row keeps its natural width but reports a nominal one, so it never widens the page; then it is clipped.
            HStack(alignment: .top, spacing: 10) { content }
                .fixedSize(horizontal: true, vertical: false)
                .frame(width: 10, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, -16)
                .clipped()
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 10) { content }
                    .scrollTargetLayout()
                    .padding(.trailing, 16)
            }
            .scrollTargetBehavior(.viewAligned)
            .scrollClipDisabled()
            .padding(.trailing, -16)
        }
    }
}

/// A tile's shell: solid card, 148 pt wide unless told otherwise.
struct Tile<Content: View>: View {
    @Environment(\.companionPalette) private var p
    var width: CGFloat? = 148
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 3) { content }
            .frame(maxWidth: width == nil ? .infinity : nil, minHeight: 58, alignment: .topLeading)
            .padding(.horizontal, 13)
            .padding(.vertical, 11)
            .frame(width: width, alignment: .leading)
            .background(p.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(p.line, lineWidth: 0.5))
            .shadow(color: Color.black.opacity(p.hasShadow ? 0.05 : 0), radius: 10, y: 4)
    }
}

struct EventTile: View {
    @Environment(\.companionPalette) private var p
    @Environment(\.dynamicTypeSize) private var typeSize
    let event: EventCard
    let next: Bool
    let model: CompanionModel

    var body: some View {
        Tile(width: typeSize.isAccessibilitySize ? nil : 148) {
            HStack(spacing: 6) {
                Text(model.clock(event.start)).font(CompanionType.numerals).foregroundStyle(p.today)
                Spacer(minLength: 4)
                if next {
                    TimelineView(.everyMinute) { _ in
                        if let left = TodayStripContent.countdown(to: event.start, now: model.now()) {
                            Text(left).font(CompanionType.meta).foregroundStyle(p.faint).lineLimit(1)
                        }
                    }
                } else if event.start <= model.now() {
                    Text("Now").font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.today)
                }
            }
            Text(event.title).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            if !event.location.isEmpty {
                Text(event.location).font(CompanionType.meta).foregroundStyle(p.dim).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Shows the event")
    }
}

struct ReminderTile: View {
    @Environment(\.companionPalette) private var p
    @Environment(\.dynamicTypeSize) private var typeSize
    let reminder: ReminderCard
    let model: CompanionModel
    @State private var bounce = 0

    private var overdue: Bool { (reminder.due ?? .distantFuture) < model.now() }

    var body: some View {
        Tile(width: typeSize.isAccessibilitySize ? nil : 148) {
            HStack(spacing: 6) {
                Button {
                    bounce += 1
                    model.tick(reminder)
                } label: {
                    Image(systemName: "circle")
                        .font(CompanionType.section)
                        .foregroundStyle(overdue ? p.overdue : p.today)
                        .symbolEffect(.bounce, value: bounce)
                        .frame(width: 30, height: 30, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Tick off \(reminder.title)")
                Spacer(minLength: 4)
                Text(overdue ? "Overdue" : reminder.due.map { model.clock($0) } ?? "Today")
                    .font(overdue ? CompanionType.meta.weight(.semibold) : CompanionType.numerals)
                    .foregroundStyle(overdue ? p.overdue : p.faint)
            }
            Text(reminder.title).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            if !reminder.list.isEmpty {
                Text(reminder.list).font(CompanionType.meta).foregroundStyle(p.dim).lineLimit(1)
            }
        }
    }
}

/// An event's details at a medium detent: when, where, and the Mac's prep note when exactly one matched.
struct EventDetail: View {
    @Environment(\.companionPalette) private var p
    let event: EventCard
    let model: CompanionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(event.title).font(CompanionType.title).foregroundStyle(p.ink)
            Label("\(model.clock(event.start))–\(model.clock(event.end))", systemImage: "clock")
                .font(CompanionType.body).foregroundStyle(p.text)
            if !event.location.isEmpty {
                Label(event.location, systemImage: "mappin.and.ellipse").font(CompanionType.body).foregroundStyle(p.text)
            }
            if !event.prep.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("From your Mac").font(CompanionType.tiny).foregroundStyle(p.voice)
                    Text(event.prep).font(CompanionType.voice).foregroundStyle(p.voice)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(p.voiceBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            Spacer(minLength: 0)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(p.background)
    }
}
