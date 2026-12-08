// What Settings → Usage shows, worked out from the `usage` table: totals for the month and today, thirty days of
// bars, a line per model, shares per purpose, the budget line, and the CSV. Everything is counts and estimated cost;
// nothing here reads or writes mail text. Costs are kept in millionths of a US dollar and turned into the reader's
// currency only for display.

import CounterphaseStore
import Foundation
import GRDB

// MARK: - Range and sorting

public enum UsageRange: String, Sendable, Codable, CaseIterable, Identifiable, Hashable {
    case today, week, month, all

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .today: "Today"
        case .week: "7 days"
        case .month: "30 days"
        case .all: "All"
        }
    }

    /// The first moment the range covers: today from midnight, seven or thirty days counting today, nil for all.
    public func start(now: Date, calendar: Calendar) -> Date? {
        let midnight = calendar.startOfDay(for: now)
        switch self {
        case .today: return midnight
        case .week: return calendar.date(byAdding: .day, value: -6, to: midnight)
        case .month: return calendar.date(byAdding: .day, value: -29, to: midnight)
        case .all: return nil
        }
    }
}

public struct UsageSort: Sendable, Hashable, Codable {
    public enum Column: String, Sendable, Hashable, Codable, CaseIterable { case model, provider, calls, input, output, cost }
    public var column: Column
    public var ascending: Bool

    public init(_ column: Column = .cost, ascending: Bool = false) { self.column = column; self.ascending = ascending }

    /// Clicking a header: the same column flips; a new one starts where it reads best (names A to Z, numbers largest first).
    public func toggled(_ c: Column) -> UsageSort {
        c == column ? UsageSort(c, ascending: !ascending) : UsageSort(c, ascending: c == .model || c == .provider)
    }
}

// MARK: - Report

/// One model's line in the table.
public struct UsageModelLine: Sendable, Hashable, Identifiable {
    /// The stored provider name ("anthropic", "gliner").
    public var provider: String
    public var model: String
    public var isLocal: Bool
    public var calls: Int
    public var tokens: UsageTokens
    /// Estimated cost in millionths of a US dollar, for the calls that have a price.
    public var micros: Int
    /// Calls with no price: the model is in no table and the reader has set none.
    public var unpricedCalls: Int
    /// Calls whose token counts were estimated from text length.
    public var estimatedCalls: Int

    public var id: String { "\(provider)|\(model)|\(isLocal ? "local" : "cloud")" }
    public var providerTitle: String { UsageProviders.title(provider, isLocal: isLocal) }
    /// No call of this model could be priced.
    public var priceUnknown: Bool { !isLocal && calls > 0 && unpricedCalls == calls }
}

public struct UsagePurposeShare: Sendable, Hashable, Identifiable {
    public var purpose: UsagePurpose
    public var calls: Int
    public var tokens: Int
    public var micros: Int
    /// Share of the range, 0 to 1, by cost when anything cost money and by tokens otherwise.
    public var fraction: Double
    /// The same as a whole percentage; the shares of a report add up to 100.
    public var percent: Int

    public var id: String { purpose.rawValue }
}

public struct UsageDay: Sendable, Hashable, Identifiable {
    /// Local midnight.
    public var date: Date
    public var calls: Int
    public var tokens: Int
    public var micros: Int

    public var id: Date { date }
}

public struct UsageTotals: Sendable, Hashable {
    public var calls = 0
    public var tokens = UsageTokens()
    public var micros = 0
    public var localCalls = 0
    public var unpricedCalls = 0
    public var estimatedCalls = 0

    public var cloudCalls: Int { calls - localCalls }
}

public struct UsageReport: Sendable, Hashable {
    public enum ShareBasis: Sendable, Hashable { case cost, tokens }

