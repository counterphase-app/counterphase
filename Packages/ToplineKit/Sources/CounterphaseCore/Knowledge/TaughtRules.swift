// What you've taught: one rule model for every area (docs/proposals/2026-12-03-feedback-fable.md and -astra.md,
// combined 3 December 2026). Every explicit gesture (More, Less, Never, a star, a mute, a typed sentence) is a rule
// record in the knowledge store with:
//
//   destination  where the change appears: Mail, Feeds, Brief or Agents. A rule never reaches another destination.
//   targets      the item's own metadata, each typed with a stable key (this item, sender, author, source, topic, AI
//                area, content kind). Two targets mean both must match (an intersection). None means everything.
//   effect       More (show higher), Less (show lower), Never (hide from the destination's curated view).
//   condition    optional, Mail only for now ("only when it links to a writer in…"), with its fallback.
//   lifecycle    active or paused, optional expiry, a revision number that moves on every edit, timestamps.
//
// Resolution, per destination: the item target wins, then a conditional exception, then sender or author, source,
// topic, area and kind; then the rule with more targets (the intersection is the narrower), then the latest edit,
// then the id. Exactly one rule wins per item; the reason names it, and the store counts it once per item per
// revision ("fired").

import Foundation

public enum RuleDestination: String, Codable, Sendable, CaseIterable, Hashable {
    case mail, feeds, brief, agents

    public var title: String {
        switch self {
        case .mail: "Mail"
        case .feeds: "Feeds"
        case .brief: "Brief"
        case .agents: "Agents"
        }
    }

    /// "this mail", "this card": what the item target reads as when nothing more precise is known.
    public var itemNoun: String {
        switch self {
        case .mail: "mail"
        case .feeds: "item"
        case .brief: "card"
        case .agents: "update"
        }
    }
}

public enum RuleEffect: String, Codable, Sendable, CaseIterable, Hashable {
    case more, less, never

    public var title: String {
        switch self {
        case .more: "More"
        case .less: "Less"
        case .never: "Never"
        }
    }

    public var symbol: String {
        switch self {
        case .more: "hand.thumbsup"
        case .less: "hand.thumbsdown"
        case .never: "nosign"
        }
    }

    /// What it does in a destination, for hover text and VoiceOver.
    public func meaning(in d: RuleDestination) -> String {
        switch (self, d) {
        case (.more, .mail): "Show in Mail"
        case (.less, .mail): "One place lower in Mail"
        case (.never, .mail): "Always hold back in Mail"
        case (.more, .feeds): "Rank higher in Feeds"
        case (.less, .feeds): "Rank lower in Feeds"
        case (.never, .feeds): "Hide from Feeds' picks; search still finds it"
        case (.more, .brief): "Prefer in the Brief"
        case (.less, .brief): "Leave out of the Brief"
        case (.never, .brief): "Never in the Brief"
        case (.more, .agents): "Show these updates"
        case (.less, .agents): "Keep these updates quiet"
        case (.never, .agents): "Mute these updates"
        }
    }

    /// The opposite direction (More ↔ Less); Never has none.
    public var opposite: RuleEffect? {
        switch self {
        case .more: .less
        case .less: .more
        case .never: nil
        }
    }
}

/// One thing a rule is about, from the item's own metadata.
public struct RuleTarget: Codable, Sendable, Hashable, Identifiable {
    public enum Kind: String, Codable, Sendable, CaseIterable, Hashable {
        case item, sender, author, source, topic, area, kind, phrase

        /// Resolution order: lower wins. 1 is taken by a conditional exception.
        public var rank: Int {
            switch self {
            case .item: 0
            case .sender, .author: 2
            case .source, .phrase: 3
            case .topic: 4
            case .area: 5
            case .kind: 6
            }
        }

        /// The kind's name in a destination ("Feed" for a source in Feeds, "List" in Mail).
        public func noun(in d: RuleDestination) -> String {
            switch self {
            case .item: "This " + d.itemNoun
            case .sender: "Sender"
            case .author: d == .agents ? "Agent" : "Author"
            case .source:
                switch d {
                case .mail: "List"
                case .feeds: "Feed"
                case .agents: "Series"
                case .brief: "Source"
                }
            case .topic: "Topic"
            case .area: "Area"
            case .kind: "Kind"
            case .phrase: d == .mail ? "Subject" : "Title"
            }
        }

        /// The chip's icon.
        public var symbol: String {
            switch self {
            case .item: "circle.fill"
            case .sender: "person"
            case .author: "person.crop.circle"
            case .source: "tray"
            case .topic: "number"
            case .area: "folder"
            case .kind: "square.on.circle"
            case .phrase: "text.magnifyingglass"
            }
        }

        /// Hover text for the chip.
        public var help: String {
            switch self {
            case .item: "Only this one"
            case .sender: "Everything from this sender"
            case .author: "Anything by them, from any source"
            case .source: "Everything from this source"
            case .topic: "This topic, from any source"
            case .area: "The whole group"
            case .kind: "Everything of this kind"
            case .phrase: "Items whose title or subject contains this"
            }
        }
    }

