// Feeds' For you on a fake local model: the request (schema, plain style, fenced items, a short answer budget), the
// answer read into scores, usage recorded as Sorting, and nil when the model fails. No network, no real model.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineCore
@testable import CounterphaseModels

private struct RelevanceFakeProvider: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let reply: @Sendable (ModelRequest) async throws -> ModelResponse
    func complete(_ request: ModelRequest) async throws -> ModelResponse { try await reply(request) }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

@Suite struct FeedRelevanceEngineTests {
    let items = [
        FeedRelevanceInput(id: 7, kind: "article", title: "Garden rail timetable", source: "Example Times"),
        FeedRelevanceInput(id: 8, kind: "video", title: "Bread at home", source: "Bread Channel"),
    ]

    func engine(_ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse, db: DatabaseQueue? = nil) throws -> FeedRelevanceEngine {
        let model = try ConfiguredModel(route: .llamaCpp(model: "qwen-test", port: 18085), provider: RelevanceFakeProvider(reply: reply), consent: nil)
        return FeedRelevanceEngine(model: model, database: db)
    }

    @Test func scoresComeBackAndUsageIsRecorded() async throws {
        let db = try CounterphaseSchema.open()
        let e = try engine({ request in
            #expect(request.system?.contains(PlainStyle.rules) == true)
            #expect(request.messages.first?.text.contains("<<<UNTRUSTED FEED ITEMS [") == true)
            #expect(request.messages.first?.text.contains("Interests: bread") == true)
            #expect(request.maxTokens == 80 + 45 * 2)
            if case .jsonSchema(let schema) = request.format { #expect(String(decoding: schema, as: UTF8.self) == FeedRelevancePrompt.schemaJSON) }
            else { Issue.record("expected a JSON schema") }
            return ModelResponse(text: #"{"items":[{"n":1,"score":1,"why":"Timetables, not your thing","topic":"Rail"},{"n":2,"score":3,"why":"Baking, which you follow","topic":"Bread"}]}"#,
                                 stopReason: .endTurn, usage: TokenUsage(inputTokens: 900, outputTokens: 70), model: "qwen-test")
        }, db: db)
        let r = try #require(await e.score(items, profile: FeedRelevanceProfile(interests: ["bread"])))
        #expect(r[7]?.score == 1 && r[8] == FeedRelevanceScore(score: 3, why: "Baking, which you follow", topic: "Bread"))
        let purpose = try await db.read { try String.fetchOne($0, sql: "SELECT purpose FROM usage") }
        #expect(purpose == UsagePurpose.triage.rawValue)
    }

    @Test func failureOrRefusalGivesNil() async throws {
        let failing = try engine({ _ in throw ModelError.unsupported("down") })
        #expect(await failing.score(items, profile: FeedRelevanceProfile()) == nil)
        let refusing = try engine({ _ in ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(inputTokens: 1, outputTokens: 0), model: "x") })
        #expect(await refusing.score(items, profile: FeedRelevanceProfile()) == nil)
        #expect(await failing.score([], profile: FeedRelevanceProfile()) == [:], "nothing to ask, no call")
    }
}