    public var range: UsageRange
    /// One per model, largest cost first until sorted otherwise.
    public var lines: [UsageModelLine]
    public var purposes: [UsagePurposeShare]
    public var shareBasis: ShareBasis
    public var totals: UsageTotals
    /// This calendar month so far and today, whatever range the table shows.
    public var month: UsageTotals
    public var today: UsageTotals
    /// The last thirty days, oldest first, today last. Always thirty entries.
    public var days: [UsageDay]
    /// Every row ever recorded; zero means there is nothing to show yet.
    public var allTimeCalls: Int

    public var isEmpty: Bool { allTimeCalls == 0 }

    public static let empty = UsageReport(range: .month, lines: [], purposes: [], shareBasis: .tokens, totals: UsageTotals(),
                                          month: UsageTotals(), today: UsageTotals(), days: [], allTimeCalls: 0)

    public func sorted(_ sort: UsageSort) -> [UsageModelLine] {
        func key(_ l: UsageModelLine) -> String { l.model.lowercased() }
        let ordered = lines.sorted { a, b in
            switch sort.column {
            case .model: return key(a) != key(b) ? key(a) < key(b) : a.id < b.id
            case .provider:
                let (x, y) = (a.providerTitle.lowercased(), b.providerTitle.lowercased())
                return x != y ? x < y : key(a) < key(b)
            case .calls: return a.calls != b.calls ? a.calls < b.calls : key(a) > key(b)
            case .input: return a.tokens.input != b.tokens.input ? a.tokens.input < b.tokens.input : key(a) > key(b)
            case .output: return a.tokens.output != b.tokens.output ? a.tokens.output < b.tokens.output : key(a) > key(b)
            case .cost:
                if a.micros != b.micros { return a.micros < b.micros }
                return a.tokens.total != b.tokens.total ? a.tokens.total < b.tokens.total : key(a) > key(b)
            }
        }
        return sort.ascending ? ordered : ordered.reversed()
    }

    /// "Summaries 62% · Replies 21% · Research 9%", largest first; shares that round to nothing are left out.
    public var purposeSentence: String {
        purposes.filter { $0.percent > 0 }.map { "\($0.purpose.title) \($0.percent)%" }.joined(separator: " · ")
    }
}

extension UsageReport {
    /// A grouped slice of the table.
    struct Bucket {
        var slot: Int?
        var provider: String
        var model: String
        var purpose: String
        var isLocal: Bool
        var calls: Int
        var tokens: UsageTokens
        var storedMicros: Int
        var unpricedCalls: Int
        var unpricedTokens: UsageTokens
        var estimatedCalls: Int

        /// Cost by the pane's rule: free on this Mac; the reader's own price for a model covers all its calls; else
        /// what was worked out when the call was recorded; a call recorded without a price uses today's table if it
        /// has since learned the model, and stays unknown if not.
        func cost(_ prices: PriceBook) -> (micros: Int, unpricedCalls: Int) {
            if isLocal { return (0, 0) }
            if let own = prices.overrides[model] { return (own.micros(tokens), 0) }
            guard unpricedCalls > 0 else { return (storedMicros, 0) }
            if let price = prices.bundledPrice(for: model) { return (storedMicros + price.micros(unpricedTokens), 0) }
            return (storedMicros, unpricedCalls)
        }
    }

