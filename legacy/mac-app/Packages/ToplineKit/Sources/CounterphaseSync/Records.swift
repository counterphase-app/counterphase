// What the Mac and the iPhone companion exchange (docs/ios-companion.md; proposal docs/proposals/2026-12-03-ios-companion.md).
// The Mac writes what it computed (BriefSnapshot, ReadingSnapshot); both devices append ActionIntents; the Mac answers
// each intent once with an ActionAck. Every record travels sealed (Sealing.swift), so a transport only ever sees blobs.
//
// Versioning: `SyncSchema.current` is written into every envelope. A reader opens any schema up to its own and refuses a
// newer one plainly, so an old phone never misreads a newer Mac. Fields are only ever added, as optionals or with a
// default; a rename or a change of meaning needs a new schema number. Foundation only: both apps link this.

import Foundation

public enum SyncSchema {
    /// Schema 1 is the original layout. Schema 2 length-prefixes the record ID in the envelope's authenticated data.
    public static let current = 2
}

/// The kinds of record, one folder (or CloudKit record name prefix) each. New kinds are additive: an envelope whose kind
/// this build does not know fails to decode as an `Envelope`, and every transport skips it.
public enum RecordKind: String, Codable, Sendable, CaseIterable {
    case briefSnapshot = "brief"
    case readingSnapshot = "reading"
    case actionIntent = "intent"
    case actionAck = "ack"
    case device = "device"
    // 6 December 2026 (plan §2.3).
    case mailSnapshot = "mail"
    case agentsSnapshot = "agents"
    case readingText = "text"
    case thread = "thread"
    case answer = "answer"
    case draft = "draft"
    case nudge = "nudge"
}

/// A sync record: a kind, and an id that is stable for what it describes (a snapshot keeps one id and is replaced).
public protocol SyncRecord: Codable, Sendable {
    static var kind: RecordKind { get }
    var recordID: String { get }
}

// MARK: - Devices

public struct DeviceInfo: SyncRecord, Hashable {
    public static let kind = RecordKind.device

    public enum Platform: String, LenientEnum { case mac, iPhone, iPad, unknown; public static let fallback = Platform.unknown }

    /// A random id made once per install; never a hardware identifier.
    public var id: String
    /// What the owner called the device ("Marc's MacBook Air"), shown as "Updated 07:40 from …".
    public var name: String
    public var platform: Platform
    public var appVersion: String
    /// The newest schema this device reads and writes.
    public var schema: Int
    public var lastSeen: Date

    /// Whether this device publishes (one Mac publishes; plan §2.4, "More than one Mac"). Phones say false.
    public var publishes: Bool

    public init(id: String, name: String, platform: Platform, appVersion: String, schema: Int = SyncSchema.current, lastSeen: Date,
                publishes: Bool = false) {
        self.id = id; self.name = name; self.platform = platform; self.appVersion = appVersion; self.schema = schema; self.lastSeen = lastSeen
        self.publishes = publishes
    }

    enum CodingKeys: String, CodingKey { case id, name, platform, appVersion, schema, lastSeen, publishes }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.value(.name, or: "")
        platform = try c.value(.platform, or: .unknown)
        appVersion = try c.value(.appVersion, or: "")
        schema = try c.value(.schema, or: 1)
        lastSeen = try c.decode(Date.self, forKey: .lastSeen)
        publishes = try c.value(.publishes, or: false)
    }

    public var recordID: String { id }
}

// MARK: - The Brief

/// One mail as the Brief shows it. No bodies and no addresses by default: sender name, subject, Counterphase's one line.
public struct MailCard: Codable, Sendable, Hashable, Identifiable {
    /// Which of Mail's places the card comes from.
    public enum Place: String, LenientEnum, CaseIterable {
        case needsYou, worthReading, held
        /// A place a newer Mac added. The phone shows the card without a lane colour.
        case unknown
        public static let fallback = Place.unknown
    }

