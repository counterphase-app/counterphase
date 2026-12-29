// The CloudKit transport against a fake engine and a fake server (plan §2.4, slice 1's automated acceptance, and §10
// amendment 4). No container, no account: FakeCloudKit.swift stands in for CKSyncEngine and the private database.

import Testing
import Foundation
import CloudKit
@testable import CounterphaseSync
@testable import CounterphaseSyncCloudKit

@Suite struct CloudKitTransportTests {
    let ring = SyncKeyring.generate()

    func brief(_ greeting: String, at: Date = t0) throws -> Envelope { try Sealer.seal(sampleBrief(at: at, greeting: greeting), with: ring, at: at) }

    @Test func aSecondSaveOfTheBriefSucceeds() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud)
        defer { mac.cleanUp() }
        try await mac.start()
        try await mac.transport.put(try brief("First"))
        try await mac.transport.sendNow()
        try await mac.transport.put(try brief("Second", at: t0.addingTimeInterval(60)))
        try await mac.transport.sendNow()
        let held = try #require(await cloud.records["brief.current"])
        #expect(try Sealer.open(held.envelope, as: BriefSnapshot.self, with: ring).greeting == "Second")
        #expect(await mac.transport.diagnostics.lastError == nil)
        #expect(try await mac.transport.diagnostics.unsent == 0)
    }

    @Test func aSnapshotMeetingANewerTagTakesItAndSavesAgain() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud)
        defer { mac.cleanUp() }
        try await mac.start()
        try await mac.transport.put(try brief("Mine"))
        try await mac.transport.sendNow()
        await cloud.write(try brief("Someone else's"))          // the tag moves on the server
        try await mac.transport.put(try brief("Mine again", at: t0.addingTimeInterval(60)))
        try await mac.transport.sendNow()                         // serverRecordChanged: takes the tag, queues again
        #expect(mac.engine?.pendingSaves() == ["brief.current"])
        try await mac.transport.sendNow()
        let held = try #require(await cloud.records["brief.current"])
        #expect(try Sealer.open(held.envelope, as: BriefSnapshot.self, with: ring).greeting == "Mine again")
    }

    @Test func ofAClaimAndAWithdrawalExactlyOneStandsThroughCloudKit() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud), phone = FakeDevice(cloud: cloud)
        defer { mac.cleanUp(); phone.cleanUp() }
        try await mac.start()
        try await phone.start()
        for round in 0..<100 {
            let i = reply(at: t0.addingTimeInterval(Double(round)))
            try await phone.transport.publish(i, ring: ring)
            try await phone.transport.sendNow()
            try await mac.transport.refresh()
            async let m = mac.transport.transition(i.recordID, to: .claimed, by: "mac-1")
            async let p = phone.transport.transition(i.recordID, to: .withdrawn, by: "phone-1")
            let (ms, ps) = try await (m, p)
            #expect(ms == ps, "round \(round): both devices hear the same winner")
            #expect(await cloud.records[RecordName.make(.actionIntent, i.recordID)]?.envelope.stamp == ms)
        }
    }

    @Test func aLostClaimResponseIsRecognisedOnTheNextDrain() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud), phone = FakeDevice(cloud: cloud)
        defer { mac.cleanUp(); phone.cleanUp() }
        try await mac.start()
        try await phone.start()
        let r = reply()
        try await phone.transport.publish(r, ring: ring)
        try await phone.transport.sendNow()
        try await mac.transport.refresh()
        let handler = DeliveryHandler()
        let processor = IntentProcessor(transport: mac.transport, handler: handler, device: "mac-1")
        mac.engine?.loseNextResponse = true
        let first = try await processor.drain(ring: ring, now: t0)
        #expect(first.waiting == [r.id] && handler.delivered.isEmpty)
        #expect(await cloud.records[RecordName.make(.actionIntent, r.recordID)]?.envelope.stamp == IntentStamp(.claimed, by: "mac-1"))
        let second = try await processor.drain(ring: ring, now: t0)
        #expect(second.acks.map(\.outcome) == [.applied] && handler.delivered == [r.id])
        try await mac.transport.sendNow()
        try await phone.transport.refresh()
        #expect(try await phone.transport.read(ActionAck.self, id: r.recordID, ring: ring)?.outcome == .applied)
        #expect(try await phone.transport.list(.actionIntent).isEmpty)
    }

    @Test func zoneNotFoundAloneIsNotErasure() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud)
        defer { mac.cleanUp() }
        try await mac.start()
        try await mac.transport.put(try brief("Kept"))
        try await mac.transport.sendNow()
        await cloud.loseZoneQuietly()
        try await mac.transport.put(try brief("Kept again", at: t0.addingTimeInterval(60)))
        try await mac.transport.sendNow()                       // zoneNotFound
        #expect(await mac.transport.status == .running)
        #expect(try await mac.transport.list(.briefSnapshot).count == 1)      // nothing erased here
        #expect(mac.engine?.hasZoneSave == true)
        try await mac.transport.sendNow()                       // the zone is made again, the record sent
        #expect(await cloud.zoneExists)
        #expect(await cloud.records["brief.current"] != nil)
    }

    @Test func anErasedZoneWipesTheMirrorAndTheCheckpoint() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud), phone = FakeDevice(cloud: cloud)
        defer { mac.cleanUp(); phone.cleanUp() }
        try await mac.start()
        try await phone.start()
        try await mac.transport.put(try brief("Hello"))
        try await mac.transport.sendNow()
        try await phone.transport.refresh()
        #expect(try await phone.transport.list(.briefSnapshot).count == 1)
        await cloud.deleteZone(.deleted)                        // the Mac's "Erase iPhone data"
        try await phone.transport.refresh()
        #expect(await phone.transport.status == .erased)
        #expect(try await phone.transport.list(.briefSnapshot).isEmpty)

        // The owner deleting the zone in iCloud settings, seen on a save: the same.
        let other = FakeDevice(cloud: FakeCloud())
        defer { other.cleanUp() }
        try await other.start()
        try await other.transport.put(try brief("Gone"))
        await other.cloud.refuse("brief.current", with: .userDeletedZone)
        try await other.transport.sendNow()
        #expect(await other.transport.status == .erased)
        #expect(try await other.transport.list(.briefSnapshot).isEmpty)
    }

    @Test func aFullICloudKeepsWorkingFromTheMirror() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud)
        defer { mac.cleanUp() }
        try await mac.start()
        try await mac.transport.sendNow()                       // the zone
        await cloud.setQuotaFull(true)
        try await mac.transport.put(try brief("Waiting"))
        try await mac.transport.sendNow()
        #expect(await mac.transport.status == .iCloudFull)
        #expect(try await mac.transport.list(.briefSnapshot).count == 1)
        #expect(mac.engine?.pendingSaves() == ["brief.current"])     // kept, tried again later
        await cloud.setQuotaFull(false)
        try await mac.transport.sendNow()
        #expect(await cloud.records["brief.current"] != nil)
    }

    @Test func anAccountChangeClearsEverythingAfterTheAppCleansUp() async throws {
        let cloud = FakeCloud()
        let phone = FakeDevice(cloud: cloud)
        defer { phone.cleanUp() }
        await cloud.setZoneExists(true)
        await cloud.write(try brief("Someone's"))
        try await phone.start()
        try await phone.transport.refresh()
        let seen = CallLog()
        await phone.transport.onAccountChange { change in
            let had = (try? await phone.transport.list(.briefSnapshot).count) ?? -1
            await seen.add("\(change) with \(had) record(s) still here")
        }
        await phone.engine?.emit(.account(.switched))
        #expect(await seen.lines == ["switched with 1 record(s) still here"])     // the app cleans up first
        #expect(await phone.transport.status == .signedOut)
        #expect(try await phone.transport.list(.briefSnapshot).isEmpty)
        #expect(await phone.state.data == nil)
        await #expect(throws: TransportError.unavailable("CloudKit is not set up yet")) { try await phone.transport.put(try brief("No")) }
    }

    @Test func aRelaunchWithSavedStateListsEveryRecord() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud), phone = FakeDevice(cloud: cloud)
        defer { mac.cleanUp(); phone.cleanUp() }
        try await mac.start()
        try await mac.transport.put(try brief("Hello"))
        try await mac.transport.publish(ReadingText(id: "s1", text: "Text"), ring: ring)
        try await mac.transport.sendNow()
        try await phone.start()
        try await phone.transport.refresh()
        #expect(await phone.state.data != nil)

        let again = phone.relaunched()
        // Before the engine starts: straight from disk (a cold launch shows the last Brief at once).
        #expect(try await again.transport.list(.briefSnapshot).count == 1)
        try await again.start()
        try await again.transport.refresh()                     // the saved checkpoint: nothing new arrives
        #expect(try await again.transport.list(.briefSnapshot).count == 1)
        #expect(try await again.transport.list(.readingText).count == 1)
        #expect(try await again.transport.newestMacRecord() != nil)
    }

    @Test func aFailedMirrorWriteHoldsTheCheckpointBackSoTheChangeIsFetchedAgain() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud)
        let phoneMirror = temporaryFolder("ckphone")
        let state = MemoryEngineStateStore()
        defer { mac.cleanUp(); try? FileManager.default.removeItem(at: phoneMirror) }
        try await mac.start()
        try await mac.transport.put(try brief("Important"))
        try await mac.transport.sendNow()

        // The phone's disk refuses the write (full, or the process dies mid-event).
        let mirror = SyncMirror(root: phoneMirror)
        let holder = EngineHolder()
        let phone = CloudKitSyncTransport(mirror: mirror, stateStore: state) { s, sink in
            let e = FakeEngine(cloud: cloud, state: s, sink: sink); holder.set(e); return e
        }
        try await phone.start()
        await mirror.failWrites(1)
        try await phone.refresh()
        #expect(await phone.isCheckpointBlocked)
        #expect(await state.data == nil)                         // the checkpoint did not move past the lost change
        #expect(try await phone.list(.briefSnapshot).isEmpty)

        // Next launch: from the old checkpoint, the change arrives again.
        let relaunched = CloudKitSyncTransport(mirror: SyncMirror(root: phoneMirror), stateStore: state) { s, sink in
            FakeEngine(cloud: cloud, state: s, sink: sink)
        }
        try await relaunched.start()
        try await relaunched.refresh()
        #expect(try await relaunched.list(.briefSnapshot).count == 1)
        #expect(await relaunched.isCheckpointBlocked == false)
    }

    @Test func anUnsentPutIsQueuedAgainAfterARelaunch() async throws {
        let cloud = FakeCloud()
        let phone = FakeDevice(cloud: cloud)
        defer { phone.cleanUp() }
        try await phone.start()
        let r = reply()
        try await phone.transport.publish(r, ring: ring)        // written to the mirror, never sent: the app is killed
        let again = phone.relaunched()
        try await again.start()
        #expect(again.engine?.pendingSaves() == [RecordName.make(.actionIntent, r.recordID)])
        try await again.transport.sendNow()
        #expect(await cloud.records[RecordName.make(.actionIntent, r.recordID)] != nil)
    }

    @Test func aPendingSaveWithNothingToSendIsDropped() async throws {
        let cloud = FakeCloud()
        let mac = FakeDevice(cloud: cloud)
        defer { mac.cleanUp() }
        try await mac.start()
        mac.engine?.queueSaves(["brief.current"])                // queued, but nothing in the mirror
        try await mac.transport.sendNow()
        #expect(mac.engine?.pendingSaves().isEmpty == true)
        #expect(await cloud.records.isEmpty)
    }

    @Test func aPermanentRefusalIsKeptAndReportedNotDropped() async throws {
        let cloud = FakeCloud()
        let phone = FakeDevice(cloud: cloud)
        defer { phone.cleanUp() }
        try await phone.start()
        let r = reply()
        try await phone.transport.publish(r, ring: ring)
        await cloud.refuse(RecordName.make(.actionIntent, r.recordID), with: .other("invalid"))
        try await phone.transport.sendNow()
        #expect(await phone.transport.diagnostics.lastError != nil)
        #expect(try await phone.transport.list(.actionIntent).count == 1)      // still here, unsent
        #expect(try await phone.transport.diagnostics.unsent == 1)
    }

    @Test func nothingIsWrittenBeforeStart() async throws {
        let transport = CloudKitSyncTransport(mirror: SyncMirror(root: temporaryFolder("ckidle")), stateStore: MemoryEngineStateStore()) { s, sink in
            FakeEngine(cloud: FakeCloud(), state: s, sink: sink)
        }
        #expect(try await transport.list(.briefSnapshot).isEmpty)
        await #expect(throws: TransportError.unavailable("CloudKit is not set up yet")) { try await transport.put(try brief("No")) }
        await #expect(throws: TransportError.unavailable("CloudKit is not set up yet")) { try await transport.transition("x", to: .claimed, by: "m") }
        #expect(CloudKitSyncTransport.containerID == "iCloud.dev.mpuricelli.counterphase")
    }
}

