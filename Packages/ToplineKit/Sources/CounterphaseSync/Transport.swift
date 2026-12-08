// How sealed envelopes travel. A transport stores and lists blobs by kind and id; it never sees a key or a plain record.
// Phase 0 ships two: in memory (tests, previews) and a folder of files (tests, and the Mac's developer-only wiring). The
// CloudKit one (CounterphaseSyncCloudKit) compiles but waits on the owner's iCloud container.

import Foundation
import Synchronization

public protocol SyncTransport: Sendable {
    /// Stores the envelope, replacing any with the same kind and id.
    func put(_ envelope: Envelope) async throws
    /// Every envelope of a kind, oldest `sealedAt` first.
    func list(_ kind: RecordKind) async throws -> [Envelope]
    func get(_ kind: RecordKind, id: String) async throws -> Envelope?
    /// Removes one; removing what is not there is not an error.
    func delete(_ kind: RecordKind, id: String) async throws
}

public enum TransportError: Error, Equatable, Sendable {
    case unavailable(String)
    /// The record is not there (an intent already acknowledged and removed).
    case missing(String)
}

/// A transport that says when records arrive, so the Mac drains when an intent appears and the phone refreshes when a
/// snapshot does (plan §2.4), instead of polling.
public protocol ObservableTransport: SyncTransport {
    /// The kinds that changed, as they change. Each call gives a new stream; it ends when the caller stops iterating.
    func changes() async -> AsyncStream<Set<RecordKind>>
}

/// A transport that can move an intent out of `pending` conditionally (plan §4.3): of a claim by the Mac and a
/// withdrawal by the phone, the one the store accepts first stands, and the other learns the winner.
public protocol ConditionalTransport: SyncTransport {
    /// Moves intent `id` from `pending` to `state` for `device`, unless another move came first. Returns the stamp that
    /// stands. Repeating a move that already stood (a retry after a lost response) returns it again.
    /// Throws `TransportError.missing` when the intent is gone.
    func transition(_ id: String, to state: IntentState, by device: String) async throws -> IntentStamp
}

/// The rule every conditional transport applies to the stamp it holds.
public enum IntentTransition {
    /// What stands after asking to move `held` to `state` for `device`, and whether the store must write it.
    public static func resolve(held: IntentStamp, to state: IntentState, by device: String) -> (stands: IntentStamp, write: Bool) {
        if held.state == .pending { return (IntentStamp(state, by: device), true) }
        return (held, false)
    }
}

/// Fans change notices out to every open stream (every observable transport).
public final class ChangeFanout: Sendable {
    private let watchers = Mutex<[UUID: AsyncStream<Set<RecordKind>>.Continuation]>([:])

    public init() {}

    public func stream() -> (UUID, AsyncStream<Set<RecordKind>>) {
        let id = UUID()
        let (stream, continuation) = AsyncStream<Set<RecordKind>>.makeStream(bufferingPolicy: .bufferingNewest(16))
        continuation.onTermination = { [weak self] _ in self?.drop(id) }
        watchers.withLock { $0[id] = continuation }
        return (id, stream)
    }

    public func drop(_ id: UUID) {
        watchers.withLock { $0[id] = nil }
    }

    var watcherCount: Int { watchers.withLock { $0.count } }

    public func send(_ kinds: Set<RecordKind>) {
        guard !kinds.isEmpty else { return }
        let active = watchers.withLock { Array($0.values) }
        for continuation in active { continuation.yield(kinds) }
    }
}

// MARK: - Memory

public actor MemorySyncTransport: ObservableTransport, ConditionalTransport {
    private var records: [RecordKind: [String: Envelope]] = [:]
    /// Every put, in order (tests).
    public private(set) var puts: [Envelope] = []
    private let fanout = ChangeFanout()

    public init() {}

    public func put(_ envelope: Envelope) async throws {
        records[envelope.kind, default: [:]][envelope.recordID] = envelope
        puts.append(envelope)
        fanout.send([envelope.kind])
    }

    public func changes() async -> AsyncStream<Set<RecordKind>> {
        fanout.stream().1
    }

    public func transition(_ id: String, to state: IntentState, by device: String) async throws -> IntentStamp {
        guard let held = records[.actionIntent]?[id] else { throw TransportError.missing(id) }
        let (stands, write) = IntentTransition.resolve(held: held.stamp, to: state, by: device)
        if write {
            records[.actionIntent]?[id] = held.with(state: state, by: device)
            fanout.send([.actionIntent])
        }
        return stands
    }

    public func list(_ kind: RecordKind) async throws -> [Envelope] {
        (records[kind] ?? [:]).values.sorted { ($0.sealedAt, $0.recordID) < ($1.sealedAt, $1.recordID) }
    }

    public func get(_ kind: RecordKind, id: String) async throws -> Envelope? { records[kind]?[id] }

    public func delete(_ kind: RecordKind, id: String) async throws {
        guard records[kind]?[id] != nil else { return }
        records[kind]?[id] = nil
        fanout.send([kind])
    }

    /// Replaces a stored envelope's bytes as they are (tests: tampering, delivering twice).
    public func overwrite(_ envelope: Envelope) { records[envelope.kind, default: [:]][envelope.recordID] = envelope }
}

