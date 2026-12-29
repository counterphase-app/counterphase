// Quick add in Upcoming: one short request read into a reminder or an event (CounterphaseCore/QuickAdd.swift). It only
// returns what the request says; nothing here adds anything. It runs on the "Summaries and drafts" route (the built-in
// model on this Mac by default, inside MLXGate; a hosted model only with the reader's consent), and a failed call never
// moves to another model. Only the typed request goes to the model: never mail, never knowledge.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public enum QuickAddInterpretation: Sendable, Equatable {
    case intent(QuickAddIntent)
    /// No model is set up for summaries and drafts, or it has no key.
    case unavailable
    case refused
    /// The call failed or the answer could not be read.
    case failed(String)
}

public struct QuickAddEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    func request(_ text: String, now: Date, calendar: Calendar) -> ModelRequest {
        ModelRequest(tier: .fast, model: model.route.model, system: QuickAddPrompt.system,
                     messages: [ChatMessage(.user, QuickAddPrompt.user(text, now: now, calendar: calendar))],
                     maxTokens: model.route.isLocal ? 200 : 800, format: .jsonSchema(Data(QuickAddPrompt.schemaJSON.utf8)))
    }

    /// One reading, never throwing.
    public func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation {
        let response: ModelResponse
        do {
            response = try await MLXGate.$currentPriority.withValue(.interactive) {
                try await model.complete(request(text, now: now, calendar: calendar), purpose: .task, ledger: ledger)
            }
        } catch ModelError.refused {
            return .refused
        } catch ModelError.missingAPIKey {
            return .unavailable
        } catch ModelError.unsupported {
            return .unavailable
        } catch ModelError.rateLimited {
            return .failed("The model is busy")
        } catch {
            return .failed("The model could not be reached")
        }
        if response.stopReason == .refusal { return .refused }
        guard let intent = QuickAddPrompt.parse(response.text, request: text, today: TaskDay(now, calendar: calendar)) else {
            return .failed("The model's answer could not be read")
        }
        return .intent(intent)
    }
}
