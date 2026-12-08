// Two guards on what an email agent sends (Marc's screenshot, 7 December 2026). Muse echoed the set-up mail's format
// example ("Approve the draft to Sam") as a real needs_me update, then sent "Correction: no draft to Sam pending… please
// ignore or clear it". The echo stayed under "Asked earlier" with no way to clear it, and the correction cleared
// nothing.
//   example     the set-up's format example is marked (event_id "example") and never shown; the old example's words
//               are recognised too, for agents set up before.
//   correction  an update that says an earlier one was not real (correction, ignore, disregard, sent by mistake…)
//               withdraws the agent's open request it names: by its event id, or by sharing most of that request's
//               words. Only that agent's own open requests; nothing else is touched. A withdrawal that leaves nothing
//               for the owner to do arrives as a quiet update, not Needs you.
// Pure; the intake (AgentMailUpdates.swift) applies it.

import Foundation
import CounterphaseAgentKit
import CounterphaseMail

/// What an agent wrote in an update mail, without the quoted mail it answers or its signature (QuoteStripper: "On …
/// wrote:", ">" lines, Outlook's header block, Gmail's quote in the HTML part once made text). Muse's normal Gmail reply
/// quoted the owner's message under the update's JSON line (7 December 2026); a reply like that is read like a clean one.
public enum AgentMailBody {
    public static func own(_ text: String) -> String {
        let body = QuoteStripper.split(text).body
        return body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? text : body
    }

    /// The first valid update above the quote. Below it, only one carrying its own event id is taken (a quoted earlier
    /// update has one, so it is recognised as already seen and never shown twice).
    public static func unsignedEvent(own: String, full: String) -> AgentMailEvent? {
        if let e = AgentMailTransport.unsignedEvent(in: own) { return e }
        guard own != full, let e = AgentMailTransport.unsignedEvent(in: full), e.eventID != nil else { return nil }
        return e
    }

    /// A plain-text reply from an agent (no JSON): used when the mail answers one of the owner's own messages.
    public static func plainEvent(from own: String) -> AgentMailEvent? {
        var cleaned = own.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.contains("<"), cleaned.range(of: #"</?[a-zA-Z][^>]*>"#, options: .regularExpression) != nil {
            cleaned = AgentMailTransport.loosened(cleaned).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !cleaned.isEmpty else { return nil }
        let summary = String(String.UnicodeScalarView(cleaned.unicodeScalars.prefix(AgentEnvelopeLimits.body)))
        return AgentMailEvent(schemaVersion: nil, status: .done, summary: summary)
    }
}

public enum AgentSetupExample {
    /// The event id the set-up text's example carries: never a real update.
    public static let eventID = "example"
    /// Summaries of examples in earlier set-up texts, lower case.
    static let legacy: Set<String> = ["approve the draft to sam"]

    /// The set-up's example, sent back as if it were an update.
    public static func isEcho(_ e: AgentMailEvent) -> Bool {
        if e.eventID?.trimmingCharacters(in: .whitespaces).lowercased() == eventID { return true }
        let words = normalise(e.summary)
        if legacy.contains(words) || legacy.contains(normalise(e.title ?? "")) { return true }
        // The placeholder itself ("<what you need from me>"), copied as it was.
        let s = e.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        return s.hasPrefix("<") && s.hasSuffix(">")
    }

    /// An open request whose words are an earlier set-up's example.
    static func isLegacyEcho(_ text: String) -> Bool { legacy.contains(normalise(text)) }

    static func normalise(_ s: String) -> String {
        s.lowercased().trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
    }
}

public enum AgentMailCorrection {
    /// Words that say an earlier update was not real or is not needed any more.
    static let cues = ["correction", "please ignore", "ignore it", "ignore that", "ignore this", "ignore my", "ignore the",
                       "ignore or clear", "disregard", "retract", "withdraw", "not real", "wasn't real", "was not real",
                       "by mistake", "in error", "was an example", "was only an example", "just an example",
                       "nothing pending", "no longer needed", "no longer need", "please clear"]

    /// Whether this update retracts an earlier one.
    public static func isCorrection(title: String?, summary: String) -> Bool {
        let text = ((title ?? "") + " " + summary).lowercased().replacingOccurrences(of: "’", with: "'")
        if cues.contains(where: text.contains) { return true }
        // "no draft to Sam pending", "no approval pending"
        return text.range(of: #"\bno\b[^.]{0,60}\bpending\b"#, options: .regularExpression) != nil
    }

    /// Whether `correction` names the open request (its event id, or most of its words: at least two, and at least half).
    public static func names(_ correction: String, request id: String?, words requestText: String) -> Bool {
        let lower = correction.lowercased()
        if let id, id.count >= 6, lower.contains(id.lowercased()) { return true }
        let wanted = contentWords(requestText)
        guard !wanted.isEmpty else { return false }
        let shared = wanted.intersection(contentWords(correction))
        return shared.count >= 2 && shared.count * 2 >= wanted.count
    }

    static let stop: Set<String> = ["the", "and", "for", "you", "your", "this", "that", "with", "from", "please", "need", "needs",
                                    "have", "has", "was", "were", "are", "not", "any", "about", "into", "there", "here", "it's",
                                    "correction", "ignore", "clear", "pending", "update", "earlier", "real", "example"]

    static func contentWords(_ s: String) -> Set<String> {
        let parts = s.lowercased().split { !($0.isLetter || $0.isNumber || $0 == "'") }
        return Set(parts.map(String.init).filter { $0.count >= 3 && !stop.contains($0) })
    }

    /// Removes the agent's open requests this correction names; returns their row ids.
    static func withdraw(from book: inout PushStatusBook, agent: String, except id: String, title: String?, summary: String) -> [String] {
        guard isCorrection(title: title, summary: summary) else { return [] }
        let text = (title ?? "") + " " + summary
        let named = book.rows.filter { _, row in
            row.owner == agent && row.state == .needsYou && row.request != id
                && names(text, request: row.request, words: row.line + " " + (row.askText ?? row.question ?? ""))
        }.map(\.key)
        for k in named { book.rows[k] = nil }
        return named.sorted()
    }
}
