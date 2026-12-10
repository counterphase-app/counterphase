// The runway's pieces: a day column at its size (full, summary, sliver), the rows of the full day (the Brief's agenda
// style), and the "Later" column of week and month tiles. Colour cues: an event takes its calendar's colour, teal is a
// reminder, amber a parcel, coral what is overdue or clashing.

import SwiftUI
import CounterphaseCore

enum UpcomingColour {
    static func of(_ item: UpcomingItem, _ p: APPalette) -> Color {
        if item.isPast { return base(item, p).opacity(0.4) }       // done or ended: the colour stays, quietly
        return base(item, p)
    }

    private static func base(_ item: UpcomingItem, _ p: APPalette) -> Color {
        if item.overdue { return p.overdue }
        switch item.kind {
        case .event, .allDay: return eventColour(item.color, p)
        case .reminder: return p.today
        case .parcel: return ChipHue.amber.color(p)
        case .followUp: return p.mail
        }
    }

    static func eventColour(_ hex: String, _ p: APPalette) -> Color {
        guard hex.count == 7, hex.hasPrefix("#"), let rgb = UInt32(hex.dropFirst(), radix: 16) else { return ChipHue.blue.color(p) }
        return Color(hex: rgb)
    }
}

// MARK: - Day column

struct UpcomingDayColumn: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: UpcomingModel
    var day: UpcomingDay
    var zoom: UpcomingZoom

    var body: some View {
        let isToday = day.offset == 0
        let shape = RoundedRectangle(cornerRadius: zoom == .sliver ? 12 : 14, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            header(isToday: isToday)
            switch zoom {
            case .full: fullBody
            case .summary: summaryBody.padding(.horizontal, 10).padding(.top, 8)
            case .sliver: sliverBody.padding(.top, 10)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(shape.fill(zoom == .full ? p.card : zoom == .summary ? p.card.opacity(p.isDark ? 0.75 : 0.85) : p.card2.opacity(0.7)))
        .overlay(shape.strokeBorder(zoom == .full ? p.today.opacity(0.45) : p.line, lineWidth: 1))
        .overlay(alignment: .top) {
            if isToday { UnevenRoundedRectangle(topLeadingRadius: 14, topTrailingRadius: 14).fill(p.today).frame(height: 3).padding(.horizontal, 1) }
        }
        .clipShape(shape)
        .modifier(ShadowIf(on: zoom == .full, p: p))
        .contentShape(shape)
        .onTapGesture { if zoom != .full { model.setFocus(day.offset) } }
        .help(zoom == .full ? "" : "Open \(UpcomingText.dayTitle(day, calendar: model.calendar)) (← →)")
        .accessibilityElement(children: zoom == .full ? .contain : .combine)
        .accessibilityLabel(Text(accessibilityText))
        .accessibilityAddTraits(zoom == .full ? .isSelected : .isButton)
    }

    private var accessibilityText: String {
        let title = UpcomingText.dayTitle(day, calendar: model.calendar)
        let span = UpcomingSpan.summarise(model.index, from: day.offset, to: day.offset + 1)
        let weather = model.extras.weather(on: day.start, calendar: model.calendar).map { ", " + $0.spoken } ?? ""
        let occasions = model.extras.occasions(on: day.start, calendar: model.calendar).map(\.name)
        return "\(title), \(span.countText)" + (day.hasClash ? ", events overlap" : "") + weather
            + (occasions.isEmpty ? "" : ", " + occasions.joined(separator: ", "))
    }

    // MARK: Header

    @ViewBuilder private func header(isToday: Bool) -> some View {
        let title = UpcomingText.dayTitle(day, calendar: model.calendar)
        let weather = model.extras.weather(on: day.start, calendar: model.calendar)
        let occasions = model.extras.occasions(on: day.start, calendar: model.calendar)
        switch zoom {
        case .full:
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title).font(.system(size: 18, weight: .semibold)).foregroundStyle(isToday ? p.today : p.ink).fixedSize()
                    Text(UpcomingText.daySubtitle(day, calendar: model.calendar)).font(.system(size: 12.5)).foregroundStyle(p.dim)
                        .lineLimit(1).fixedSize()
                    Spacer(minLength: 4)
                    if day.hasClash { ClashMark(pairs: day.clashPairs, labelled: true).fixedSize() }
                }
                if weather != nil || !occasions.isEmpty {
                    HStack(spacing: 10) {
                        if let weather { DayWeatherLabel(weather: weather, zoom: .full) }
                        if !occasions.isEmpty { OccasionChips(occasions: occasions) }
                        Spacer(minLength: 0)
                    }
                }
            }
            .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 8)
            .accessibilityAddTraits(.isHeader)
        case .summary:
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(isToday ? p.today : p.ink).lineLimit(1)
                    Spacer(minLength: 0)
                    if day.hasClash { ClashMark(pairs: day.clashPairs, labelled: false) }
                }
                Text(UpcomingText.daySubtitle(day, calendar: model.calendar)).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                if let weather { DayWeatherLabel(weather: weather, zoom: .summary).padding(.top, 3) }
                if !occasions.isEmpty { OccasionLine(occasions: occasions).padding(.top, 3) }
            }
            .padding(.horizontal, 10).padding(.top, 12)
        case .sliver:
            let (name, number) = UpcomingText.sliverName(day, calendar: model.calendar)
            VStack(spacing: 2) {
                Text(isToday ? "Today" : name).font(.system(size: isToday ? 10.5 : 11.5, weight: .semibold))
                    .foregroundStyle(isToday ? p.today : p.dim).lineLimit(1).minimumScaleFactor(0.8)
                Text(number).font(.system(size: 17, weight: .semibold).monospacedDigit()).foregroundStyle(isToday ? p.today : p.ink)
                if let weather { DayWeatherLabel(weather: weather, zoom: .sliver).padding(.top, 2) }
                if !occasions.isEmpty { OccasionMark(occasions: occasions).padding(.top, 2) }
                if day.hasClash { ClashMark(pairs: day.clashPairs, labelled: false).padding(.top, 2) }
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 12)
        }
    }

    // MARK: Full

    @State private var fullWidth: CGFloat = 520

    @ViewBuilder private var fullBody: some View {
        let layoutRows = AgendaTimedLayout.rows(from: day.timed)
        let allowPairs = fullWidth >= 440
        let content = VStack(alignment: .leading, spacing: 0) {
            if !model.isLoaded(day.offset) {
                Text("Reading Calendar…").font(.system(size: 12.5)).foregroundStyle(p.faint).padding(.horizontal, 14).padding(.vertical, 6)
            }
            if day.offset == 0 && !(model.index.stillDue.isEmpty && model.index.stillDueDone.isEmpty) { stillDue }
            if day.timed.isEmpty && day.anyTime.isEmpty && (day.offset != 0 || (model.index.stillDue.isEmpty && model.index.stillDueDone.isEmpty)) {
                Text(day.offset == 0 ? "Nothing else today." : "Nothing planned. A free day.")
                    .font(.system(size: 13.5)).foregroundStyle(p.dim)
                    .padding(.horizontal, 14).padding(.vertical, 10)
            }
            ForEach(layoutRows) { row in
                switch row {
                case .single(let item):
                    UpcomingFullRow(model: model, item: item, clash: day.clashes.contains(item.id))
                case .pair(let first, let second):
                    if allowPairs {
                        HStack(alignment: .top, spacing: 6) {
                            UpcomingFullRow(model: model, item: first, clash: day.clashes.contains(first.id), compactPair: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            UpcomingFullRow(model: model, item: second, clash: day.clashes.contains(second.id), compactPair: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.horizontal, 4)
                    } else {
                        UpcomingFullRow(model: model, item: first, clash: day.clashes.contains(first.id))
                        UpcomingFullRow(model: model, item: second, clash: day.clashes.contains(second.id))
                    }
                }
            }
            if let free = UpcomingBuckets.freeAfter(day, now: model.now(), calendar: model.calendar) {
                Label("Free after \(UpcomingText.hm(free, calendar: model.calendar))", systemImage: "sun.max")
                    .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                    .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 2)
                    .help("Nothing in the calendar after this")
            }
            if !day.anyTime.isEmpty {
                Text(day.offset == 0 ? "Any time today" : "Any time")
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
                    .help("All-day events, reminders without a time and parcels expected that day")
                VStack(spacing: 0) {
                    ForEach(day.anyTime) { item in UpcomingFullRow(model: model, item: item, clash: false) }
                }
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card2.opacity(0.6)))
                .padding(.horizontal, 8)
            }
        }
        .padding(.bottom, 12)
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { newWidth in
            if abs(newWidth - fullWidth) >= 2 { fullWidth = newWidth }
        }
        if staticRendering {
            content
        } else {
            ScrollViewReader { proxy in
                ScrollView(.vertical) { content }
                    .scrollIndicators(.never)
                    .onChange(of: model.selectedID) { _, id in
                        guard let id else { return }
                        withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(id) }
                    }
            }
        }
    }

    private var stillDue: some View {
        let all = model.index.stillDue
        let shown = all.prefix(UpcomingModel.stillDueCap)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle.fill").font(.system(size: 11.5)).foregroundStyle(p.overdue)
                Text("Still due").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.overdue)
                if !all.isEmpty {
                    Text("\(all.count)").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.overdue)
                        .padding(.horizontal, 6).background(Capsule().fill(p.overdue.opacity(0.14)))
                }
            }
            .padding(.horizontal, 16).padding(.top, 2).padding(.bottom, 4)
            .help("Overdue reminders and late parcels. There is no past to scroll back to: they wait here.")
            ForEach(shown) { item in UpcomingFullRow(model: model, item: item, clash: false) }
            if all.count > shown.count {
                Button("+\(all.count - shown.count) more in Reminders") { model.openRemindersApp() }
                    .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.overdue)
                    .padding(.horizontal, 16).padding(.vertical, 4)
            }
            ForEach(model.index.stillDueDone) { item in UpcomingFullRow(model: model, item: item, clash: false) }
            Rectangle().fill(p.line).frame(height: 1).padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 4)
        }
        .background(p.overdue.opacity(0.05))
    }

    // MARK: Summary

    private var summaryBody: some View {
        let cap = 6
        let timed = day.timed
        return VStack(alignment: .leading, spacing: 5) {
            if !model.isLoaded(day.offset) {
                Text("Reading…").font(.system(size: 12)).foregroundStyle(p.faint)
            } else if day.isEmpty {
                Text("Nothing planned").font(.system(size: 12.5)).foregroundStyle(p.faint)
            }
            ForEach(timed.prefix(cap)) { item in
                let notGoing = model.notGoing(item)
                HStack(spacing: 6) {
                    RoundedRectangle(cornerRadius: 1.5).fill(UpcomingColour.of(item, p).opacity(notGoing == nil ? 1 : 0.4)).frame(width: 3, height: 14)
                    Text(item.start.map { UpcomingText.hm($0, calendar: model.calendar) } ?? "")
                        .font(.system(size: 11.5).monospacedDigit())
                        .foregroundStyle(day.clashes.contains(item.id) && notGoing == nil ? p.overdue : p.dim)
                        .fixedSize()
                    Text(item.title).font(.system(size: 12.5, weight: .medium)).foregroundStyle(item.isPast || notGoing != nil ? p.dim : p.ink).lineLimit(1)
                        .strikethrough(item.isDone, color: p.dim.opacity(0.8))
                }
                .opacity(notGoing == nil ? 1 : 0.7)
                .help(item.title + (item.isDone ? " · done" : item.ended ? " · ended" : "") + (notGoing.map { " · " + $0 } ?? "")
                      + (item.detail.isEmpty ? "" : " · " + item.detail))
            }
            if timed.count > cap {
                Text("+\(timed.count - cap) more").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
            }
            let open = day.anyTime.filter { !$0.isDone }, done = day.anyTime.count - open.count
            if !day.anyTime.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "sun.horizon").font(.system(size: 10.5)).foregroundStyle(p.faint)
                    Text(open.map(\.title).joined(separator: ", ") + (done == 0 ? "" : (open.isEmpty ? "" : " · ") + "\(done) done"))
                        .font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
                }
                .padding(.top, 3)
                .help("Any time: " + day.anyTime.map { $0.title + ($0.isDone ? " (done)" : "") }.joined(separator: ", "))
            }
        }
    }

    // MARK: Sliver

    private var sliverBody: some View {
        let items = day.items
        let shown = items.prefix(10)
        return VStack(spacing: 5) {
            if model.isLoaded(day.offset) {
                ForEach(shown) { item in
                    Group {
                        if item.kind == .allDay {
                            Capsule().fill(UpcomingColour.of(item, p)).frame(width: 18, height: 6)
                        } else if item.isDone {
                            Circle().strokeBorder(UpcomingColour.of(item, p), lineWidth: 1.5).frame(width: 7, height: 7)
                        } else {
                            Circle().fill(UpcomingColour.of(item, p).opacity(model.notGoing(item) == nil ? 1 : 0.35)).frame(width: 7, height: 7)
                        }
                    }
                    .help(item.title + (item.isDone ? " (done)" : item.ended ? " (ended)" : model.notGoing(item) != nil ? " (not going)" : ""))
                }
                if items.count > shown.count {
                    Text("+\(items.count - shown.count)").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.dim)
                }
            } else {
                Text("…").foregroundStyle(p.faint)
            }
        }
        .frame(maxWidth: .infinity)
    }
}

