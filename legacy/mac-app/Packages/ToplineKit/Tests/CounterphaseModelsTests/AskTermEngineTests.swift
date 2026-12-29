// Ask's search by meaning on a fake model (8 December 2026): only the question goes, the answer is a short list of
// terms (cleaned and capped), it is cached by question, and a failure, a refusal or a slow model returns nil so Ask
// searches with the question's own words. No network, no real model.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineCore
@testable import CounterphaseModels

private struct TermsFakeProvider: ModelProvider {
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

private final class Calls: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func hit() { lock.withLock { n += 1 } }
    var count: Int { lock.withLock { n } }
}

@Suite struct AskTermEngineTests {
    static let question = "What did the Swiss consulate email say?"

    func engine(_ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse, db: DatabaseQueue? = nil,
                timeout: Duration = .seconds(6)) throws -> AskTermEngine {
        let model = try ConfiguredModel(route: .llamaCpp(model: "qwen-test", port: 18085), provider: TermsFakeProvider(reply: reply), consent: nil)
        return AskTermEngine(model: { model }, database: db, timeout: timeout)
    }

    static func answer(_ text: String) -> ModelResponse {
        ModelResponse(text: text, stopReason: .endTurn, usage: TokenUsage(inputTokens: 260, outputTokens: 40), model: "qwen-test")
    }

    @Test func onlyTheQuestionGoesAndTheTermsAreCleanedAndCached() async throws {
        let db = try CounterphaseSchema.open()
        let calls = Calls()
        let e = try engine({ request in
            calls.hit()
            #expect(request.system?.contains(PlainStyle.rules) == true)
            #expect(request.system?.contains("French, German") == true)
            #expect(request.messages.count == 1 && request.messages.first?.text == "Question: " + Self.question)
            #expect(request.maxTokens == 160)
            if case .jsonSchema(let schema) = request.format { #expect(String(decoding: schema, as: UTF8.self) == AskSearchTerms.schemaJSON) }
            else { Issue.record("expected a JSON schema") }
            return Self.answer(#"{"terms":["Consulat","konsulat","eda.example.ch","email","consulat","Ambassade","embassy","swiss","suisse","schweiz","extra"]}"#)
        }, db: db)
        let terms = await e.terms(for: Self.question, languages: ["English", "French", "German"])
        #expect(terms == ["consulat", "konsulat", "eda.example.ch", "ambassade", "embassy", "swiss", "suisse", "schweiz"])
        // The same question (any case or spacing) is answered from the cache.
        _ = await e.terms(for: "  what did the swiss consulate   email say? ", languages: ["English"])
        #expect(calls.count == 1)
        let rows = try await db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM usage") }
        #expect(rows == 1, "usage is recorded")
    }

    @Test func failuresRefusalsAndSlowModelsFallBack() async throws {
        let failing = try engine({ _ in throw ModelError.unsupported("down") })
        #expect(await failing.terms(for: Self.question, languages: []) == nil)
        let refusing = try engine({ _ in ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(inputTokens: 1, outputTokens: 0), model: "x") })
        #expect(await refusing.terms(for: Self.question, languages: []) == nil)
        let garbled = try engine({ _ in Self.answer("consulat, konsulat") })
        #expect(await garbled.terms(for: Self.question, languages: []) == nil)
        let slow = try engine({ _ in
            try await Task.sleep(for: .seconds(5))
            return Self.answer(#"{"terms":["late"]}"#)
        }, timeout: .milliseconds(100))
        let started = Date()
        #expect(await slow.terms(for: Self.question, languages: []) == nil)
        #expect(Date().timeIntervalSince(started) < 3)
        let none = AskTermEngine(model: { nil }, database: nil)
        #expect(await none.terms(for: Self.question, languages: []) == nil)
    }

    @Test func parsingIsStrict() {
        #expect(AskSearchTerms.parse("Sure! {\"terms\": [\"consulat\"]}") == ["consulat"])
        #expect(AskSearchTerms.parse(#"{"terms": []}"#) == nil)
        #expect(AskSearchTerms.parse(#"{"terms": ["mail", "x"]}"#) == nil)
        #expect(AskSearchTerms.system(languages: []).contains("languages") == false)
    }
}
