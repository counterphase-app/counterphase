// The record kinds added for the iPhone app on 6 December 2026 (docs/proposals/2026-12-06-iphone-architecture.md §2.3,
// §3). Additive: an older build skips an envelope whose kind it does not know. Every field after the first cut decodes
// with a default, and every enum leniently (Lenient.swift). Size caps are on the record types; the publishers keep to them.

import Foundation

// MARK: - Mail

/// Mail's three lists as the Mac last saw them. One record (`current`), replaced; coalesced to one write per 5 s.
public struct MailSnapshot: SyncRecord, Hashable, TimedSnapshot {
    public static let kind = RecordKind.mailSnapshot
    public static let currentID = "current"
    public static let needsYouCap = 30, worthReadingCap = 30, heldCap = 60

    public var composed: Date
    public var device: String
    public var needsYou: [MailCard]
    public var worthReading: [MailCard]
    /// One line each.
    public var held: [MailCard]
    /// All held mail, beyond the cap.
    public var heldTotal: Int

    public init(composed: Date, device: String, needsYou: [MailCard] = [], worthReading: [MailCard] = [], held: [MailCard] = [],
                heldTotal: Int = 0) {
        self.composed = composed; self.device = device
        self.needsYou = Array(needsYou.prefix(Self.needsYouCap))
        self.worthReading = Array(worthReading.prefix(Self.worthReadingCap))
        self.held = Array(held.prefix(Self.heldCap))
        self.heldTotal = max(heldTotal, held.count)
    }

    public var recordID: String { Self.currentID }

    enum CodingKeys: String, CodingKey { case composed, device, needsYou, worthReading, held, heldTotal }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        composed = try c.decode(Date.self, forKey: .composed)
        device = try c.value(.device, or: "")
        needsYou = try c.value(.needsYou, or: [])
        worthReading = try c.value(.worthReading, or: [])
        held = try c.value(.held, or: [])
        heldTotal = try c.value(.heldTotal, or: 0)
    }
}

// MARK: - Agents

/// An agent in the roster, and what the phone may do with it.
public struct AgentInfo: Codable, Sendable, Hashable, Identifiable {
    /// `unattended`: the Mac sends at once (Hermes over its Runs API). `attended`: the Mac can only open the agent's app
    /// with the prompt filled in, so the phone shows it greyed. `none`: only emails; not in the dispatch menu.
    public enum Route: String, LenientEnum {
        case unattended, attended, none
        public static let fallback = Route.none
    }

    public var id: String
    public var name: String
    /// The agent's mark (a symbol name or a short token the phone maps to its own artwork).
    public var mark: String
    public var route: Route

    public init(id: String, name: String, mark: String = "", route: Route = .none) {
        self.id = id; self.name = name; self.mark = mark; self.route = route
    }

    enum CodingKeys: String, CodingKey { case id, name, mark, route }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.value(.name, or: "")
        mark = try c.value(.mark, or: "")
        route = try c.value(.route, or: .none)
    }
}

/// A run, as the Agents tab shows it: running, or finished today.
public struct AgentRunCard: Codable, Sendable, Hashable, Identifiable {
    public enum State: String, LenientEnum {
        case running, waiting, finished, failed, unknown
        public static let fallback = State.unknown
    }

    public static let stepsCap = 12

    public var id: String
    public var agent: String
    public var model: String
    public var project: String
    public var state: State
    public var title: String
    /// The Mac's one-line status.
    public var step: String
    public var started: Date
    public var updated: Date
    public var helpers: Int
    /// The last plain steps, oldest first; the run view's transcript.
    public var steps: [String]

    public init(id: String, agent: String, model: String = "", project: String = "", state: State, title: String, step: String = "",
                started: Date, updated: Date, helpers: Int = 0, steps: [String] = []) {
        self.id = id; self.agent = agent; self.model = model; self.project = project; self.state = state; self.title = title
        self.step = step; self.started = started; self.updated = updated; self.helpers = helpers
        self.steps = Array(steps.suffix(Self.stepsCap))
    }