    /// A hash of the account and the Message-ID (`MailCardID.make`), never the Mac's row number.
    public var id: String
    public var from: String
    public var subject: String
    /// What Counterphase says about it: the summary when there is one, else the reason it is here.
    public var line: String
    public var place: Place
    public var received: Date
    public var needsReply: Bool
    public var unread: Bool
    /// The Mac's own reason line ("Why" on a held row). Empty when there is none.
    public var why: String
    /// Up to 280 characters of plain text, only when the owner allows mail text on the phone (plan §6); nil otherwise.
    public var excerpt: String?
    /// At most two reply drafts the Mac finished, greeting and closing included: what a chip sends is exactly this.
    public var replies: [ReplyChip]
    /// The greeting and closing the Mac would use, to start a typed reply.
    public var frame: ReplyFrame?

    public static let excerptCap = 280
    public static let repliesCap = 2

    public init(id: String, from: String, subject: String, line: String, place: Place, received: Date,
                needsReply: Bool = false, unread: Bool = true, why: String = "", excerpt: String? = nil,
                replies: [ReplyChip] = [], frame: ReplyFrame? = nil) {
        self.id = id; self.from = from; self.subject = subject; self.line = line; self.place = place
        self.received = received; self.needsReply = needsReply; self.unread = unread; self.why = why
        self.excerpt = excerpt.map { String($0.prefix(Self.excerptCap)) }
        self.replies = Array(replies.prefix(Self.repliesCap)); self.frame = frame
    }

    enum CodingKeys: String, CodingKey { case id, from, subject, line, place, received, needsReply, unread, why, excerpt, replies, frame }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        from = try c.value(.from, or: "")
        subject = try c.value(.subject, or: "")
        line = try c.value(.line, or: "")
        place = try c.value(.place, or: .unknown)
        received = try c.decode(Date.self, forKey: .received)
        needsReply = try c.value(.needsReply, or: false)
        unread = try c.value(.unread, or: true)
        why = try c.value(.why, or: "")
        excerpt = try c.decodeIfPresent(String.self, forKey: .excerpt)
        replies = try c.value(.replies, or: [])
        frame = try c.decodeIfPresent(ReplyFrame.self, forKey: .frame)
    }
}

/// A reply the Mac drafted, as a chip on the phone. `body` is the whole message; `hasGap` is true when it still holds an
/// unfilled `[gap]`, and then the chip opens the editor instead of sending.
public struct ReplyChip: Codable, Sendable, Hashable {
    public var label: String
    public var body: String
    public var hasGap: Bool

    public init(label: String, body: String, hasGap: Bool = false) { self.label = label; self.body = body; self.hasGap = hasGap }
}

public struct ReplyFrame: Codable, Sendable, Hashable {
    public var greeting: String
    public var closing: String
    public init(greeting: String, closing: String) { self.greeting = greeting; self.closing = closing }
}

public struct EventCard: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var start: Date
    public var end: Date
    public var location: String
    /// The calendar's colour as #RRGGBB, or empty.
    public var color: String
    /// EventKit's `calendarItemExternalIdentifier`, shared across devices for synced calendars; the phone matches its own
    /// EventKit copy by this and the start (plan §3.1). Empty when the Mac has none.
    public var externalID: String
    /// What only the Mac knows about it (prep notes). The phone's own copy decides whether and when it happens.
    public var prep: String

    public init(id: String, title: String, start: Date, end: Date, location: String = "", color: String = "",
                externalID: String = "", prep: String = "") {
        self.id = id; self.title = title; self.start = start; self.end = end; self.location = location; self.color = color
        self.externalID = externalID; self.prep = prep
    }

    enum CodingKeys: String, CodingKey { case id, title, start, end, location, color, externalID, prep }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.value(.title, or: "")
        start = try c.decode(Date.self, forKey: .start)
        end = try c.decode(Date.self, forKey: .end)
        location = try c.value(.location, or: "")
        color = try c.value(.color, or: "")
        externalID = try c.value(.externalID, or: "")
        prep = try c.value(.prep, or: "")
    }
}

