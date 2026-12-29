// The knowledge layer's decision for one mail, after the usual pipeline has placed it.
//
// Precedence (docs/proposals/2026-12-03-knowledge-and-teaching.md):
//   1. a pin or a mark on this mail (thumbs on it, Junk) stands;
//   2. explicit rules: the narrowest scope wins, the newer breaks a tie. A rule is exact: when it cannot tell (the
//      mail's links were never read) it applies its fallback and says so;
//   3. interest lifts: held mail that names an interest goes up one lane as a marked suggestion with its reason,
//      capped per day and section, best evidence first, unless a silence covers it;
//   4. the usual pipeline (thumbs on the sender or list, kind weights, favourites, the model).
// Code decides everything here; no model is called.

import Foundation

/// One line of "Why here" that comes from a record, so the popover can link to it.
public struct KnowledgeReason: Codable, Sendable, Hashable {
    public enum Kind: String, Codable, Sendable { case rule, lift, silence }
    public var kind: Kind
    /// The record that decided (the rule, or the interest or list behind a lift).
    public var record: String
    /// Other records it used (the rule's list).
    public var uses: [String]
    public var text: String
    /// For a lift: the list member (folded) and the name it matched, so "Stop lifting for <name>" can name them.
    public var member: String?
    public var name: String?

    public init(kind: Kind, record: String, uses: [String] = [], text: String, member: String? = nil, name: String? = nil) {
        self.kind = kind; self.record = record; self.uses = uses; self.text = text; self.member = member; self.name = name
    }

    public var records: [String] { [record] + uses }
}

public struct KnowledgeOutcome: Sendable, Hashable {
    public enum Kind: String, Codable, Sendable { case rule, lift }
    public var kind: Kind
    public var lane: Lane
    public var why: String
    public var reason: KnowledgeReason
    /// For a lift: how strong the evidence is (higher first under the cap).
    public var score: Int
    /// For a rule: whether its condition held (true), failed (false) or could not be checked (nil).
    public var met: Bool?
    /// True when an explicit Show rule targeting this specific mail decided it, so Worth reading shows it regardless
    /// of the per-sender, row-count and age limits.
    public var explicitShow: Bool = false
    /// True when an explicit Show rule targeting this sender, list or author decided it, so its newest mail within the
    /// week bypasses the Worth reading row cap (still one per sender).
    public var explicitShowSource: Bool = false

    public var suggested: Bool { kind == .lift }
}

public enum KnowledgeEngine {
    /// At most this many suggestions per day per section.
    public static let liftsPerDay = 5

    /// The rule that applies to the mail, if any (TaughtRules.swift's order: this mail, a conditional exception, the
    /// sender, the list, the area, everything; then the latest edit). Mail rules and the Brief's rules on mail (8 December
    /// 2026); a Feeds rule never sorts mail.
    public static func rule(for s: KnownMail, in ctx: KnowledgeContext, now: Timestamp = Timestamp(Date().timeIntervalSince1970)) -> KnowledgeRecord? {
        RuleResolver.matching(RuleSubject.mail(s), rules: ctx.rules, now: now).first
    }

    /// The mail as an explicit rule decides it, or nil when no rule applies (or a failed condition leaves it to the
    /// usual sorting). `lane`: where the usual sorting put it (More and Less move it one lane from there).
    public static func decideRule(_ s: KnownMail, in ctx: KnowledgeContext, lane current: Lane = .held,
                                  now: Timestamp = Timestamp(Date().timeIntervalSince1970), calendar: Calendar = .current) -> KnowledgeOutcome? {
        guard let w = RuleResolver.winner(RuleSubject.mail(s), rules: ctx.rules, context: ctx, now: now) else { return nil }
        if w.record.rule?.verb == nil { return legacyOutcome(w.record, s, in: ctx, calendar: calendar) }
        let lane = RuleResolver.lane(w, from: current, bulk: s.bulk)
        let reason = KnowledgeReason(kind: .rule, record: w.record.id, uses: w.uses, text: w.why)
        let explicitShow = w.effect == .more && w.met == true && w.record.targets.contains { $0.kind == .item }
        let explicitShowSource = !explicitShow && w.effect == .more && w.met == true
            && w.record.targets.contains { $0.kind == .sender || $0.kind == .source || $0.kind == .author }
        return KnowledgeOutcome(kind: .rule, lane: lane, why: w.why, reason: reason, score: 0, met: w.met,
                                explicitShow: explicitShow, explicitShowSource: explicitShowSource)
    }

