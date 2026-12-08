// P4 tests (5 December 2026): background model work (mail summary queue, feed ranking, feed gists, agent status lines)
// defers in Low Power Mode, serious/critical thermal state, or battery below 20%, while explicitly opened mail still
// summarises immediately. Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor @Suite struct BackgroundModelGateTests {
    @Test func socialGistsDeferWhenPowerThermalGateIsClosedAndRunWhenOpen() async throws {
        let now = Date(timeIntervalSince1970: 1_780_000_100)
        let item = SocialItem(id: 1, feedID: 1, creator: "Sam", title: "Synthetic article",
                              link: URL(string: "https://example.test/1"), published: now, text: "Some body text",
                              kind: .blog)
        let model = SocialModel(items: [item], now: { now })
        var calls = 0
        model.gists = { (batch: [SocialItem]) in
            calls += batch.count
            return Dictionary(uniqueKeysWithValues: batch.map { ($0.id, "Short synthetic gist") })
        }

        // Low Power Mode: gist request is deferred and item is not permanently marked asked.
        await MLXGate.$powerThermalOverride.withValue(PowerThermalState(lowPowerMode: true)) {
            model.wantGist(item)
            try? await Task.sleep(for: .milliseconds(50))
        }
        #expect(calls == 0)
        #expect(model.items.first?.gist.isEmpty == true)

        // Normal power: asking again runs and fills the gist.
        await MLXGate.$powerThermalOverride.withValue(PowerThermalState(lowPowerMode: false)) {
            model.wantGist(item)
            for _ in 0..<40 where model.items.first?.gist.isEmpty == true {
                try? await Task.sleep(for: .milliseconds(25))
            }
        }
        #expect(calls == 1)
        #expect(model.items.first?.gist == "Short synthetic gist")
    }

    @Test func agentStatusLinesDeferUnderThermalOrBatteryConstraint() async throws {
        actor Counter { var count = 0; func bump() { count += 1 } }
        let counter = Counter()
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        var row = AgentStatus(id: "t3:1", source: .t3, agent: "T3 Code", project: "demo",
                              line: "Fix issue", state: .running, ts: now)
        row.tail = ["Reading logs", "Running tests"]
        let agents = AgentsModel(snapshot: AgentSnapshot(items: [row]), now: { now })
        agents.summarise = { _ in
            await counter.bump()
            return "Still running tests"
        }

        await MLXGate.$powerThermalOverride.withValue(PowerThermalState(thermalState: .serious)) {
            agents.scheduleModelWork()
            try? await Task.sleep(for: .milliseconds(40))
        }
        #expect(await counter.count == 0, "serious thermal state must defer agent status line generation")

        await MLXGate.$powerThermalOverride.withValue(PowerThermalState(onBattery: true, batteryPercent: 15)) {
            agents.scheduleModelWork()
            try? await Task.sleep(for: .milliseconds(40))
        }
        #expect(await counter.count == 0, "battery below 20% must defer agent status line generation")

        // When power and thermal are normal, status line generation runs.
        await MLXGate.$powerThermalOverride.withValue(PowerThermalState(lowPowerMode: false, thermalState: .nominal,
                                                                       onBattery: false, batteryPercent: 90)) {
            agents.scheduleModelWork()
            for _ in 0..<40 where await counter.count == 0 {
                try? await Task.sleep(for: .milliseconds(20))
            }
        }
        #expect(await counter.count == 1)
    }
}
