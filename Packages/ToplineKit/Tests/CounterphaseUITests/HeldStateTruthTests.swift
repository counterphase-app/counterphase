// Single source of truth for whether a mail sits under Held back on screen (`MailViewModel.isHeld`), so Show / Hold
// back, WhyPopover, FeedbackThumbs and the reader's chip always match `MailFeed.build`, and an explicit "Just this
// one" Show rule moves a capped or aged Worth reading mail out of Held back. Synthetic fixtures only.

import Foundation
import Testing
@testable import CounterphaseCore
@testable import CounterphaseUI

private let refNow = Timestamp(MailFixtures.now.timeIntervalSince1970)

private func syntheticMail(_ id: Int64, from: String, addr: String, subject: String, hoursAgo: Int,
                           category: MailCategory = .newsletter, kind: ItemKind = .content,
                           matters: Bool = false, tier: Tier = .held, lane: Lane = .worthReading,
                           bulk: Bool = true, later: Timestamp? = nil) -> MailItem {
    MailItem(id: id, mid: "msg-\(id)@example.org", account: "Mail", from: from, addr: addr, subject: subject,
             ts: refNow - hoursAgo * 3600, unread: true, category: category, kind: kind, matters: matters,
             why: "", tier: tier, lane: lane, bulk: bulk)
        .withLater(later)
}

private extension MailItem {
    func withLater(_ value: Timestamp?) -> MailItem {
        var copy = self
        copy.later = value
        return copy
    }
}

