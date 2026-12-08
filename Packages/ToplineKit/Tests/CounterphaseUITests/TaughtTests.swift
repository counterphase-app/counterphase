// The feedback gesture and What you've taught (3 December 2026): one click applies with Undo, chips retarget, the bar
// asks first only when it should, words go through a (fake) model, fired counts are once per item per revision, each
// destination keeps to its own rules, and the one-time migration is reversible. In-memory stores; no windows.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore

private let now = Date(timeIntervalSince1970: 1_800_000_000)

private func feedItem(_ id: Int64, feed: Int64 = 1, source: String = "Field Notes", by creator: String = "Ada Fernwood",
                      topic: String = "Heat pumps") -> SocialItem {
    var i = SocialItem(id: id, feedID: feed, creator: creator, title: "Story \(id)",
                       link: URL(string: "https://fieldnotes.example.org/\(id)"), published: now.addingTimeInterval(-3600), text: "",
                       kind: .blog, seen: false, gist: "")
    i.sourceTitle = source
    i.relevanceTopic = topic
    return i
}

private struct FakeParser: RuleParsing {
    var result: RuleParseResult
    func available() async -> Bool { true }
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult { result }
}

@MainActor
private func center() throws -> FeedbackCenter {
    let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
    c.now = { now }
    c.barSeconds = 600
    return c
}

@MainActor @Suite struct TaughtTests {
    @Test func oneClickAppliesToThisItemAtOnceWithUndo() throws {
        let c = try center()
        var changed: [Set<RuleDestination>] = []
        var notices: [String] = []
        c.changed = { changed.append($0) }
        c.notice = { _, line in notices.append(line) }
        let s = feedItem(1).ruleSubject()
        c.give(.less, on: s, anchor: "feed:1")
        let bar = try #require(c.bar)
        #expect(bar.selected == [s.item!] && bar.recordID != nil && bar.ask == nil)
        #expect(c.rules.count == 1 && c.rules[0].destination == .feeds && c.rules[0].effect == .less)
        #expect(notices.last == "Less of This article · Undo")
        #expect(changed.isEmpty, "the list re-sorts once the bar closes")
        c.undo()
        #expect(c.rules.isEmpty && c.bar == nil && changed == [[.feeds]])
    }

