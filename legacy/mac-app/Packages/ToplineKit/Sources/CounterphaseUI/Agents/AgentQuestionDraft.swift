// Agent questions, slice 4 (docs/proposals/2026-12-04-agent-questions-fable.md, section 3): what the owner has chosen
// or typed on a question card. Choosing never sends; only Send does, once every question has an answer (T3 Code itself
// accepts a partial answer, so Counterphase checks: docs/specs/agent-replies-1.md). Typing an answer clears that
// question's choice, and choosing clears its text. A draft is kept when a send is undone or fails.

import CounterphaseAgentKit
import Foundation

public struct QuestionDraft: Sendable, Hashable {
    /// Question id → chosen option labels (one, or several for multi-select).
    public var chosen: [String: [String]] = [:]
    /// Question id → the owner's own words.
    public var text: [String: String] = [:]

    public init() {}

    /// Choose an option: a single choice replaces the last one; multi-select toggles. Either clears the typed answer.
    public mutating func choose(_ label: String, in q: AgentRequestQuestion) {
        text[q.id] = nil
        if q.multiSelect {
            var list = chosen[q.id] ?? []
            if let i = list.firstIndex(of: label) { list.remove(at: i) } else { list.append(label) }
            chosen[q.id] = list.isEmpty ? nil : list
        } else {
            chosen[q.id] = chosen[q.id] == [label] ? nil : [label]
        }
    }

    /// Type an answer: it replaces the choice for that question.
    public mutating func type(_ words: String, in q: AgentRequestQuestion) {
        text[q.id] = words.isEmpty ? nil : words
        if !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { chosen[q.id] = nil }
    }

    public func isChosen(_ label: String, in q: AgentRequestQuestion) -> Bool { chosen[q.id]?.contains(label) ?? false }

    /// The answer to one question, or nil when it has none yet.
    public func answer(_ q: AgentRequestQuestion) -> T3Answer? {
        if let t = text[q.id]?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty { return .text(t) }
        if let c = chosen[q.id], !c.isEmpty { return .options(c) }
        return nil
    }

    /// Every question has an answer.
    public func isComplete(_ r: AgentRequest) -> Bool { !r.questions.isEmpty && r.questions.allSatisfy { answer($0) != nil } }

    /// Answers keyed by question id.
    public func answers(_ r: AgentRequest) -> [String: T3Answer] {
        guard r.answerable else { return [:] }   // duplicate ids would trap in uniqueKeysWithValues
        return Dictionary(uniqueKeysWithValues: r.questions.compactMap { q in answer(q).map { (q.id, $0) } })
    }

    /// History's line for what was sent: "Answered: Nearest station" for choices (labels only), "Replied" when any
    /// answer was the owner's own words (never stored).
    public func historyLine(_ r: AgentRequest) -> String {
        let all = r.questions.compactMap(answer)
        if all.contains(where: { if case .text = $0 { true } else { false } }) { return "Replied" }
        let labels: [String] = all.flatMap { a -> [String] in if case .options(let l) = a { return l } else { return [] } }
        return labels.isEmpty ? "Replied" : AgentQuestion.clip("Answered: " + labels.joined(separator: ", "), 110)
    }
}

/// Full identity binding a reply draft or pending send to one exact destination, thread, request, and question revision
/// (2026-12-06 prompt-injection plan, Slice E). Prevents drafts from crossing agents or firing after a question mutates.
public struct AgentReplyIdentity: Sendable, Hashable {
    public var route: ReplyRoute
    public var statusID: String
    public var thread: String
    public var requestID: String
    public var revision: String

    public init(route: ReplyRoute, statusID: String, thread: String, requestID: String, revision: String) {
        self.route = route
        self.statusID = statusID
        self.thread = thread
        self.requestID = requestID
        self.revision = revision
    }

    public var key: String {
        "\(route.identityKey)|\(statusID)|\(thread)|\(requestID)|\(revision)"
    }
}

/// A reply in its 5 seconds, being sent, or its outcome.
public struct PendingReply: Sendable, Equatable {
    public enum Phase: Sendable, Equatable {
        /// The 5 seconds with Undo: nothing has gone yet.
        case waiting
        /// Going to the agent now; too late to undo.
        case sending
        /// The agent took it.
        case sent
        /// It did not go; the draft is kept. The line says why, in one sentence.
        case failed(String)
    }

    public var identity: AgentReplyIdentity
    public var requestID: String
    public var statusID: String
    /// "T3 Code", "Hermes".
    public var app: String
    public var phase: Phase
    /// A fresh bar each time.
    public var serial: Int

    public init(identity: AgentReplyIdentity, app: String, phase: Phase, serial: Int) {
        self.identity = identity
        self.requestID = identity.requestID
        self.statusID = identity.statusID
        self.app = app
        self.phase = phase
        self.serial = serial
    }

    public init(requestID: String, statusID: String, app: String, phase: Phase, serial: Int) {
        let id = AgentReplyIdentity(route: .t3(thread: statusID), statusID: statusID, thread: statusID, requestID: requestID, revision: "")
        self.init(identity: id, app: app, phase: phase, serial: serial)
    }

    /// The bar's words.
    public var line: String {
        switch phase {
        case .waiting: "Sending to \(app)…"
        case .sending: "Sending to \(app)…"
        case .sent: "Sent to \(app)."
        case .failed(let why): why
        }
    }

    public var canUndo: Bool { phase == .waiting }
}