    public var kind: Kind
    /// Stable and folded: a feed id ("feed:12"), an address, a Message-ID, a List-Id, a folded name.
    public var key: String
    /// How it reads ("Novara Media").
    public var label: String

    public init(_ kind: Kind, key: String, label: String) {
        self.kind = kind; self.key = Self.normal(key); self.label = label
    }

    public var id: String { kind.rawValue + "|" + key }

    /// Every occurrence of a repeating event (8 December 2026): a source keyed by its calendar and folded title, so a
    /// series split by "this and future events", or one class kept as three weekly events, is still one series.
    public static let seriesPrefix = "series:"

    public static func series(title: String, calendar: String) -> RuleTarget {
        RuleTarget(.source, key: seriesPrefix + calendar + "|" + title, label: title)
    }

    public var isSeries: Bool { kind == .source && key.hasPrefix(Self.seriesPrefix) }

    /// Resolution order: a series is narrower than its calendar, so it ranks with a sender.
    public var rank: Int { isSeries ? 2 : kind.rank }

    public static func normal(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    /// "This video" for the item, "Every Swimming class" for a series, else its label.
    public func display(in d: RuleDestination) -> String {
        if isSeries { return "Every " + label }
        return kind == .item ? (label.isEmpty ? kind.noun(in: d) : label) : label
    }

    /// Extracts a likely recurring series/show label from a title like "Monday 7 December 2026 | Novara Live".
    public static func seriesHint(from title: String) -> String? {
        for sep in [" | ", " — ", " – "] {
            let parts = title.components(separatedBy: sep).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            if parts.count >= 2, let last = parts.last, last.count >= 3, last.count <= 36, !looksLikeDate(last) {
                return last
            }
        }
        return nil
    }

    private static func looksLikeDate(_ s: String) -> Bool {
        let digits = s.filter(\.isNumber).count
        return digits >= 4
    }

    /// A legacy mail scope as targets (everything: none).
    public static func from(_ scope: KnowledgeScope) -> [RuleTarget] {
        switch scope.kind {
        case .item: [RuleTarget(.item, key: scope.key, label: "This mail")]
        case .sender: [RuleTarget(.sender, key: scope.key, label: scope.display)]
        case .list: [RuleTarget(.source, key: scope.key, label: scope.display)]
        case .newsletters: [RuleTarget(.area, key: RuleSubject.newslettersKey, label: "Newsletters")]
        case .all: []
        }
    }
}

/// What a rule is checked against: one item in one destination, with its real targets.
public struct RuleSubject: Sendable, Hashable {
    public static let newslettersKey = "newsletters"

    public var destination: RuleDestination
    /// The item's own targets, in chip order. Only real ones: no author chip when the author is the source.
    public var targets: [RuleTarget]
    /// Other keys the item answers to (a feed's site, a legacy name key, "newsletters" for bulk mail).
    public var aliases: [RuleTarget.Kind: Set<String>]
    /// Mail from a person (not bulk): Less defaults to this mail.
    public var person: Bool
    /// For Mail conditions: the mail as the knowledge layer sees it.
    public var mail: KnownMail?
    /// The item's own title (a subject, a headline), kept with a rule on this item so Settings can name it.
    public var title: String
    /// Mail you sent yourself: the sender chip is "From you", covering all your addresses.
    public var noteToSelf = false
    /// An event occurrence: the weekday it falls on (1 Sunday … 7 Saturday). Nil for everything else.
    public var weekday: Int?
    /// A repeating event: the weekdays its series falls on, Monday first. Two or more offer "Only some days…".
    public var repeatDays: [Int] = []

    /// An event occurrence (a weekday rule can apply to it).
    public var isEvent: Bool { weekday != nil }
    /// The event's series chip, when it repeats.
    public var series: RuleTarget? { targets.first(where: \.isSeries) }
    /// The series falls on two weekdays or more: the bar offers "Only some days…".
    public var offersDays: Bool { series != nil && repeatDays.count >= 2 }

    public init(destination: RuleDestination, targets: [RuleTarget], aliases: [RuleTarget.Kind: Set<String>] = [:],
                person: Bool = false, mail: KnownMail? = nil, title: String = "") {
        self.title = title
        var seen = Set<String>()
        self.destination = destination
        self.targets = targets.filter { !$0.key.isEmpty && seen.insert($0.id).inserted }
        self.aliases = aliases.mapValues { Set($0.map(RuleTarget.normal)) }
        self.person = person
        self.mail = mail
    }

    public var item: RuleTarget? { targets.first { $0.kind == .item } }

    public func keys(_ kind: RuleTarget.Kind) -> Set<String> {
        Set(targets.filter { $0.kind == kind }.map(\.key)).union(aliases[kind] ?? [])
    }