public struct ReminderCard: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var list: String
    public var due: Date?
    /// EventKit's external identifier, for the phone's merge. Empty when the Mac has none.
    public var externalID: String

    public init(id: String, title: String, list: String, due: Date? = nil, externalID: String = "") {
        self.id = id; self.title = title; self.list = list; self.due = due; self.externalID = externalID
    }

    enum CodingKeys: String, CodingKey { case id, title, list, due, externalID }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.value(.title, or: "")
        list = try c.value(.list, or: "")
        due = try c.decodeIfPresent(Date.self, forKey: .due)
        externalID = try c.value(.externalID, or: "")
    }
}

/// A personal agent waiting on the owner: the question and, when it offered them, the answers to pick from.
public struct AgentQuestionCard: Codable, Sendable, Hashable, Identifiable {
    /// A question can be answered from the phone; an approval or a secret request never can (plan §3.3).
    public enum Kind: String, LenientEnum {
        case question, approval, secret, unknown
        public static let fallback = Kind.unknown
    }

    public var id: String
    public var agent: String
    public var question: String
    public var choices: [String]
    public var asked: Date
    public var kind: Kind
    /// The Mac has a reply route for it (T3 Code with Allow replies on, a Runs API, a posted question with options).
    /// Chips appear only when true, and the Mac checks again before it answers.
    public var answerable: Bool
    /// The route takes free text as well as the choices.
    public var takesText: Bool
    /// The agent's own request id, for the Mac's reply route.
    public var requestID: String
    public var model: String
    public var project: String
    /// For an approval: exactly what would run, read-only. For a secret request: its label and nothing else.
    public var detail: String
    /// False for a question guessed from a transcript: shown as New, without chips.
    public var confirmed: Bool

    public init(id: String, agent: String, question: String, choices: [String] = [], asked: Date, kind: Kind = .question,
                answerable: Bool = false, takesText: Bool = false, requestID: String = "", model: String = "",
                project: String = "", detail: String = "", confirmed: Bool = true) {
        self.id = id; self.agent = agent; self.question = question; self.choices = choices; self.asked = asked
        self.kind = kind; self.answerable = answerable; self.takesText = takesText; self.requestID = requestID
        self.model = model; self.project = project; self.detail = detail; self.confirmed = confirmed
    }

    /// What the phone may offer: chips only for a confirmed question the Mac can route. Approvals and secrets never.
    public var showsChips: Bool { kind == .question && answerable && confirmed }

    enum CodingKeys: String, CodingKey {
        case id, agent, question, choices, asked, kind, answerable, takesText, requestID, model, project, detail, confirmed
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        agent = try c.value(.agent, or: "")
        question = try c.value(.question, or: "")
        choices = try c.value(.choices, or: [])
        asked = try c.decode(Date.self, forKey: .asked)
        kind = try c.value(.kind, or: .question)
        answerable = try c.value(.answerable, or: false)
        takesText = try c.value(.takesText, or: false)
        requestID = try c.value(.requestID, or: "")
        model = try c.value(.model, or: "")
        project = try c.value(.project, or: "")
        detail = try c.value(.detail, or: "")
        confirmed = try c.value(.confirmed, or: true)
    }
}

/// The Mac's latest Brief. One record (`recordID` "current"), replaced on every compose; last writer wins by `composed`.
public struct BriefSnapshot: SyncRecord, Hashable {
    public static let kind = RecordKind.briefSnapshot
    public static let currentID = "current"

