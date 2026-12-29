// The bundled price table behind Settings → Usage, and the reader's own prices on top of it.
//
// Prices are US dollars per million tokens, as each provider publishes them, read on 2 December 2026:
// - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (input, 5-minute cache write, cache hit,
//   output). Claude Haiku 5.5 is the price for prompts up to 100,000 tokens; longer prompts cost five times more.
// - OpenAI: https://developers.openai.com/api/docs/pricing (Standard tier, prompts up to 272K tokens: input, cached
//   input, output). The page lists no separate price for the Decisions API, which only runs gpt-6-luna, so those
//   calls are priced as gpt-6-luna.
// - Google: https://aistudio.google.com/docs/pricing (Standard paid tier: input, context caching, output).
//   gemini-3.8-flash and gemini-3.6-flash double on 1 January 2027; gemini-decision-1 bills input only.
// - xAI: https://docs.x.ai/docs/models (prompts under 200K tokens: input, cached input, output). Grok research
//   does not use this table when xAI reports the run's cost itself (`cost_in_usd_ticks`), which includes its search
//   tools.
// - TypeSafe Jev: https://docs.typesafe.ai/pricing (input only; output tokens are free).
//
// Not covered: batch, fast or priority tiers, long-prompt tiers, data-residency uplifts, and tool calls billed per
// use. That is why the pane calls every figure an estimate. A model missing here has no price ("price unknown")
// until the reader sets one in the pane. A model on this Mac costs nothing.

import Foundation

/// US dollars per million tokens for one model.
public struct TokenPrice: Sendable, Hashable, Codable {
    public var input: Double
    public var output: Double
    /// Tokens read from the provider's prompt cache.
    public var cached: Double
    /// Tokens written to the prompt cache (Anthropic bills these above the input price); the input price elsewhere.
    public var cacheWrite: Double

    public init(input: Double, output: Double, cached: Double? = nil, cacheWrite: Double? = nil) {
        self.input = input
        self.output = output
        self.cached = cached ?? input
        self.cacheWrite = cacheWrite ?? input
    }

    enum CodingKeys: String, CodingKey { case input, output, cached, cacheWrite }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let input = try c.decode(Double.self, forKey: .input)
        self.init(input: input, output: try c.decode(Double.self, forKey: .output),
                  cached: try c.decodeIfPresent(Double.self, forKey: .cached),
                  cacheWrite: try c.decodeIfPresent(Double.self, forKey: .cacheWrite))
    }

    /// The cost of `tokens` in millionths of a US dollar. `tokens.input` counts every input token; the cached and
    /// cache-write parts of it are priced at their own rates.
    public func micros(_ tokens: UsageTokens) -> Int {
        let plain = max(0, tokens.input - tokens.cached - tokens.cacheWrite)
        let dollarsTimesMillion = Double(plain) * input + Double(tokens.cached) * cached
            + Double(tokens.cacheWrite) * cacheWrite + Double(tokens.output) * output
        // (tokens × dollars per million tokens) is already millionths of a dollar.
        return Int(dollarsTimesMillion.rounded())
    }
}

/// Token counts for one call or a sum of calls. `input` is every input token billed, cached or not.
public struct UsageTokens: Sendable, Hashable, Codable {
    public var input: Int
    public var output: Int
    /// Cache reads, part of `input`.
    public var cached: Int
    /// Cache writes, part of `input`.
    public var cacheWrite: Int

    public init(input: Int = 0, output: Int = 0, cached: Int = 0, cacheWrite: Int = 0) {
        self.input = input; self.output = output; self.cached = cached; self.cacheWrite = cacheWrite
    }

    public var total: Int { input + output }
    public var isEmpty: Bool { input == 0 && output == 0 }

    public static func + (a: UsageTokens, b: UsageTokens) -> UsageTokens {
        UsageTokens(input: a.input + b.input, output: a.output + b.output, cached: a.cached + b.cached,
                    cacheWrite: a.cacheWrite + b.cacheWrite)
    }

    public static func += (a: inout UsageTokens, b: UsageTokens) { a = a + b }
}

public struct PriceBook: Sendable, Hashable {
    public struct Entry: Sendable, Hashable, Identifiable {
        public var id: String
        /// Who publishes the price ("Anthropic").
        public var provider: String
        public var price: TokenPrice
    }

    /// The day the bundled prices were read, as `yyyy-MM-dd`.
    public var asOf: String
    public var entries: [Entry]
    /// The reader's prices from Settings → Usage, by model id. They win over the table.
    public var overrides: [String: TokenPrice]

    public init(asOf: String, entries: [Entry], overrides: [String: TokenPrice] = [:]) {
        self.asOf = asOf; self.entries = entries; self.overrides = overrides
    }

    public func with(overrides: [String: TokenPrice]) -> PriceBook {
        var copy = self
        copy.overrides = overrides
        return copy
    }

    /// Where each provider's prices were read, for the pane's hover and the README of anyone checking them.
    public static let sources: [(provider: String, url: String)] = [
        ("Anthropic", "https://platform.claude.com/docs/en/about-claude/pricing"),
        ("OpenAI", "https://developers.openai.com/api/docs/pricing"),
        ("Google", "https://aistudio.google.com/docs/pricing"),
        ("xAI", "https://docs.x.ai/docs/models"),
        ("TypeSafe", "https://docs.typesafe.ai/pricing"),
    ]

    /// The reader's price, else the table's. The table matches the id as written, then without a router's vendor
    /// prefix ("anthropic/claude-haiku-5-5" on OpenRouter), then a dated or suffixed id at its family's price
    /// ("claude-haiku-5-5-20261101", "jev-1.14.0").
    public func price(for model: String) -> TokenPrice? {
        if let p = overrides[model] { return p }
        return bundledPrice(for: model)
    }

