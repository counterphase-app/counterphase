import Foundation

/// The family of upstream service an item came from. Drives the source badge and default verbs.
public enum SourceKind: String, Codable, Sendable, CaseIterable {
    case mail, calendar, reminders, rss, youtube, mastodon, bluesky, media, webPane
    /// Task apps beyond Apple Reminders (P3-K). Their items are `ItemKind.reminder`.
    case googleTasks, microsoftToDo, caldavTasks, tickTick
    /// GitHub notifications and the daily star digest (P4-G).
    case github
    /// Clips (P4-P): things the user pinned from outside the index, kept in the data folder's `clips/`.
    case clip
}

/// What the item is, independent of where it came from.
public enum ItemKind: String, Codable, Sendable, CaseIterable {
    case message      // personal or work email, DM
    case newsletter   // bulk mail worth reading, not answering
    case invite       // calendar invitation awaiting a response
    case event        // calendar event (already accepted or own)
    case post         // social post (Mastodon, Bluesky)
    case article      // RSS / web article
    case video        // YouTube and similar
    case track        // now playing / media
    case reminder     // an open task: Apple Reminders, Google Tasks, Microsoft To Do, CalDAV
    /// A service notification that points at work elsewhere: a GitHub review request, mention or check
    /// (P4-G). Not mail and not a post, so it stays out of the Mail and Social regions.
    case notification
    /// Something the user pinned from outside the index (P4-P): a page, a selection, a link. Local only.
    case clip
}

/// Whether the AI engine can read the source (API) or it is display only (web pane). PROJECT.md §4.
public enum Awareness: String, Codable, Sendable {
    case aiAware, displayOnly
}

public struct Person: Codable, Hashable, Sendable {
    public var name: String?
    /// Email address, handle (`@user@instance`), or DID. Whatever identifies the person in that source.
    public var address: String?
    public init(name: String? = nil, address: String? = nil) {
        self.name = name
        self.address = address
    }
    public var displayName: String { name ?? address ?? "Unknown" }
}

/// A WGS 84 point, e.g. an event's structured location. Additive (P2-C).
public struct GeoCoordinate: Codable, Hashable, Sendable {
    public var latitude: Double
    public var longitude: Double
    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

/// Calendar-specific facts. Present for `.event` and `.invite` items.
public struct EventInfo: Codable, Hashable, Sendable {
    public enum Response: String, Codable, Sendable { case needsAction, accepted, declined, tentative }
    public var startsAt: Date
    public var endsAt: Date
    public var isAllDay: Bool
    public var location: String?
    public var timeZoneID: String?
    public var myResponse: Response?
    public var organizer: Person?
    /// The location's coordinate when the calendar has one (EventKit `structuredLocation.geoLocation`).
    public var coordinate: GeoCoordinate?
    /// The calendar's display colour as sRGB `#RRGGBB`, when known.
    public var calendarColour: String?
    /// How many people besides the user are invited (EventKit `attendees`, minus the current user).
    /// Nil when the source does not say.
    public var attendeeCount: Int?
    /// An online meeting link (Teams, Zoom, Meet, Webex) found in the event's URL, location or notes.
    public var conferenceURL: URL?
    /// The free/busy status the calendar shows for the event (EventKit `availability`), when supported.
    public var availability: Availability?

    /// EventKit's free/busy status, without `notSupported` (that is nil).
    public enum Availability: String, Codable, Sendable { case busy, free, tentative, unavailable }