    static func buckets(_ db: Database, since: Int?, slotSeconds: Int? = nil) throws -> [Bucket] {
        let slot = slotSeconds.map { "ts / \($0)" } ?? "NULL"
        let rows = try Row.fetchAll(db, sql: """
            SELECT \(slot) AS slot, provider, model, purpose, local, COUNT(*) AS calls,
                   SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cached_tokens) AS cached,
                   SUM(cache_write_tokens) AS cache_write, SUM(COALESCE(cost_micros, 0)) AS micros,
                   SUM(cost_micros IS NULL) AS unpriced_calls,
                   SUM(CASE WHEN cost_micros IS NULL THEN input_tokens ELSE 0 END) AS unpriced_input,
                   SUM(CASE WHEN cost_micros IS NULL THEN output_tokens ELSE 0 END) AS unpriced_output,
                   SUM(CASE WHEN cost_micros IS NULL THEN cached_tokens ELSE 0 END) AS unpriced_cached,
                   SUM(CASE WHEN cost_micros IS NULL THEN cache_write_tokens ELSE 0 END) AS unpriced_cache_write,
                   SUM(estimated) AS estimated_calls
            FROM usage WHERE ts >= ? GROUP BY slot, provider, model, purpose, local
            """, arguments: [since ?? Int.min])
        return rows.map { r in
            Bucket(slot: r["slot"], provider: r["provider"], model: r["model"], purpose: r["purpose"], isLocal: r["local"],
                   calls: r["calls"],
                   tokens: UsageTokens(input: r["input"], output: r["output"], cached: r["cached"], cacheWrite: r["cache_write"]),
                   storedMicros: r["micros"], unpricedCalls: r["unpriced_calls"],
                   unpricedTokens: UsageTokens(input: r["unpriced_input"], output: r["unpriced_output"], cached: r["unpriced_cached"],
                                               cacheWrite: r["unpriced_cache_write"]),
                   estimatedCalls: r["estimated_calls"])
        }
    }

    static func totals(_ buckets: [Bucket], _ prices: PriceBook) -> UsageTotals {
        var t = UsageTotals()
        for b in buckets {
            let cost = b.cost(prices)
            t.calls += b.calls
            t.tokens += b.tokens
            t.micros += cost.micros
            t.unpricedCalls += cost.unpricedCalls
            t.estimatedCalls += b.estimatedCalls
            if b.isLocal { t.localCalls += b.calls }
        }
        return t
    }

    /// The report for `range` as of `now`. Waits for calls recorded a moment ago, then reads in one snapshot.
    public static func load(_ db: any DatabaseWriter, range: UsageRange, prices: PriceBook = .bundled, now: Date = Date(),
                            calendar: Calendar = .current) throws -> UsageReport {
        try UsageLedger(db).flush()
        let midnight = calendar.startOfDay(for: now)
        let monthStart = calendar.dateInterval(of: .month, for: now)?.start ?? midnight
        let firstDay = calendar.date(byAdding: .day, value: -29, to: midnight) ?? midnight
        func ts(_ d: Date?) -> Int? { d.map { Int($0.timeIntervalSince1970) } }

        let (inRange, inMonth, inToday, slots, all) = try db.read { db in
            (try buckets(db, since: ts(range.start(now: now, calendar: calendar))),
             try buckets(db, since: ts(monthStart)),
             try buckets(db, since: ts(midnight)),
             // Quarter-hour slots line up with every time zone's midnight, so days are the reader's days.
             try buckets(db, since: ts(firstDay), slotSeconds: 900),
             try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM usage") ?? 0)
        }

        // Lines per model.
        var lines: [String: UsageModelLine] = [:]
        var byPurpose: [UsagePurpose: (calls: Int, tokens: Int, micros: Int)] = [:]
        for b in inRange {
            let cost = b.cost(prices)
            var line = UsageModelLine(provider: b.provider, model: b.model, isLocal: b.isLocal, calls: 0, tokens: UsageTokens(),
                                      micros: 0, unpricedCalls: 0, estimatedCalls: 0)
            line = lines[line.id] ?? line
            line.calls += b.calls
            line.tokens += b.tokens
            line.micros += cost.micros
            line.unpricedCalls += cost.unpricedCalls
            line.estimatedCalls += b.estimatedCalls
            lines[line.id] = line
            let purpose = UsagePurpose(stored: b.purpose)
            var p = byPurpose[purpose] ?? (0, 0, 0)
            p.calls += b.calls; p.tokens += b.tokens.total; p.micros += cost.micros
            byPurpose[purpose] = p
        }
        let totals = totals(inRange, prices)

        // Shares per purpose.
        let basis: ShareBasis = totals.micros > 0 ? .cost : .tokens
        let weights = byPurpose.mapValues { basis == .cost ? $0.micros : $0.tokens }
        let percents = UsageMaths.percentages(weights)
        let whole = max(1, weights.values.reduce(0, +))
        let purposes = byPurpose.map { purpose, p in
            UsagePurposeShare(purpose: purpose, calls: p.calls, tokens: p.tokens, micros: p.micros,
                              fraction: Double(weights[purpose] ?? 0) / Double(whole), percent: percents[purpose] ?? 0)
        }.sorted { a, b in
            if a.percent != b.percent { return a.percent > b.percent }
            if a.fraction != b.fraction { return a.fraction > b.fraction }
            return a.calls != b.calls ? a.calls > b.calls : a.purpose.title < b.purpose.title
        }

        // Thirty days of bars.
        var days: [Date: UsageDay] = [:]
        for b in slots {
            guard let slot = b.slot else { continue }
            let day = calendar.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(slot * 900)))
            var d = days[day] ?? UsageDay(date: day, calls: 0, tokens: 0, micros: 0)
            d.calls += b.calls; d.tokens += b.tokens.total; d.micros += b.cost(prices).micros
            days[day] = d
        }
        let series = (0..<30).compactMap { calendar.date(byAdding: .day, value: $0, to: firstDay) }.map {
            days[$0] ?? UsageDay(date: $0, calls: 0, tokens: 0, micros: 0)
        }

