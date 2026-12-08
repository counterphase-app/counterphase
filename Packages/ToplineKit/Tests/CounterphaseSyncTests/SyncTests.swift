// CounterphaseSync, phase 0 of the iPhone companion (docs/ios-companion.md): sealing round trips and tamper detection,
// key rotation, intents applied once, snapshot compatibility against a schema-1 golden file, last-writer-wins, the
// folder transport and the phone's Undo. Synthetic data only.

import Testing
import Foundation
import CryptoKit
@testable import CounterphaseSync

let t0 = Date(timeIntervalSince1970: 1_796_370_000)     // 4 December 2026, 07:40 UTC

func sampleBrief(at: Date = t0, greeting: String = "Good morning, Alex") -> BriefSnapshot {
    BriefSnapshot(
        composed: at, device: "mac-1", greeting: greeting,
        mail: [MailCard(id: MailCardID.make(account: "a", messageID: "<1@example.com>"), from: "Sam Rivera", subject: "Venue",
                        line: "Asks you to pick a venue.", place: .needsYou, received: at.addingTimeInterval(-600), needsReply: true)],
        mailMore: 1,
        events: [EventCard(id: "e1", title: "Design review", start: at.addingTimeInterval(3600), end: at.addingTimeInterval(7200),
                           location: "Room 4", color: "#5B9CF0")],
        reminders: [ReminderCard(id: "r1", title: "Renew insurance", list: "Home", due: at.addingTimeInterval(1800))],
        questions: [AgentQuestionCard(id: "q1", agent: "Trip planner", question: "Which train?", choices: ["08:12", "09:40"],
                                      asked: at.addingTimeInterval(-300))],
        held: 14, worthReading: 4,
        triage: [MailCard(id: "t1", from: "Harbour Books", subject: "Shipped", line: "Arrives Saturday.", place: .held,
                          received: at.addingTimeInterval(-3600), unread: false)])
}

func intent(_ verb: ActionIntent.Verb, id: UUID = UUID(), at: Date = t0, card: String = "c1") -> ActionIntent {
    ActionIntent(id: id, created: at, device: "phone-1", target: .init(.mail, card), verb: verb)
}

/// Counts what it was asked to apply.
final class CountingHandler: IntentHandler, @unchecked Sendable {
    private let lock = NSLock()
    private var _applied: [ActionIntent] = []
    var applied: [ActionIntent] { lock.withLock { _applied } }
    @MainActor func apply(_ intent: ActionIntent) async -> IntentResult {
        lock.withLock { _applied.append(intent) }
        return .done(.applied, "Done")
    }
}

@Suite struct SealingTests {
    @Test func aSnapshotRoundTrips() throws {
        let ring = SyncKeyring.generate()
        let env = try Sealer.seal(sampleBrief(), with: ring, at: t0)
        #expect(env.kind == .briefSnapshot)
        #expect(env.recordID == "current")
        #expect(env.keyVersion == 1)
        #expect(env.schema == SyncSchema.current)
        // Nothing readable in the blob.
        #expect(String(decoding: env.sealed, as: UTF8.self).contains("Sam Rivera") == false)
        let back = try Sealer.open(env, as: BriefSnapshot.self, with: ring)
        #expect(back == sampleBrief())
    }

    @Test func schemaOneRecordsOpenWithTheOriginalAuthenticatedData() throws {
        let ring = SyncKeyring.generate()
        let plain = try Sealer.encoder().encode(sampleBrief())
        let legacyAAD = Data("counterphase-sync|brief|current|1|1".utf8)
        let box = try ChaChaPoly.seal(plain, using: ring.current.key, authenticating: legacyAAD)
        let env = Envelope(kind: .briefSnapshot, recordID: "current", schema: 1, keyVersion: 1,
                           sealedAt: t0, sealed: box.combined)
        let decoded = try Sealer.decoder().decode(Envelope.self, from: Sealer.encoder().encode(env))
        #expect(try Sealer.open(decoded, as: BriefSnapshot.self, with: ring) == sampleBrief())
    }