    public func matches(_ t: RuleTarget) -> Bool {
        if t.kind == .phrase {
            guard !t.key.isEmpty, !title.isEmpty else { return false }
            return RuleTarget.normal(title).contains(t.key)
        }
        return keys(t.kind).contains(t.key)
    }

    /// Every target matches (none: everything matches).
    public func matches(all ts: [RuleTarget]) -> Bool { ts.allSatisfy(matches) }

    /// The rule covers this item: its targets match, and a weekday rule leaves this day alone only when it is one of
    /// the days kept ("Only on Wednesdays" applies on Monday and Saturday, not on Wednesday).
    public func applies(_ r: KnowledgeRecord) -> Bool {
        guard matches(all: r.targets) else { return false }
        guard let days = r.keptDays else { return true }
        guard let weekday else { return false }
        return !days.contains(weekday)
    }

    /// The chips the bar offers, at most six, in order.
    public var chips: [RuleTarget] { Array(targets.prefix(6)) }

    /// The same item seen from another destination (the Brief shows mail and feed items).
    public func seen(in d: RuleDestination) -> RuleSubject {
        var s = self
        s.destination = d
        return s
    }

    // MARK: Builders

    /// A mail: this mail, the sender (a person) or the list (bulk), the byline, the AI area (its category).
    public static func mail(_ m: KnownMail, destination: RuleDestination = .mail, sourceName: String = "") -> RuleSubject {
        var ts = [RuleTarget(.item, key: m.itemKey, label: "This mail")]
        let senderLabel = m.senderName.isEmpty ? m.sender : m.senderName
        let bulkList = m.bulk && !m.listId.isEmpty
        if m.noteToSelf {
            // One chip for every note you send yourself, whichever of your addresses sent it.
            ts.append(RuleTarget(.sender, key: selfKey, label: "you"))
        } else if bulkList {
            ts.append(RuleTarget(.source, key: m.listId, label: sourceName.isEmpty ? senderLabel : sourceName))
        } else if !m.sender.isEmpty {
            ts.append(RuleTarget(.sender, key: m.sender, label: senderLabel))
        }
        if let a = m.facts?.author, !a.isEmpty, RuleTarget.normal(a) != RuleTarget.normal(senderLabel) {
            ts.append(RuleTarget(.author, key: a, label: a))
        }
        if m.category != .other {
            ts.append(RuleTarget(.area, key: m.category.rawValue, label: m.category.title))
        }
        var aliases: [RuleTarget.Kind: Set<String>] = [:]
        if (bulkList || m.noteToSelf), !m.sender.isEmpty { aliases[.sender] = [m.sender] }
        if m.bulk || m.category == .newsletter { aliases[.area, default: []].insert(newslettersKey) }
        var s = RuleSubject(destination: destination, targets: ts, aliases: aliases, person: !m.bulk, mail: m, title: m.subject)
        s.noteToSelf = m.noteToSelf
        return s
    }
}

extension MailCategory {
    /// The category as a chip ("Receipts").
    public var title: String {
        switch self {
        case .receipt: "Receipts"
        case .delivery: "Deliveries"
        case .notification: "Notifications"
        case .newsletter: "Newsletters"
        case .promotion: "Promotions"
        case .other: "Other"
        }
    }
}

// MARK: - The rule record

extension RuleBody {
    /// A rule made from the bar, a star, a mute or a sentence.
    public static func taught(_ effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget],
                              condition: RuleCondition = .always, fallback: RuleFallback = .usual, lane: Lane? = nil,
                              note: String? = nil, expires: Timestamp? = nil, now: Timestamp, legacy: String? = nil,
                              place: MailPlace? = nil) -> RuleBody {
        let place = effect == .more && destination == .mail ? place : nil
        var b = RuleBody(condition: condition, effect: lane ?? place?.lane ?? (effect == .more ? .worthReading : .held), fallback: fallback)
        b.place = place
        b.destination = destination
        b.targets = targets
        b.verb = effect
        b.exact = lane != nil || condition != .always ? true : nil
        b.note = note.flatMap { $0.isEmpty ? nil : String($0.prefix(600)) }
        b.expires = expires
        b.rev = 1
        b.updated = now
        b.legacy = legacy
        return b
    }
}

extension KnowledgeRecord {
    public var destination: RuleDestination { rule?.destination ?? .mail }
    public var targets: [RuleTarget] { rule?.targets ?? RuleTarget.from(scope) }
    /// Legacy rules (before 3 December 2026) read as More, or Never when they always held mail back.
    public var effect: RuleEffect {
        if let v = rule?.verb { return v }
        guard let r = rule else { return .more }
        return r.effect == .held ? (r.condition == .always ? .never : .less) : .more
    }
    public var ruleRevision: Int { rule?.rev ?? 1 }
    public var lastEdit: Timestamp { rule?.updated ?? confirmed ?? created }
    public var isConditional: Bool { (rule?.condition ?? .always) != .always }
    /// The rule places mail in its exact lane (legacy rules and conditional ones) rather than one step up or down.
    public var isExact: Bool { rule?.exact ?? (rule?.verb == nil) }
    /// A weekday rule on a series: the days it keeps (EventWeekdays.swift); nil for every other rule.
    public var keptDays: [Int]? { rule?.days.flatMap { $0.isEmpty ? nil : $0 } }