actor CallLog {
    var lines: [String] = []
    func add(_ line: String) { lines.append(line) }
}

/// The real engine's mapping, which needs no container.
@Suite struct CloudKitMappingTests {
    @Test func anEnvelopeSurvivesTheRecordMapping() throws {
        let env = Envelope(kind: .actionIntent, recordID: UUID().uuidString, schema: 1, keyVersion: 2, sealedAt: t0,
                           sealed: Data([1, 2, 3, 4]), keyID: "0a1b2c3d", state: .claimed, stateBy: "mac-1", expires: t0.addingTimeInterval(60))
        let record = CKSyncEngineDriver.record(for: ServerRecord(envelope: env))
        #expect(record.recordType == "Envelope")
        #expect(record.recordID.recordName == "intent." + env.recordID)
        #expect(record.recordID.zoneID.zoneName == "Counterphase")
        #expect(CKSyncEngineDriver.envelope(from: record) == env)
        let old = Envelope(kind: .briefSnapshot, recordID: "current", schema: 1, keyVersion: 1, sealedAt: t0, sealed: Data([9]))
        #expect(CKSyncEngineDriver.envelope(from: CKSyncEngineDriver.record(for: ServerRecord(envelope: old))) == old)
    }

    @Test func systemFieldsRebuildTheSameRecord() throws {
        let env = Envelope(kind: .briefSnapshot, recordID: "current", schema: 1, keyVersion: 1, sealedAt: t0, sealed: Data([1]))
        let first = CKSyncEngineDriver.record(for: ServerRecord(envelope: env))
        let fields = CKSyncEngineDriver.systemFields(of: first)
        let rebuilt = CKSyncEngineDriver.record(for: ServerRecord(envelope: env, systemFields: fields))
        #expect(rebuilt.recordID == first.recordID && rebuilt.recordType == first.recordType)
        #expect(CKSyncEngineDriver.envelope(from: rebuilt) == env)
        #expect(CKSyncEngineDriver.record(fromSystemFields: Data("junk".utf8)) == nil)
    }