private struct ShadowIf: ViewModifier {
    var on: Bool
    var p: APPalette
    func body(content: Content) -> some View { if on { content.apShadow(p) } else { content } }
}

/// The coral mark on a day where timed events overlap.
struct ClashMark: View {
    @Environment(\.apPalette) private var p
    var pairs: Int
    var labelled: Bool
    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: labelled ? 11 : 10))
            if labelled { Text(pairs == 1 ? "Clash" : "\(pairs) clashes").font(.system(size: 12, weight: .semibold)) }
        }
        .foregroundStyle(p.overdue)
        .padding(.horizontal, labelled ? 7 : 0).padding(.vertical, labelled ? 2 : 0)
        .background(Capsule().fill(p.overdue.opacity(labelled ? 0.12 : 0)))
        .help(pairs == 1 ? "Two events overlap" : "Events overlap \(pairs) times")
        .accessibilityLabel(Text(pairs == 1 ? "Two events overlap" : "\(pairs) overlaps"))
    }
}

// MARK: - Rows of the full day

/// Visual hierarchy for a day's rows while preserving strict chronological order:
/// one-time / standout events & reminders feel anchored and prominent; daily recurring habits and all-day background
/// items step back quietly so the real shape of the day reads at a glance.
enum UpcomingProminence: Equatable {
    case prominent
    case standard
    case quiet

