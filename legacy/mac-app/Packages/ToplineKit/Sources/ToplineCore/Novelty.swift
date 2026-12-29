import Foundation

/// Which date a source supplied for an item's place in Today or Earlier (P3-N,
/// docs/design/whats-new-and-favourites.md). Recorded by the adapter; the index resolves it into
/// `Item.noveltyDate` when it stores the row.
public enum DateProvenance: String, Codable, Sendable, CaseIterable {
    /// The source did not say. The index uses `timestamp`, as before P3-N (calendar, reminders, media,
    /// fixtures).
    case unspecified
    /// Mail: when the provider received it (Gmail internal date, Graph receivedDateTime, IMAP INTERNALDATE).
    case received
    /// Mail without a receipt time: the sender's Date header.
    case sent
    /// Feeds and videos: the publisher's publication date.
    case published
    /// Feeds and videos without a publication date: the first valid Atom `updated` date. The index
    /// freezes it, so editing an old story never renews it.
    case updated
    /// Social: the original post's creation time, also for boosts and reposts.
    case posted
    /// A task provider supplied the creation time.
    case created
    /// No trustworthy date. On a source's first sync the row goes under Earlier as "Date unknown"; on
    /// a later sync the index records the local discovery time instead (`firstFound`).
    case unknown
    /// Set by the index only: an undated item first found on an incremental sync, dated by its
    /// immutable local discovery time ("First found today").
    case firstFound
    /// Trending snapshots: never new, never in a day group.
    case trending

    /// Whether the supplied date can be trusted as the item's own date.
    public var isTrusted: Bool {
        switch self {
        case .unspecified, .received, .sent, .published, .updated, .created, .posted, .firstFound: true
        case .unknown, .trending: false
        }
    }
}

/// The local civil day a snapshot uses: one clock reading and one calendar, the half-open interval
/// from the local start of day to the next (23 and 25 hour days included). Instants stay UTC.
public struct DayWindow: Hashable, Sendable {
    public let now: Date
    public let start: Date
    public let end: Date
    public let timeZone: TimeZone
    /// The local start of yesterday, by the calendar (23 and 25 hour days included).
    public let yesterdayStart: Date
    /// The local start of the week holding today, by the calendar's first weekday (L1). Equal to
    /// `start` when today begins the week.
    public let weekStart: Date

    public init(now: Date, calendar: Calendar = .current) {
        self.now = now
        timeZone = calendar.timeZone
        let interval = calendar.dateInterval(of: .day, for: now)
            ?? DateInterval(start: calendar.startOfDay(for: now), duration: 86_400)
        start = interval.start
        end = interval.end
        yesterdayStart = calendar.date(byAdding: .day, value: -1, to: interval.start)
            .map { calendar.startOfDay(for: $0) } ?? interval.start.addingTimeInterval(-86_400)
        weekStart = min(calendar.dateInterval(of: .weekOfYear, for: interval.start)?.start ?? interval.start, interval.start)
    }

    public init(now: Date, timeZone: TimeZone) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        self.init(now: now, calendar: calendar)
    }

    /// Today owns a row for the whole day it arrived or was published; a slightly future date (clock
    /// skew) still counts as today.
    public func isToday(_ date: Date?) -> Bool {
        guard let date else { return false }
        return date >= start
    }

    /// Seconds until the next local midnight, for the single rollover refresh.
    public var untilNextDay: TimeInterval { max(1, end.timeIntervalSince(now)) }

    /// Where an Earlier row's date falls (L1): yesterday, earlier this week, or older. Undated rows
    /// are older.
    public func earlierBand(_ date: Date?) -> EarlierBand {
        guard let date, date < start else { return .older }
        if date >= yesterdayStart { return .yesterday }
        if date >= weekStart { return .thisWeek }
        return .older
    }
}

/// Earlier's subgroups (L1): Yesterday, then This week, then an unlabelled remainder.
public enum EarlierBand: String, CaseIterable, Sendable {
    case yesterday, thisWeek, older

    /// The subgroup's label; nil for the unlabelled remainder.
    public var title: String? {
        switch self {
        case .yesterday: "Yesterday"
        case .thisWeek: "This week"
        case .older: nil
        }
    }
}

extension Item {
    /// Mail and newsletters default to the provider's read flag until the user makes a local choice.
    public var tracksUpstreamRead: Bool {
        sourceKind == .mail && (kind == .message || kind == .newsletter)
    }

    /// Seen means deliberately inspected. A local choice wins; otherwise mail follows the provider's
    /// read flag and every other source starts unseen.
    public var isSeen: Bool {
        if let local = state.seenOverride { return local }
        return tracksUpstreamRead ? !isUnreadUpstream : false
    }

    /// The date that places the item in a day group, or nil for "Date unknown". From the index this is
    /// the resolved `noveltyDate`; for an item straight from a source a missing `noveltyDate` means
    /// its `timestamp` unless the provenance says there is no trustworthy date.
    public var dayDate: Date? {
        if let noveltyDate { return noveltyDate }
        switch dateProvenance {
        case .unknown, .trending, .firstFound: return nil
        case .unspecified, .received, .sent, .published, .updated, .created, .posted: return timestamp
        }
    }

    /// Whether this item belongs to the Today group of `day`.
    public func isNew(on day: DayWindow) -> Bool {
        dateProvenance != .trending && day.isToday(dayDate)
    }
}

/// Why an item became seen. Only deliberate, single-item reasons may reach the provider, and only
/// with Settings → Mail → "Mark as read in your mail account" on. Bulk acknowledgement never does.
public enum SeenReason: String, Sendable {
    /// Inline expansion of a row's preview.
    case expand
    /// A user-initiated Open or hand-off.
    case open
    /// A user-selected reader stayed on screen for one continuous second.
    case dwell
    /// "Mark seen" or "Mark unseen" in the row menu.
    case menu
    /// "Mark today's N new as seen" or "Mark earlier as seen".
    case bulk

    public var isDeliberate: Bool { self != .bulk }
}
