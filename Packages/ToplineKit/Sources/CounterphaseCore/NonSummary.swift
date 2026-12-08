// Never show a non-summary (8 December 2026, Marc's screenshot: "The email contains no text about <subject>").
//
// Two guards around mail summaries:
// - `SummaryReadiness`: a mail is summarised only once its body has arrived and has text to read. A body whose text is
//   missing, or far too short for the size of the mail (its text was lost on the way), waits: the row shows its
//   snippet and no gist, and the summary comes once the text is there.
// - `NonSummary`: a model answer that only says the email has no text or content, or that it cannot be summarised, is
//   not a summary. It is never stored or shown, and stored ones are read as missing, so they are made again.
//
// Pure, so both are tested with synthetic text.

import Foundation

public enum NonSummary {
    /// Case-insensitive patterns of a model talking about the email instead of summarising it. Each starts a sentence
    /// about the email itself, so a gist such as "Says the message queue has no backlog" is never caught.
    static let lead = #"(?:^|[.!?]\s+)"#
    static let theEmail = #"(?:(?:the|this|that|your)\s+)?(?:email|e-mail|mail|message|newsletter|it)(?:['’]s)?(?:\s+(?:body|itself))?\s+"#
    static let nothing = #"(?:any\s+|a\s+|the\s+)?(?:(?:readable|actual|real|meaningful|body)\s+)?(?:text|content|body|words|information|details|summary|subject|subject\s+line|headers?|title)\b"#
    static let patterns: [String] = [
        // "The email contains no text about …", "This message has no content", "It contains only a subject"
        lead + theEmail + #"(?:only\s+)?(?:contains|has|includes|provides|offers|holds|shows|gives)\s+(?:no|only)\s+"# + nothing,
        // "The email does not contain any text", "The message doesn't include content"
        lead + theEmail + #"(?:does\s+not|doesn['’]t|did\s+not|didn['’]t)\s+(?:contain|include|have|provide)\s+"# + nothing,
        // "The email is empty", "The message body appears to be blank"
        lead + theEmail + #"(?:is|was|appears\s+to\s+be|seems\s+to\s+be|seems)\s+(?:empty|blank)\b"#,
        // "No text was provided", "No content available", "There is no body", "No summary"
        lead + #"(?:there\s+(?:is|was)\s+)?no\s+(?:text|content|body|message\s+body|summary|readable\s+text)\b"#,
        // "Only the subject line is available"
        lead + #"only\s+(?:the\s+|a\s+)?(?:subject|subject\s+line|header|headers|title)\s+(?:is|was|are)\b"#,
        // "Cannot summarise", "unable to summarize this email", "can't be summarised"
        #"\b(?:can(?:no|['’])?t|cannot|can\s+not|unable\s+to|could\s+not|couldn['’]t|not\s+able\s+to)\s+(?:be\s+)?summari[sz]e"#,
        // "I cannot read the email", "Sorry, I can't access the content"
        #"^(?:i|sorry|unfortunately|apologies)\b[^.!?]{0,40}\b(?:can(?:no|['’])?t|cannot|unable\s+to|could\s+not|couldn['’]t)\s+(?:read|access|see|open|find|determine|provide)\b"#,
        // "Not enough text to summarise", "insufficient content in the email"
        #"\b(?:not\s+enough|insufficient)\s+(?:text|content|information)\s+(?:to\s+summari[sz]e|in\s+the\s+(?:email|message))"#,
    ]

    /// One alternation of every pattern: a stored summary is checked on every Mail reload.
    static let regex = try? NSRegularExpression(pattern: patterns.map { "(?:" + $0 + ")" }.joined(separator: "|"),
                                                options: [.caseInsensitive])
    /// Words every pattern needs one of; text without any is not tested further.
    static let cues = ["no ", "only", "empty", "blank", "summar", "not ", "n't", "n’t", "cannot", "unable", "enough", "insufficient"]

    /// True when `text` only says there is nothing to summarise.
    public static func matches(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let regex else { return false }
        let lower = t.lowercased()
        guard cues.contains(where: { lower.contains($0) }) else { return false }
        return regex.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil
    }
}

public enum SummaryReadiness {
    /// Fewer visible characters than this is "too short" for a mail whose body is big.
    public static let minimumText = 40
    /// A body this many bytes or more (headers and markup included) with less text than `minimumText` lost its text.
    public static let bigBody = 12_000

    /// Whether a mail may be summarised now. `bodyStored`: its body arrived; `text`: the readable body text (not the
    /// snippet); `rawBytes`: the stored body's size. A short note ("Thursday works.") in a small mail is ready.
    /// A mail with attachments and no text is ready: its subject and file names are something to say.
    public static func ready(bodyStored: Bool, text: String, rawBytes: Int, hasAttachments: Bool = false) -> Bool {
        guard bodyStored else { return false }
        let visible = text.split(whereSeparator: \.isWhitespace).joined(separator: " ").count
        if visible == 0 { return hasAttachments }
        if visible < minimumText && rawBytes >= bigBody { return false }
        return true
    }
}
