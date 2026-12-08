// The seam between the CloudKit transport and CKSyncEngine (docs/proposals/2026-12-06-iphone-architecture.md §2.4): the
// transport's logic (the mirror, change tags, every failure) talks to this protocol, so all of it is tested with a fake
// engine and a fake server. The real engine (`CKSyncEngineDriver`) runs only on the owner's signed devices.
//
// Records cross the seam as `ServerRecord`: a sealed envelope plus the server's opaque bookkeeping (CloudKit's encoded
// system fields, which carry the change tag) and its modification time. Record names are "<kind>.<id>".

import Foundation
import CounterphaseSync

/// A record as the server holds it.
public struct ServerRecord: Sendable, Equatable {
    public var envelope: Envelope
    /// Opaque: the real driver's archived CKRecord system fields; the fake's version counter.
    public var systemFields: Data?
    public var modified: Date?

    public init(envelope: Envelope, systemFields: Data? = nil, modified: Date? = nil) {
        self.envelope = envelope; self.systemFields = systemFields; self.modified = modified
    }

    public var name: String { RecordName.make(envelope.kind, envelope.recordID) }
}

public enum RecordName {
    public static func make(_ kind: RecordKind, _ id: String) -> String { kind.rawValue + "." + id }

    /// Kind and id from "<kind>.<id>"; nil for a kind this build does not know.
    public static func parse(_ name: String) -> (RecordKind, String)? {
        guard let dot = name.firstIndex(of: "."), let kind = RecordKind(rawValue: String(name[..<dot])) else { return nil }
        return (kind, String(name[name.index(after: dot)...]))
    }
}

/// Why the server refused a save or a delete, reduced to what the transport acts on.
public enum EngineFailure: Error, Sendable, Equatable {
    /// The record changed on the server since our copy: here is the server's.
    case serverRecordChanged(ServerRecord?)
    /// The zone is not there (never made, or lost). Not by itself the owner's erasure (amendment 4).
    case zoneNotFound
    /// The owner deleted the zone from iCloud settings.
    case userDeletedZone
    /// The record is not on the server.
    case unknownItem
    case quotaExceeded
    /// The network or the service; the engine retries by itself.
    case transient
    case other(String)
}

public enum AccountEvent: Sendable, Equatable { case signedIn, signedOut, switched }

/// How the zone went away.
public enum ZoneLoss: Sendable, Equatable {
    /// Deleted through CloudKit: the Mac's "Erase iPhone data".
    case deleted
    /// Purged by the owner in iCloud settings.
    case purged
    /// Advanced Data Protection's encrypted data was reset: the server copy is gone, the account is the same.
    case encryptedDataReset
}

public enum EngineEvent: Sendable, Equatable {
    /// The engine's checkpoint. Persisted only once every change before it is on disk.
    case stateUpdate(Data)
    case account(AccountEvent)
    case fetched(modified: [ServerRecord], deleted: [String])
    case zoneDeleted(ZoneLoss)
    case sent(saved: [ServerRecord], failed: [SendFailure], deleted: [String], failedDeletes: [SendFailure])
    case zoneSaveFailed(EngineFailure)
}

public struct SendFailure: Sendable, Equatable {
    public var name: String
    public var failure: EngineFailure
    public init(_ name: String, _ failure: EngineFailure) { self.name = name; self.failure = failure }
}

/// What the transport asks of an engine. Pending changes are by record name; the engine asks the sink for the record
/// when it is ready to send.
public protocol SyncEngineDriving: AnyObject, Sendable {
    func queueSaves(_ names: [String])
    func queueDeletes(_ names: [String])
    func unqueueSaves(_ names: [String])
    func queueZoneSave()
    func pendingSaves() -> [String]
    func fetchChanges() async throws
    func sendChanges() async throws
}

/// The transport, as the engine sees it.
public protocol SyncEngineSink: AnyObject, Sendable {
    func handle(_ event: EngineEvent) async
    /// The record to save for a pending name, or nil when there is nothing to send (the engine then drops the name).
    func outgoing(_ name: String) async -> ServerRecord?
}

/// Where the engine's checkpoint is kept.
public protocol EngineStateStore: Sendable {
    func load() async throws -> Data?
    func save(_ data: Data) async throws
    func erase() async throws
}

public actor MemoryEngineStateStore: EngineStateStore {
    public private(set) var data: Data?
    public private(set) var saves = 0
    public init(_ data: Data? = nil) { self.data = data }
    public func load() async throws -> Data? { data }
    public func save(_ data: Data) async throws { self.data = data; saves += 1 }
    public func erase() async throws { data = nil }
}

/// A file beside the mirror, written atomically.
public actor FileEngineStateStore: EngineStateStore {
    public let url: URL
    public init(url: URL) { self.url = url }
    public func load() async throws -> Data? { try? Data(contentsOf: url) }
    public func save(_ data: Data) async throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try AtomicFile.write(data, to: url)
    }
    public func erase() async throws {
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}
