// What Counterphase knows (docs/proposals/2026-12-03-knowledge-and-teaching.md, build slice 1). Typed, local,
// inspectable records instead of a growing free-text memory. Every record shares one envelope (what it says in a plain
// sentence, its scope, its state, where it came from, when it was made and last confirmed, how sure it is, examples
// and the record it replaced); the kind-specific part sits beside it. The store keeps an append-only revision of every
// change, which gives history and undo.
//
//   rule      scope, condition, effect, fallback ("UnHerd: worth reading only when it links to a writer in…")
//   list      a named list of entities ("Writers I like")
//   interest  a person, writer, topic or project with aliases
//   silence   a scoped "stop lifting for X"
//   fact, guidance  stored now, used later (slice 2)
//   style     the owner's writing style for one language, learned from replies they sent (`StyleBody`, id "style:<lang>")

import Foundation

public enum KnowledgeKind: String, Codable, Sendable, CaseIterable {
    case rule, list, interest, silence, fact, guidance, style

    public var title: String {
        switch self {
        case .rule: "Rule"
        case .list: "List"
        case .interest: "Interest"
        case .silence: "Silence"
        case .fact: "Fact"
        case .guidance: "Guidance"
        case .style: "Writing style"
        }
    }
}

public enum KnowledgeState: String, Codable, Sendable, CaseIterable {
    case proposed, active, paused, retired
}

/// Where a record came from. `told` and `chip` are the reader's own words; `rule` was created by a rule (a list's
/// members, say); `behaviour`, `contacts` and `inferred` were noticed, and look different on the knowledge page.
public enum KnowledgeOrigin: String, Codable, Sendable, CaseIterable {
    case told, chip, rule, behaviour, contacts, inferred, file

    public var isInferred: Bool { self == .behaviour || self == .contacts || self == .inferred }

    public var label: String {
        switch self {
        case .told: "you told it"
        case .chip: "you set it"
        case .rule: "from a rule"
        case .behaviour: "noticed from what you read"
        case .contacts: "from your contacts"
        case .inferred: "inferred"
        case .file: "from a file"
        }
    }
}

/// What a record applies to. Narrower scopes win over wider ones.
public struct KnowledgeScope: Codable, Sendable, Hashable {
    public enum Kind: String, Codable, Sendable, CaseIterable {
        /// One mail, by Message-ID (or "id:<n>" when it has none).
        case item
        /// One sender, by lower-cased address.
        case sender
        /// One mailing list, by normalised List-Id.
        case list
        /// Every newsletter and list mail.
        case newsletters
        /// Everything.
        case all
    }

    public var kind: Kind
    /// The address, List-Id or Message-ID; empty for newsletters and all.
    public var key: String
    /// How it reads ("UnHerd", "this mail").
    public var label: String

    public init(_ kind: Kind, key: String = "", label: String = "") {
        self.kind = kind; self.key = key; self.label = label
    }

    public static let all = KnowledgeScope(.all, label: "everything")
    public static let newsletters = KnowledgeScope(.newsletters, label: "all newsletters")

    /// Item 4, sender or list 3, newsletters 2, all 1.
    public var narrowness: Int {
        switch kind {
        case .item: 4
        case .sender, .list: 3
        case .newsletters: 2
        case .all: 1
        }
    }

    public func matches(_ s: KnownMail) -> Bool {
        switch kind {
        case .all: true
        case .newsletters: s.bulk || s.category == .newsletter
        case .sender: !key.isEmpty && s.sender == key
        case .list: !key.isEmpty && s.listId == key
        case .item: !key.isEmpty && s.itemKey == key
        }
    }

    /// "UnHerd", "all newsletters", "this mail".
    public var display: String {
        if !label.isEmpty { return label }
        switch kind {
        case .item: return "this mail"
        case .sender, .list: return key
        case .newsletters: return "all newsletters"
        case .all: return "everything"
        }
    }
}

/// One person or writer in a list, with the other ways their name is written.
public struct KnowledgeEntity: Codable, Sendable, Hashable {
    public var name: String
    public var aliases: [String]
    public init(name: String, aliases: [String] = []) { self.name = name; self.aliases = aliases }

    /// "Rowan Vale" → "rowan-vale": how article and author URLs usually spell the name.
    public var slugs: [String] {
        ([name] + aliases).map(KnowledgeText.slug).filter { $0.count >= 4 && $0.contains("-") }
    }
}

public enum InterestCategory: String, Codable, Sendable, CaseIterable {
    case person, writer, topic, project

