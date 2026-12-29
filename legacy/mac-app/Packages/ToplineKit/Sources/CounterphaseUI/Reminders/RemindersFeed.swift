// The Reminders tab's hierarchy, a port of `buildRem()` in tools/nc/ui/app.js:
// Due now (tiles) → This week (compact rows) → one "Earlier · still wanted?" line → Held back by list → Later.
// Tiers, ranks and reasons come from `ReminderView` (CounterphaseCore); this only lays them out.

import Foundation
import CounterphaseCore

public enum ReminderSection: String, Sendable { case dueNow, thisWeek, held }

/// A collapsible line: "Earlier", a list such as "Shopping", or "Later".
public struct ReminderGroup: Equatable, Sendable {
    public var cat: String
    public var label: String
    public var items: [ReminderItem]
    /// The quiet text after the label: a summary, or the first few titles.
    public var peek: String
    public var hue: ChipHue
    public var open: Bool
}

public struct ReminderRow: Identifiable, Equatable, Sendable {
    /// Where a row sits inside an opened group, so the rows join the group line into one card.
    public enum Attachment: Equatable, Sendable { case none, middle, last }

    public enum Kind: Equatable, Sendable {
        case head(ReminderSection, empty: String?)
        case group(ReminderGroup)
        /// Due now: a tile with the tick circle, due pill, list chip, note and reason.
        case tile(ReminderItem)
        /// One line with a small tick; `solo` makes it its own rounded card (This week).
        case compact(ReminderItem, solo: Bool, attachment: Attachment)
    }

    public var id: String
    public var kind: Kind

    public var isSelectable: Bool { if case .head = kind { false } else { true } }

    public var item: ReminderItem? {
        switch kind {
        case .tile(let it), .compact(let it, _, _): it
        default: nil
        }
    }

    public var group: ReminderGroup? { if case .group(let g) = kind { g } else { nil } }
}

public enum RemindersFeed {
    public static let earlierCat = "rem:earlier"
    public static let laterCat = "rem:\u{0}later"

    static func isLater(_ i: ReminderItem) -> Bool { (i.later ?? 0) != 0 }

    /// - Parameter expanded: group keys (`cat`) that are open.
    public static func build(items: [ReminderItem], expanded: Set<String>) -> [ReminderRow] {
        var rows: [ReminderRow] = []
        let all = items.filter { !isLater($0) }

        func group(_ cat: String, _ label: String, _ list: [ReminderItem], peek: String? = nil, hue: ChipHue) {
            guard !list.isEmpty else { return }
            let open = expanded.contains(cat)
            rows.append(ReminderRow(id: "g:" + cat, kind: .group(ReminderGroup(
                cat: cat, label: label, items: list, peek: peek ?? titles(list), hue: hue, open: open))))
            guard open else { return }
            for (n, i) in list.enumerated() {
                rows.append(ReminderRow(id: "r:\(cat):\(i.id)", kind: .compact(i, solo: false, attachment: n == list.count - 1 ? .last : .middle)))
            }
        }

        let now = all.filter { $0.tier == .new }
        rows.append(ReminderRow(id: "h:new", kind: .head(.dueNow, empty: now.isEmpty ? "Nothing is due today." : nil)))
        rows += now.map { ReminderRow(id: "r:" + $0.id, kind: .tile($0)) }

        let week = all.filter { $0.tier == .recent }
        if !week.isEmpty {
            rows.append(ReminderRow(id: "h:recent", kind: .head(.thisWeek, empty: nil)))
            rows += week.map { ReminderRow(id: "r:" + $0.id, kind: .compact($0, solo: true, attachment: .none)) }
        }

        let earlier = all.filter { $0.tier == .earlier }
        group(earlierCat, "Earlier", earlier, peek: "\(earlier.count) long overdue, high priority or just added · still wanted?", hue: .grey)

        var lists: [String] = []
        for i in all where i.tier == .held && !lists.contains(i.list) { lists.append(i.list) }
        lists.sort { $0.localizedStandardCompare($1) == .orderedAscending }
        let later = items.filter(isLater)
        if !later.isEmpty || !lists.isEmpty { rows.append(ReminderRow(id: "h:rest", kind: .head(.held, empty: nil))) }
        for l in lists {
            group("rem:" + l, l.isEmpty ? "No list" : l, all.filter { $0.tier == .held && $0.list == l }, hue: .teal)
        }
        group(laterCat, "Later", later, hue: .violet)
        return rows
    }

    /// The rows while Reminders cannot be shown: one header with the reason.
    public static func notice(_ text: String) -> [ReminderRow] {
        [ReminderRow(id: "h:new", kind: .head(.dueNow, empty: text))]
    }

    /// The first four distinct titles.
    static func titles(_ list: [ReminderItem]) -> String {
        var names: [String] = []
        for i in list where !names.contains(i.title) {
            names.append(i.title)
            if names.count == 4 { break }
        }
        return names.joined(separator: ", ")
    }
}