    /// A Brief rule that Mail also sorts by: one with targets (a mail card's, a sender or list, an area). Brief-only
    /// kinds of target (an event, a calendar, a reminder list) can never match a mail anyway.
    public var sortsMailFromBrief: Bool {
        destination == .brief && !targets.isEmpty && !targets.contains { t in
            ["event:", "reminder:", "calendar:", "list:", RuleTarget.seriesPrefix].contains { t.key.hasPrefix($0) } && (t.kind == .item || t.kind == .source)
        }
    }

    public func isExpired(at now: Timestamp) -> Bool { rule?.expires.map { $0 <= now } ?? false }

    /// Active, a rule, not expired.
    public func inForce(at now: Timestamp) -> Bool { state == .active && kind == .rule && rule != nil && !isExpired(at: now) }

    /// Resolution rank: lower wins.
    public var rank: Int {
        let ts = targets
        if ts.contains(where: { $0.kind == .item }) { return 0 }
        if isConditional { return 1 }
        return ts.map(\.rank).min() ?? 7
    }

    /// A rule record for a taught rule. The envelope's scope is the nearest legacy scope, so Mail's replay still works.
    public static func taught(_ body: RuleBody, origin: KnowledgeOrigin = .chip, now: Timestamp, examples: [KnowledgeExample] = [],
                              id: String? = nil) -> KnowledgeRecord {
        let ts = body.targets ?? []
        var scope = KnowledgeScope.all
        if body.destination ?? .mail == .mail, ts.count == 1, let t = ts.first {
            switch t.kind {
            case .item: scope = KnowledgeScope(.item, key: t.key, label: "this mail")
            case .sender: scope = KnowledgeScope(.sender, key: t.key, label: t.label)
            case .source: scope = KnowledgeScope(.list, key: t.key, label: t.label)
            case .area where t.key == RuleSubject.newslettersKey: scope = .newsletters
            default: break
            }
        }
        var r = KnowledgeRecord(id: id ?? KnowledgeRecord.newID(.rule), kind: .rule, says: "", scope: scope, origin: origin,
                                created: now, examples: examples, rule: body)
        r.says = RuleCopy.line(r)
        return r
    }

    /// The rule after an edit: a new revision, so fired counts start again for it.
    public func revised(now: Timestamp, _ change: (inout RuleBody) -> Void) -> KnowledgeRecord {
        guard var body = rule else { return self }
        change(&body)
        body.rev = (body.rev ?? 1) + 1
        body.updated = now
        if body.destination == nil { body.destination = .mail }
        if body.targets == nil { body.targets = RuleTarget.from(scope) }
        if body.verb == nil { body.verb = effect; body.exact = true }
        var r = KnowledgeRecord.taught(body, origin: origin, now: created, examples: examples, id: id)
        r.state = state
        r.confirmed = now
        r.replaces = replaces
        if body.condition != .always, !says.isEmpty, rule?.condition == body.condition { r.says = says }
        return r
    }
}

// MARK: - Resolution

public struct RuleWinner: Sendable, Hashable {
    public var record: KnowledgeRecord
    /// For a conditional rule: whether its condition held (nil: could not tell).
    public var met: Bool?
    /// The effect that applies: the rule's, or Never when a failed condition falls back to holding back.
    public var effect: RuleEffect
    /// Plain reason ("Less · Novara Media · your rule").
    public var why: String
    /// Records the condition used (its list).
    public var uses: [String]
}

public enum RuleResolver {
    /// The active rules for a destination, best first (the documented order).
    public static func ordered(_ rules: [KnowledgeRecord], destination: RuleDestination, now: Timestamp) -> [KnowledgeRecord] {
        rules.filter { $0.inForce(at: now) && $0.destination == destination && $0.cue == nil }.sorted(by: before)
    }

    /// The rules that sort an item of this destination, best first. Mail also takes the Brief's rules on mail (Marc,
    /// 8 December 2026: teaching applies everywhere, at once), so a thumbs down on a Brief mail card moves the mail
    /// out of Matters now too. A Brief rule with no target (everything) never sorts mail; event and reminder targets
    /// cannot match a mail.
    public static func sorting(_ rules: [KnowledgeRecord], destination: RuleDestination, now: Timestamp) -> [KnowledgeRecord] {
        guard destination == .mail else { return ordered(rules, destination: destination, now: now) }
        return rules.filter { $0.inForce(at: now) && $0.cue == nil && ($0.destination == .mail || $0.sortsMailFromBrief) }.sorted(by: before)
    }

