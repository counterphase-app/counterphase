// Reference lists (owner, 2 December 2026: "suggested by the app and confirmed with one click"). Bucket List, Hikes
// and Packing List are collections, not tasks, so they leave Upcoming and fold into one quiet "Lists · N kept aside"
// line. Code proposes them (large, mostly undated, nothing repeats, nothing added lately); one click confirms. The
// roles live on this Mac only. A dated item in a reference list still shows on its day.

import Foundation
import CounterphaseCore
import CounterphaseMail

/// What a Reminders list is for.
public enum ListRole: String, Sendable, Codable, Hashable {
    /// Things to do: its undated items wait on the "No date yet" shelf.
    case task
    /// A collection kept aside: its undated items stay in Reminders.
    case reference
}

/// Where Show completed puts ticked-off reminders (3 December 2026).
public enum CompletedPlacement: String, Sendable, Codable, Hashable, CaseIterable {
    /// Struck through on their day.
    case inPlace
    /// Only in the Completed section under the runway.
    case section
    /// Both: the default once Show completed is on.
    case both

    public var title: String {
        switch self {
        case .inPlace: "In place"
        case .section: "In a Completed section"
        case .both: "Both"
        }
    }

    public var showsInPlace: Bool { self != .section }
    public var showsSection: Bool { self != .inPlace }
}

/// Where Upcoming's own choices are kept: list roles and Show completed. Local; nothing is written to Reminders.
@MainActor public protocol ListRoleStore: AnyObject {
    var roles: [String: ListRole] { get }
    func setRole(_ role: ListRole?, for list: String)
    /// The one-time suggestion was answered (Keep aside) or dismissed; it never shows again.
    var suggestionDone: Bool { get set }
    /// Show completed (⇧H). Off by default.
    var showCompleted: Bool { get set }
    var completedPlacement: CompletedPlacement { get set }
}

/// In memory: tests, previews and the fixture shell.
@MainActor public final class MemoryListRoles: ListRoleStore {
    public private(set) var roles: [String: ListRole]
    public var suggestionDone: Bool
    public var showCompleted = false
    public var completedPlacement = CompletedPlacement.both
    public init(_ roles: [String: ListRole] = [:], suggestionDone: Bool = false) { self.roles = roles; self.suggestionDone = suggestionDone }
    public func setRole(_ role: ListRole?, for list: String) { roles[list] = role }
}

/// The app's store: user defaults, under `counterphase.upcoming.*`.
@MainActor public final class DefaultsListRoles: ListRoleStore {
    static let rolesKey = "counterphase.upcoming.listRoles"
    static let doneKey = "counterphase.upcoming.referenceSuggestionDone"
    static let showCompletedKey = "counterphase.upcoming.showCompleted"
    static let placementKey = "counterphase.upcoming.completedPlacement"
    private let defaults: UserDefaults
    public private(set) var roles: [String: ListRole]

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let raw = defaults.dictionary(forKey: Self.rolesKey) as? [String: String] ?? [:]
        roles = raw.compactMapValues(ListRole.init(rawValue:))
    }

    public func setRole(_ role: ListRole?, for list: String) {
        roles[list] = role
        defaults.set(roles.mapValues(\.rawValue), forKey: Self.rolesKey)
    }

    public var suggestionDone: Bool {
        get { defaults.bool(forKey: Self.doneKey) }
        set { defaults.set(newValue, forKey: Self.doneKey) }
    }

    public var showCompleted: Bool {
        get { defaults.bool(forKey: Self.showCompletedKey) }
        set { defaults.set(newValue, forKey: Self.showCompletedKey) }
    }

    public var completedPlacement: CompletedPlacement {
        get { defaults.string(forKey: Self.placementKey).flatMap(CompletedPlacement.init(rawValue:)) ?? .both }
        set { defaults.set(newValue.rawValue, forKey: Self.placementKey) }
    }
}

public enum ReferenceLists {
    /// At least this many open items.
    public static let minimumSize = 8
    /// At least this share of them without a date.
    public static let undatedShare = 0.8
    /// Nothing added in this many days.
    public static let quietDays = 30

