// "Tell Counterphase…": one draft, filled either by the assistant model from the reader's sentence (a JSON proposal)
// or by chips with AI off, turned into records only on Save. The card shows the rule as a plain sentence, the list or
// interests it creates, the evidence in this mail, the fallback and a replay over recent mail. Saving checks once for a
// rule on the same scope with the opposite effect.

import Foundation

/// The mail being taught from: who sent it and how, never its body.
public struct TeachItem: Sendable, Hashable {
    public var subject: KnownMail
    /// How the sender reads ("UnHerd").
    public var sourceName: String
    public init(subject: KnownMail, sourceName: String) { self.subject = subject; self.sourceName = sourceName }

    public var isList: Bool { subject.bulk && !subject.listId.isEmpty }
}

public struct TeachDraft: Sendable, Hashable, Codable {
    /// The scope chips: Just this, This sender or list, All newsletters, (everything).
    public enum ScopeChoice: String, Sendable, Hashable, Codable, CaseIterable {
        case item, source, newsletters, all

        public var chip: String {
            switch self {
            case .item: "Just this"
            case .source: "This sender or list"
            case .newsletters: "All newsletters"
            case .all: "Everything"
            }
        }
    }

    public enum Condition: String, Sendable, Hashable, Codable, CaseIterable {
        case always
        case linksToAuthor = "links_to_author_in"
        case mentions

        public var chip: String {
            switch self {
            case .always: "Always"
            case .linksToAuthor: "Links to a writer in…"
            case .mentions: "Mentions…"
            }
        }
    }

    public var kind: KnowledgeKind
    /// The model's sentence for an interest, fact or guidance; rules write their own.
    public var says: String
    public var scope: ScopeChoice
    public var condition: Condition
    /// The list the condition names ("Writers I like"); empty for a single name.
    public var listName: String
    /// People, writers or topics to add (to the list, or as interests).
    public var names: [String]
    public var effect: Lane
    public var fallback: RuleFallback
    public var category: InterestCategory

    public init(kind: KnowledgeKind = .rule, says: String = "", scope: ScopeChoice = .source, condition: Condition = .always,
                listName: String = "", names: [String] = [], effect: Lane = .worthReading, fallback: RuleFallback = .held,
                category: InterestCategory = .writer) {
        self.kind = kind; self.says = says; self.scope = scope; self.condition = condition; self.listName = listName
        self.names = names; self.effect = effect; self.fallback = fallback; self.category = category
    }

    public var cleanNames: [String] {
        var seen = Set<String>()
        return names.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert(KnowledgeText.fold($0)).inserted }
    }

    /// Whether Save can make records from it.
    public var isComplete: Bool {
        switch kind {
        case .rule:
            switch condition {
            case .always: return true
            case .linksToAuthor: return !listName.trimmingCharacters(in: .whitespaces).isEmpty
            case .mentions: return !listName.trimmingCharacters(in: .whitespaces).isEmpty || !cleanNames.isEmpty
            }
        case .interest, .silence: return !cleanNames.isEmpty
        case .list: return !listName.trimmingCharacters(in: .whitespaces).isEmpty
        case .fact, .guidance, .style: return !says.trimmingCharacters(in: .whitespaces).isEmpty
        }
    }

    public func scope(for item: TeachItem) -> KnowledgeScope {
        switch scope {
        case .item: KnowledgeScope(.item, key: item.subject.itemKey, label: "this mail")
        case .source:
            item.isList ? KnowledgeScope(.list, key: item.subject.listId, label: item.sourceName)
                : KnowledgeScope(.sender, key: item.subject.sender, label: item.sourceName)
        case .newsletters: .newsletters
        case .all: .all
        }
    }

    static func lanePhrase(_ l: Lane) -> String {
        switch l {
        case .needsYou: "needs you"
        case .worthReading: "worth reading"
        case .held: "held back"
        }
    }

    /// The rule in one plain sentence: "UnHerd: worth reading only when it links to a piece by a writer in ‘Writers I
    /// like’; otherwise held back."
    public func sentence(for item: TeachItem) -> String {
        let sc = scope(for: item)
        let lead: String = switch sc.kind {
        case .item: "This mail"
        case .all: "Any mail"
        case .newsletters: "Newsletters"
        case .sender, .list: sc.display
        }
        switch kind {
        case .rule:
            let effect = Self.lanePhrase(effect)
            let otherwise = fallback == .held ? "otherwise held back" : "otherwise sorted as usual"
            switch condition {
            case .always:
                return lead + ": always " + effect + "."
            case .linksToAuthor:
                return lead + ": " + effect + " only when it links to a piece by a writer in ‘" + listName + "’; " + otherwise + "."
            case .mentions:
                let who = listName.isEmpty ? Self.join(cleanNames) : "someone in ‘" + listName + "’"
                return lead + ": " + effect + " when it mentions " + who + "; " + otherwise + "."
            }
        case .interest:
            return Self.join(cleanNames) + ": " + category.phrase + "."
        case .silence:
            return "Stop suggesting mail because it mentions " + Self.join(cleanNames) + (sc.kind == .all ? "" : " (" + sc.display + ")") + "."
        case .list:
            return "‘" + listName + "’: " + Self.join(cleanNames) + "."
        case .fact, .guidance, .style:
            return says
        }
    }

    static func join(_ names: [String]) -> String {
        switch names.count {
        case 0: ""
        case 1: names[0]
        default: names.dropLast().joined(separator: ", ") + " and " + names.last!
        }
    }
}