    /// Resolution order between two rules (Marc, 7 December 2026, learning-system proposal §2.2): what you stated (a
    /// click, confirmed words, an accepted suggestion) before anything only noticed; then the narrowest (rank, then more
    /// targets); then the latest edit. Confirmed words count the same as a click; a click wins only the last tie.
    public static func before(_ a: KnowledgeRecord, _ b: KnowledgeRecord) -> Bool {
        if a.isNoticedRule != b.isNoticedRule { return !a.isNoticedRule }
        if a.rank != b.rank { return a.rank < b.rank }
        if a.targets.count != b.targets.count { return a.targets.count > b.targets.count }
        if a.lastEdit != b.lastEdit { return a.lastEdit > b.lastEdit }
        if (a.origin == .chip) != (b.origin == .chip) { return a.origin == .chip }
        return a.id > b.id
    }

    /// Every rule that covers the item, best first (Settings shows the overlaps and names the winner).
    public static func matching(_ s: RuleSubject, rules: [KnowledgeRecord], now: Timestamp) -> [KnowledgeRecord] {
        sorting(rules, destination: s.destination, now: now).filter { s.applies($0) }
    }

    /// The one rule that decides the item, or nil. A conditional rule whose condition fails and falls back to "as
    /// usual" steps aside for the next one.
    public static func winner(_ s: RuleSubject, rules: [KnowledgeRecord], context: KnowledgeContext? = nil, now: Timestamp) -> RuleWinner? {
        winner(s, ordered: sorting(rules, destination: s.destination, now: now), context: context)
    }

    /// The same over rules already `ordered` for the subject's destination (a list's rebuild orders them once).
    public static func winner(_ s: RuleSubject, ordered: [KnowledgeRecord], context: KnowledgeContext? = nil) -> RuleWinner? {
        for r in ordered where s.matches(all: r.targets) {
            guard s.applies(r) else {
                // A weekday rule on a day it keeps ("only Wednesdays", on a Wednesday): the narrower rule you stated
                // says it shows today, so a broader one further down (the whole calendar) does not hide it (Marc,
                // 7 December 2026: the narrowest preference wins).
                if r.keptDays != nil, s.weekday != nil { return nil }
                continue
            }
            guard let body = r.rule else { continue }
            if body.condition == .always {
                return RuleWinner(record: r, met: true, effect: r.effect, why: RuleCopy.why(r), uses: [])
            }
            let (met, uses, detail) = check(body.condition, s, context)
            if met == true { return RuleWinner(record: r, met: true, effect: r.effect, why: RuleCopy.why(r, detail: detail), uses: uses) }
            if body.fallback == .held {
                return RuleWinner(record: r, met: met, effect: .never, why: "Held: " + detail + " · " + RuleCopy.short(r), uses: uses)
            }
        }
        return nil
    }

    /// A condition against a mail (other destinations have none yet: they cannot tell).
    static func check(_ c: RuleCondition, _ s: RuleSubject, _ ctx: KnowledgeContext?) -> (Bool?, [String], String) {
        guard let m = s.mail else { return (nil, [], "could not tell") }
        switch c {
        case .always: return (true, [], "")
        case .linksToAuthorIn(let ref):
            let list = ctx?.list(ref)
            let name = list?.list?.name ?? ref
            switch AuthorLinks.evidence(m.facts, members: list?.list?.members ?? []) {
            case .yes(let who, _): return (true, list.map { [$0.id] } ?? [], "links to " + who)
            case .no: return (false, list.map { [$0.id] } ?? [], "no link to a writer in ‘" + name + "’")
            case .unknown: return (nil, list.map { [$0.id] } ?? [], "could not tell whether it links to a writer in ‘" + name + "’")
            }
        case .mentions(let ref):
            if let list = ctx?.list(ref) {
                let hit = m.mentions.first { $0.record == list.id }
                return (hit != nil, [list.id], hit.map { "mentions " + $0.name } ?? "does not mention anyone in ‘" + (list.list?.name ?? ref) + "’")
            }
            if let interest = ctx?.interest(ref) {
                let hit = m.mentions.first { $0.record == interest.id }
                return (hit != nil, [interest.id], hit.map { "mentions " + $0.name } ?? "does not mention " + (interest.interest?.name ?? ref))
            }
            return (nil, [], "could not tell: ‘" + ref + "’ is not in what you've taught")
        }
    }