    /// When the Mac composed it, by the Mac's clock. The phone shows "Updated 07:40 from your Mac".
    public var composed: Date
    /// The Mac that wrote it (`DeviceInfo.id`).
    public var device: String
    public var greeting: String
    public var mail: [MailCard]
    /// New mail beyond the Brief's cap.
    public var mailMore: Int
    public var events: [EventCard]
    public var reminders: [ReminderCard]
    public var questions: [AgentQuestionCard]
    /// Mail held back, and mail in Worth reading, for the closing line.
    public var held: Int
    public var worthReading: Int
    /// Mail the phone may triage: the Brief's own cards first, then the rest of Needs you and Worth reading (capped).
    /// No longer written once the Mac publishes a `MailSnapshot`; the phone falls back to it for an older Mac.
    public var triage: [MailCard]
    /// The owner's first name, for the phone's own greeting when the Mac's is from another part of the day.
    public var name: String
    /// Out there: up to three reading item ids, from the Brief's feed picks.
    public var outThere: [String]

    public static let outThereCap = 3

    public init(composed: Date, device: String, greeting: String, mail: [MailCard] = [], mailMore: Int = 0, events: [EventCard] = [],
                reminders: [ReminderCard] = [], questions: [AgentQuestionCard] = [], held: Int = 0, worthReading: Int = 0,
                triage: [MailCard] = [], name: String = "", outThere: [String] = []) {
        self.composed = composed; self.device = device; self.greeting = greeting; self.mail = mail; self.mailMore = mailMore
        self.events = events; self.reminders = reminders; self.questions = questions; self.held = held
        self.worthReading = worthReading; self.triage = triage; self.name = name
        self.outThere = Array(outThere.prefix(Self.outThereCap))
    }

    public var recordID: String { Self.currentID }

    /// Fields added after schema 1 decode with a default; `triage` is the example (absent → empty).
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        composed = try c.decode(Date.self, forKey: .composed)
        device = try c.decode(String.self, forKey: .device)
        greeting = try c.decodeIfPresent(String.self, forKey: .greeting) ?? ""
        mail = try c.decodeIfPresent([MailCard].self, forKey: .mail) ?? []
        mailMore = try c.decodeIfPresent(Int.self, forKey: .mailMore) ?? 0
        events = try c.decodeIfPresent([EventCard].self, forKey: .events) ?? []
        reminders = try c.decodeIfPresent([ReminderCard].self, forKey: .reminders) ?? []
        questions = try c.decodeIfPresent([AgentQuestionCard].self, forKey: .questions) ?? []
        held = try c.decodeIfPresent(Int.self, forKey: .held) ?? 0
        worthReading = try c.decodeIfPresent(Int.self, forKey: .worthReading) ?? 0
        triage = try c.decodeIfPresent([MailCard].self, forKey: .triage) ?? []
        name = try c.value(.name, or: "")
        outThere = try c.value(.outThere, or: [])
    }
}

// MARK: - Reading

/// Something saved to read: an article, a video, a mail kept for later, or a feed item from For you.
public struct ReadingItem: Codable, Sendable, Hashable, Identifiable {
    /// An unknown kind shows as an article.
    public enum Kind: String, LenientEnum { case article, video, mail, post; public static let fallback = Kind.article }
    /// An item on a shelf this build does not know is dropped from the snapshot (`ReadingSnapshot.init(from:)`).
    public enum Shelf: String, LenientEnum {
        case readingList, forYou, feeds, x, unknown
        public static let fallback = Shelf.unknown
    }

    public var id: String
    public var kind: Kind
    public var shelf: Shelf
    public var title: String
    public var source: String
    /// One line on what it is.
    public var gist: String
    public var minutes: Int?
    public var saved: Date
    public var url: URL?
    /// The readable text for offline reading, when the Mac sends it (kept small; nil otherwise). From 6 December 2026
    /// the text travels in its own `ReadingText` record and `hasText` says so.
    public var text: String?
    public var author: String
    /// A post's handle ("@bakes"), for X and Bluesky.
    public var handle: String
    /// Why Counterphase picked it, one line.
    public var why: String
    /// A `text.<id>` record exists for offline reading.
    public var hasText: Bool