    /// The tail of a suggestion's reason: "a writer you like".
    public var phrase: String {
        switch self {
        case .person: "someone you follow"
        case .writer: "a writer you like"
        case .topic: "a topic you follow"
        case .project: "a project of yours"
        }
    }
}

/// What a rule looks for. Codes match the proposal schema.
public enum RuleCondition: Codable, Sendable, Hashable {
    /// Every mail in scope.
    case always
    /// A link to a piece by someone in the list: the link's text or an adjacent byline names them, or the link's path
    /// carries their slug. Footer, advert, quote and sign-off links never count.
    case linksToAuthorIn(list: String)
    /// Someone in the list, or the interest, is named anywhere (subject, sender, author, links, text).
    case mentions(list: String)

    enum CodingKeys: String, CodingKey { case type, list }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let list = try c.decodeIfPresent(String.self, forKey: .list) ?? ""
        switch try c.decode(String.self, forKey: .type) {
        case "links_to_author_in": self = .linksToAuthorIn(list: list)
        case "mentions": self = .mentions(list: list)
        default: self = .always
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .always: try c.encode("always", forKey: .type)
        case .linksToAuthorIn(let l): try c.encode("links_to_author_in", forKey: .type); try c.encode(l, forKey: .list)
        case .mentions(let l): try c.encode("mentions", forKey: .type); try c.encode(l, forKey: .list)
        }
    }

    /// The list or interest record the condition names, if any.
    public var target: String? {
        switch self {
        case .always: nil
        case .linksToAuthorIn(let l), .mentions(let l): l
        }
    }
}

/// When the condition is not met, or cannot be checked: hold the mail back, or leave it to the usual sorting.
public enum RuleFallback: String, Codable, Sendable, CaseIterable {
    case held, usual
}

public struct RuleBody: Codable, Sendable, Hashable {
    public var condition: RuleCondition
    /// Mail: the lane when the condition holds (exact rules). Other destinations ignore it.
    public var effect: Lane
    public var fallback: RuleFallback
    // What you've taught (3 December 2026, TaughtRules.swift). All optional, so rules saved before read as Mail rules
    // on their envelope's scope, with an exact lane.
    /// Where the rule applies; nil is Mail.
    public var destination: RuleDestination?
    /// What it is about; nil reads the envelope's scope.
    public var targets: [RuleTarget]?
    /// More, Less or Never; nil reads the lane.
    public var verb: RuleEffect?
    /// Mail: place in `effect`'s lane rather than one step up or down.
    public var exact: Bool?
    /// After this it no longer applies.
    public var expires: Timestamp?
    /// Moves on every edit; fired counts are kept per revision.
    public var rev: Int?
    public var updated: Timestamp?
    /// A cue rule (7 December 2026, RuleCues.swift): it changes a cue on the item ("no Leave by"), never where it shows.
    public var cue: RuleCue?
    /// The owner's own words, when they typed some.
    public var note: String?
    /// Where a migrated rule came from ("thumb", "star", "mute"…).
    public var legacy: String?
    /// The item's chips when the rule was made, so Settings edits with the same chips.
    public var choices: [RuleTarget]?
    /// Mail, Show (4 December 2026): where matching mail shows at least (Matters now, Worth reading), or the Reading
    /// list. Nil for every rule made before, so More keeps moving mail one lane up.
    public var place: MailPlace?
    /// A rule on a repeating event (8 December 2026, EventWeekdays.swift): the weekdays it stays on (1 Sunday … 7
    /// Saturday). The rule applies on the other days only ("Only on Wednesdays"). Nil: every day.
    public var days: [Int]?
    /// The weekdays the series repeated on when the rule was made, so Settings edits with the same toggles.
    public var seriesDays: [Int]?
    public init(condition: RuleCondition, effect: Lane, fallback: RuleFallback = .held) {
        self.condition = condition; self.effect = effect; self.fallback = fallback
    }
}

public struct ListBody: Codable, Sendable, Hashable {
    public var name: String
    public var members: [KnowledgeEntity]
    /// What the members are, for the suggestion's reason ("a writer you like").
    public var category: InterestCategory
    public init(name: String, members: [KnowledgeEntity] = [], category: InterestCategory = .writer) {
        self.name = name; self.members = members; self.category = category
    }
}

public struct InterestBody: Codable, Sendable, Hashable {
    public var name: String
    public var category: InterestCategory
    public var aliases: [String]
    public init(name: String, category: InterestCategory, aliases: [String] = []) {
        self.name = name; self.category = category; self.aliases = aliases
    }
}

