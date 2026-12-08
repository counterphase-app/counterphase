// RAM-aware idle-unload policy for on-device ML models (MLX built-in LLM, Parakeet speech model, GLiNER).
// Keeps 16 GB Macs light (3 min default) while letting 24-32 GB (10 min) and 48+ GB Macs (30 min) keep models warm
// across a work session without repeated cold reloads.

import Foundation

public enum LocalModelIdlePolicy: String, CaseIterable, Codable, Sendable, Identifiable {
    case automatic
    case oneMinute
    case threeMinutes
    case tenMinutes
    case thirtyMinutes
    case never

    public var id: String { rawValue }

    public static let defaultsKey = "counterphase.localModels.idleUnload"

    public static func current(defaults: UserDefaults = .standard) -> LocalModelIdlePolicy {
        guard let raw = defaults.string(forKey: defaultsKey),
              let policy = LocalModelIdlePolicy(rawValue: raw) else { return .automatic }
        return policy
    }

    public static func save(_ policy: LocalModelIdlePolicy, defaults: UserDefaults = .standard) {
        defaults.set(policy.rawValue, forKey: defaultsKey)
    }

    /// Smart RAM-based default: <= 16 GB -> 3 min, <= 32 GB -> 10 min, > 32 GB -> 30 min.
    public static func automaticMinutes(physicalMemoryBytes: UInt64 = ProcessInfo.processInfo.physicalMemory) -> Int {
        let gib = physicalMemoryBytes / (1024 * 1024 * 1024)
        if gib <= 16 { return 3 }
        if gib <= 32 { return 10 }
        return 30
    }

    /// Idle duration before unloading weights, or `nil` for `.never` (keep loaded).
    public func duration(physicalMemoryBytes: UInt64 = ProcessInfo.processInfo.physicalMemory) -> Duration? {
        switch self {
        case .automatic: .seconds(Self.automaticMinutes(physicalMemoryBytes: physicalMemoryBytes) * 60)
        case .oneMinute: .seconds(60)
        case .threeMinutes: .seconds(180)
        case .tenMinutes: .seconds(600)
        case .thirtyMinutes: .seconds(1800)
        case .never: nil
        }
    }

    public func label(physicalMemoryBytes: UInt64 = ProcessInfo.processInfo.physicalMemory) -> String {
        switch self {
        case .automatic: "Automatic (\(Self.automaticMinutes(physicalMemoryBytes: physicalMemoryBytes)) min on this Mac)"
        case .oneMinute: "1 minute"
        case .threeMinutes: "3 minutes"
        case .tenMinutes: "10 minutes"
        case .thirtyMinutes: "30 minutes"
        case .never: "Never (keep loaded)"
        }
    }
}
