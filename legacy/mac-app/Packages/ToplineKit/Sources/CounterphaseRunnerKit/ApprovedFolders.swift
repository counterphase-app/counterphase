// Folder grants and the run ledger, both in the runner's own directory (invariants 4, 7 and 8). Neither type is
// thread-safe on its own; RunnerCore uses them only on its state queue.

import Foundation

public struct FolderGrant: Codable, Sendable, Equatable {
    public var agent: RunAgent
    public var folder: VerifiedFolder
    public var level: GrantLevel
    public var granted: Date
}

/// approved-folders.json: per agent, per folder (path + device + inode), per level.
public final class ApprovedFolders {
    public static let fileName = "approved-folders.json"
    public static let maxGrants = 200
    let store: RunnerStore
    public private(set) var grants: [FolderGrant]

    public init(store: RunnerStore) throws(RunProblem) {
        self.store = store
        self.grants = try store.load([FolderGrant].self, from: Self.fileName) ?? []
    }

    /// The level granted for exactly this folder (same path, device and inode); nil if none.
    public func level(agent: RunAgent, folder: VerifiedFolder) -> GrantLevel? {
        grants.first { $0.agent == agent && $0.folder == folder }?.level
    }

    public func authorises(agent: RunAgent, folder: VerifiedFolder, mode: RunMode) -> Bool {
        level(agent: agent, folder: folder)?.authorises(mode) ?? false
    }

    /// Record a grant, replacing any earlier one for the same agent and path.
    public func grant(agent: RunAgent, folder: VerifiedFolder, level: GrantLevel, now: Date = Date()) throws(RunProblem) {
        var next = grants.filter { !($0.agent == agent && $0.folder.path == folder.path) }
        next.append(FolderGrant(agent: agent, folder: folder, level: level, granted: now))
        if next.count > Self.maxGrants { next.removeFirst(next.count - Self.maxGrants) }
        try store.save(next, to: Self.fileName)
        grants = next
    }

    public func remove(agent: RunAgent, path: String) throws(RunProblem) {
        let next = grants.filter { !($0.agent == agent && $0.folder.path == path) }
        try store.save(next, to: Self.fileName)
        grants = next
    }

    /// Remove grants for every agent on `path` (e.g. when the owner removes a project folder in Counterphase).
    public func removeAll(path: String) throws(RunProblem) {
        let next = grants.filter { $0.folder.path != path }
        guard next.count != grants.count else { return }
        try store.save(next, to: Self.fileName)
        grants = next
    }
}

public struct LedgerEntry: Codable, Sendable, Equatable {
    public var run: UUID
    public var agent: RunAgent
    public var folder: VerifiedFolder
    public var mode: RunMode
    public var binary: String
    /// The CLI's own session id, UUID-shaped; nil until known.
    public var session: String?
    public var started: Date
    public var ended: Date?
    public var outcome: RunOutcome?
}

/// ledger.json: the runs this runner started, newest last, capped.
public final class RunLedger {
    public static let fileName = "ledger.json"
    public static let maxEntries = 500
    let store: RunnerStore
    public private(set) var entries: [LedgerEntry]

    public init(store: RunnerStore) throws(RunProblem) {
        self.store = store
        self.entries = try store.load([LedgerEntry].self, from: Self.fileName) ?? []
    }

    public func entry(_ run: UUID) -> LedgerEntry? { entries.last { $0.run == run } }

    public func record(_ entry: LedgerEntry) throws(RunProblem) {
        guard self.entry(entry.run) == nil else { throw .duplicateRun }
        if let session = entry.session, !TextSafety.isUUIDShaped(session) { throw .badSession }
        var next = entries + [entry]
        if next.count > Self.maxEntries { next.removeFirst(next.count - Self.maxEntries) }
        try store.save(next, to: Self.fileName)
        entries = next
    }

    /// Store the session id a CLI reported. Only UUID-shaped ids are kept.
    public func setSession(_ run: UUID, _ session: String) throws(RunProblem) {
        guard TextSafety.isUUIDShaped(session) else { throw .badSession }
        try update(run) { $0.session = session.lowercased() }
    }

    public func finish(_ run: UUID, outcome: RunOutcome, at date: Date = Date()) throws(RunProblem) {
        try update(run) {
            $0.ended = date
            $0.outcome = outcome
        }
    }

    /// The agent, folder and session id a follow-up to `previous` resumes. The session must belong to that agent
    /// and folder: it is read from the same entry, never supplied by the caller.
    public func resumeTarget(previous: UUID) -> Result<(agent: RunAgent, folder: VerifiedFolder, session: String), RunProblem> {
        guard let entry = entry(previous) else { return .failure(.unknownRun) }
        guard let session = entry.session else { return .failure(.noSession) }
        guard TextSafety.isUUIDShaped(session) else { return .failure(.badSession) }
        return .success((entry.agent, entry.folder, session))
    }

    func update(_ run: UUID, _ change: (inout LedgerEntry) -> Void) throws(RunProblem) {
        guard let index = entries.lastIndex(where: { $0.run == run }) else { throw .unknownRun }
        var next = entries
        change(&next[index])
        try store.save(next, to: Self.fileName)
        entries = next
    }
}
