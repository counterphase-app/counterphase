import Foundation

// AI usage tracking (U1, docs/briefs/U1-ai-usage-models.md): one ledger row per model call, the
// aggregates Settings → AI → Usage and the toolbar show, and the optional monthly budget.

/// The part of Topline that made a model call.
public enum UsageFeature: String, Codable, Sendable, CaseIterable, Hashable {
    case triage, briefing, summary, reply
    case agentChat = "agent-chat"
    case capture
    /// A delegated agent run (S1), as the agent's CLI reported it. Kept apart from Topline's own spend.
    case delegation

    public var label: String {
        switch self {
        case .triage: "Triage"
        case .briefing: "Briefing"
        case .summary: "Summaries"
        case .reply: "Reply drafts"
        case .agentChat: "Chat"
        case .capture: "Capture"
        case .delegation: "Delegated agents"
        }
    }

    /// The routing purpose whose provider makes this feature's calls (R1).
    public var purpose: AIPurpose {
        switch self {
        case .agentChat: .chat
        case .delegation: .delegation
        default: .organising
        }
    }
}

/// One model call. Never holds prompt or response text.
public struct UsageRecord: Sendable, Hashable, Codable {
    public var date: Date
    public var feature: UsageFeature
    /// The configured provider: `anthropic`, `openAI`, `ollama` or `lmStudio`.
    public var provider: String
    public var model: String
    public var usage: TokenUsage
    /// Estimated US dollars; nil when the model has no known price.
    public var cost: Double?
    public var succeeded: Bool
    /// The routing purpose the call was made for (R1). Nil in rows written before R1.
    public var purpose: AIPurpose?
    /// The call carried the user's custom instructions (D0). Never the instruction text itself.
    public var instructionsApplied: Bool

    public init(date: Date, feature: UsageFeature, provider: String, model: String, usage: TokenUsage,
                cost: Double?, succeeded: Bool, purpose: AIPurpose? = nil, instructionsApplied: Bool = false) {
        self.date = date
        self.feature = feature
        self.provider = provider
        self.model = model
        self.usage = usage
        self.cost = cost
        self.succeeded = succeeded
        self.purpose = purpose
        self.instructionsApplied = instructionsApplied
    }
}

/// Where usage records go (the index's ledger in the app; an array in tests).
public protocol UsageRecording: Sendable {
    func record(_ record: UsageRecord) async
}

/// Calls, tokens and estimated cost over some records.
public struct UsageTotals: Sendable, Hashable {
    public var usage = TokenUsage()
    public var cost: Double = 0
    /// Calls whose model has no known price: their tokens count, their cost cannot.
    public var unpricedCalls = 0
    public var calls = 0
    public var failures = 0
    /// Calls that carried the user's custom instructions (D0).
    public var instructedCalls = 0

    public init() {}

    public var costKnown: Bool { unpricedCalls == 0 }

    public mutating func add(_ record: UsageRecord) {
        usage += record.usage
        if let cost = record.cost { self.cost += cost } else { unpricedCalls += 1 }
        calls += 1
        if !record.succeeded { failures += 1 }
        if record.instructionsApplied { instructedCalls += 1 }
    }
}

public enum UsagePeriod: String, CaseIterable, Sendable, Hashable {
    case today, week, month

    public var label: String {
        switch self {
        case .today: "Today"
        case .week: "This week"
        case .month: "This month"
        }
    }

    /// The period's start: midnight today, the start of the calendar's week, or the first of the month.
    public func start(now: Date, calendar: Calendar) -> Date {
        let component: Calendar.Component = switch self {
        case .today: .day
        case .week: .weekOfYear
        case .month: .month
        }
        return calendar.dateInterval(of: component, for: now)?.start ?? calendar.startOfDay(for: now)
    }
}

public struct UsageBreakdown: Sendable, Hashable {
    public struct ModelRow: Sendable, Hashable, Identifiable {
        public var provider: String
        public var model: String
        public var totals: UsageTotals
        public var id: String { provider + "/" + model }
    }

    public struct FeatureRow: Sendable, Hashable, Identifiable {
        public var feature: UsageFeature
        public var totals: UsageTotals
        public var id: String { feature.rawValue }
    }

    public var totals = UsageTotals()
    /// Most expensive first, then most tokens.
    public var byModel: [ModelRow] = []
    /// Most expensive first, then most tokens.
    public var byFeature: [FeatureRow] = []

