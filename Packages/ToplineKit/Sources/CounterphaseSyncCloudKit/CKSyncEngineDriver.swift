// ⚠️ NEEDS THE iCLOUD CONTAINER AND SIGNED BUILDS (OWNER). NOT RUN BY ANY TEST OR EITHER APP YET. ⚠️
//
// The real engine behind `SyncEngineDriving`: CKSyncEngine on the owner's private database. It only translates; every
// decision is in CloudKitSyncTransport, which the tests drive with a fake engine. The record mapping and the CKError
// mapping here are pure and tested without a container (CloudKitMappingTests).

import Foundation
import CloudKit
import CounterphaseSync

public final class CKSyncEngineDriver: SyncEngineDriving, CKSyncEngineDelegate, @unchecked Sendable {
    private var engine: CKSyncEngine?
    private weak var sink: (any SyncEngineSink)?

    /// Creates the engine on `database`. Touches CloudKit: call only in a build that holds the iCloud entitlement.
    public init(database: CKDatabase, state: Data?, sink: any SyncEngineSink) {
        self.sink = sink
        let serialization = state.flatMap { try? JSONDecoder().decode(CKSyncEngine.State.Serialization.self, from: $0) }
        engine = CKSyncEngine(CKSyncEngine.Configuration(database: database, stateSerialization: serialization, delegate: self))
    }

    static var zoneID: CKRecordZone.ID {
        CKRecordZone.ID(zoneName: CloudKitSyncTransport.zoneName, ownerName: CKCurrentUserDefaultName)
    }

    static func recordID(_ name: String) -> CKRecord.ID { CKRecord.ID(recordName: name, zoneID: zoneID) }

    // MARK: SyncEngineDriving

    public func queueSaves(_ names: [String]) {
        engine?.state.add(pendingRecordZoneChanges: names.map { .saveRecord(Self.recordID($0)) })
    }

    public func queueDeletes(_ names: [String]) {
        engine?.state.add(pendingRecordZoneChanges: names.map { .deleteRecord(Self.recordID($0)) })
    }

    public func unqueueSaves(_ names: [String]) {
        engine?.state.remove(pendingRecordZoneChanges: names.map { .saveRecord(Self.recordID($0)) })
    }