    public init(startsAt: Date, endsAt: Date, isAllDay: Bool = false, location: String? = nil,
                timeZoneID: String? = nil, myResponse: Response? = nil, organizer: Person? = nil,
                coordinate: GeoCoordinate? = nil, calendarColour: String? = nil, attendeeCount: Int? = nil,
                conferenceURL: URL? = nil, availability: Availability? = nil) {
        self.startsAt = startsAt
        self.endsAt = endsAt
        self.isAllDay = isAllDay
        self.location = location
        self.timeZoneID = timeZoneID
        self.myResponse = myResponse
        self.organizer = organizer
        self.coordinate = coordinate
        self.calendarColour = calendarColour
        self.attendeeCount = attendeeCount
        self.conferenceURL = conferenceURL
        self.availability = availability
    }
}

/// An item: the single unit every source produces and every view renders. See docs/contracts.md.
///
/// Field ownership is strict, because three writers touch the same row:
/// - **Source-owned** (everything except `insight` and `state`): written only by `Source.sync`.
/// - **Engine-owned** (`insight`): written only by the AI engine and enrichers.
/// - **User-owned** (`state`): written only by user verbs.
/// The index preserves the other owners' fields when one owner writes.
public struct Item: Identifiable, Codable, Hashable, Sendable {
    // Source-owned
    public var id: ItemID
    public var sourceID: SourceID
    public var sourceKind: SourceKind
    public var kind: ItemKind
    /// Upstream identifier: Message-ID, EventKit identifier, GUID, status URI…
    public var externalID: String
    /// Upstream thread or conversation, when the source has one.
    public var threadID: String?
    public var author: Person?
    public var recipients: [Person]
    public var title: String
    /// Plain-text body or excerpt. Sources strip HTML and may truncate; never more than ~64 KB.
    public var body: String
    /// Sent, published or start time. Used for ordering. A reminder's due date.
    public var timestamp: Date
    /// True when `timestamp` stands for a calendar day with no time of day, such as a reminder due
    /// on a date. The clock time is then the start of that day and means nothing on its own.
    public var timestampIsDateOnly: Bool
    public var event: EventInfo?
    public var hasAttachments: Bool
    /// Hand-off link to the best native tool (`message://`, `ical://`, post URL).
    public var deepLink: URL?
    /// Public web URL, when different from `deepLink`.
    public var webURL: URL?
    /// Upstream read/unread, where the source tracks it.
    public var isUnreadUpstream: Bool
    /// The date that places the item in Today or Earlier (P3-N), and where it came from. A source sets
    /// it when `timestamp` is not that date (a mail's receipt time, a post's original time behind a
    /// boost); nil means `timestamp`. Read back from the index, it is the resolved date: nil when the
    /// date is unknown.
    public var noveltyDate: Date?
    public var dateProvenance: DateProvenance
    /// Index-owned and immutable: when this installation first stored the item. Nil until stored.
    public var firstIndexedAt: Date?
    /// Favourite keys the adapter records at ingestion (P3-F). The configured feed URL, even when one
    /// adapter serves many feeds.
    public var feedURL: URL?
    /// The YouTube channel's stable ID (`UC…`), across display-name changes.
    public var channelID: String?
    /// The original author's stable identity behind reposts: a Bluesky DID or a Mastodon actor URI.
    public var authorID: String?

    // Engine-owned
    public var insight: ItemInsight

    // User-owned
    public var state: ItemState