    @Test func cloudKitErrorsMapToWhatTheTransportActsOn() throws {
        let env = Envelope(kind: .actionIntent, recordID: "i1", schema: 1, keyVersion: 1, sealedAt: t0, sealed: Data([1]), state: .withdrawn,
                           stateBy: "phone-1")
        let server = CKSyncEngineDriver.record(for: ServerRecord(envelope: env))
        let changed = CKError(.serverRecordChanged, userInfo: [CKRecordChangedErrorServerRecordKey: server])
        guard case .serverRecordChanged(let s) = CKSyncEngineDriver.failure(changed) else { Issue.record("not mapped"); return }
        #expect(s?.envelope.stamp == IntentStamp(.withdrawn, by: "phone-1"))
        #expect(CKSyncEngineDriver.failure(CKError(.zoneNotFound)) == .zoneNotFound)
        #expect(CKSyncEngineDriver.failure(CKError(.userDeletedZone)) == .userDeletedZone)
        #expect(CKSyncEngineDriver.failure(CKError(.unknownItem)) == .unknownItem)
        #expect(CKSyncEngineDriver.failure(CKError(.quotaExceeded)) == .quotaExceeded)
        #expect(CKSyncEngineDriver.failure(CKError(.networkUnavailable)) == .transient)
        if case .other = CKSyncEngineDriver.failure(CKError(.invalidArguments)) {} else { Issue.record("expected other") }
    }
}