    private static let routineReminderPhrases = [
        "go to bed", "bedtime", "weigh", "weighing", "vitamins", "take meds", "medication",
        "brush teeth", "floss", "drink water", "stretch", "mobility", "push-ups", "pushups",
        "walk the dog", "feed the", "take out the bins", "bins"
    ]

    static func of(_ item: UpcomingItem, hiddenFromBrief: Bool = false) -> UpcomingProminence {
        if item.isPast || item.isDone { return .quiet }
        if hiddenFromBrief { return .quiet }
        switch item.kind {
        case .allDay:
            // All-day / multi-day background banners stay quiet unless they look like a major named milestone.
            return .quiet
        case .parcel, .followUp:
            return .standard
        case .event:
            guard let e = item.event else { return .standard }
            let repeats = e.repeatDays.count
            if repeats >= 3 { return .quiet }        // daily / near-daily recurring habit
            if repeats == 2 { return .standard }     // occasional recurring (e.g. weekly class)
            // One-time timed event: prominent!
            return .prominent
        case .reminder:
            let lower = item.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if routineReminderPhrases.contains(where: { lower.contains($0) }) { return .quiet }
            return .prominent
        }
    }
}

extension UpcomingItem {
    /// The detail popover's subject; parcels have none.
    var detailSubject: ItemDetailSubject? {
        if let r = reminder { return .reminder(r, done: isDone) }
        if let e = event, kind == .event || kind == .allDay { return .event(e) }
        return nil
    }
}

