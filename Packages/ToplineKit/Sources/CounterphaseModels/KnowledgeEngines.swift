// The knowledge layer's two model calls, on the "Summaries and drafts" route (the assistant model the reader set up and
// consented to). Neither runs on the scrolling or selection path: Tell Counterphase runs when the reader presses
// Return in its box, and the lift check runs in the background after sorting, cached per mail.
//
// The sorting step's own classifiers (GLiNER, the hosted decision APIs, the rules floor) answer fixed questions only,
// so the free "would they want this?" question goes to the assistant model when one is configured. Without it, the
// code match alone decides.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public enum TeachProposalResult: Sendable, Equatable {
    case proposal(TeachDraft)
    /// No assistant model, or it has no key: the chips build the rule.
    case unavailable
    case refused
    case failed(String)
}

public struct TeachProposalEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    func request(_ user: String, fence: UntrustedFence) -> ModelRequest {
        ModelRequest(tier: .fast, model: model.route.model, system: TeachPrompt.system(fence), messages: [ChatMessage(.user, user)],
                     maxTokens: model.route.isLocal ? 400 : 1200, format: .jsonSchema(Data(TeachPrompt.schemaJSON.utf8)))
    }

    /// One proposal from the reader's sentence and the mail's metadata. Never throws.
    public func propose(sentence: String, item: TeachItem, links: [String], scopeChip: TeachDraft.ScopeChoice?, lists: [String])
        async -> TeachProposalResult {
        let fence = UntrustedFence(name: TeachPrompt.fenceName)
        let user = TeachPrompt.user(sentence: sentence, item: item, links: links, scopeChip: scopeChip, lists: lists, fence: fence)
        let response: ModelResponse
        do {
            response = try await model.complete(request(user, fence: fence), purpose: .other, ledger: ledger)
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
        guard let d = TeachPrompt.parse(response.text, scopeChip: scopeChip) else { return .failed("The model's answer could not be read") }
        return .proposal(d)
    }
}

public struct LiftJudgeEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// (show, reason), or nil when the model could not answer (the code match then stands).
    public func judge(_ item: KnownMail, hits: [MentionHit], interests: [KnowledgeRecord], snippet: String) async -> (Bool, String)? {
        let fence = UntrustedFence(name: LiftPrompt.fenceName)
        let request = ModelRequest(tier: .fast, model: model.route.model, system: LiftPrompt.system(fence),
                                   messages: [ChatMessage(.user, LiftPrompt.user(item: item, hits: hits, interests: interests,
                                                                                  snippet: snippet, fence: fence))],
                                   maxTokens: model.route.isLocal ? 120 : 400, format: .jsonSchema(Data(LiftPrompt.schemaJSON.utf8)))
        guard let r = try? await model.complete(request, purpose: .triage, ledger: ledger), r.stopReason != .refusal else { return nil }
        return LiftPrompt.parse(r.text)
    }
}

/// The feedback bar's optional words (RuleParsePrompt): one structured rule over the item's own targets.
public struct RuleParseEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// Never throws: a failure says why in one line, and the clicked rule stands.
    /// `repeatDays`: a repeating event's weekdays (two or more): the model may also say which of them are kept.
    public func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String],
                      repeatDays: [Int] = []) async -> RuleParseResult {
        let fence = UntrustedFence(name: RuleParsePrompt.fenceName)
        let days = repeatDays.count >= 2
        let request = ModelRequest(tier: .fast, model: model.route.model,
                                   system: RuleParsePrompt.system(conditions: destination == .mail, fence: fence, days: days),
                                   messages: [ChatMessage(.user, RuleParsePrompt.user(sentence: sentence, effect: effect, destination: destination,
                                                                                       targets: targets, lists: lists, fence: fence,
                                                                                       repeatDays: days ? repeatDays : []))],
                                   maxTokens: model.route.isLocal ? 300 : 800, format: .jsonSchema(Data(RuleParsePrompt.schema(days: days).utf8)))
        let response: ModelResponse
        do {
            response = try await MLXGate.$currentPriority.withValue(.interactive) {
                try await model.complete(request, purpose: .other, ledger: ledger)
            }
        } catch ModelError.missingAPIKey {
            return .unavailable
        } catch ModelError.unsupported {
            return .unavailable
        } catch {
            return .failed("Couldn't read that. Your rule stands without it.")
        }
        guard response.stopReason != .refusal,
              let p = RuleParsePrompt.parse(response.text, targets: targets, destination: destination) else {
            return .failed("Couldn't read that. Your rule stands without it.")
        }
        return .rule(p)
    }
}
