// The call that proposes actions under an Ask answer (7 December 2026), on the same "Summaries and drafts" route the
// answer used. It sees the question, the answer and only the cited items (fenced as untrusted, with a per-request
// nonce); it has no tools and returns JSON text, which CounterphaseCore (Ask/AskActions.swift) reads as data and
// checks before anything becomes a button. A failed, refused or unreadable reply gives no actions and no error: the
// answer is already on screen. Usage is recorded as for every call.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct AskActionEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    public func request(_ r: AskActionRequest) -> ModelRequest {
        let fence = AskFence.make(AskActionPrompt.fenceName)
        let local = model.route.isLocal
        return ModelRequest(tier: .smart, model: model.route.model, system: AskActionPrompt.system(fence: fence),
                            messages: [ChatMessage(.user, AskActionPrompt.user(r, isLocal: local, fence: fence))],
                            maxTokens: local ? 500 : 1_200, format: .jsonSchema(Data(AskActionPrompt.schemaJSON.utf8)))
    }

    /// The model's reply as text, or nil when there is none to read. Never throws.
    public func propose(_ r: AskActionRequest) async -> String? {
        guard !r.cited.isEmpty else { return nil }
        guard let response = try? await MLXGate.$currentPriority.withValue(.interactive, operation: {
            try await model.complete(request(r), purpose: .other, ledger: ledger)
        }), response.stopReason != .refusal else { return nil }
        return response.text
    }

    /// Drafts a new email (subject + body) from a direct Ask compose request. Never throws.
    public func draftEmail(prompt: String, recipientName: String?, ownerName: String?, language: String? = nil, hasSignature: Bool = false) async -> AskEmailDraft? {
        let local = model.route.isLocal
        let req = ModelRequest(tier: .smart, model: model.route.model,
                               system: AskEmailDraftPrompt.system(ownerName: ownerName, language: language, hasSignature: hasSignature),
                               messages: [ChatMessage(.user, AskEmailDraftPrompt.user(prompt: prompt, recipientName: recipientName))],
                               maxTokens: local ? 450 : 900,
                               format: .jsonSchema(Data(AskEmailDraftPrompt.schemaJSON.utf8)))
        guard let response = try? await MLXGate.$currentPriority.withValue(.interactive, operation: {
            try await model.complete(req, purpose: .other, ledger: ledger)
        }), response.stopReason != .refusal else { return nil }
        return AskEmailDraftPrompt.parse(response.text)
    }
}