extension View {
    /// The reminder's or event's detail popover on an Agenda row, open while it is `model.detailID`.
    @ViewBuilder func upcomingDetail(model: UpcomingModel, item: UpcomingItem) -> some View {
        if let subject = item.detailSubject {
            itemDetailPopover(isPresented: Binding(get: { model.detailID == item.id },
                                                   set: { if !$0, model.detailID == item.id { model.closeDetail() } }),
                              subject: subject, calendar: model.calendar, now: { model.now() },
                              actions: { model.detailActions(item) })
        } else {
            self
        }
    }
}

/// Pure layout rules for timed Agenda events: stepped visual height by duration and capped 2-column overlap pairs.
enum AgendaTimedLayout {
    enum Row: Identifiable {
        case single(UpcomingItem)
        case pair(UpcomingItem, UpcomingItem)

        var id: String {
            switch self {
            case .single(let item): item.id
            case .pair(let a, let b): "pair:\(a.id):\(b.id)"
            }
        }
    }

    /// Duration in minutes for a timed non-all-day event; nil for reminders or all-day items.
    static func durationMinutes(_ item: UpcomingItem) -> Int? {
        guard item.kind == .event, let start = item.start, let end = item.end, end > start else { return nil }
        return max(1, Int((end - start) / 60))
    }

