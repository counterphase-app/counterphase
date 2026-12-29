// The Mac's execution journal (docs/proposals/2026-12-06-iphone-architecture.md §10, amendment 3): one authoritative
// record per intent of how far this Mac got, persisted before each step that matters. It replaces the phase 0 ledger.
//
// - Bound to the intent's digest (the sealed bytes) and to the Mac that owns it: a different payload under the same id is
//   never carried out, and an intent another Mac claimed is never carried out here.
// - `delivering` is written before the handler runs, so after a crash the Mac knows a delivery may have started and
//   reconciles (by the intent's UUID) instead of guessing.
// - Terminal decisions are kept until well after the intent's deadline, so a late duplicate gets the same answer.

import Foundation

public struct ExecutionEntry: Codable, Sendable, Equatable {
    public enum Phase: String, Codable, Sendable {
        /// Asked the store to mark it claimed; no confirmation yet (a lost response looks exactly like this).
        case claiming
        /// The store confirmed this Mac's claim. Nothing has been delivered.
        case claimed
        /// The handler was called. It may have finished, failed half way, or not started.
        case delivering
        /// Decided: `outcome` and `message` say what the phone was (or will be) told.
        case done
    }

    public var phase: Phase
    /// SHA-256 of the sealed bytes.
    public var digest: String
    /// The Mac that owns it (`DeviceInfo.id`).
    public var owner: String
    /// The verb's kind, for reconciling and the diagnostics screen. Never content.
    public var verb: String
    public var outcome: ActionAck.Outcome?
    public var message: String?
    /// The ack is in the store.
    public var acked: Bool
    /// The intent's own deadline.
    public var deadline: Date
    public var updated: Date

    public init(phase: Phase, digest: String, owner: String, verb: String, outcome: ActionAck.Outcome? = nil, message: String? = nil,
                acked: Bool = false, deadline: Date, updated: Date) {
        self.phase = phase; self.digest = digest; self.owner = owner; self.verb = verb; self.outcome = outcome
        self.message = message; self.acked = acked; self.deadline = deadline; self.updated = updated
    }
}

public struct ExecutionJournal: Codable, Sendable, Equatable {
    public var format = 1
    public var entries: [UUID: ExecutionEntry] = [:]
    /// How long a decision outlives its intent's deadline, so a late duplicate is still recognised.
    public static let keep: TimeInterval = 30 * 86_400

    public init() {}

    public subscript(id: UUID) -> ExecutionEntry? {
        get { entries[id] }
        set { entries[id] = newValue }
    }

    /// Drops decided entries long past their deadline. Undecided ones stay: they still need finishing.
    public mutating func prune(now: Date) {
        entries = entries.filter { $0.value.phase != .done || now.timeIntervalSince(max($0.value.deadline, $0.value.updated)) < Self.keep }
    }

    /// The phase 0 ledger's applied ids become decided entries, so a duplicate delivered across the upgrade is not applied again.
    public static func migrating(_ ledger: ActionLedger, owner: String) -> ExecutionJournal {
        var j = ExecutionJournal()
        for (id, at) in ledger.applied {
            j.entries[id] = ExecutionEntry(phase: .done, digest: "", owner: owner, verb: "", outcome: .applied, message: "Already done",
                                           acked: true, deadline: at, updated: at)
        }
        return j
    }

    /// The file form (what `FileJournalStore` writes).
    public func encoded() throws -> Data { try Sealer.encoder().encode(self) }

    /// SHA-256 of an envelope's sealed bytes: what binds a journal entry to one payload.
    public static func digest(_ env: Envelope) -> String { SyncDigest.hex(data: env.sealed) }
}

/// Where the journal lives. The Mac keeps it in a file beside the mirror; tests use memory.
public protocol ExecutionJournalStore: Sendable {
    func load() async throws -> ExecutionJournal
    /// Durable before it returns: the processor takes the next step only after this.
    func save(_ journal: ExecutionJournal) async throws
}

public actor MemoryJournalStore: ExecutionJournalStore {
    public private(set) var journal: ExecutionJournal
    public private(set) var saves = 0
    public init(_ journal: ExecutionJournal = ExecutionJournal()) { self.journal = journal }
    public func load() async throws -> ExecutionJournal { journal }
    public func save(_ journal: ExecutionJournal) async throws { self.journal = journal; saves += 1 }
}

/// One JSON file, written atomically (`AtomicFile`). Holds ids, digests, verb kinds and outcomes; never content.
public actor FileJournalStore: ExecutionJournalStore {
    public let url: URL
    public init(url: URL) { self.url = url }

    public func load() async throws -> ExecutionJournal {
        guard let data = try? Data(contentsOf: url) else { return ExecutionJournal() }
        return try Sealer.decoder().decode(ExecutionJournal.self, from: data)
    }

    public func save(_ journal: ExecutionJournal) async throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try AtomicFile.write(try journal.encoded(), to: url)
    }
}