    @Test func schemaTwoAuthenticatesTheUTF8LengthOfTheRecordID() throws {
        let ring = SyncKeyring.generate()
        let info = DeviceInfo(id: "é|a", name: "Test", platform: .mac, appVersion: "1", lastSeen: t0)
        let env = try Sealer.seal(info, with: ring)
        let aad = Data("counterphase-sync|device|4:é|a|2|1".utf8)
        let box = try ChaChaPoly.SealedBox(combined: env.sealed)
        let plain = try ChaChaPoly.open(box, using: ring.current.key, authenticating: aad)
        #expect(try Sealer.decoder().decode(DeviceInfo.self, from: plain) == info)
    }

    @Test func aFlippedBitIsTampering() throws {
        let ring = SyncKeyring.generate()
        var env = try Sealer.seal(sampleBrief(), with: ring)
        for index in [0, env.sealed.count / 2, env.sealed.count - 1] {     // nonce, ciphertext, tag
            var bad = env
            bad.sealed[bad.sealed.startIndex + index] ^= 0x01
            #expect(throws: SealError.tampered) { try Sealer.open(bad, as: BriefSnapshot.self, with: ring) }
        }
        env.sealed = env.sealed.prefix(10)
        #expect(throws: SealError.tampered) { try Sealer.open(env, as: BriefSnapshot.self, with: ring) }
    }

    @Test func anEditedHeaderIsTampering() throws {
        let ring = SyncKeyring.generate()
        let a = intent(.archive)
        var env = try Sealer.seal(a, with: ring)
        env.recordID = UUID().uuidString            // moved to another record
        #expect(throws: SealError.tampered) { try Sealer.open(env, as: ActionIntent.self, with: ring) }

        var older = try Sealer.seal(a, with: ring)
        older.schema = 0                            // header says an older schema than was sealed
        #expect(throws: SealError.tampered) { try Sealer.open(older, as: ActionIntent.self, with: ring) }
    }

    @Test func theWrongKeyIsNeverOpened() throws {
        let theirs = SyncKeyring.generate()
        let env = try Sealer.seal(sampleBrief(), with: theirs)
        // With a key id on the envelope it says plainly that the keys differ (6 December 2026); without one, tampering.
        #expect(throws: SealError.otherKey(version: 1, found: theirs.current.id)) {
            try Sealer.open(env, as: BriefSnapshot.self, with: SyncKeyring.generate())
        }
        var bare = env
        bare.keyID = nil
        #expect(throws: SealError.tampered) { try Sealer.open(bare, as: BriefSnapshot.self, with: SyncKeyring.generate()) }
    }

    @Test func kindAndSchemaAreCheckedFirst() throws {
        let ring = SyncKeyring.generate()
        let env = try Sealer.seal(sampleBrief(), with: ring)
        #expect(throws: SealError.wrongKind(expected: .actionIntent, found: .briefSnapshot)) {
            try Sealer.open(env, as: ActionIntent.self, with: ring)
        }
        let newer = try Sealer.seal(sampleBrief(), with: ring, schema: SyncSchema.current + 1)
        #expect(throws: SealError.newerSchema(SyncSchema.current + 1)) { try Sealer.open(newer, as: BriefSnapshot.self, with: ring) }
    }
}

@Suite struct KeyRotationTests {
    @Test func olderRecordsStillOpenAfterARotation() throws {
        let v1 = SyncKeyring.generate()
        let old = try Sealer.seal(sampleBrief(), with: v1)
        let v2 = v1.rotated()
        #expect(v2.current.version == 2)
        #expect(v2.current != v1.current)
        let new = try Sealer.seal(sampleBrief(), with: v2)
        #expect(new.keyVersion == 2)
        #expect(try Sealer.open(old, as: BriefSnapshot.self, with: v2) == sampleBrief())
        #expect(try Sealer.open(new, as: BriefSnapshot.self, with: v2) == sampleBrief())
        // A device still on v1 cannot read v2 and says why.
        #expect(throws: SealError.unknownKey(version: 2)) { try Sealer.open(new, as: BriefSnapshot.self, with: v1) }
    }

