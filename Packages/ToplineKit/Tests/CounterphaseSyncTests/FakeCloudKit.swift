// A fake CloudKit server and a fake CKSyncEngine for CloudKitTransportTests. The server keeps a change tag per record
// and refuses a save whose tag is stale (CloudKit's optimistic locking), keeps a change log for fetch tokens, and can
// lose its zone, fill up, or lose a response. Invented data only.

import Foundation
@testable import CounterphaseSync
@testable import CounterphaseSyncCloudKit

actor FakeCloud {
    private(set) var records: [String: ServerRecord] = [:]
    private var tags: [String: Int] = [:]
    private var seq = 0
    private var log: [(seq: Int, name: String, deleted: Bool)] = []
    private var zoneLog: [(seq: Int, loss: ZoneLoss)] = []
    var zoneExists = false
    var quotaFull = false
    var refuseNext: [String: EngineFailure] = [:]
    let clock: Date

    init(clock: Date = t0) { self.clock = clock }

    func setZoneExists(_ on: Bool) { zoneExists = on }
    func setQuotaFull(_ on: Bool) { quotaFull = on }
    func refuse(_ name: String, with failure: EngineFailure) { refuseNext[name] = failure }

    func createZone() -> EngineFailure? {
        if quotaFull { return .quotaExceeded }
        zoneExists = true
        return nil
    }

    /// The owner erased the zone (the Mac's Erase, or iCloud settings).
    func deleteZone(_ loss: ZoneLoss) {
        zoneExists = false
        records = [:]
        tags = [:]
        seq += 1
        zoneLog.append((seq, loss))
    }

    /// The zone vanished without a database change reaching anyone (zoneNotFound on the next save).
    func loseZoneQuietly() {
        zoneExists = false
        records = [:]
        tags = [:]
    }

    static func tag(_ v: Int) -> Data { Data("tag-\(v)".utf8) }
    static func version(_ d: Data?) -> Int? { d.flatMap { Int(String(decoding: $0, as: UTF8.self).dropFirst(4)) } }

    func save(_ r: ServerRecord) -> Result<ServerRecord, EngineFailure> {
        let name = r.name
        if let f = refuseNext.removeValue(forKey: name) { return .failure(f) }
        guard zoneExists else { return .failure(.zoneNotFound) }
        if quotaFull { return .failure(.quotaExceeded) }
        let theirs = Self.version(r.systemFields)
        if let held = records[name] {
            guard theirs == tags[name] else { return .failure(.serverRecordChanged(held)) }
        } else if theirs != nil {
            return .failure(.unknownItem)
        }
        seq += 1
        tags[name] = seq
        let stored = ServerRecord(envelope: r.envelope, systemFields: Self.tag(seq), modified: clock.addingTimeInterval(Double(seq)))
        records[name] = stored
        log.append((seq, name, false))
        return .success(stored)
    }

    func delete(_ name: String) -> EngineFailure? {
        guard zoneExists else { return .zoneNotFound }
        guard records[name] != nil else { return .unknownItem }
        records[name] = nil
        tags[name] = nil
        seq += 1
        log.append((seq, name, true))
        return nil
    }

    /// Writes as another device would, straight to the server.
    func write(_ env: Envelope) {
        seq += 1
        tags[RecordName.make(env.kind, env.recordID)] = seq
        records[RecordName.make(env.kind, env.recordID)] = ServerRecord(envelope: env, systemFields: Self.tag(seq), modified: clock)
        log.append((seq, RecordName.make(env.kind, env.recordID), false))
    }

    func changes(since token: Int) -> (modified: [ServerRecord], deleted: [String], zone: [ZoneLoss], token: Int) {
        var latest: [String: Bool] = [:]
        for e in log where e.seq > token { latest[e.name] = e.deleted }
        let modified = latest.filter { !$0.value }.compactMap { records[$0.key] }
        let deleted = latest.filter { $0.value }.map(\.key)
        return (modified, deleted, zoneLog.filter { $0.seq > token }.map(\.loss), seq)
    }
}

final class FakeEngine: SyncEngineDriving, @unchecked Sendable {
    private let lock = NSLock()
    let cloud: FakeCloud
    private weak var sink: (any SyncEngineSink)?
    private var token: Int
    private var saves: [String] = []
    private var deletes: [String] = []
    private var zoneSave = false
    /// The next send reaches the server, then throws as if the answer was lost.
    var loseNextResponse = false
    private(set) var sendCount = 0