    /// Lists that look like collections, largest first: big, mostly undated, no repeating item, nothing added lately.
    public static func candidates(_ items: [ReminderItem], now: Timestamp) -> [String] {
        let byList = Dictionary(grouping: items.filter { !$0.list.isEmpty }, by: \.list)
        let quiet = now - quietDays * 86400
        return byList.compactMap { list, its -> (String, Int)? in
            guard its.count >= minimumSize, !its.contains(where: \.repeats) else { return nil }
            let undated = its.filter { ($0.due ?? 0) == 0 }.count
            guard Double(undated) >= undatedShare * Double(its.count) else { return nil }
            guard its.allSatisfy({ ($0.created ?? 0) < quiet }) else { return nil }
            return (list, its.count)
        }
        .sorted { a, b in a.1 != b.1 ? a.1 > b.1 : a.0.localizedStandardCompare(b.0) == .orderedAscending }
        .map(\.0)
    }

    /// What the suggestion card offers: candidates the owner has not given a role yet. Empty once answered.
    public static func suggestion(_ items: [ReminderItem], roles: [String: ListRole], done: Bool, now: Timestamp) -> [String] {
        guard !done else { return [] }
        return candidates(items, now: now).filter { roles[$0] == nil }
    }

    /// The lists kept aside, in name order: only the ones the owner confirmed (a suggestion alone changes nothing).
    public static func keptAside(_ items: [ReminderItem], roles: [String: ListRole]) -> [String] {
        Set(items.map(\.list)).filter { roles[$0] == .reference }
            .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }
}

/// The small "No date yet" shelf: undated, unsnoozed items from task lists, newest first, about seven visible.
public struct NoDateShelf: Sendable, Equatable {
    public static let cap = 7

    public var visible: [ReminderItem]
    /// The rest: "+N".
    public var more: Int

    public var isEmpty: Bool { visible.isEmpty }

    public static func build(_ items: [ReminderItem], roles: [String: ListRole], cap: Int = NoDateShelf.cap) -> NoDateShelf {
        let all = items.filter { ($0.due ?? 0) == 0 && ($0.later ?? 0) == 0 && roles[$0.list] != .reference }
            .sorted { a, b in (a.created ?? 0) != (b.created ?? 0) ? (a.created ?? 0) > (b.created ?? 0) : a.title < b.title }
        return NoDateShelf(visible: Array(all.prefix(cap)), more: max(0, all.count - cap))
    }
}

/// The Completed section under the runway (Show completed): reminders ticked off in the last 14 days, newest first,
/// in three groups (Today, This week, Older), the first `cap` rows visible and "Show more" for the rest.
public struct CompletedSection: Sendable, Equatable {
    public struct Group: Sendable, Equatable, Identifiable {
        public var title: String
        public var items: [CompletedReminder]
        public var id: String { title }
    }

    /// Rows shown before "Show more".
    public static let cap = 8

    public var groups: [Group]
    /// Rows hidden behind "Show more".
    public var more: Int

    public var isEmpty: Bool { groups.isEmpty }
    public var count: Int { groups.reduce(0) { $0 + $1.items.count } + more }

    /// Groups by the day completed: today; this week (Monday-first, before today); older (up to `days` days back).
    /// Anything older than `days` is dropped. `expanded` shows every row.
    public static func build(_ completed: [CompletedReminder], now: Date, calendar base: Calendar, days: Int = RemindersSource.completedDays,
                             cap: Int = CompletedSection.cap, expanded: Bool = false) -> CompletedSection {
        let cal = UpcomingBuckets.calendar(base)
        let today = cal.startOfDay(for: now)
        let oldest = cal.date(byAdding: .day, value: -(days - 1), to: today) ?? today
        let week = cal.dateInterval(of: .weekOfYear, for: today)?.start ?? today
        let sorted = completed.filter { Date(timeIntervalSince1970: TimeInterval($0.completed)) >= oldest }
            .sorted { a, b in a.completed != b.completed ? a.completed > b.completed : a.item.title < b.item.title }
        var left = expanded ? Int.max : cap
        var groups: [Group] = []
        var more = 0
        for (title, from, to) in [("Today", today, Date.distantFuture), ("This week", week, today), ("Older", oldest, week)] {
            let all = sorted.filter { c in
                let d = Date(timeIntervalSince1970: TimeInterval(c.completed))
                return d >= from && d < to
            }
            let shown = Array(all.prefix(max(0, left)))
            left -= shown.count
            more += all.count - shown.count
            if !shown.isEmpty { groups.append(Group(title: title, items: shown)) }
        }
        return CompletedSection(groups: groups, more: more)
    }
}
