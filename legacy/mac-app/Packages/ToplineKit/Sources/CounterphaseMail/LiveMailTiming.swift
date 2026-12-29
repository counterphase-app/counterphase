// Live mail's timing rules (2 December 2026), kept pure so they can be tested without a clock or a server.
//
// IDLE: one session per account on INBOX; changes are coalesced for about a second, then the inbox alone is read.
// IDLE is re-issued every 9 minutes (RFC 2177 allows 29; servers and NATs drop quiet connections earlier). A full
// sync of every folder runs every 15 minutes and on activation. Accounts without IDLE are polled: every 2 minutes
// while the app is active, 7 in the background, 15 in Low Power Mode. After a wake, a network change or a dropped
// session, reconnects back off with jitter.

import Foundation

public enum LiveMailTiming {
    /// Changes reported while idling are gathered for this long, then one inbox sync runs.
    public static let coalesce: Duration = .seconds(1)
    /// IDLE is ended and started again after this long.
    public static let reissue: Duration = .seconds(9 * 60)
    /// DONE must be answered within this long, or the session is dropped and opened again.
    public static let doneTimeout: Duration = .seconds(10)
    /// Every folder of every account: 15 min while active, 30 min in the background, 60 min in Low Power Mode (P6).
    public static let fullSync: Duration = .seconds(15 * 60)
    public static let fullSyncBackground: Duration = .seconds(30 * 60)
    public static let fullSyncLowPower: Duration = .seconds(60 * 60)
    /// Activation asks for a full sync at most this often (switching windows back and forth does not re-read all).
    public static let activationGap: Duration = .seconds(30)

    /// Polling for accounts without IDLE.
    public static let pollActive: Duration = .seconds(2 * 60)
    public static let pollBackground: Duration = .seconds(7 * 60)
    public static let pollLowPower: Duration = .seconds(15 * 60)

    /// How often a full sync runs: 15 min active, 30 min in the background, 60 min in Low Power Mode.
    /// A longer configured interval is never shortened.
    public static func fullSyncInterval(active: Bool, lowPower: Bool,
                                        activeInterval: Duration = fullSync) -> Duration {
        if lowPower { return max(fullSyncLowPower, activeInterval) }
        return active ? activeInterval : max(fullSyncBackground, activeInterval)
    }

    /// How often to poll the accounts that cannot IDLE, or nil when every account idles (the 15-minute full sync then
    /// is the only timer). `active` is the window's app being frontmost.
    public static func pollInterval(needsPolling: Bool, active: Bool, lowPower: Bool,
                                    activeInterval: Duration = pollActive) -> Duration? {
        guard needsPolling else { return nil }
        if lowPower { return max(pollLowPower, activeInterval) }
        return active ? activeInterval : max(pollBackground, activeInterval)
    }
}

/// Reconnect delays: 2, 4, 8 … seconds up to five minutes, each moved by up to ±20 % so many Macs (or accounts)
/// waking together do not knock on the server at the same instant.
public struct ReconnectBackoff: Sendable {
    public var base: Duration = .seconds(2)
    public var cap: Duration = .seconds(300)
    public var jitter: Double = 0.2

    public init(base: Duration = .seconds(2), cap: Duration = .seconds(300), jitter: Double = 0.2) {
        self.base = base; self.cap = cap; self.jitter = jitter
    }

    /// The wait before attempt `attempt` (1 = the first retry). `unit` is a random number in 0…1.
    public func delay(attempt: Int, unit: Double) -> Duration {
        let n = max(1, attempt)
        let seconds = min(Self.seconds(cap), Self.seconds(base) * pow(2, Double(min(n - 1, 20))))
        let spread = 1 + jitter * (2 * min(max(unit, 0), 1) - 1)
        return .milliseconds(Int64((seconds * spread * 1000).rounded()))
    }

    public func delay(attempt: Int) -> Duration { delay(attempt: attempt, unit: Double.random(in: 0...1)) }

    static func seconds(_ d: Duration) -> Double {
        Double(d.components.seconds) + Double(d.components.attoseconds) / 1e18
    }
}

/// Gathers the accounts that reported changes and hands them over once, `window` after the first. A change during
/// the wait joins the same batch; nothing is lost and nothing runs twice for one burst.
public actor ChangeCoalescer {
    private let window: Duration
    private let fire: @Sendable (Set<String>) async -> Void
    private var batch: Set<String> = []
    private var waiting: Task<Void, Never>?

    public init(window: Duration = LiveMailTiming.coalesce, fire: @escaping @Sendable (Set<String>) async -> Void) {
        self.window = window
        self.fire = fire
    }

    public func note(_ account: String) {
        batch.insert(account)
        guard waiting == nil else { return }
        let window = window
        waiting = Task { [weak self] in
            try? await Task.sleep(for: window)
            await self?.flush()
        }
    }

    private func flush() async {
        let accounts = batch
        batch = []
        waiting = nil
        guard !accounts.isEmpty else { return }
        await fire(accounts)
    }

    public func cancel() {
        waiting?.cancel()
        waiting = nil
        batch = []
    }
}
