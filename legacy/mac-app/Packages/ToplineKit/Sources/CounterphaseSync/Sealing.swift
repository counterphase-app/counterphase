// Every record is sealed on the device that writes it and opened on the one that reads it; the transport (CloudKit, a
// folder, memory) carries only blobs. ChaChaPoly (CryptoKit) under a 256-bit key the two devices share. The plan is to
// share that key through iCloud Keychain (a synchronisable item in a shared access group) with a QR code as the fallback;
// that needs entitlements the owner has to add (docs/ios-companion.md), so this file only defines the keyring and its
// storage protocol.
//
// The authenticated data binds the envelope's kind, record id, schema and key version to the ciphertext: a blob moved to
// another record, or a header edited, fails to open exactly like a flipped bit.

import Foundation
import CryptoKit

/// One symmetric key and its version. Versions only grow; a rotation makes version n+1.
public struct SyncKey: Sendable, Equatable {
    public let version: Int
    public let key: SymmetricKey

    public init(version: Int, key: SymmetricKey) {
        self.version = version
        self.key = key
    }

    public static func random(version: Int) -> SyncKey { SyncKey(version: version, key: SymmetricKey(size: .bits256)) }

    /// 8 hex characters of a hash of the key (plan §2.2), written in the clear on each envelope so two devices holding
    /// different keys say so plainly instead of reporting tampering. Reveals nothing usable about the key.
    public var id: String {
        var material = Data("counterphase-keyid|".utf8)
        key.withUnsafeBytes { material.append(contentsOf: $0) }
        return SHA256.hash(data: material).prefix(4).map { String(format: "%02x", $0) }.joined()
    }

    public static func == (a: SyncKey, b: SyncKey) -> Bool {
        a.version == b.version && a.key.withUnsafeBytes { ab in b.key.withUnsafeBytes { bb in ab.elementsEqual(bb) } }
    }
}

/// The current key, which seals, and older ones kept to open what was sealed before a rotation.
public struct SyncKeyring: Sendable, Equatable {
    public private(set) var current: SyncKey
    /// Older keys, newest first. `retained` of them are kept.
    public private(set) var previous: [SyncKey]
    public static let retained = 3

    public init(current: SyncKey, previous: [SyncKey] = []) {
        self.current = current
        self.previous = Array(previous.sorted { $0.version > $1.version }.prefix(Self.retained))
    }

    /// A first keyring: version 1.
    public static func generate() -> SyncKeyring { SyncKeyring(current: .random(version: 1)) }

    /// A new current key, one version up; the old one opens older records until `retained` rotations have passed.
    /// The Mac rotates and re-publishes its snapshots under the new key; the phone keeps opening pending acks.
    public func rotated() -> SyncKeyring {
        SyncKeyring(current: .random(version: current.version + 1), previous: [current] + previous)
    }

    /// The key for a version, if this keyring still has it.
    public func key(version: Int) -> SyncKey? {
        version == current.version ? current : previous.first { $0.version == version }
    }

    // MARK: Storage form

    /// The keyring as bytes for a Keychain item or a QR code. Holds the raw keys: never log it, never put it in a file
    /// beside the sealed records.
    public func exported() -> Data {
        let all = ([current] + previous).map { k in
            Stored(version: k.version, key: k.key.withUnsafeBytes { Data($0) }.base64EncodedString())
        }
        return (try? JSONEncoder().encode(StoredRing(format: 1, keys: all))) ?? Data()
    }

    public static func imported(_ data: Data) throws -> SyncKeyring {
        let ring = try JSONDecoder().decode(StoredRing.self, from: data)
        guard ring.format == 1 else { throw SealError.unreadableKeyring }
        let keys = try ring.keys.map { s -> SyncKey in
            guard let raw = Data(base64Encoded: s.key), raw.count == 32 else { throw SealError.unreadableKeyring }
            return SyncKey(version: s.version, key: SymmetricKey(data: raw))
        }.sorted { $0.version > $1.version }
        guard let first = keys.first else { throw SealError.unreadableKeyring }
        return SyncKeyring(current: first, previous: Array(keys.dropFirst()))
    }

    struct Stored: Codable { var version: Int; var key: String }
    struct StoredRing: Codable { var format: Int; var keys: [Stored] }
}

/// Where a device keeps its keyring. The real one is a synchronisable Keychain item in the shared access group (owner's
/// entitlements first); tests and the folder transport use `MemoryKeyringStore`.
public protocol SyncKeyringStore: Sendable {
    func load() async throws -> SyncKeyring?
    func save(_ ring: SyncKeyring) async throws
    func erase() async throws
}

public actor MemoryKeyringStore: SyncKeyringStore {
    private var ring: SyncKeyring?
    public init(_ ring: SyncKeyring? = nil) { self.ring = ring }
    public func load() async throws -> SyncKeyring? { ring }
    public func save(_ ring: SyncKeyring) async throws { self.ring = ring }
    public func erase() async throws { ring = nil }
}

