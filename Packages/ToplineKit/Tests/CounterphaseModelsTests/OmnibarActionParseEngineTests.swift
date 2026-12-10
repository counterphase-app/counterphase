// Tests for OmnibarActionParseEngine (CounterphaseModels/OmnibarActionParseEngine.swift): fast tier, schema v2,
// timeout fallback, and refusal handling. Synthetic names only (Ada, Priya, Sam, Acme).

import CounterphaseCore
import Foundation
import Testing
import ToplineCore
@testable import CounterphaseModels

private struct RouterFakeProvider: ModelProvider {
    let id: ProviderID = "fake-router"
    let displayName = "Fake Router"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let reply: @Sendable (ModelRequest) async throws -> ModelResponse
    func complete(_ request: ModelRequest) async throws -> ModelResponse { try await reply(request) }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

@Suite struct OmnibarActionParseEngineTests {
    static let now = Date(timeIntervalSince1970: 1_796_810_400) // 2026-12-09 10:00 UTC

    @Test func requestUsesFastTierAndSchemaV2WithIntentFirst() throws {
        let consent = try #require(CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI."))
        let hosted = try ConfiguredModel(route: .openAI(model: "gpt-5-mini"), provider: RouterFakeProvider { _ in throw ModelError.unsupported("x") }, consent: consent)
        let req = OmnibarActionParseEngine(model: hosted, database: nil).request(
            OmnibarActionRequest(words: "arc the last email", now: Self.now, timeZone: TimeZone(identifier: "Europe/London")!,
                                 page: .mail, calendars: ["Home"], lists: ["Reminders"], hasOpenItem: true)
        )
        #expect(req.tier == .fast)
        #expect(req.maxTokens == OmnibarActionPrompt.maxTokensHosted)
        #expect(req.messages.first?.text.contains("Open item: yes.") == true)
        if case .jsonSchema(let data) = req.format {
            let schema = String(decoding: data, as: UTF8.self)
            #expect(schema == OmnibarActionPrompt.schemaJSON(compact: false))
            #expect(schema.contains(#""required":["intent","clarify""#))
            #expect(!schema.contains(#""description""#))
        } else {
            Issue.record("expected jsonSchema format")
        }

        let local = try ConfiguredModel(route: .llamaCpp(model: "local-test", port: 18086), provider: RouterFakeProvider { _ in throw ModelError.unsupported("x") }, consent: nil)
        let localReq = OmnibarActionParseEngine(model: local, database: nil).request(
            OmnibarActionRequest(words: "set up lunch with Ada", now: Self.now, timeZone: .current, page: .mail,
                                 clarifications: [OmnibarClarifyTurn(question: "When is lunch?", answer: "Friday")])
        )
        #expect(localReq.tier == .fast)
        #expect(localReq.maxTokens == OmnibarActionPrompt.maxTokensLocal)
        #expect(localReq.messages.first?.text.contains("Do not ask again") == true)
        if case .jsonSchema(let data) = localReq.format {
            #expect(String(decoding: data, as: UTF8.self) == OmnibarActionPrompt.schemaJSON(compact: true))
        } else {
            Issue.record("expected jsonSchema format")
        }
    }

    @Test func timeoutRefusalAndFailureReturnNilPromptly() async throws {
        let request = OmnibarActionRequest(words: "arc the last email", now: Self.now, timeZone: .current, page: .mail)

        let slowModel = try ConfiguredModel(route: .llamaCpp(model: "slow", port: 18086), provider: RouterFakeProvider { _ in
            try await Task.sleep(for: .seconds(5))
            return ModelResponse(text: #"{"intent":"ask"}"#, stopReason: .endTurn, usage: TokenUsage(inputTokens: 10, outputTokens: 5), model: "slow")
        }, consent: nil)
        let started = Date()
        let slowReply = await OmnibarActionParseEngine(model: slowModel, database: nil, timeout: .milliseconds(100)).propose(request)
        #expect(slowReply == nil)
        #expect(Date().timeIntervalSince(started) < 3)

        let refusingModel = try ConfiguredModel(route: .llamaCpp(model: "refuse", port: 18086), provider: RouterFakeProvider { _ in
            ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(inputTokens: 10, outputTokens: 0), model: "refuse")
        }, consent: nil)
        #expect(await OmnibarActionParseEngine(model: refusingModel, database: nil).propose(request) == nil)

        let failingModel = try ConfiguredModel(route: .llamaCpp(model: "fail", port: 18086), provider: RouterFakeProvider { _ in
            throw ModelError.unsupported("down")
        }, consent: nil)
        #expect(await OmnibarActionParseEngine(model: failingModel, database: nil).propose(request) == nil)
    }

    @Test func builtInSchemaCheckValidatesV3AnswerWithSharedFilterDefs() throws {
        let schema = try #require(try JSONSerialization.jsonObject(with: Data(OmnibarActionPrompt.schemaJSON(compact: true).utf8)) as? [String: Any])
        let reply = """
            {"intent":"do","clarify":null,"events":[],"reminders":[],
             "archive":[{"from":"North News","domain":null,"in":null,"media":null,"category":null,"received":null,"since":null,"before":null,"about":null,"unread_only":false,"held_only":false,"newest":null,"this":false}],
             "track_mail":[],"save_reading_list":[],"email_drafts":[]}
            """
        guard case .valid = JSONSchemaCheck.validate(reply, against: schema) else {
            Issue.record("expected JSONSchemaCheck to accept v3 answer using $defs/$ref")
            return
        }
    }
}
