// Cards the owner acted on, kept off screen until the Mac's answer is in (plan §4.2). A snapshot composed before the
// Mac applied the choice cannot bring a card back; a rejection does, with one quiet line; "already done" is silent.
// Pure state, Codable so the app can keep it with the hold queue.

import Foundation
import CounterphaseSync

public struct LocalOverlay: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable {
        public var card: String
        public var intent: UUID
        /// When it left the phone (released from the hold).
        public var released: Date
        /// When the Mac's ack arrived, if it has.
        public var acknowledged: Date?
    }

    /// After this long without an answer, the card says "Waiting for your Mac".
    public static let waitingAfter: TimeInterval = 20
    public static let waitingLine = "Waiting for your Mac"

    public private(set) var entries: [UUID: Entry] = [:]

    public init() {}

    /// The owner acted on `card`; the intent has been released.
    public mutating func acted(on card: String, intent: UUID, at: Date) {
        entries[intent] = Entry(card: card, intent: intent, released: at)
    }

    /// Whether `card` stays off screen.
    public func hides(_ card: String) -> Bool { entries.values.contains { $0.card == card } }

    /// What the phone does with an ack.
    public enum AckEffect: Equatable, Sendable {
        /// Done: the card stays away until a newer snapshot drops it.
        case keep
        /// Done already: stays away, nothing said.
        case silent
        /// The card comes back, with this line.
        case restore(card: String, line: String)
        /// It may have happened: stays away, and the phone says to check on the Mac.
        case check(line: String)
        /// Not one of ours.
        case unknown
    }

    public mutating func receive(_ ack: ActionAck) -> AckEffect {
        guard var entry = entries[ack.intent] else { return .unknown }
        switch ack.outcome {
        case .applied, .duplicate:
            entry.acknowledged = ack.at
            entries[ack.intent] = entry
            return .keep
        case .alreadyDone:
            entry.acknowledged = ack.at
            entries[ack.intent] = entry
            return .silent
        case .uncertain:
            entry.acknowledged = ack.at
            entries[ack.intent] = entry
            return .check(line: ack.message)
        case .rejected, .unsupported, .expired, .withdrawn, .unknown:
            entries[ack.intent] = nil
            return .restore(card: entry.card, line: ack.message)
        }
    }

    /// A newer snapshot: entries the Mac answered, whose card the snapshot no longer lists, are finished.
    public mutating func snapshot(cards: Set<String>, composed: Date) {
        entries = entries.filter { _, e in
            guard let acked = e.acknowledged else { return true }
            return composed < acked || cards.contains(e.card)
        }
    }

    /// Cards released this long ago with no answer yet.
    public func waiting(now: Date) -> Set<String> {
        Set(entries.values.filter { $0.acknowledged == nil && now.timeIntervalSince($0.released) >= Self.waitingAfter }.map(\.card))
    }
}
