// How the assistant model chain is doing (docs/proposals/2026-12-07-backup-models.md): which members are cooling down
// after a failure, which one answered last and since when, and whether nothing answered. In memory only; a relaunch
// starts on the primary again. The clock is injected so tests never sleep.

import Foundation
import Synchronization

/// What Settings → Models, Settings → Usage and Needs a hand show. Nil from `ModelHealth.status` while the primary
/// answers (or nothing has run yet).
public struct ModelFallbackStatus: Sendable, Hashable {
    /// Who answered last: the backup or the model on this Mac.
    public var active: ModelChainRole
    /// The provider or model that answered ("OpenAI", "Apple Intelligence").
    public var activeName: String
    /// When the chain first moved off the primary.
    public var since: Date
    /// Why the primary was passed over.
    public var primaryReason: ModelFailureKind?
    /// Set when the last request found no member that answered.
    public var allFailedSince: Date?

    public init(active: ModelChainRole, activeName: String, since: Date, primaryReason: ModelFailureKind? = nil,
                allFailedSince: Date? = nil) {
        self.active = active; self.activeName = activeName; self.since = since
        self.primaryReason = primaryReason; self.allFailedSince = allFailedSince
    }

    public var allFailed: Bool { allFailedSince != nil }

    /// The quiet line: "Using backup: OpenAI since 22:10 — primary out of usage".
    public func line(timeZone: TimeZone = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = timeZone
        f.dateFormat = "HH:mm"
        if let allFailedSince { return "No model is answering since \(f.string(from: allFailedSince))" }
        let why = primaryReason.map { " — primary \($0.reason)" } ?? ""
        switch active {
        case .local: return "Using \(activeName) on this Mac since \(f.string(from: since))\(why)"
        case .backup, .primary: return "Using backup: \(activeName) since \(f.string(from: since))\(why)"
        }
    }

    /// The hover beside the line.
    public static let help = "The assistant model failed, so Counterphase is using your backup. It tries the assistant model again by itself."
    /// The hover when nothing answered.
    public static let allFailedHelp = "The assistant model and its backups all failed. Counterphase tries them again by itself; check Settings → AI & Usage if it lasts."

    /// The hover for this status.
    public var hover: String { allFailed ? Self.allFailedHelp : Self.help }
}

/// Cooldowns and status for the chain, shared by every request. `shared` is the app's; tests make their own with a
/// controlled clock.
public final class ModelHealth: Sendable {
    public static let shared = ModelHealth()
    /// Posted (on no particular thread) whenever the status changes.
    public static let didChange = Notification.Name("CounterphaseModelHealthDidChange")

    /// Identifies one member: its place, provider, origin, model and key slot.
    public struct MemberKey: Sendable, Hashable {
        public var role: ModelChainRole
        public var route: ModelRoute
        public init(role: ModelChainRole, route: ModelRoute) { self.role = role; self.route = route }
    }

    struct Member: Sendable {
        var failures = 0
        var coolUntil: Date?
        var lastFailure: ModelFailureKind?
        /// What the member failed with last, so a request that finds it cooling down can still name the cause.
        var lastError: (any Error)?
    }

    struct State: Sendable {
        var members: [MemberKey: Member] = [:]
        var status: ModelFallbackStatus?
        /// Why the primary was last passed over, while it is failing.
        var primaryReason: ModelFailureKind?
    }

    let now: @Sendable () -> Date
    let notify: Bool
    private let state = Mutex(State())

    public init(now: @escaping @Sendable () -> Date = { Date() }, notify: Bool = true) {
        self.now = now
        self.notify = notify
    }

    public var status: ModelFallbackStatus? { state.withLock { $0.status } }

    /// Forgets every cooldown and the status (Models settings saved).
    public func reset() {
        let changed = state.withLock { s -> Bool in
            let had = s.status != nil || !s.members.isEmpty
            s = State()
            return had
        }
        if changed { post() }
    }