@MainActor @Suite struct HeldStateTruthTests {
    @Test func shownWorthReadingOffersHoldBack() {
        let model = MailViewModel(items: LaneFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let shown = LaneFixtures.readingItems[0] // id 201, newest from Ada Writer, shown in Worth reading
        #expect(model.shownReading.contains(shown.id))
        #expect(!model.isHeld(shown))
        #expect(!MailTeachControls.held(shown, in: model))
        #expect(MailTeachControls.verb(shown, in: model) == .holdBack)
        #expect(FeedbackThumbs.thumbs(shown, model: model).upHelp == "Should be higher")
        model.giveFeedback(.up, on: shown)
        #expect(model.feedbackPrompt?.held == false)
        #expect(model.feedbackPrompt?.title == "Should be higher")
    }

    @Test func overflowWorthReadingFromSameSenderOffersShow() {
        let model = MailViewModel(items: LaneFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let secondFromAda = LaneFixtures.readingItems[1] // id 202, older issue from Ada Writer, in Held back → Newsletters
        let sixthSender = LaneFixtures.readingItems[6]   // id 207, 6th sender past 5-row cap, in Held back → Newsletters
        let newsletters = model.rows.first { $0.id == "g:newsletter" }?.group?.items.map(\.id) ?? []
        #expect(newsletters.contains(secondFromAda.id))
        #expect(newsletters.contains(sixthSender.id))
        #expect(!model.shownReading.contains(secondFromAda.id))
        #expect(model.isHeld(secondFromAda))
        #expect(MailTeachControls.held(secondFromAda, in: model))
        #expect(MailTeachControls.verb(secondFromAda, in: model) == .show)
        #expect(MailTeachControls.verb(sixthSender, in: model) == .show)
        #expect(FeedbackThumbs.thumbs(secondFromAda, model: model).upHelp == "Should have shown")
        model.giveFeedback(.up, on: secondFromAda)
        #expect(model.feedbackPrompt?.held == true)
        #expect(model.feedbackPrompt?.title == "Should have shown")
    }

    @Test func agedWorthReadingInOlderThanAWeekOffersShow() {
        let aged = syntheticMail(301, from: "Weekly Notes", addr: "notes@weekly.example.org",
                                 subject: "Last week's edition", hoursAgo: 9 * 24,
                                 tier: .heldOld, lane: .worthReading)
        let model = MailViewModel(items: [aged], actions: PreviewMailActions(), clock: MailFixtures.clock)
        let older = model.rows.first { $0.id == "g:older" }?.group?.items.map(\.id) ?? []
        #expect(older.contains(aged.id))
        #expect(!model.shownReading.contains(aged.id))
        #expect(model.isHeld(aged))
        #expect(MailTeachControls.verb(aged, in: model) == .show)
        #expect(FeedbackThumbs.thumbs(aged, model: model).upHelp == "Should have shown")
    }

    @Test func mattersNowRecentAndEarlierOfferHoldBack() {
        let mattersNow = syntheticMail(401, from: "Sam Patel", addr: "sam@example.org", subject: "Confirm Friday",
                                       hoursAgo: 2, category: .other, kind: .people,
                                       matters: true, tier: .new, lane: .needsYou, bulk: false)
        let recent = syntheticMail(402, from: "Jo Chen", addr: "jo@example.org", subject: "Notes from Monday",
                                   hoursAgo: 36, category: .other, kind: .people,
                                   matters: true, tier: .recent, lane: .needsYou, bulk: false)
        let earlier = syntheticMail(403, from: "Alex Rivera", addr: "alex@example.org", subject: "Last month's plan",
                                    hoursAgo: 10 * 24, category: .other, kind: .people,
                                    matters: true, tier: .earlier, lane: .needsYou, bulk: false)
        let model = MailViewModel(items: [mattersNow, recent, earlier], actions: PreviewMailActions(), clock: MailFixtures.clock)
        for item in [mattersNow, recent, earlier] {
            #expect(!model.isHeld(item))
            #expect(MailTeachControls.verb(item, in: model) == .holdBack)
            #expect(FeedbackThumbs.thumbs(item, model: model).upHelp == "Should be higher")
        }
    }

    @Test func frozenTierIsRespectedWhileReaderIsOpen() {
        var item = syntheticMail(450, from: "Sam Patel", addr: "sam@example.org", subject: "Quick question",
                                 hoursAgo: 2, category: .other, kind: .people,
                                 matters: true, tier: .new, lane: .needsYou, bulk: false)
        let model = MailViewModel(items: [item], actions: PreviewMailActions(), clock: MailFixtures.clock)
        model.open(item)
        #expect(!model.isHeld(item))

        // While open, the underlying tier shifts to held; frozen keeps it in Matters now until the reader closes.
        item.matters = false
        item.lane = .held
        item.tier = .held
        model.update(items: [item])
        #expect(!model.isHeld(item))
        #expect(MailTeachControls.verb(item, in: model) == .holdBack)

        model.closeReader()
        #expect(model.isHeld(item))
        #expect(MailTeachControls.verb(item, in: model) == .show)
    }

    @Test func explicitShowJustThisOneMovesOverflowAndAgedWorthReadingOutOfHeldBack() throws {
        let aged = syntheticMail(208, from: "Old Dispatch", addr: "old@dispatch.example.org",
                                 subject: "Issue 1: ten days ago", hoursAgo: 10 * 24,
                                 tier: .heldOld, lane: .worthReading)
        var all = LaneFixtures.readingItems + [aged]
        // Item 202 (second issue from Ada Writer), item 207 (6th sender past cap), and item 208 (aged > 7 days)
        // all start in Held back despite lane == .worthReading.
        let model = MailViewModel(items: all, actions: PreviewMailActions(), clock: MailFixtures.clock)
        #expect(model.isHeld(all[1])) // 202
        #expect(model.isHeld(all[6])) // 207
        #expect(model.isHeld(all[7])) // 208

        // Build "Show · Just this one · in Worth reading" rules for 202, 207 and 208 through KnowledgeEngine.
        let targets = [all[1], all[6], all[7]]
        let rules: [KnowledgeRecord] = targets.map { it in
            let key = KnownMail.itemKey(mid: it.mid, id: it.id)
            let body = RuleBody.taught(.more, destination: .mail,
                                       targets: [RuleTarget(.item, key: key, label: "This mail")],
                                       now: refNow, place: .worthReading)
            return KnowledgeRecord.taught(body, origin: .chip, now: refNow)
        }
        let ctx = KnowledgeContext(revision: 1, records: rules)
        for idx in [1, 6, 7] {
            let it = all[idx]
            let known = KnownMail(id: it.id, itemKey: KnownMail.itemKey(mid: it.mid, id: it.id),
                                  sender: it.addr, senderName: it.from, bulk: it.bulk,
                                  category: it.category, subject: it.subject, ts: it.ts)
            let outcome = try #require(KnowledgeEngine.decideRule(known, in: ctx, lane: it.lane, now: refNow))
            #expect(outcome.lane == .worthReading)
            #expect(outcome.explicitShow)
            all[idx] = KnowledgeEngine.apply(outcome, to: it, now: refNow)
            #expect(all[idx].explicitShow)
        }

        model.update(items: all)
        let newsletters = model.rows.first { $0.id == "g:newsletter" }?.group?.items.map(\.id) ?? []
        let older = model.rows.first { $0.id == "g:older" }?.group?.items.map(\.id) ?? []
        for idx in [1, 6, 7] {
            let it = all[idx]
            #expect(model.shownReading.contains(it.id), "item \(it.id) moves into Worth reading")
            #expect(!newsletters.contains(it.id), "item \(it.id) leaves Held back → Newsletters")
            #expect(!older.contains(it.id), "item \(it.id) leaves Held back → Older than a week")
            #expect(!model.isHeld(it), "item \(it.id) is no longer held on screen")
            #expect(MailTeachControls.verb(it, in: model) == .holdBack)
        }
        // The five original Worth reading rows stay shown too; nothing was evicted.
        for id: Int64 in [201, 203, 204, 205, 206] {
            #expect(model.shownReading.contains(id))
        }
    }

    @Test func explicitShowOnSenderMovesOverflowNewsletterOutOfHeldBack() throws {
        var all = LaneFixtures.readingItems
        let sixth = all[6] // 207: 6th sender past the 5-row Worth reading cap
        let olderFromSixth = syntheticMail(209, from: sixth.from, addr: sixth.addr,
                                           subject: "Earlier issue from same sender", hoursAgo: 72,
                                           tier: .held, lane: .held)
        all.append(olderFromSixth)

        let body = RuleBody.taught(.more, destination: .mail,
                                   targets: [RuleTarget(.sender, key: sixth.addr.lowercased(), label: sixth.from)],
                                   now: refNow, place: .worthReading)
        let ctx = KnowledgeContext(revision: 1, records: [KnowledgeRecord.taught(body, origin: .chip, now: refNow)])
        for idx in [6, 7] {
            let it = all[idx]
            let known = KnownMail(id: it.id, itemKey: KnownMail.itemKey(mid: it.mid, id: it.id),
                                  sender: it.addr, senderName: it.from, bulk: it.bulk,
                                  category: it.category, subject: it.subject, ts: it.ts)
            let outcome = try #require(KnowledgeEngine.decideRule(known, in: ctx, lane: it.lane, now: refNow))
            #expect(outcome.lane == .worthReading && !outcome.explicitShow && outcome.explicitShowSource)
            all[idx] = KnowledgeEngine.apply(outcome, to: it, now: refNow)
        }

        let model = MailViewModel(items: all, actions: PreviewMailActions(), clock: MailFixtures.clock)
        #expect(model.shownReading.contains(sixth.id), "newest issue from explicitly-shown sender moves into Worth reading")
        #expect(!model.isHeld(sixth))
        #expect(!model.shownReading.contains(olderFromSixth.id), "still one issue per sender in Worth reading")
        for id: Int64 in [201, 203, 204, 205, 206] {
            #expect(model.shownReading.contains(id), "original Worth reading rows are not evicted")
        }
    }
}
