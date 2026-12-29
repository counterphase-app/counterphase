// Settings → Usage: the state behind the pane. Reads the usage report off the main thread, keeps the reader's
// currency, budget and own prices, and hands out the CSV. Counts and estimated costs only.

import CounterphaseModels
import CounterphaseStore
import Foundation
import Observation

/// One model in the Prices card.
struct UsagePriceLine: Identifiable, Hashable {
    var model: String
    var providerTitle: String
    /// The price in force: the reader's, else the published one; nil when there is none.
    var price: TokenPrice?
    /// The reader set this price.
    var isOwn: Bool
    /// The bundled table knows the model, so "Use published price" has something to go back to.
    var hasPublished: Bool

    var id: String { model }
}

@MainActor @Observable
public final class UsagePaneModel {
    @ObservationIgnored let store: CounterphaseStore
    @ObservationIgnored let now: @Sendable () -> Date
    @ObservationIgnored let calendar: Calendar

    public private(set) var preferences: UsagePreferences
    public private(set) var report: UsageReport = .empty
    /// Cloud models ever used, for the Prices card.
    private(set) var priceLines: [UsagePriceLine] = []
    public var sort = UsageSort()
    /// False until the first report has been read.
    public private(set) var loaded = false

    // The fields, as typed.
    public var budgetText: String { didSet { if budgetText != oldValue { budgetChanged() } } }
    public var rateText: String { didSet { if rateText != oldValue { rateChanged() } } }

    // The inline price editor.
    public private(set) var editing: String?
    public var editInput = ""
    public var editOutput = ""
    public var editCached = ""

    public init(store: CounterphaseStore, now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .current,
                loadNow: Bool = false) {
        self.store = store
        self.now = now
        self.calendar = calendar
        let prefs = UsagePreferences.load(from: store)
        preferences = prefs
        budgetText = prefs.monthlyBudget.map(Self.plain) ?? ""
        rateText = Self.rateText(prefs)
        if loadNow { reloadNow() }
    }

    // MARK: Reading

    struct Snapshot: Sendable {
        var report: UsageReport
        var everUsed: [UsageModelLine]
    }

    nonisolated static func read(_ store: CounterphaseStore, _ prefs: UsagePreferences, now: Date, calendar: Calendar) -> Snapshot? {
        let prices = prefs.priceBook
        guard let report = try? UsageReport.load(store.db, range: prefs.range, prices: prices, now: now, calendar: calendar) else { return nil }
        let all = prefs.range == .all ? report : try? UsageReport.load(store.db, range: .all, prices: prices, now: now, calendar: calendar)
        return Snapshot(report: report, everUsed: all?.lines ?? report.lines)
    }

    /// Reads the report on this thread. Tests and image renders use it; the pane reads in the background.
    public func reloadNow() {
        if let s = Self.read(store, preferences, now: now(), calendar: calendar) { apply(s) }
    }

    /// Reads the report off the main thread, so opening the pane never waits on the database.
    public func reload() async {
        let (store, prefs, date, calendar) = (store, preferences, now(), calendar)
        let snapshot = await Task.detached(priority: .userInitiated) { Self.read(store, prefs, now: date, calendar: calendar) }.value
        // A change made while reading (another range, a new price) has already asked for its own read.
        if let snapshot, prefs == preferences { apply(snapshot) }
    }

    private func apply(_ s: Snapshot) {
        report = s.report
        let prices = preferences.priceBook
        var seen: Set<String> = []
        priceLines = s.everUsed.filter { !$0.isLocal && seen.insert($0.model).inserted }.map { line in
            UsagePriceLine(model: line.model, providerTitle: line.providerTitle, price: prices.price(for: line.model),
                           isOwn: prices.isOverridden(line.model), hasPublished: prices.bundledPrice(for: line.model) != nil)
        }.sorted { a, b in
            // Models still needing a price come first.
            (a.price == nil ? 0 : 1, a.model.lowercased()) < (b.price == nil ? 0 : 1, b.model.lowercased())
        }
        loaded = true
    }

    // MARK: What the pane shows

    /// Costs show in US dollars, as providers charge (owner, 2 December 2026: no currency or budget settings).
    public var currency: UsageCurrency { UsageCurrency.named("USD") }
    public var lines: [UsageModelLine] { report.sorted(sort) }

    public func money(_ micros: Int) -> String { currency.format(micros: micros) }

