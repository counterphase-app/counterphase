// The Reminders tab: Due now tiles, This week rows, the Earlier line, Held back by list and Later, in a column
// capped near 780 pt like Mail. Teal is Reminders; coral marks what is overdue; violet is Counterphase's reason.

import SwiftUI
import CounterphaseCore

public struct RemindersTab: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: RemindersViewModel

    public init(model: RemindersViewModel) { self.model = model }

    public var body: some View {
        Group {
            if staticRendering {
                Color.clear
                    .overlay(alignment: .top) { feed.fixedSize(horizontal: false, vertical: true) }
                    .clipped()
            } else {
                ScrollViewReader { proxy in
                    ScrollView { feed }
                        .onChange(of: model.selectedID) { _, id in
                            guard let id else { return }
                            withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(id) }
                        }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.background)
    }

    private var feed: some View {
        let rows = model.rows
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { n, row in
                rowView(row)
                    .padding(.top, spacing(before: n, in: rows))
                    .id(row.id)
                    .zIndex(row.id == model.selectedID ? 1 : 0)
            }
            if model.phase == .denied {
                HStack {
                    PillButton("Open Privacy Settings", icon: .open, primary: p.today) { model.openSettings() }
                    Spacer(minLength: 0)
                }
                .padding(.top, 12)
            }
        }
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, 28)
        .padding(.top, 6)
        .padding(.bottom, 60)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    /// The prototype's margins: sections 26, tiles 10, group lines 8 (6 between two), This week rows 6.
    private func spacing(before n: Int, in rows: [ReminderRow]) -> CGFloat {
        let row = rows[n]
        let prev = n > 0 ? rows[n - 1] : nil
        let afterHead = prev.map { if case .head = $0.kind { true } else { false } } ?? false
        switch row.kind {
        case .head: return 26
        case .tile: return afterHead ? 12 : 10
        case .group:
            if let prev, case .group(let g) = prev.kind, !g.open { return 6 }
            return afterHead ? 12 : 8
        case .compact(_, let solo, let attachment):
            if attachment != .none { return -1 }
            if solo, afterHead { return 10 }
            return 6
        }
    }

    @ViewBuilder private func rowView(_ row: ReminderRow) -> some View {
        let selected = row.id == model.selectedID
        switch row.kind {
        case .head(let section, let empty):
            VStack(alignment: .leading, spacing: 0) {
                header(section)
                if let empty { EmptyNote(text: empty).padding(.top, 10) }
            }
        case .group(let g):
            ReminderGroupRow(group: g, selected: selected)
                .onTapGesture { model.select(row.id); model.toggleGroup(g.cat) }
        case .tile(let item):
            ReminderTile(item: item, selected: selected,
                         complete: { model.complete(item) }, later: { model.beginLater(for: item) }, open: { model.openInReminders(item) })
                .contentShape(Rectangle())
                .onTapGesture { model.select(row.id) }
        case .compact(let item, let solo, let attachment):
            ReminderCompactRow(item: item, shape: solo ? .solo : attachment == .last ? .last : attachment == .middle ? .middle : .solo,
                               selected: selected, clock: model.clock,
                               complete: { model.complete(item) }, later: { model.beginLater(for: item) },
                               open: { model.openInReminders(item) })
                .contentShape(Rectangle())
                .onTapGesture { model.select(row.id) }
        }
    }

    @ViewBuilder private func header(_ section: ReminderSection) -> some View {
        switch section {
        case .dueNow:
            SectionHeader(icon: .check, title: "Due now", subtitle: "Today, and overdue up to two weeks", tint: p.today)
        case .thisWeek:
            SectionHeader(icon: .recent, title: "This week", subtitle: "Due in the next seven days", tint: p.dim, tileBackground: p.card2)
        case .held:
            SectionHeader(icon: .held, title: "Held back", subtitle: "Everything else, by list", tint: p.voice, tileBackground: p.voiceBackground)
        }
    }
}

// MARK: - Pieces

/// The round tick: an empty circle that shows the check in teal on hover.
struct TickCircle: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var title: String
    var size: CGFloat
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle().strokeBorder(hover ? p.today : p.faint, lineWidth: size > 20 ? 2 : 1.5)
                Image(systemName: "checkmark")
                    .font(.system(size: size * 0.45, weight: .bold))
                    .foregroundStyle(hover ? p.today : .clear)
            }
            .frame(width: size, height: size)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help("Done (X)")
        .accessibilityLabel(Text("Complete \(title)"))
    }
}

/// The coloured due pill: teal, coral when overdue.
struct DuePill: View {
    @Environment(\.apPalette) private var p
    var text: String
    var late: Bool
    var body: some View {
        let c = late ? p.overdue : p.today
        Text(text)
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(c)
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Capsule().fill(c.opacity(0.14)))
            .fixedSize()
    }
}

struct ReminderQuickActions: View {
    @Environment(\.apPalette) private var p
    var compact = false
    var complete: () -> Void
    var later: () -> Void
    var open: () -> Void