// MARK: - Folder

/// One JSON file per envelope under `<root>/<kind>/<sanitised id>.json`, written atomically. For tests and for trying the
/// Mac's side by hand; two devices sharing a folder (iCloud Drive, a synced folder) would work but is not a supported
/// path: the proposal chose CloudKit for that.
public actor FolderSyncTransport: ObservableTransport, ConditionalTransport {
    public let root: URL
    private let fm = FileManager.default
    private let fanout = ChangeFanout()

    public init(root: URL) { self.root = root }

    func folder(_ kind: RecordKind) -> URL { root.appendingPathComponent(kind.rawValue, isDirectory: true) }

    /// Ids are UUIDs or "current" today; anything else is reduced to safe characters so it can never leave the folder.
    static func fileName(_ id: String) -> String {
        let safe = id.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" ? Character($0) : "_" }
        let name = String(safe)
        return (name.isEmpty ? "_" : name) + ".json"
    }

    public func put(_ envelope: Envelope) async throws {
        let dir = folder(envelope.kind)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try Sealer.encoder().encode(envelope)
        try data.write(to: dir.appendingPathComponent(Self.fileName(envelope.recordID)), options: [.atomic])
        fanout.send([envelope.kind])
    }

    public func changes() async -> AsyncStream<Set<RecordKind>> { fanout.stream().1 }

    /// Conditional within this process (the actor serialises it). Two processes sharing a folder are not a supported path.
    public func transition(_ id: String, to state: IntentState, by device: String) async throws -> IntentStamp {
        guard let held = try await get(.actionIntent, id: id) else { throw TransportError.missing(id) }
        let (stands, write) = IntentTransition.resolve(held: held.stamp, to: state, by: device)
        if write { try await put(held.with(state: state, by: device)) }
        return stands
    }

    public func list(_ kind: RecordKind) async throws -> [Envelope] {
        let dir = folder(kind)
        guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { return [] }
        let decoder = Sealer.decoder()
        let out = names.filter { $0.hasSuffix(".json") }.compactMap { name -> Envelope? in
            guard let data = try? Data(contentsOf: dir.appendingPathComponent(name)) else { return nil }
            // An envelope of a kind this build does not know does not decode; one filed under the wrong folder is skipped.
            guard let env = try? decoder.decode(Envelope.self, from: data), env.kind == kind else { return nil }
            return env
        }
        return out.sorted { ($0.sealedAt, $0.recordID) < ($1.sealedAt, $1.recordID) }
    }

    public func get(_ kind: RecordKind, id: String) async throws -> Envelope? {
        let url = folder(kind).appendingPathComponent(Self.fileName(id))
        guard let data = try? Data(contentsOf: url) else { return nil }
        guard let env = try? Sealer.decoder().decode(Envelope.self, from: data), env.kind == kind else { return nil }
        return env
    }

    public func delete(_ kind: RecordKind, id: String) async throws {
        let url = folder(kind).appendingPathComponent(Self.fileName(id))
        if fm.fileExists(atPath: url.path) {
            try fm.removeItem(at: url)
            fanout.send([kind])
        }
    }
}

// MARK: - Typed helpers

extension SyncTransport {
    /// Seals and stores a record.
    public func publish<R: SyncRecord>(_ record: R, ring: SyncKeyring, at now: Date = Date()) async throws {
        try await put(Sealer.seal(record, with: ring, at: now))
    }

    /// Opens one record, or nil when it is not there.
    public func read<R: SyncRecord>(_ type: R.Type, id: String, ring: SyncKeyring) async throws -> R? {
        guard let env = try await get(R.kind, id: id) else { return nil }
        return try Sealer.open(env, as: R.self, with: ring)
    }
}