        var report = UsageReport(range: range, lines: Array(lines.values), purposes: purposes, shareBasis: basis, totals: totals,
                                 month: Self.totals(inMonth, prices), today: Self.totals(inToday, prices), days: series,
                                 allTimeCalls: all)
        report.lines = report.sorted(UsageSort())
        return report
    }
}

public enum UsageMaths {
    /// Whole percentages that add up to 100 (largest remainder), so the breakdown never reads 99% or 101%.
    public static func percentages<K: Hashable>(_ weights: [K: Int]) -> [K: Int] {
        let total = weights.values.reduce(0, +)
        guard total > 0 else { return weights.mapValues { _ in 0 } }
        var out: [K: Int] = [:]
        var remainders: [(key: K, remainder: Int, weight: Int)] = []
        for (k, w) in weights {
            out[k] = w * 100 / total
            remainders.append((k, w * 100 % total, w))
        }
        var left = 100 - out.values.reduce(0, +)
        for r in remainders.sorted(by: { $0.remainder != $1.remainder ? $0.remainder > $1.remainder : $0.weight > $1.weight }) where left > 0 {
            out[r.key, default: 0] += 1
            left -= 1
        }
        return out
    }
}

/// How the pane names a stored provider.
public enum UsageProviders {
    public static func title(_ stored: String, isLocal: Bool) -> String {
        switch stored {
        case "anthropic": "Anthropic"
        case "openAI": "OpenAI"
        case "google": "Google"
        case "openRouter": "OpenRouter"
        case "xai": "xAI"
        case "appleOnDevice": "Apple"
        case "builtIn", "builtin-mlx": "Built-in model"
        case "openAICompatible", "openai-compatible": isLocal ? "Local server" : "Custom server"
        case "gliner": "GLiNER"
        case "openAIDecisions": "OpenAI Decisions"
        case "typeSafeJev": "TypeSafe"
        case "geminiDecision1": "Gemini Decision"
        case "local": "This Mac"
        case "other": "Other"
        default: stored
        }
    }
}

// MARK: - Budget

/// The optional monthly budget. It never blocks a call; the pane only says where the month stands.
public enum UsageBudgetStatus: Sendable, Hashable {
    case none
    case under(fraction: Double)
    /// At or past 80% of the budget.
    case warning(fraction: Double)
    /// At or past the budget.
    case over(fraction: Double)

    public static let warningAt = 0.8

