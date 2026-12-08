// Where each chip shows (owner, 4 December 2026): "The Brief: what changes your day today. The side panel: tools and
// glances you choose." The stored chip list (`prefs.brief.chips`, or counterphase.toml's `[[brief.chips]]`) is never
// rewritten for this; placement is decided when drawing. The first weather chip is the Brief's weather; the local clock
// is the time on the date line; every other chip is an item in the side-panel section of its kind. Nothing can be
// pinned to the Brief.

import Foundation

/// The side panel's glance sections, in the order the old top bar used (clocks, weather, money, dates and trips).
public enum SideGlance: String, Sendable, Hashable, Codable, CaseIterable, Identifiable {
    case clocks, weather, markets, countdowns, trips

    public var id: String { rawValue }

    /// The chip kinds a section holds, in the order its "+" offers them.
    public var kinds: [BriefChipKind] {
        switch self {
        case .clocks: [.worldClock]
        case .weather: [.weather]
        case .markets: [.currency, .crypto, .stock]
        case .countdowns: [.countdown]
        case .trips: [.flight]
        }
    }

    /// The plural the "moved to the side panel" line uses ("Your clocks and rates are in the side panel now").
    public var noun: String {
        switch self {
        case .clocks: "clocks"
        case .weather: "weather places"
        case .markets: "rates"
        case .countdowns: "countdowns"
        case .trips: "flights"
        }
    }
}

extension BriefChipKind {
    /// The section a chip of this kind goes to when it is not on the Brief. The local clock has none (it is the time
    /// on the date line).
    public var glance: SideGlance? {
        switch self {
        case .clock: nil
        case .weather: .weather
        case .worldClock: .clocks
        case .currency, .crypto, .stock: .markets
        case .countdown: .countdowns
        case .flight: .trips
        }
    }
}

/// Where one chip is drawn.
public enum ChipPlacement: Sendable, Hashable {
    /// The Brief's weather chip beside the greeting.
    case briefWeather
    /// The local clock: the time after the date ("Friday 4 December · 11:42"), as text.
    case dateLine
    /// An item in a side-panel section.
    case side(SideGlance)
}

public enum BriefChipPlacement {
    /// The placement of each chip, by id. The first weather chip in the list is the Brief's; later ones are places in
    /// the Weather section.
    public static func placements(_ chips: [BriefChipSpec]) -> [String: ChipPlacement] {
        var out: [String: ChipPlacement] = [:]
        var weatherSeen = false
        for c in chips {
            switch c.kind {
            case .clock: out[c.id] = .dateLine
            case .weather where !weatherSeen:
                weatherSeen = true
                out[c.id] = .briefWeather
            default:
                if let g = c.kind.glance { out[c.id] = .side(g) }
            }
        }
        return out
    }

    /// The Brief's weather chip: the first weather chip.
    public static func briefWeather(_ chips: [BriefChipSpec]) -> BriefChipSpec? { chips.first { $0.kind == .weather } }

    /// A section's items, in your order.
    public static func items(_ glance: SideGlance, in chips: [BriefChipSpec]) -> [BriefChipSpec] {
        let place = placements(chips)
        return chips.filter { place[$0.id] == .side(glance) }
    }

    /// The sections with at least one item.
    public static func glances(_ chips: [BriefChipSpec]) -> Set<SideGlance> {
        Set(placements(chips).values.compactMap { if case .side(let g) = $0 { g } else { nil } })
    }

    /// The one-time line for someone whose top bar held more than the clock and weather: "Your clocks and rates are in
    /// the side panel now." Nil when nothing moved.
    public static func movedLine(_ chips: [BriefChipSpec]) -> String? {
        let moved = SideGlance.allCases.filter(glances(chips).contains)
        guard !moved.isEmpty else { return nil }
        let nouns = moved.map(\.noun)
        let list = nouns.count == 1 ? nouns[0] : nouns.dropLast().joined(separator: ", ") + " and " + nouns.last!
        return "Your \(list) are in the side panel now."
    }

    /// Moves a section item one place up (-1) or down (+1) among the items of the same section; other chips keep their
    /// places.
    public static func move(_ id: String, by delta: Int, in list: inout [BriefChipSpec]) {
        guard let i = list.firstIndex(where: { $0.id == id }), let j = neighbour(of: id, by: delta, in: list) else { return }
        list.swapAt(i, j)
    }

    /// Reorders a section item to the position of another item in the same section (drag-and-drop).
    public static func reorder(_ id: String, to targetID: String, in list: inout [BriefChipSpec]) {
        guard id != targetID else { return }
        let place = placements(list)
        guard let mine = place[id], case .side = mine, place[targetID] == mine,
              let from = list.firstIndex(where: { $0.id == id }),
              let to = list.firstIndex(where: { $0.id == targetID }) else { return }
        let item = list.remove(at: from)
        list.insert(item, at: to)
    }

    public static func canMove(_ id: String, by delta: Int, in list: [BriefChipSpec]) -> Bool { neighbour(of: id, by: delta, in: list) != nil }

    static func neighbour(of id: String, by delta: Int, in list: [BriefChipSpec]) -> Int? {
        let place = placements(list)
        guard delta != 0, let i = list.firstIndex(where: { $0.id == id }), let mine = place[id], case .side = mine else { return nil }
        var j = i + (delta > 0 ? 1 : -1)
        while list.indices.contains(j) {
            if place[list[j].id] == mine { return j }
            j += delta > 0 ? 1 : -1
        }
        return nil
    }
}

/// The Brief's weather chip on a travel day: a second reading for the destination ("→ Lisbon 17°"), from Agenda's
/// day forecasts (a trip found in the calendar, a town far from home, Open-Meteo allowed). From 17:00 the day before
/// it shows tomorrow's ("→ Lisbon 17° tomorrow"). Nil on other days.
public enum TripWeatherNote {
    public static let eveningBefore = 17

    public static func note(days: [DayKey: DayWeather], now: Date, calendar: Calendar) -> (text: String, help: String)? {
        let today = DayKey.of(now, calendar: calendar)
        if let d = days[today], let f = d.awayForecast, let name = d.awayName {
            return ("→ \(name) \(f.highText)", "\(name) today\(d.away.map { " (\($0.reason))" } ?? ""): \(f.detail).")
        }
        guard calendar.component(.hour, from: now) >= eveningBefore,
              let d = days[today.adding(days: 1, calendar: calendar)], let f = d.awayForecast, let name = d.awayName else { return nil }
        return ("→ \(name) \(f.highText) tomorrow", "\(name) tomorrow\(d.away.map { " (\($0.reason))" } ?? ""): \(f.detail).")
    }
}
