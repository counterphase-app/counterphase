// Counterphase shared contracts. Owner: orchestrator. Every Counterphase target depends on these; change them only
// through the orchestrator. Field names follow the prototype (tools/nc) so golden JSON decodes unchanged.

import Foundation

/// Seconds since 1970, as stored by the prototype. Plain integers keep golden files and SQLite identical.
public typealias Timestamp = Int

public enum MailCategory: String, Codable, Sendable, CaseIterable {
    case receipt, delivery, notification, newsletter, promotion, other
}

/// The broad family a mail belongs to, which sets its quiet tint and chip.
public enum ItemKind: String, Codable, Sendable { case content, shopping, notification, people }

public enum Needs: String, Codable, Sendable { case reply, action, none }

/// Freshness, from tools/nc/nclib/tiers.py: what shows as a card, a row, or one collapsed line.
public enum Tier: String, Codable, Sendable { case new, recent, earlier, held, heldOld = "held_old" }

/// One inbox mail as every screen sees it. Mirrors `matters._item` in the prototype.
public struct MailItem: Codable, Sendable, Identifiable, Hashable {
    public var id: Int64
    public var mid: String
    public var account: String
    public var from: String
    public var addr: String
    public var subject: String
    public var ts: Timestamp
    public var unread: Bool
    public var pinned: Bool
    public var replied: Bool
    public var inbox: Bool
    public var category: MailCategory
    public var kind: ItemKind
    public var matters: Bool
    public var why: String
    public var needs: Needs
    public var action: String
    public var summary: String
    public var summarised: Bool
    public var snippet: String
    public var files: [String]
    public var later: Timestamp?
    public var tier: Tier
    public var todo: Bool
    /// Rules revision 2 (`Lanes.swift`): the lane, how sure the rules are, and the facts behind it. `matters` is
    /// `lane == .needsYou` (and not hidden until later). Revision 1 items carry the lane their Boolean implies.
    public var lane: Lane
    public var confidence: TriageConfidence
    public var evidence: [String]
    /// Strong bulk evidence in the headers (a list, a newsletter): feedback offers "Future issues from this list".
    public var bulk: Bool
    /// The filed folder (or Gmail label) this mail shows from, as the server names it; nil for the inbox itself
    /// (3 December 2026). The feed shows it as a faint "in Newsletters".
    public var folder: String? = nil
    /// Gmail mail shown through a user label: Archive cannot move it (only the Inbox label may change). Not encoded.
    public var filedByLabel = false
    /// What Counterphase knows (3 December 2026): lifted by an interest as a marked suggestion, not by a rule or the
    /// usual sorting. Not encoded.
    public var suggested = false
    /// The records behind the why line, so "Why here" can link to them. Not encoded.
    public var knowledge: [KnowledgeReason] = []
    /// A note you sent yourself (rules revision 2, `Pipeline.isNoteToSelf`): teaching offers "From you". Not encoded.
    public var noteToSelf = false
    /// An explicit Show rule targeting this specific mail (`Just this one`): bypasses the Worth reading cap,
    /// one-per-sender limit and age cutoff so it leaves Held back. Not encoded.
    public var explicitShow = false
    /// An explicit Show rule targeting this sender, list or author: the newest mail from them within the week
    /// bypasses the Worth reading row cap (still one per sender) so clicking Show moves it out of Held back. Not encoded.
    public var explicitShowSource = false
    /// Outbound message sent by the owner (shown as "You" in conversations and "To …" in Sent search). Not encoded.
    public var mine = false
    /// Display recipients for outbound messages ("kyle@example.com"). Not encoded.
    public var toLine = ""

    enum CodingKeys: String, CodingKey {
        case id, mid, from, addr, ts, unread, pinned, replied, inbox, kind, matters, why, needs, action, summary, summarised,
             snippet, files, later, tier, todo, lane, evidence, bulk, folder
        case account = "acct", subject = "subj", category = "cat", confidence = "conf"
    }

    public init(id: Int64, mid: String = "", account: String = "", from: String, addr: String = "", subject: String, ts: Timestamp,
                unread: Bool = true, pinned: Bool = false, replied: Bool = false, inbox: Bool = true, category: MailCategory = .other,
                kind: ItemKind = .people, matters: Bool = false, why: String = "", needs: Needs = .none, action: String = "",
                summary: String = "", summarised: Bool = false, snippet: String = "", files: [String] = [], later: Timestamp? = nil,
                tier: Tier = .held, todo: Bool = false, lane: Lane? = nil, confidence: TriageConfidence = .medium,
                evidence: [String] = [], bulk: Bool = false) {
        self.id = id; self.mid = mid; self.account = account; self.from = from; self.addr = addr; self.subject = subject
        self.ts = ts; self.unread = unread; self.pinned = pinned; self.replied = replied; self.inbox = inbox
        self.category = category; self.kind = kind; self.matters = matters; self.why = why; self.needs = needs
        self.action = action; self.summary = summary; self.summarised = summarised; self.snippet = snippet; self.files = files
        self.later = later; self.tier = tier; self.todo = todo
        self.lane = lane ?? (matters ? .needsYou : .held); self.confidence = confidence; self.evidence = evidence; self.bulk = bulk
    }