    /// A rule saved before 3 December 2026: its exact lane and its own wording ("Shown because: … your UnHerd rule").
    static func legacyOutcome(_ r: KnowledgeRecord, _ s: KnownMail, in ctx: KnowledgeContext, calendar: Calendar) -> KnowledgeOutcome? {
        guard let body = r.rule else { return nil }
        let tag = ruleTag(r, calendar: calendar)
        var uses: [String] = []
        let met: Bool?
        var shownWhy = ""
        var heldWhy = ""
        switch body.condition {
        case .always:
            met = true
        case .linksToAuthorIn(let ref):
            let list = ctx.list(ref)
            if let list { uses.append(list.id) }
            let listName = list?.list?.name ?? ref
            switch AuthorLinks.evidence(s.facts, members: list?.list?.members ?? []) {
            case .yes(let name, _):
                met = true
                shownWhy = "links to " + name
            case .no:
                met = false
                heldWhy = "no link to a writer in " + quoted(listName)
            case .unknown:
                met = nil
                heldWhy = "could not tell whether it links to a writer in " + quoted(listName)
            }
        case .mentions(let ref):
            if let list = ctx.list(ref) {
                uses.append(list.id)
                if let hit = s.mentions.first(where: { $0.record == list.id }) {
                    met = true
                    shownWhy = phrase(hit)
                } else {
                    met = false
                    heldWhy = "does not mention anyone in " + quoted(list.list?.name ?? ref)
                }
            } else if let interest = ctx.interest(ref) {
                uses.append(interest.id)
                if let hit = s.mentions.first(where: { $0.record == interest.id }) {
                    met = true
                    shownWhy = phrase(hit)
                } else {
                    met = false
                    heldWhy = "does not mention " + (interest.interest?.name ?? ref)
                }
            } else {
                met = nil
                heldWhy = "could not tell: " + quoted(ref) + " is not in what Counterphase knows"
            }
        }
        let lane: Lane
        let why: String
        if met == true {
            lane = body.effect
            let lead = lane == .held ? "Held because" : "Shown because"
            why = lead + ": " + (shownWhy.isEmpty ? "" : shownWhy + " · ") + tag
        } else {
            guard body.fallback == .held else { return nil }
            lane = .held
            why = "Held: " + heldWhy + " · " + tag
        }
        let reason = KnowledgeReason(kind: .rule, record: r.id, uses: uses, text: why)
        let explicitShow = met == true && lane != .held && r.scope.kind == .item
        return KnowledgeOutcome(kind: .rule, lane: lane, why: why, reason: reason, score: 0, met: met, explicitShow: explicitShow)
    }

    /// A suggestion for held mail that names an interest, or nil. Silences in scope remove the hits they cover.
    public static func lift(_ s: KnownMail, from lane: Lane, in ctx: KnowledgeContext) -> KnowledgeOutcome? {
        guard lane == .held, !s.mentions.isEmpty else { return nil }
        let silences = ctx.silences.filter { $0.scope.matches(s) }
        if silences.contains(where: { $0.silence?.target == nil }) { return nil }
        let hits = s.mentions.compactMap { h -> MentionHit? in
            // The owner's own posts (their handle as sender or byline) are never a suggestion; a mention of them is.
            guard h.record == KnowledgeRecord.ownerID else { return h }
            var h = h
            h.places = h.places.filter { $0 != .sender && $0 != .author }
            return h.places.isEmpty ? nil : h
        }.filter { h in
            !silences.contains { sl in
                guard let b = sl.silence, b.target == h.record else { return false }
                return b.member == nil || b.member == h.member
            }
        }
        guard let best = hits.max(by: { $0.score != $1.score ? $0.score < $1.score : $0.name > $1.name }) else { return nil }
        // A topic only in the body is too weak alone; a person or writer named anywhere is enough.
        if best.category == .topic && best.places == [.body] && hits.count == 1 { return nil }
        let why = best.record == KnowledgeRecord.ownerID ? "Suggested: mentions you" : "Suggested: " + phrase(best) + ", " + best.category.phrase
        let reason = KnowledgeReason(kind: .lift, record: best.record, text: why, member: best.member, name: best.name)
        return KnowledgeOutcome(kind: .lift, lane: .worthReading, why: why, reason: reason, score: best.score, met: nil)
    }

