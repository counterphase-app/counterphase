import Foundation
import Synchronization
import Testing
import ToplineCore
@testable import ToplineAI

/// Collects ledger rows in memory.
final class RecordingLedger: UsageRecording {
    private let rows = Mutex<[UsageRecord]>([])
    func record(_ record: UsageRecord) async { rows.withLock { $0.append(record) } }
    var records: [UsageRecord] { rows.withLock { $0 } }
}

/// U1: the metered provider writes one ledger row per call, for every feature and provider, with
/// Anthropic and OpenAI cache counts; costs; and model lists. Stubbed HTTP only, no live calls.
@Suite struct UsageMeteringTests {
    static let fixed = Date(timeIntervalSinceReferenceDate: 820_000_000)

    func meter(_ ledger: RecordingLedger) -> UsageMeter { UsageMeter(recorder: ledger, now: { Self.fixed }) }

    static func sse(_ events: [String]) -> Data { Data(events.map { "data: \($0)\n\n" }.joined().utf8) }

    @Test func anthropicCompleteRecordsCacheTokensAndCostPerFeature() async throws {
        let (session, _) = StubURLProtocol.session { _ in
            .init(body: Data(#"{"model":"claude-opus-5-5","content":[{"type":"text","text":"Hi"}],"stop_reason":"end_turn","usage":{"input_tokens":1000,"output_tokens":200,"cache_creation_input_tokens":4000,"cache_read_input_tokens":10000}}"#.utf8))
        }
        let ledger = RecordingLedger()
        let base = AnthropicProvider(session: session, apiKey: { "test-key" })
        let metered = MeteredProvider(base, feature: .triage, providerName: "anthropic",
                                      models: [.smart: "claude-opus-5-5", .fast: "claude-haiku-5-5"], meter: meter(ledger))
        for feature in [UsageFeature.triage, .briefing, .summary, .reply] {
            _ = try await metered.metered(as: feature).complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        }
        let rows = ledger.records
        #expect(rows.map(\.feature) == [.triage, .briefing, .summary, .reply])
        let row = try #require(rows.first)
        #expect(row.usage == TokenUsage(inputTokens: 1000, outputTokens: 200, cacheWriteTokens: 4000, cacheReadTokens: 10000))
        #expect(row.provider == "anthropic")
        #expect(row.model == "claude-opus-5-5")
        #expect(row.succeeded)
        #expect(row.date == Self.fixed)
        // 1,000 × $4 + 200 × $20 + 4,000 × $5 + 10,000 × $0.40, per million.
        #expect(abs((row.cost ?? 0) - 0.032) < 1e-9)
    }

    @Test func anthropicStreamFoldsCacheCountsFromMessageStart() async throws {
        let body = Self.sse([
            #"{"type":"message_start","message":{"model":"claude-haiku-5-5","usage":{"input_tokens":50,"cache_creation_input_tokens":0,"cache_read_input_tokens":2000,"output_tokens":1}}}"#,
            #"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}"#,
            #"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":30}}"#,
        ])
        let (session, _) = StubURLProtocol.session { _ in .init(headers: ["content-type": "text/event-stream"], body: body) }
        let ledger = RecordingLedger()
        let metered = MeteredProvider(AnthropicProvider(session: session, apiKey: { "k" }), feature: .summary,
                                      providerName: "anthropic", models: [:], meter: meter(ledger))
        for try await _ in metered.stream(ModelRequest(tier: .fast, messages: [ChatMessage(.user, "x")])) {}
        let row = try #require(ledger.records.first)
        #expect(row.feature == .summary)
        #expect(row.usage == TokenUsage(inputTokens: 50, outputTokens: 30, cacheReadTokens: 2000))
    }

    @Test func localCallsCostNothingAndFailuresAreRecorded() async throws {
        let (session, _) = StubURLProtocol.session { request in
            if request.jsonBody["model"] as? String == "broken" {
                return .init(status: 500, body: Data(#"{"error":"boom"}"#.utf8))
            }
            return .init(body: Data(#"{"model":"llama-example","choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}"#.utf8))
        }
        let ledger = RecordingLedger()
        let base = OpenAICompatibleProvider(configuration: .init(baseURL: URL(string: "http://127.0.0.1:11434/v1")!,
                                                                 models: [.fast: "llama-example", .smart: "llama-example"]),
                                            session: session)
        let metered = MeteredProvider(base, feature: .briefing, providerName: "ollama",
                                      models: [.fast: "llama-example", .smart: "llama-example"], meter: meter(ledger))
        _ = try await metered.complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        await #expect(throws: ModelError.self) {
            try await metered.complete(ModelRequest(tier: .smart, model: "broken", messages: [ChatMessage(.user, "x")]))
        }
        let rows = ledger.records
        #expect(rows.count == 2)
        #expect(rows[0].cost == 0)
        #expect(rows[0].provider == "ollama")
        #expect(rows[1].succeeded == false)
        #expect(rows[1].model == "broken")
        #expect(rows[1].usage == TokenUsage())
    }

    @Test func openAIMovesCachedPromptTokensOutOfInput() async throws {
        let (session, _) = StubURLProtocol.session { _ in
            .init(body: Data(#"{"model":"gpt-6-luna","choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":400,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":100}}}"#.utf8))
        }
        let ledger = RecordingLedger()
        let base = OpenAICompatibleProvider(displayName: "OpenAI", configuration: .openAI(), session: session, apiKey: { "k" })
        let metered = MeteredProvider(base, feature: .triage, providerName: "openAI", models: [:], meter: meter(ledger))
        _ = try await metered.complete(ModelRequest(tier: .fast, messages: [ChatMessage(.user, "x")]))
        let rows = ledger.records
        #expect(rows.map(\.feature) == [.triage])
        #expect(rows[0].usage == TokenUsage(inputTokens: 300, outputTokens: 20, cacheReadTokens: 100))
    }

    @Test func pausedMeterBlocksCallsWithoutRecording() async throws {
        let (session, key) = StubURLProtocol.session { _ in .init(body: Data("{}".utf8)) }
        let ledger = RecordingLedger()
        let meter = meter(ledger)
        meter.setPaused(true)
        let metered = MeteredProvider(AnthropicProvider(session: session, apiKey: { "k" }), feature: .reply,
                                      providerName: "anthropic", models: [:], meter: meter)
        await #expect(throws: ModelError.unsupported(UsageMeter.pausedMessage)) {
            try await metered.complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        }
        #expect(ledger.records.isEmpty)
        #expect(StubURLProtocol.requests(key).isEmpty)
    }
}

@Suite struct ModelPricingTests {
    @Test func bundledTableHasADateAndBothCloudProviders() {
        let pricing = ModelPricing.bundled
        #expect(pricing.version >= 1)
        #expect(pricing.pricesAsOf == "2026-11-27")
        #expect(pricing.models(provider: "anthropic").contains("claude-opus-5-5"))
        #expect(pricing.models(provider: "openAI").contains("gpt-6-luna"))
    }

    @Test func costCoversCacheUnknownLocalAndOverrides() {
        let pricing = ModelPricing.bundled
        let usage = TokenUsage(inputTokens: 1_000_000, outputTokens: 1_000_000, cacheWriteTokens: 1_000_000, cacheReadTokens: 1_000_000)
        #expect(abs((pricing.cost(usage, model: "claude-haiku-5-5", isLocal: false) ?? 0) - 0.735) < 1e-9)
        // A dated ID uses its family's price; the longest family wins.
        #expect(pricing.price(for: "claude-opus-5-5-20261101")?.input == 4)
        #expect(pricing.price(for: "claude-opus-5-20260101")?.input == 5)
        // Unknown hosted models show tokens only; local models are free.
        #expect(pricing.cost(usage, model: "example-unpriced-model", isLocal: false) == nil)
        #expect(pricing.cost(usage, model: "example-unpriced-model", isLocal: true) == 0)
        // A custom price wins over the table and prices an unknown model; cached tokens default to input.
        let custom = pricing.with(overrides: ["claude-haiku-5-5": ModelPrice(input: 1, output: 2),
                                              "example-unpriced-model": ModelPrice(input: 3, output: 4)])
        #expect(custom.cost(TokenUsage(inputTokens: 1_000_000), model: "claude-haiku-5-5", isLocal: false) == 1)
        let mixed = custom.cost(TokenUsage(outputTokens: 500_000, cacheReadTokens: 1_000_000), model: "example-unpriced-model",
                                isLocal: false)
        #expect(abs((mixed ?? 0) - 5) < 1e-9)
    }
}

@Suite struct ModelCatalogTests {
    final class Clock: @unchecked Sendable {
        var now = Date(timeIntervalSinceReferenceDate: 820_000_000)
    }

}