    @Test func aChipRetargetsTheSameRuleAndTwoChipsIntersect() throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        c.give(.more, on: s, anchor: "feed:1")
        let id = try #require(c.bar?.recordID)
        let source = try #require(s.targets.first { $0.kind == .source })
        let topic = try #require(s.targets.first { $0.kind == .topic })
        c.toggle(source)
        c.toggle(topic)
        #expect(c.bar?.recordID == id && c.rules.count == 1, "one rule, revised")
        #expect(Set(c.rules[0].targets) == [source, topic] && c.rules[0].ruleRevision == 3)
        // Undo takes back every change the bar made.
        c.undo()
        #expect(c.rules.isEmpty)
    }

    @Test func theOtherThumbChangesTheRuleRatherThanAddingOne() throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        c.give(.more, on: s, anchor: "feed:1")
        c.give(.less, on: s, anchor: "feed:1")
        #expect(c.rules.count == 1 && c.rules[0].effect == .less)
    }

    @Test func neverOnAWholeAreaAsksFirst() throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        let area = RuleTarget(.kind, key: "read", label: "Articles")
        c.give(.never, on: s, anchor: "feed:1", group: [area])
        guard case .broadNever = c.bar?.ask else { Issue.record("expected a question"); return }
        #expect(c.rules.isEmpty, "nothing applies before the answer")
        c.confirm()
        #expect(c.rules.count == 1 && c.rules[0].effect == .never && c.bar?.ask == nil)
    }

    @Test func wordsBecomeAStructuredRuleOnTheSameChips() async throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        let topic = try #require(s.targets.first { $0.kind == .topic })
        c.parser = FakeParser(result: .rule(RuleParse(effect: .less, targets: [topic])))
        try await Task.sleep(for: .milliseconds(20))
        #expect(c.canType)
        c.give(.less, on: s, anchor: "feed:1")
        c.setText("less about heat pumps")
        await c.submitText()
        // A clear reading applies at once with Undo (Marc, 7 December 2026: no preview step).
        #expect(c.bar?.ask == nil)
        #expect(c.rules.count == 1 && c.rules[0].targets == [topic] && c.rules[0].rule?.note == "less about heat pumps")
        #expect(c.rules[0].origin == .told)
    }

    @Test func anUnsureReadingAsksWhichOne() async throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        let author = try #require(s.targets.first { $0.kind == .author })
        c.parser = FakeParser(result: .rule(RuleParse(effect: .more, targets: [], sure: false, alternatives: [[source], [author]])))
        try await Task.sleep(for: .milliseconds(20))
        c.compose(on: s, anchor: "feed:1")
        c.setText("more from them")
        await c.submitText()
        guard case .unsure(let options) = c.bar?.ask else { Issue.record("expected a question"); return }
        #expect(options == [[source], [author]] && c.rules.isEmpty)
        c.choose([author])
        #expect(c.rules.count == 1 && c.rules[0].targets == [author])
    }

    @Test func firedCountsAreOncePerItemPerRevision() throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        c.give(.more, on: s, anchor: "feed:1", group: [source])
        let r = try #require(c.rules.first)
        c.fire([RuleFire(r, item: "feed:1:1"), RuleFire(r, item: "feed:1:2")])
        c.fire([RuleFire(r, item: "feed:1:1"), RuleFire(r, item: "feed:1:2")])
        #expect(c.fired[r.id] == 2, "a redraw adds nothing")
        // An edit is a new revision: the same items count again.
        c.edit(r.id, effect: .less, targets: [source])
        let revised = try #require(c.rules.first { $0.id == r.id })
        c.fire([RuleFire(revised, item: "feed:1:1")])
        #expect(c.fired[r.id] == 3)
        #expect(RuleCopy.meta(revised, fired: 3, now: Timestamp(now.timeIntervalSince1970)) == "Feeds · Active · Used 3 times")
    }

    @Test func feedsRulesStayInFeedsAndBriefRulesInTheBrief() throws {
        let c = try center()
        let social = SocialModel(items: [feedItem(1), feedItem(2, feed: 2, source: "Harbour Weekly", by: "Rowan Vale")], feeds: 2, now: { now })
        social.taught = c
        let s = feedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        c.give(.never, on: s, anchor: "feed:1", group: [source])
        social.setRules(c.rules)
        let marked = social.taughtMarks(social.items)
        #expect(marked.first { $0.id == 1 }?.taught?.effect == .never && marked.first { $0.id == 2 }?.taught == nil)
        #expect(FeedRanking.section(marked[0], favourites: social.favourites, now: now) == .held, "Never in Feeds: held back")
        // The same feed in the Brief: Feeds' rule does not apply there.
        #expect(RuleResolver.winner(feedItem(1).ruleSubject(.brief), rules: c.rules, now: Timestamp(now.timeIntervalSince1970)) == nil)
        // A Brief rule does not touch Feeds.
        c.closeBar()
        c.give(.never, on: feedItem(2, feed: 2, source: "Harbour Weekly").ruleSubject(.brief), anchor: "brief:f:2")
        social.setRules(c.rules)
        #expect(social.taughtMarks(social.items).first { $0.id == 2 }?.taught == nil)
        #expect(social.rules.allSatisfy { $0.destination == .feeds })
    }

    @Test func aStarIsAMoreRuleOnTheFeed() throws {
        let c = try center()
        let social = SocialModel(items: [feedItem(1)], feeds: 1, now: { now })
        social.taught = c
        c.changed = { _ in social.setRules(c.rules) }
        social.toggleFavourite(.source, of: social.items[0])
        #expect(c.rules.count == 1 && c.rules[0].effect == .more && c.rules[0].targets.first?.kind == .source)
        #expect(social.favourites.isSource(social.items[0]))
        social.toggleFavourite(.source, of: social.items[0])
        #expect(c.rules.isEmpty && !social.favourites.isSource(social.items[0]))
    }

    @Test func settingsFiltersGroupsAndOverlaps() throws {
        let c = try center()
        let s = feedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        c.give(.more, on: s, anchor: "feed:1", group: [source])
        c.closeBar()
        c.give(.never, on: feedItem(1).ruleSubject(.brief), anchor: "brief:f:1", group: [source])
        c.closeBar()
        let stamp = Timestamp(now.timeIntervalSince1970)
        #expect(TaughtFilter().grouped(c.rules, now: stamp).map(\.0) == [.feeds, .brief])
        #expect(TaughtFilter(destination: .brief).grouped(c.rules, now: stamp).map(\.0) == [.brief])
        #expect(TaughtFilter(effect: .more).grouped(c.rules, now: stamp).flatMap(\.1).count == 1)
        #expect(TaughtFilter(search: "field notes").grouped(c.rules, now: stamp).flatMap(\.1).count == 2)
        let id = c.rules.first { $0.destination == .feeds }!.id
        c.setPaused(id, true)
        #expect(TaughtFilter(status: .paused).grouped(c.rules, now: stamp).flatMap(\.1).map(\.id) == [id])
        let batch = try #require(c.delete(id))
        #expect(!c.rules.contains { $0.id == id })
        c.undo(batch: batch)
        #expect(c.rules.contains { $0.id == id })
    }

    @Test func noticedKeepMakesARule() throws {
        let c = try center()
        let learning = FeedLearning(sources: ["field notes": 0.8, "quiet one": 0.1], names: ["field notes": "Field Notes"])
        let noticed = TaughtNoticed.feeds(learning)
        #expect(noticed.map(\.line) == ["You often read Field Notes"], "weak signals stay out")
        c.keep(noticed[0])
        #expect(c.rules.count == 1 && c.rules[0].rule?.legacy == "noticed" && c.rules[0].origin == .behaviour)
        // The kept rule matches items from that feed (stars and Noticed name feeds the same way).
        #expect(RuleResolver.winner(feedItem(1).ruleSubject(), rules: c.rules, now: Timestamp(now.timeIntervalSince1970)) != nil)
    }

    @Test func okAndReturnCloseTheBarAndFlushAtOnce() async throws {
        let c = try center()
        var flushed: [Set<RuleDestination>] = []
        c.changed = { flushed.append($0) }
        c.give(.less, on: feedItem(1).ruleSubject(.brief), anchor: "brief:f:1")
        #expect(c.bar != nil && flushed.isEmpty, "still open while the reader chooses chips or types")
        // Pressing Return on empty text (or clicking OK) closes immediately and flushes the destination.
        await c.submitText(closeOnSuccess: true)
        #expect(c.bar == nil && flushed == [[.brief]])
    }

    @Test func titlePhraseRuleDemotesMatchingSeriesFromStarredSourceOnly() throws {
        #expect(RuleTarget.seriesHint(from: "Monday 7 December 2026 | Novara Live") == "Novara Live")

        let c = try center()
        var live = SocialItem(id: 10, feedID: 5, creator: "Novara Media", title: "Monday 7 December 2026 | Novara Live",
                              link: URL(string: "https://youtube.com/watch?v=1"), published: now.addingTimeInterval(-3600), text: "",
                              kind: .video, seen: false, gist: "")
        live.sourceTitle = "Novara Media"
        live.label = "Politics"
        var essay = SocialItem(id: 11, feedID: 5, creator: "Novara Media", title: "Why Britain's Energy Grid Is Changing",
                               link: URL(string: "https://youtube.com/watch?v=2"), published: now.addingTimeInterval(-3600), text: "",
                               kind: .video, seen: false, gist: "")
        essay.sourceTitle = "Novara Media"
        essay.label = "Politics"
        let social = SocialModel(items: [live, essay], feeds: 1, now: { now })
        social.taught = c
        c.changed = { _ in social.setRules(c.rules) }

        // Star Novara Media -> both land in Favourites.
        social.toggleFavourite(.source, of: live)
        #expect(FeedRanking.section(social.taughtMarks([live])[0], favourites: social.favourites, now: now) == .favourites)
        #expect(FeedRanking.section(social.taughtMarks([essay])[0], favourites: social.favourites, now: now) == .favourites)

        // Click Less on Novara Live and narrow by phrase "Novara Live".
        c.give(.less, on: live.ruleSubject(.feeds), anchor: "feed:10")
        c.addPhrase("Novara Live")
        c.done()

        let marked = social.taughtMarks([live, essay])
        #expect(marked[0].taught?.effect == .less, "Novara Live matches the narrower [Novara Media + Title: Novara Live] rule")
        #expect(FeedRanking.section(marked[0], favourites: social.favourites, now: now) != .favourites, "demoted out of Favourites")
        #expect(marked[1].taught?.effect == .more, "other Novara Media videos keep the Favourite star")
        #expect(FeedRanking.section(marked[1], favourites: social.favourites, now: now) == .favourites)
    }

    @Test func unsubscribeResolutionAndBlockNewslettersKeepsOrders() throws {
        // Header one-click preferred over HTML footer.
        let oneClick = MailUnsubscribe.resolve(headerURL: "https://shop.example.test/unsub/1", oneClick: true, html: nil)
        #expect(oneClick == .oneClick(URL(string: "https://shop.example.test/unsub/1")!))

        // HTML footer fallback finds profile settings / unsubscribe links.
        let footerHTML = #"<p>To stop receiving emails update your <a href="https://shop.example.test/profile-settings">Shop profile settings</a>.</p>"#
        let web = MailUnsubscribe.resolve(headerURL: nil, oneClick: false, html: footerHTML)
        #expect(web == .web(URL(string: "https://shop.example.test/profile-settings")!))

        // Block newsletters from a shop while keeping order confirmations & deliveries.
        let newsletter = KnownMail(id: 1, itemKey: "m1", sender: "news@shop.example.test", senderName: "Outdoor Shop",
                                   bulk: true, category: .newsletter, subject: "Winter sale", ts: Timestamp(now.timeIntervalSince1970))
        let order = KnownMail(id: 2, itemKey: "m2", sender: "news@shop.example.test", senderName: "Outdoor Shop",
                              bulk: true, category: .receipt, subject: "Order #1234 confirmed", ts: Timestamp(now.timeIntervalSince1970))
        let parcel = KnownMail(id: 3, itemKey: "m3", sender: "news@shop.example.test", senderName: "Outdoor Shop",
                               bulk: true, category: .delivery, subject: "Your order has shipped", ts: Timestamp(now.timeIntervalSince1970))

        let subject = RuleSubject.mail(newsletter)
        let targets = try #require(MailUnsubscribe.blockMarketingTargets(for: subject, category: .newsletter))
        let rule = KnowledgeRecord.taught(RuleBody.taught(.never, destination: .mail, targets: targets, now: Timestamp(now.timeIntervalSince1970)),
                                          origin: .chip, now: Timestamp(now.timeIntervalSince1970))
        let ctx = KnowledgeContext(revision: 1, records: [rule])

        #expect(KnowledgeEngine.decideRule(newsletter, in: ctx, lane: .worthReading)?.lane == .held, "newsletters from shop are blocked")
        #expect(KnowledgeEngine.decideRule(order, in: ctx, lane: .needsYou) == nil, "order confirmations are NOT blocked")
        #expect(KnowledgeEngine.decideRule(parcel, in: ctx, lane: .worthReading) == nil, "delivery updates are NOT blocked")
    }
}

