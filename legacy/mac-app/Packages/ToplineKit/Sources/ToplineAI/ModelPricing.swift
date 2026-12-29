import Foundation
import ToplineCore

/// US dollars per million tokens. Prices are in USD, as the providers bill; Topline never converts them.
public struct ModelPrice: Codable, Sendable, Hashable {
    public var input: Double
    public var output: Double
    public var cacheWrite: Double
    public var cacheRead: Double

    public init(input: Double, output: Double, cacheWrite: Double? = nil, cacheRead: Double? = nil) {
        self.input = input
        self.output = output
        self.cacheWrite = cacheWrite ?? input
        self.cacheRead = cacheRead ?? input
    }

    public func cost(_ usage: TokenUsage) -> Double {
        (Double(usage.inputTokens) * input + Double(usage.outputTokens) * output
            + Double(usage.cacheWriteTokens) * cacheWrite + Double(usage.cacheReadTokens) * cacheRead) / 1_000_000
    }
}

/// The bundled, versioned price table (`Resources/model-prices.json`) plus the user's per-model
/// overrides from Settings → AI → Usage. Unknown hosted models have no price (tokens only); local
/// models cost nothing.
public struct ModelPricing: Sendable, Hashable {
    public struct Entry: Codable, Sendable, Hashable {
        public var id: String
        /// `RuntimeSettings.Provider` raw value: `anthropic` or `openAI`.
        public var provider: String
        public var input: Double
        public var output: Double
        public var cacheWrite: Double?
        public var cacheRead: Double?

        public var price: ModelPrice { ModelPrice(input: input, output: output, cacheWrite: cacheWrite, cacheRead: cacheRead) }
    }

    struct Table: Codable {
        var version: Int
        var pricesAsOf: String
        var models: [Entry]
    }

    public let version: Int
    /// The day the bundled prices were checked, as `yyyy-MM-dd`.
    public let pricesAsOf: String
    public let entries: [Entry]
    public var overrides: [String: ModelPrice]

    public init(version: Int, pricesAsOf: String, entries: [Entry], overrides: [String: ModelPrice] = [:]) {
        self.version = version
        self.pricesAsOf = pricesAsOf
        self.entries = entries
        self.overrides = overrides
    }

    public init(json: Data, overrides: [String: ModelPrice] = [:]) throws {
        let table = try JSONDecoder().decode(Table.self, from: json)
        self.init(version: table.version, pricesAsOf: table.pricesAsOf, entries: table.models, overrides: overrides)
    }

    /// The table shipped with this build.
    public static let bundled: ModelPricing = {
        guard let url = Bundle.module.url(forResource: "model-prices", withExtension: "json"),
              let data = try? Data(contentsOf: url), let pricing = try? ModelPricing(json: data)
        else { return ModelPricing(version: 0, pricesAsOf: "", entries: []) }
        return pricing
    }()

    public func with(overrides: [String: ModelPrice]) -> ModelPricing {
        var copy = self
        copy.overrides = overrides
        return copy
    }

    /// The bundled models for one provider, in table order (the model picker's fallback list).
    public func models(provider: String) -> [String] { entries.filter { $0.provider == provider }.map(\.id) }

    /// The price for `model`: an override first, then the table, then a dated or suffixed ID
    /// (`claude-opus-5-5-20261101`) at its family's price.
    public func price(for model: String) -> ModelPrice? {
        if let price = overrides[model] { return price }
        if let entry = entries.first(where: { $0.id == model }) { return entry.price }
        return entries.filter { model.hasPrefix($0.id + "-") }.max { $0.id.count < $1.id.count }?.price
    }

    /// Estimated cost in US dollars. Local models cost nothing; unknown models return nil.
    public func cost(_ usage: TokenUsage, model: String, isLocal: Bool) -> Double? {
        if isLocal { return 0 }
        return price(for: model)?.cost(usage)
    }
}