    /// Where this month stands against the budget, both in the currency shown.
    public var budget: UsageBudgetStatus {
        UsageBudgetStatus.status(spent: currency.amount(micros: report.month.micros), budget: preferences.monthlyBudget)
    }

    /// The line under the budget bar; nil without a budget.
    public var budgetLine: String? {
        guard let budget = preferences.monthlyBudget, let f = self.budget.fraction else { return nil }
        let amount = currency.format(budget), percent = Int((f * 100).rounded(.down))
        switch self.budget {
        case .none: return nil
        case .under: return "\(percent)% of your \(amount) monthly budget"
        case .warning: return "\(percent)% of your \(amount) monthly budget is used."
        case .over: return "Over your \(amount) monthly budget (\(percent)%). Nothing is blocked."
        }
    }

    // MARK: Changes

    private func save(reload: Bool = true) {
        try? preferences.save(to: store)
        if reload { reloadNow() }
    }

    public func setRange(_ range: UsageRange) {
        guard range != preferences.range else { return }
        preferences.range = range
        save()
    }

    public func setCurrency(_ code: String) {
        guard code != preferences.currency else { return }
        preferences.currency = code
        rateText = Self.rateText(preferences)
        save(reload: false)
    }

    private func budgetChanged() {
        let value = Self.number(budgetText)
        let budget = value.flatMap { $0 > 0 ? $0 : nil }
        guard budget != preferences.monthlyBudget else { return }
        preferences.monthlyBudget = budget
        save(reload: false)
    }

    private func rateChanged() {
        let code = preferences.currency
        guard code != "USD" else { return }
        let typed = Self.number(rateText).flatMap { $0 > 0 ? $0 : nil }
        // The bundled rate, typed back in or left alone, is not a rate of the reader's own.
        let own = typed.flatMap { abs($0 - UsageCurrency.named(code).perUSD) < 0.000_05 ? nil : $0 }
        guard own != preferences.rates[code] else { return }
        preferences.rates[code] = own
        save(reload: false)
    }

    public func toggleSort(_ column: UsageSort.Column) { sort = sort.toggled(column) }

    // MARK: Prices

    public func startEditing(_ model: String) {
        let price = preferences.priceBook.price(for: model)
        editing = model
        editInput = price.map { Self.plain($0.input) } ?? ""
        editOutput = price.map { Self.plain($0.output) } ?? ""
        editCached = price.flatMap { $0.cached == $0.input ? nil : Self.plain($0.cached) } ?? ""
    }

    public func cancelEditing() { editing = nil }

    /// The price as typed, when input and output are both numbers of zero or more.
    public var editedPrice: TokenPrice? {
        guard let input = Self.number(editInput), let output = Self.number(editOutput), input >= 0, output >= 0 else { return nil }
        let cached = Self.number(editCached).flatMap { $0 >= 0 ? $0 : nil }
        return TokenPrice(input: input, output: output, cached: cached)
    }

    public func savePrice() {
        guard let model = editing, let price = editedPrice else { return }
        preferences.prices[model] = price
        editing = nil
        save()
    }

    /// Back to the published price (or to "price unknown" when there is none).
    public func clearPrice(_ model: String) {
        preferences.prices[model] = nil
        if editing == model { editing = nil }
        save()
    }

    // MARK: Data

    /// One line per call, counts only.
    public func csv() -> String {
        UsageCSV.export((try? UsageLedger(store.db).rows()) ?? [], prices: preferences.priceBook)
    }

    /// "Reset usage history": the counts go; the currency, budget and prices stay.
    public func reset() {
        _ = try? UsageLedger(store.db).reset()
        reloadNow()
    }

    // MARK: Numbers as typed

    /// "20", "20.5" or "20,5"; nil for anything else.
    static func number(_ text: String) -> Double? {
        let t = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard !t.isEmpty, let v = Double(t), v.isFinite else { return nil }
        return v
    }

    /// A number without trailing zeros: 20, 0.125, 0.7681.
    static func plain(_ value: Double) -> String {
        var s = String(format: "%.6f", value)
        while s.hasSuffix("0") { s.removeLast() }
        if s.hasSuffix(".") { s.removeLast() }
        return s
    }

    static func rateText(_ prefs: UsagePreferences) -> String {
        prefs.currency == "USD" ? "" : plain(prefs.displayCurrency.perUSD)
    }
}
