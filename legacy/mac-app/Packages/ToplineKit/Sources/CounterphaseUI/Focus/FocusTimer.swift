// The focus reader's timer: a count-up clock, or a session of a chosen length that ends once with a gentle chime.
// A value type driven by the dates it is given, so the view's one-second tick and the tests share the same logic.

import Foundation

public struct FocusTimer: Equatable, Sendable {
    public enum Mode: Equatable, Sendable, Hashable {
        case countUp
        case session(minutes: Int)

        public var label: String {
            switch self {
            case .countUp: "Count up"
            case .session(let m): "\(m) min session"
            }
        }
        public static let sessions = [15, 25, 45]
    }

    public enum Phase: Equatable, Sendable {
        case idle
        case running(since: Date)
        case paused
        case finished
    }

    public private(set) var mode: Mode
    public private(set) var phase: Phase = .idle
    /// Time counted before the current run.
    private var banked: TimeInterval = 0

    public init(mode: Mode = .countUp) { self.mode = mode }

    public var isRunning: Bool { if case .running = phase { true } else { false } }
    public var duration: TimeInterval? {
        if case .session(let m) = mode { TimeInterval(m * 60) } else { nil }
    }

    /// A new mode starts from zero.
    public mutating func setMode(_ mode: Mode) {
        self.mode = mode
        reset()
    }

    public mutating func start(at now: Date) {
        switch phase {
        case .running: return
        case .finished: banked = 0
        case .idle, .paused: break
        }
        phase = .running(since: now)
    }

    public mutating func pause(at now: Date) {
        guard case .running(let since) = phase else { return }
        banked = clamp(banked + now.timeIntervalSince(since))
        phase = .paused
    }

    public mutating func toggle(at now: Date) {
        if isRunning { pause(at: now) } else { start(at: now) }
    }

    public mutating func reset() {
        banked = 0
        phase = .idle
    }

    /// Advances the clock. Returns true exactly once, when a session reaches its end.
    @discardableResult
    public mutating func tick(at now: Date) -> Bool {
        guard case .running = phase, let duration, elapsed(at: now) >= duration else { return false }
        banked = duration
        phase = .finished
        return true
    }

    public func elapsed(at now: Date) -> TimeInterval {
        switch phase {
        case .running(let since): clamp(banked + max(0, now.timeIntervalSince(since)))
        case .idle, .paused, .finished: banked
        }
    }

    /// Time left in a session; nil when counting up.
    public func remaining(at now: Date) -> TimeInterval? {
        duration.map { max(0, $0 - elapsed(at: now)) }
    }

    /// How much of a session has passed, 0…1; nil when counting up.
    public func progress(at now: Date) -> Double? {
        duration.map { $0 > 0 ? min(1, elapsed(at: now) / $0) : 1 }
    }

    /// "12:04": the time read when counting up, the time left in a session.
    public func label(at now: Date) -> String {
        if phase == .finished { return "Done" }
        let t = Int((remaining(at: now) ?? elapsed(at: now)).rounded(remaining(at: now) == nil ? .down : .up))
        return t >= 3600 ? String(format: "%d:%02d:%02d", t / 3600, t / 60 % 60, t % 60) : String(format: "%d:%02d", t / 60, t % 60)
    }

    private func clamp(_ t: TimeInterval) -> TimeInterval { duration.map { min(t, $0) } ?? t }
}
