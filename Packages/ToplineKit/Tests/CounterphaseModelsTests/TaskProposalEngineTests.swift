// The task proposal on a fake local model: the request (schema, plain style, today), the answer read into a title and
// due day, usage recorded under "task", and each failure kept distinct. No network.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineCore
@testable import CounterphaseModels

private struct TaskFakeProvider: ModelProvider {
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

@Suite struct TaskProposalEngineTests {
    let today = TaskDay(year: 2026, month: 12, day: 2)!
    let item = TaskSourceItem(kind: "mail", title: "Boiler service", from: "Heating Co", date: Date(timeIntervalSince1970: 1_796_000_000),
                              text: "Your annual service is due. Please book a slot by Friday 4 December.")

    func engine(_ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse, db: DatabaseQueue? = nil) throws -> TaskProposalEngine {
        let model = try ConfiguredModel(route: .llamaCpp(model: "qwen-test", port: 18085), provider: TaskFakeProvider(reply: reply), consent: nil)
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return TaskProposalEngine(model: model, database: db, calendar: c)
    }

    @Test func proposesAndRecordsUsage() async throws {
        let db = try CounterphaseSchema.open()
        let e = try engine({ request in
            #expect(request.system?.contains(PlainStyle.rules) == true)
            #expect(request.messages.first?.text.contains("(2026-12-02)") == true)
            if case .jsonSchema(let schema) = request.format { #expect(String(decoding: schema, as: UTF8.self) == TaskPrompt.schemaJSON) }
            else { Issue.record("expected a JSON schema") }
            return ModelResponse(text: #"{"title":"Book the boiler service","due":"2026-12-04","note":"Annual service"}"#, stopReason: .endTurn,
                                 usage: TokenUsage(inputTokens: 300, outputTokens: 20), model: "qwen-test")
        }, db: db)
        let result = await e.propose(item, today: today)
        #expect(result == .proposal(TaskProposal(title: "Book the boiler service", due: TaskDay(iso: "2026-12-04"), note: "Annual service")))
        let purposes = try await db.read { try String.fetchAll($0, sql: "SELECT purpose FROM usage") }
        #expect(purposes == ["task"])
    }

    @Test func outcomesStayDistinct() async throws {
        #expect(await (try engine({ _ in ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(), model: "m") })).propose(item, today: today) == .refused)
        #expect(await (try engine({ _ in throw ModelError.refused(category: nil) })).propose(item, today: today) == .refused)
        #expect(await (try engine({ _ in throw ModelError.missingAPIKey })).propose(item, today: today) == .unavailable)
        #expect(await (try engine({ _ in throw ModelError.transport("down") })).propose(item, today: today) == .failed("The model could not be reached"))
        #expect(await (try engine({ _ in ModelResponse(text: "Book it", stopReason: .endTurn, usage: TokenUsage(), model: "m") })).propose(item, today: today)
                == .failed("The model's answer could not be read"))
    }
}
