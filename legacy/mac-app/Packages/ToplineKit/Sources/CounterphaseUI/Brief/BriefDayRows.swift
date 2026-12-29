// The day's own rows at the top of Today (owner, 4 December 2026: "The Brief: what changes your day today"). A thing
// reaches the Brief by itself on the day it matters and leaves by itself afterwards; nothing is pinned. At most one row
// per kind:
// - Parcels: Tracking's Arriving group (due today or tomorrow, out for delivery, late, ready to collect). Four parcels
//   are one row ("3 parcels today, 1 tomorrow"); received or delivered leaves at once.
// - Trips: a flight from the side panel's Trips on its day, with the destination's weather when Agenda knows the trip
//   and Open-Meteo is allowed. A flight already in your calendar today is not repeated (its event row is there).
// - Countdowns: a countdown on its day ("Today: Lisbon trip"). Counting up never shows.
// A click opens the kind's side-panel section; right-click has "Not on the Brief" (the same switch as Settings).
// The selection is pure so tests pin it.

import SwiftUI
import CounterphaseCore

public enum BriefDayRowKind: String, Sendable, Hashable, CaseIterable, Identifiable {
    case trips, parcels, countdowns
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .trips: "Trips"
        case .parcels: "Parcels"
        case .countdowns: "Countdowns"
        }
    }

    /// Settings' hover text.
    public var help: String {
        switch self {
        case .trips: "Your flight on the day you travel: one row in Today, with the weather where you land when Agenda knows the trip."
        case .parcels: "Parcels arriving today or tomorrow, late or ready to collect: one row in Today. The rest stay in Tracking."
        case .countdowns: "A countdown on its day: one row in Today. On other days it stays in the side panel."
        }
    }

    /// Where a click goes.
    public var section: ExtrasSection {
        switch self {
        case .trips: .trips
        case .parcels: .tracking
        case .countdowns: .countdowns
        }
    }

    var symbol: String {
        switch self {
        case .trips: "airplane"
        case .parcels: "shippingbox.fill"
        case .countdowns: "hourglass"
        }
    }
}

/// One day row: the kind's glyph, a short time word, the line, a faint detail and the hover.
public struct BriefDayRow: Identifiable, Sendable, Hashable {
    public var kind: BriefDayRowKind
    /// "14:05", "Today", "Tomorrow", "Late".
    public var time: String
    public var title: String
    public var detail: String
    public var help: String
    /// Parcel rows carry the matching trackers so clicking opens the email directly (or picks one when there are several).
    public var parcels: [TrackingCard] = []
    public var id: String { "day:" + kind.rawValue }
}

public enum BriefDayRows {
    /// The rows in screen order (trips, parcels, countdowns), the switched-off kinds left out.
    public static func rows(chips: [BriefChipSpec], parcels: [TrackingCard], events: [BriefEvent], days: [DayKey: DayWeather],
                            off: Set<BriefDayRowKind>, now: Date, calendar: Calendar) -> [BriefDayRow] {
        var out: [BriefDayRow] = []
        if !off.contains(.trips), let r = flight(chips: chips, events: events, days: days, now: now, calendar: calendar) { out.append(r) }
        if !off.contains(.parcels), let r = Self.parcels(parcels, now: now, calendar: calendar) { out.append(r) }
        if !off.contains(.countdowns), let r = countdown(chips: chips, now: now, calendar: calendar) { out.append(r) }
        return out
    }

    // MARK: Parcels

    enum ParcelDay: Int, Comparable {
        case late, collect, today, tomorrow
        static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
        var word: String {
            switch self {
            case .late: "late"
            case .collect: "to collect"
            case .today: "today"
            case .tomorrow: "tomorrow"
            }
        }
    }

    /// Where an Arriving card stands today; nil for anything else (on the way later, delivered, a return, or stale > 7 days late).
    static func day(_ card: TrackingCard, now: Date, calendar: Calendar) -> ParcelDay? {
        let t = card.tracker
        guard !card.delivered, t.kind != "return" else { return nil }
        let today = PyDate.from(timestamp: Timestamp(now.timeIntervalSince1970), in: calendar.timeZone)
        if let eta = PyDate(iso: t.eta), today.days - eta.days > 7 { return nil }
        if card.late { return .late }
        if t.rank == 4 { return t.status == "Ready to collect" ? .collect : .today }
        guard let eta = PyDate(iso: t.eta) else { return nil }
        switch eta.days - today.days {
        case 0: return .today
        case 1: return .tomorrow
        default: return eta.days < today.days ? .late : nil
        }
    }