    /// The table's price alone, ignoring the reader's.
    public func bundledPrice(for model: String) -> TokenPrice? {
        let id = model.lowercased()
        if let e = match(id) { return e.price }
        if let slash = id.lastIndex(of: "/"), let e = match(String(id[id.index(after: slash)...])) { return e.price }
        return nil
    }

    private func match(_ id: String) -> Entry? {
        if let e = entries.first(where: { $0.id == id }) { return e }
        return entries.filter { id.hasPrefix($0.id + "-") }.max { $0.id.count < $1.id.count }
    }

    public func isOverridden(_ model: String) -> Bool { overrides[model] != nil }

    /// The cost of one call in millionths of a US dollar: nothing on this Mac, nil when the model has no price.
    public func micros(_ tokens: UsageTokens, model: String, isLocal: Bool) -> Int? {
        if isLocal { return 0 }
        return price(for: model)?.micros(tokens)
    }

    private static func e(_ id: String, _ provider: String, _ input: Double, _ output: Double, cached: Double,
                          cacheWrite: Double? = nil) -> Entry {
        Entry(id: id, provider: provider, price: TokenPrice(input: input, output: output, cached: cached, cacheWrite: cacheWrite))
    }

    /// The table shipped with this build. Sources and date are at the top of this file.
    public static let bundled = PriceBook(asOf: "2026-12-02", entries: [
        // Anthropic: input, output, cache hit, 5-minute cache write.
        e("claude-fable-5-2", "Anthropic", 8, 40, cached: 0.20, cacheWrite: 10),
        e("claude-fable-5-1", "Anthropic", 10, 50, cached: 0.25, cacheWrite: 12.5),
        e("claude-fable-5", "Anthropic", 10, 50, cached: 1, cacheWrite: 12.5),
        e("claude-opus-5-5", "Anthropic", 4, 20, cached: 0.20, cacheWrite: 5),
        e("claude-opus-5", "Anthropic", 5, 25, cached: 0.50, cacheWrite: 6.25),
        e("claude-opus-4-8", "Anthropic", 5, 25, cached: 0.50, cacheWrite: 6.25),
        e("claude-opus-4-7", "Anthropic", 5, 25, cached: 0.50, cacheWrite: 6.25),
        e("claude-opus-4-6", "Anthropic", 5, 25, cached: 0.50, cacheWrite: 6.25),
        e("claude-sonnet-5-5", "Anthropic", 2, 10, cached: 0.10, cacheWrite: 2.5),
        e("claude-sonnet-5", "Anthropic", 2, 10, cached: 0.20, cacheWrite: 2.5),
        e("claude-sonnet-4-6", "Anthropic", 3, 15, cached: 0.30, cacheWrite: 3.75),
        e("claude-haiku-5-5", "Anthropic", 0.10, 0.50, cached: 0.01, cacheWrite: 0.125),
        e("claude-haiku-4-5", "Anthropic", 1, 5, cached: 0.10, cacheWrite: 1.25),
        // OpenAI: input, output, cached input.
        e("gpt-6.2-astra", "OpenAI", 8, 40, cached: 0.40),
        e("gpt-6.2-sol", "OpenAI", 2, 10, cached: 0.10),
        e("gpt-6.1-sol", "OpenAI", 2, 10, cached: 0.10),
        e("gpt-6.1-terra", "OpenAI", 1, 5, cached: 0.05),
        e("gpt-6-astra", "OpenAI", 10, 50, cached: 1),
        e("gpt-6-sol", "OpenAI", 2, 10, cached: 0.20),
        e("gpt-6-luna", "OpenAI", 0.10, 0.50, cached: 0.01),
        e("gpt-5.6-sol", "OpenAI", 5, 30, cached: 0.50),
        e("gpt-5.6-terra", "OpenAI", 2, 12, cached: 0.20),
        e("gpt-5.6-luna", "OpenAI", 0.20, 1.20, cached: 0.02),
        // Google: input, output, context caching.
        e("gemini-4-carbon", "Google", 4, 20, cached: 0.20),
        e("gemini-4-argon", "Google", 4, 20, cached: 0.20),
        e("gemini-4-neon", "Google", 3, 15, cached: 0.15),
        e("gemini-4-hydrogen", "Google", 1.5, 7.5, cached: 0.075),
        e("gemini-3.8-flash", "Google", 0.75, 3.75, cached: 0.075),
        e("gemini-3.6-flash", "Google", 0.75, 3.75, cached: 0.075),
        e("gemini-3.5-flash-lite", "Google", 0.30, 2.50, cached: 0.03),
        e("gemini-3.1-flash-lite", "Google", 0.25, 1.50, cached: 0.025),
        e("gemini-3.1-pro-preview", "Google", 2, 12, cached: 0.20),
        e("gemini-2.5-flash-lite", "Google", 0.10, 0.40, cached: 0.01),
        e("gemini-decision-1", "Google", 0.10, 0, cached: 0.10),
        // xAI: input, output, cached input.
        e("grok-4.7", "xAI", 2, 6, cached: 0.50),
        e("grok-4.6", "xAI", 2, 6, cached: 0.50),
        e("grok-4.5", "xAI", 2, 6, cached: 0.30),
        e("grok-4.3", "xAI", 1.25, 2.50, cached: 0.20),
        // TypeSafe: input only.
        e("jev-latest", "TypeSafe", 0.042, 0, cached: 0.042),
        e("jev-preview", "TypeSafe", 0.042, 0, cached: 0.042),
        e("jev", "TypeSafe", 0.042, 0, cached: 0.042),
    ])
}
