// The to-do proposal for "Add to Todoist / Things" (docs/task-apps.md). It only returns a title, an optional due day
// and a note for the preview: nothing here can create a task. Creating one is the reader's explicit click or ⌘↩ on the
// preview. It runs on the "Summaries and drafts" route only (a local server, Apple on-device, or a hosted model the
// reader consented to; `ConfiguredModel` cannot be built otherwise), and a failed call never moves to another model.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

/// What one proposal call gave. The preview falls back to the item's title for anything but `.proposal`.
public enum TaskProposalResult: Sendable, Equatable {
    case proposal(TaskProposal)
    /// No model is set up for summaries and drafts, or it has no key.
    case unavailable
    /// The model declined.
    case refused
    /// The call failed or the answer could not be read; fixed text for the preview's note line.
    case failed(String)
}

public struct TaskProposalEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?
    let calendar: Calendar

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, calendar: Calendar = .current, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
        self.calendar = calendar
    }

    func request(for item: TaskSourceItem, today: TaskDay) -> ModelRequest {
        let fence = UntrustedFence(name: "ITEM")
        return ModelRequest(tier: .fast, model: model.route.model, system: TaskPrompt.system(fence),
                     messages: [ChatMessage(.user, TaskPrompt.user(item, today: today, calendar: calendar, fence: fence))],
                     maxTokens: model.route.isLocal ? 300 : 1200, format: .jsonSchema(Data(TaskPrompt.schemaJSON.utf8)))
    }

    /// One proposal, never throwing: each outcome is shown differently.
    public func propose(_ item: TaskSourceItem, today: TaskDay) async -> TaskProposalResult {
        let response: ModelResponse
        do {
            response = try await model.complete(request(for: item, today: today), purpose: .task, ledger: ledger)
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
        guard let p = TaskPrompt.parse(response.text, item: item, today: today) else { return .failed("The model's answer could not be read") }
        return .proposal(p)
    }
}
