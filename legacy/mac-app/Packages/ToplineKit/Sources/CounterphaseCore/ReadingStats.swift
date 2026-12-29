import Foundation

/// Where the reading happened: the app's areas. Mirrors the shell's tabs (`ShellTab`).
public enum ReadingArea: String, Codable, Sendable, CaseIterable, Hashable, Identifiable {
    case brief, mail, agenda, agents, feeds, readingList

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .brief: "Brief"
        case .mail: "Mail"
        case .agenda: "Agenda"
        case .agents: "Agents"
        case .feeds: "Feeds"
        case .readingList: "Reading list"
        }
    }

}

/// A reading stretch ends at the idle deadline. Sampling advances the accounting cursor,
/// while only interaction moves the deadline.
public struct ReadingSession: Sendable {
    public static let idleCutoff: TimeInterval = 60

    private var cursor: Date?
    public private(set) var idleDeadline: Date?

    public init() {}

    public mutating func begin(at now: Date) {
        cursor = now
        idleDeadline = now.addingTimeInterval(Self.idleCutoff)
    }

    public mutating func sample(at now: Date) -> DateInterval? {
        guard let cursor, let idleDeadline else { return nil }
        let end = min(now, idleDeadline)
        if now >= idleDeadline {
            self = Self()
        } else if end > cursor {
            self.cursor = end
        }
        guard end > cursor else { return nil }
        return DateInterval(start: cursor, end: end)
    }

    public mutating func interact(at now: Date) -> DateInterval? {
        let interval = sample(at: now)
        begin(at: now)
        return interval
    }

    public mutating func end(at now: Date) -> DateInterval? {
        let interval = sample(at: now)
        self = Self()
        return interval
    }
}

/// One bucket of reading: a local day, one area, one category, whole seconds. `category` is a `MailCategory` raw value,
/// or "" for reading that has no mail category (the Brief, Feeds, Agenda, Agents, the Reading list).
public struct ReadingStat: Sendable, Hashable, Identifiable {
    public var day: String
    public var area: ReadingArea
    public var category: String
    public var seconds: Int

    public init(day: String, area: ReadingArea, category: String = "", seconds: Int) {
        self.day = day
        self.area = area
        self.category = category
        self.seconds = max(0, seconds)
    }

    public var id: String { day + "|" + area.rawValue + "|" + category }
}

/// Aggregation over buckets. Pure, so the widget's sums and the chart's series are tested without a database.
public enum ReadingStats {
    /// A local day as "yyyy-MM-dd" in the reader's calendar.
    public static func day(_ date: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// The last `count` day keys ending at `now`, oldest first.
    public static func lastDays(_ count: Int, endingAt now: Date, calendar: Calendar) -> [String] {
        let start = calendar.startOfDay(for: now)
        return (0..<count).reversed().compactMap { offset in
            calendar.date(byAdding: .day, value: -offset, to: start).map { day($0, calendar: calendar) }
        }
    }

    /// Seconds per area.
    public static func byArea(_ stats: [ReadingStat]) -> [ReadingArea: Int] {
        Dictionary(grouping: stats, by: \.area).mapValues { $0.reduce(0) { $0 + $1.seconds } }
    }

    /// Seconds per category, leaving out the empty ("no category") bucket.
    public static func byCategory(_ stats: [ReadingStat]) -> [String: Int] {
        Dictionary(grouping: stats.filter { !$0.category.isEmpty }, by: \.category)
            .mapValues { $0.reduce(0) { $0 + $1.seconds } }
    }

    /// Total seconds per day across areas and categories, one entry per day (zero where there was no reading).
    public static func series(_ stats: [ReadingStat], days: [String]) -> [Int] {
        var byDay: [String: Int] = [:]
        for s in stats { byDay[s.day, default: 0] += s.seconds }
        return days.map { byDay[$0] ?? 0 }
    }

    /// Attribute a viewing interval to each local day it crosses, including daylight-saving transitions.
    public static func split(_ interval: DateInterval, calendar: Calendar) -> [(day: String, seconds: TimeInterval)] {
        var start = interval.start
        var parts: [(day: String, seconds: TimeInterval)] = []
        while start < interval.end, let dayInterval = calendar.dateInterval(of: .day, for: start) {
            let end = min(dayInterval.end, interval.end)
            guard end > start else { break }
            parts.append((day(start, calendar: calendar), end.timeIntervalSince(start)))
            start = end
        }
        return parts
    }

    /// Keep Gregorian day keys sortable while using the reader's local time zone.
    public static func localCalendar(timeZone: TimeZone = .autoupdatingCurrent) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }
}

public enum StatsMailAction: String, Sendable, CaseIterable {
    case sent, archived, deleted
}

public struct MailActionStat: Sendable, Equatable {
    public let day: String
    public let action: StatsMailAction
    public let count: Int

    public init(day: String, action: StatsMailAction, count: Int) {
        self.day = day
        self.action = action
        self.count = count
    }
}

public struct StatsSnapshot: Sendable, Equatable {
    public let reading: [ReadingStat]
    public let mail: [MailActionStat]

    public init(reading: [ReadingStat] = [], mail: [MailActionStat] = []) {
        self.reading = reading
        self.mail = mail
    }
}
