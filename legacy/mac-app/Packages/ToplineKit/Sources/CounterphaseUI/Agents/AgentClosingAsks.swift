// Closing questions (owner, 7 December 2026): a finished turn whose last message asks the owner to decide something.
// Two looks:
//   the rule   AgentQuestion.extract reads the closing block; a match is a guess: New, labelled "Asks you" (decision 8);
//   the model  the on-Mac summaries model reads the same message once (cached by row and message hash); a yes makes the
//              row Needs you, so it reaches the Brief and the sidebar count. A no leaves the rule's guess as it was.
// No model (AI off, hosted only, MLX busy): the rule alone, as before. The message is the agent's words: fenced as
// untrusted data in the prompt, and the quote shown is checked against the message.

import Foundation
import CounterphaseAgentKit
import CounterphaseCore

/// The model's verdict on one closing message.
public struct AgentAskEntry: Codable, Sendable, Hashable {
    /// `AgentAskPrompt.digest` of the message read.
    public var digest: String
    /// Nil: no model answered; asked again after `AgentAskPlan.retry`.
    public var verdict: AgentAskVerdict?
    public var at: Date
    public init(digest: String, verdict: AgentAskVerdict?, at: Date) { self.digest = digest; self.verdict = verdict; self.at = at }
}

public enum AgentAskPlan {
    /// Rows checked per pass.
    public static let perPass = 3
    /// Only turns that finished this recently are checked.
    public static let window: TimeInterval = 6 * 3600
    /// A check no model answered is tried again after this long.
    public static let retry: TimeInterval = 15 * 60

    /// Finished top-level rows whose closing message the model has not read yet, newest first.
    public static func due(_ rows: [AgentStatus], book: AgentSummaryBook, now: Date, busy: Set<String> = []) -> [AgentStatus] {
        let candidates = rows.filter { s in
            guard s.parentID == nil, s.state == .replied || s.askConfirmed, let c = s.closing, !busy.contains(s.id),
                  now.timeIntervalSince(s.ts) < window else { return false }
            guard let e = book.asks[s.id], e.digest == AgentAskPrompt.digest(c) else { return true }
            return e.verdict == nil && now.timeIntervalSince(e.at) >= retry
        }
        return Array(candidates.sorted { $0.ts > $1.ts }.prefix(perPass))
    }

    /// The row as the model's verdict makes it: a yes on this exact message is Needs you with its words.
    public static func apply(_ row: AgentStatus, book: AgentSummaryBook) -> AgentStatus {
        guard row.state == .replied, row.parentID == nil, let c = row.closing, let e = book.asks[row.id],
              e.digest == AgentAskPrompt.digest(c), let v = e.verdict, v.asks else { return row }
        let quote = v.quote.flatMap { AgentAskPrompt.contains(c, $0) ? $0 : nil }
        let words = quote ?? row.guess ?? AgentQuestion.extract(c) ?? lastParagraph(c)
        var s = row.with(.needsYou, detail: AgentStatus.asksDetail)
        s.guess = AgentQuestion.clip(words)
        s.question = s.guess
        s.askConfirmed = true
        return s
    }

    static func lastParagraph(_ text: String) -> String {
        AgentQuestion.paragraphs(text).last ?? text
    }
}