    @Test func onlyAFewOldKeysAreKept() throws {
        var ring = SyncKeyring.generate()
        let old = try Sealer.seal(sampleBrief(), with: ring)
        for _ in 0..<SyncKeyring.retained { ring = ring.rotated() }
        #expect(ring.key(version: 1) != nil)
        ring = ring.rotated()
        #expect(ring.previous.count == SyncKeyring.retained)
        #expect(ring.key(version: 1) == nil)
        #expect(throws: SealError.unknownKey(version: 1)) { try Sealer.open(old, as: BriefSnapshot.self, with: ring) }
    }

    @Test func aKeyringSurvivesExportAndImport() throws {
        let ring = SyncKeyring.generate().rotated().rotated()
        let back = try SyncKeyring.imported(ring.exported())
        #expect(back == ring)
        #expect(back.current.version == 3)
        #expect(throws: SealError.unreadableKeyring) { try SyncKeyring.imported(Data(#"{"format":2,"keys":[]}"#.utf8)) }
        #expect(throws: SealError.unreadableKeyring) {
            try SyncKeyring.imported(Data(#"{"format":1,"keys":[{"version":1,"key":"c2hvcnQ="}]}"#.utf8))
        }
    }

    @Test func theKeyringStoreKeepsWhatItIsGiven() async throws {
        let store = MemoryKeyringStore()
        #expect(try await store.load() == nil)
        let ring = SyncKeyring.generate()
        try await store.save(ring)
        #expect(try await store.load() == ring)
        try await store.erase()
        #expect(try await store.load() == nil)
    }
}

@Suite struct IntentTests {
    @Test func anIntentIsAppliedOnceHoweverOftenItArrives() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = CountingHandler()
        let processor = IntentProcessor(transport: transport, handler: handler)
        let a = intent(.archive)
        try await transport.publish(a, ring: ring, at: t0)

        let first = try await processor.drain(ring: ring, now: t0)
        #expect(first.acks.map(\.outcome) == [.applied])
        #expect(try await transport.list(.actionIntent).isEmpty)
        #expect(try await transport.read(ActionAck.self, id: a.id.uuidString, ring: ring)?.outcome == .applied)

        // Delivered again (a retry, a second device relaying it): acknowledged, not applied.
        try await transport.publish(a, ring: ring, at: t0)
        let second = try await processor.drain(ring: ring, now: t0.addingTimeInterval(5))
        #expect(second.acks.map(\.outcome) == [.duplicate])
        #expect(handler.applied.count == 1)
    }

    @Test func theJournalCarriesAcrossLaunches() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = CountingHandler()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("cp-journal-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let a = intent(.show)
        try await transport.publish(a, ring: ring)
        _ = try await IntentProcessor(transport: transport, handler: handler, store: FileJournalStore(url: url)).drain(ring: ring, now: t0)

        let restored = try await FileJournalStore(url: url).load()
        #expect(restored[a.id]?.phase == .done)
        try await transport.publish(a, ring: ring)
        let again = try await IntentProcessor(transport: transport, handler: handler, store: FileJournalStore(url: url)).drain(ring: ring, now: t0)
        #expect(again.acks.map(\.outcome) == [.duplicate])
        #expect(handler.applied.count == 1)
    }