    public init(id: String, kind: Kind, shelf: Shelf = .readingList, title: String, source: String, gist: String = "",
                minutes: Int? = nil, saved: Date, url: URL? = nil, text: String? = nil, author: String = "", handle: String = "",
                why: String = "", hasText: Bool = false) {
        self.id = id; self.kind = kind; self.shelf = shelf; self.title = title; self.source = source; self.gist = gist
        self.minutes = minutes; self.saved = saved; self.url = url; self.text = text
        self.author = author; self.handle = handle; self.why = why; self.hasText = hasText
    }

    enum CodingKeys: String, CodingKey { case id, kind, shelf, title, source, gist, minutes, saved, url, text, author, handle, why, hasText }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.value(.kind, or: .article)
        shelf = try c.value(.shelf, or: .readingList)
        title = try c.value(.title, or: "")
        source = try c.value(.source, or: "")
        gist = try c.value(.gist, or: "")
        minutes = try c.decodeIfPresent(Int.self, forKey: .minutes)
        saved = try c.decode(Date.self, forKey: .saved)
        url = try c.decodeIfPresent(URL.self, forKey: .url)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        author = try c.value(.author, or: "")
        handle = try c.value(.handle, or: "")
        why = try c.value(.why, or: "")
        hasText = try c.value(.hasText, or: false)
    }
}

/// The Reading list and For you, as the Mac last saw them. Same rules as the Brief snapshot.
public struct ReadingSnapshot: SyncRecord, Hashable {
    public static let kind = RecordKind.readingSnapshot
    public static let currentID = "current"

    public var composed: Date
    public var device: String
    public var items: [ReadingItem]

    public init(composed: Date, device: String, items: [ReadingItem]) {
        self.composed = composed; self.device = device; self.items = items
    }

    public var recordID: String { Self.currentID }

    enum CodingKeys: String, CodingKey { case composed, device, items }

    /// Items on a shelf this build does not know are dropped; the rest of the list stands.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        composed = try c.decode(Date.self, forKey: .composed)
        device = try c.value(.device, or: "")
        items = try c.value(.items, or: [ReadingItem]()).filter { $0.shelf != .unknown }
    }
}

// MARK: - Actions

/// What the owner did on the phone, for the Mac to carry out through its own actions. Each has an idempotency id: the
/// Mac applies it once, however many times it is delivered.
public struct ActionIntent: SyncRecord, Hashable, Identifiable {
    public static let kind = RecordKind.actionIntent

    /// The idempotency id, made on the phone when the owner acts.
    public var id: UUID
    public var created: Date
    /// The device that asked (`DeviceInfo.id`).
    public var device: String
    public var target: Target
    public var verb: Verb
    /// After this the Mac answers `expired` and does nothing. Set for irreversible verbs and requests (plan §4.1); nil means
    /// the reversible default, `created` + `IntentProcessor.maxAge`.
    public var notAfter: Date?
    /// When the card it acts on was composed. A conversation that moved on since then rejects an irreversible verb.
    public var basis: Date?

    public init(id: UUID = UUID(), created: Date, device: String, target: Target, verb: Verb, notAfter: Date? = nil, basis: Date? = nil) {
        self.id = id; self.created = created; self.device = device; self.target = target; self.verb = verb
        self.notAfter = notAfter; self.basis = basis
    }

    /// An intent with the default lifetime of its verb's class.
    public static func make(id: UUID = UUID(), created: Date, device: String, target: Target, verb: Verb, basis: Date? = nil) -> ActionIntent {
        let life = verb.lifetime
        return ActionIntent(id: id, created: created, device: device, target: target, verb: verb,
                            notAfter: verb.intentClass == .reversible ? nil : created.addingTimeInterval(life), basis: basis)
    }

    public var recordID: String { id.uuidString }

    /// When the Mac stops accepting it.
    public var deadline: Date { notAfter ?? created.addingTimeInterval(ActionIntent.Verb.reversibleLifetime) }