    static func parcels(_ cards: [TrackingCard], now: Date, calendar: Calendar) -> BriefDayRow? {
        let found = cards.compactMap { c in day(c, now: now, calendar: calendar).map { (c, $0) } }
            .sorted { $0.1 < $1.1 }
        guard let first = found.first else { return nil }
        let clickHint = found.count == 1 ? "\nClick to open the email." : "\nClick to choose a parcel email."
        let help = found.map { c, d in "\(c.title): \(phrase(d))" + (c.tracker.carrier.isEmpty ? "" : " (\(c.tracker.carrier))") }
            .joined(separator: "\n") + clickHint
        let matched = found.map(\.0)
        // The time word is the day: "Tomorrow" only when nothing is due today; "Late" only for one late parcel.
        let time = found.allSatisfy { $0.1 == .tomorrow } ? "Tomorrow" : found.count == 1 && first.1 == .late ? "Late" : "Today"
        if found.count == 1 {
            let (c, d) = first
            let title: String
            switch d {
            case .late: title = "\(c.title) is late"
            case .collect: title = "\(c.title) is ready to collect"
            case .today: title = c.tracker.rank == 4 ? "\(c.title) is out for delivery" : "\(c.title) arrives"
            case .tomorrow: title = "\(c.title) arrives"
            }
            return BriefDayRow(kind: .parcels, time: time, title: title, detail: c.tracker.carrier, help: help, parcels: matched)
        }
        // "3 parcels today, 1 tomorrow, 1 late"
        let counts = Dictionary(grouping: found, by: { $0.1 }).mapValues { $0.count }
        let order: [ParcelDay] = [.today, .tomorrow, .collect, .late]
        let present = order.filter { counts[$0] != nil }
        var words: [String] = []
        for (i, d) in present.enumerated() {
            let n = counts[d] ?? 0
            let noun = n == 1 ? "parcel" : "parcels"
            words.append(i == 0 ? "\(n) \(noun) \(d.word)" : "\(n) \(d.word)")
        }
        let title: String = words.joined(separator: ", ")
        return BriefDayRow(kind: .parcels, time: time, title: title, detail: "", help: help, parcels: matched)
    }

    static func phrase(_ d: ParcelDay) -> String {
        switch d {
        case .late: "late"
        case .collect: "ready to collect"
        case .today: "arriving today"
        case .tomorrow: "arriving tomorrow"
        }
    }

    // MARK: Trips

    /// A flight item dated today, unless the same flight is already a calendar event today.
    static func flight(chips: [BriefChipSpec], events: [BriefEvent], days: [DayKey: DayWeather], now: Date, calendar: Calendar) -> BriefDayRow? {
        let todays = events.filter { calendar.isDate(Date(timeIntervalSince1970: TimeInterval($0.start)), inSameDayAs: now) }
        let flights = chips.filter { c in
            guard c.kind == .flight, let d = c.date, let day = BriefChipDates.moment(date: d, time: nil, calendar: calendar),
                  calendar.isDate(day, inSameDayAs: now), let number = FlightNumber(c.flight ?? "") else { return false }
            return !todays.contains { inCalendar(number, $0.title) }
        }
        .sorted { ($0.time ?? "99") < ($1.time ?? "99") }
        guard let first = flights.first else { return nil }
        let names = flights.map { c in
            let number = FlightNumber(c.flight ?? "")?.display ?? ""
            return c.label.map { "\($0) · \(number)" } ?? "Flight \(number)"
        }
        let title = flights.count == 1 ? names[0] : "\(flights.count) flights today: " + flights.compactMap { FlightNumber($0.flight ?? "")?.display }.joined(separator: ", ")
        var detail: [String] = []
        var help = flights.map { FlightText.dateValue($0, now: now, calendar: calendar).help }.joined(separator: "\n")
        if flights.count == 1, first.time != nil {
            let v = FlightText.dateValue(first, now: now, calendar: calendar).text
            if v != "flown" && v != "today" { detail.append(v) }
        }
        if let d = days[DayKey.of(now, calendar: calendar)], let f = d.awayForecast, let name = d.awayName {
            detail.append("\(name) \(f.highText) \(f.condition.lowercased())")
            help += "\n\(name): \(f.detail). Weather data by Open-Meteo.com"
        }
        return BriefDayRow(kind: .trips, time: first.time ?? "Today", title: title, detail: detail.joined(separator: " · "),
                           help: help + "\nOpens Trips in the side panel.")
    }

    /// "Flight to Lisbon (TP 1351)" names TP1351.
    static func inCalendar(_ number: FlightNumber, _ title: String) -> Bool {
        let squashed = title.uppercased().replacingOccurrences(of: " ", with: "")
        return squashed.contains(number.display.uppercased().replacingOccurrences(of: " ", with: ""))
    }

    // MARK: Countdowns

