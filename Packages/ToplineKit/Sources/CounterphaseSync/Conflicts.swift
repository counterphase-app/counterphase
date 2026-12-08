// The conflict rules (proposal §4, phase 0 of docs/ios-companion.md):
// - Snapshots: one writer (the Mac); last writer wins by the Mac's `composed` time, never by arrival order. An older
//   snapshot that turns up late is ignored, and a Mac never overwrites a newer snapshot with an older one.
// - Actions: an append-only log of intents with idempotency ids. The Mac applies each one once, through its own actions,
//   writes an ack, and removes the intent. A second delivery of the same id is acknowledged as a duplicate and does
//   nothing. Until the ack exists, the phone may take its intent back (Undo).

import Foundation

// MARK: - Snapshots

public protocol TimedSnapshot: SyncRecord {
    var composed: Date { get }
}

extension BriefSnapshot: TimedSnapshot {}
extension ReadingSnapshot: TimedSnapshot {}

public enum SnapshotRule {
    /// Which of two snapshots stands: the later `composed`; on a tie, the one already held (so re-delivery is a no-op).
    public static func winner<S: TimedSnapshot>(held: S?, incoming: S) -> S {
        guard let held else { return incoming }
        return incoming.composed > held.composed ? incoming : held
    }

    /// Publishes `snapshot` unless the transport already holds a newer one. Returns whether it was written.
    /// A held envelope that cannot be opened (an old key, tampering) is replaced.
    @discardableResult
    public static func publish<S: TimedSnapshot>(_ snapshot: S, to transport: any SyncTransport, ring: SyncKeyring,
                                                 at now: Date = Date()) async throws -> Bool {
        if let env = try await transport.get(S.kind, id: snapshot.recordID),
           let held = try? Sealer.open(env, as: S.self, with: ring),
           held.composed > snapshot.composed {
            return false
        }
        try await transport.publish(snapshot, ring: ring, at: now)
        return true
    }
}

// MARK: - The Mac's ledger

/// The intent ids the Mac has applied, with when. Kept for `ActionLedger.keep`, longer than any intent may wait
/// (`IntentProcessor.maxAge`), so a late duplicate is still recognised. The caller persists it (`encoded()`).
public struct ActionLedger: Codable, Sendable, Equatable {
    public private(set) var applied: [UUID: Date] = [:]
    public static let keep: TimeInterval = 30 * 86_400

    public init() {}

    public func contains(_ id: UUID) -> Bool { applied[id] != nil }

    public mutating func record(_ id: UUID, at: Date) { applied[id] = at }

    public mutating func prune(now: Date) {
        applied = applied.filter { now.timeIntervalSince($0.value) < Self.keep }
    }

    public func encoded() -> Data { (try? Sealer.encoder().encode(self)) ?? Data() }

    public static func decoded(_ data: Data?) -> ActionLedger {
        guard let data, let l = try? Sealer.decoder().decode(ActionLedger.self, from: data) else { return ActionLedger() }
        return l
    }
}

/// What a handler did with one intent.
public enum IntentResult: Sendable, Equatable {
    /// Decided, after the real outcome is known (amendment 2): the ack says this.
    case done(ActionAck.Outcome, String)
    /// Not now, and nothing was done (the inbox is still loading). The intent stays for a later drain; no ack is written.
    case deferred(String)
}

/// After a crash while delivering: whether the delivery happened.
public enum DeliveryCheck: Sendable, Equatable {
    case delivered(ActionAck.Outcome, String)
    case notDelivered
    /// Cannot tell. The phone is told "Check on your Mac" and is never offered a second try.
    case unknown
}

/// What the Mac does with one intent. Called on the main actor, where the app's actions live.
public protocol IntentHandler: Sendable {
    /// Carries the intent out and returns only once the real outcome is known (a mailbox write confirmed or rolled back).
    @MainActor func apply(_ intent: ActionIntent) async -> IntentResult
    /// The journal says a delivery started and never finished. Reversible verbs default to `notDelivered` (applying them
    /// again finds them already done); everything else to `unknown`, unless the handler can look it up by the UUID.
    @MainActor func reconcile(_ intent: ActionIntent) async -> DeliveryCheck
}

extension IntentHandler {
    @MainActor public func reconcile(_ intent: ActionIntent) async -> DeliveryCheck {
        intent.verb.intentClass == .reversible ? .notDelivered : .unknown
    }
}