    /// Mail: where a winning rule puts a mail the usual sorting placed in `lane`. More and Less move one lane; on this
    /// mail alone they mark it (Needs you, bulk mail too: you said this one matters; held). Never and exact rules use
    /// their lane.
    public static func lane(_ w: RuleWinner, from lane: Lane, bulk: Bool) -> Lane {
        let r = w.record
        if w.effect == .never && w.met != true { return .held }
        // Show (4 December 2026): never held back. At least the rule's place; mail placed higher stays there unless
        // the rule explicitly pinned an exact place (e.g. moving mail from Matters now down to Worth reading).
        if w.effect == .more, w.met == true, let place = r.rule?.place {
            return r.isExact ? place.lane : (lane.rank >= place.lane.rank ? lane : place.lane)
        }
        if r.isExact, let body = r.rule { return w.met == true ? body.effect : .held }
        let item = r.targets.contains { $0.kind == .item }
        switch w.effect {
        case .never: return .held
        case .more:
            if item { return .needsYou }
            switch lane {
            case .held: return .worthReading
            case .worthReading: return bulk ? .worthReading : .needsYou
            case .needsYou: return .needsYou
            }
        case .less:
            if item { return .held }
            switch lane {
            case .needsYou: return .worthReading
            case .worthReading, .held: return .held
            }
        }
    }

    /// Whether the rule decides a mail without the classifier (an exact lane, Never, or this mail alone).
    public static func decidesOutright(_ w: RuleWinner) -> Bool {
        w.record.isExact || w.effect == .never || w.record.targets.contains { $0.kind == .item }
    }
}

/// What a winning rule did to an item on a list (Feeds, the Brief, Agents), for its reason and its row.
public struct TaughtMark: Sendable, Hashable {
    public var effect: RuleEffect
    public var record: String
    public var why: String
    /// True when the winning rule is only an unconditional single-target source/author star (More on one source or
    /// writer), rather than an item-, topic- or compound-target rule.
    public var isSourceStar: Bool
    public init(effect: RuleEffect, record: String, why: String, isSourceStar: Bool = false) {
        self.effect = effect; self.record = record; self.why = why; self.isSourceStar = isSourceStar
    }
    public init(_ w: RuleWinner) {
        let star = w.effect == .more && w.record.targets.count == 1 && !w.record.isConditional
            && [.source, .author].contains(w.record.targets[0].kind)
        self.init(effect: w.effect, record: w.record.id, why: w.why, isSourceStar: star)
    }
}

/// One rule deciding one item (`know_fire`).
public struct RuleFire: Sendable, Hashable {
    public var record: String
    public var rev: Int
    public var destination: RuleDestination
    public var item: String
    public init(record: String, rev: Int, destination: RuleDestination, item: String) {
        self.record = record; self.rev = rev; self.destination = destination; self.item = item
    }

    public init(_ r: KnowledgeRecord, item: String) {
        self.init(record: r.id, rev: r.ruleRevision, destination: r.destination, item: item)
    }
}

// MARK: - Overlaps

/// Two rules in force for the same destination that can both match one item, and which of them wins there.
public struct RuleOverlap: Sendable, Hashable {
    public var other: KnowledgeRecord
    /// The rule that decides where both match.
    public var winner: String

    /// Per rule id: the rules it overlaps with. Rules overlap when one's targets are all among the other's (the
    /// narrower one sits inside the broader one), or when they share a target and add different ones (both can match).
    public static func find(_ rules: [KnowledgeRecord], now: Timestamp) -> [String: [RuleOverlap]] {
        var out: [String: [RuleOverlap]] = [:]
        let live = rules.filter { $0.inForce(at: now) }
        for (i, a) in live.enumerated() {
            for b in live[(i + 1)...] where a.destination == b.destination {
                let x = Set(a.targets.map(\.id)), y = Set(b.targets.map(\.id))
                guard !x.isEmpty, !y.isEmpty, x.isSubset(of: y) || y.isSubset(of: x) || !x.isDisjoint(with: y) else { continue }
                if a.effect == b.effect && a.ruleCondition == b.ruleCondition && x == y { continue }
                let w = RuleResolver.before(a, b) ? a.id : b.id
                out[a.id, default: []].append(RuleOverlap(other: b, winner: w))
                out[b.id, default: []].append(RuleOverlap(other: a, winner: w))
            }
        }
        return out
    }
}

extension KnowledgeRecord {
    public var ruleCondition: RuleCondition { rule?.condition ?? .always }
}

// MARK: - When the bar asks first

/// Preview of a model-derived rule shown before saving (Slice F): effect, targets, scope, and any newly inferred
/// targets that require explicit user selection before being included.
public struct RulePreview: Sendable, Hashable {
    public var effect: RuleEffect
    public var destination: RuleDestination
    /// Known item targets chosen by the model.
    public var targets: [RuleTarget]
    /// Newly inferred targets (`new_targets`) that are NOT saved unless explicitly selected in `selectedInferred`.
    public var inferredTargets: [RuleTarget]
    /// Newly inferred targets the user explicitly selected.
    public var selectedInferred: [RuleTarget]
    public var condition: RuleCondition
    public var fallback: RuleFallback
    public var place: MailPlace?

