// One vocabulary of feel (UX spec §1.3), always through `sensoryFeedback`, never a raw generator. Nothing else
// vibrates: scrolling, tab changes and pull to refresh keep the system's own feel.

import SwiftUI

enum Feel: Sendable {
    /// A deck card crosses the commit threshold, either way.
    case threshold
    /// A card committed (archive, later, a reminder ticked).
    case commit
    /// A reply or answer chip sent; an event added.
    case sent
    case undo
    /// The Brief reaches "All clear." for the first time today.
    case allClear
    /// The orb opens or closes; the outcome changes.
    case orb
    /// An agent starts waiting while the app is open.
    case waiting
    case failed

    var feedback: SensoryFeedback {
        switch self {
        case .threshold: .impact(weight: .medium)
        case .commit: .impact(flexibility: .soft, intensity: 0.7)
        case .sent, .allClear: .success
        case .undo: .impact(weight: .light)
        case .orb: .selection
        case .waiting: .warning
        case .failed: .error
        }
    }
}

/// Counters the model bumps; each view that should be felt watches one.
public struct FeelPulse: Equatable, Sendable {
    public var commit = 0
    public var sent = 0
    public var undo = 0
    public var allClear = 0
    public var orb = 0
    public var failed = 0
}

extension View {
    func feel<T: Equatable>(_ f: Feel, trigger: T) -> some View { sensoryFeedback(f.feedback, trigger: trigger) }

    /// Every pulse of the model's feel, attached once at the root.
    func feelPulses(_ pulse: FeelPulse) -> some View {
        self
            .feel(.commit, trigger: pulse.commit)
            .feel(.sent, trigger: pulse.sent)
            .feel(.undo, trigger: pulse.undo)
            .feel(.allClear, trigger: pulse.allClear)
            .feel(.orb, trigger: pulse.orb)
            .feel(.failed, trigger: pulse.failed)
    }
}
