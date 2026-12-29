// Ask's on-device sense of meaning (7 December 2026, build 1106). Natural Language's built-in embeddings run on this
// Mac, free and offline: a word's close neighbours ("consulate" → "embassy") join the question's local related words,
// and a sentence embedding nudges the ranking of mail that already matched a term towards what the question means.
// Neither ever adds mail that matched nothing, and either one missing (no asset for the language) changes nothing.
//
// Measured on an M-series Mac: the word embedding loads in about 3 ms and a neighbour look-up takes about 1.5 ms; the
// sentence embedding loads in under 20 ms and embeds a subject line in about 3 ms, so re-ranking the 40 or so
// candidates Ask reads costs about 0.1 s, off the main actor, next to a model call of a second or more.

import Foundation
import NaturalLanguage

enum AskMeaning {
    /// How close a word's neighbour must be to count (cosine distance; "consulate" → "embassy" is 0.73, "plumber" →
    /// "roofer" 0.81 is left out).
    static let neighbourDistance = 0.78
    /// How many candidates the sentence re-rank reads at most.
    static let rerankCap = 48

    /// Close neighbours of the question's plain words (English only, five letters or more), at most two per word.
    static func neighbours(_ words: [String]) -> [String] {
        let plain = words.filter { $0.count >= 5 && $0.allSatisfy(\.isLetter) }
        guard !plain.isEmpty, let embedding = NLEmbedding.wordEmbedding(for: .english) else { return [] }
        var out: [String] = []
        for w in plain.prefix(4) {
            for (n, d) in embedding.neighbors(for: w, maximumCount: 3) where d < neighbourDistance && n.count >= 4 {
                let v = n.lowercased()
                if !words.contains(v), !out.contains(v), !v.hasPrefix(w), !w.hasPrefix(v) { out.append(v) }
                if out.count >= 8 { return out }
            }
        }
        return out
    }

    /// For each text, how close it is in meaning to `question`, from 0 (unrelated) to 1 (very close); empty when no
    /// sentence embedding exists for the question's language. Runs off the main actor.
    static func closeness(_ question: String, to texts: [(id: String, text: String)]) async -> [String: Double] {
        guard !texts.isEmpty else { return [:] }
        return await Task.detached(priority: .userInitiated) {
            let recognizer = NLLanguageRecognizer()
            recognizer.processString(question)
            let language = recognizer.dominantLanguage ?? .english
            guard let embedding = NLEmbedding.sentenceEmbedding(for: language)
                    ?? (language == .english ? nil : NLEmbedding.sentenceEmbedding(for: .english)),
                  embedding.vector(for: question) != nil else { return [:] }
            var out: [String: Double] = [:]
            for (id, text) in texts.prefix(rerankCap) where !Task.isCancelled {
                let d = embedding.distance(between: question, and: text)
                // Cosine distance: about 0.8 for a close subject line, 1.2 and more for an unrelated one.
                guard d.isFinite else { continue }
                out[id] = max(0, min(1, (1.25 - d) / 0.5))
            }
            return out
        }.value
    }
}
