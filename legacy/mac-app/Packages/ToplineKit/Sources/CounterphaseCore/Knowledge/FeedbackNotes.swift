// Words that did not become a rule are kept (7 December 2026, learning-system proposal §3.1, slice 2): a model that
// failed or was missing, a reading nobody confirmed, or a bar that closed while it was reading. The words are saved as
// an ordinary fact record (no new format or table), marked by its example's key, listed under "Notes I couldn't use
// yet" on What Counterphase learnt, and can be deleted there. Nothing reads them into a prompt.

import Foundation

public enum FeedbackNote {
    /// The example key's prefix that marks a kept note: "note:brief:event:e1:1764…".
    public static let prefix = "note:"

    /// A kept note about an item (`item`: its rule key, or the bar's anchor).
    public static func make(_ words: String, destination: RuleDestination, item: String, title: String, now: Timestamp) -> KnowledgeRecord {
        let text = String(words.trimmingCharacters(in: .whitespacesAndNewlines).prefix(600))
        return KnowledgeRecord(id: KnowledgeRecord.newID(.fact), kind: .fact, says: text, origin: .told, created: now,
                               examples: [KnowledgeExample(mid: prefix + destination.rawValue + ":" + item,
                                                           subject: String(title.prefix(200)), ts: now)])
    }

    public static func isNote(_ r: KnowledgeRecord) -> Bool {
        r.kind == .fact && r.examples.first?.mid.hasPrefix(prefix) == true
    }

    /// The area it was written in.
    public static func destination(_ r: KnowledgeRecord) -> RuleDestination? {
        guard isNote(r), let mid = r.examples.first?.mid else { return nil }
        return RuleDestination(rawValue: String(mid.dropFirst(prefix.count).prefix { $0 != ":" }))
    }

    /// "On ‘Junior judo’ in the Brief, 7 Dec".
    public static func line(_ r: KnowledgeRecord) -> String {
        let title = r.examples.first?.subject ?? ""
        let place = destination(r).map { $0 == .brief ? "the Brief" : $0.title } ?? ""
        var parts: [String] = []
        if !title.isEmpty { parts.append("On ‘" + String(title.prefix(60)) + "’") }
        if !place.isEmpty { parts.append((parts.isEmpty ? "In " : "in ") + place) }
        return (parts.joined(separator: " ") + (parts.isEmpty ? "" : ", ") + RuleCopy.day(r.created))
    }
}

/// How a written comment ended on the feedback bar. There is no fourth result: nothing ends silently.
public enum WordsHeard: Sendable, Hashable {
    /// Read and applied at once, with Undo; the sentence is written by code from the saved rule.
    case understood(String)
    /// The reading was not sure: chips to pick from, nothing applied yet.
    case unsure
    /// Not read as a rule (no model, a failure, or the bar closed): the words are kept as a note.
    case kept
}