    public init() {}

    init(_ records: some Sequence<UsageRecord>) {
        var models: [String: ModelRow] = [:]
        var features: [UsageFeature: UsageTotals] = [:]
        for record in records {
            totals.add(record)
            let key = record.provider + "/" + record.model
            models[key, default: ModelRow(provider: record.provider, model: record.model, totals: UsageTotals())]
                .totals.add(record)
            features[record.feature, default: UsageTotals()].add(record)
        }
        let order: (UsageTotals, UsageTotals) -> Bool = { a, b in
            a.cost != b.cost ? a.cost > b.cost : a.usage.totalTokens > b.usage.totalTokens
        }
        byModel = models.values.sorted { order($0.totals, $1.totals) || (!order($1.totals, $0.totals) && $0.id < $1.id) }
        byFeature = features.map { FeatureRow(feature: $0.key, totals: $0.value) }
            .sorted { order($0.totals, $1.totals) || (!order($1.totals, $0.totals) && $0.id < $1.id) }
    }
}

/// Today, this week and this month, with a bar per day.
public struct UsageSummary: Sendable, Hashable {
    public struct Day: Sendable, Hashable, Identifiable {
        public var day: Date
        public var cost: Double
        public var tokens: Int
        public var id: Date { day }
    }

    public var periods: [UsagePeriod: UsageBreakdown] = [:]
    /// The last `chartDays` days, oldest first, with empty days included.
    public var days: [Day] = []

    public static let chartDays = 30

    public init() {}

    public subscript(period: UsagePeriod) -> UsageBreakdown { periods[period] ?? UsageBreakdown() }

    /// The earliest record a summary at `now` needs.
    public static func earliest(now: Date, calendar: Calendar) -> Date {
        let chart = calendar.date(byAdding: .day, value: -(chartDays - 1), to: calendar.startOfDay(for: now)) ?? now
        return UsagePeriod.allCases.map { $0.start(now: now, calendar: calendar) }.reduce(chart, min)
    }

    public init(records: [UsageRecord], now: Date, calendar: Calendar) {
        for period in UsagePeriod.allCases {
            let start = period.start(now: now, calendar: calendar)
            periods[period] = UsageBreakdown(records.lazy.filter { $0.date >= start && $0.date <= now })
        }
        let today = calendar.startOfDay(for: now)
        var byDay: [Date: Day] = [:]
        for offset in 0..<Self.chartDays {
            guard let day = calendar.date(byAdding: .day, value: -offset, to: today) else { continue }
            byDay[day] = Day(day: day, cost: 0, tokens: 0)
        }
        for record in records {
            let day = calendar.startOfDay(for: record.date)
            guard byDay[day] != nil else { continue }
            byDay[day]?.cost += record.cost ?? 0
            byDay[day]?.tokens += record.usage.totalTokens
        }
        days = byDay.values.sorted { $0.day < $1.day }
    }
}

/// Settings → AI → Usage: an optional monthly limit in US dollars. Warnings never block; only
/// "Pause AI when the budget is reached" stops model calls, and only once the limit is reached.
public struct UsageBudget: Codable, Sendable, Hashable {
    public enum Status: Sendable, Hashable {
        case none
        case under(Double)
        /// 80% or more of the limit.
        case warning(Double)
        /// 100% or more of the limit.
        case reached(Double)

        public var fraction: Double? {
            switch self {
            case .none: nil
            case .under(let f), .warning(let f), .reached(let f): f
            }
        }
    }

    public static let warningFraction = 0.8

    /// Nil or zero: no budget.
    public var monthlyLimit: Double?
    public var pausesAI = false

    public init(monthlyLimit: Double? = nil, pausesAI: Bool = false) {
        self.monthlyLimit = monthlyLimit
        self.pausesAI = pausesAI
    }

    public func status(monthCost: Double) -> Status {
        guard let limit = monthlyLimit, limit > 0 else { return .none }
        let fraction = monthCost / limit
        if fraction >= 1 { return .reached(fraction) }
        if fraction >= Self.warningFraction { return .warning(fraction) }
        return .under(fraction)
    }

    /// True when model calls should stop: the user chose to pause and the limit is reached.
    public func pauses(monthCost: Double) -> Bool {
        guard pausesAI, case .reached = status(monthCost: monthCost) else { return false }
        return true
    }
}
