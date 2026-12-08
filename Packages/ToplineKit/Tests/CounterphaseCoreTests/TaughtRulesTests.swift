// Taught rules (3 December 2026): resolution order, intersections, destinations, expiry, conditional fallbacks, the
// Mail lane mapping, when the bar asks first, overlaps, and the model's reading of the bar's words. Synthetic names only.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct TaughtRulesTests {
    static let now: Timestamp = 1_800_000_000

    static func rule(_ effect: RuleEffect, _ d: RuleDestination, _ ts: [RuleTarget], edited: Timestamp = now - 100,
                     condition: RuleCondition = .always, fallback: RuleFallback = .usual, expires: Timestamp? = nil,
                     id: String? = nil) -> KnowledgeRecord {
        let body = RuleBody.taught(effect, destination: d, targets: ts, condition: condition, fallback: fallback, expires: expires, now: edited)
        return KnowledgeRecord.taught(body, now: edited, id: id)
    }

    static let item = RuleTarget(.item, key: "feed:1:9", label: "This article")
    static let source = RuleTarget(.source, key: "feed:1", label: "Field Notes")
    static let author = RuleTarget(.author, key: "Ada Fernwood", label: "Ada Fernwood")
    static let topic = RuleTarget(.topic, key: "Heat pumps", label: "Heat pumps")
    static let area = RuleTarget(.area, key: "Energy", label: "Energy")
    static let kind = RuleTarget(.kind, key: "read", label: "Articles")

    static func feedItem(_ d: RuleDestination = .feeds) -> RuleSubject {
        RuleSubject(destination: d, targets: [item, source, author, topic, area, kind])
    }

    @Test func resolutionOrderIsItemThenConditionalThenSenderSourceTopicAreaKind() {
        let s = Self.feedItem()
        var rules = [
            Self.rule(.less, .feeds, [Self.kind], id: "k"),
            Self.rule(.more, .feeds, [Self.area], id: "a"),
            Self.rule(.less, .feeds, [Self.topic], id: "t"),
            Self.rule(.more, .feeds, [Self.source], id: "s"),
            Self.rule(.less, .feeds, [Self.author], id: "w"),
            Self.rule(.more, .feeds, [Self.item], id: "i"),
        ]
        var order: [String] = []
        while let w = RuleResolver.winner(s, rules: rules, now: Self.now) {
            order.append(w.record.id)
            rules.removeAll { $0.id == w.record.id }
        }
        #expect(order == ["i", "w", "s", "t", "a", "k"])
        #expect(RuleTarget.Kind.sender.rank == RuleTarget.Kind.author.rank)
    }

    @Test func aConditionalExceptionBeatsASenderRule() {
        let sender = RuleTarget(.sender, key: "news@harbour.example", label: "Harbour Weekly")
        let mail = KnownMail(id: 1, itemKey: "m1", sender: "news@harbour.example", bulk: false, subject: "Notes")
        let s = RuleSubject.mail(mail)
        let plain = Self.rule(.less, .mail, [sender], id: "plain")
        let conditional = Self.rule(.more, .mail, [sender], condition: .mentions(list: "Writers"), fallback: .usual, id: "cond")
        #expect(conditional.rank == 1 && plain.rank == 2)
        // The condition cannot be met (no such list): with fallback "usual" it steps aside for the sender rule.
        #expect(RuleResolver.winner(s, rules: [plain, conditional], context: .empty, now: Self.now)?.record.id == "plain")
        // With fallback "held" a failed condition holds the mail back, and says so.
        let holding = Self.rule(.more, .mail, [sender], condition: .mentions(list: "Writers"), fallback: .held, id: "hold")
        let w = RuleResolver.winner(s, rules: [plain, holding], context: .empty, now: Self.now)
        #expect(w?.record.id == "hold" && w?.effect == .never && w?.why.hasPrefix("Held:") == true)
    }

    @Test func theLatestEditBreaksATie() {
        let s = Self.feedItem()
        let old = Self.rule(.more, .feeds, [Self.source], edited: Self.now - 500, id: "old")
        let new = Self.rule(.less, .feeds, [Self.source], edited: Self.now - 10, id: "new")
        #expect(RuleResolver.winner(s, rules: [old, new], now: Self.now)?.record.id == "new")
    }

    @Test func twoTargetsMeanBothMustMatch() {
        let both = Self.rule(.never, .feeds, [Self.source, Self.topic], id: "both")
        #expect(RuleResolver.winner(Self.feedItem(), rules: [both], now: Self.now)?.record.id == "both")
        let otherTopic = RuleSubject(destination: .feeds, targets: [Self.item, Self.source, RuleTarget(.topic, key: "Rail", label: "Rail")])
        #expect(RuleResolver.winner(otherTopic, rules: [both], now: Self.now) == nil)
        // The intersection is narrower than the source alone, so it wins where both match.
        let lone = Self.rule(.more, .feeds, [Self.source], edited: Self.now, id: "lone")
        #expect(RuleResolver.winner(Self.feedItem(), rules: [lone, both], now: Self.now)?.record.id == "both")
    }

    @Test func aRuleOnlyAppliesToItsDestination() {
        let brief = Self.rule(.never, .brief, [Self.source], id: "b")
        #expect(RuleResolver.winner(Self.feedItem(.feeds), rules: [brief], now: Self.now) == nil)
        #expect(RuleResolver.winner(Self.feedItem(.brief), rules: [brief], now: Self.now)?.record.id == "b")
        // A Feeds rule never sorts mail.
        let mail = KnownMail(id: 2, itemKey: "m2", sender: "a@harbour.example", bulk: true, category: .newsletter, subject: "Issue 4")
        let feedsOnMail = Self.rule(.never, .feeds, [RuleTarget(.item, key: "m2", label: "This item")])
        #expect(KnowledgeEngine.decideRule(mail, in: KnowledgeContext(revision: 1, records: [feedsOnMail]), lane: .worthReading,
                                           now: Self.now) == nil)
    }

    /// Marc, 8 December 2026: teaching applies everywhere. A thumbs down on a Brief mail card holds that mail back in
    /// Mail too; a Brief rule on a sender lowers that sender's mail one place; a narrower Mail rule still wins.
    @Test func theBriefsRulesOnMailSortMailToo() {
        let notice = KnownMail(id: 2, itemKey: "m2", sender: "billing@utility.example", senderName: "Utility Co", bulk: true,
                               category: .notification, subject: "Your direct debit")
        let other = KnownMail(id: 3, itemKey: "m3", sender: "billing@utility.example", senderName: "Utility Co", bulk: false,
                              category: .notification, subject: "Payment schedule")
        let briefItem = Self.rule(.less, .brief, [RuleTarget(.item, key: "m2", label: "This card")], id: "bi")
        var ctx = KnowledgeContext(revision: 1, records: [briefItem])
        #expect(KnowledgeEngine.decideRule(notice, in: ctx, lane: .needsYou, now: Self.now)?.lane == .held)
        #expect(KnowledgeEngine.decideRule(other, in: ctx, lane: .needsYou, now: Self.now) == nil, "this card only")

        let sender = RuleTarget(.sender, key: "billing@utility.example", label: "Utility Co")
        let briefSender = Self.rule(.less, .brief, [sender], id: "bs")
        ctx = KnowledgeContext(revision: 2, records: [briefSender])
        #expect(KnowledgeEngine.decideRule(other, in: ctx, lane: .needsYou, now: Self.now)?.lane == .worthReading)

        // A Mail Show on this mail is narrower than the Brief's sender rule: it wins.
        let show = Self.rule(.more, .mail, [RuleTarget(.item, key: "m3", label: "This mail")], id: "show")
        ctx = KnowledgeContext(revision: 3, records: [briefSender, show])
        #expect(KnowledgeEngine.decideRule(other, in: ctx, lane: .needsYou, now: Self.now)?.reason.record == "show")

        // A Brief rule on everything, on a calendar or a reminder list never sorts mail.
        let everything = Self.rule(.never, .brief, [], id: "all")
        let calendar = Self.rule(.never, .brief, [RuleTarget(.source, key: "calendar:Work", label: "Work")], id: "cal")
        #expect(!everything.sortsMailFromBrief && !calendar.sortsMailFromBrief && briefSender.sortsMailFromBrief)
        ctx = KnowledgeContext(revision: 4, records: [everything, calendar])
        #expect(KnowledgeEngine.decideRule(other, in: ctx, lane: .needsYou, now: Self.now) == nil)
        // Settings and the Brief still list a Brief rule under the Brief only.
        #expect(RuleResolver.ordered([briefSender], destination: .mail, now: Self.now).isEmpty)
    }

    @Test func pausedAndExpiredRulesDoNotApply() {
        var paused = Self.rule(.never, .feeds, [Self.source])
        paused.state = .paused
        let expired = Self.rule(.never, .feeds, [Self.author], expires: Self.now - 1)
        #expect(RuleResolver.winner(Self.feedItem(), rules: [paused, expired], now: Self.now) == nil)
        #expect(expired.isExpired(at: Self.now) && !expired.inForce(at: Self.now))
    }

    @Test func mailLanes() {
        let mail = KnownMail(id: 3, itemKey: "m3", sender: "rowan@vale.example", senderName: "Rowan Vale", subject: "Lunch")
        let sender = RuleTarget(.sender, key: "rowan@vale.example", label: "Rowan Vale")
        func lane(_ r: KnowledgeRecord, from: Lane, bulk: Bool = false) -> Lane? {
            KnowledgeEngine.decideRule(mail, in: KnowledgeContext(revision: 1, records: [r]), lane: from, now: Self.now).map(\.lane)
        }
        #expect(lane(Self.rule(.more, .mail, [sender]), from: .held) == .worthReading, "More on a sender: one lane up")
        #expect(lane(Self.rule(.less, .mail, [sender]), from: .needsYou) == .worthReading, "Less on a sender: one lane down")
        #expect(lane(Self.rule(.never, .mail, [sender]), from: .needsYou) == .held)
        let one = RuleTarget(.item, key: "m3", label: "This mail")
        #expect(lane(Self.rule(.more, .mail, [one]), from: .held) == .needsYou)
        #expect(lane(Self.rule(.less, .mail, [one]), from: .needsYou) == .held)
        // A person's mail: Less defaults to this mail, not the sender.
        let s = RuleSubject.mail(mail)
        #expect(s.person && s.item?.key == "m3" && s.targets.contains(sender))
    }

    @Test func theBarAsksFirstOnlyWhenItShould() {
        #expect(RuleAsk.check(.never, targets: [Self.area], destination: .feeds, condition: .always, fallback: .usual, existing: [],
                              now: Self.now) != nil, "Never on a whole area")
        #expect(RuleAsk.check(.never, targets: [Self.source], destination: .feeds, condition: .always, fallback: .usual, existing: [],
                              now: Self.now) == nil, "Never on one feed applies at once")
        #expect(RuleAsk.check(.more, targets: [Self.source], destination: .mail, condition: .mentions(list: "Writers"), fallback: .held,
                              existing: [], now: Self.now) != nil, "a condition that holds things back")
        var told = Self.rule(.more, .feeds, [Self.source])
        told.origin = .told
        let q = RuleAsk.check(.less, targets: [Self.source], destination: .feeds, condition: .always, fallback: .usual, existing: [told],
                              now: Self.now)
        if case .contradicts(let r, _) = q { #expect(r.id == told.id) } else { Issue.record("expected a contradiction") }
        let chip = Self.rule(.more, .feeds, [Self.source])
        #expect(RuleAsk.check(.less, targets: [Self.source], destination: .feeds, condition: .always, fallback: .usual, existing: [chip],
                              now: Self.now) == nil, "a click the other way replaces a click quietly")
    }

    @Test func overlapsNameTheWinner() {
        let wide = Self.rule(.more, .feeds, [Self.source], id: "wide")
        let narrow = Self.rule(.never, .feeds, [Self.source, Self.topic], id: "narrow")
        let elsewhere = Self.rule(.less, .brief, [Self.source], id: "brief")
        let o = RuleOverlap.find([wide, narrow, elsewhere], now: Self.now)
        #expect(o["wide"]?.map(\.other.id) == ["narrow"] && o["wide"]?.first?.winner == "narrow")
        #expect(o["brief"] == nil, "other destinations never overlap")
    }

    @Test func rowsReadPlainly() {
        let r = Self.rule(.less, .feeds, [RuleTarget(.source, key: "feed:4", label: "Field Notes")])
        #expect(RuleCopy.row(r) == "Less · Feed · Field Notes")
        #expect(RuleCopy.meta(r, fired: 7, now: Self.now) == "Feeds · Active · Used 7 times")
        #expect(RuleCopy.spoken(.never, [Self.author], in: .feeds) == "Never in Feeds: Ada Fernwood")
    }

    @Test func theModelsReadingIsKeptToTheItemsTargets() {
        let targets = [Self.item, Self.source, Self.topic]
        let answer = #"{"effect":"less","targets":["t2","t9"],"new_targets":[],"condition":"mentions","list":"Writers","fallback":"held","sure":true,"alternatives":[]}"#
        let p = RuleParsePrompt.parse(answer, targets: targets, destination: .feeds)
        #expect(p?.effect == .less && p?.targets == [Self.source], "unknown ids are dropped")
        #expect(p?.condition == .always, "conditions are Mail only")
        let unsure = #"{"effect":"more","targets":[],"new_targets":[],"condition":"always","list":"","fallback":"usual","sure":false,"alternatives":[["t2"],["t3"]]}"#
        let q = RuleParsePrompt.parse(unsure, targets: targets, destination: .feeds)
        #expect(q?.sure == false && q?.alternatives == [[Self.source], [Self.topic]])
        #expect(RuleParsePrompt.parse("not json", targets: targets, destination: .feeds) == nil)
        let fence = UntrustedFence(name: "RULE")
        let system = RuleParsePrompt.system(conditions: false, fence: fence)
        let prompt = RuleParsePrompt.user(sentence: "less of this", effect: .less, destination: .feeds, targets: targets, lists: [], fence: fence)
        #expect(system.contains(fence.rule) && prompt.contains(fence.start) && prompt.contains("t2: Feed · Field Notes"))
    }
}
