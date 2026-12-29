// How new mail appears in the list (live mail, 2 December 2026).
//
// - A new row waits for its first triage decision, up to five seconds, so it does not land in one lane and jump to
//   another a moment later.
// - It is then inserted in place (a 250 ms slide and fade) only when the list is scrolled to the top, no mail is open
//   and the window is active. Otherwise it waits behind an "N new" pill at the top of the list; the selection, the
//   visible rows and the scroll position stay exactly as they were. Clicking the pill shows them and scrolls up.
// - "New" means an id the list has never shown. Mail coming back (Undo, a Later that falls due) is not an arrival.
// - The first fill, and any batch larger than `bulk` (a first pull, a long sleep), appears in place at once.

import Foundation
import CounterphaseCore

public struct MailArrivals: Sendable, Equatable {
    /// The longest a new row waits for its first decision.
    public static let hold: TimeInterval = 5
    /// More new mail than this at once is a first pull or a catch-up, not arrivals: shown in place.
    public static let bulk = 50

    /// Ids the list has shown (or accepted) at least once. Only grows.
    private(set) var known: Set<Int64> = []
    private(set) var primed = false
    /// New mail waiting for its first decision, with when it was first seen.
    private(set) var held: [Int64: Date] = [:]
    /// Decided new mail behind the pill, in arrival order.
    public private(set) var buffered: [Int64] = []
    /// Ids inserted in place by the last pass (they slide in).
    public private(set) var inserted: Set<Int64> = []

    public init() {}

    /// The rule for showing arrivals at once.
    public static func insertsInPlace(atTop: Bool, readerOpen: Bool, windowActive: Bool) -> Bool {
        atTop && !readerOpen && windowActive
    }

    /// Rows kept off the list for now: waiting for a decision, or behind the pill.
    public var hidden: Set<Int64> { Set(held.keys).union(buffered) }

    /// When the next held row's wait runs out, if any is held.
    public var nextRelease: Date? { held.values.min().map { $0.addingTimeInterval(Self.hold) } }

    /// Takes the store's items. `awaiting`: ids still without a first decision. `inPlace`: the insert rule holds now.
    public mutating func receive(_ items: [MailItem], awaiting: Set<Int64>, now: Date, inPlace: Bool) {
        inserted = []
        let present = Set(items.map(\.id))
        held = held.filter { present.contains($0.key) }
        buffered.removeAll { !present.contains($0) }
        guard primed else {
            known = present
            primed = true
            return
        }
        let fresh = items.filter { $0.inbox && !known.contains($0.id) && held[$0.id] == nil && !buffered.contains($0.id) }
        if fresh.count > Self.bulk || known.isEmpty {
            known.formUnion(fresh.map(\.id))
        } else {
            for item in fresh { held[item.id] = now }
        }
        // Decided, or waited long enough: inserted, or behind the pill (once a pill shows, later ones join it, so the
        // list never shifts under the reader while some arrivals wait above).
        let ready = held.filter { !awaiting.contains($0.key) || now.timeIntervalSince($0.value) >= Self.hold }
            .sorted { ($0.value, $0.key) < ($1.value, $1.key) }.map(\.key)
        for id in ready {
            held[id] = nil
            if inPlace && buffered.isEmpty {
                known.insert(id)
                inserted.insert(id)
            } else {
                buffered.append(id)
            }
        }
        // Everything else present (not held, not behind the pill) is now known.
        known.formUnion(present.subtracting(held.keys).subtracting(buffered))
    }

    /// Mail that is not listed here (a personal agent's): known at once, never held or behind the pill.
    public mutating func admit(_ ids: Set<Int64>) {
        guard !ids.isEmpty else { return }
        known.formUnion(ids)
        for id in ids { held[id] = nil }
        buffered.removeAll { ids.contains($0) }
    }

    /// The pill was clicked: everything behind it shows.
    public mutating func merge() {
        known.formUnion(buffered)
        inserted = Set(buffered)
        buffered = []
    }
}

/// The pill's words.
public enum ArrivalsPill {
    /// "1 new", "3 new".
    public static func title(_ n: Int) -> String { "\(n) new" }

    /// Hover: who sent them, newest first, at most three names and a count ("From Ana Ruiz, Ben Ode and 2 others").
    public static func senders(_ items: [MailItem]) -> String {
        var names: [String] = []
        for item in items.sorted(by: { $0.ts > $1.ts }) {
            let name = item.from.isEmpty ? item.addr : item.from
            if !name.isEmpty, !names.contains(name) { names.append(name) }
        }
        guard !names.isEmpty else { return "New mail" }
        if names.count <= 3 {
            return "From " + (names.count == 1 ? names[0] : names.dropLast().joined(separator: ", ") + " and " + names.last!)
        }
        let rest = names.count - 2
        return "From \(names[0]), \(names[1]) and \(rest) others"
    }
}