    var body: some View {
        HStack(spacing: compact ? 4 : 6) {
            PillButton("Done", icon: .check, primary: compact ? nil : p.today, compact: compact, action: complete)
            PillButton("Later", icon: .later, compact: compact, action: later)
            PillButton("Open", icon: .open, compact: compact, action: open)
        }
    }
}

/// Due now: tick, title and due pill; list chip; note; the reason when the pill does not already say it; actions.
struct ReminderTile: View {
    @Environment(\.apPalette) private var p
    var item: ReminderItem
    var selected: Bool
    var complete: () -> Void
    var later: () -> Void
    var open: () -> Void

    /// "Due Thursday" repeats the pill, so only other reasons show (`!/^Due /` in app.js).
    static func showsWhy(_ item: ReminderItem) -> Bool { !item.why.isEmpty && !item.why.hasPrefix("Due ") }

    var body: some View {
        let late = item.rank == 0
        let accent = late ? p.overdue : p.today.opacity(0.6)
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        HStack(alignment: .top, spacing: 14) {
            TickCircle(title: item.title, size: 24, action: complete).padding(.top, 1)
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 8) {
                    Text(item.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    if !item.dueText.isEmpty { DuePill(text: item.dueText, late: late) }
                }
                HStack(spacing: 6) {
                    CategoryChip(item.list.isEmpty ? "Reminders" : item.list, hue: .teal)
                    if item.repeats {
                        Text("·").foregroundStyle(p.faint)
                        Text("repeats").foregroundStyle(p.faint)
                    }
                }
                .font(APType.meta)
                .padding(.top, 6)
                if !item.note.isEmpty {
                    Text(item.note).font(.system(size: 14)).foregroundStyle(p.text).lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 6)
                }
                if Self.showsWhy(item) {
                    HStack(spacing: 6) {
                        WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 13, height: 13)
                        Text(item.why).font(APType.why).foregroundStyle(p.voice)
                    }
                    .padding(.top, 6)
                }
                ReminderQuickActions(complete: complete, later: later, open: open).padding(.top, 10)
            }
        }
        .padding(.vertical, 14).padding(.leading, 18).padding(.trailing, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            ZStack(alignment: .leading) {
                shape.fill(p.card)
                Rectangle().fill(accent).frame(width: 4)
            }
            .clipShape(shape)
        }
        .overlay(shape.strokeBorder(selected ? p.today.opacity(0.7) : p.line, lineWidth: 1))
        .background(shape.stroke(p.today.opacity(selected ? 0.18 : 0), lineWidth: 6))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text([item.title, item.dueText.isEmpty ? nil : "due " + item.dueText, item.list,
                                  Self.showsWhy(item) ? item.why : nil].compactMap { $0 }.joined(separator: ", ")))
    }
}

/// One line: small tick, title, quick actions on hover, due or "until" time.
struct ReminderCompactRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var item: ReminderItem
    var shape: RowShape.Kind
    var selected: Bool
    var clock: MailClock
    var complete: () -> Void
    var later: () -> Void
    var open: () -> Void

    var body: some View {
        let late = item.rank == 0 && (item.later ?? 0) == 0
        HStack(spacing: 10) {
            TickCircle(title: item.title, size: 18, action: complete)
            Text(item.title).font(APType.row).foregroundStyle(p.text).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if hover || selected {
                ReminderQuickActions(compact: true, complete: complete, later: later, open: open)
            }
            if !item.list.isEmpty, shape == .solo { CategoryChip(item.list, hue: .teal) }
            Text(item.later.map { "until " + clock.short($0) } ?? item.dueText)
                .font(APType.time)
                .foregroundStyle(late ? p.overdue : p.faint)
                .fixedSize()
        }
        .padding(.vertical, shape == .solo ? 10 : 8)
        .padding(.horizontal, shape == .solo ? 14 : 16)
        .frame(minHeight: shape == .solo ? 46 : 42)
        .rowSurface(RowShape(kind: shape), selected: selected, palette: p)
        .onHover { hover = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text([item.title, item.dueText.isEmpty ? nil : "due " + item.dueText].compactMap { $0 }.joined(separator: ", ")))
    }
}

/// One collapsible line: coloured dot, label, count, the summary or first titles, caret.
struct ReminderGroupRow: View {
    @Environment(\.apPalette) private var p
    var group: ReminderGroup
    var selected: Bool

    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(group.hue.color(p)).frame(width: 9, height: 9)
            Text(group.label).font(APType.groupLabel).foregroundStyle(p.ink).fixedSize()
            Text("\(group.items.count)")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(p.dim)
                .padding(.horizontal, 8).padding(.vertical, 1)
                .background(Capsule().fill(p.card2))
            Text(group.open ? "" : group.peek)
                .font(APType.peek)
                .foregroundStyle(p.faint)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: group.open ? "chevron.down" : "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(p.faint)
        }
        .padding(.vertical, 11)
        .padding(.horizontal, 16)
        .contentShape(Rectangle())
        .rowSurface(RowShape(kind: group.open ? .groupTop : .solo), selected: selected, palette: p)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(group.label), \(group.items.count) \(group.items.count == 1 ? "reminder" : "reminders")"))
        .accessibilityValue(Text(group.open ? "Expanded" : "Collapsed"))
        .accessibilityAddTraits(.isButton)
    }
}
