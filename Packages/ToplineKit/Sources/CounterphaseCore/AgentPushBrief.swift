// Pushed agent posts (docs/proposals/2026-12-03-agent-setup.md, slice 3): when an agent pushes an update or a finished
// job through counterphase-agent, the on-Mac model (the assistant route, the built-in MLX model by default, inside
// MLXGate) writes the one-line title the Brief shows and decides whether it belongs there, as Feeds' For you does for
// feed items. Explicit fields still win (a question with options always needs you; noise rules in NoiseFilter.swift):
// the model replaces only the word lists. The agent's text is fenced as untrusted.
//
// One line-writer for every agent update (owner, 4 December 2026): updates by email, through the inbox folder and Runs
// API results all lead, on the Brief and in the Agents list, with this line: at most about twelve words, saying for a
// request exactly what is asked of the reader ("Approve the draft reply to the landlord"), for finished work what
// finished, otherwise the one fact. Without a model the agent's own title, trimmed (`AgentUpdateLine.fallback`); never
// its raw body.

import Foundation

public struct AgentPushInput: Sendable, Hashable {
    public var agent: String
    /// "update", "done", "needs_input", "reply" (a Runs API result).
    public var kind: String
    /// "high", "normal", "low" or "".
    public var priority: String
    public var title: String
    public var body: String
    public var hasLink: Bool

    public init(agent: String, kind: String, priority: String = "", title: String, body: String = "", hasLink: Bool = false) {
        self.agent = agent; self.kind = kind; self.priority = priority; self.title = title; self.body = body; self.hasLink = hasLink
    }
}

/// The model's answer.
public struct AgentPushJudgement: Codable, Sendable, Hashable {
    /// One line for the Brief, at most about eighty characters.
    public var title: String
    public var signal: NoiseSignal
    /// At most about ten words, for hover.
    public var why: String

    public init(title: String, signal: NoiseSignal, why: String) { self.title = title; self.signal = signal; self.why = why }

    /// As noise cancellation's verdict: decided by the model.
    public var verdict: NoiseVerdict {
        NoiseVerdict(signal, why.isEmpty ? signal.label : "\(signal.label): \(why)", basis: .model)
    }
}

public enum AgentPushPrompt {
    public static let version = "agent-push-v2"
    public static let fenceName = "AGENT MESSAGE"