    static func countdown(chips: [BriefChipSpec], now: Date, calendar: Calendar) -> BriefDayRow? {
        let today = chips.filter { c in
            guard c.kind == .countdown, c.since != true, let d = c.date,
                  let day = BriefChipDates.moment(date: d, time: nil, calendar: calendar) else { return false }
            return calendar.isDate(day, inSameDayAs: now)
        }
        guard let first = today.first else { return nil }
        let names = today.map(\.displayLabel)
        let title = "Today: " + (names.count == 1 ? names[0] : names.dropLast().joined(separator: ", ") + " and " + names.last!)
        let time = today.count == 1 ? (first.time ?? "Today") : "Today"
        return BriefDayRow(kind: .countdowns, time: time, title: title, detail: "",
                           help: "The day your countdown counted to.\nOpens Countdowns in the side panel.")
    }
}

extension BriefModel {
    /// Today's day rows, from the chips, Tracking's Arriving group and today's events.
    func dayRows(now: Date) -> [BriefDayRow] {
        let events: [BriefEvent] = if case .events(let e) = inputs.calendar { e } else { content.events }
        return BriefDayRows.rows(chips: settings.chips, parcels: arrivals(), events: events, days: settings.days,
                                 off: settings.dayRowsOff, now: now, calendar: calendar)
    }

    /// "Not on the Brief": the kind stops joining Today (the side panel is unchanged). Settings → Brief turns it back on.
    func dayRowOff(_ kind: BriefDayRowKind) {
        settings.dayRowsOff.insert(kind)
        chipActions?.dayRowOff(kind)
    }
}

/// A day row, drawn like an agenda row: the kind's glyph where the tick goes, the time word, the line and a faint detail.
struct BriefDayRowView: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var row: BriefDayRow
    @State private var hover = false
    @State private var parcelPicker = false

    var tint: Color {
        switch row.kind {
        case .trips, .countdowns: p.voice
        case .parcels: p.today
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: row.kind.symbol).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 18, height: 18)
                .accessibilityHidden(true)
            Text(row.time).font(.system(size: 12.5).monospacedDigit()).foregroundStyle(row.time == "Late" ? p.overdue : p.dim)
                .lineLimit(1).fixedSize()
                .frame(width: AgendaTime.width, alignment: .leading)
            Text(row.title).font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                .layoutPriority(1)
            if !row.detail.isEmpty {
                Text(row.detail).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
            }
            Spacer(minLength: 8)
        }
        .modifier(AgendaRowFrame(bar: tint, selected: false, soon: false, hover: $hover))
        .onTapGesture { handleTap() }
        .popover(isPresented: $parcelPicker, arrowEdge: .bottom) { parcelMenu }
        .contextMenu {
            if row.kind == .parcels, !row.parcels.isEmpty {
                if row.parcels.count == 1 {
                    Button("Open email") { model.navigate(.tracker(row.parcels[0].tracker)) }
                } else {
                    ForEach(row.parcels) { card in
                        Button("Open email: \(card.title)") { model.navigate(.tracker(card.tracker)) }
                    }
                }
                Divider()
            }
            Button("Open \(row.kind.section.title)") { model.navigate(.sidePanel(row.kind.section)) }
            Divider()
            Button("Not on the Brief") { model.dayRowOff(row.kind) }
                .help("Stop showing this kind on the Brief. It stays in the side panel.")
        }
        .help(row.help)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text([row.time, row.title, row.detail].filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityAddTraits(.isButton)
    }

    private func handleTap() {
        if row.kind == .parcels {
            if row.parcels.count == 1 {
                model.navigate(.tracker(row.parcels[0].tracker))
                return
            }
            if row.parcels.count > 1 {
                parcelPicker = true
                return
            }
        }
        model.navigate(.sidePanel(row.kind.section))
    }

    private var parcelMenu: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(row.parcels) { card in
                Button {
                    parcelPicker = false
                    model.navigate(.tracker(card.tracker))
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "envelope").font(.system(size: 11)).foregroundStyle(p.today)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(card.title).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                            Text(parcelSubline(card)).font(.system(size: 11.5)).foregroundStyle(card.late ? p.overdue : p.dim).lineLimit(1)
                        }
                        Spacer(minLength: 8)
                    }
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            Divider().padding(.vertical, 4)
            Button {
                parcelPicker = false
                model.navigate(.sidePanel(.tracking))
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "shippingbox").font(.system(size: 11)).foregroundStyle(p.dim)
                    Text("Open Tracking in side panel").font(.system(size: 12)).foregroundStyle(p.dim)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(8)
        .frame(minWidth: 240, maxWidth: 320)
    }

    private func parcelSubline(_ card: TrackingCard) -> String {
        var parts: [String] = []
        if let d = BriefDayRows.day(card, now: model.now(), calendar: model.calendar) {
            parts.append(BriefDayRows.phrase(d))
        }
        if !card.tracker.carrier.isEmpty { parts.append(card.tracker.carrier) }
        return parts.joined(separator: " · ")
    }
}
