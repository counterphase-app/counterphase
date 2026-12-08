// Ask searches mail by meaning, not just by the question's exact words (e.g. matching translated subjects or
// domain names when the user asks in English about a French thread). Before the store is searched beyond the usual
// three weeks, one small call on the "Summaries and drafts" route turns the question (and only the question: no mail
// text) into a few search terms: synonyms, the same words in the languages the owner's mail uses, and the
// organisations, domains and senders the thing is likely to come from or go to. When the call fails the question's
// own words stand.

import Foundation

public enum AskSearchTerms {
    public static let version = "ask-terms-v1"
    /// At most this many terms come back from the model.
    public static let maxTerms = 8

    public static let schemaJSON = #"""
    {"type":"object","properties":{"terms":{"type":"array","items":{"type":"string"}}},"required":["terms"],"additionalProperties":false}
    """#

    /// The system line. `languages` are the languages the owner's mail is written in ("English", "French"…).
    public static func system(languages: [String]) -> String {
        let langs = languages.isEmpty ? "" : " The owner's mail is written in \(languages.joined(separator: ", ")): give the key words in each of those languages too."
        return """
            You turn a question about someone's own email into search terms for a plain text search of their mailbox. \
            Give up to \(maxTerms) short terms (one or two words each, no sentences): the key words, close synonyms, and \
            likely sender or recipient organisations and their email domains (for example a Swiss consulate: \
            "eda.admin.ch", "embassy", "ambassade").\(langs) Leave out generic words such as email, mail, message, sent, \
            reply or about. Answer with JSON only: {"terms": [...]}.
            \(PlainStyle.rules)
            """
    }

    public static func user(question: String) -> String {
        "Question: " + String(question.prefix(400))
    }

    /// The model's terms, cleaned: trimmed, lowercased, 2–60 characters, no generic mail words, no duplicates, at most
    /// `maxTerms`. Nil when nothing usable came back.
    public static func parse(_ text: String) -> [String]? {
        var body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let start = body.firstIndex(of: "{"), let end = body.lastIndex(of: "}"), start < end {
            body = String(body[start...end])
        }
        guard let data = body.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = obj["terms"] as? [Any] else { return nil }
        let terms = clean(raw.compactMap { $0 as? String })
        return terms.isEmpty ? nil : terms
    }

    /// Words that find too much on their own in a mailbox.
    static let generic: Set<String> = [
        "email", "emails", "e-mail", "mail", "mails", "message", "messages", "sent", "send", "sending", "wrote", "write",
        "reply", "replies", "replied", "about", "inbox", "draft", "drafts", "the", "and", "from", "with", "letter",
    ]

    /// Trimmed, lowercased, deduplicated, without generic words and quotes, at most `maxTerms`.
    public static func clean(_ terms: [String], limit: Int = maxTerms) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for t in terms {
            let v = t.replacingOccurrences(of: "\"", with: "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard v.count >= 2, v.count <= 60, !generic.contains(v), v.contains(where: { $0.isLetter || $0.isNumber }),
                  seen.insert(v).inserted else { continue }
            out.append(v)
            if out.count >= limit { break }
        }
        return out
    }

    /// The cache key for a question: lowercased, single spaces.
    public static func key(_ question: String) -> String {
        question.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}

/// What a question is about, for Ask's reach and its not-found line (8 December 2026).
public enum AskMailIntent {
    /// The question is about the owner's own mail: "the email I sent to…", "did the bank write?", "my draft to…".
    public static func isAboutOwnMail(_ q: String) -> Bool {
        q.lowercased().range(
            of: #"\b(e-?mails?|mails?|inbox|messages?|sent|send|wrote|written|write|replied|reply|replies|drafts?|newsletters?|attachments?|letter|cc|bcc|forwarded|subject)\b"#,
            options: .regularExpression) != nil
    }

    /// The question could plausibly be answered by public posts (X via Grok): about X itself, or what people are
    /// saying, the news, a trend. Never a question about the owner's own mail.
    public static func isAboutPublicPosts(_ q: String) -> Bool {
        if GrokXRouting.isXQuestion(q) { return true }
        if isAboutOwnMail(q) { return false }
        return q.lowercased().range(
            of: #"\b(saying|said about|posts?|posted|posting|news|trending|trend|talking about|reactions?|opinions?|rumou?rs?|announce[ds]?|announcement|people think|thread|viral|public)\b"#,
            options: .regularExpression) != nil
    }
}