    public init(source: SourceID, sourceKind: SourceKind, kind: ItemKind, externalID: String,
                threadID: String? = nil, author: Person? = nil, recipients: [Person] = [],
                title: String, body: String = "", timestamp: Date, timestampIsDateOnly: Bool = false,
                event: EventInfo? = nil,
                hasAttachments: Bool = false, deepLink: URL? = nil, webURL: URL? = nil,
                isUnreadUpstream: Bool = false, noveltyDate: Date? = nil,
                dateProvenance: DateProvenance = .unspecified, firstIndexedAt: Date? = nil,
                feedURL: URL? = nil, channelID: String? = nil, authorID: String? = nil,
                insight: ItemInsight = .init(), state: ItemState = .init()) {
        self.id = ItemID(source: source, externalID: externalID)
        self.sourceID = source
        self.sourceKind = sourceKind
        self.kind = kind
        self.externalID = externalID
        self.threadID = threadID
        self.author = author
        self.recipients = recipients
        self.title = title
        self.body = body
        self.timestamp = timestamp
        self.timestampIsDateOnly = timestampIsDateOnly
        self.event = event
        self.hasAttachments = hasAttachments
        self.deepLink = deepLink
        self.webURL = webURL
        self.isUnreadUpstream = isUnreadUpstream
        self.noveltyDate = noveltyDate
        self.dateProvenance = dateProvenance
        self.firstIndexedAt = firstIndexedAt
        self.feedURL = feedURL
        self.channelID = channelID
        self.authorID = authorID
        self.insight = insight
        self.state = state
    }
}

/// AI and enricher output for an item. Engine-owned.
public struct ItemInsight: Codable, Hashable, Sendable {
    /// One-line gist. May contain one `**bold**` span for the key fact; no other Markdown.
    public var gist: String?
    public var priority: Priority
    public var tags: [String]
    public var deadlines: [Deadline]
    public var chips: [ContextChip]
    /// Which prompt and model produced this, e.g. `triage@3 / claude-haiku-5-5`. For cache invalidation and evals.
    public var producedBy: String?
    public var computedAt: Date?
    public init(gist: String? = nil, priority: Priority = .unscored, tags: [String] = [],
                deadlines: [Deadline] = [], chips: [ContextChip] = [], producedBy: String? = nil,
                computedAt: Date? = nil) {
        self.gist = gist
        self.priority = priority
        self.tags = tags
        self.deadlines = deadlines
        self.chips = chips
        self.producedBy = producedBy
        self.computedAt = computedAt
    }
}

/// Ordered priority buckets. `unscored` means the fast tier has not run yet.
public enum Priority: Int, Codable, Sendable, Comparable, CaseIterable {
    case unscored = -1, low = 0, normal = 1, high = 2, urgent = 3
    public static func < (lhs: Priority, rhs: Priority) -> Bool { lhs.rawValue < rhs.rawValue }
}

public struct Deadline: Codable, Hashable, Sendable {
    public var date: Date
    /// What is due, e.g. "Reply", "Pay invoice", "Online check-in opens".
    public var label: String
    /// Hard deadlines (explicit dates in the text) vs inferred ones.
    public var isExplicit: Bool
    public init(date: Date, label: String, isExplicit: Bool) {
        self.date = date
        self.label = label
        self.isExplicit = isExplicit
    }
}

/// User-owned state. Never overwritten by sync or the engine.
public struct ItemState: Codable, Hashable, Sendable {
    public var isDone: Bool
    public var isPinned: Bool
    public var snoozedUntil: Date?
    /// Context snooze ("when I'm at home"); resolved by W2/W3 later. Free text for now.
    public var snoozeContext: String?
    /// The user's local seen choice (P3-N): nil until they make one, then it wins over the provider's
    /// read flag across syncs. `Item.isSeen` resolves it.
    public var seenOverride: Bool?
    /// When the user last made a deliberate seen choice; nil for one migrated from before P3-N.
    public var seenChangedAt: Date?
    /// Bumped on every seen change, so an undo only restores rows nobody changed since.
    public var seenRevision: Int
    public var savedAt: Date?
    public init(isDone: Bool = false, isPinned: Bool = false, snoozedUntil: Date? = nil,
                snoozeContext: String? = nil, seenOverride: Bool? = nil, seenChangedAt: Date? = nil,
                seenRevision: Int = 0, savedAt: Date? = nil) {
        self.isDone = isDone
        self.isPinned = isPinned
        self.snoozedUntil = snoozedUntil
        self.snoozeContext = snoozeContext
        self.seenOverride = seenOverride
        self.seenChangedAt = seenChangedAt
        self.seenRevision = seenRevision
        self.savedAt = savedAt
    }
}

extension Item {
    /// The `timestamp` of a task with no due date (P3-K): 31 December 9999, UTC, stored date-only, so
    /// undated tasks sort after dated ones and never read as overdue or due today.
    public static let undatedTaskTimestamp = Date(timeIntervalSince1970: 253_402_214_400)

    /// True for a task item that has no due date upstream.
    public var isUndatedTask: Bool { kind == .reminder && timestamp >= Self.undatedTaskTimestamp }
}
