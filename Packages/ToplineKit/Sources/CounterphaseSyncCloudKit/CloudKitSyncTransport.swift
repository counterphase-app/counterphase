// ⚠️ THE REAL ENGINE NEEDS THE iCLOUD CONTAINER AND SIGNED BUILDS (OWNER). NOT LINKED BY EITHER APP YET. ⚠️
//
// The CloudKit transport (docs/proposals/2026-12-06-iphone-architecture.md §2.4, §10 amendment 4): the owner's private
// database through CKSyncEngine, one zone, one record type of sealed envelopes. Rewritten on 6 December 2026 so it
// survives real use; tested end to end against a fake engine and a fake server (CloudKitTransportTests).
//
// - Reads come from the on-disk `SyncMirror`, never from a round trip, and work before the engine starts (a cold
//   launch shows the last Brief at once).
// - Crash consistency: fetched changes and deletions are written to the mirror before the engine's checkpoint is saved;
//   if a write fails, the checkpoint is not saved again this run, so the next launch fetches them again. A local put is
//   written to the mirror (marked unsent) before it is queued, and unsent records are queued again on the next start.
// - Each record's system fields (the change tag) are kept beside its envelope, so the second save of `brief.current`
//   succeeds; tags from successful sends are kept.
// - Failures: `serverRecordChanged` (snapshots: take the server's tag and save again; intents: the server's state
//   stands), `zoneNotFound` (make the zone again; never treated as erasure), `userDeletedZone` and a zone deleted or
//   purged (erase), `unknownItem`, `quotaExceeded` ("Your iCloud is full"; keep working from the mirror). A save that
//   fails for good is kept in the mirror, unsent, and reported, never dropped silently.
// - Account change: the mirror and the checkpoint are deleted before anything else, and the engine stops.
// - The engine schedules itself. `refresh()` fetches on foreground and pull to refresh; `sendNow()` sends after an
//   intent while the app is open.
//
// `CKContainer(identifier:)` traps in a build without the entitlement, so only `CloudKitSyncTransport.live` touches it,
// and only when `start()` runs. See docs/ios-companion.md → What needs the owner.

import Foundation
import CounterphaseSync

