// The shared Ask model call (5 December 2026), on the "Summaries and drafts" route (the assistant model the reader
// set up and consented to, on this Mac or remote): powers Mail ("Ask about your mail"), Agenda ("Ask about your
// agenda"), the Brief ("Ask anything"), and the Feed's `FeedAskEngine` streaming helper. Prompts and parsing are in
// CounterphaseCore (Ask/AskCore.swift); item text is fenced as untrusted there. Usage is recorded as for every call.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct AskEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// One turn: the question and the bounded items (with budgeted content passages) travel in one user message (the items fenced).
    public func request(_ turn: AskRequest) -> ModelRequest {
        let budget = AskBudget.forRoute(isLocal: model.route.isLocal)
        let fence = AskFence.make(turn.scope.fenceName)
        return ModelRequest(tier: .smart, model: model.route.model, system: turn.scope.system(fence: fence),
                            messages: [ChatMessage(.user, AskPrompt.user(turn, budget: budget, fence: fence))],
                            maxTokens: model.route.isLocal ? 500 : 1500)
    }

    /// The answer so far, growing as it arrives (one value when the provider does not stream).
    public func answer(_ turn: AskRequest) -> AsyncThrowingStream<String, any Error> {
        Self.stream(request(turn), model: model, ledger: ledger)
    }

    /// Shared streaming/completion runner used by both `AskEngine` and `FeedAskEngine`.
    public static func stream(_ request: ModelRequest, model: ConfiguredModel, ledger: UsageLedger?) -> AsyncThrowingStream<String, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                await MLXGate.$currentPriority.withValue(.interactive) {
                    do {
                        if model.provider.capabilities.streaming {
                            var text = ""
                            var finished = false
                            // With backups, the chain names the model that answered, for the usage row.
                            let answering = AnsweringRoute()
                            try await AnsweringRoute.$current.withValue(answering) {
                                for try await event in model.provider.stream(request) {
                                    switch event {
                                    case .textDelta(let d):
                                        text += d
                                        continuation.yield(text)
                                    case .completed(let response):
                                        ledger?.record(route: answering.route ?? model.route, request: request, response: response, purpose: .other)
                                        if response.stopReason == .refusal { throw ModelError.refused(category: nil) }
                                        if !response.text.isEmpty && response.text != text { continuation.yield(response.text) }
                                        finished = true
                                    }
                                }
                            }
                            if !finished && text.isEmpty { throw ModelError.decoding("empty answer") }
                        } else {
                            let response = try await model.complete(request, purpose: .other, ledger: ledger)
                            if response.stopReason == .refusal { throw ModelError.refused(category: nil) }
                            continuation.yield(response.text)
                        }
                        continuation.finish()
                    } catch {
                        continuation.finish(throwing: error)
                    }
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// A failed answer in the reader's words.
    public static func describe(_ error: any Error) -> String {
        switch error {
        case ModelError.missingAPIKey: return "The assistant model has no API key. Add it in Settings → AI & Usage."
        case ModelError.rateLimited: return "The model is busy. Try again in a moment."
        case ModelError.refused: return "The model declined to answer that."
        case is ModelRouteError: return "Ask needs an assistant model. Choose one in Settings → AI & Usage."
        default: return "The model could not be reached. Try again in a moment."
        }
    }
}
