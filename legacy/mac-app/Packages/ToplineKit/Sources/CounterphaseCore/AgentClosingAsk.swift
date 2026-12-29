// Does a finished agent turn end by asking the owner something? (owner, 7 December 2026: a closing "Shall I go ahead?"
// two paragraphs above an "Also tell me whether…" line showed as Finished.) The rule (`AgentQuestion.extract`) reads the
// closing block; this is the model's second look, asked once per closing message (cached by its hash), on the on-Mac
// summaries model only. The message is fenced as untrusted data; the answer is a verdict and a quote, and a quote that
// is not in the message is never shown.

import Foundation

/// The model's verdict on a closing message.
public struct AgentAskVerdict: Codable, Sendable, Hashable {
    public var asks: Bool
    /// The asking part, verbatim from the message; nil when the model gave none or gave words not in the message.
    public var quote: String?
    public init(asks: Bool, quote: String? = nil) { self.asks = asks; self.quote = quote }
}

public enum AgentAskPrompt {
    public static let fenceName = "AGENT MESSAGE"
    /// How much of the message's end is sent, in code points.
    public static let maxInput = 2_000

    public static func system(fence: UntrustedFence) -> String {
        """
        You read the last message a coding agent wrote to its owner when it stopped working.
        Decide whether the message ends by asking the owner to decide, approve, answer or choose something before the agent can go on.
        A report that only says what was done, or promises to report back later, does not ask.
        Reply with YES or NO on the first line. After YES, copy the asking part word for word on the next lines (at most 3 sentences, with any numbered options). Nothing else.
        \(fence.rule)
        """
    }

    public static func user(_ message: String, fence: UntrustedFence) -> String {
        fence.wrap(UntrustedText.block(String(String.UnicodeScalarView(message.unicodeScalars.suffix(maxInput))), max: maxInput))
    }

    /// The model's reply as a verdict; nil when it is neither yes nor no. The quote is kept only when it is found in
    /// `message` (spaces and line breaks aside).
    public static func parse(_ reply: String?, message: String) -> AgentAskVerdict? {
        guard let reply else { return nil }
        let lines = reply.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard let first = lines.first else { return nil }
        let word = first.lowercased().trimmingCharacters(in: CharacterSet.letters.inverted)
        let head = word.split(whereSeparator: { !$0.isLetter }).first.map(String.init) ?? word
        guard head == "yes" || head == "no" else { return nil }
        guard head == "yes" else { return AgentAskVerdict(asks: false) }
        // The quote: the rest of the first line after "YES", then the following lines.
        var rest = String(first.drop { $0.isLetter }).trimmingCharacters(in: CharacterSet(charactersIn: " :.-—,"))
        if !lines.dropFirst().isEmpty { rest = ([rest] + lines.dropFirst()).filter { !$0.isEmpty }.joined(separator: "\n") }
        let quote = rest.trimmingCharacters(in: CharacterSet(charactersIn: " \"'“”‘’`*\n"))
        return AgentAskVerdict(asks: true, quote: quote.isEmpty || !contains(message, quote) ? nil : quote)
    }

    /// Whether `quote` is in `message`, comparing words only.
    public static func contains(_ message: String, _ quote: String) -> Bool {
        func words(_ s: String) -> String {
            s.lowercased().split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        }
        let q = words(quote)
        return q.count >= 4 && words(message).contains(q)
    }

    /// A short, stable fingerprint of a message (FNV-1a), for the cache.
    public static func digest(_ message: String) -> String {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for b in message.utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }
        return String(h, radix: 16)
    }
}