    /// False while `key` is cooling down after a failure.
    public func isAvailable(_ key: MemberKey) -> Bool {
        let t = now()
        return state.withLock { s in
            guard let until = s.members[key]?.coolUntil else { return true }
            return t >= until
        }
    }

    /// When `key` may be tried again; nil when it may now.
    public func coolingUntil(_ key: MemberKey) -> Date? {
        let t = now()
        return state.withLock { s in s.members[key]?.coolUntil.flatMap { $0 > t ? $0 : nil } }
    }

    /// The error `key` failed with last, until it answers again.
    public func lastError(_ key: MemberKey) -> (any Error)? { state.withLock { $0.members[key]?.lastError } }

    /// A failed call. Starts the member's cooldown for the failure classes that have one.
    /// A refusal or bad request is the answer to that request, not a sign the member is unwell: it is not counted.
    public func recordFailure(_ key: MemberKey, kind: ModelFailureKind, retryAfter: TimeInterval? = nil, error: (any Error)? = nil) {
        guard kind.failsOver else { return }
        let t = now()
        state.withLock { s in
            var m = s.members[key] ?? Member()
            m.failures += 1
            m.lastFailure = kind
            m.lastError = error
            if let wait = Self.cooldown(kind, failures: m.failures, retryAfter: retryAfter) { m.coolUntil = t.addingTimeInterval(wait) }
            s.members[key] = m
            if key.role == .primary { s.primaryReason = kind }
        }
    }

    /// A member answered. Clears its cooldown; the status follows who answered.
    public func recordSuccess(_ key: MemberKey, name: String) {
        let t = now()
        let changed = state.withLock { s -> Bool in
            s.members[key] = nil
            let before = s.status
            if key.role == .primary {
                s.status = nil
                s.primaryReason = nil
            } else if var st = s.status, st.active == key.role, st.activeName == name {
                st.allFailedSince = nil
                st.primaryReason = s.primaryReason ?? st.primaryReason
                s.status = st
            } else {
                // Keep the time the chain first left the primary when moving between backup and local.
                let since = s.status.map { $0.since } ?? t
                s.status = ModelFallbackStatus(active: key.role, activeName: name, since: since, primaryReason: s.primaryReason)
            }
            return before != s.status
        }
        if changed { post() }
    }

    /// No member answered this request.
    public func recordAllFailed(primaryName: String) {
        let t = now()
        let changed = state.withLock { s -> Bool in
            let before = s.status
            var st = s.status ?? ModelFallbackStatus(active: .primary, activeName: primaryName, since: t, primaryReason: s.primaryReason)
            if st.allFailedSince == nil { st.allFailedSince = t }
            st.primaryReason = s.primaryReason ?? st.primaryReason
            s.status = st
            return before != s.status
        }
        if changed { post() }
    }

    private func post() {
        guard notify else { return }
        NotificationCenter.default.post(name: Self.didChange, object: nil)
    }

    // MARK: Cooldown rules (the proposal's table)

    public static let retryAfterRange: ClosedRange<TimeInterval> = 1...(24 * 3600)

    /// Seconds before a member that failed `failures` times in a row is tried again; nil for no cooldown.
    public static func cooldown(_ kind: ModelFailureKind, failures: Int, retryAfter: TimeInterval?) -> TimeInterval? {
        if let retryAfter, kind == .rateLimited || kind == .outOfUsage {
            return min(max(retryAfter, retryAfterRange.lowerBound), retryAfterRange.upperBound)
        }
        func backoff(_ base: TimeInterval, cap: TimeInterval) -> TimeInterval {
            let n = max(0, min(failures - 1, 20))
            return min(base * pow(2, Double(n)), cap)
        }
        switch kind {
        case .rateLimited: return backoff(30, cap: 10 * 60)
        case .outOfUsage: return backoff(15 * 60, cap: 6 * 3600)
        case .auth: return 30 * 60
        case .outage, .timeout: return backoff(30, cap: 5 * 60)
        case .network: return backoff(15, cap: 2 * 60)
        case .unavailable, .refusal, .badRequest, .cancelled: return nil
        }
    }
}