    @Test func thePhaseZeroLedgerMovesIntoTheJournal() async throws {
        var ledger = ActionLedger()
        let id = UUID()
        ledger.record(id, at: t0)
        let journal = ExecutionJournal.migrating(ActionLedger.decoded(ledger.encoded()), owner: "mac-1")
        #expect(journal[id]?.phase == .done && journal[id]?.acked == true)
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = CountingHandler()
        try await transport.publish(intent(.archive, id: id), ring: ring)
        let report = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1",
                                               store: MemoryJournalStore(journal)).drain(ring: ring, now: t0)
        #expect(report.acks.map(\.outcome) == [.duplicate])
        #expect(handler.applied.isEmpty)
    }

    @Test func intentsApplyOldestFirstAndOldOnesExpire() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = CountingHandler()
        let later = intent(.holdBack, at: t0.addingTimeInterval(60))
        let earlier = intent(.show, at: t0)
        let stale = intent(.archive, at: t0.addingTimeInterval(-IntentProcessor.maxAge - 60))
        for i in [later, earlier, stale] { try await transport.publish(i, ring: ring, at: t0.addingTimeInterval(120)) }
        let report = try await IntentProcessor(transport: transport, handler: handler).drain(ring: ring, now: t0.addingTimeInterval(120))
        #expect(report.acks.map(\.intent) == [stale.id, earlier.id, later.id])
        #expect(report.acks.map(\.outcome) == [.expired, .applied, .applied])
        #expect(handler.applied.map(\.id) == [earlier.id, later.id])
    }

    @Test func anUnreadableIntentIsNeverApplied() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = CountingHandler()
        var env = try Sealer.seal(intent(.archive), with: ring)
        env.sealed[env.sealed.startIndex + 20] ^= 0xFF
        await transport.overwrite(env)
        let report = try await IntentProcessor(transport: transport, handler: handler).drain(ring: ring, now: t0)
        #expect(report.acks.isEmpty)
        #expect(report.unreadable == [env.recordID])
        #expect(handler.applied.isEmpty)
        #expect(try await transport.list(.actionIntent).count == 1)      // left for a newer build or key
    }

    @Test func verbsKeepTheirWireForm() throws {
        let e = Sealer.encoder()
        let until = Date(timeIntervalSince1970: 1_796_407_200)
        #expect(String(decoding: try e.encode(ActionIntent.Verb.archive), as: UTF8.self) == #"{"kind":"archive"}"#)
        #expect(String(decoding: try e.encode(ActionIntent.Verb.later(until: until)), as: UTF8.self) == #"{"kind":"later","until":1796407200000}"#)
        #expect(String(decoding: try e.encode(ActionIntent.Verb.answer(text: "08:12")), as: UTF8.self) == #"{"kind":"answer","text":"08:12"}"#)
        // A verb from a newer phone reads as unknown, not as an error.
        let future = try Sealer.decoder().decode(ActionIntent.Verb.self, from: Data(#"{"kind":"snooze","minutes":5}"#.utf8))
        #expect(future == .unknown("snooze"))
        for v in [ActionIntent.Verb.archive, .later(until: until), .show, .holdBack, .answer(text: "Yes")] {
            #expect(try Sealer.decoder().decode(ActionIntent.Verb.self, from: e.encode(v)) == v)
        }
    }
}

@Suite struct SnapshotCompatibilityTests {
    static func golden(_ name: String) throws -> Data {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Golden"))
        return try Data(contentsOf: url)
    }

    /// The Brief as phase 0 wrote it on 4 December 2026, before the fields of 6 December: still decodes, the new fields
    /// at their defaults. (Byte-for-byte checks of every kind are in ContractTests, against the regenerated goldens.)
    @Test func aPhaseZeroBriefStillDecodes() throws {
        let data = try Self.golden("brief-snapshot-phase0")
        let decoded = try Sealer.decoder().decode(BriefSnapshot.self, from: data)
        #expect(decoded == sampleBrief())
    }

    @Test func aSchemaOneIntentStillDecodes() throws {
        let data = try Self.golden("action-intent-v1")
        let decoded = try Sealer.decoder().decode(ActionIntent.self, from: data)
        #expect(decoded.id == UUID(uuidString: "6F1D2C3B-4A59-4E6F-8A7B-9C0D1E2F3A4B"))
        #expect(decoded.verb == .later(until: Date(timeIntervalSince1970: 1_796_407_200)))
        #expect(decoded.target == .init(.mail, "c1"))
    }

    @Test func fieldsAddedLaterDefaultWhenAbsent() throws {
        // A minimal Brief, as a first-cut writer without `triage` or counts would send it.
        let json = #"{"composed":1796370000000,"device":"mac-1","greeting":"Hello","mail":[]}"#
        let b = try Sealer.decoder().decode(BriefSnapshot.self, from: Data(json.utf8))
        #expect(b.triage.isEmpty && b.events.isEmpty && b.held == 0 && b.questions.isEmpty)
        // Unknown fields from a newer writer are ignored.
        let newer = #"{"composed":1796370000000,"device":"mac-1","greeting":"Hello","weatherLine":"Sunny"}"#
        #expect(try Sealer.decoder().decode(BriefSnapshot.self, from: Data(newer.utf8)).greeting == "Hello")
    }

    @Test func everyRecordRoundTrips() throws {
        let ring = SyncKeyring.generate()
        let reading = ReadingSnapshot(composed: t0, device: "mac-1", items: [
            ReadingItem(id: "s1", kind: .article, title: "Quiet mornings", source: "Slow Notes", gist: "An essay.", minutes: 6,
                        saved: t0, url: URL(string: "https://example.com/a"), text: "Text"),
        ])
        #expect(try Sealer.open(Sealer.seal(reading, with: ring), as: ReadingSnapshot.self, with: ring) == reading)
        let ack = ActionAck(intent: UUID(), outcome: .rejected, message: "Gone", at: t0)
        #expect(try Sealer.open(Sealer.seal(ack, with: ring), as: ActionAck.self, with: ring) == ack)
        let device = DeviceInfo(id: "mac-1", name: "Test Mac", platform: .mac, appVersion: "0.1.0", lastSeen: t0)
        #expect(try Sealer.open(Sealer.seal(device, with: ring), as: DeviceInfo.self, with: ring) == device)
    }

    @Test func cardIDsAreStableAndOpaque() {
        let a = MailCardID.make(account: "iCloud", messageID: "<x@example.com>")
        #expect(a == MailCardID.make(account: "icloud", messageID: "<x@example.com>"))
        #expect(a != MailCardID.make(account: "Gmail", messageID: "<x@example.com>"))
        #expect(a.count == 24)
        #expect(!a.contains("example"))
    }
}

@Suite struct LastWriterWinsTests {
    @Test func theLaterComposeWinsWhateverArrivesLast() {
        let early = sampleBrief(at: t0, greeting: "Early")
        let late = sampleBrief(at: t0.addingTimeInterval(60), greeting: "Late")
        #expect(SnapshotRule.winner(held: early, incoming: late) == late)
        #expect(SnapshotRule.winner(held: late, incoming: early) == late)
        #expect(SnapshotRule.winner(held: nil, incoming: early) == early)
        let tie = sampleBrief(at: t0, greeting: "Tie")
        #expect(SnapshotRule.winner(held: early, incoming: tie) == early)
    }

    @Test func aMacNeverOverwritesANewerSnapshot() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let late = sampleBrief(at: t0.addingTimeInterval(60), greeting: "Late")
        #expect(try await SnapshotRule.publish(late, to: transport, ring: ring))
        #expect(try await SnapshotRule.publish(sampleBrief(at: t0, greeting: "Early"), to: transport, ring: ring) == false)
        #expect(try await transport.read(BriefSnapshot.self, id: "current", ring: ring)?.greeting == "Late")
        let later = sampleBrief(at: t0.addingTimeInterval(120), greeting: "Later")
        #expect(try await SnapshotRule.publish(later, to: transport, ring: ring))
        #expect(try await transport.read(BriefSnapshot.self, id: "current", ring: ring)?.greeting == "Later")
    }

    @Test func anUnreadableHeldSnapshotIsReplaced() async throws {
        let transport = MemorySyncTransport()
        try await SnapshotRule.publish(sampleBrief(at: t0.addingTimeInterval(600)), to: transport, ring: SyncKeyring.generate())
        let mine = SyncKeyring.generate()
        #expect(try await SnapshotRule.publish(sampleBrief(at: t0), to: transport, ring: mine))
        #expect(try await transport.read(BriefSnapshot.self, id: "current", ring: mine)?.composed == t0)
    }
}

