// Never show a non-summary (8 December 2026): an answer that only says the email has no text is not stored or shown,
// the same text is not sent again, new text is tried once more, and a stored one reads as missing. Synthetic mail only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseModels

/// Answers each call with the next text in turn (the last one repeats), counting calls.
private final class Scripted: ModelProvider, @unchecked Sendable {
    let id: ProviderID = "scripted"
    let displayName = "Scripted"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    private let lock = NSLock()
    private var answers: [String]
    private(set) var calls = 0
    init(_ answers: [String]) { self.answers = answers }

    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        let text: String = lock.withLock {
            calls += 1
            return answers.count > 1 ? answers.removeFirst() : answers[0]
        }
        return ModelResponse(text: text, stopReason: .endTurn, usage: TokenUsage(inputTokens: 100, outputTokens: 20), model: "")
    }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("scripted")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
    var count: Int { lock.withLock { calls } }
}

private func json(_ gist: String) -> String {
    #"{"who":"a writer","sender_type":"writer","gist":"\#(gist)","topic":"","ask":"none","ask_text":"","content_location":"in_mail","link_index":-1,"deadline":"","relevance":"none","topics":[],"commercial":false}"#
}

private func database() throws -> DatabaseQueue {
    let db = try CounterphaseSchema.open()
    try db.write { try $0.execute(sql: "INSERT INTO message(id, mid, account, ts) VALUES (7, 'm7', 'test', 0)") }
    return db
}

private func input(_ text: String) -> SummaryInput {
    SummaryInput(messageID: 7, fromName: "Example Letters", fromAddr: "letters@example.com", subject: "The same trap",
                 ts: 1_796_117_400, text: text)
}

@Suite struct NonSummaryEngineTests {
    @Test func aNoTextAnswerIsRejected_andTriedOnceMoreWhenTheTextArrives() async throws {
        let db = try database()
        let p = Scripted([json("The email contains no text about the same trap."),
                          json("Argues Rome and Paris are drifting into the same trap.")])
        let engine = CounterphaseModels.SummaryEngine(model: try ConfiguredModel(route: .llamaCpp(model: "local-test", port: 18085), provider: p, consent: nil),
                                                      database: db)
        let first = try await engine.summarise(input("View in browser"), priority: .opened)
        #expect(first == nil, "a non-summary is never returned")
        #expect(try SummaryStore(db).all(model: nil).isEmpty, "nor stored")
        #expect(await engine.rejections == 1)
        let calls = p.count

        // The same text again: no new call.
        #expect(try await engine.summarise(input("View in browser"), priority: .opened) == nil)
        #expect(p.count == calls)

        // The body arrived: tried once more, and the real summary is kept.
        let text = "Rome and Paris are drifting into the same trap, the writer argues, as both governments court the far right."
        let second = try await engine.summarise(input(text), priority: .opened)
        #expect(second?.gist == "Argues Rome and Paris are drifting into the same trap.")
        #expect(try SummaryStore(db).summary(messageID: 7) != nil)
    }

    @Test func aStoredNonSummaryReadsAsMissing() throws {
        let db = try database()
        let store = SummaryStore(db)
        let bad = MailSummary(summary: "The email contains no text about the same trap.", schema: 3)
        try store.save(bad, messageID: 7, model: "local-test", ms: 1)
        #expect(try store.summary(messageID: 7, model: "local-test") == nil)
        #expect(try store.all(model: "local-test").isEmpty)
        #expect(try store.done(model: "local-test").isEmpty, "asked again on its next view")
        let good = MailSummary(summary: "Argues Rome and Paris are drifting into the same trap.", schema: 3)
        try store.save(good, messageID: 7, model: "local-test", ms: 1)
        #expect(try store.done(model: "local-test") == [7])
        #expect(try store.summary(messageID: 7, model: "local-test")?.gist == good.gist)
    }
}
