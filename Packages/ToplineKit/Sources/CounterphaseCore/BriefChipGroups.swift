// The Brief's top bar groups its chips by kind (owner, 3 December 2026): the time here first, then other clocks, then
// weather, then money, then the rest (countdowns, flights). Within a group your own order stands (Settings, the chip's
// Move left/right, or counterphase.toml's order); moving a chip only ever moves it within its group.

import Foundation

/// A chip's group on the bar, in bar order.
public enum BriefChipGroup: Int, Sendable, Hashable, CaseIterable, Comparable {
    case time, weather, money, other

    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }

    public var title: String {
        switch self {
        case .time: "Clocks"
        case .weather: "Weather"
        case .money: "Money"
        case .other: "Dates and trips"
        }
    }
}

extension BriefChipKind {
    public var group: BriefChipGroup {
        switch self {
        case .clock, .worldClock: .time
        case .weather: .weather
        case .currency, .crypto, .stock: .money
        case .countdown, .flight: .other
        }
    }

    /// The local clock leads its group whatever the order; the rest keep yours.
    var leadsGroup: Bool { self == .clock }
}

public enum BriefChipOrder {
    /// Items sorted by group (the local clock first in its group), keeping their own order within a group.
    public static func arranged<T>(_ items: [T], kind: (T) -> BriefChipKind) -> [T] {
        items.enumerated()
            .sorted { a, b in
                let ka = kind(a.element), kb = kind(b.element)
                return (ka.group.rawValue, ka.leadsGroup ? 0 : 1, a.offset) < (kb.group.rawValue, kb.leadsGroup ? 0 : 1, b.offset)
            }
            .map(\.element)
    }

    public static func arranged(_ specs: [BriefChipSpec]) -> [BriefChipSpec] { arranged(specs, kind: \.kind) }

    /// Whether `id` can move `delta` places (−1 left, +1 right) within its group of `list`.
    public static func neighbour(of id: String, by delta: Int, in list: [BriefChipSpec]) -> Int? {
        guard let i = list.firstIndex(where: { $0.id == id }), delta != 0 else { return nil }
        let me = list[i].kind
        guard !me.leadsGroup else { return nil }
        var j = i + (delta > 0 ? 1 : -1)
        while list.indices.contains(j) {
            let k = list[j].kind
            if k.group == me.group && !k.leadsGroup { return j }
            j += delta > 0 ? 1 : -1
        }
        return nil
    }
}
