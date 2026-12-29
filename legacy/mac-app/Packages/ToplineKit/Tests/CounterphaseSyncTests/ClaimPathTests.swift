// One authoritative claim path per intent (plan §4.3, §10 amendment 3): conditional transitions, the persisted execution
// journal, a lost claim response, concurrent drains, a crash before and after delivery, and a publisher handover.
// Invented data only; memory and folder transports.

import Testing
import Foundation
@testable import CounterphaseSync

/// Records deliveries; can defer, and can answer reconcile.
final class DeliveryHandler: IntentHandler, @unchecked Sendable {
    private let lock = NSLock()
    private var _delivered: [UUID] = []
    private var _reconciled: [UUID] = []
    var deferring = false
    var check: DeliveryCheck = .unknown
    var delivered: [UUID] { lock.withLock { _delivered } }
    var reconciled: [UUID] { lock.withLock { _reconciled } }

    @MainActor func apply(_ intent: ActionIntent) async -> IntentResult {
        if lock.withLock({ deferring }) { return .deferred("Not loaded") }
        await Task.yield()
        lock.withLock { _delivered.append(intent.id) }
        return .done(.applied, "Sent")
    }

    @MainActor func reconcile(_ intent: ActionIntent) async -> DeliveryCheck {
        lock.withLock { _reconciled.append(intent.id) }
        return lock.withLock { check }
    }
}

/// A store that "crashes" at a chosen phase: it throws, after or before the write reached disk.
actor CrashingJournalStore: ExecutionJournalStore {
    enum Crash: Error { case now }
    var journal = ExecutionJournal()
    var crashAt: (phase: ExecutionEntry.Phase, afterWrite: Bool)?

    init(crashAt: (phase: ExecutionEntry.Phase, afterWrite: Bool)?) { self.crashAt = crashAt }

    func load() async throws -> ExecutionJournal { journal }

    func save(_ j: ExecutionJournal) async throws {
        if let c = crashAt, j.entries.values.contains(where: { $0.phase == c.phase }) {
            crashAt = nil
            if c.afterWrite { journal = j }
            throw Crash.now
        }
        journal = j
    }
}

/// Performs the transition, then loses the answer (a claim whose response never arrived).
actor LossyTransport: ConditionalTransport {
    let inner = MemorySyncTransport()
    var loseNext = 0
    func lose(_ n: Int) { loseNext = n }
    func put(_ envelope: Envelope) async throws { try await inner.put(envelope) }
    func list(_ kind: RecordKind) async throws -> [Envelope] { try await inner.list(kind) }
    func get(_ kind: RecordKind, id: String) async throws -> Envelope? { try await inner.get(kind, id: id) }
    func delete(_ kind: RecordKind, id: String) async throws { try await inner.delete(kind, id: id) }
    func transition(_ id: String, to state: IntentState, by device: String) async throws -> IntentStamp {
        let stood = try await inner.transition(id, to: state, by: device)
        if loseNext > 0 { loseNext -= 1; throw TransportError.unavailable("No answer") }
        return stood
    }
}

func reply(_ id: UUID = UUID(), at: Date = t0) -> ActionIntent {
    ActionIntent.make(id: id, created: at, device: "phone-1", target: .init(.mail, "c1"), verb: .reply(text: "Hi"))
}

@Suite struct TransitionTests {
    /// Of a claim and a withdrawal racing out of `pending`, exactly one stands, and both sides hear the same winner.
    func race(_ transport: some ConditionalTransport, rounds: Int) async throws {
        let ring = SyncKeyring.generate()
        var macWins = 0, phoneWins = 0
        for round in 0..<rounds {
            let i = reply(at: t0.addingTimeInterval(Double(round)))
            try await transport.publish(i, ring: ring)
            async let mac = transport.transition(i.recordID, to: .claimed, by: "mac-1")
            async let phone = transport.transition(i.recordID, to: .withdrawn, by: "phone-1")
            let (m, p) = try await (mac, phone)
            #expect(m == p, "both sides hear the same winner")
            #expect(m == IntentStamp(.claimed, by: "mac-1") || m == IntentStamp(.withdrawn, by: "phone-1"))
            #expect(try await transport.get(.actionIntent, id: i.recordID)?.stamp == m)
            if m.state == .claimed { macWins += 1 } else { phoneWins += 1 }
            // A retry of the move that stood returns it again; the loser's retry changes nothing.
            #expect(try await transport.transition(i.recordID, to: m.state, by: m.by) == m)
            try await transport.delete(.actionIntent, id: i.recordID)
        }
        #expect(macWins + phoneWins == rounds)
    }

