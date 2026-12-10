// Cheap checks on a model-written line before it is stored (9 December 2026, Fable's 0.1.2 guardrails,
// docs/proposals/2026-12-09-intelligence-context-fable.md §6). They sit beside `OutputURLGuard`, `NonSummary` and
// `FactCheck`: pure functions, no model. A line that fails is dropped, so code (or nothing) speaks instead.

import Foundation

public enum OutputChecks {
    public enum Failure: String, Sendable, Hashable {
        /// The line describes a person by a stand-in relationship ("a writer you follow") instead of naming them.
        case standIn
        /// The item is the reader's own, and the line names them in the third person.
        case ownerInThirdPerson
    }

    /// Stand-ins for a person that prompts must never teach and outputs must never carry. Relationships are code's to
    /// state, with real names (`PromptLintTests` keeps these out of every prompt template).
    public static let standInPhrases: [String] = [
        "a writer you follow", "a writer you read", "a writer you like", "an author you like", "an author you follow",
        "an account you like", "an account you follow", "someone you follow", "which you follow closely",
        "you follow closely",
    ]

    /// The same stand-ins in any of their shapes: "from a writer you follow closely", "the author you read",
    /// "a blogger whom you like".
    private static let standInPattern = try! NSRegularExpression(
        pattern: #"\b(a|an|the|one)\s+(writer|author|account|blogger|creator|newsletter|columnist|journalist|person|sender)\s+((whom|who|that)\s+)?you\s+(follow|like|read)\b|\b(which|whom|that)\s+you\s+follow\s+closely\b|\bsomeone\s+you\s+(follow|like|read)\b"#,
        options: [.caseInsensitive])

    /// True when `text` carries a stand-in for a person.
    public static func hasStandIn(_ text: String) -> Bool {
        let t = text.replacingOccurrences(of: "\u{00A0}", with: " ")
        return standInPattern.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil
    }

    /// True when the owner's name appears in `text` as whole words (folded for case and accents). With a full name,
    /// the full name; with one name, that word.
    public static func namesOwner(_ text: String, owner: String?) -> Bool {
        let o = OwnContent.tokens(owner ?? "")
        let t = OwnContent.tokens(text)
        guard !o.isEmpty, t.count >= o.count else { return false }
        return (0...(t.count - o.count)).contains { Array(t[$0..<($0 + o.count)]) == o }
    }

    /// The first check `text` fails, or nil. `isOwner`: the item is the reader's own (ReplyWriter.isOwner).
    public static func failure(_ text: String, owner: String? = nil, isOwner: Bool = false) -> Failure? {
        if hasStandIn(text) { return .standIn }
        if isOwner, namesOwner(text, owner: owner) { return .ownerInThirdPerson }
        return nil
    }

    /// `text` when it passes every check, else "" (the field is dropped).
    public static func accepted(_ text: String, owner: String? = nil, isOwner: Bool = false) -> String {
        failure(text, owner: owner, isOwner: isOwner) == nil ? text : ""
    }
}
