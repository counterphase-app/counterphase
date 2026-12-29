// Agent questions, slice 2 (docs/proposals/2026-12-04-agent-questions-fable.md, section 1; decisions in MEMORY.md,
// 2026-12-04 "Agent questions decisions"): a waiting request read in full. Every question of a request with its tag,
// options and descriptions; an approval with exactly what it would run (shown read-only: approvals stay in the agent's
// own app for this release); a secret request named but never answered. Bounded like every reader: payloads are cut at
// 64 KB before they are parsed, options at nine, labels at 60 characters; anything cut is marked `clipped`.

import CounterphaseAgentKit
import CryptoKit
import Foundation

/// One option of a question.
public struct AgentRequestOption: Sendable, Hashable, Codable {
    public var label: String
    public var description: String?
    /// The agent's own id for it, when it gives one (a pushed question's option id; a reply carries it).
    public var id: String?

    public init(label: String, description: String? = nil, id: String? = nil) { self.label = label; self.description = description; self.id = id }
}

/// One question of a request.
public struct AgentRequestQuestion: Sendable, Hashable, Codable, Identifiable {
    /// The agent's own id for it: an answer is keyed by it.
    public var id: String
    /// A short tag ("Banner").
    public var header: String?
    public var text: String
    public var multiSelect: Bool
    public var options: [AgentRequestOption]

    public init(id: String, header: String? = nil, text: String, multiSelect: Bool = false, options: [AgentRequestOption] = []) {
        self.id = id; self.header = header; self.text = text; self.multiSelect = multiSelect; self.options = options
    }

    /// Two options that read as yes and no.
    public var isYesNo: Bool {
        guard options.count == 2, !multiSelect else { return false }
        let l = options.map { $0.label.lowercased().trimmingCharacters(in: .punctuationCharacters) }
        return l[0].hasPrefix("yes") && l[1].hasPrefix("no")
    }
}

/// What a command, file change or permission approval would do, verbatim.
public struct AgentApproval: Sendable, Hashable, Codable {
    /// "command", "file-change", "permission", …
    public var kind: String
    /// What it wants to do, verbatim (the command).
    public var prompt: String
    /// The agent's stated reason, its own words.
    public var reason: String?
    /// The folder it runs in, when given.
    public var folder: String?
}

/// A password, token or other secret the agent asks for. Counterphase never answers these.
public struct AgentSecretAsk: Sendable, Hashable, Codable {
    public var label: String
    public var reason: String?
}

/// A request an agent is waiting on.
public struct AgentRequest: Sendable, Hashable, Codable, Identifiable {
    public enum Kind: String, Sendable, Hashable, Codable { case question, approval, secret }

    /// The source's request id (T3 Code's `runtime_request_id`, a push's event id).
    public var id: String
    public var kind: Kind
    public var questions: [AgentRequestQuestion] = []
    public var approval: AgentApproval?
    public var secret: AgentSecretAsk?
    public var asked: Date?
    /// Something was cut to stay bounded: the card offers Open and never a reply.
    public var clipped = false
    /// The source itself says it is waiting (a pending request row, a hook's permission prompt, a waiting status).
    /// A question guessed from a transcript is not confirmed and shows as New (decision 8).
    public var confirmed = true

    public init(id: String, kind: Kind, questions: [AgentRequestQuestion] = [], approval: AgentApproval? = nil,
                secret: AgentSecretAsk? = nil, asked: Date? = nil, clipped: Bool = false, confirmed: Bool = true) {
        self.id = id; self.kind = kind; self.questions = questions; self.approval = approval; self.secret = secret
        self.asked = asked; self.clipped = clipped; self.confirmed = confirmed
    }

    /// Stable fingerprint of the request's questions and option ids/labels. If an agent mutates a question or its
    /// options in place while a reply is drafted or waiting in the undo window, the revision changes and send aborts.
    public var revision: String {
        var canonical = "\(id)|\(kind.rawValue)|\(confirmed)|\(clipped)"
        for q in questions {
            canonical += "|\(q.id)|\(q.text)|\(q.multiSelect)"
            for o in q.options {
                canonical += "|\(o.id ?? ""):\(o.label):\(o.description ?? "")"
            }
        }
        let hash = SHA256.hash(data: Data(canonical.utf8))
        return hash.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// The request's words for a row or a Brief line: the first question, the approval's prompt, the secret's label.
    public var headline: String {
        switch kind {
        case .question: questions.first?.text ?? "Asks a question"
        case .approval: AgentApprovalLine.line(kind: approval?.kind ?? "command", what: approval?.prompt ?? "")
        case .secret: "Needs private input: " + (secret?.label ?? "a password or token")
        }
    }

    /// Whether Counterphase could answer it at all (before any per-agent route): a whole question, never an approval or
    /// a secret (owner, 4 December 2026).
    /// Question ids must be unique: the answers are keyed by them.
    public var answerable: Bool {
        kind == .question && !clipped && !questions.isEmpty && Set(questions.map(\.id)).count == questions.count
    }
}

/// Reading requests from what the agents store.
public enum AgentRequestParse {
    /// Longest payload parsed.
    public static let payloadCap = 64 * 1024
    public static let optionCap = 9, labelCap = 60, questionCap = 6, textCap = 2_000, promptCap = 8_000