@Suite struct TransportTests {
    func tempFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-sync-tests-\(UUID().uuidString)", isDirectory: true)
    }

    @Test func theFolderTransportStoresListsAndDeletes() async throws {
        let root = tempFolder()
        defer { try? FileManager.default.removeItem(at: root) }
        let ring = SyncKeyring.generate()
        let folder = FolderSyncTransport(root: root)
        let a = intent(.archive, at: t0), b = intent(.show, at: t0)
        try await folder.publish(b, ring: ring, at: t0.addingTimeInterval(1))
        try await folder.publish(a, ring: ring, at: t0)
        #expect(try await folder.list(.actionIntent).map(\.recordID) == [a.recordID, b.recordID])
        #expect(try await folder.read(ActionIntent.self, id: a.recordID, ring: ring) == a)
        try await folder.delete(.actionIntent, id: a.recordID)
        try await folder.delete(.actionIntent, id: a.recordID)          // twice is fine
        #expect(try await folder.list(.actionIntent).map(\.recordID) == [b.recordID])
        #expect(try await folder.list(.actionAck).isEmpty)
        // On disk: sealed only.
        let file = root.appendingPathComponent("intent/\(b.recordID).json")
        let text = try String(contentsOf: file, encoding: .utf8)
        #expect(text.contains("\"sealed\"") && !text.contains("phone-1"))
    }

    @Test func idsCannotLeaveTheFolder() {
        #expect(FolderSyncTransport.fileName("../../etc/passwd") == "______etc_passwd.json")
        #expect(FolderSyncTransport.fileName("current") == "current.json")
        #expect(FolderSyncTransport.fileName("") == "_.json")
    }

    @Test func theFolderTransportDrivesTheWholeLoop() async throws {
        let root = tempFolder()
        defer { try? FileManager.default.removeItem(at: root) }
        let ring = SyncKeyring.generate()
        let mac = FolderSyncTransport(root: root), phone = FolderSyncTransport(root: root)
        let handler = CountingHandler()
        let outbox = ActionOutbox(transport: phone)
        let a = intent(.archive)
        try await outbox.send(a, ring: ring)
        #expect(await outbox.waiting.map(\.id) == [a.id])
        _ = try await IntentProcessor(transport: mac, handler: handler).drain(ring: ring, now: t0)
        let acks = try await outbox.collectAcks(ring: ring)
        #expect(acks.map(\.intent) == [a.id])
        #expect(await outbox.waiting.isEmpty)
        #expect(try await phone.list(.actionAck).isEmpty)
    }
}

