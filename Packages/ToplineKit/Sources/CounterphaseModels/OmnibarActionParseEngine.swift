// The one call that reads a dump into the Omnibar's action catalog (slice 2, 9 December 2026;
// CounterphaseCore/Ask/OmnibarActionCatalog.swift). It sees the reader's words, the date and the names of their
// calendars and lists (fenced, with a per-request nonce); never mail. It has no tools and returns JSON text, which Core
// checks field by field before anything is shown. A failed or refused call gives nil, never another model: the words
// are then asked as a question. Usage is recorded as for every call.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct OmnibarActionParseEngine: Sendable {
    /// How long the router waits before falling back to local readers and Ask.
    public static let hostedTimeout: Duration = .seconds(6)
    public static let localTimeout: Duration = .seconds(12)

    public let model: ConfiguredModel
    let ledger: UsageLedger?
    let timeout: Duration

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }, timeout: Duration? = nil) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
        self.timeout = timeout ?? (model.route.isLocal ? Self.localTimeout : Self.hostedTimeout)
    }

    public func request(_ r: OmnibarActionRequest) -> ModelRequest {
        let fence = AskFence.make(OmnibarActionPrompt.fenceName)
        let local = model.route.isLocal
        return ModelRequest(tier: .fast, model: model.route.model, system: OmnibarActionPrompt.system(fence: fence),
                            messages: [ChatMessage(.user, OmnibarActionPrompt.user(r, fence: fence, local: local))],
                            maxTokens: local ? OmnibarActionPrompt.maxTokensLocal : OmnibarActionPrompt.maxTokensHosted,
                            format: .jsonSchema(Data(OmnibarActionPrompt.schemaJSON(compact: local).utf8)))
    }

    /// The model's reply as text, or nil on refusal, error or timeout. Never throws, never moves to another model.
    public func propose(_ r: OmnibarActionRequest) async -> String? {
        guard !r.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let req = request(r)
        let m = model, ledger = ledger, limit = timeout
        return await withTaskGroup(of: String?.self) { group in
            group.addTask {
                do {
                    let response = try await MLXGate.$currentPriority.withValue(.interactive, operation: {
                        try await m.complete(req, purpose: .other, ledger: ledger)
                    })
                    return response.stopReason == .refusal ? nil : response.text
                } catch {
                    return nil
                }
            }
            group.addTask {
                try? await Task.sleep(for: limit)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }
}