/// What Save would write, as the card shows it.
public struct TeachPlan: Sendable, Hashable {
    /// The rule, interest, silence, fact or guidance itself.
    public var main: KnowledgeRecord
    /// Lists and interests it creates or adds to.
    public var support: [KnowledgeRecord]
    /// "New list ‘Writers I like’: Rowan Vale", "Adds Ada Reyes to ‘Writers I like’".
    public var changes: [String]
    public var records: [KnowledgeRecord] { support + [main] }
}

extension TeachDraft {
    /// The records Save would write. A named list is reused when it exists (new names are added to it), else created.
    public func plan(for item: TeachItem, in ctx: KnowledgeContext, origin: KnowledgeOrigin, now: Timestamp) -> TeachPlan {
        let sc = scope(for: item)
        let example = KnowledgeExample(mid: item.subject.itemKey, subject: item.subject.subject, ts: item.subject.ts)
        var support: [KnowledgeRecord] = []
        var changes: [String] = []
        let names = cleanNames

        func ensureList() -> KnowledgeRecord? {
            let name = listName.trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty else { return nil }
            if var existing = ctx.list(name), var body = existing.list {
                let have = Set(body.members.map { KnowledgeText.fold($0.name) })
                let added = names.filter { !have.contains(KnowledgeText.fold($0)) }
                if !added.isEmpty {
                    body.members += added.map { KnowledgeEntity(name: $0) }
                    existing.list = body
                    existing.says = "‘" + body.name + "’: " + TeachDraft.join(body.members.map(\.name)) + "."
                    existing.confirmed = now
                    support.append(existing)
                    changes.append("Adds " + TeachDraft.join(added) + " to ‘" + body.name + "’")
                }
                if existing.state != .active {
                    existing.state = .active
                    if !support.contains(where: { $0.id == existing.id }) { support.append(existing) }
                    changes.append("Turns ‘" + body.name + "’ back on")
                }
                return existing
            }
            let body = ListBody(name: name, members: names.map { KnowledgeEntity(name: $0) }, category: category)
            let r = KnowledgeRecord(id: KnowledgeRecord.newID(.list), kind: .list,
                                    says: "‘" + name + "’: " + (names.isEmpty ? "no one yet" : TeachDraft.join(names)) + ".",
                                    scope: .all, origin: origin == .chip ? .chip : .told, created: now, examples: [example], list: body)
            support.append(r)
            changes.append("New list ‘" + name + "’" + (names.isEmpty ? " (empty: add names on the knowledge page)" : ": " + TeachDraft.join(names)))
            return r
        }

        func ensureInterest(_ n: String) -> KnowledgeRecord {
            if let existing = ctx.interest(n) { return existing }
            let r = KnowledgeRecord(id: KnowledgeRecord.newID(.interest), kind: .interest, says: n + " is " + category.phrase + ".",
                                    scope: .all, origin: origin == .chip ? .chip : .told, created: now, examples: [example],
                                    interest: InterestBody(name: n, category: category))
            support.append(r)
            changes.append("New interest: " + n + ", " + category.phrase)
            return r
        }

        let main: KnowledgeRecord
        switch kind {
        case .rule:
            let cond: RuleCondition
            switch condition {
            case .always: cond = .always
            case .linksToAuthor: cond = .linksToAuthorIn(list: ensureList()?.id ?? listName)
            case .mentions:
                if !listName.trimmingCharacters(in: .whitespaces).isEmpty { cond = .mentions(list: ensureList()?.id ?? listName) }
                else if names.count == 1 { cond = .mentions(list: ensureInterest(names[0]).id) }
                else {
                    // Several names without a list: they become a list named after them.
                    var d = self
                    d.listName = TeachDraft.join(names)
                    return d.plan(for: item, in: ctx, origin: origin, now: now)
                }
            }
            main = KnowledgeRecord(id: KnowledgeRecord.newID(.rule), kind: .rule, says: sentence(for: item), scope: sc, origin: origin,
                                   created: now, examples: [example], rule: RuleBody(condition: cond, effect: effect, fallback: fallback))
        case .interest:
            if !listName.trimmingCharacters(in: .whitespaces).isEmpty, let list = ensureList() {
                main = list
                support.removeAll { $0.id == list.id }
            } else {
                let first = names.first ?? says
                let made = ensureInterest(first)
                for n in names.dropFirst() { _ = ensureInterest(n) }
                main = made
                support.removeAll { $0.id == made.id }
            }
        case .silence:
            let n = names.first ?? ""
            let hit = ctx.interest(n)
            let inList = ctx.records.first { r in r.isActive && r.list?.members.contains { KnowledgeText.fold($0.name) == KnowledgeText.fold(n) } == true }
            let body: SilenceBody = if let hit { SilenceBody(target: hit.id, name: n) }
                else if let inList { SilenceBody(target: inList.id, member: KnowledgeText.fold(n), name: n) }
                else { SilenceBody(target: nil, name: n) }
            main = KnowledgeRecord(id: KnowledgeRecord.newID(.silence), kind: .silence, says: sentence(for: item), scope: sc, origin: origin,
                                   created: now, examples: [example], silence: body)
        case .list:
            main = ensureList() ?? KnowledgeRecord(id: KnowledgeRecord.newID(.list), kind: .list, says: says, created: now)
            support.removeAll { $0.id == main.id }
        case .fact, .guidance, .style:
            main = KnowledgeRecord(id: KnowledgeRecord.newID(kind), kind: kind, says: says, scope: sc, origin: origin, created: now,
                                   examples: [example])
        }
        return TeachPlan(main: main, support: support, changes: changes)
    }

