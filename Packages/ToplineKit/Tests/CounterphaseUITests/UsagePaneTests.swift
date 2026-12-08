// Settings → Usage (2 December 2026): the pane model follows the chosen period,
// and the Privacy wipe empties the table. Made-up models and in-memory stores only.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseModels
@testable import CounterphaseUI

@MainActor @Suite(.serialized) struct UsagePaneTests {
    /// A few calls around `now`: two today (one local), one five days ago, one forty days ago.
    static func seed(_ store: CounterphaseStore, now: Date) {
        func record(_ daysAgo: Double, _ call: UsageCall) {
            let at = now.addingTimeInterval(-daysAgo * 86_400)
            UsageLedger(store.db, now: { at }).record(call)
        }
        let cloud = UsageTokens(input: 240_000, output: 18_000, cached: 40_000)
        record(0, UsageCall(provider: "openAI", model: "gpt-6-luna", purpose: .summary, tokens: cloud, isLocal: false))
        record(0, UsageCall(provider: "gliner", model: "gliner-test", purpose: .triage, tokens: UsageTokens(input: 9_000), isLocal: true,
                            estimated: true))
        record(0.2, UsageCall(provider: "appleOnDevice", model: "apple-foundation", purpose: .tracker,
                              tokens: UsageTokens(input: 1_200, output: 30), isLocal: true, estimated: true))
        record(5, UsageCall(provider: "anthropic", model: "claude-haiku-5-5", purpose: .reply, tokens: cloud, isLocal: false))
        record(5, UsageCall(provider: "xai", model: "grok-4.3", purpose: .research, tokens: UsageTokens(input: 30_000, output: 2_000),
                            isLocal: false, reportedCostMicros: 61_000))
        record(12, UsageCall(provider: "openRouter", model: "someone/model-x", purpose: .task, tokens: UsageTokens(input: 3_000, output: 200),
                             isLocal: false))
        record(40, UsageCall(provider: "openAI", model: "gpt-6-luna", purpose: .deepSummary, tokens: cloud, isLocal: false))
    }

    static var utc: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }

    @Test func thePaneFollowsTheChosenPeriod() throws {
        let store = try CounterphaseStore.inMemory()
        let now = Date(timeIntervalSince1970: 1_796_223_600)
        Self.seed(store, now: now)
        let m = UsagePaneModel(store: store, now: { now }, calendar: Self.utc, loadNow: true)
        m.setRange(.today)
        #expect(m.report.totals.calls == 3 && m.report.totals.localCalls == 2)
        m.setRange(.week)
        #expect(m.report.totals.calls == 5)
        m.setRange(.month)
        #expect(m.report.totals.calls == 6 && m.report.totals.unpricedCalls == 1)
        m.setRange(.all)
        #expect(m.report.totals.calls == 7)
        // The choice is kept for next time.
        #expect(UsagePaneModel(store: store, now: { now }, calendar: Self.utc, loadNow: true).preferences.range == .all)
        // xAI's own figure is the cost of the run.
        #expect(m.report.lines.first { $0.model == "grok-4.3" }?.micros == 61_000)
        #expect(m.report.purposes.map(\.purpose.title).contains("Trackers"))
    }

    @Test func thePrivacyWipeClearsUsage() throws {
        let h = try SettingsHarness()
        Self.seed(h.store, now: h.now)
        #expect(try UsageLedger(h.store.db).rows().count == 7)
        h.model.wipeAll()
        #expect(try UsageLedger(h.store.db).rows().isEmpty)
        #expect(UsagePaneModel(store: h.store, now: { h.now }, loadNow: true).report.isEmpty)
    }

    @Test func resetKeepsTheChoices() throws {
        let store = try CounterphaseStore.inMemory()
        Self.seed(store, now: Date())
        let m = UsagePaneModel(store: store, loadNow: true)
        m.setCurrency("GBP")
        m.reset()
        #expect(m.report.isEmpty && m.preferences.currency == "GBP")
    }
}
