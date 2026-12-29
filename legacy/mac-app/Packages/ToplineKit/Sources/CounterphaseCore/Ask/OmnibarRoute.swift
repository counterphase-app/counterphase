// The Omnibar's model-first lane rule (9 December 2026; docs/proposals/2026-12-09-model-first-omnibar-router-fable.md §3).
// Pure: no model, no store, well under a millisecond.
//
// Rules may accept; only the model may decline. This file recognises the one shape a short pattern reads reliably —
// plain questions, operator searches, empty input, and short keyword lookups — and sends everything else to the
// single structured router call (`OmnibarActionParseEngine`), which decides `do`, `ask` or `unsupported`.

import Foundation

public enum OmnibarRoute {
    /// Whether typed words go straight to Ask or through the single structured router call first.
    public enum Lane: String, Equatable, Sendable, Hashable {
        case askDirectly = "ask_directly"
        case modelFirst = "model_first"
    }

    /// Hosted routes require two words ("archive this" goes to the router; one-word lookups stay in Ask).
    public static let minWordsHosted = 2
    /// On-device routes require three words to avoid slow two-word keyword lookups ("lisbon flight").
    public static let minWordsLocal = 3

    private static let politeLead = #"^(?:(?:please|pls|kindly|can\s+you|could\s+you|would\s+you|will\s+you|i\s+need\s+to|i\s+want\s+to)\s+)+"#
    private static let questionLead = #"^(?:(?:what|who|when|where|why|how)(?:['’]?s)?|whom|whose|which|is|are|was|were|do|does|did|can|could|should|would|will|have|has|any|summari[sz]e|explain|tell\s+me|show\s+me|find\s+me|compare)\b"#

    /// Decides whether `text` goes straight to Ask (`.askDirectly`) or to the structured router (`.modelFirst`).
    ///
    /// - Parameters:
    ///   - text: The words submitted in the Omnibar.
    ///   - local: True when the assistant model runs on this Mac (applies the 3-word floor).
    ///   - appleOnDevice: True when the assistant route is Apple Intelligence (uses local readers only until Slice 3
    ///     adds a guided `@Generable` shape).
    public static func lane(_ text: String, local: Bool = false, appleOnDevice: Bool = false) -> Lane {
        guard !appleOnDevice else { return .askDirectly }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !Omnibar.isOperatorSearch(trimmed) else { return .askDirectly }

        let wordCount = trimmed.split(whereSeparator: \.isWhitespace).count
        let floor = local ? minWordsLocal : minWordsHosted
        guard wordCount >= floor else { return .askDirectly }

        var body = trimmed
        var strippedPolite = false
        if let range = body.range(of: politeLead, options: [.regularExpression, .caseInsensitive]) {
            strippedPolite = true
            body = String(body[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
            while body.hasSuffix("?") {
                body = String(body.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        guard !body.isEmpty else { return .askDirectly }

        if !strippedPolite, body.hasSuffix("?") { return .askDirectly }
        if body.range(of: questionLead, options: [.regularExpression, .caseInsensitive]) != nil {
            return .askDirectly
        }
        return .modelFirst
    }
}
