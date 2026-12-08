// The Reading list's tidy on a fake local model: the request (schema, plain style, fenced items), the answer read
// into tags and let-go picks, usage recorded, and nil when the model fails. No network.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineCore
@testable import CounterphaseModels

private struct TidyFakeProvider: ModelProvider {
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

@Suite struct ReadingTidyEngineTests {
    let items = [
        ReadingTidyInput(id: 11, kind: .article, title: "Rail timetable changes", source: "Example Times", gist: "New winter times",
                         minutes: 4, savedAgo: "Saved today", opened: false),
        ReadingTidyInput(id: 12, kind: .video, title: "Sourdough at home", source: "Bread Channel", gist: "",
                         minutes: nil, savedAgo: "Saved 3 weeks ago", opened: false),
    ]

    func engine(_ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse, db: DatabaseQueue? = nil) throws -> ReadingTidyEngine {
        let model = try ConfiguredModel(route: .llamaCpp(model: "qwen-test", port: 18085), provider: TidyFakeProvider(reply: reply), consent: nil)
        return ReadingTidyEngine(model: model, database: db)
    }

    @Test func tagsAndLetGo() async throws {
        let db = try CounterphaseSchema.open()
        let e = try engine({ request in
            #expect(request.system?.contains(PlainStyle.rules) == true)
            #expect(request.messages.first?.text.contains("<<<UNTRUSTED SAVED ITEMS [") == true)
            if case .jsonSchema(let schema) = request.format { #expect(String(decoding: schema, as: UTF8.self) == ReadingTidyPrompt.schemaJSON) }
            else { Issue.record("expected a JSON schema") }
            return ModelResponse(text: #"{"items":[{"n":1,"tier":"Top","why":"Changes start Monday"},{"n":2,"tier":"Someday","why":"No hurry","gist":"Baking bread"}],"letGo":[{"n":2,"why":"Saved weeks ago, never opened"}]}"#,
                                 stopReason: .endTurn, usage: TokenUsage(inputTokens: 200, outputTokens: 40), model: "qwen-test")
        }, db: db)
        let r = try #require(await e.tidy(items))
        #expect(r.tags[11]?.tier == .top && r.tags[12]?.gist == "Baking bread")
        #expect(r.letGo == [12: "Saved weeks ago, never opened"])
        let rows = try await db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM usage") }
        #expect(rows == 1)
    }

    @Test func failuresGiveNil() async throws {
        #expect(await (try engine({ _ in throw ModelError.transport("down") })).tidy(items) == nil)
        #expect(await (try engine({ _ in ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(), model: "m") })).tidy(items) == nil)
        #expect(await (try engine({ _ in ModelResponse(text: "Looks fine", stopReason: .endTurn, usage: TokenUsage(), model: "m") })).tidy(items) == nil)
    }
}
