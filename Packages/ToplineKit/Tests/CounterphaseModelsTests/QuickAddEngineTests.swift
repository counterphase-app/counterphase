// Quick add on a fake local model: the request (schema, plain style, today and the time zone, the short answer budget),
// the answer read into an intent, usage recorded as a task, and each failure kept apart. No network, no real model.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineCore
@testable import CounterphaseModels

private struct QuickAddFakeProvider: ModelProvider {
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

@Suite struct QuickAddEngineTests {
    let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }()
    var now: Date { calendar.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 10))! }

    func engine(_ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse, db: DatabaseQueue? = nil) throws -> QuickAddEngine {
        let model = try ConfiguredModel(route: .llamaCpp(model: "qwen-test", port: 18085), provider: QuickAddFakeProvider(reply: reply), consent: nil)
        return QuickAddEngine(model: model, database: db)
    }

    @Test func requestAndAnswer() async throws {
        let db = try CounterphaseSchema.open()
        let e = try engine({ request in
            #expect(request.system?.contains(PlainStyle.rules) == true)
            let user = request.messages.first?.text ?? ""
            #expect(user.contains("time zone Europe/London"))
            #expect(user.contains("Friday 4 December = 2026-12-04"))
            #expect(user.contains("Request: \"remind me to call mum on Friday\""))
            #expect(request.maxTokens == 200)
            if case .jsonSchema(let schema) = request.format { #expect(String(decoding: schema, as: UTF8.self) == QuickAddPrompt.schemaJSON) }
            else { Issue.record("expected a JSON schema") }
            return ModelResponse(text: #"{"kind":"reminder","title":"Call mum","date":"2026-12-04","time":"","moment":"","minutes":0,"place":"","people":["mum"],"allDay":false}"#,
                                 stopReason: .endTurn, usage: TokenUsage(inputTokens: 600, outputTokens: 40), model: "qwen-test")
        }, db: db)
        let r = await e.interpret("remind me to call mum on Friday", now: now, calendar: calendar)
        guard case .intent(let i) = r else { Issue.record("expected an intent, got \(r)"); return }
        #expect(i.kind == .reminder && i.title == "Call mum" && i.day == TaskDay(year: 2026, month: 12, day: 4))
        let purpose = try await db.read { try String.fetchOne($0, sql: "SELECT purpose FROM usage") }
        #expect(purpose == UsagePurpose.task.rawValue)
    }

    @Test func failuresStayApart() async throws {
        let failing = try engine({ _ in throw ModelError.unsupported("down") })
        #expect(await failing.interpret("x on Friday", now: now, calendar: calendar) == .unavailable)
        let refusing = try engine({ _ in ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(inputTokens: 1, outputTokens: 0), model: "x") })
        #expect(await refusing.interpret("x", now: now, calendar: calendar) == .refused)
        let chatty = try engine({ _ in ModelResponse(text: "Done! Added it.", stopReason: .endTurn, usage: TokenUsage(inputTokens: 1, outputTokens: 4), model: "x") })
        #expect(await chatty.interpret("x", now: now, calendar: calendar) == .failed("The model's answer could not be read"))
    }
}
