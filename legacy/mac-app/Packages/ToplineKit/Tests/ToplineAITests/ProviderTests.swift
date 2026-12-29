import Foundation
import Testing
import ToplineCore
@testable import ToplineAI

@Suite struct AnthropicProviderTests {
    func provider(_ handler: @escaping @Sendable (URLRequest) -> StubURLProtocol.Stub) -> (AnthropicProvider, String) {
        let (session, key) = StubURLProtocol.session(handler)
        return (AnthropicProvider(session: session, apiKey: { "test-key" }), key)
    }

    @Test func buildsSmartRequestWithEffortFallbacksAndHeaders() async throws {
        let (provider, key) = provider { _ in
            .init(body: Data(#"{"model":"claude-opus-5-5","content":[{"type":"text","text":"Hi"}],"stop_reason":"end_turn","usage":{"input_tokens":10,"output_tokens":2}}"#.utf8))
        }
        let response = try await provider.complete(ModelRequest(tier: .smart, system: "Be brief.", messages: [ChatMessage(.user, "Hello")]))
        #expect(response.text == "Hi")
        #expect(response.stopReason == .endTurn)
        #expect(response.usage == TokenUsage(inputTokens: 10, outputTokens: 2))

        let request = try #require(StubURLProtocol.requests(key).first)
        #expect(request.url?.path == "/v1/messages")
        #expect(request.value(forHTTPHeaderField: "x-api-key") == "test-key")
        #expect(request.value(forHTTPHeaderField: "anthropic-version") == "2026-10-21")
        #expect(request.value(forHTTPHeaderField: "anthropic-beta") == "server-side-fallback-2026-07-01")
        let body = request.jsonBody
        #expect(body["model"] as? String == "claude-opus-5-5")
        #expect(body["system"] as? String == "Be brief.")
        #expect(body["fallbacks"] as? String == "default")
        #expect((body["output_config"] as? [String: Any])?["effort"] as? String == "medium")
        #expect(body["thinking"] == nil)
        #expect(body["temperature"] == nil)
    }

    @Test func fastTierUsesHaikuWithoutFallbacksAndPassesSchema() async throws {
        let (provider, key) = provider { _ in
            .init(body: Data(#"{"model":"claude-haiku-5-5","content":[{"type":"text","text":"{\"priority\":2}"}],"stop_reason":"end_turn","usage":{}}"#.utf8))
        }
        let schema = Data(#"{"type":"object","properties":{"priority":{"type":"integer"}},"required":["priority"],"additionalProperties":false}"#.utf8)
        _ = try await provider.complete(ModelRequest(tier: .fast, messages: [ChatMessage(.user, "x")], format: .jsonSchema(schema)))
        let request = try #require(StubURLProtocol.requests(key).first)
        let body = request.jsonBody
        #expect(body["model"] as? String == "claude-haiku-5-5")
        #expect(body["fallbacks"] == nil)
        #expect(request.value(forHTTPHeaderField: "anthropic-beta") == nil)
        let format = (body["output_config"] as? [String: Any])?["format"] as? [String: Any]
        #expect(format?["type"] as? String == "json_schema")
        #expect((format?["schema"] as? [String: Any])?["type"] as? String == "object")
    }

    @Test func refusalThrows() async throws {
        let (provider, _) = provider { _ in
            .init(body: Data(#"{"model":"claude-opus-5-5","content":[],"stop_reason":"refusal","stop_details":{"type":"refusal","category":"cyber"},"usage":{}}"#.utf8))
        }
        await #expect(throws: ModelError.refused(category: "cyber")) {
            try await provider.complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        }
    }

    @Test func httpErrorsMapToModelError() async throws {
        let (provider, _) = provider { _ in
            .init(status: 401, body: Data(#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#.utf8))
        }
        await #expect(throws: ModelError.http(status: 401, message: "invalid x-api-key")) {
            try await provider.complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        }
        let (limited, _) = self.provider { _ in .init(status: 429, headers: ["retry-after": "7"], body: Data("{}".utf8)) }
        await #expect(throws: ModelError.rateLimited(retryAfter: 7)) {
            try await limited.complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        }
    }

    @Test func missingKeyFailsBeforeNetwork() async throws {
        let provider = AnthropicProvider(apiKey: { nil })
        await #expect(throws: ModelError.missingAPIKey) {
            try await provider.complete(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")]))
        }
    }

    @Test func streamsTextDeltasAndCompletes() async throws {
        let sse = """
        event: message_start
        data: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":12}}}

        event: content_block_delta
        data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}}

        event: content_block_delta
        data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hel"}}

        event: content_block_delta
        data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"lo"}}

        event: message_delta
        data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}

        event: message_stop
        data: {"type":"message_stop"}

        """
        let (provider, key) = provider { _ in .init(headers: ["content-type": "text/event-stream"], body: Data(sse.utf8)) }
        var deltas: [String] = []
        var final: ModelResponse?
        for try await event in provider.stream(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")])) {
            switch event {
            case .textDelta(let t): deltas.append(t)
            case .completed(let r): final = r
            }
        }
        #expect(deltas == ["Hel", "lo"])
        #expect(final == ModelResponse(text: "Hello", stopReason: .endTurn, usage: TokenUsage(inputTokens: 12, outputTokens: 3), model: "claude-opus-5-5"))
        #expect(StubURLProtocol.requests(key).first?.jsonBody["stream"] as? Bool == true)
    }
}

@Suite struct OpenAICompatibleProviderTests {
    @Test func completesAgainstOllamaShape() async throws {
        let (session, key) = StubURLProtocol.session { _ in
            .init(body: Data(#"{"model":"llama","choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}"#.utf8))
        }
        let provider = OpenAICompatibleProvider(configuration: .ollama(model: "llama"), session: session)
        let response = try await provider.complete(ModelRequest(tier: .fast, system: "sys", messages: [ChatMessage(.user, "hi")]))
        #expect(response.text == "ok")
        #expect(response.stopReason == .endTurn)
        let request = try #require(StubURLProtocol.requests(key).first)
        #expect(request.url?.absoluteString == "http://localhost:11434/v1/chat/completions")
        let messages = request.jsonBody["messages"] as? [[String: Any]]
        #expect(messages?.first?["role"] as? String == "system")
        #expect(provider.capabilities.isLocal)
    }

    @Test func openAIUsesCompletionTokenLimitEffortAndBearerKey() async throws {
        let (session, key) = StubURLProtocol.session { _ in
            .init(body: Data(#"{"model":"gpt-6-luna","choices":[{"message":{"content":"{}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}"#.utf8))
        }
        let provider = OpenAICompatibleProvider(configuration: .openAI(), session: session, apiKey: { "synthetic-key" })
        _ = try await provider.complete(ModelRequest(tier: .fast, system: nil, messages: [ChatMessage(.user, "hi")],
                                                     maxTokens: 321))
        let request = try #require(StubURLProtocol.requests(key).first)
        #expect(request.url?.absoluteString == "https://api.openai.com/v1/chat/completions")
        #expect(request.value(forHTTPHeaderField: "authorization") == "Bearer synthetic-key")
        let body = request.jsonBody
        #expect(body["model"] as? String == "gpt-6-luna")
        #expect(body["max_completion_tokens"] as? Int == 321)
        #expect(body["max_tokens"] == nil)
        #expect(body["reasoning_effort"] as? String == "low")
        #expect(!provider.capabilities.isLocal)
    }

    @Test func exhaustedCreditIsAnErrorNotARateLimit() async throws {
        let (session, _) = StubURLProtocol.session { _ in
            .init(status: 429, body: Data(#"{"error":{"message":"You have no credits remaining.","type":"insufficient_quota","code":"credit_balance_exhausted"}}"#.utf8))
        }
        let provider = OpenAICompatibleProvider(configuration: .openAI(), session: session, apiKey: { "synthetic-key" })
        await #expect(throws: ModelError.http(status: 429, message: "You have no credits remaining.")) {
            try await provider.complete(ModelRequest(tier: .fast, system: nil, messages: [ChatMessage(.user, "hi")]))
        }
    }

    @Test func localProvidersKeepMaxTokensAndNoEffort() throws {
        let provider = OpenAICompatibleProvider(configuration: .ollama(model: "llama"))
        let body = try provider.chatBody(ModelRequest(tier: .smart, system: nil, messages: [], maxTokens: 50), stream: true)
        #expect(body["max_tokens"] as? Int == 50)
        #expect(body["reasoning_effort"] == nil)
        #expect(body["stream_options"] == nil)
    }

    @Test func streamsUntilDone() async throws {
        let sse = """
        data: {"model":"llama","choices":[{"delta":{"content":"a"}}]}

        data: {"model":"llama","choices":[{"delta":{"content":"b"},"finish_reason":"stop"}]}

        data: [DONE]

        """
        let (session, _) = StubURLProtocol.session { _ in .init(headers: ["content-type": "text/event-stream"], body: Data(sse.utf8)) }
        let provider = OpenAICompatibleProvider(configuration: .lmStudio(model: "llama"), session: session)
        var text = ""
        for try await event in provider.stream(ModelRequest(tier: .smart, messages: [ChatMessage(.user, "x")])) {
            if case .completed(let r) = event { text = r.text; #expect(r.stopReason == .endTurn) }
        }
        #expect(text == "ab")
    }

    @Test func embedsInIndexOrder() async throws {
        let (session, _) = StubURLProtocol.session { _ in
            .init(body: Data(#"{"data":[{"index":1,"embedding":[0.5,0.5]},{"index":0,"embedding":[1,0]}]}"#.utf8))
        }
        let provider = OpenAICompatibleProvider(configuration: .ollama(model: "llama"), session: session)
        let vectors = try await provider.embed(["a", "b"])
        #expect(vectors == [[1, 0], [0.5, 0.5]])
    }
}

@Suite struct PromptTemplateTests {
    @Test func fillsSlotsAndCarriesSchema() {
        let template = PromptTemplate(name: "triage", version: 1, tier: .fast, system: "S", user: "From {{author}}: {{body}}",
                                      outputSchema: Data("{}".utf8))
        let request = template.request(["author": "Alex", "body": "Hi"])
        #expect(request.messages.first?.text == "From Alex: Hi")
        #expect(request.tier == .fast)
        #expect(request.format == .jsonSchema(Data("{}".utf8)))
        #expect(template.tag == "triage@1")
    }
}