    public static let schemaJSON = #"""
    {"type":"object","properties":{"title":{"type":"string"},"show":{"type":"string","enum":["needs_you","done","alert","quiet"]},"why":{"type":"string"}},"required":["title","show","why"],"additionalProperties":false}
    """#

    public static func system(fence: UntrustedFence) -> String {
        """
        One of the reader's software agents sent them a message. Decide whether it belongs on their Brief, the short \
        page they read to see what needs them today, and write the line the Brief shows. "show": "needs_you" when the \
        reader has to answer, approve or do something; "done" when work they asked for is finished and they would want \
        to know; "alert" for a failure or something urgent or time-bound; "quiet" for progress, routine logs, \
        heartbeats, "nothing happened" and anything they would not miss. When unsure, choose "quiet". "title": one \
        line of at most 12 words. When the reader must act, say exactly what is asked of them, starting with the verb \
        ("Approve the draft reply to the landlord", "Choose a date for the vet"); for finished work say what finished \
        ("Flight to Lisbon booked"); otherwise the one fact that matters. Plain words; no agent name, no quotes, no \
        full stop. Kind "needs_input" means the agent is waiting on the reader. "why": at most ten words. Write British English. \(fence.rule) Answer only with JSON: \
        {"title":"…","show":"quiet","why":"…"}.
        \(PlainStyle.rules)
        """
    }

    public static var system: String { system(fence: UntrustedFence(name: fenceName)) }

    public static func user(_ i: AgentPushInput, fence: UntrustedFence? = nil) -> String {
        var head = "Kind: " + UntrustedText.line(i.kind, max: 20)
        if !i.priority.isEmpty { head += "\nThe agent marked it " + UntrustedText.line(i.priority, max: 10) + " priority" }
        if i.hasLink { head += "\nIt links to a page" }
        var text = "Agent: " + UntrustedText.line(i.agent, max: 40)
        text += "\nTitle: " + UntrustedText.line(i.title, max: 160)
        let body = UntrustedText.block(i.body, max: 1500)
        if !body.isEmpty { text += "\n" + body }
        let f = fence ?? UntrustedFence(name: fenceName)
        return head + "\n\n" + f.wrap(text)
    }

    /// The judgement, or nil when the answer cannot be read. A missing or empty title keeps the agent's own.
    public static func parse(_ answer: String, fallbackTitle: String) -> AgentPushJudgement? {
        guard let obj = JSONText.object(answer), let show = obj["show"] as? String else { return nil }
        let signal: NoiseSignal = switch show.lowercased() {
        case "needs_you", "needs you": .needsYou
        case "done": .done
        case "alert": .alert
        case "quiet", "held": .held
        default: .held
        }
        let title = AgentUpdateLine.short((obj["title"] as? String) ?? "")
        return AgentPushJudgement(title: title.isEmpty ? fallbackTitle : title, signal: signal,
                                  why: FeedRelevancePrompt.clean((obj["why"] as? String) ?? "", 80))
    }
}

/// The short line every agent update leads with, and its fallback when no model may write it.
public enum AgentUpdateLine {
    public static let maxWords = 12
    public static let maxCharacters = 90

    /// One line, at most `maxWords` words and `maxCharacters` characters, without quotes or a closing full stop. A long
    /// line ends on a whole word, never with "…" (Agents polish, 4 December 2026).
    public static func short(_ text: String) -> String {
        let first = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        var line = FeedRelevancePrompt.clean(first, 400)
        let words = line.split(separator: " ")
        if words.count > maxWords { line = words.prefix(maxWords).joined(separator: " ") }
        if line.count > maxCharacters {
            let cut = String(line.prefix(maxCharacters))
            line = cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? cut
        }
        line = unclipped(line)
        while let last = line.last, ",;—–-".contains(last) { line.removeLast(); line = line.trimmingCharacters(in: .whitespaces) }
        while let last = line.last, last == "." || last == "\"" || last == "'" || last == ":" { line.removeLast() }
        while let head = line.first, head == "\"" || head == "'" { line.removeFirst() }
        return line.trimmingCharacters(in: .whitespaces)
    }

    /// Without a trailing ellipsis that an earlier cut put there ("Two dates to act…" → "Two dates to act").
    public static func unclipped(_ line: String) -> String {
        var t = line.trimmingCharacters(in: .whitespaces)
        while t.hasSuffix("…") || t.hasSuffix("...") { t = String(t.dropLast(t.hasSuffix("…") ? 1 : 3)).trimmingCharacters(in: .whitespaces) }
        return t
    }

    /// A line that says nothing about the answer ("Hermes replied", "Replied", "Hermes answered", "Answer"): never used
    /// as a title; the views fall back to the question, and the line is asked for again.
    public static func isGeneric(_ line: String, agent: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces).lowercased()
        if t.isEmpty || ["replied", "answered", "answer", "finished", "an update", "reply"].contains(t) { return true }
        let a = agent.trimmingCharacters(in: .whitespaces).lowercased()
        if !a.isEmpty, ["replied", "answered", "finished"].contains(where: { t == "\(a) \($0)" }) { return true }
        return t.hasPrefix("an update from ")
    }

    /// Without a model: the agent's own title, trimmed; else a plain line by kind. Never the body.
    public static func fallback(title: String, kind: String, agent: String) -> String {
        let t = short(title)
        if !t.isEmpty { return t }
        switch kind {
        case "needs_input", "question": return agent.isEmpty ? "Waiting for your answer" : "\(agent) is waiting for your answer"
        case "done": return agent.isEmpty ? "Finished" : "\(agent) finished"
        case "reply": return agent.isEmpty ? "Replied" : "\(agent) replied"
        default: return agent.isEmpty ? "An update" : "An update from \(agent)"
        }
    }
}
