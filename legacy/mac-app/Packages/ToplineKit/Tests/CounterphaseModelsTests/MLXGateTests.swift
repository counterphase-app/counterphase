import Foundation
import Testing
@testable import CounterphaseModels

@Suite struct MLXGateTests {
    actor Probe {
        var running = 0, peak = 0, order: [Int] = []
        func enter(_ n: Int) { running += 1; peak = max(peak, running); order.append(n) }
        func leave() { running -= 1 }
    }

    @Test func jobsNeverOverlap() async throws {
        let gate = MLXGate(), probe = Probe()
        try await withThrowingTaskGroup(of: Void.self) { group in
            for n in 0..<8 {
                group.addTask {
                    try await gate.run {
                        await probe.enter(n)
                        try await Task.sleep(for: .milliseconds(5))
                        await probe.leave()
                    }
                }
            }
            try await group.waitForAll()
        }
        #expect(await probe.peak == 1)
        #expect(await probe.order.count == 8)
    }

    @Test func aFailedJobReleasesTheGate() async throws {
        let gate = MLXGate()
        struct Boom: Error {}
        await #expect(throws: Boom.self) { try await gate.run { throw Boom() } }
        #expect(try await gate.run { 42 } == 42)
    }

    @Test func powerThermalGateDefersOnLowPowerHeatOrLowBattery() {
        #expect(!PowerThermalState(lowPowerMode: false, thermalState: .nominal, onBattery: false, batteryPercent: 10).defersBackgroundWork,
                "plugged in with low battery still allows background work")
        #expect(!PowerThermalState(lowPowerMode: false, thermalState: .fair, onBattery: true, batteryPercent: 20).defersBackgroundWork,
                "fair heat and 20% battery still allow background work")
        #expect(PowerThermalState(lowPowerMode: true, thermalState: .nominal, onBattery: false, batteryPercent: 100).defersBackgroundWork,
                "Low Power Mode defers background work")
        #expect(PowerThermalState(lowPowerMode: false, thermalState: .serious, onBattery: false, batteryPercent: 100).defersBackgroundWork,
                "serious thermal state defers background work")
        #expect(PowerThermalState(lowPowerMode: false, thermalState: .critical, onBattery: false, batteryPercent: 100).defersBackgroundWork,
                "critical thermal state defers background work")
        #expect(PowerThermalState(lowPowerMode: false, thermalState: .nominal, onBattery: true, batteryPercent: 19).defersBackgroundWork,
                "battery below 20% defers background work")

        let allowed = MLXGate.$powerThermalOverride.withValue(PowerThermalState(lowPowerMode: false)) { MLXGate.allowsBackgroundWork }
        let deferred = MLXGate.$powerThermalOverride.withValue(PowerThermalState(lowPowerMode: true)) { MLXGate.allowsBackgroundWork }
        #expect(allowed && !deferred)
    }

    private static func waitForQueue(_ gate: MLXGate, count: Int) async {
        while await gate.waitingCount != count { await Task.yield() }
    }

    @Test func cancellingAWaiterCompletesBeforeTheCurrentJobReleases() async throws {
        let gate = MLXGate()
        let entered = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let running = Task {
            try await gate.run {
                entered.continuation.yield()
                for await _ in release.stream { break }
            }
        }
        defer { release.continuation.finish() }
        for await _ in entered.stream { break }

        let cancelled = Task {
            try await gate.run(priority: .interactive) {
                Issue.record("A cancelled waiter started GPU work")
            }
        }
        await Self.waitForQueue(gate, count: 1)
        let next = Task { try await gate.run { 42 } }
        await Self.waitForQueue(gate, count: 2)
        cancelled.cancel()
        await #expect(throws: CancellationError.self) { try await cancelled.value }
        #expect(await gate.waitingCount == 1)

        release.continuation.finish()
        try await running.value
        #expect(try await next.value == 42)
    }

    @Test func higherPriorityWaitersRunFirstAndFIFOWithinSamePriority() async throws {
        let gate = MLXGate()
        actor Order {
            var items: [String] = []
            func append(_ s: String) { items.append(s) }
        }
        let order = Order()
        // Hold the gate so waiters queue up in a known order.
        let holderStarted = AsyncStream<Void>.makeStream()
        let releaseHolder = AsyncStream<Void>.makeStream()
        let holder = Task {
            try await gate.run {
                holderStarted.continuation.yield()
                for await _ in releaseHolder.stream { break }
            }
        }
        for await _ in holderStarted.stream { break }

        // Queue: bg1, bg2, opened1, interactive1 (via TaskLocal), opened2, interactive2.
        let tBg1 = Task { try await gate.run(priority: .background) { await order.append("bg1") } }
        await Self.waitForQueue(gate, count: 1)
        let tBg2 = Task { try await gate.run(priority: .background) { await order.append("bg2") } }
        await Self.waitForQueue(gate, count: 2)
        let tOpened1 = Task { try await gate.run(priority: .opened) { await order.append("opened1") } }
        await Self.waitForQueue(gate, count: 3)
        let tInteractive1 = Task {
            try await MLXGate.$currentPriority.withValue(.interactive) {
                try await gate.run { await order.append("interactive1") }
            }
        }
        await Self.waitForQueue(gate, count: 4)
        let tOpened2 = Task {
            try await MLXGate.$currentPriority.withValue(.opened) {
                try await gate.run { await order.append("opened2") }
            }
        }
        await Self.waitForQueue(gate, count: 5)
        let tInteractive2 = Task { try await gate.run(priority: .interactive) { await order.append("interactive2") } }
        await Self.waitForQueue(gate, count: 6)

        releaseHolder.continuation.yield()
        releaseHolder.continuation.finish()
        try await holder.value
        for t in [tBg1, tBg2, tOpened1, tInteractive1, tOpened2, tInteractive2] { try await t.value }

        #expect(await order.items == ["interactive1", "interactive2", "opened1", "opened2", "bg1", "bg2"])
    }
}
