import Foundation

/// Static description of a source type, shown in Settings and on badges.
public struct SourceDescriptor: Sendable, Hashable {
    public var id: SourceID
    public var kind: SourceKind
    public var displayName: String
    public var awareness: Awareness
    public init(id: SourceID, kind: SourceKind, displayName: String, awareness: Awareness) {
        self.id = id
        self.kind = kind
        self.displayName = displayName
        self.awareness = awareness
    }
}

/// Opaque resume point for incremental sync (IMAP UIDVALIDITY+UID, feed ETag, Mastodon since_id…).
/// The index stores it per source and hands it back on the next sync.
public struct SyncCursor: Codable, Hashable, Sendable {
    public var data: Data
    public init(_ data: Data) { self.data = data }
}

/// Result of one sync pass. Sources should return bounded batches; the scheduler calls again while `hasMore`.
public struct SyncBatch: Sendable {
    public var upserted: [Item]
    /// Items removed upstream (deleted mail, cancelled events). The index marks them gone.
    public var removed: [ItemID]
    public var cursor: SyncCursor?
    public var hasMore: Bool
    public init(upserted: [Item], removed: [ItemID] = [], cursor: SyncCursor?, hasMore: Bool = false) {
        self.upserted = upserted
        self.removed = removed
        self.cursor = cursor
        self.hasMore = hasMore
    }
}

public enum SourceError: Error, Sendable, Equatable {
    case notConnected
    case unauthorised(String)
    case permissionDenied(String)
    case unsupported(Verb?)
    case transient(String)
    case invalidResponse(String)
}

/// A connected upstream service. One actor per configured source, so sync and actions never race
/// within a source. See docs/contracts.md §Source.
public protocol Source: Actor {
    nonisolated var descriptor: SourceDescriptor { get }

    /// Establish a session and verify credentials/permissions. Idempotent.
    func connect() async throws

    /// Fetch changes since `cursor` (nil = initial sync; sources choose a sensible window, e.g. 30 days).
    /// Must not write to the index; returns items with default `insight` and `state`.
    func sync(since cursor: SyncCursor?) async throws -> SyncBatch

    /// Verbs that make sense for this item from this source.
    nonisolated func supportedVerbs(for item: Item) -> Set<Verb>

    /// How well this source mirrors `verb` in the real service for this item. Must be accurate:
    /// the UI uses it to tell the user when a change stays local.
    nonisolated func upstreamSupport(for verb: Verb, on item: Item) -> UpstreamSupport

    /// Perform an upstream side effect. Must be safe to retry (see `OutgoingMessage.idempotencyKey`).
    /// For `.localOnly` verbs, return `.completed` without doing anything.
    func perform(_ action: SourceAction, on item: Item) async throws -> ActionOutcome
}

/// Destinations receive items outside their source: Apple Reminders, Obsidian vault, a folder.
public protocol ReminderDestination: Sendable {
    /// Create a reminder linking back to the item. Returns the reminder's identifier.
    func createReminder(title: String, notes: String?, due: Date?, link: URL?) async throws -> String
}

public protocol NoteDestination: Sendable {
    /// Write a Markdown note (with YAML frontmatter) and return its file URL.
    func save(markdown: String, suggestedName: String, folder: String?) async throws -> URL
}