public actor CloudKitSyncTransport: ObservableTransport, ConditionalTransport, SyncEngineSink {
    public static let containerID = "iCloud.dev.mpuricelli.counterphase"
    static let zoneName = "Counterphase"
    static let recordType = "Envelope"

    /// What the phone's sync pill and the diagnostics screens say.
    public enum Status: Sendable, Equatable {
        case stopped
        case running
        /// Signed out of iCloud, or another account: everything local was deleted.
        case signedOut
        case iCloudFull
        /// The owner erased the iCloud copy (from the Mac, or iCloud settings).
        case erased
    }

    /// Counts and times for the diagnostics screen; never content.
    public struct Diagnostics: Sendable, Equatable {
        public var records = 0
        public var unsent = 0
        public var lastFetch: Date?
        public var lastSend: Date?
        public var lastError: String?
    }

    private let mirror: SyncMirror
    private let stateStore: any EngineStateStore
    private let makeEngine: @Sendable (Data?, any SyncEngineSink) -> any SyncEngineDriving
    private let clock: @Sendable () -> Date
    private var engine: (any SyncEngineDriving)?
    /// A fetched change could not be written: the checkpoint must not move past it this run.
    private var checkpointBlocked = false
    /// Claims and withdrawals waiting for the server's answer, by record name.
    private var waiters: [String: [CheckedContinuation<IntentStamp, any Error>]] = [:]
    /// What each waiting move asked for, to try again with a fresh tag when the server's state is still pending.
    private var wanted: [String: IntentStamp] = [:]
    /// Moves queued again on a fresh tag, for `sendForWaiters` to send once more.
    private var retrying: Set<String> = []
    private let fanout = ChangeFanout()
    private var accountHandler: (@Sendable (AccountEvent) async -> Void)?
    public private(set) var status: Status = .stopped
    public private(set) var diagnostics = Diagnostics()

    public init(mirror: SyncMirror, stateStore: any EngineStateStore,
                clock: @escaping @Sendable () -> Date = { Date() },
                makeEngine: @escaping @Sendable (Data?, any SyncEngineSink) -> any SyncEngineDriving) {
        self.mirror = mirror
        self.stateStore = stateStore
        self.clock = clock
        self.makeEngine = makeEngine
    }

    /// Called first on an account change, before the transport reports it: the phone clears pending actions, widget
    /// state, activities and Spotlight there (amendment 5).
    public func onAccountChange(_ handler: @escaping @Sendable (AccountEvent) async -> Void) { accountHandler = handler }

    // MARK: Life

    /// Starts the engine from the saved checkpoint. A damaged mirror discards the checkpoint, so everything is fetched again.
    public func start() async throws {
        guard engine == nil else { return }
        _ = try await mirror.all()
        var saved = try? await stateStore.load()
        if await mirror.damaged > 0 {
            saved = nil
            try? await stateStore.erase()
        }
        checkpointBlocked = false
        let engine = makeEngine(saved, self)
        self.engine = engine
        if saved == nil { engine.queueZoneSave() }
        let unsent = try await mirror.all().filter(\.unsent).map { RecordName.make($0.envelope.kind, $0.envelope.recordID) }
        if !unsent.isEmpty { engine.queueSaves(unsent) }
        status = .running
        try await refreshDiagnostics()
    }

    public func stop() {
        engine = nil
        failAllWaiters(TransportError.unavailable("iCloud stopped"))
        status = .stopped
    }

    func ready() throws -> any SyncEngineDriving {
        guard let engine else { throw TransportError.unavailable("CloudKit is not set up yet") }
        return engine
    }

    /// Fetch now: on foreground and on pull to refresh.
    public func refresh() async throws {
        try await ready().fetchChanges()
        diagnostics.lastFetch = clock()
    }

    /// Send now: after an intent while the app is open.
    public func sendNow() async throws {
        try await ready().sendChanges()
        diagnostics.lastSend = clock()
    }

    // MARK: SyncTransport

    public func put(_ envelope: Envelope) async throws {
        let engine = try ready()
        let held = try await mirror.entry(envelope.kind, id: envelope.recordID)
        try await mirror.write(MirrorEntry(envelope: envelope, systemFields: held?.systemFields, serverModified: held?.serverModified,
                                           unsent: true))
        engine.queueSaves([RecordName.make(envelope.kind, envelope.recordID)])
    }

    /// From the mirror; works before `start()`.
    public func list(_ kind: RecordKind) async throws -> [Envelope] {
        try await mirror.list(kind).map(\.envelope)
    }

    public func get(_ kind: RecordKind, id: String) async throws -> Envelope? {
        try await mirror.entry(kind, id: id)?.envelope
    }

    public func delete(_ kind: RecordKind, id: String) async throws {
        let engine = try ready()
        let name = RecordName.make(kind, id)
        try await mirror.remove(kind, id: id)
        engine.unqueueSaves([name])
        engine.queueDeletes([name])
    }

    public func changes() async -> AsyncStream<Set<RecordKind>> { fanout.stream().1 }

    /// The server time of the newest record the Mac wrote: the phone's "Synced 08:02".
    public func newestMacRecord() async throws -> Date? {
        try await mirror.newestServerTime(of: [.briefSnapshot, .mailSnapshot, .agentsSnapshot, .readingSnapshot, .actionAck])
    }

    // MARK: ConditionalTransport

    /// A conditional save on the server's current change tag. The answer is the server's: this device's move, or the
    /// other one's. Throws when no answer came (a lost response): the caller must not act as if it stood.
    public func transition(_ id: String, to state: IntentState, by device: String) async throws -> IntentStamp {
        let engine = try ready()
        try await engine.fetchChanges()
        guard let held = try await mirror.entry(.actionIntent, id: id) else { throw TransportError.missing(id) }
        let (stands, write) = IntentTransition.resolve(held: held.envelope.stamp, to: state, by: device)
        guard write else { return stands }
        let name = RecordName.make(.actionIntent, id)
        var moved = held
        moved.envelope = held.envelope.with(state: state, by: device)
        moved.unsent = true
        try await mirror.write(moved)
        wanted[name] = IntentStamp(state, by: device)
        engine.queueSaves([name])
        return try await withCheckedThrowingContinuation { continuation in
            waiters[name, default: []].append(continuation)
            Task { await self.sendForWaiters(name) }
        }
    }

    private func sendForWaiters(_ name: String) async {
        for _ in 0..<3 {
            do { try await sendNow() } catch { resolve(name, with: .failure(error)); return }
            guard waiters[name] != nil else { return }       // answered during the send
            guard retrying.remove(name) != nil else { break }   // asked again on a fresh tag: send once more
        }
        // The send finished and said nothing about this record: no answer, so no claim.
        resolve(name, with: .failure(TransportError.unavailable("No answer from iCloud")))
    }

    private func resolve(_ name: String, with result: Result<IntentStamp, any Error>) {
        guard let list = waiters.removeValue(forKey: name) else { return }
        wanted[name] = nil
        retrying.remove(name)
        for c in list { c.resume(with: result) }
    }

    private func failAllWaiters(_ error: any Error) {
        for name in Array(waiters.keys) { resolve(name, with: .failure(error)) }
    }

    // MARK: SyncEngineSink

    public func outgoing(_ name: String) async -> ServerRecord? {
        guard let (kind, id) = RecordName.parse(name), let entry = try? await mirror.entry(kind, id: id), entry.unsent else { return nil }
        return ServerRecord(envelope: entry.envelope, systemFields: entry.systemFields, modified: entry.serverModified)
    }

    public func handle(_ event: EngineEvent) async {
        switch event {
        case .stateUpdate(let data):
            guard !checkpointBlocked else { return }
            do { try await stateStore.save(data) } catch { note("Could not save the sync checkpoint") }
        case .fetched(let modified, let deleted):
            await fetched(modified, deleted)
        case .zoneDeleted(let loss):
            switch loss {
            case .deleted, .purged: await erase()
            case .encryptedDataReset: await serverCopyLost()
            }
        case .account(let change):
            switch change {
            case .signedIn:
                if (try? await stateStore.load()) == nil { engine?.queueZoneSave() }
            case .signedOut, .switched:
                await signedOut(change)
            }
        case .sent(let saved, let failed, _, let failedDeletes):
            await sent(saved, failed, failedDeletes)
        case .zoneSaveFailed(let failure):
            if failure == .quotaExceeded { status = .iCloudFull } else { note("Could not make the iCloud zone") }
        }
        try? await refreshDiagnostics()
    }

    // MARK: Events

    private func fetched(_ modified: [ServerRecord], _ deleted: [String]) async {
        var kinds = Set<RecordKind>()
        for record in modified {
            let env = record.envelope
            do {
                let held = try await mirror.entry(env.kind, id: env.recordID)
                if let held, held.unsent {
                    // A local change not yet confirmed. A snapshot (this device writes it) takes the server's tag so
                    // its save goes through. An intent move keeps the old tag, so its conditional save meets the
                    // other device's move and loses properly.
                    if env.kind != .actionIntent {
                        try await mirror.write(MirrorEntry(envelope: held.envelope, systemFields: record.systemFields,
                                                           serverModified: record.modified, unsent: true))
                    }
                } else {
                    try await mirror.write(MirrorEntry(envelope: env, systemFields: record.systemFields, serverModified: record.modified))
                }
                kinds.insert(env.kind)
            } catch {
                checkpointBlocked = true
                note("Could not store a record from iCloud; it will be fetched again")
            }
        }
        for name in deleted {
            guard let (kind, id) = RecordName.parse(name) else { continue }
            do {
                try await mirror.remove(kind, id: id)
                engine?.unqueueSaves([name])
                resolve(name, with: .failure(TransportError.missing(id)))
                kinds.insert(kind)
            } catch {
                checkpointBlocked = true
                note("Could not apply a deletion from iCloud; it will be fetched again")
            }
        }
        diagnostics.lastFetch = clock()
        fanout.send(kinds)
    }

    private func sent(_ saved: [ServerRecord], _ failed: [SendFailure], _ failedDeletes: [SendFailure]) async {
        diagnostics.lastSend = clock()
        for record in saved {
            let env = record.envelope
            if let held = try? await mirror.entry(env.kind, id: env.recordID) {
                // Keep the new change tag. A record changed again since it was sent stays unsent and queued.
                let same = held.envelope == env
                try? await mirror.write(MirrorEntry(envelope: same ? env : held.envelope, systemFields: record.systemFields,
                                                    serverModified: record.modified, unsent: !same))
            }
            resolve(record.name, with: .success(env.stamp))
        }
        for f in failed { await failedSave(f) }
        for f in failedDeletes {
            switch f.failure {
            case .unknownItem, .zoneNotFound, .userDeletedZone: break       // already gone
            default: engine?.queueDeletes([f.name])
            }
        }
    }

    private func failedSave(_ f: SendFailure) async {
        guard let (kind, id) = RecordName.parse(f.name) else { return }
        let held = try? await mirror.entry(kind, id: id)
        switch f.failure {
        case .serverRecordChanged(let server):
            guard let server else { engine?.queueSaves([f.name]); return }
            if kind == .actionIntent {
                // Someone moved it first: the server's version stands here too.
                try? await mirror.write(MirrorEntry(envelope: server.envelope, systemFields: server.systemFields,
                                                    serverModified: server.modified))
                engine?.unqueueSaves([f.name])
                if let want = wanted[f.name], server.envelope.stamp.state == .pending {
                    // Only another field changed; ask again on the fresh tag.
                    try? await mirror.write(MirrorEntry(envelope: server.envelope.with(state: want.state, by: want.by),
                                                        systemFields: server.systemFields, serverModified: server.modified, unsent: true))
                    engine?.queueSaves([f.name])
                    retrying.insert(f.name)
                } else {
                    resolve(f.name, with: .success(server.envelope.stamp))
                }
            } else if let held {
                // This device writes this record: keep ours, on the server's tag.
                try? await mirror.write(MirrorEntry(envelope: held.envelope, systemFields: server.systemFields,
                                                    serverModified: server.modified, unsent: true))
                engine?.queueSaves([f.name])
            }
        case .zoneNotFound:
            // Not the owner's erasure (amendment 4): make the zone again and send what we have.
            engine?.queueZoneSave()
            if var held {
                held.systemFields = nil
                held.unsent = true
                try? await mirror.write(held)
                engine?.queueSaves([f.name])
            }
        case .userDeletedZone:
            await erase()
        case .unknownItem:
            if kind == .actionIntent {
                try? await mirror.remove(kind, id: id)
                engine?.unqueueSaves([f.name])
                resolve(f.name, with: .failure(TransportError.missing(id)))
            } else if var held {
                held.systemFields = nil      // deleted on the server: save it as new
                held.unsent = true
                try? await mirror.write(held)
                engine?.queueSaves([f.name])
            }
        case .quotaExceeded:
            status = .iCloudFull
            engine?.queueSaves([f.name])       // kept; the engine tries again later
            resolve(f.name, with: .failure(TransportError.unavailable("Your iCloud is full")))
        case .transient:
            engine?.queueSaves([f.name])
        case .other(let why):
            // Kept in the mirror, unsent, and reported: never dropped silently. The next start queues it again.
            engine?.unqueueSaves([f.name])
            note("iCloud refused a record: \(why)")
            resolve(f.name, with: .failure(TransportError.unavailable("iCloud refused it")))
        }
    }

    /// The zone was deleted on purpose: everything local goes, and the transport says so.
    private func erase() async {
        try? await mirror.removeAll()
        try? await stateStore.erase()
        failAllWaiters(TransportError.unavailable("Erased"))
        status = .erased
        fanout.send(Set(RecordKind.allCases))
    }

    /// Advanced Data Protection reset: the server copy is gone, the account is the same. Local records are sent again.
    private func serverCopyLost() async {
        engine?.queueZoneSave()
        guard let all = try? await mirror.all() else { return }
        for var entry in all {
            entry.systemFields = nil
            entry.unsent = true
            try? await mirror.write(entry)
        }
        engine?.queueSaves(all.map { RecordName.make($0.envelope.kind, $0.envelope.recordID) })
    }

    private func signedOut(_ change: AccountEvent) async {
        if let accountHandler { await accountHandler(change) }
        try? await mirror.removeAll()
        try? await stateStore.erase()
        engine = nil
        failAllWaiters(TransportError.unavailable("Signed out of iCloud"))
        status = .signedOut
        fanout.send(Set(RecordKind.allCases))
    }

    private func note(_ line: String) { diagnostics.lastError = line }

    private func refreshDiagnostics() async throws {
        let all = try await mirror.all()
        diagnostics.records = all.count
        diagnostics.unsent = all.filter(\.unsent).count
    }

    /// Tests and diagnostics: whether the checkpoint is held back after a failed write.
    public var isCheckpointBlocked: Bool { checkpointBlocked }
}