public enum SealError: Error, Equatable, Sendable {
    /// The ciphertext, its tag or its header was changed, or it was sealed under another key with the same version.
    case tampered
    /// Sealed under a key version this keyring does not have (rotated out, or not yet received).
    case unknownKey(version: Int)
    /// Written by a newer build than this one reads.
    case newerSchema(Int)
    /// The envelope is for another kind of record.
    case wrongKind(expected: RecordKind, found: RecordKind)
    case unreadableKeyring
    /// Sealed under a key with the same version but another `keyID`: the two devices hold different keys (say so; do
    /// not report tampering).
    case otherKey(version: Int, found: String)
}

/// A sealed record as a transport stores it. Only `sealed` is secret. Kind, id, schema and key version are routing and
/// are authenticated; `keyID`, `state`, `stateBy` and `expires` are in the clear and not authenticated (plan §2.2, §4.3):
/// someone able to write to the owner's private database could stall or cancel an intent through them, never forge one.
public struct Envelope: Codable, Sendable, Hashable {
    public var kind: RecordKind
    public var recordID: String
    public var schema: Int
    public var keyVersion: Int
    /// When it was sealed, by the writer's clock. Transports may order by it; conflict rules use the record's own time.
    public var sealedAt: Date
    /// ChaChaPoly's combined form: nonce, ciphertext and tag.
    public var sealed: Data
    /// `SyncKey.id` of the sealing key; nil on envelopes from before 6 December 2026.
    public var keyID: String?
    /// Intents only: pending, claimed or withdrawn.
    public var state: IntentState?
    /// The device that set `state`.
    public var stateBy: String?
    /// When the Mac's janitor may delete it.
    public var expires: Date?

    public init(kind: RecordKind, recordID: String, schema: Int, keyVersion: Int, sealedAt: Date, sealed: Data,
                keyID: String? = nil, state: IntentState? = nil, stateBy: String? = nil, expires: Date? = nil) {
        self.kind = kind; self.recordID = recordID; self.schema = schema; self.keyVersion = keyVersion
        self.sealedAt = sealedAt; self.sealed = sealed
        self.keyID = keyID; self.state = state; self.stateBy = stateBy; self.expires = expires
    }

    /// The same envelope with another state: what a claim or a withdrawal saves.
    public func with(state: IntentState, by device: String) -> Envelope {
        var e = self
        e.state = state
        e.stateBy = device
        return e
    }

    /// The state that stands for an intent: `pending` when none was written (a phase 0 phone).
    public var stamp: IntentStamp { IntentStamp(state ?? .pending, by: stateBy ?? "") }

    /// What the tag covers besides the ciphertext.
    var authenticatedData: Data {
        let id = schema >= 2 ? "\(recordID.utf8.count):\(recordID)" : recordID
        return Data("counterphase-sync|\(kind.rawValue)|\(id)|\(schema)|\(keyVersion)".utf8)
    }
}

public enum Sealer {
    static func encoder() -> JSONEncoder {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .millisecondsSince1970
        e.outputFormatting = [.sortedKeys]
        return e
    }

    static func decoder() -> JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .millisecondsSince1970
        return d
    }

    /// Seals a record under the keyring's current key.
    public static func seal<R: SyncRecord>(_ record: R, with ring: SyncKeyring, at now: Date = Date(),
                                           schema: Int = SyncSchema.current) throws -> Envelope {
        let plain = try encoder().encode(record)
        var env = Envelope(kind: R.kind, recordID: record.recordID, schema: schema, keyVersion: ring.current.version,
                           sealedAt: now, sealed: Data(), keyID: ring.current.id)
        if R.kind == .actionIntent { env.state = .pending }
        let box = try ChaChaPoly.seal(plain, using: ring.current.key, authenticating: env.authenticatedData)
        env.sealed = box.combined
        return env
    }

    /// Opens an envelope as `R`, checking kind, schema and key version before the tag.
    public static func open<R: SyncRecord>(_ env: Envelope, as: R.Type, with ring: SyncKeyring) throws -> R {
        guard env.kind == R.kind else { throw SealError.wrongKind(expected: R.kind, found: env.kind) }
        guard env.schema <= SyncSchema.current else { throw SealError.newerSchema(env.schema) }
        guard let key = ring.key(version: env.keyVersion) else { throw SealError.unknownKey(version: env.keyVersion) }
        if let found = env.keyID, found != key.id { throw SealError.otherKey(version: env.keyVersion, found: found) }
        let plain: Data
        do {
            let box = try ChaChaPoly.SealedBox(combined: env.sealed)
            plain = try ChaChaPoly.open(box, using: key.key, authenticating: env.authenticatedData)
        } catch {
            throw SealError.tampered
        }
        return try decoder().decode(R.self, from: plain)
    }
}

/// Small digests for ids. Not secret; only stable and short.
public enum SyncDigest {
    public static func hex(_ s: String, length: Int = 64) -> String { hex(data: Data(s.utf8), length: length) }

    public static func hex(data: Data, length: Int = 64) -> String {
        String(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined().prefix(length))
    }
}
