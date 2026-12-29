// One MLX job at a time. GLiNER sorting and the built-in model are separate actors, so without this they could evaluate
// on the GPU's default stream at the same moment, which MLX does not support across threads. Waiters run in arrival order.
// Also carries the shared power/thermal gate for background model work (P4, 5 December 2026).

import Foundation
import Synchronization
#if os(macOS)
import IOKit.ps
#endif

/// Power and thermal snapshot used to defer background model work (everything except opened mail).
public struct PowerThermalState: Sendable, Hashable {
    public var lowPowerMode: Bool
    public var thermalState: ProcessInfo.ThermalState
    public var onBattery: Bool
    /// Battery charge percentage (0...100), when on a Mac with a battery.
    public var batteryPercent: Int?

    public init(lowPowerMode: Bool = false, thermalState: ProcessInfo.ThermalState = .nominal,
                onBattery: Bool = false, batteryPercent: Int? = nil) {
        self.lowPowerMode = lowPowerMode
        self.thermalState = thermalState
        self.onBattery = onBattery
        self.batteryPercent = batteryPercent
    }

    /// True when background model work should wait: Low Power Mode, serious/critical heat, or on battery below 20%.
    public var defersBackgroundWork: Bool {
        if lowPowerMode { return true }
        if thermalState == .serious || thermalState == .critical { return true }
        if onBattery, let pct = batteryPercent, pct < 20 { return true }
        return false
    }

    public static func current() -> PowerThermalState {
        let info = ProcessInfo.processInfo
        let (onBattery, percent) = batteryStatus()
        return PowerThermalState(lowPowerMode: info.isLowPowerModeEnabled,
                                 thermalState: info.thermalState,
                                 onBattery: onBattery,
                                 batteryPercent: percent)
    }

    static func batteryStatus() -> (onBattery: Bool, percent: Int?) {
        #if os(macOS)
        guard let blob = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let list = IOPSCopyPowerSourcesList(blob)?.takeRetainedValue() as? [CFTypeRef] else {
            return (false, nil)
        }
        for source in list {
            guard let desc = IOPSGetPowerSourceDescription(blob, source)?.takeUnretainedValue() as? [String: Any],
                  (desc[kIOPSTypeKey as String] as? String) == (kIOPSInternalBatteryType as String) else { continue }
            let state = desc[kIOPSPowerSourceStateKey as String] as? String
            let onBattery = state == (kIOPSBatteryPowerValue as String)
            let current = desc[kIOPSCurrentCapacityKey as String] as? Int
            let maxCap = desc[kIOPSMaxCapacityKey as String] as? Int
            let pct = (current != nil && maxCap != nil && maxCap! > 0) ? (current! * 100) / maxCap! : nil
            return (onBattery, pct)
        }
        #endif
        return (false, nil)
    }
}

public actor MLXGate {
    public static let shared = MLXGate()

    /// Scheduling priority for GPU work: interactive user requests jump ahead of opened mail and background queues.
    public enum Priority: Int, Comparable, Sendable {
        case background = 0
        case opened = 1
        case interactive = 2

        public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
    }

    /// Task-local priority read by `run(_:)` when no explicit priority is passed.
    @TaskLocal public static var currentPriority: Priority = .background

    /// Task-local override for tests, isolated per test task so parallel tests never interfere.
    @TaskLocal public static var powerThermalOverride: PowerThermalState?

    /// True when background model work (summaries queue, feed ranking, feed gists, agent status lines) may run.
    /// Explicitly opened mail bypasses this gate.
    public static var allowsBackgroundWork: Bool {
        !(powerThermalOverride ?? PowerThermalState.current()).defersBackgroundWork
    }

    private final class WaiterCancellation: Sendable {
        let value = Mutex(false)
    }

    private struct Waiter {
        let priority: Priority
        let seq: UInt64
        let cancellation: WaiterCancellation
        let continuation: CheckedContinuation<Bool, Never>
    }

    private var busy = false
    private var seq: UInt64 = 0
    private var waiters: [Waiter] = []

    public init() {}

    /// Runs `work` once no other MLX job is running, and releases the gate however it ends.
    /// When `priority` is nil, inherits `MLXGate.currentPriority` (default `.background`).
    public func run<T: Sendable>(priority: Priority? = nil, _ work: @Sendable () async throws -> T) async throws -> T {
        try Task.checkCancellation()
        let effective = priority ?? MLXGate.currentPriority
        guard await acquire(priority: effective) else { throw CancellationError() }
        defer { release() }
        // Cancellation can race the grant. Hand it on without starting GPU work.
        try Task.checkCancellation()
        return try await work()
    }

    private func acquire(priority: Priority) async -> Bool {
        if !busy { busy = true; return true }
        seq += 1
        let order = seq
        let cancellation = WaiterCancellation()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                waiters.append(Waiter(priority: priority, seq: order, cancellation: cancellation, continuation: continuation))
            }
        } onCancel: {
            cancellation.value.withLock { $0 = true }
            Task { await self.cancelWaiter(order) }
        }
    }

    private func cancelWaiter(_ order: UInt64) {
        guard let index = waiters.firstIndex(where: { $0.seq == order }) else { return }
        waiters.remove(at: index).continuation.resume(returning: false)
    }

    var waitingCount: Int { waiters.count }

    private func release() {
        // Skip cancellations even when their actor cleanup is still queued.
        waiters.removeAll { waiter in
            guard waiter.cancellation.value.withLock({ $0 }) else { return false }
            waiter.continuation.resume(returning: false)
            return true
        }
        guard !waiters.isEmpty else { busy = false; return }
        var bestIdx = 0
        for i in 1..<waiters.count {
            let a = waiters[i], b = waiters[bestIdx]
            if a.priority > b.priority || (a.priority == b.priority && a.seq < b.seq) {
                bestIdx = i
            }
        }
        waiters.remove(at: bestIdx).continuation.resume(returning: true)
    }
}