    /// A T3 Code turn item (`user_input_request`, `approval_request`, `secret_request`) as a request. Nil when the
    /// payload is not one of them or cannot be read.
    public static func t3(item json: String, kind: String?, requestID: String, created: Date?, truncated: Bool = false) -> AgentRequest? {
        var clipped = truncated
        guard !clipped, let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else {
            return AgentRequest(id: requestID, kind: kind == "approval" ? .approval : kind == "secret" ? .secret : .question,
                                asked: created, clipped: true)
        }
        switch o["type"] as? String {
        case "user_input_request":
            let raw = (o["questions"] as? [[String: Any]]) ?? []
            if raw.count > questionCap { clipped = true }
            let qs = raw.prefix(questionCap).compactMap { q -> AgentRequestQuestion? in
                guard let text = q["question"] as? String, !text.isEmpty else { return nil }
                let id = (q["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? text
                let opts = (q["options"] as? [[String: Any]]) ?? []
                if opts.count > optionCap { clipped = true }
                let options = opts.prefix(optionCap).compactMap { op -> AgentRequestOption? in
                    guard let label = op["label"] as? String, !label.isEmpty else { return nil }
                    if label.count > labelCap { clipped = true }
                    return AgentRequestOption(label: label, description: (op["description"] as? String).map { cap($0, 300) })
                }
                if text.count > textCap { clipped = true }
                return AgentRequestQuestion(id: id, header: (q["header"] as? String).map { cap($0, 40) }, text: cap(text, textCap),
                                            multiSelect: q["multiSelect"] as? Bool ?? false, options: options)
            }
            return AgentRequest(id: requestID, kind: .question, questions: qs, asked: created, clipped: clipped || qs.isEmpty)
        case "approval_request":
            let prompt = (o["prompt"] as? String) ?? ""
            let a = AgentApproval(kind: (o["requestKind"] as? String) ?? "command", prompt: cap(prompt, promptCap),
                                  reason: (o["reason"] as? String).map { cap($0, 600) }, folder: o["cwd"] as? String)
            return AgentRequest(id: requestID, kind: .approval, approval: a, asked: created, clipped: prompt.isEmpty || prompt.count > promptCap)
        case "secret_request":
            let s = AgentSecretAsk(label: cap((o["label"] as? String) ?? "A password or token", 120), reason: (o["reason"] as? String).map { cap($0, 400) })
            return AgentRequest(id: requestID, kind: .secret, secret: s, asked: created)
        default:
            return nil
        }
    }

    /// Claude Code's `AskUserQuestion` tool input (the same structure T3 Code shows). Read-only: a terminal session
    /// cannot be answered from Counterphase.
    public static func askUserQuestion(_ input: [String: Any], toolID: String) -> AgentRequest? {
        let raw = (input["questions"] as? [[String: Any]]) ?? []
        guard !raw.isEmpty else { return nil }
        var clipped = raw.count > questionCap
        let qs = raw.prefix(questionCap).compactMap { q -> AgentRequestQuestion? in
            guard let text = q["question"] as? String, !text.isEmpty else { return nil }
            let opts = (q["options"] as? [[String: Any]]) ?? []
            if opts.count > optionCap { clipped = true }
            return AgentRequestQuestion(id: text, header: q["header"] as? String, text: cap(text, textCap),
                                        multiSelect: q["multiSelect"] as? Bool ?? false,
                                        options: opts.prefix(optionCap).compactMap { op in
                                            (op["label"] as? String).map { AgentRequestOption(label: cap($0, labelCap), description: op["description"] as? String) }
                                        })
        }
        return AgentRequest(id: toolID, kind: .question, questions: qs, clipped: clipped)
    }

    /// A pushed approval (a hook's permission prompt): what it would do, verbatim, when the hook said.
    public static func pushedApproval(id: String, step: AgentEnvelopeApproval?, asked: Date?) -> AgentRequest {
        let a = step.map { AgentApproval(kind: $0.kind, prompt: cap($0.what, promptCap)) }
        return AgentRequest(id: id, kind: .approval, approval: a, asked: asked)
    }

    /// Words an older hook sent for a permission prompt ("Waiting for your approval", "Claude needs your permission to
    /// use Bash", "Wants to use Bash"): an approval, not a question.
    public static func isApprovalText(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return t == AgentApprovalLine.unknown.lowercased() || t.hasPrefix("wants to use ") || t.contains("needs your permission")
            || t.hasPrefix("wants to run: ") || t.hasPrefix("wants to edit: ")
    }

    /// A pushed question (Hermes and the like): its words and up to six options.
    public static func pushed(id: String, text: String, options: [(id: String, label: String)], asked: Date?) -> AgentRequest {
        let opts = options.prefix(optionCap).map { AgentRequestOption(label: cap($0.label, labelCap), description: nil, id: $0.id) }
        return AgentRequest(id: id, kind: .question,
                            questions: [AgentRequestQuestion(id: id, text: cap(text, textCap), options: Array(opts))], asked: asked)
    }

    static func cap(_ s: String, _ n: Int) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }
}