    /// Discrete vertical breathing room so multi-hour events visually stand out without linear pixel-per-minute bloat.
    static func extraVerticalPadding(_ item: UpcomingItem) -> CGFloat {
        guard let mins = durationMinutes(item) else { return 0 }
        switch mins {
        case ..<46: return 0
        case 46..<120: return 4
        case 120..<240: return 10
        default: return 16
        }
    }

    /// Quiet duration label ("3 h", "5 h 30 m") shown on tall (2 h+) timed events.
    static func durationLabel(_ item: UpcomingItem) -> String? {
        guard let mins = durationMinutes(item), mins >= 120 else { return nil }
        let h = mins / 60, m = mins % 60
        return m == 0 ? "\(h) h" : "\(h) h \(m) m"
    }

    private static func overlaps(_ a: UpcomingItem, _ b: UpcomingItem) -> Bool {
        guard a.kind == .event, b.kind == .event,
              let aStart = a.start, let aEnd = a.end, let bStart = b.start, let bEnd = b.end,
              aEnd > aStart, bEnd > bStart else { return false }
        return aStart < bEnd && bStart < aEnd
    }

    /// Pairs isolated 2-event overlaps side-by-side; clusters of 3+ overlapping events stay cleanly stacked.
    static func rows(from timed: [UpcomingItem]) -> [Row] {
        var out: [Row] = []
        var i = 0
        while i < timed.count {
            let current = timed[i]
            if i + 1 < timed.count, overlaps(current, timed[i + 1]) {
                // Collect the whole connected overlap cluster starting at i.
                var end = i + 2
                var clusterMaxEnd = max(current.end ?? 0, timed[i + 1].end ?? 0)
                while end < timed.count,
                      timed[end].kind == .event,
                      let nextStart = timed[end].start, nextStart < clusterMaxEnd {
                    clusterMaxEnd = max(clusterMaxEnd, timed[end].end ?? clusterMaxEnd)
                    end += 1
                }
                if end - i == 2 {
                    out.append(.pair(current, timed[i + 1]))
                } else {
                    for idx in i..<end { out.append(.single(timed[idx])) }
                }
                i = end
            } else {
                out.append(.single(current))
                i += 1
            }
        }
        return out
    }
}

/// One row in the Brief's agenda style: colour bar, time column, title, quiet detail; the leave-by line under its event.
struct UpcomingFullRow: View {
    @Environment(\.apPalette) private var p
    var model: UpcomingModel
    var item: UpcomingItem
    var clash: Bool
    /// Side-by-side 2-column overlap mode: compact stacked time + title so both events stay readable.
    var compactPair = false
    @State private var hover = false
    var env = ItemCommandEnvironment()