    enum CodingKeys: String, CodingKey { case id, agent, model, project, state, title, step, started, updated, helpers, steps }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        agent = try c.value(.agent, or: "")
        model = try c.value(.model, or: "")
        project = try c.value(.project, or: "")
        state = try c.value(.state, or: .unknown)
        title = try c.value(.title, or: "")
        step = try c.value(.step, or: "")
        started = try c.decode(Date.self, forKey: .started)
        updated = try c.value(.updated, or: started)
        helpers = try c.value(.helpers, or: 0)
        steps = try c.value(.steps, or: [])
    }
}

/// The roster, waiting questions, running and finished runs. One record (`current`): a change of state at once, a new
/// step at most every 30 s.
public struct AgentsSnapshot: SyncRecord, Hashable, TimedSnapshot {
    public static let kind = RecordKind.agentsSnapshot
    public static let currentID = "current"
    public static let finishedCap = 10

    public var composed: Date
    public var device: String
    public var agents: [AgentInfo]
    public var questions: [AgentQuestionCard]
    public var runs: [AgentRunCard]
    /// Today's, ten at most.
    public var finished: [AgentRunCard]

    public init(composed: Date, device: String, agents: [AgentInfo] = [], questions: [AgentQuestionCard] = [],
                runs: [AgentRunCard] = [], finished: [AgentRunCard] = []) {
        self.composed = composed; self.device = device; self.agents = agents; self.questions = questions; self.runs = runs
        self.finished = Array(finished.prefix(Self.finishedCap))
    }

    public var recordID: String { Self.currentID }

    enum CodingKeys: String, CodingKey { case composed, device, agents, questions, runs, finished }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        composed = try c.decode(Date.self, forKey: .composed)
        device = try c.value(.device, or: "")
        agents = try c.value(.agents, or: [])
        questions = try c.value(.questions, or: [])
        runs = try c.value(.runs, or: [])
        finished = try c.value(.finished, or: [])
    }
}

// MARK: - Reading text

/// The readable text of one reading item, for offline reading (`text.<item id>`). 60 KB each, 1.5 MB in all.
public struct ReadingText: SyncRecord, Hashable {
    public static let kind = RecordKind.readingText
    public static let characterCap = 60_000

    public var id: String
    public var text: String
    /// The text was cut to the cap.
    public var cut: Bool

    public init(id: String, text: String) {
        self.id = id
        self.text = String(text.prefix(Self.characterCap))
        cut = text.count > Self.characterCap
    }

    public var recordID: String { id }

    enum CodingKeys: String, CodingKey { case id, text, cut }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.value(.text, or: "")
        cut = try c.value(.cut, or: false)
    }
}

// MARK: - Threads

/// One message of a thread, plain text the Mac extracted. No address, HTML, picture or attachment.
public struct ThreadMessage: Codable, Sendable, Hashable {
    public var from: String
    public var at: Date
    public var text: String
    /// The owner wrote it.
    public var mine: Bool

    public init(from: String, at: Date, text: String, mine: Bool = false) {
        self.from = from; self.at = at; self.text = text; self.mine = mine
    }
}

/// A mail's thread as the phone's reader shows it (`thread.<card id>`). Published ahead for Needs you, or on request.
/// Deleted when the mail is archived, and after seven days (one hour for mail carrying a sign-in code).
public struct ThreadBody: SyncRecord, Hashable {
    public static let kind = RecordKind.thread
    /// The hand-over's caps: the newest message and the last six earlier ones, about 12,000 characters.
    public static let messagesCap = 7
    public static let characterCap = 12_000
    public static let lifetime: TimeInterval = 7 * 86_400
    public static let signInLifetime: TimeInterval = 3600