    @Test func exactlyOneMoveStandsOverAThousandInterleavingsInMemory() async throws {
        try await race(MemorySyncTransport(), rounds: 1000)
    }

    @Test func exactlyOneMoveStandsOnTheFolderTransport() async throws {
        let root = temporaryFolder("transition")
        defer { try? FileManager.default.removeItem(at: root) }
        try await race(FolderSyncTransport(root: root), rounds: 200)
    }

    @Test func aMissingIntentSaysSo() async throws {
        await #expect(throws: TransportError.missing("nope")) { try await MemorySyncTransport().transition("nope", to: .claimed, by: "m") }
    }

    @Test func theOutboxSaysCancelledOnlyWhenTheWithdrawalStood() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let outbox = ActionOutbox(transport: transport)
        let won = reply(), lost = reply()
        try await outbox.send(won, ring: ring)
        try await outbox.send(lost, ring: ring)
        _ = try await transport.transition(lost.recordID, to: .claimed, by: "mac-1")
        #expect(try await outbox.cancel(won.id, by: "phone-1") == .cancelled)
        #expect(try await outbox.cancel(lost.id, by: "phone-1") == .alreadyClaimed)
        #expect(try await outbox.cancel(UUID(), by: "phone-1") == .gone)
    }
}

@Suite struct ClaimPathTests {
    @Test func aWithdrawnReplyIsNeverSentOverAThousandInterleavings() async throws {
        let ring = SyncKeyring.generate()
        for round in 0..<1000 {
            let transport = MemorySyncTransport()
            let handler = DeliveryHandler()
            let processor = IntentProcessor(transport: transport, handler: handler, device: "mac-1")
            let outbox = ActionOutbox(transport: transport)
            let r = reply(at: t0)
            try await outbox.send(r, ring: ring)
            async let drained = processor.drain(ring: ring, now: t0)
            async let cancelled = outbox.cancel(r.id, by: "phone-1")
            let (report, cancel) = try await (drained, cancelled)
            if cancel == .cancelled {
                #expect(handler.delivered.isEmpty, "round \(round): sent after a confirmed withdrawal")
                #expect(report.acks.allSatisfy { $0.outcome == .withdrawn })
            } else {
                #expect(handler.delivered == [r.id])
            }
        }
    }