    /// `spent` and `budget` in the same currency. No budget, or one of zero or less, is no budget.
    public static func status(spent: Double, budget: Double?) -> UsageBudgetStatus {
        guard let budget, budget > 0 else { return .none }
        let f = max(0, spent) / budget
        if f >= 1 { return .over(fraction: f) }
        if f >= warningAt { return .warning(fraction: f) }
        return .under(fraction: f)
    }

    public var fraction: Double? {
        switch self {
        case .none: nil
        case .under(let f), .warning(let f), .over(let f): f
        }
    }
}

// MARK: - Currency

/// A currency the pane can show. Costs are worked out in US dollars, as providers publish them, and multiplied by a
/// rate for display. The bundled rates are the European Central Bank's reference rates of 2 December 2026, read from
/// https://api.frankfurter.dev (USD base); the reader can type their own rate in the pane.
public struct UsageCurrency: Sendable, Hashable, Identifiable {
    public var code: String
    public var symbol: String
    /// Units of this currency for one US dollar.
    public var perUSD: Double
    /// Decimal places shown.
    public var decimals: Int

    public var id: String { code }

    public static let usd = UsageCurrency(code: "USD", symbol: "$", perUSD: 1, decimals: 2)
    public static let ratesAsOf = "2026-12-02"
    public static let all: [UsageCurrency] = [
        usd,
        UsageCurrency(code: "GBP", symbol: "£", perUSD: 0.7681, decimals: 2),
        UsageCurrency(code: "EUR", symbol: "€", perUSD: 0.92115, decimals: 2),
        UsageCurrency(code: "CHF", symbol: "CHF ", perUSD: 0.84958, decimals: 2),
        UsageCurrency(code: "CAD", symbol: "CA$", perUSD: 1.4257, decimals: 2),
        UsageCurrency(code: "AUD", symbol: "A$", perUSD: 1.5094, decimals: 2),
        UsageCurrency(code: "JPY", symbol: "¥", perUSD: 161.36, decimals: 0),
    ]

    public static func named(_ code: String) -> UsageCurrency { all.first { $0.code == code } ?? usd }

    /// Millionths of a US dollar as an amount in this currency.
    public func amount(micros: Int) -> Double { Double(micros) / 1_000_000 * perUSD }

    /// "$4.82", "£1,204.10", "¥312". An amount too small to show reads "<$0.01", and nothing at all "$0.00".
    public func format(_ amount: Double) -> String {
        let smallest = pow(10, -Double(decimals))
        if amount > 0, amount < smallest { return "<" + symbol + Self.plain(smallest, decimals: decimals) }
        return (amount < 0 ? "-" : "") + symbol + Self.plain(abs(amount), decimals: decimals)
    }

    public func format(micros: Int) -> String { format(amount(micros: micros)) }

    /// Digits with thousands separators and a point, the same on every Mac (the pane is rendered in tests).
    static func plain(_ value: Double, decimals: Int) -> String {
        let text = String(format: "%.\(decimals)f", value)
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        var whole = String(parts.first ?? "0"), grouped = ""
        while whole.count > 3 {
            grouped = "," + whole.suffix(3) + grouped
            whole = String(whole.dropLast(3))
        }
        return whole + grouped + (parts.count > 1 ? "." + parts[1] : "")
    }
}

public enum UsageNumbers {
    /// Token counts short enough for a table cell: 950, 9.5k, 12k, 2.1M, 1.3B.
    public static func compact(_ n: Int) -> String {
        func short(_ value: Double, _ unit: String) -> String {
            value < 10 ? String(format: "%.1f", value).replacingOccurrences(of: ".0", with: "") + unit : "\(Int(value.rounded()))\(unit)"
        }
        switch n {
        case ..<1_000: return "\(n)"
        case ..<999_500: return short(Double(n) / 1_000, "k")
        case ..<999_500_000: return short(Double(n) / 1_000_000, "M")
        default: return short(Double(n) / 1_000_000_000, "B")
        }
    }

