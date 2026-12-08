// The local copy of the zone (docs/proposals/2026-12-06-iphone-architecture.md §2.4): envelopes on disk, one file per
// record, written atomically, with the store's own bookkeeping for each record (CloudKit's encoded system fields, so the
// next save carries the change tag) and the server's modification time. Reads come from the mirror; engine events write
// to it. Still sealed: a mirror file holds exactly what iCloud holds. Left out of device backups.
//
// Crash consistency: a record is written to a temporary file, flushed, then renamed over the old one, so a crash leaves
// the old record or the new one, never half of either. Temporary files left by a crash are removed on the next load.
// A file that cannot be read is removed and counted in `damaged`; the CloudKit transport then fetches from scratch.

import Foundation

/// One record in the mirror.
public struct MirrorEntry: Codable, Sendable, Equatable {
    public var envelope: Envelope
    /// The store's bookkeeping for this record (opaque here; CloudKit's encoded system fields).
    public var systemFields: Data?
    /// When the server last changed it. The phone judges age by this, never by comparing two device clocks.
    public var serverModified: Date?
    /// A local change the store has not confirmed yet.
    public var unsent: Bool

    public init(envelope: Envelope, systemFields: Data? = nil, serverModified: Date? = nil, unsent: Bool = false) {
        self.envelope = envelope; self.systemFields = systemFields; self.serverModified = serverModified; self.unsent = unsent
    }
}

public actor SyncMirror {
    public let root: URL
    private let fm = FileManager.default
    private var entries: [RecordKind: [String: MirrorEntry]] = [:]
    private var loaded = false
    /// Unreadable files removed by the last load (a damaged disk, or a file from an unknown build).
    public private(set) var damaged = 0
    /// Writes so far (tests).
    public private(set) var writes = 0
    /// Tests: makes the next write throw before anything reaches disk.
    private var failNextWrites = 0

    public init(root: URL) { self.root = root }

    // MARK: Reading

    /// Every record of a kind, oldest `sealedAt` first.
    public func list(_ kind: RecordKind) throws -> [MirrorEntry] {
        try loadIfNeeded()
        return (entries[kind] ?? [:]).values.sorted {
            ($0.envelope.sealedAt, $0.envelope.recordID) < ($1.envelope.sealedAt, $1.envelope.recordID)
        }
    }

    public func entry(_ kind: RecordKind, id: String) throws -> MirrorEntry? {
        try loadIfNeeded()
        return entries[kind]?[id]
    }

    public func all() throws -> [MirrorEntry] {
        try loadIfNeeded()
        return entries.values.flatMap(\.values)
    }

    /// The server time of the newest record of these kinds: "Synced 08:02" on the phone.
    public func newestServerTime(of kinds: Set<RecordKind>) throws -> Date? {
        try all().filter { kinds.contains($0.envelope.kind) }.compactMap(\.serverModified).max()
    }

    // MARK: Writing

    /// Stores the entry durably before returning.
    public func write(_ entry: MirrorEntry) throws {
        try loadIfNeeded()
        if failNextWrites > 0 {
            failNextWrites -= 1
            throw CocoaError(.fileWriteUnknown)
        }
        let dir = folder(entry.envelope.kind)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try Sealer.encoder().encode(entry)
        try AtomicFile.write(data, to: dir.appendingPathComponent(Self.fileName(entry.envelope.recordID)))
        entries[entry.envelope.kind, default: [:]][entry.envelope.recordID] = entry
        writes += 1
    }

    public func remove(_ kind: RecordKind, id: String) throws {
        try loadIfNeeded()
        let url = folder(kind).appendingPathComponent(Self.fileName(id))
        if fm.fileExists(atPath: url.path) { try fm.removeItem(at: url) }
        entries[kind]?[id] = nil
    }

    /// Everything: on sign-out, another account, or the owner's Erase.
    public func removeAll() throws {
        if fm.fileExists(atPath: root.path) { try fm.removeItem(at: root) }
        entries = [:]
        loaded = true
        damaged = 0
    }

    /// Tests: the next `count` writes fail before touching disk (a full disk, a crash mid-event).
    public func failWrites(_ count: Int) { failNextWrites = count }

    // MARK: Files

    func folder(_ kind: RecordKind) -> URL { root.appendingPathComponent(kind.rawValue, isDirectory: true) }

    /// A safe file name for any record id; ids that needed changing get a short hash so two ids never share a file.
    static func fileName(_ id: String) -> String {
        let safe = String(id.unicodeScalars.map {
            CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" ? Character($0) : "_"
        })
        if safe == id, !safe.isEmpty { return safe + ".json" }
        return (safe.isEmpty ? "_" : safe) + "~" + SyncDigest.hex(id, length: 10) + ".json"
    }

    private func loadIfNeeded() throws {
        guard !loaded else { return }
        loaded = true
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        AtomicFile.excludeFromBackup(root)
        let decoder = Sealer.decoder()
        var count = 0
        for kind in RecordKind.allCases {
            let dir = folder(kind)
            guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { continue }
            for name in names {
                let url = dir.appendingPathComponent(name)
                if AtomicFile.isTemporary(name) { try? fm.removeItem(at: url); continue }
                guard name.hasSuffix(".json") else { continue }
                guard let data = try? Data(contentsOf: url), let entry = try? decoder.decode(MirrorEntry.self, from: data),
                      entry.envelope.kind == kind else {
                    try? fm.removeItem(at: url)
                    count += 1
                    continue
                }
                entries[kind, default: [:]][entry.envelope.recordID] = entry
            }
        }
        damaged = count
    }
}

/// Write-then-rename, flushed, so a crash leaves the old file or the new one. Sealed data and plain local state only.
public enum AtomicFile {
    static let marker = ".tmp-"

    public static func write(_ data: Data, to url: URL) throws {
        let tmp = url.deletingLastPathComponent().appendingPathComponent(url.lastPathComponent + marker + UUID().uuidString)
        #if os(iOS)
        try data.write(to: tmp, options: [.completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: tmp)
        #endif
        do {
            let handle = try FileHandle(forWritingTo: tmp)
            try handle.synchronize()
            try handle.close()
            guard rename(tmp.path, url.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
        } catch {
            try? FileManager.default.removeItem(at: tmp)
            throw error
        }
    }

    public static func isTemporary(_ name: String) -> Bool { name.contains(marker) }

    /// Keeps a folder out of device backups, so sealed mail text never sits in an iCloud backup (plan §6.2).
    public static func excludeFromBackup(_ url: URL) {
        var u = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? u.setResourceValues(values)
    }
}