    @Test func aReplyIsDeliveredOnlyAfterTheClaimStood() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = DeliveryHandler()
        let r = reply()
        try await transport.publish(r, ring: ring)
        let report = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1").drain(ring: ring, now: t0)
        #expect(report.acks.map(\.outcome) == [.applied])
        #expect(handler.delivered == [r.id])
        // Without a conditional transport an irreversible verb is refused, never delivered on trust.
        let plain = PlainTransport()
        try await plain.publish(reply(), ring: ring)
        let other = DeliveryHandler()
        let refused = try await IntentProcessor(transport: plain, handler: other, device: "mac-1").drain(ring: ring, now: t0)
        #expect(refused.acks.map(\.outcome) == [.rejected] && other.delivered.isEmpty)
    }

    @Test func aLostClaimResponseNeverDeliversTwiceOrBlindly() async throws {
        let ring = SyncKeyring.generate()
        let transport = LossyTransport()
        let handler = DeliveryHandler()
        let store = MemoryJournalStore()
        let r = reply()
        try await transport.publish(r, ring: ring)
        await transport.lose(1)
        let processor = IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store)
        let first = try await processor.drain(ring: ring, now: t0)
        #expect(first.waiting == [r.id] && first.acks.isEmpty && handler.delivered.isEmpty)
        #expect(try await store.load()[r.id]?.phase == .claiming)
        // Next pass: the claim that did stand is recognised as this Mac's, and delivered once.
        let second = try await processor.drain(ring: ring, now: t0.addingTimeInterval(5))
        #expect(second.acks.map(\.outcome) == [.applied])
        #expect(handler.delivered == [r.id])
    }

    @Test func concurrentDrainsDeliverOnce() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = DeliveryHandler()
        let processor = IntentProcessor(transport: transport, handler: handler, device: "mac-1")
        let intents = [reply(at: t0), intent(.archive, at: t0.addingTimeInterval(1)), reply(at: t0.addingTimeInterval(2))]
        for i in intents { try await transport.publish(i, ring: ring) }
        async let a = processor.drain(ring: ring, now: t0)
        async let b = processor.drain(ring: ring, now: t0)
        async let c = processor.drain(ring: ring, now: t0)
        let reports = try await [a, b, c]
        #expect(Set(handler.delivered) == Set(intents.map(\.id)) && handler.delivered.count == 3)
        #expect(reports.flatMap(\.acks).filter { $0.outcome == .applied }.count == 3)

        // Two Macs on one store: only one carries out an irreversible intent.
        let shared = MemorySyncTransport()
        let h1 = DeliveryHandler(), h2 = DeliveryHandler()
        let r = reply()
        try await shared.publish(r, ring: ring)
        async let x = IntentProcessor(transport: shared, handler: h1, device: "mac-1").drain(ring: ring, now: t0)
        async let y = IntentProcessor(transport: shared, handler: h2, device: "mac-2").drain(ring: ring, now: t0)
        _ = try await (x, y)
        #expect(h1.delivered.count + h2.delivered.count == 1)
    }

    @Test func aCrashBeforeDeliveryDeliversOnceAfterRelaunch() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let store = CrashingJournalStore(crashAt: (.delivering, afterWrite: true))
        let handler = DeliveryHandler()
        let r = reply()
        try await transport.publish(r, ring: ring)
        await #expect(throws: CrashingJournalStore.Crash.self) {
            _ = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        }
        #expect(handler.delivered.isEmpty)
        #expect(await store.journal[r.id]?.phase == .delivering)
        // Relaunch: the handler is asked first; it finds nothing went out, so it is delivered now, once.
        handler.check = .notDelivered
        let report = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        #expect(handler.reconciled == [r.id])
        #expect(handler.delivered == [r.id])
        #expect(report.acks.map(\.outcome) == [.applied])
    }

    @Test func aCrashAfterDeliveryNeverDeliversAgain() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let store = CrashingJournalStore(crashAt: (.done, afterWrite: false))
        let handler = DeliveryHandler()
        let r = reply()
        try await transport.publish(r, ring: ring)
        await #expect(throws: CrashingJournalStore.Crash.self) {
            _ = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        }
        #expect(handler.delivered == [r.id])
        #expect(await store.journal[r.id]?.phase == .delivering)

        // The handler can look it up by the UUID: delivered, so it is acknowledged, not sent again.
        handler.check = .delivered(.applied, "Sent")
        let found = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        #expect(found.acks.map(\.outcome) == [.applied])
        #expect(handler.delivered == [r.id])
    }

    @Test func anAmbiguousDeliveryBecomesCheckOnMac() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let store = CrashingJournalStore(crashAt: (.done, afterWrite: false))
        let handler = DeliveryHandler()
        let r = reply()
        try await transport.publish(r, ring: ring)
        _ = try? await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        handler.check = .unknown
        let report = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        #expect(report.acks.map(\.outcome) == [.uncertain])
        #expect(handler.delivered.count == 1)
        // Delivered again later (the phone's copy): the same decision, still never a second send.
        try await transport.publish(r, ring: ring)
        let again = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store).drain(ring: ring, now: t0)
        #expect(again.acks.map(\.outcome) == [.duplicate] && handler.delivered.count == 1)
    }

    @Test func aPublisherHandoverNeverRunsTheOldMacsClaim() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let storeA = CrashingJournalStore(crashAt: (.delivering, afterWrite: true))
        let a = DeliveryHandler(), b = DeliveryHandler()
        let r = reply()
        try await transport.publish(r, ring: ring)
        // Mac A claims, then dies before delivering.
        _ = try? await IntentProcessor(transport: transport, handler: a, device: "mac-a", store: storeA).drain(ring: ring, now: t0)
        #expect(try await transport.get(.actionIntent, id: r.recordID)?.stamp == IntentStamp(.claimed, by: "mac-a"))
        // Mac B now publishes: it sees A's claim and leaves it.
        let reportB = try await IntentProcessor(transport: transport, handler: b, device: "mac-b").drain(ring: ring, now: t0)
        #expect(reportB.skipped == [r.id] && b.delivered.isEmpty)
        // Mac A returns, no longer the publisher, and finishes its own claim once.
        a.check = .notDelivered
        let reportA = try await IntentProcessor(transport: transport, handler: a, device: "mac-a", store: storeA,
                                                isPublisher: { false }).drain(ring: ring, now: t0)
        #expect(reportA.acks.map(\.outcome) == [.applied] && a.delivered == [r.id])
        // A Mac that does not publish takes no new intents.
        let fresh = reply()
        try await transport.publish(fresh, ring: ring)
        let idle = try await IntentProcessor(transport: transport, handler: a, device: "mac-a", store: storeA,
                                             isPublisher: { false }).drain(ring: ring, now: t0)
        #expect(idle.acks.isEmpty && a.delivered == [r.id])
    }

    @Test func aDifferentPayloadUnderTheSameIDIsNeverCarriedOut() async throws {
        let ring = SyncKeyring.generate()
        let transport = LossyTransport()
        let store = MemoryJournalStore()
        let handler = DeliveryHandler()
        let id = UUID()
        try await transport.publish(reply(id), ring: ring)
        await transport.lose(1)
        let processor = IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store)
        _ = try await processor.drain(ring: ring, now: t0)        // left `claiming`, bound to the first payload
        var swapped = try Sealer.seal(ActionIntent.make(id: id, created: t0, device: "phone-1", target: .init(.mail, "c1"),
                                                        verb: .reply(text: "Something else")), with: ring)
        swapped = swapped.with(state: .claimed, by: "mac-1")
        try await transport.put(swapped)
        let report = try await processor.drain(ring: ring, now: t0)
        #expect(report.skipped == [id] && handler.delivered.isEmpty)
    }

    @Test func expiredIrreversibleIntentsAreNeverCarriedOutLate() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = DeliveryHandler()
        try await transport.publish(reply(at: t0), ring: ring)
        let report = try await IntentProcessor(transport: transport, handler: handler, device: "mac-1")
            .drain(ring: ring, now: t0.addingTimeInterval(86_400 + 60))
        #expect(report.acks.map(\.outcome) == [.expired] && handler.delivered.isEmpty)
    }

    @Test func aDeferredIntentWaitsWithNothingDoneAndNoAck() async throws {
        let ring = SyncKeyring.generate()
        let transport = MemorySyncTransport()
        let handler = DeliveryHandler()
        handler.deferring = true
        let store = MemoryJournalStore()
        let processor = IntentProcessor(transport: transport, handler: handler, device: "mac-1", store: store)
        let archive = intent(.archive), r = reply(at: t0.addingTimeInterval(1))
        try await transport.publish(archive, ring: ring)
        try await transport.publish(r, ring: ring)
        let first = try await processor.drain(ring: ring, now: t0)
        #expect(first.acks.isEmpty && Set(first.waiting) == [archive.id, r.id])
        let acks = try await transport.list(.actionAck), left = try await transport.list(.actionIntent)
        #expect(acks.isEmpty && left.count == 2)
        #expect(try await store.load()[archive.id] == nil)                  // nothing recorded for a reversible verb
        #expect(try await store.load()[r.id]?.phase == .claimed)            // the claim stands; nothing delivered
        handler.deferring = false
        let second = try await processor.drain(ring: ring, now: t0.addingTimeInterval(30))
        #expect(second.acks.map(\.outcome) == [.applied, .applied])
        #expect(handler.delivered == [archive.id, r.id])
    }

    @Test func theJournalKeepsDecisionsUntilWellAfterTheDeadline() {
        var j = ExecutionJournal()
        let id = UUID(), pending = UUID()
        j[id] = ExecutionEntry(phase: .done, digest: "d", owner: "m", verb: "reply", outcome: .applied, acked: true,
                               deadline: t0, updated: t0)
        j[pending] = ExecutionEntry(phase: .claiming, digest: "d", owner: "m", verb: "reply", deadline: t0, updated: t0)
        j.prune(now: t0.addingTimeInterval(ExecutionJournal.keep - 60))
        #expect(j[id] != nil)
        j.prune(now: t0.addingTimeInterval(ExecutionJournal.keep + 60))
        #expect(j[id] == nil && j[pending] != nil)       // undecided entries are never pruned
    }
}

/// A transport with no conditional save (an older store).
actor PlainTransport: SyncTransport {
    let inner = MemorySyncTransport()
    func put(_ envelope: Envelope) async throws { try await inner.put(envelope) }
    func list(_ kind: RecordKind) async throws -> [Envelope] { try await inner.list(kind) }
    func get(_ kind: RecordKind, id: String) async throws -> Envelope? { try await inner.get(kind, id: id) }
    func delete(_ kind: RecordKind, id: String) async throws { try await inner.delete(kind, id: id) }
}