    public struct Target: Codable, Sendable, Hashable {
        public enum Kind: String, LenientEnum {
            case mail, reading, question
            // 6 December 2026.
            case agent, run, none
            case unknown
            public static let fallback = Kind.unknown
        }
        public var kind: Kind
        public var id: String
        public init(_ kind: Kind, _ id: String) { self.kind = kind; self.id = id }
    }

    /// How an intent is carried (plan §4.1).
    public enum IntentClass: String, Sendable, Hashable {
        /// Held on the phone for the 5-second Undo, then sent; applied once.
        case reversible
        /// Held, then sent; the Mac claims it before acting, so a confirmed Cancel on the phone is always true.
        case irreversible
        /// No side effects on the owner's data: no hold; the Mac claims it when it starts.
        case request
        /// A verb this build does not know.
        case unknown
    }

    /// The verbs. Encoded as `{"kind": …}` plus its fields, so a newer phone's verb decodes as `.unknown` on an older Mac
    /// (which then acknowledges it as unsupported) instead of failing the whole drain.
    public enum Verb: Codable, Sendable, Hashable {
        // Reversible.
        case archive
        case later(until: Date)
        case show
        case holdBack
        case save(url: URL, title: String)
        case done
        case teachFeed(less: Bool)
        case highlight(quote: String, note: String)
        case markDone
        // Irreversible.
        case reply(text: String)
        case answer(text: String)
        case dispatch(text: String)
        case handOff(agent: String, note: String)
        // Requests.
        case ask(text: String)
        case fetchThread
        case rewrite(text: String, tone: String)
        case unknown(String)

        public var kind: String {
            switch self {
            case .archive: "archive"
            case .later: "later"
            case .show: "show"
            case .holdBack: "holdBack"
            case .save: "save"
            case .done: "done"
            case .teachFeed: "teachFeed"
            case .highlight: "highlight"
            case .markDone: "markDone"
            case .reply: "reply"
            case .answer: "answer"
            case .dispatch: "dispatch"
            case .handOff: "handOff"
            case .ask: "ask"
            case .fetchThread: "fetchThread"
            case .rewrite: "rewrite"
            case .unknown(let k): k
            }
        }

        public var intentClass: IntentClass {
            switch self {
            case .archive, .later, .show, .holdBack, .save, .done, .teachFeed, .highlight, .markDone: .reversible
            case .reply, .answer, .dispatch, .handOff: .irreversible
            case .ask, .fetchThread, .rewrite: .request
            case .unknown: .unknown
            }
        }

        public static let reversibleLifetime: TimeInterval = 7 * 86_400
        public static let irreversibleLifetime: TimeInterval = 86_400

        /// How long the Mac accepts it after it was made (plan §4.1).
        public var lifetime: TimeInterval {
            switch self {
            case .ask: 2 * 3600
            case .fetchThread, .rewrite: 600
            default: intentClass == .irreversible ? Self.irreversibleLifetime : Self.reversibleLifetime
            }
        }