@Suite struct TaughtMigrationTests {
    @Test func earlierTeachingBecomesRulesAndCanBeReverted() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let a = try feeds.add(URL(string: "https://fieldnotes.example.org/feed")!, kind: .blog, title: "Field Notes", now: now)
        let b = try feeds.add(URL(string: "https://harbour.example.org/feed")!, kind: .blog, title: "Harbour Weekly", now: now)
        try feeds.setMuted(a, true)
        try feeds.mute(.creator, "Rowan Vale", now: now)
        try feeds.mute(.domain, "ads.example.net", now: now)
        try feeds.mute(.keyword, "giveaway", now: now)
        _ = try store.appendFeedback(kind: StoreMailFeedback.kindEvent, payload: StoreMailFeedback.KindPayload(kind: "promotion", delta: -1))
        let stamp = Timestamp(now.timeIntervalSince1970)

        let r = try #require(try TaughtMigration.run(store: store, now: stamp))
        let rules = try KnowledgeStore(store.db).rules()
        #expect(r.rules == 4 && rules.count == 4)
        #expect(rules.contains { $0.destination == .feeds && $0.effect == .never && $0.targets == [RuleTarget(.source, key: "feed:\(a)", label: "Field Notes")] })
        #expect(rules.contains { $0.effect == .never && $0.targets.first?.kind == .author })
        #expect(rules.contains { $0.targets.first?.key == "site:ads.example.net" })
        #expect(rules.contains { $0.destination == .mail && $0.effect == .less && $0.targets.first?.kind == .area })
        // The old flags are cleared; word mutes stay; the old kind thumbs stop counting.
        #expect(try feeds.feeds().allSatisfy { !$0.muted } && b > 0)
        #expect(try feeds.mutes() == FeedMutes(keywords: ["giveaway"]))
        #expect(TaughtMigration.watermark(store) > 0)
        #expect(try TaughtMigration.run(store: store, now: stamp) == nil, "once only")
        #expect(try KnowledgeStore(store.db).lastUndoableBatch() == nil, "⌘Z never undoes the migration")

        try TaughtMigration.revert(store: store, now: stamp + 1)
        #expect(try KnowledgeStore(store.db).rules().isEmpty)
        #expect(try feeds.feeds().first { $0.id == a }?.muted == true)
        let restored = try feeds.mutes()
        #expect(Set(restored.creators) == ["Rowan Vale"] && Set(restored.domains) == ["ads.example.net"])
        #expect(TaughtMigration.watermark(store) == 0, "the old teaching counts again")
        #expect(try TaughtMigration.run(store: store, now: stamp + 2) == nil, "a revert is not undone by the next launch")
    }
}