    var body: some View {
        let selected = model.selectedID == item.id
        let now = Timestamp(model.now().timeIntervalSince1970)
        // A weekday rule keeps this occurrence off the Brief: listed, dimmed, "Not going", with no travel or clash cue.
        let notGoing = model.notGoing(item)
        // Hidden from the Brief by another rule (this one, its calendar): listed as usual, the reason on hover.
        let hiddenWhy = notGoing == nil ? model.hiddenWhy(item) : nil
        let clash = self.clash && notGoing == nil
        let travel = notGoing == nil && item.kind == .event && !item.isPast && (item.start ?? 0) > now
            ? item.event.flatMap { model.travel()[$0.id] } : nil
        let prominence = UpcomingProminence.of(item, hiddenFromBrief: notGoing != nil || hiddenWhy != nil)
        let barColor = UpcomingColour.of(item, p)
        let titleFont: Font = switch prominence {
        case .prominent: .system(size: 14, weight: .semibold)
        case .standard: .system(size: 13.5, weight: .medium)
        case .quiet: .system(size: 12.5, weight: .regular)
        }
        let titleColor: Color = (item.isPast || notGoing != nil || prominence == .quiet) ? p.dim : p.ink
        let barOpacity: Double = notGoing != nil ? 0.35 : (prominence == .quiet ? 0.45 : (prominence == .standard ? 0.85 : 1.0))
        let durationExtra = AgendaTimedLayout.extraVerticalPadding(item)
        let durationBadge = AgendaTimedLayout.durationLabel(item)
        VStack(alignment: .leading, spacing: compactPair ? 3 : 2) {
            if compactPair {
                HStack(spacing: 6) {
                    lead
                        .opacity(item.ended || notGoing != nil ? 0.55 : (prominence == .quiet ? 0.72 : 1))
                    if let durationBadge {
                        Text("· \(durationBadge)").font(.system(size: 11).monospacedDigit()).foregroundStyle(p.faint)
                    }
                    Spacer(minLength: 4)
                    if clash {
                        Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10)).foregroundStyle(p.overdue)
                            .help("Overlaps another event")
                    }
                }
                Text(item.title)
                    .font(titleFont).foregroundStyle(titleColor).lineLimit(2)
                    .strikethrough(item.isDone, color: p.dim.opacity(0.85))
                if !item.detail.isEmpty {
                    Text(item.detail).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                }
            } else {
            HStack(spacing: 10) {
                lead.frame(width: AgendaTime.width, alignment: .leading)
                    .opacity(item.ended || notGoing != nil ? 0.55 : (prominence == .quiet ? 0.72 : 1))
                // Ticked off: struck through in the secondary ink, which stays readable in light and dark.
                Text(item.title)
                    .font(titleFont).foregroundStyle(titleColor).lineLimit(1)
                    .strikethrough(item.isDone, color: p.dim.opacity(0.85))
                    .layoutPriority(1)
                if let durationBadge {
                    Text(durationBadge)
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundStyle(p.dim)
                        .padding(.horizontal, 6).padding(.vertical, 1.5)
                        .background(Capsule().fill(barColor.opacity(p.isDark ? 0.18 : 0.10)))
                        .fixedSize()
                }
                if !item.detail.isEmpty {
                    // The detail shows whole or shortened to a useful length, never as a lone "…".
                    ViewThatFits(in: .horizontal) {
                        Text(item.detail).fixedSize()
                        Text(item.detail).lineLimit(1).frame(minWidth: 70, maxWidth: 160, alignment: .leading)
                        Color.clear.frame(width: 0, height: 0)
                    }
                    .font(.system(size: 12.5)).foregroundStyle(p.faint)
                }
                if item.kind == .reminder, !item.isDone,
                   let shop = BuyReminderMatcher.resolve(title: item.title, orderHistory: LocalOrderHistory.shared.hints) {
                    BuyReminderPill(link: shop)
                }
                Spacer(minLength: 6)
                if clash {
                    Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10.5)).foregroundStyle(p.overdue)
                        .help("Overlaps another event")
                }
                if item.ended {
                    Text("Ended").font(.system(size: 11.5)).foregroundStyle(p.faint)
                } else if notGoing != nil || hiddenWhy != nil, hover || selected {
                    Button(notGoing != nil ? "Not going" : "Hidden from Brief") { model.showWhy(item) }
                        .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(p.faint).fixedSize()
                        .apHelp((model.hiddenRule(item).map(LearnedCopy.why) ?? "") + " Click to see the rule.")
                        .accessibilityLabel(Text("Why is this hidden?"))
                } else if let link = item.event?.url, !link.isEmpty, item.kind == .event {
                    CompactJoin(showKey: selected) { model.open(item) }
                }
                if let e = item.event, hover || selected {
                    // The hover set from the event's command list: the clock is Later, when it can move here.
                    ReminderHoverIcons(list: UpcomingEventCommands.list(e, item: item, model: model, services: env.services))
                }
                if item.isDone, hover || selected {
                    PillButton("Open", icon: .open, compact: true, help: "Open in Reminders (↵)") { model.open(item) }
                } else if let r = item.reminder, hover || selected {
                    HStack(spacing: 4) {
                        // The hover set from the reminder's command list: the clock is Later.
                        ReminderHoverIcons(list: UpcomingReminderCommands.list(r, item: item, model: model, services: env.services))
                        PillButton("Open", icon: .open, compact: true, help: "Open in Reminders (↵)") { model.open(item) }
                    }
                }
            }
            }
            if let travel {
                TravelLine(travel: travel, start: item.start ?? 0, now: now, calendar: model.calendar)
                    .padding(.leading, compactPair ? 0 : AgendaTime.width + 10)
            }
        }
        .padding(.vertical, (travel == nil ? (prominence == .prominent ? 2 : 0) : 6) + durationExtra)
        .modifier(AgendaRowFrame(bar: barColor.opacity(barOpacity), selected: selected, soon: false, hover: $hover))
        .background {
            if prominence == .prominent, !selected, !hover {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(barColor.opacity(p.isDark ? 0.08 : 0.05))
            }
        }
        .upcomingDetail(model: model, item: item)
        .id(item.id)
        .onTapGesture(count: 2) { model.open(item) }
        .onTapGesture { model.showDetail(item.id) }
        .contextMenu { menu }
        .task(id: item.id) { if let e = item.event, !item.isPast { await model.eventLater?.check(e) } }
        .help((notGoing ?? hiddenWhy).map { $0 + (helpText.isEmpty ? "" : " · " + helpText) } ?? helpText)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(accessibility + (notGoing == nil ? "" : ", not going")))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder private var lead: some View {
        switch item.kind {
        case .event:
            if let e = item.event { AgendaTime(event: e, calendar: model.calendar) }
        case .allDay:
            Text("All day").font(.system(size: 12.5)).foregroundStyle(p.dim)
        case .reminder where item.isDone:
            HStack(spacing: 8) {
                DoneTick(size: 18) { model.uncomplete(item.reminder) }
                Text(item.completedAt.map { UpcomingText.hm($0, calendar: model.calendar) } ?? "Done")
                    .font(.system(size: 12).monospacedDigit()).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                    .help(item.completedAt.map { UpcomingText.doneWhen($0, now: model.now(), calendar: model.calendar) } ?? "Done")
            }
        case .reminder:
            HStack(spacing: 8) {
                TickButton(size: 18) { model.complete(item.reminder) }
                Text(reminderWhen)
                    .font(.system(size: 12, weight: item.overdue ? .semibold : .regular).monospacedDigit())
                    .foregroundStyle(item.overdue ? p.overdue : p.dim).lineLimit(1).fixedSize()
            }
        case .parcel:
            HStack(spacing: 6) {
                Image(systemName: "shippingbox.fill").font(.system(size: 12)).foregroundStyle(UpcomingColour.of(item, p))
                Text(item.overdue ? "Late" : "Arriving").font(.system(size: 12, weight: item.overdue ? .semibold : .regular))
                    .foregroundStyle(item.overdue ? p.overdue : p.dim)
            }
        case .followUp:
            HStack(spacing: 6) {
                Image(systemName: item.followUp?.mode == .action ? "bell" : ActionCommand.track.symbol).font(.system(size: 12))
                    .foregroundStyle(UpcomingColour.of(item, p))
                Text(item.overdue ? "Due" : (item.followUp?.mode == .action ? "Remind" : "Check"))
                    .font(.system(size: 12, weight: item.overdue ? .semibold : .regular))
                    .foregroundStyle(item.overdue ? p.overdue : p.dim)
            }
        }
    }

    /// "16:00", "Any time", or for a reminder from an earlier day when it was due: "Yesterday", "8 Nov".
    private var reminderWhen: String {
        if let r = item.reminder, let due = r.due, model.index.stillDue.contains(where: { $0.id == item.id }) {
            let text = r.dueText.isEmpty ? UpcomingText.formatter("d MMM", model.calendar).string(from: Date(timeIntervalSince1970: TimeInterval(due))) : r.dueText
            return text.prefix(1).uppercased() + text.dropFirst()
        }
        return item.start.map { UpcomingText.hm($0, calendar: model.calendar) } ?? "Any time"
    }

    @ViewBuilder private var menu: some View {
        if let r = item.reminder {
            ItemCommandMenu(UpcomingReminderCommands.list(r, item: item, model: model, services: env.services), showsKeys: true) {
                if let f = model.followUpForReminder(r.id) { Button("Open mail") { model.openFollowUp(f) } }
            }
        } else if item.kind == .parcel {
            Button("Open the order mail (↵)") { model.open(item) }
        } else if let f = item.followUp {
            Button("Open mail (↵)") { model.open(item) }
            Button("Done: stop tracking (x)") { model.finishFollowUp(f) }
        } else if let e = item.event {
            let list = UpcomingEventCommands.list(e, item: item, model: model, services: env.services)
            if model.hiddenRule(item) != nil {
                ItemCommandMenu(list, showsKeys: true) { Button("Why is this hidden?") { model.showWhy(item) } }
            } else {
                ItemCommandMenu(list, showsKeys: true)
            }
        }
    }

    private var helpText: String {
        switch item.kind {
        case .event: [item.ended ? "Ended" : "", item.event?.location ?? "", item.event?.calendar ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        case .allDay: "All day" + (item.detail.isEmpty ? "" : " · " + item.detail)
        case .reminder where item.isDone:
            ([item.completedAt.map { UpcomingText.doneWhen($0, now: model.now(), calendar: model.calendar) } ?? "Done", item.detail]
             .filter { !$0.isEmpty }.joined(separator: " · ")) + " · click the tick to mark it not done"
        case .reminder: item.reminder.map { [$0.list, $0.repeats ? "repeats" : "", $0.note].filter { !$0.isEmpty }.joined(separator: " · ") } ?? ""
        case .parcel: item.overdue ? "Expected earlier and not marked received" : "Expected this day · " + item.detail
        case .followUp: (item.overdue ? "Check-in passed · " : "") + item.detail + " · ↵ opens the mail"
        }
    }

    private var accessibility: String {
        var parts = [item.title]
        if let s = item.start { parts.append("at " + UpcomingText.hm(s, calendar: model.calendar)) }
        if item.kind == .allDay { parts.append("all day") }
        if item.isDone { parts.append("done") } else if item.overdue { parts.append(item.kind == .parcel ? "late" : "overdue") }
        if item.ended { parts.append("ended") }
        if clash { parts.append("overlaps another event") }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Later: week and month tiles

struct UpcomingLaterColumn: View {
    @Environment(\.apPalette) private var p
    var model: UpcomingModel
    var tiles: [RunwaySlot]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Later").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                .padding(.horizontal, 4).padding(.top, 12)
                .help("The rest of the month by week, then month by month. Open one to bring its days forward.")
                .accessibilityAddTraits(.isHeader)
            ForEach(tiles) { slot in UpcomingTile(model: model, slot: slot) }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

private func tileHelp(_ title: String, _ holidays: [Occasion]) -> String {
    let lines = holidays.map(OccasionStyle.help)
    return (["Open \(title): its days come forward"] + lines).joined(separator: "\n")
}

struct UpcomingTile: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: UpcomingModel
    var slot: RunwaySlot

    var body: some View {
        let span = model.span(slot)
        let holidays = model.holidays(in: slot)
        let isMonth = if case .month = slot { true } else { false }
        let title = isMonth ? UpcomingText.monthName(start: slot.start, today: model.index.today, calendar: model.calendar)
            : UpcomingText.weekRange(start: slot.start, end: slot.end, today: model.index.today, calendar: model.calendar)
        Button { model.openTile(slot) } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: isMonth ? 13.5 : 12.5, weight: .semibold)).foregroundStyle(isMonth ? p.ink : p.dim).lineLimit(1)
                if !span.complete && span.isEmpty {
                    Text("Reading…").font(.system(size: 12)).foregroundStyle(p.faint)
                } else {
                    if let m = span.milestone {
                        HStack(alignment: .firstTextBaseline, spacing: 5) {
                            Circle().fill(UpcomingColour.of(m.item, p)).frame(width: 6, height: 6).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                            Text(UpcomingText.milestone(m, today: model.index.today, calendar: model.calendar))
                                .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Text(span.countText).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                    if !holidays.isEmpty { OccasionLine(occasions: holidays) }
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(hover ? p.card : p.card.opacity(0.7)))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(tileHelp(title, holidays))
        .accessibilityLabel(Text("\(title), \(span.countText)" + (span.milestone.map { ", " + UpcomingText.milestone($0, today: model.index.today, calendar: model.calendar) } ?? "")))
    }
}

/// An Agenda reminder's commands, from the shared reminder list: Done (or Mark not done), Later, Open in Reminders, then
/// Counterphase's verbs. The hover, right-click and the Item menu read it.
@MainActor enum UpcomingReminderCommands {
    static func list(_ r: ReminderItem, item: UpcomingItem, model: UpcomingModel, services: ItemCommandServices) -> ItemCommandList {
        ReminderCommands.list(r, done: item.isDone, actions: ReminderCommands.Actions(
            done: { model.complete(r) },
            later: { model.beginLater(r) },
            open: { model.open(item) },
            reopen: { model.uncomplete(r) },
            delete: model.deleteOffer(item) == nil ? nil : { model.beginDelete(item) }), services: services)
    }
}

/// An Agenda event's commands, from the shared event list: Join (with a link), Later (when it can move here), Open in
/// Calendar, then Counterphase's verbs. The hover, right-click and the Item menu read it.
@MainActor enum UpcomingEventCommands {
    static func list(_ e: BriefEvent, item: UpcomingItem, model: UpcomingModel, services: ItemCommandServices) -> ItemCommandList {
        let offer = model.deleteOffer(item)
        return EventCommands.list(e, timeZone: model.calendar.timeZone, actions: EventCommands.Actions(
            join: e.url.isEmpty ? nil : { model.open(item) },
            later: model.offersLater(item) ? { model.beginEventLater(item) } : nil,
            hide: { model.hideEvent(e) },
            openInCalendar: { model.openURL(UpcomingModel.calendarAppURL) },
            delete: offer == nil ? nil : { model.beginDelete(item) }, guest: offer?.guest ?? false), services: services)
    }
}
