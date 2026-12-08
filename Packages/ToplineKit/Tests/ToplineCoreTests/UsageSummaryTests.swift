import Foundation
import Testing
@testable import ToplineCore

/// U1: aggregation by period, day, feature and model, and the budget warnings.
@Suite struct UsageSummaryTests {
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/London")!
        calendar.firstWeekday = 2
        return calendar
    }
    /// Friday 27 November 2026, 14:05 in London.
    static let now = calendar.date(from: DateComponents(year: 2026, month: 11, day: 27, hour: 14, minute: 5))!

    static func record(_ daysAgo: Double, _ feature: UsageFeature, _ model: String, cost: Double?, tokens: Int = 100,
                       provider: String = "anthropic", ok: Bool = true) -> UsageRecord {
        UsageRecord(date: now.addingTimeInterval(-daysAgo * 86_400), feature: feature, provider: provider, model: model,
                    usage: TokenUsage(inputTokens: tokens, outputTokens: 10, cacheReadTokens: 5), cost: cost, succeeded: ok)
    }

    @Test func aggregatesByPeriodFeatureModelAndDay() {
        let records = [
            Self.record(0.1, .triage, "claude-haiku-5-5", cost: 0.01),
            Self.record(0.2, .triage, "claude-haiku-5-5", cost: 0.02, ok: false),
            Self.record(0.3, .agentChat, "claude-opus-5-5", cost: 0.50),
            Self.record(2, .briefing, "claude-opus-5-5", cost: 0.25),          // Wednesday: this week
            Self.record(10, .summary, "example-unpriced-model", cost: nil),    // 17 November: this month
            Self.record(40, .reply, "claude-opus-5-5", cost: 9),               // October: chart only if within 30 days
        ]
        let summary = UsageSummary(records: records, now: Self.now, calendar: Self.calendar)
        let today = summary[.today]
        #expect(today.totals.calls == 3)
        #expect(today.totals.failures == 1)
        #expect(abs(today.totals.cost - 0.53) < 1e-9)
        #expect(today.totals.usage == TokenUsage(inputTokens: 300, outputTokens: 30, cacheReadTokens: 15))
        #expect(today.byModel.map(\.model) == ["claude-opus-5-5", "claude-haiku-5-5"])
        #expect(today.byFeature.map(\.feature) == [.agentChat, .triage])
        #expect(today.byFeature.last?.totals.calls == 2)

        #expect(abs(summary[.week].totals.cost - 0.78) < 1e-9)
        let month = summary[.month]
        #expect(month.totals.calls == 5)
        #expect(month.totals.unpricedCalls == 1)
        #expect(!month.totals.costKnown)
        #expect(month.byModel.first { $0.model == "example-unpriced-model" }?.totals.costKnown == false)

        #expect(summary.days.count == UsageSummary.chartDays)
        #expect(summary.days.last?.day == Self.calendar.startOfDay(for: Self.now))
        #expect(abs((summary.days.last?.cost ?? 0) - 0.53) < 1e-9)
        #expect(summary.days.last?.tokens == 3 * 115)
        #expect(summary.days.reduce(0) { $0 + $1.cost } < 1)   // the October record is outside the chart
        #expect(UsageSummary.earliest(now: Self.now, calendar: Self.calendar)
                == Self.calendar.date(from: DateComponents(year: 2026, month: 10, day: 29)))
    }

    @Test func budgetWarnsAt80And100PercentAndPausesOnlyWhenChosen() {
        let budget = UsageBudget(monthlyLimit: 10)
        func kind(_ status: UsageBudget.Status) -> String {
            switch status {
            case .none: "none"
            case .under: "under"
            case .warning: "warning"
            case .reached: "reached"
            }
        }
        #expect(kind(budget.status(monthCost: 7.99)) == "under")
        #expect(kind(budget.status(monthCost: 8)) == "warning")
        #expect(kind(budget.status(monthCost: 10)) == "reached")
        #expect(budget.status(monthCost: 12).fraction == 1.2)
        #expect(!budget.pauses(monthCost: 12))
        let pausing = UsageBudget(monthlyLimit: 10, pausesAI: true)
        #expect(!pausing.pauses(monthCost: 9.99))
        #expect(pausing.pauses(monthCost: 10))
        #expect(UsageBudget().status(monthCost: 100) == .none)
        #expect(UsageBudget(monthlyLimit: 0, pausesAI: true).pauses(monthCost: 1) == false)
    }

    @Test func tokenUsageDecodesOlderPayloads() throws {
        let decoded = try JSONDecoder().decode(TokenUsage.self, from: Data(#"{"inputTokens":3,"outputTokens":4}"#.utf8))
        #expect(decoded == TokenUsage(inputTokens: 3, outputTokens: 4))
        #expect(decoded.totalTokens == 7)
    }
}