/// Drains intents from a transport: opens each, carries it out at most once, writes its ack and removes it.
///
/// One authoritative path per intent (amendment 3): every step that matters is written to the execution journal first.
/// Irreversible verbs and requests are claimed in the store (`ConditionalTransport`) before anything happens, and are
/// delivered only after the store confirmed this Mac's claim. Only the publishing Mac takes new intents; a Mac that is no
/// longer the publisher still finishes the ones it claimed. Drains never overlap.
public actor IntentProcessor {
    /// Reversible intents older than this are acknowledged as expired, not applied: a week-old "archive" is not what the
    /// owner means now. Irreversible ones carry their own, shorter `notAfter`.
    public static let maxAge: TimeInterval = ActionIntent.Verb.reversibleLifetime

    /// This Mac (`DeviceInfo.id`).
    public let device: String
    private let transport: any SyncTransport
    private let handler: any IntentHandler
    private let store: any ExecutionJournalStore
    private let isPublisher: @Sendable () async -> Bool
    private var journal: ExecutionJournal?
    private var running: Task<Report, any Error>?

    public init(transport: any SyncTransport, handler: any IntentHandler, device: String = "mac",
                store: any ExecutionJournalStore = MemoryJournalStore(), isPublisher: @escaping @Sendable () async -> Bool = { true }) {
        self.transport = transport
        self.handler = handler
        self.device = device
        self.store = store
        self.isPublisher = isPublisher
    }

    public struct Report: Sendable, Equatable {
        public var acks: [ActionAck] = []
        /// Envelopes that could not be opened (tampered, unknown key, newer schema). Left in place for a newer build or
        /// the next key; never applied.
        public var unreadable: [String] = []
        /// Left for a later drain, with nothing done: the handler deferred, or a claim got no answer.
        public var waiting: [UUID] = []
        /// Claimed by another Mac, or a payload that does not match what this Mac recorded: never carried out here.
        public var skipped: [UUID] = []
    }

    /// The journal as it stands (tests, diagnostics).
    public func currentJournal() async throws -> ExecutionJournal { try await loadedJournal() }

    /// One pass, oldest intent first. A second call while one runs waits for it and then makes its own pass.
    public func drain(ring: SyncKeyring, now: Date = Date()) async throws -> Report {
        // Chain onto the previous pass rather than looping on it: each call waits for the one before, exactly once.
        let previous = running
        let task = Task {
            _ = try? await previous?.value
            return try await self.pass(ring: ring, now: now)
        }
        running = task
        return try await task.value
    }

    private func loadedJournal() async throws -> ExecutionJournal {
        if let journal { return journal }
        let j = try await store.load()
        journal = j
        return j
    }

    /// Writes the journal durably; nothing that depends on it happens before this returns.
    private func record(_ id: UUID, _ entry: ExecutionEntry?) async throws {
        var j = try await loadedJournal()
        j[id] = entry
        try await store.save(j)
        journal = j
    }

    private func pass(ring: SyncKeyring, now: Date) async throws -> Report {
        var report = Report()
        let publisher = await isPublisher()
        var opened: [(Envelope, ActionIntent)] = []
        for env in try await transport.list(.actionIntent) {
            do { opened.append((env, try Sealer.open(env, as: ActionIntent.self, with: ring))) } catch {
                report.unreadable.append(env.recordID)
            }
        }
        for (env, intent) in opened.sorted(by: { ($0.1.created, $0.1.id.uuidString) < ($1.1.created, $1.1.id.uuidString) }) {
            try await process(env, intent, publisher: publisher, ring: ring, now: now, report: &report)
        }
        var j = try await loadedJournal()
        let before = j
        j.prune(now: now)
        if j != before { try await store.save(j); journal = j }
        return report
    }

    private func process(_ env: Envelope, _ intent: ActionIntent, publisher: Bool, ring: SyncKeyring, now: Date,
                         report: inout Report) async throws {
        let id = intent.id
        let digest = ExecutionJournal.digest(env)
        let entry = try await loadedJournal()[id]

        // Decided before: answer the same way (a duplicate delivery, or the ack never made it).
        if let entry, entry.phase == .done {
            let outcome: ActionAck.Outcome = entry.acked ? .duplicate : (entry.outcome ?? .duplicate)
            let message = entry.acked ? "Already done" : (entry.message ?? "Already done")
            try await acknowledge(intent, outcome, message, entry: entry, ring: ring, now: now, report: &report)
            return
        }
        if let entry {
            // Never carry out a different payload under the same id, or another Mac's intent.
            guard entry.digest == digest, entry.owner == device else { report.skipped.append(id); return }
        } else {
            guard publisher else { return }       // another Mac publishes; it takes new intents
        }

        let needsClaim = intent.verb.intentClass == .irreversible || intent.verb.intentClass == .request
        var phase = entry?.phase
        let stamp = env.stamp

        if phase == nil {
            switch stamp.state {
            case .withdrawn:
                try await decide(intent, digest, .withdrawn, "Cancelled; nothing was done", ring: ring, now: now, report: &report)
                return
            case .claimed where stamp.by != device, .unknown:
                report.skipped.append(id)
                return
            case .claimed:
                // Claimed by this Mac, but the journal has no record of it (the journal was lost): a delivery may have
                // started. Reconcile rather than guess.
                phase = .delivering
            case .pending:
                break
            }
        }

        // Never carried out late, and never a verb this Mac does not know.
        if phase == nil || phase == .claiming || phase == .claimed {
            if now > intent.deadline {
                try await decide(intent, digest, .expired, "Not done: your Mac was away too long", ring: ring, now: now, report: &report)
                return
            }
            if intent.verb.intentClass == .unknown {
                try await decide(intent, digest, .unsupported, "Your Mac needs an update for that", ring: ring, now: now, report: &report)
                return
            }
        }

        if phase == .delivering {
            switch await handler.reconcile(intent) {
            case .delivered(let outcome, let message):
                try await decide(intent, digest, outcome, message, ring: ring, now: now, report: &report)
                return
            case .unknown:
                try await decide(intent, digest, .uncertain, "Check on your Mac: this may or may not have gone through",
                                 ring: ring, now: now, report: &report)
                return
            case .notDelivered:
                phase = needsClaim ? .claimed : nil
            }
        }

        if needsClaim, phase == nil || phase == .claiming {
            guard let conditional = transport as? any ConditionalTransport else {
                if intent.verb.intentClass == .irreversible {
                    try await decide(intent, digest, .rejected, "Your Mac cannot confirm this safely yet; nothing was done",
                                     ring: ring, now: now, report: &report)
                    return
                }
                phase = .claimed      // a request has no side effects; it can run unclaimed
                try await record(id, makeEntry(.claimed, intent, digest, now))
                return try await deliver(env, intent, digest, needsClaim: needsClaim, ring: ring, now: now, report: &report)
            }
            try await record(id, makeEntry(.claiming, intent, digest, now))
            let stood: IntentStamp
            do {
                stood = try await conditional.transition(intent.recordID, to: .claimed, by: device)
            } catch TransportError.missing {
                try await record(id, nil)       // gone from the store: nothing to do, nothing to answer
                return
            } catch {
                report.waiting.append(id)       // no answer: stay `claiming`; the next pass asks again
                return
            }
            switch (stood.state, stood.by == device) {
            case (.claimed, true):
                try await record(id, makeEntry(.claimed, intent, digest, now))
            case (.withdrawn, _):
                try await decide(intent, digest, .withdrawn, "Cancelled; nothing was done", ring: ring, now: now, report: &report)
                return
            default:
                try await record(id, nil)       // another Mac's claim, or a state this build does not know
                report.skipped.append(id)
                return
            }
        }

        try await deliver(env, intent, digest, needsClaim: needsClaim, ring: ring, now: now, report: &report)
    }

    private func deliver(_ env: Envelope, _ intent: ActionIntent, _ digest: String, needsClaim: Bool, ring: SyncKeyring, now: Date,
                         report: inout Report) async throws {
        try await record(intent.id, makeEntry(.delivering, intent, digest, now))
        switch await handler.apply(intent) {
        case .done(let outcome, let message):
            try await decide(intent, digest, outcome, message, ring: ring, now: now, report: &report)
        case .deferred:
            // Nothing was done: back to where it was before delivery.
            try await record(intent.id, needsClaim ? makeEntry(.claimed, intent, digest, now) : nil)
            report.waiting.append(intent.id)
        }
    }

    private func makeEntry(_ phase: ExecutionEntry.Phase, _ intent: ActionIntent, _ digest: String, _ now: Date) -> ExecutionEntry {
        ExecutionEntry(phase: phase, digest: digest, owner: device, verb: intent.verb.kind, deadline: intent.deadline, updated: now)
    }

    /// Records the decision, then tells the phone.
    private func decide(_ intent: ActionIntent, _ digest: String, _ outcome: ActionAck.Outcome, _ message: String, ring: SyncKeyring,
                        now: Date, report: inout Report) async throws {
        var e = makeEntry(.done, intent, digest, now)
        e.outcome = outcome
        e.message = message
        try await record(intent.id, e)
        try await acknowledge(intent, outcome, message, entry: e, ring: ring, now: now, report: &report)
    }

    private func acknowledge(_ intent: ActionIntent, _ outcome: ActionAck.Outcome, _ message: String, entry: ExecutionEntry,
                             ring: SyncKeyring, now: Date, report: inout Report) async throws {
        let ack = ActionAck(intent: intent.id, outcome: outcome, message: message, at: now)
        try await transport.publish(ack, ring: ring, at: now)
        if !entry.acked {
            var e = entry
            e.acked = true
            try await record(intent.id, e)
        }
        try await transport.delete(.actionIntent, id: intent.recordID)
        report.acks.append(ack)
    }
}