    public init(effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget],
                inferredTargets: [RuleTarget] = [], selectedInferred: [RuleTarget] = [],
                condition: RuleCondition = .always, fallback: RuleFallback = .usual, place: MailPlace? = nil) {
        self.effect = effect
        self.destination = destination
        self.targets = targets
        self.inferredTargets = inferredTargets
        self.selectedInferred = selectedInferred
        self.condition = condition
        self.fallback = fallback
        self.place = place
    }

    /// Targets that will actually be saved if confirmed right now (known targets + explicitly chosen inferred targets, max 2).
    public var effectiveTargets: [RuleTarget] {
        var out = targets
        for t in selectedInferred where !out.contains(t) { out.append(t) }
        return Array(out.prefix(2))
    }

    /// True when the preview has at least one target to save (or had no targets at all for a broad rule without pending inferred picks).
    public var canSave: Bool {
        if !effectiveTargets.isEmpty { return true }
        return inferredTargets.isEmpty
    }

    /// Short plain summary showing interpreted effect, targets and scope.
    public var summary: String {
        let targetText = effectiveTargets.isEmpty
            ? (inferredTargets.isEmpty ? "everything" : "pick a suggestion")
            : RuleCopy.targets(effectiveTargets, in: destination)
        let condText: String = switch condition {
        case .always: ""
        case .linksToAuthorIn(let list): " · only when linking to \(list)"
        case .mentions(let list): " · only when mentioning \(list)"
        }
        let placeText = destination == .mail && effect == .more ? (place.map { " → \($0.title)" } ?? "") : ""
        let effectLabel = destination == .mail ? (effect == .more ? "Show" : "Hold back") : effect.title
        return "\(effectLabel)\(placeText) · \(targetText)\(condText) · in \(destination.title)"
    }

    /// Scope explanation shown on hover.
    public var scopeHelp: String {
        let base = "Applies to matching items in \(destination.title)."
        if condition != .always, fallback == .held {
            return base + " Items that do not match the condition are held back."
        }
        if !inferredTargets.isEmpty {
            return base + " Newly suggested targets are only included if you select them."
        }
        return base + " Review before saving; Undo takes it back."
    }
}

public enum RuleAsk: Sendable, Hashable {
    /// Never on a whole area or kind: "Hide all Politics in Feeds?"
    case broadNever(String)
    /// A typed condition that holds back what does not match.
    case holdsBack(String)
    /// An existing rule on the same targets says the opposite.
    case contradicts(KnowledgeRecord, String)
    /// The model was not sure which target was meant: candidate target sets to pick from.
    case unsure([[RuleTarget]])
    /// Preview of a model-derived rule before saving (Slice F).
    case preview(RulePreview)
    /// A repeating event whose words could not be read as days: which weekdays does the reader go?
    case days(String)

    /// The question, in one line, or nil for none.
    public static func check(_ effect: RuleEffect, targets: [RuleTarget], destination: RuleDestination, condition: RuleCondition,
                             fallback: RuleFallback, existing: [KnowledgeRecord], ignoring: Set<String> = [], now: Timestamp) -> RuleAsk? {
        if effect == .never, let broad = targets.first(where: { $0.kind == .area || $0.kind == .kind }), targets.count == 1 {
            if destination == .mail { return .broadNever(MailTeach.askKind(broad)) }
            return .broadNever("Hide all " + broad.label + " in " + destination.title + "?")
        }
        if condition != .always, fallback == .held {
            return .holdsBack("What does not match is held back.")
        }
        let same = Set(targets.map(\.id))
        if let old = existing.first(where: { r in
            !ignoring.contains(r.id) && r.inForce(at: now) && r.destination == destination && Set(r.targets.map(\.id)) == same
                && r.effect != effect && r.origin == .told && r.cue == nil
        }) {
            return .contradicts(old, "You said " + RuleCopy.short(old) + " on " + RuleCopy.day(old.created) + ".")
        }
        return nil
    }

    public var line: String {
        switch self {
        case .broadNever(let s), .holdsBack(let s), .contradicts(_, let s), .days(let s): s
        case .unsure: "Which did you mean?"
        case .preview(let p): p.summary
        }
    }
}

// MARK: - Words