    /// The prototype's JSON has no lane: it follows from `matters`.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id); mid = try c.decode(String.self, forKey: .mid)
        account = try c.decode(String.self, forKey: .account); from = try c.decode(String.self, forKey: .from)
        addr = try c.decode(String.self, forKey: .addr); subject = try c.decode(String.self, forKey: .subject)
        ts = try c.decode(Timestamp.self, forKey: .ts); unread = try c.decode(Bool.self, forKey: .unread)
        pinned = try c.decode(Bool.self, forKey: .pinned); replied = try c.decode(Bool.self, forKey: .replied)
        inbox = try c.decode(Bool.self, forKey: .inbox); category = try c.decode(MailCategory.self, forKey: .category)
        kind = try c.decode(ItemKind.self, forKey: .kind); matters = try c.decode(Bool.self, forKey: .matters)
        why = try c.decode(String.self, forKey: .why); needs = try c.decode(Needs.self, forKey: .needs)
        action = try c.decode(String.self, forKey: .action); summary = try c.decode(String.self, forKey: .summary)
        summarised = try c.decode(Bool.self, forKey: .summarised); snippet = try c.decode(String.self, forKey: .snippet)
        files = try c.decode([String].self, forKey: .files); later = try c.decodeIfPresent(Timestamp.self, forKey: .later)
        tier = try c.decode(Tier.self, forKey: .tier); todo = try c.decode(Bool.self, forKey: .todo)
        lane = try c.decodeIfPresent(Lane.self, forKey: .lane) ?? (matters ? .needsYou : .held)
        confidence = try c.decodeIfPresent(TriageConfidence.self, forKey: .confidence) ?? .medium
        evidence = try c.decodeIfPresent([String].self, forKey: .evidence) ?? []
        bulk = try c.decodeIfPresent(Bool.self, forKey: .bulk) ?? false
        folder = try c.decodeIfPresent(String.self, forKey: .folder)
    }

    /// Worth reading and still under a week old (or explicitly shown for this mail): the Worth reading section's
    /// candidates (before its budget).
    public var isWorthReading: Bool {
        lane == .worthReading && later == nil && (explicitShow ? (tier == .held || tier == .heldOld) : (!replied && tier == .held))
    }
}

/// One open reminder, shaped like `reminders.view` in the prototype.
public struct ReminderItem: Codable, Sendable, Identifiable, Hashable {
    public var id: String
    public var title: String
    public var list: String
    public var due: Timestamp?
    public var dueText: String
    public var created: Timestamp?
    public var note: String
    public var repeats: Bool
    public var matters: Bool
    public var rank: Int
    public var why: String
    public var later: Timestamp?
    public var tier: Tier

    enum CodingKeys: String, CodingKey {
        case id, title, list, due, created, note, repeats, matters, rank, why, later, tier
        case dueText = "due_text"
    }

    public init(id: String, title: String, list: String = "", due: Timestamp? = nil, dueText: String = "", created: Timestamp? = nil,
                note: String = "", repeats: Bool = false, matters: Bool = false, rank: Int = 9, why: String = "",
                later: Timestamp? = nil, tier: Tier = .held) {
        self.id = id; self.title = title; self.list = list; self.due = due; self.dueText = dueText; self.created = created
        self.note = note; self.repeats = repeats; self.matters = matters; self.rank = rank; self.why = why; self.later = later
        self.tier = tier
    }
}

// MARK: - Classifiers

/// Which classifier produced a row, e.g. "rules/v1", "gliner2.5-decide-4bit/v1", "openai-decisions/gpt-6-luna".
public struct ClassifierID: RawRepresentable, Codable, Sendable, Hashable, CustomStringConvertible {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ raw: String) { rawValue = raw }
    public var description: String { rawValue }
}

/// What a classifier may see: the shortest useful excerpt. Never the whole mailbox, never another account.
public struct ClassifierInput: Codable, Sendable, Hashable {
    public var id: Int64
    public var from: String
    public var subject: String
    /// Cleaned text, at most 700 characters.
    public var text: String
    /// Rules revision 2: "Bulk: yes (mailing list) · …" from the headers (`BulkVerdict.promptLine`), nil or "" for none.
    public var headerFacts: String?
    public init(id: Int64, from: String, subject: String, text: String, headerFacts: String? = nil) {
        self.id = id; self.from = from; self.subject = subject; self.text = String(text.prefix(700))
        self.headerFacts = headerFacts.flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// Versioned questions with their allowed labels. The rules read answers by question and label, never by source.
public struct QuestionSet: Codable, Sendable, Hashable {
    public var version: String
    public var questions: [String: [String]]

    public static let v1 = QuestionSet(version: "v1", questions: [
        "sender": ["person", "school", "kids_activity", "home", "work", "public_or_health", "shop", "writer", "app", "money", "other"],
        "needs": ["reply", "action", "none"],
        "category": ["personal", "newsletter", "notification", "promotion", "receipt", "delivery", "other"],
        "commercial": ["yes", "no"],
    ])
}

/// Answers as probabilities per label; a question the model would not answer is an abstention with a reason.
public struct Classification: Codable, Sendable, Hashable {
    public var classifier: ClassifierID
    public var questionSet: String
    public var modelRevision: String
    public var answers: [String: [String: Double]]
    public var abstained: [String: String]
    public var latencyMs: Int

    public init(classifier: ClassifierID, questionSet: String, modelRevision: String, answers: [String: [String: Double]],
                abstained: [String: String] = [:], latencyMs: Int) {
        self.classifier = classifier; self.questionSet = questionSet; self.modelRevision = modelRevision
        self.answers = answers; self.abstained = abstained; self.latencyMs = latencyMs
    }

    /// The most likely label for a question, or nil when the classifier abstained or did not answer.
    public func top(_ question: String) -> String? {
        answers[question]?.max { $0.value < $1.value }?.key
    }
}

public protocol Classifier: Sendable {
    var id: ClassifierID { get }
    /// True when nothing leaves this Mac. A non-local classifier needs the user's consent before it is built.
    var isLocal: Bool { get }
    func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification
}
