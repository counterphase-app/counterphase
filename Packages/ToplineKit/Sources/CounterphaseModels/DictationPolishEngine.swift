// "Polish dictated emails with your assistant model" (8 December 2026; Settings → AI & Usage → Voice dictation, off
// by default). After the on-device clean-up, the assistant model fixes punctuation, grammar and obvious mishearings
// in what the owner dictated into a Mail composer, in their own words and language. Counted as Write it out in Usage.
// It never adds content: an answer much longer than the dictation, or one with a link or address that was not said,
// is thrown away and the cleaned dictation is kept.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct DictationPolishEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    static let system = """
        You tidy text someone dictated for an email. Fix punctuation, capitals, grammar and words the speech model \
        clearly misheard. Keep their words, meaning, tone and language; do not translate. Do not add greetings, \
        sign-offs, facts or sentences, and do not shorten it. Use line breaks where they clearly start a new \
        paragraph. Answer with the tidied text only, no quotes and no comments.
        """

    func request(for text: String) -> ModelRequest {
        ModelRequest(tier: .fast, model: model.route.model, system: Self.system, messages: [ChatMessage(.user, text)],
                     maxTokens: min(2_000, max(200, text.count / 2)))
    }

    /// The polished text, or nil when the model could not be reached, refused, or changed too much.
    public func polish(_ text: String) async -> String? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let response: ModelResponse
        do {
            response = try await MLXGate.$currentPriority.withValue(.interactive) {
                try await model.complete(request(for: text), purpose: .writeOut, ledger: ledger)
            }
        } catch {
            return nil
        }
        guard response.stopReason != .refusal, response.stopReason != .maxTokens else { return nil }
        return Self.accepted(response.text, for: text)
    }

    /// The model's answer when it is a fair tidy of `original`: not empty, not much longer or shorter, and with no
    /// link or address the owner did not say.
    static func accepted(_ answer: String, for original: String) -> String? {
        var out = LLMClassifier.stripFences(answer).trimmingCharacters(in: .whitespacesAndNewlines)
        for (open, close) in [("\"", "\""), ("\u{201C}", "\u{201D}")] where out.hasPrefix(open) && out.hasSuffix(close) && out.count > 2 {
            out = String(out.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !out.isEmpty else { return nil }
        let ratio = Double(out.count) / Double(max(1, original.count))
        guard ratio > 0.6, ratio < 1.6 else { return nil }
        guard !OutputURLGuard.containsForeignURLOrAddress(out, allowedIn: [original]) else { return nil }
        return out
    }
}