    /// The whole number with separators, for hover help: 1,204,311.
    public static func full(_ n: Int) -> String { UsageCurrency.plain(Double(n), decimals: 0) }
}

// MARK: - Preferences

/// What the reader chose in Settings → Usage. Kept in the `setting` table.
public struct UsagePreferences: Sendable, Hashable, Codable {
    public static let key = "usage.preferences"

    /// "USD", "GBP", …
    public var currency: String
    /// The reader's own rates, by currency code, where they typed one.
    public var rates: [String: Double]
    /// In the currency shown. Nil is no budget.
    public var monthlyBudget: Double?
    /// The reader's prices, US dollars per million tokens, by model id.
    public var prices: [String: TokenPrice]
    public var range: UsageRange

    public init(currency: String = "USD", rates: [String: Double] = [:], monthlyBudget: Double? = nil,
                prices: [String: TokenPrice] = [:], range: UsageRange = .month) {
        self.currency = currency; self.rates = rates; self.monthlyBudget = monthlyBudget; self.prices = prices; self.range = range
    }

    enum CodingKeys: String, CodingKey { case currency, rates, monthlyBudget, prices, range }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        currency = try c.decodeIfPresent(String.self, forKey: .currency) ?? "USD"
        rates = try c.decodeIfPresent([String: Double].self, forKey: .rates) ?? [:]
        monthlyBudget = try c.decodeIfPresent(Double.self, forKey: .monthlyBudget)
        prices = try c.decodeIfPresent([String: TokenPrice].self, forKey: .prices) ?? [:]
        range = (try? c.decodeIfPresent(UsageRange.self, forKey: .range)) ?? .month
    }

    /// The currency shown, at the reader's rate when they set one.
    public var displayCurrency: UsageCurrency {
        var c = UsageCurrency.named(currency)
        if let own = rates[c.code], own > 0, c.code != "USD" { c.perUSD = own }
        return c
    }

    public var priceBook: PriceBook { PriceBook.bundled.with(overrides: prices) }

    public static func load(from store: CounterphaseStore) -> UsagePreferences {
        (try? store.setting(key, as: UsagePreferences.self)) ?? UsagePreferences()
    }

    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }
}

// MARK: - CSV

/// "Export CSV": one line per call, counts only. The table holds no prompt, answer, subject or address, and neither
/// does the file.
public enum UsageCSV {
    public static let header = ["time", "provider", "model", "purpose", "where", "input_tokens", "output_tokens", "cached_tokens",
                                "cache_write_tokens", "counts_estimated", "cost_usd"]

    public static func export(_ rows: [UsageRow], prices: PriceBook = .bundled) -> String {
        let time = ISO8601DateFormatter()
        time.formatOptions = [.withInternetDateTime]
        var lines = [header.joined(separator: ",")]
        for r in rows {
            let micros: Int? = r.isLocal ? 0 : prices.overrides[r.model].map { $0.micros(r.tokens) } ?? r.costMicros
                ?? prices.bundledPrice(for: r.model)?.micros(r.tokens)
            lines.append([
                time.string(from: Date(timeIntervalSince1970: TimeInterval(r.ts))), field(r.provider), field(r.model), field(r.purpose),
                r.isLocal ? "this Mac" : "cloud", "\(r.inputTokens)", "\(r.outputTokens)", "\(r.cachedTokens)", "\(r.cacheWriteTokens)",
                r.estimated ? "yes" : "no", micros.map { String(format: "%.6f", Double($0) / 1_000_000) } ?? "",
            ].joined(separator: ","))
        }
        return lines.joined(separator: "\n") + "\n"
    }

    /// Quotes a name when it needs it, and keeps a spreadsheet from reading one as a formula (a model id is whatever
    /// a local server calls its model).
    static func field(_ raw: String) -> String {
        var s = raw.replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " ")
        if let first = s.first, "=+-@\t".contains(first) { s = "'" + s }
        guard s.contains(",") || s.contains("\"") else { return s }
        return "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }
}