/// "Stop lifting": within its scope, no suggestion for the target (an interest, or one list member by name), or for
/// anything when the target is empty.
public struct SilenceBody: Codable, Sendable, Hashable {
    /// The interest or list record id; nil silences every lift in scope.
    public var target: String?
    /// The member's name within a list (folded); nil for the whole interest or list.
    public var member: String?
    public var name: String
    public init(target: String? = nil, member: String? = nil, name: String = "") {
        self.target = target; self.member = member; self.name = name
    }
}

/// A mail the record was taught from or matched. Only what the knowledge page shows.
public struct KnowledgeExample: Codable, Sendable, Hashable {
    public var mid: String
    public var subject: String
    public var ts: Timestamp
    public init(mid: String, subject: String, ts: Timestamp) { self.mid = mid; self.subject = subject; self.ts = ts }
}

/// One record. The envelope is shared; exactly one body is set, matching `kind` (fact and guidance need none).
public struct KnowledgeRecord: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var kind: KnowledgeKind
    /// The record in one plain sentence.
    public var says: String
    public var scope: KnowledgeScope
    public var state: KnowledgeState
    public var origin: KnowledgeOrigin
    public var created: Timestamp
    public var confirmed: Timestamp?
    /// 1 for anything the reader said; lower for what was noticed.
    public var confidence: Double
    public var examples: [KnowledgeExample]
    /// The record this one replaced, if any.
    public var replaces: String?

    public var rule: RuleBody?
    public var list: ListBody?
    public var interest: InterestBody?
    public var silence: SilenceBody?
    public var style: StyleBody?

    public init(id: String, kind: KnowledgeKind, says: String, scope: KnowledgeScope = .all, state: KnowledgeState = .active,
                origin: KnowledgeOrigin = .told, created: Timestamp, confirmed: Timestamp? = nil, confidence: Double = 1,
                examples: [KnowledgeExample] = [], replaces: String? = nil, rule: RuleBody? = nil, list: ListBody? = nil,
                interest: InterestBody? = nil, silence: SilenceBody? = nil, style: StyleBody? = nil) {
        self.id = id; self.kind = kind; self.says = says; self.scope = scope; self.state = state; self.origin = origin
        self.created = created; self.confirmed = confirmed ?? created; self.confidence = confidence; self.examples = examples
        self.replaces = replaces; self.rule = rule; self.list = list; self.interest = interest; self.silence = silence
        self.style = style
    }

    public var isActive: Bool { state == .active }

    /// A new id: the kind's letter and a random tail ("r-3f9a1c2b").
    public static func newID(_ kind: KnowledgeKind) -> String {
        let tail = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(10)
        return String(kind.rawValue.prefix(1)) + "-" + tail
    }

    /// The name a list or interest goes by.
    public var name: String {
        list?.name ?? interest?.name ?? silence?.name ?? says
    }
}

// MARK: - The item a record is checked against

/// What the knowledge layer knows about one mail: enough to scope, match and explain, never the body itself.
public struct KnownMail: Sendable, Hashable {
    public var id: Int64
    /// The Message-ID, or "id:<n>".
    public var itemKey: String
    /// Lower-cased sender address.
    public var sender: String
    public var senderName: String
    /// Normalised List-Id, or "".
    public var listId: String
    public var bulk: Bool
    public var category: MailCategory
    public var subject: String
    public var ts: Timestamp
    /// Facts stored at ingest (links, byline); nil when the body was never seen.
    public var facts: MailFacts?
    /// What the alias index found in it.
    public var mentions: [MentionHit]
    /// A note you sent yourself (`Pipeline.isNoteToSelf`): its sender chip reads "From you".
    public var noteToSelf = false

    public init(id: Int64, itemKey: String, sender: String, senderName: String = "", listId: String = "", bulk: Bool = false,
                category: MailCategory = .other, subject: String = "", ts: Timestamp = 0, facts: MailFacts? = nil,
                mentions: [MentionHit] = []) {
        self.id = id; self.itemKey = itemKey; self.sender = sender.lowercased(); self.senderName = senderName
        self.listId = listId; self.bulk = bulk; self.category = category; self.subject = subject; self.ts = ts
        self.facts = facts; self.mentions = mentions
    }

    public static func itemKey(mid: String, id: Int64) -> String { mid.isEmpty ? "id:\(id)" : mid }
}

extension KnowledgeRecord {
    /// The read-only interest that stands for the owner: their handles, so a mail naming one "mentions you". Built from
    /// "Your accounts", never stored.
    public static let ownerID = "you:me"
}