    init(cloud: FakeCloud, state: Data?, sink: any SyncEngineSink) {
        self.cloud = cloud
        self.sink = sink
        token = state.flatMap { Int(String(decoding: $0, as: UTF8.self)) } ?? 0
    }

    func queueSaves(_ names: [String]) { lock.withLock { for n in names where !saves.contains(n) { saves.append(n) } } }
    func queueDeletes(_ names: [String]) { lock.withLock { for n in names where !deletes.contains(n) { deletes.append(n) } } }
    func unqueueSaves(_ names: [String]) { lock.withLock { saves.removeAll { names.contains($0) } } }
    func queueZoneSave() { lock.withLock { zoneSave = true } }
    func pendingSaves() -> [String] { lock.withLock { saves } }
    var hasZoneSave: Bool { lock.withLock { zoneSave } }

    /// Delivers an event as the real engine would (account changes and the like).
    func emit(_ event: EngineEvent) async { await sink?.handle(event) }

    func fetchChanges() async throws {
        let since = lock.withLock { token }
        let c = await cloud.changes(since: since)
        for loss in c.zone { await sink?.handle(.zoneDeleted(loss)) }
        if !c.modified.isEmpty || !c.deleted.isEmpty { await sink?.handle(.fetched(modified: c.modified, deleted: c.deleted)) }
        lock.withLock { token = c.token }
        await sink?.handle(.stateUpdate(Data(String(c.token).utf8)))
    }

    func sendChanges() async throws {
        let (doZone, names, gone) = lock.withLock { () -> (Bool, [String], [String]) in
            let out = (zoneSave, saves, deletes)
            zoneSave = false
            saves = []
            deletes = []
            sendCount += 1
            return out
        }
        if doZone, let failure = await cloud.createZone() {
            await sink?.handle(.zoneSaveFailed(failure))
        }
        var saved: [ServerRecord] = [], failed: [SendFailure] = [], deleted: [String] = [], failedDeletes: [SendFailure] = []
        for name in names {
            guard let outgoing = await sink?.outgoing(name) else { continue }      // nothing to send: dropped
            switch await cloud.save(outgoing) {
            case .success(let r): saved.append(r)
            case .failure(let f): failed.append(SendFailure(name, f))
            }
        }
        for name in gone {
            if let f = await cloud.delete(name) { failedDeletes.append(SendFailure(name, f)) } else { deleted.append(name) }
        }
        let lose = lock.withLock { () -> Bool in defer { loseNextResponse = false }; return loseNextResponse }
        if lose { throw TransportError.unavailable("The network dropped") }
        if !(saved.isEmpty && failed.isEmpty && deleted.isEmpty && failedDeletes.isEmpty) {
            await sink?.handle(.sent(saved: saved, failed: failed, deleted: deleted, failedDeletes: failedDeletes))
        }
    }
}

/// One device: a transport on its own mirror and checkpoint, over the shared fake server.
final class FakeDevice: @unchecked Sendable {
    let root: URL
    let cloud: FakeCloud
    let state: MemoryEngineStateStore
    let transport: CloudKitSyncTransport
    private let lock = NSLock()
    private var _engine: FakeEngine?
    var engine: FakeEngine? { lock.withLock { _engine } }

    init(cloud: FakeCloud, root: URL = temporaryFolder("ckdevice"), state: MemoryEngineStateStore = MemoryEngineStateStore()) {
        self.root = root
        self.cloud = cloud
        self.state = state
        let holder = EngineHolder()
        transport = CloudKitSyncTransport(mirror: SyncMirror(root: root), stateStore: state, clock: { t0 }) { saved, sink in
            let e = FakeEngine(cloud: cloud, state: saved, sink: sink)
            holder.set(e)
            return e
        }
        self.holder = holder
    }

    private let holder: EngineHolder

    func start() async throws {
        try await transport.start()
        lock.withLock { _engine = holder.engine }
    }

    /// The same device after a relaunch: same mirror folder, same saved checkpoint.
    func relaunched() -> FakeDevice { FakeDevice(cloud: cloud, root: root, state: state) }

    func cleanUp() { try? FileManager.default.removeItem(at: root) }
}

final class EngineHolder: @unchecked Sendable {
    private let lock = NSLock()
    private var _engine: FakeEngine?
    var engine: FakeEngine? { lock.withLock { _engine } }
    func set(_ e: FakeEngine) { lock.withLock { _engine = e } }
}