@Suite struct OutboxTests {
    @Test func undoWithdrawsAnIntentTheMacHasNotSeen() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = CountingHandler()
        let outbox = ActionOutbox(transport: transport)
        let a = intent(.archive)
        try await outbox.send(a, ring: ring)
        #expect(try await outbox.undo(a.id, ring: ring) == .withdrawn)
        _ = try await IntentProcessor(transport: transport, handler: handler).drain(ring: ring, now: t0)
        #expect(handler.applied.isEmpty)
        #expect(try await outbox.undo(a.id, ring: ring) == .unknown)
    }

    @Test func undoAfterTheMacAppliedItSaysSo() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let outbox = ActionOutbox(transport: transport)
        let a = intent(.archive)
        try await outbox.send(a, ring: ring)
        _ = try await IntentProcessor(transport: transport, handler: CountingHandler()).drain(ring: ring, now: t0)
        guard case .alreadyApplied(let ack) = try await outbox.undo(a.id, ring: ring) else {
            Issue.record("expected alreadyApplied"); return
        }
        #expect(ack.intent == a.id && ack.outcome == .applied)
    }
}



@Suite struct ChangeFanoutTests {
    @Test func cancellingAConsumerRemovesOnlyItsWatcher() async throws {
        let fanout = ChangeFanout()
        let (_, cancelled) = fanout.stream()
        let (_, kept) = fanout.stream()
        let consumer = Task {
            for await _ in cancelled {}
        }
        #expect(fanout.watcherCount == 2)
        consumer.cancel()
        await consumer.value
        #expect(fanout.watcherCount == 1)
        fanout.send([.device])
        var iterator = kept.makeAsyncIterator()
        #expect(await iterator.next() == [.device])
    }
}