    public func queueZoneSave() {
        engine?.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: Self.zoneID))])
    }

    public func pendingSaves() -> [String] {
        (engine?.state.pendingRecordZoneChanges ?? []).compactMap {
            if case .saveRecord(let id) = $0 { id.recordName } else { nil }
        }
    }

    public func fetchChanges() async throws { try await engine?.fetchChanges() }
    public func sendChanges() async throws { try await engine?.sendChanges() }

    // MARK: CKSyncEngineDelegate

    public func handleEvent(_ event: CKSyncEngine.Event, syncEngine: CKSyncEngine) async {
        guard let sink else { return }
        switch event {
        case .stateUpdate(let update):
            if let data = try? JSONEncoder().encode(update.stateSerialization) { await sink.handle(.stateUpdate(data)) }
        case .accountChange(let change):
            switch change.changeType {
            case .signIn: await sink.handle(.account(.signedIn))
            case .signOut: await sink.handle(.account(.signedOut))
            case .switchAccounts: await sink.handle(.account(.switched))
            @unknown default: await sink.handle(.account(.switched))
            }
        case .fetchedDatabaseChanges(let changes):
            for deletion in changes.deletions where deletion.zoneID.zoneName == CloudKitSyncTransport.zoneName {
                switch deletion.reason {
                case .deleted: await sink.handle(.zoneDeleted(.deleted))
                case .purged: await sink.handle(.zoneDeleted(.purged))
                case .encryptedDataReset: await sink.handle(.zoneDeleted(.encryptedDataReset))
                @unknown default: await sink.handle(.zoneDeleted(.deleted))
                }
            }
        case .fetchedRecordZoneChanges(let changes):
            let modified = changes.modifications.compactMap { Self.serverRecord(from: $0.record) }
            let deleted = changes.deletions.map(\.recordID.recordName)
            await sink.handle(.fetched(modified: modified, deleted: deleted))
        case .sentRecordZoneChanges(let changes):
            let saved = changes.savedRecords.compactMap { Self.serverRecord(from: $0) }
            let failed = changes.failedRecordSaves.map { SendFailure($0.record.recordID.recordName, Self.failure($0.error)) }
            let deleted = changes.deletedRecordIDs.map(\.recordName)
            let failedDeletes = changes.failedRecordDeletes.map { SendFailure($0.key.recordName, Self.failure($0.value)) }
            await sink.handle(.sent(saved: saved, failed: failed, deleted: deleted, failedDeletes: failedDeletes))
        case .sentDatabaseChanges(let changes):
            for failed in changes.failedZoneSaves { await sink.handle(.zoneSaveFailed(Self.failure(failed.error))) }
        default:
            break
        }
    }

    public func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext,
                                          syncEngine: CKSyncEngine) async -> CKSyncEngine.RecordZoneChangeBatch? {
        let pending = syncEngine.state.pendingRecordZoneChanges.filter { context.options.scope.contains($0) }
        guard !pending.isEmpty else { return nil }
        var records: [CKRecord.ID: CKRecord] = [:]
        var gone: [CKSyncEngine.PendingRecordZoneChange] = []
        for change in pending {
            guard case .saveRecord(let id) = change else { continue }
            if let outgoing = await sink?.outgoing(id.recordName) { records[id] = Self.record(for: outgoing) } else { gone.append(change) }
        }
        // A pending save with nothing to send is dropped, so the engine stops asking for it.
        if !gone.isEmpty { syncEngine.state.remove(pendingRecordZoneChanges: gone) }
        let ready = records
        let send = pending.filter { change in !gone.contains(change) }
        guard !send.isEmpty else { return nil }
        return await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: send) { ready[$0] }
    }

    // MARK: Mapping (pure; tested without a container)

    /// A CKRecord for an outgoing record: rebuilt from its system fields when it has been saved before, so the save
    /// carries the server's change tag.
    static func record(for outgoing: ServerRecord) -> CKRecord {
        let env = outgoing.envelope
        let id = recordID(RecordName.make(env.kind, env.recordID))
        let r = outgoing.systemFields.flatMap(record(fromSystemFields:)) ?? CKRecord(recordType: CloudKitSyncTransport.recordType, recordID: id)
        r["kind"] = env.kind.rawValue as NSString
        r["id"] = env.recordID as NSString      // "recordID" is reserved by CloudKit
        r["schema"] = env.schema as NSNumber
        r["keyVersion"] = env.keyVersion as NSNumber
        r["sealedAt"] = env.sealedAt as NSDate
        r["sealed"] = env.sealed as NSData
        r["keyID"] = env.keyID.map { $0 as NSString }
        r["state"] = env.state.map { $0.rawValue as NSString }
        r["stateBy"] = env.stateBy.map { $0 as NSString }
        r["expires"] = env.expires.map { $0 as NSDate }
        return r
    }

    /// The envelope in a record; nil for a kind this build does not know (skipped, as every transport does).
    static func envelope(from r: CKRecord) -> Envelope? {
        guard let kindRaw = r["kind"] as? String, let kind = RecordKind(rawValue: kindRaw),
              let id = r["id"] as? String, let schema = (r["schema"] as? NSNumber)?.intValue,
              let keyVersion = (r["keyVersion"] as? NSNumber)?.intValue, let sealedAt = r["sealedAt"] as? Date,
              let sealed = r["sealed"] as? Data else { return nil }
        return Envelope(kind: kind, recordID: id, schema: schema, keyVersion: keyVersion, sealedAt: sealedAt, sealed: sealed,
                        keyID: r["keyID"] as? String, state: (r["state"] as? String).map { IntentState(rawValue: $0) ?? .unknown },
                        stateBy: r["stateBy"] as? String, expires: r["expires"] as? Date)
    }

    static func serverRecord(from r: CKRecord) -> ServerRecord? {
        guard let env = envelope(from: r) else { return nil }
        return ServerRecord(envelope: env, systemFields: systemFields(of: r), modified: r.modificationDate)
    }

    static func systemFields(of r: CKRecord) -> Data {
        let coder = NSKeyedArchiver(requiringSecureCoding: true)
        r.encodeSystemFields(with: coder)
        coder.finishEncoding()
        return coder.encodedData
    }

    static func record(fromSystemFields data: Data) -> CKRecord? {
        guard let coder = try? NSKeyedUnarchiver(forReadingFrom: data) else { return nil }
        coder.requiresSecureCoding = true
        defer { coder.finishDecoding() }
        return CKRecord(coder: coder)
    }

    static func failure(_ error: CKError) -> EngineFailure {
        switch error.code {
        case .serverRecordChanged: .serverRecordChanged(error.serverRecord.flatMap(serverRecord(from:)))
        case .zoneNotFound: .zoneNotFound
        case .userDeletedZone: .userDeletedZone
        case .unknownItem: .unknownItem
        case .quotaExceeded: .quotaExceeded
        case .networkFailure, .networkUnavailable, .serviceUnavailable, .requestRateLimited, .zoneBusy, .notAuthenticated,
             .accountTemporarilyUnavailable:
            .transient
        default: .other("CloudKit error \(error.code.rawValue)")
        }
    }
}

extension CloudKitSyncTransport {
    /// The transport on the owner's real container. Touches CloudKit only when `start()` runs; call only in a build that
    /// holds the iCloud entitlement (the app checks before it calls this).
    public static func live(folder: URL) -> CloudKitSyncTransport {
        CloudKitSyncTransport(mirror: SyncMirror(root: folder.appendingPathComponent("mirror", isDirectory: true)),
                              stateStore: FileEngineStateStore(url: folder.appendingPathComponent("engine-state.json"))) { state, sink in
            CKSyncEngineDriver(database: CKContainer(identifier: containerID).privateCloudDatabase, state: state, sink: sink)
        }
    }
}
