// Apple's on-device model through FoundationModels guided generation (as tools/nc/eval/apple_fm.swift), where the
// system has it. A refusal or guardrail stop becomes an abstention, so the rules answer instead. Uncalibrated.

import CounterphaseCore
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

public struct AppleClassifier: Classifier {
    enum Outcome: Sendable { case picks([String: String]), refused(String) }

    public let id = ClassifierID("apple-foundation/v1")
    public let isLocal = true
    let respond: @Sendable (_ instructions: String, _ prompt: String) async throws -> Outcome

    init(respond: @escaping @Sendable (_ instructions: String, _ prompt: String) async throws -> Outcome) {
        self.respond = respond
    }

    /// The system model when this Mac has it ready; nil otherwise (older macOS, Apple Intelligence off, not downloaded).
    public static func systemModel() -> AppleClassifier? {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, iOS 26.0, *) {
            guard case .available = SystemLanguageModel.default.availability else { return nil }
            return AppleClassifier(respond: AppleFoundation.respond)
        }
        #endif
        return nil
    }

    public func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        // The generable schema is QuestionSet v1; other versions are not guessed.
        guard questions.version == "v1", questions == .v1 else {
            return .abstaining(id, questions, revision: "system", reason: "no schema for question set \(questions.version)", latencyMs: 0)
        }
        let (outcome, ms) = try await Elapsed.measure {
            let fence = UntrustedFence(name: "EMAIL")
            return try await respond(ClassifierPrompt.instructions(fence), ClassifierPrompt.message(input, fence: fence))
        }
        switch outcome {
        case .refused(let reason): return .abstaining(id, questions, revision: "system", reason: reason, latencyMs: ms)
        case .picks(let picks): return .oneHot(id, questions, revision: "system", picks: picks, latencyMs: ms)
        }
    }
}

#if canImport(FoundationModels)
@available(macOS 26.0, iOS 26.0, *)
enum AppleFoundation {
    @Generable enum Sender: String {
        case person, school, kids_activity, home, work, public_or_health, shop, writer, app, money, other
    }
    @Generable enum Needs: String { case reply, action, none }
    @Generable enum Category: String { case personal, newsletter, notification, promotion, receipt, delivery, other }
    @Generable enum Commercial: String { case yes, no }

    @Generable struct Decision {
        @Guide(description: "Who wrote this email: person (writing personally), school, kids_activity (children's club or sport), home (landlord, utility, home service), work, public_or_health, shop, writer (newsletter), app (online service), money (bank, insurer, bill, tax), other")
        var sender: Sender
        @Guide(description: "Does the recipient need to reply, or take an action such as pay, book, sign or confirm? 'none' if it is only information or marketing")
        var needs: Needs
        @Guide(description: "What kind of email this is")
        var category: Category
        @Guide(description: "Is it selling or advertising something")
        var commercial: Commercial
    }

    @Sendable static func respond(instructions: String, prompt: String) async throws -> AppleClassifier.Outcome {
        let session = LanguageModelSession(instructions: instructions)
        do {
            let d = try await session.respond(to: prompt, generating: Decision.self).content
            return .picks(["sender": d.sender.rawValue, "needs": d.needs.rawValue, "category": d.category.rawValue,
                           "commercial": d.commercial.rawValue])
        } catch let error as LanguageModelSession.GenerationError {
            switch error {
            case .guardrailViolation: return .refused("guardrail")
            case .refusal: return .refused("refused")
            default: throw error
            }
        }
    }
}
#endif
