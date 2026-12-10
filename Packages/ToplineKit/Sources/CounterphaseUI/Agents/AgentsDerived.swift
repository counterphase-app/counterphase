// The Agents page's derived data, built once per change instead of once per read
// (docs/proposals/2026-12-09-agents-pane-redesign-fable.md §1.2). A click on an agent used to rebuild every exchange,
// every row and the whole conversation several times per render; now each is rebuilt only after an input it read
// changes. Observation tells us which inputs a build read, so no input list has to be kept by hand.

import Foundation
import Observation

/// One value derived from observable state. The first read builds it inside `withObservationTracking`; any later change
/// to a property that build read expires it, and the next read builds it again. `tolerance` bounds how long a value
/// that also depends on the clock is kept (nil: the clock is not an input).
@MainActor
final class ObservedMemo<Value> {
    private var value: Value?
    private var stamp: Date?
    private var generation = 0
    let tolerance: TimeInterval?
    private let expired: @MainActor () -> Void
    /// How many times it was built (tests: switching agents builds nothing new).
    private(set) var builds = 0

    init(tolerance: TimeInterval? = nil, expired: @escaping @MainActor () -> Void) {
        self.tolerance = tolerance
        self.expired = expired
    }

    func get(now: @autoclosure () -> Date, _ build: () -> Value) -> Value {
        if let value {
            guard let tolerance else { return value }
            if let stamp, abs(now().timeIntervalSince(stamp)) < tolerance { return value }
        }
        generation &+= 1
        let token = generation
        let built = withObservationTracking(build) { [weak self] in
            // Observation calls this on the thread that changed the input: the main actor for every Agents model.
            if Thread.isMainThread {
                MainActor.assumeIsolated { self?.expire(token) }
            } else {
                Task { @MainActor in self?.expire(token) }
            }
        }
        value = built
        stamp = tolerance == nil ? nil : now()
        builds += 1
        return built
    }

    /// Drops the value (an input changed); the owner is told so views that read the memo draw again.
    private func expire(_ token: Int) {
        guard token == generation, value != nil else { return }
        value = nil
        stamp = nil
        expired()
    }

    func reset() {
        generation &+= 1
        value = nil
        stamp = nil
    }
}

/// The exchanges as every view reads them: newest first, by row key and by id. One grouping per change, so
/// `exchanges(of:)` is a lookup rather than a scan through every exchange and every connection.
struct AgentExchangeIndex {
    var all: [AgentExchange] = []
    var byRow: [String: [AgentExchange]] = [:]
    var byID: [String: AgentExchange] = [:]
    /// Row keys in the order their newest exchange appears (newest first).
    var rowOrder: [String] = []
}

/// The memos the Agents model keeps. Owned by `AgentsModel` (ignored by observation); `onExpire` bumps the model's
/// `derivedRevision`, which every memo read also reads, so a view drawn from a cached value still redraws on change.
@MainActor
final class AgentsDerived {
    var onExpire: (@MainActor () -> Void)?

    private(set) lazy var exchanges = ObservedMemo<AgentExchangeIndex> { [weak self] in self?.onExpire?() }
    /// Rows also depend on the clock (tiers, "Asked 11:51"); ten seconds is far below any tier's threshold.
    private(set) lazy var rows = ObservedMemo<[AgentListRow]>(tolerance: 10) { [weak self] in self?.onExpire?() }
    private var conversations: [String: ObservedMemo<AgentConversation>] = [:]

    /// The conversation memo for one agent, made on first open and kept, so a second visit costs a lookup.
    func conversation(_ key: String) -> ObservedMemo<AgentConversation> {
        if let hit = conversations[key] { return hit }
        let memo = ObservedMemo<AgentConversation>(tolerance: 10) { [weak self] in self?.onExpire?() }
        conversations[key] = memo
        return memo
    }

    /// Every build so far, across memos (tests and the debug counter).
    var builds: Int { exchanges.builds + rows.builds + conversations.values.reduce(0) { $0 + $1.builds } }

    func reset() {
        exchanges.reset()
        rows.reset()
        for memo in conversations.values { memo.reset() }
    }
}