    /// Evidence from this mail for the card: what the condition finds in it, in one line.
    public func evidence(for item: TeachItem, plan: TeachPlan, in ctx: KnowledgeContext, bodyText: String? = nil) -> String {
        guard kind == .rule, let rule = plan.main.rule else { return "" }
        let merged = KnowledgeContext(revision: -1, records: Self.merge(ctx.records, plan.records))
        switch rule.condition {
        case .always:
            return "Applies to every mail from " + plan.main.scope.display + "."
        case .linksToAuthorIn(let ref):
            let members = merged.list(ref)?.list?.members ?? []
            switch AuthorLinks.evidence(item.subject.facts, members: members) {
            case .yes(let name, let link): return "This mail links to ‘" + link + "’ by " + name + "."
            case .no: return "This mail has no link to a writer in ‘" + listName + "’."
            case .unknown: return "This mail's links were not read, so Counterphase cannot tell; it would be held back."
            }
        case .mentions(let ref):
            var s = item.subject
            s.mentions = KnowledgeReplay.mentions(s, index: merged.index, bodyText: bodyText)
            let hit = s.mentions.first { $0.record == ref }
            return hit.map { "This mail " + KnowledgeEngine.phrase($0) + "." } ?? "This mail does not mention them."
        }
    }

    static func merge(_ a: [KnowledgeRecord], _ b: [KnowledgeRecord]) -> [KnowledgeRecord] {
        let ids = Set(b.map(\.id))
        return a.filter { !ids.contains($0.id) } + b.map { var r = $0; r.state = .active; return r }
    }