        enum CodingKeys: String, CodingKey { case kind, until, text, url, title, less, quote, note, agent, tone }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let kind = try c.decode(String.self, forKey: .kind)
            switch kind {
            case "archive": self = .archive
            case "later": self = .later(until: try c.decode(Date.self, forKey: .until))
            case "show": self = .show
            case "holdBack": self = .holdBack
            case "save": self = .save(url: try c.decode(URL.self, forKey: .url), title: try c.value(.title, or: ""))
            case "done": self = .done
            case "teachFeed": self = .teachFeed(less: try c.value(.less, or: true))
            case "highlight": self = .highlight(quote: try c.decode(String.self, forKey: .quote), note: try c.value(.note, or: ""))
            case "markDone": self = .markDone
            case "reply": self = .reply(text: try c.decode(String.self, forKey: .text))
            case "answer": self = .answer(text: try c.decode(String.self, forKey: .text))
            case "dispatch": self = .dispatch(text: try c.decode(String.self, forKey: .text))
            case "handOff": self = .handOff(agent: try c.decode(String.self, forKey: .agent), note: try c.value(.note, or: ""))
            case "ask": self = .ask(text: try c.decode(String.self, forKey: .text))
            case "fetchThread": self = .fetchThread
            case "rewrite": self = .rewrite(text: try c.decode(String.self, forKey: .text), tone: try c.value(.tone, or: ""))
            default: self = .unknown(kind)
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(kind, forKey: .kind)
            switch self {
            case .later(let until): try c.encode(until, forKey: .until)
            case .save(let url, let title): try c.encode(url, forKey: .url); try c.encode(title, forKey: .title)
            case .teachFeed(let less): try c.encode(less, forKey: .less)
            case .highlight(let quote, let note): try c.encode(quote, forKey: .quote); try c.encode(note, forKey: .note)
            case .reply(let text), .answer(let text), .dispatch(let text), .ask(let text): try c.encode(text, forKey: .text)
            case .handOff(let agent, let note): try c.encode(agent, forKey: .agent); try c.encode(note, forKey: .note)
            case .rewrite(let text, let tone): try c.encode(text, forKey: .text); try c.encode(tone, forKey: .tone)
            default: break
            }
        }
    }
}

/// Where an intent stands, in the clear on its envelope (plan §4.3): the phone writes `pending`; the Mac claims it, or the
/// phone withdraws it, by a conditional save. Whichever the server accepts first stands.
public enum IntentState: String, LenientEnum {
    case pending, claimed, withdrawn
    /// A state a newer build wrote. Never acted on.
    case unknown
    public static let fallback = IntentState.unknown
}

/// An intent's state and the device that set it (the claiming Mac, or the withdrawing phone).
public struct IntentStamp: Sendable, Hashable {
    public var state: IntentState
    public var by: String
    public init(_ state: IntentState, by: String) { self.state = state; self.by = by }
}

/// The Mac's answer to an intent: applied once, or why not. The phone clears the intent from its pending list on an ack.
public struct ActionAck: SyncRecord, Hashable {
    public static let kind = RecordKind.actionAck

    public enum Outcome: String, LenientEnum {
        /// Carried out now.
        case applied
        /// Seen before: carried out the first time, not again.
        case duplicate
        /// Understood but not possible (the card is unknown, the provider refused). The phone puts the card back.
        case rejected
        /// A verb this Mac does not know, or not yet.
        case unsupported
        /// Older than the Mac accepts (`notAfter`, or `IntentProcessor.maxAge`).
        case expired
        // 6 December 2026.
        /// Nothing to do: it was already so (the mail had left the inbox). The phone stays silent.
        case alreadyDone
        /// The phone withdrew it before the Mac claimed it: nothing was done.
        case withdrawn
        /// It may or may not have happened (a send cut off after bytes left). The phone says "Check on your Mac" and never
        /// offers to do it again.
        case uncertain
        /// An outcome a newer Mac wrote. The phone treats it as a rejection.
        case unknown
        public static let fallback = Outcome.unknown
    }

    public var intent: UUID
    public var outcome: Outcome
    /// One plain line for the phone ("Archived", "That mail is no longer in your inbox").
    public var message: String
    public var at: Date

    public init(intent: UUID, outcome: Outcome, message: String, at: Date) {
        self.intent = intent; self.outcome = outcome; self.message = message; self.at = at
    }

    public var recordID: String { intent.uuidString }
}

// MARK: - Ids

public enum MailCardID {
    /// A stable id for a mail across devices: a SHA-256 of the account and the Message-ID, 24 hex characters. The phone
    /// never learns the Mac's row numbers, and the id survives a rebuilt index.
    public static func make(account: String, messageID: String) -> String {
        SyncDigest.hex(account.lowercased() + "\u{1F}" + messageID, length: 24)
    }
}
