// Noise cancellation (owner decision, 2 December 2026): show only what matters. An agent message (a personal agent's
// post, a coding agent's status, a bot on Telegram) reaches the reader only when it
//   needs you   — a question, an approval, blocked, input needed;
//   is done     — a finished run or result the reader asked for;
//   is an alert — a failure, something urgent or time-bound.
// Everything else (progress chatter, heartbeats, routine logs, intermediate steps) is held quietly: not in the Brief,
// not counted, listed under the agent as "Quiet updates (N)".
//
// The decision is deterministic first: explicit fields (post kind, item hints, run state), then a cheap rule on the
// wording. Only when both are silent is the sorting model asked (`NoiseJudge`); with AI off the answer is "held".
// The reader's thumbs teach per agent and kind (`NoiseTeaching`). Every verdict carries its reason for hover.

import Foundation

public enum NoiseSignal: String, Codable, Sendable, Hashable, CaseIterable {
    case needsYou = "needs_you", done, alert, held

    public var shows: Bool { self != .held }

    public var label: String {
        switch self {
        case .needsYou: "Needs you"
        case .done: "Done"
        case .alert: "Alert"
        case .held: "Quiet"
        }
    }
}

/// What decided a verdict; the model and teaching never override an explicit field.
public enum NoiseBasis: String, Codable, Sendable, Hashable {
    case fields, wording, model, taught, unsure
}

public struct NoiseVerdict: Codable, Sendable, Hashable {
    public var signal: NoiseSignal
    /// For hover: "Needs you: asks for approval", "Done", "Alert: run failed", "Quiet: progress update".
    public var reason: String
    public var basis: NoiseBasis

    public init(_ signal: NoiseSignal, _ reason: String, basis: NoiseBasis) {
        self.signal = signal; self.reason = reason; self.basis = basis
    }

    public var shows: Bool { signal.shows }

    static func make(_ s: NoiseSignal, _ detail: String?, _ basis: NoiseBasis) -> NoiseVerdict {
        NoiseVerdict(s, detail.map { "\(s.label): \($0)" } ?? s.label, basis: basis)
    }
}

/// The plain text a rule or the model reads: a title and, optionally, a body. Never stored.
public struct NoiseText: Sendable, Hashable {
    public var agent: String
    public var title: String
    public var body: String
    public init(agent: String, title: String, body: String = "") { self.agent = agent; self.title = title; self.body = body }
}

/// The sorting model, asked only when fields and wording are both silent. Nil answer: it could not say.
public protocol NoiseJudge: Sendable {
    func judge(_ text: NoiseText) async -> NoiseVerdict?
}

// MARK: - Rules

public enum NoiseRules {
    /// Run states from the Runs API (`started`, `running`, `completed`, `failed`, `cancelled`, `interrupted`), the drop
    /// folder and the coding-agent readers. Nil: a state that says nothing (unknown word).
    public static func runState(_ word: String) -> NoiseVerdict? {
        switch word.lowercased().replacingOccurrences(of: "-", with: "_").replacingOccurrences(of: " ", with: "_") {
        case "needs_you", "waiting", "waiting_on_you", "blocked", "question", "input", "input_needed", "requires_action",
             "awaiting_review", "approval", "awaiting_approval":
            return .make(.needsYou, word.lowercased().contains("approv") ? "asks for approval" : "waiting on you", .fields)
        case "failed", "error", "stopped", "crashed":
            return .make(.alert, "run failed", .fields)
        case "completed", "complete", "finished", "done", "succeeded":
            return .make(.done, nil, .fields)
        case "started", "running", "working", "queued", "in_progress", "busy", "progress", "heartbeat":
            return .make(.held, "still working", .fields)
        case "cancelled", "canceled", "interrupted":
            return .make(.held, "stopped by request", .fields)
        default:
            return nil
        }
    }

    // Short phrase lists; matched on word boundaries, lower case. Order of checks: alert, needs you, done, held.
    static let alertWords = ["failed", "failure", "error", "crashed", "urgent", "asap", "immediately", "outage", "is down",
                             "went down", "overdue", "expires today", "expiring", "deadline", "security alert", "breach",
                             "could not", "couldn't", "unable to"]
    static let needsWords = ["blocked", "approve", "approval", "your approval", "need your", "needs your", "waiting for you", "waiting on you",
                             "can you", "could you", "would you", "please confirm", "please review", "please decide",
                             "input needed", "need input", "needs input", "your call", "which do you", "should i", "do you want",
                             "let me know", "awaiting your"]
    static let doneWords = ["done", "finished", "completed", "complete", "ready for review", "ready to review", "merged", "shipped",
                            "published", "succeeded", "here is", "here are", "results", "summary of", "delivered"]
    static let heldWords = ["heartbeat", "progress", "still working", "working on", "in progress", "step ", "starting", "started",
                            "checking", "ping", "syncing", "scanning", "fetching", "fetched", "running", "retrying", "% ",
                            "log:", "debug", "status update", "routine", "no change", "nothing new", "all quiet", "alive"]