    /// The fallback in plain words, for the card.
    public var fallbackLine: String {
        guard kind == .rule, condition != .always else { return "" }
        return fallback == .held ? "When it cannot tell, or the condition is not met: held back, and the why line says so."
            : "When the condition is not met: sorted as usual."
    }
}

// MARK: - Conflicts

public enum KnowledgeConflicts {
    /// Active rules on the same scope whose effect is the opposite (one shows, the other holds back).
    public static func conflicts(_ rule: KnowledgeRecord, in ctx: KnowledgeContext) -> [KnowledgeRecord] {
        guard let body = rule.rule else { return [] }
        let shows = body.effect != .held
        return ctx.rules.filter { r in
            r.id != rule.id && r.scope.kind == rule.scope.kind && r.scope.key == rule.scope.key
                && ((r.rule?.effect ?? .held) != .held) != shows
        }
    }

    /// "This contradicts ‘UnHerd: always held back.’ from 14 Mar."
    public static func message(_ old: KnowledgeRecord, calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "d MMM"
        return "This contradicts ‘" + old.says + "’ from " + f.string(from: Date(timeIntervalSince1970: TimeInterval(old.created))) + "."
    }

    public enum Resolution: Sendable { case replace, keepBoth, cancel }

    /// The records to save for a resolution: Replace retires the old rules and the new one names what it replaced.
    public static func resolve(_ plan: TeachPlan, conflicts: [KnowledgeRecord], _ how: Resolution) -> [KnowledgeRecord]? {
        switch how {
        case .cancel: return nil
        case .keepBoth: return plan.records
        case .replace:
            var main = plan.main
            main.replaces = conflicts.first?.id
            let retired = conflicts.map { r -> KnowledgeRecord in var x = r; x.state = .retired; return x }
            return plan.support + retired + [main]
        }
    }
}

// MARK: - Replay preview

public enum KnowledgeReplay {
    public struct Count: Sendable, Hashable {
        public var total = 0
        public var shown = 0
        public var unknown = 0
        public var days = 90

        /// "Last 90 days: 3 of 44 would be shown."
        public var line: String {
            guard total > 0 else { return "Last \(days) days: no mail like this." }
            var s = "Last \(days) days: \(shown) of \(total) would be shown"
            if unknown > 0 { s += " (\(unknown) could not be checked)" }
            return s + "."
        }
    }

    /// The names the index finds in what is kept of a mail: sender, subject, byline, links, and the body when given.
    public static func mentions(_ s: KnownMail, index: AliasIndex, bodyText: String? = nil) -> [MentionHit] {
        var fields: [(MatchPlace, String)] = [(.sender, s.senderName), (.subject, s.subject)]
        if let f = s.facts {
            if !f.author.isEmpty { fields.append((.author, f.author)) }
            for l in f.links where l.zone == .main {
                fields.append((.link, l.text))
                if !l.byline.isEmpty { fields.append((.author, l.byline)) }
            }
        }
        if let bodyText, !bodyText.isEmpty { fields.append((.body, bodyText)) }
        return index.match(fields)
    }

    /// How a rule would have placed recent mail in its scope. `subjects` carry their stored facts; mentions are matched
    /// again against the records with the plan in force (bodies are gone for most of them, so body mentions found at
    /// ingest are kept).
    public static func preview(_ plan: TeachPlan, subjects: [KnownMail], in ctx: KnowledgeContext, days: Int = 90) -> Count {
        var count = Count(days: days)
        guard plan.main.kind == .rule else { return count }
        let merged = KnowledgeContext(revision: -1, records: TeachDraft.merge(ctx.records, plan.records))
        let only = KnowledgeContext(revision: -1, records: merged.records.filter { $0.kind != .rule || $0.id == plan.main.id })
        for var s in subjects where plan.main.scope.matches(s) {
            count.total += 1
            let stored = s.mentions
            var fresh = mentions(s, index: merged.index)
            for h in stored where !fresh.contains(where: { $0.record == h.record && $0.member == h.member }) { fresh.append(h) }
            s.mentions = fresh
            guard let o = KnowledgeEngine.decideRule(s, in: only) else { continue }
            if o.met == nil { count.unknown += 1 }
            if o.lane != .held { count.shown += 1 }
        }
        return count
    }
}