    public var id: String
    public var summary: String
    /// Newest first.
    public var messages: [ThreadMessage]
    public var attachments: [String]
    /// Messages or text were left out to fit the caps.
    public var cut: Bool
    /// When the phone must stop showing it, whether or not the Mac has deleted it yet (plan §10, amendment 5).
    public var expires: Date

    public init(id: String, summary: String, messages: [ThreadMessage], attachments: [String] = [], expires: Date) {
        self.id = id; self.summary = summary; self.attachments = attachments; self.expires = expires
        var kept: [ThreadMessage] = []
        var budget = Self.characterCap
        var cut = messages.count > Self.messagesCap
        for var m in messages.prefix(Self.messagesCap) {
            guard budget > 0 else { cut = true; break }
            if m.text.count > budget { m.text = String(m.text.prefix(budget)); cut = true }
            budget -= m.text.count
            kept.append(m)
        }
        self.messages = kept
        self.cut = cut
    }

    public var recordID: String { id }

    public func isExpired(at now: Date) -> Bool { now >= expires }

    enum CodingKeys: String, CodingKey { case id, summary, messages, attachments, cut, expires }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        summary = try c.value(.summary, or: "")
        messages = try c.value(.messages, or: [])
        attachments = try c.value(.attachments, or: [])
        cut = try c.value(.cut, or: false)
        expires = try c.decode(Date.self, forKey: .expires)
    }
}

// MARK: - Answers and drafts

/// A numbered source under an answer; it opens a card on the phone.
public struct AnswerSource: Codable, Sendable, Hashable {
    public var number: Int
    public var title: String
    public var target: ActionIntent.Target

    public init(number: Int, title: String, target: ActionIntent.Target) { self.number = number; self.title = title; self.target = target }
}

/// The Mac's answer to an `ask` (`answer.<intent id>`), whole: CloudKit cannot stream. Kept 24 hours.
public struct AskAnswer: SyncRecord, Hashable {
    public static let kind = RecordKind.answer
    public static let lifetime: TimeInterval = 86_400

    public var intent: UUID
    public var text: String
    public var sources: [AnswerSource]
    /// The model that answered, by the name the Mac shows.
    public var model: String
    public var at: Date

    public init(intent: UUID, text: String, sources: [AnswerSource] = [], model: String, at: Date) {
        self.intent = intent; self.text = text; self.sources = sources; self.model = model; self.at = at
    }

    public var recordID: String { intent.uuidString }

    enum CodingKeys: String, CodingKey { case intent, text, sources, model, at }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        intent = try c.decode(UUID.self, forKey: .intent)
        text = try c.value(.text, or: "")
        sources = try c.value(.sources, or: [])
        model = try c.value(.model, or: "")
        at = try c.decode(Date.self, forKey: .at)
    }
}

/// A rewritten reply (Shorter, Warmer, Firmer) for a `rewrite` request (`draft.<intent id>`). Kept one hour.
public struct DraftText: SyncRecord, Hashable {
    public static let kind = RecordKind.draft
    public static let lifetime: TimeInterval = 3600

    public var intent: UUID
    public var text: String
    public var hasGap: Bool

    public init(intent: UUID, text: String, hasGap: Bool = false) { self.intent = intent; self.text = text; self.hasGap = hasGap }

    public var recordID: String { intent.uuidString }

    enum CodingKeys: String, CodingKey { case intent, text, hasGap }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        intent = try c.decode(UUID.self, forKey: .intent)
        text = try c.value(.text, or: "")
        hasGap = try c.value(.hasGap, or: false)
    }
}

/// A content-free marker for the opt-in notification (slice 10): an agent is waiting. Kept one hour.
public struct Nudge: SyncRecord, Hashable {
    public static let kind = RecordKind.nudge
    public static let lifetime: TimeInterval = 3600

    /// The waiting question's id, so the phone can open it. Nothing else.
    public var question: String
    public var at: Date

    public init(question: String, at: Date) { self.question = question; self.at = at }

    public var recordID: String { question }
}