// MARK: - The phone's outbox

/// The phone's side: queues intents, lets the owner take one back until the Mac has acknowledged it, and collects acks.
public actor ActionOutbox {
    private let transport: any SyncTransport
    private var pending: [UUID: ActionIntent] = [:]

    public init(transport: any SyncTransport) { self.transport = transport }

    /// Seals and sends; the intent stays pending until its ack arrives.
    public func send(_ intent: ActionIntent, ring: SyncKeyring, at now: Date = Date()) async throws {
        pending[intent.id] = intent
        try await transport.publish(intent, ring: ring, at: now)
    }

    public var waiting: [ActionIntent] { pending.values.sorted { $0.created < $1.created } }

    public enum UndoResult: Equatable, Sendable {
        /// Taken back before the Mac saw it.
        case withdrawn
        /// The Mac already applied it; undo there (or a new opposite intent, in a later slice).
        case alreadyApplied(ActionAck)
        case unknown
    }

    /// Undo on the phone: withdraws the intent if the Mac has not acknowledged it yet.
    public func undo(_ id: UUID, ring: SyncKeyring) async throws -> UndoResult {
        if let ack = try await transport.read(ActionAck.self, id: id.uuidString, ring: ring) {
            pending[id] = nil
            return .alreadyApplied(ack)
        }
        guard pending[id] != nil else { return .unknown }
        try await transport.delete(.actionIntent, id: id.uuidString)
        pending[id] = nil
        return .withdrawn
    }

    public enum CancelResult: Equatable, Sendable {
        /// The store confirmed the withdrawal: the Mac will never carry it out. Only now may the phone say "Cancelled".
        case cancelled
        /// The Mac claimed it first: "Already sending on your Mac".
        case alreadyClaimed
        /// It is no longer in the store (the Mac finished and removed it).
        case gone
    }

    /// Cancel on an irreversible intent (plan §4.3): a conditional move to `withdrawn`, never a delete, because a delete
    /// would succeed even after the Mac's claim.
    public func cancel(_ id: UUID, by device: String) async throws -> CancelResult {
        guard let conditional = transport as? any ConditionalTransport else { throw TransportError.unavailable("Cannot cancel here") }
        do {
            let stood = try await conditional.transition(id.uuidString, to: .withdrawn, by: device)
            if stood.state == .withdrawn, stood.by == device {
                pending[id] = nil
                return .cancelled
            }
            return .alreadyClaimed
        } catch TransportError.missing {
            return .gone
        }
    }

    /// Reads acks for pending intents, clears them from the pending list and from the transport.
    public func collectAcks(ring: SyncKeyring) async throws -> [ActionAck] {
        var out: [ActionAck] = []
        for env in try await transport.list(.actionAck) {
            guard let ack = try? Sealer.open(env, as: ActionAck.self, with: ring) else { continue }
            out.append(ack)
            pending[ack.intent] = nil
            try await transport.delete(.actionAck, id: env.recordID)
        }
        return out
    }
}