    public static func has(_ text: String, _ words: [String]) -> String? {
        words.first { w in
            let escaped = NSRegularExpression.escapedPattern(for: w)
            // A word boundary where the phrase starts and ends with a letter; plain contains otherwise ("% ", "log:").
            let pattern = (w.first?.isLetter == true ? "\\b" : "") + escaped + (w.last?.isLetter == true ? "\\b" : "")
            return text.range(of: pattern, options: .regularExpression) != nil
        }
    }

    /// The cheap rule on wording. Nil when nothing in it speaks either way.
    public static func wording(_ t: NoiseText) -> NoiseVerdict? {
        let title = t.title.lowercased(), all = (t.title + "\n" + t.body).lowercased()
        if let w = has(all, alertWords) { return .make(.alert, alertDetail(w), .wording) }
        if title.trimmingCharacters(in: .whitespaces).hasSuffix("?") { return .make(.needsYou, "asks you a question", .wording) }
        if let w = has(all, needsWords) { return .make(.needsYou, needsDetail(w), .wording) }
        // "Done" and "progress" are read in the title only: a finished result can mention its steps.
        if let w = has(title, heldWords), has(title, doneWords) == nil { return .make(.held, heldDetail(w), .wording) }
        if has(title, doneWords) != nil { return .make(.done, nil, .wording) }
        if let w = has(all, heldWords) { return .make(.held, heldDetail(w), .wording) }
        return nil
    }

    static func alertDetail(_ w: String) -> String {
        switch w {
        case "failed", "failure", "error", "crashed", "could not", "couldn't", "unable to": "something failed"
        case "urgent", "asap", "immediately": "marked urgent"
        case "outage", "is down", "went down": "something is down"
        default: "time-sensitive"
        }
    }

    static func needsDetail(_ w: String) -> String {
        switch w {
        case "approve", "approval", "your approval", "awaiting your": "asks for approval"
        case "blocked": "blocked"
        case "input needed", "need input", "needs input", "need your", "needs your": "input needed"
        default: "asks you something"
        }
    }

    static func heldDetail(_ w: String) -> String {
        switch w {
        case "heartbeat", "ping", "alive", "all quiet", "no change", "nothing new": "routine check-in"
        case "log:", "debug": "routine log"
        default: "progress update"
        }
    }
}

// MARK: - Personal agent posts

public enum AgentNoise {
    /// The deterministic verdict for a post, from its fields and then its wording; nil when unsure.
    public static func rules(_ post: AgentPost, handoverKnown: Bool = false) -> NoiseVerdict? {
        let items = post.items ?? []
        let text = NoiseText(agent: post.agent, title: post.title,
                             body: ([post.body ?? ""] + items.map { $0.title + " " + ($0.gist ?? "") }).joined(separator: "\n"))
        switch post.kind {
        case .question:
            return .make(.needsYou, "asks you to decide", .fields)
        case .note:
            return .make(.held, "a note for the record", .fields)
        case .alert:
            if items.contains(where: { $0.due != nil }) { return .make(.alert, "has a deadline", .fields) }
            if let w = NoiseRules.wording(text), w.signal == .alert || w.signal == .needsYou { return w }
            if !items.isEmpty, items.allSatisfy({ $0.hint == "low" }) { return .make(.held, "the agent marked it low", .fields) }
            return NoiseRules.wording(text)
        case .result:
            if post.handoverID != nil || handoverKnown { return .make(.done, "the work you handed over", .fields) }
            // A result nobody asked for shows only when it needs the reader or alerts; a plain "done" stays quiet.
            guard let w = NoiseRules.wording(text) else { return nil }
            return w.signal == .done ? .make(.held, "a result you did not hand over", .wording) : w
        case .brief:
            guard !items.isEmpty else {
                return NoiseRules.wording(text) ?? .make(.held, "an empty digest", .fields)
            }
            if items.allSatisfy({ $0.hint == "low" }) { return .make(.held, "the agent marked it all low", .fields) }
            if items.contains(where: { ["reply", "pay", "decide"].contains($0.suggest ?? "") || $0.due != nil }) {
                return .make(.needsYou, "something in it needs you", .fields)
            }
            return .make(.done, "the digest you set up", .fields)
        }
    }