    /// The per-mail outcomes after the cap: lifts beyond `liftsPerDay` per day and section, weakest first, are dropped.
    /// `candidates` maps mail id → (its day, its outcome).
    public static func capped(_ candidates: [Int64: (day: Int, outcome: KnowledgeOutcome)], perDay: Int = liftsPerDay) -> Set<Int64> {
        var byKey: [String: [(Int64, Int)]] = [:]
        for (id, c) in candidates where c.outcome.kind == .lift {
            byKey["\(c.day)|\(c.outcome.lane.rawValue)", default: []].append((id, c.outcome.score))
        }
        var kept = Set<Int64>()
        for (_, list) in byKey {
            for (id, _) in list.sorted(by: { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 > $1.0 }).prefix(perDay) { kept.insert(id) }
        }
        return kept
    }

    /// "Mentions Rowan Vale", "By Rowan Vale", "From Rowan Vale".
    static func phrase(_ h: MentionHit) -> String {
        let v = h.bestPlace.verb
        return (v == "Mentions" ? "mentions" : v.lowercased()) + " " + h.name
    }

    /// "your UnHerd rule, 3 Dec".
    public static func ruleTag(_ r: KnowledgeRecord, calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "d MMM"
        let date = f.string(from: Date(timeIntervalSince1970: TimeInterval(r.created)))
        let scope: String
        switch r.scope.kind {
        case .all: scope = ""
        case .newsletters: scope = "newsletter "
        case .item: scope = "one-mail "
        case .sender, .list: scope = r.scope.display + " "
        }
        return "your " + scope + "rule, " + date
    }

    static func quoted(_ s: String) -> String { "‘" + s + "’" }
}

// MARK: - Applying to items

extension KnowledgeEngine {
    /// What one mail needs from the screens: its subject, whether a pin or mark stands, and where the pipeline put it.
    public struct Input: Sendable {
        public var subject: KnownMail
        /// A pin, a mark on this mail or Junk: the knowledge layer leaves it alone.
        public var fixed: Bool
        public var lane: Lane
        public var day: Int
        /// A model's verdict on a lift, when one was asked (nil: not asked, or no model).
        public var judged: Bool?

        public init(subject: KnownMail, fixed: Bool, lane: Lane, day: Int, judged: Bool? = nil) {
            self.subject = subject; self.fixed = fixed; self.lane = lane; self.day = day; self.judged = judged
        }
    }

    /// Outcomes for a batch: rules first, then lifts under the cap. A lift the model rejected is dropped.
    public static func decide(_ inputs: [Input], in ctx: KnowledgeContext, now: Timestamp = Timestamp(Date().timeIntervalSince1970),
                              calendar: Calendar = .current) -> [Int64: KnowledgeOutcome] {
        guard ctx.hasAnything else { return [:] }
        var out: [Int64: KnowledgeOutcome] = [:]
        var lifts: [Int64: (day: Int, outcome: KnowledgeOutcome)] = [:]
        for i in inputs where !i.fixed {
            if let r = decideRule(i.subject, in: ctx, lane: i.lane, now: now, calendar: calendar) {
                out[i.subject.id] = r
            } else if i.judged != false, let l = lift(i.subject, from: i.lane, in: ctx) {
                lifts[i.subject.id] = (i.day, l)
            }
        }
        let kept = capped(lifts)
        for (id, c) in lifts where kept.contains(id) { out[id] = c.outcome }
        return out
    }

    /// The mail as the outcome places it, with its tier worked out again.
    public static func apply(_ o: KnowledgeOutcome, to item: MailItem, now: Timestamp, opened: Set<Int64> = [],
                             windows: FreshnessWindows = .standard) -> MailItem {
        var it = item
        it.lane = o.lane
        it.matters = o.lane == .needsYou && it.later == nil
        it.why = o.why
        it.confidence = o.kind == .rule ? .high : .medium
        it.suggested = o.suggested
        it.explicitShow = o.explicitShow
        it.explicitShowSource = o.explicitShowSource
        it.knowledge = [o.reason]
        (it.tier, it.todo) = Freshness.mail(it, now: now, opened: opened, windows: windows)
        return it
    }
}