public enum RuleCopy {
    static let dayFormat: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM"
        return f
    }()

    public static func day(_ ts: Timestamp) -> String { dayFormat.string(from: Date(timeIntervalSince1970: TimeInterval(ts))) }

    /// "Novara Media + UK defence spending", "everything".
    public static func targets(_ ts: [RuleTarget], in d: RuleDestination) -> String {
        ts.isEmpty ? "everything" : ts.map { $0.display(in: d) }.joined(separator: " + ")
    }

    /// "Less · Feed · Field Notes", "More · List · UnHerd + Topic · Housing".
    public static func row(_ r: KnowledgeRecord) -> String {
        if r.destination == .mail { return MailTeach.row(r) }
        if let days = days(r) { return days }
        let d = r.destination
        let ts = r.targets
        let title = r.examples.first?.subject.trimmingCharacters(in: .whitespaces) ?? ""
        let what = ts.isEmpty ? "Everything" : ts.map { t in
            t.kind == .item ? t.display(in: d) + (title.isEmpty ? "" : " · ‘" + String(title.prefix(60)) + "’")
                : t.isSeries ? t.display(in: d) : t.kind.noun(in: d) + " · " + t.label
        }.joined(separator: " + ")
        return r.effect.title + " · " + what + condition(r)
    }

    /// " · only when it links to a writer in ‘Writers I like’ · else hold back".
    public static func condition(_ r: KnowledgeRecord) -> String {
        guard let b = r.rule, b.condition != .always else { return "" }
        let what: String = switch b.condition {
        case .always: ""
        case .linksToAuthorIn(let l): "only when it links to a writer in ‘" + listName(l) + "’"
        case .mentions(let l): "only when it mentions ‘" + listName(l) + "’"
        }
        return " · " + what + (b.fallback == .held ? " · else hold back" : " · else as usual")
    }

    static func listName(_ ref: String) -> String { ref.hasPrefix("l-") || ref.hasPrefix("i-") ? "your list" : ref }

    /// "Less · Novara Media".
    public static func short(_ r: KnowledgeRecord) -> String {
        if r.destination != .mail, let days = days(r) { return days }
        return r.destination == .mail ? MailTeach.short(r) : r.effect.title + " · " + targets(r.targets, in: r.destination)
    }

    /// A weekday rule in plain words: "Swimming class · only on Wednesdays". Nil for every other rule.
    public static func days(_ r: KnowledgeRecord) -> String? {
        guard let days = r.keptDays, let series = r.targets.first(where: \.isSeries) else { return nil }
        return series.label + " · only on " + EventWeekdays.plural(days)
    }

    /// The bar's and the Brief's confirmation: "Only on Wednesdays from now on".
    public static func daysReceipt(_ days: [Int]) -> String { "Only on " + EventWeekdays.plural(days) + " from now on" }

    /// The record's sentence: "Less of Novara Media in Feeds."
    public static func line(_ r: KnowledgeRecord) -> String {
        if r.destination == .mail { return MailTeach.sentence(r) }
        if let days = r.keptDays, let series = r.targets.first(where: \.isSeries) {
            return series.label + " shows on the " + r.destination.title + " only on " + EventWeekdays.plural(days) + "."
        }
        let d = r.destination
        let what = targets(r.targets, in: d)
        let lead: String = switch r.effect {
        case .more: "More of " + what
        case .less: "Less of " + what
        case .never: "Never " + what
        }
        return lead + " in " + d.title + condition(r) + "."
    }

    /// The why line on an item it decided.
    public static func why(_ r: KnowledgeRecord, detail: String = "") -> String {
        let lead = detail.isEmpty ? "" : detail.prefix(1).uppercased() + detail.dropFirst() + " · "
        return r.destination == .mail ? lead + MailTeach.why(r) : lead + short(r) + " · your rule"
    }

    /// "Feeds · Active · Used 7 times".
    public static func meta(_ r: KnowledgeRecord, fired: Int, now: Timestamp) -> String {
        var parts = [r.destination.title]
        parts.append(r.isExpired(at: now) ? "Expired" : r.state == .paused ? "Paused" : "Active")
        parts.append(fired == 0 ? "Not used yet" : fired == 1 ? "Used once" : "Used \(fired) times")
        return parts.joined(separator: " · ")
    }

    /// The status line after a change: "Less of Novara Media · Undo".
    public static func receipt(_ effect: RuleEffect, _ ts: [RuleTarget], in d: RuleDestination, place: MailPlace? = nil) -> String {
        if d == .mail { return mailSentence(effect, ts, place: place) }
        let what = targets(ts, in: d)
        return switch effect {
        case .more: "More of " + what
        case .less: "Less of " + what
        case .never: what.prefix(1).uppercased() + what.dropFirst() + " hidden"
        }
    }

    /// What VoiceOver reads before activation: effect, destination and target.
    public static func spoken(_ effect: RuleEffect, _ ts: [RuleTarget], in d: RuleDestination, place: MailPlace? = nil) -> String {
        d == .mail ? mailSentence(effect, ts, place: place) : effect.title + " in " + d.title + ": " + targets(ts, in: d)
    }

    /// Mail speaks in places (MailTeaching.swift): Show, Hold back, and Less on a sender as "one place lower".
    static func mailSentence(_ effect: RuleEffect, _ ts: [RuleTarget], place: MailPlace?) -> String {
        switch effect {
        case .more: MailTeach.sentence(.show, ts, place: place ?? .worthReading)
        case .never: MailTeach.sentence(.holdBack, ts)
        case .less: ts.contains { $0.kind == .item } ? MailTeach.sentence(.holdBack, ts) : MailTeach.lowerSentence(ts)
        }
    }
}