    /// Explicit fields first, then a cached model verdict over wording rules (keeping wording as the instant floor when
    /// `model == nil`), then teaching for this agent and kind. Unsure with no model: held, saying so.
    /// - Parameter preferModel: retained for caller compatibility; a cached `model` verdict supersedes `.wording` rules
    ///   while `.fields` verdicts remain authoritative.
    public static func verdict(_ post: AgentPost, handoverKnown: Bool = false, teaching: NoiseTeaching = NoiseTeaching(),
                               model: NoiseVerdict? = nil, preferModel: Bool = true) -> NoiseVerdict {
        let ruled = rules(post, handoverKnown: handoverKnown)
        let base = ruled?.basis == .fields ? ruled : (model ?? ruled)
        let taught = teaching.adjust(base, agent: post.agent, kind: post.kind.rawValue)
        return taught ?? NoiseVerdict(.held, "Quiet: nothing in it needs you", basis: .unsure)
    }

    /// Whether the sorting model should be asked: no explicit field decided the post (either unsure or wording-only, so
    /// the model can supersede the keyword floor when available).
    public static func unsure(_ post: AgentPost, handoverKnown: Bool = false) -> Bool {
        rules(post, handoverKnown: handoverKnown)?.basis != .fields
    }

    public static func text(_ post: AgentPost) -> NoiseText {
        NoiseText(agent: post.agent, title: post.title,
                  body: ([post.body ?? ""] + (post.items ?? []).map { $0.title + " " + ($0.gist ?? "") }).joined(separator: "\n"))
    }
}

// MARK: - Teaching

/// Thumbs on agent messages, tallied per agent and kind ("hermes:result"). Two more downs than ups hold that kind's
/// soft verdicts; two more ups than downs show what wording alone would have held. Questions, failed runs and
/// deadlines are never held by teaching; notes are never shown by it.
public struct NoiseTeaching: Codable, Sendable, Hashable {
    public struct Tally: Codable, Sendable, Hashable {
        public var up = 0
        public var down = 0
        public init(up: Int = 0, down: Int = 0) { self.up = up; self.down = down }
        public var net: Int { up - down }
    }

    public static let settingKey = "agents.noise.teaching"
    public static let threshold = 2

    public var tallies: [String: Tally] = [:]
    public init(tallies: [String: Tally] = [:]) { self.tallies = tallies }

    public static func key(agent: String, kind: String) -> String { agent + ":" + kind }

    public func tally(agent: String, kind: String) -> Tally { tallies[Self.key(agent: agent, kind: kind)] ?? Tally() }

    /// Records a thumb: up means "show these", down means "keep these quiet".
    public mutating func record(agent: String, kind: String, show: Bool) {
        var t = tally(agent: agent, kind: kind)
        if show { t.up += 1 } else { t.down += 1 }
        tallies[Self.key(agent: agent, kind: kind)] = t
    }

    /// The verdict after teaching. Nil in, nil out unless the reader taught this kind to show.
    public func adjust(_ v: NoiseVerdict?, agent: String, kind: String) -> NoiseVerdict? {
        let t = tally(agent: agent, kind: kind)
        let hard = v.map { $0.basis == .fields && ($0.signal == .needsYou || $0.signal == .alert) } ?? false
        if t.net <= -Self.threshold, !hard, v?.signal != .held {
            return NoiseVerdict(.held, "Quiet: you kept \(t.down) like this quiet", basis: .taught)
        }
        if t.net >= Self.threshold, kind != AgentPostKind.note.rawValue, v == nil || v?.signal == .held {
            return NoiseVerdict(.done, "Shown: you asked to see these", basis: .taught)
        }
        return v
    }
}

// MARK: - The sorting model as a judge

/// Asks the configured sorting model (the mail classifier) the one question that matters here: does this need the
/// reader? `needs` reply or action → needs you; otherwise quiet. Built only when the model is not the rules floor (AI
/// off means no judge), so the classifier's own consent and locality rules apply.
public struct ClassifierNoiseJudge: NoiseJudge {
    public var classifier: any Classifier
    /// Below this the model's "needs" answer is not trusted either way.
    public var confidence: Double

    public init(_ classifier: any Classifier, confidence: Double = 0.55) { self.classifier = classifier; self.confidence = confidence }

    public func judge(_ t: NoiseText) async -> NoiseVerdict? {
        let input = ClassifierInput(id: 0, from: t.agent, subject: t.title, text: t.body)
        guard let c = try? await classifier.classify(input, .v1), let needs = c.answers["needs"],
              let top = needs.max(by: { $0.value < $1.value }), top.value >= confidence else { return nil }
        switch top.key {
        case "reply", "action": return NoiseVerdict(.needsYou, "Needs you: the sorting model reads it as asking you", basis: .model)
        default: return NoiseVerdict(.held, "Quiet: the sorting model saw nothing for you", basis: .model)
        }
    }
}
