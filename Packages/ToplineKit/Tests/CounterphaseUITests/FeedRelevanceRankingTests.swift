// Model-ranked feeds (3 December 2026): For you from fake model scores, the rules as the fallback (no model, or not
// scored yet), learned weights moving items, the model's reason on the row and in the reader, thumbs re-ranking at
// once, signals noted from reading, scores and signals in the store (skipped, reset), which items are sent to the model
// and what the prompt's profile may hold. Synthetic feeds and names only; no model, window or network.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, source: String = "Northwind Notes", hours: Double = 2, score: Int? = nil, why: String = "",
                  topic: String = "", seen: Bool = false) -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: source, title: "Story \(id)", link: URL(string: "https://example.org/\(id)"),
                       published: now.addingTimeInterval(-hours * 3600), text: "Some text \(id).", kind: .blog, seen: seen)
    i.sourceTitle = source
    i.relevance = score
    i.relevanceWhy = why
    i.relevanceTopic = topic
    return i
}

private func forYou(_ rows: [FeedRow]) -> [Int64] {
    rows.compactMap { r in r.context?.section == .forYou ? r.item?.id : nil }
}

@MainActor @Suite struct FeedRelevanceRankingTests {
    // MARK: Ranking with fake scores

    @Test func forYouIsTheModelsPicksBestFirst() {
        let three = item(1, source: "Lantern Security", score: 3, why: "New phone security research, which you follow closely")
        let two = item(2, source: "Quiet Press", hours: 1, score: 2, why: "A long read on calm software")
        let one = item(3, source: "Daily Gadget", score: 1, why: "Another charger round-up")
        var zeroInterest = item(4, source: "Garden Post", score: 0, why: "Shop news, not your thing")
        zeroInterest.interest = "gardening"             // the substring rule alone no longer picks a scored item
        var liftLow = item(5, source: "Harbour Weekly", score: 0)
        liftLow.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 21)   // a lift still does
        let rows = FeedRanking.build([one, zeroInterest, two, liftLow, three], favourites: FeedFavourites(), now: now, expanded: [])
        #expect(forYou(rows) == [1, 2, 5])
        #expect(rows.first { $0.item?.id == 1 }?.context?.reason == "New phone security research, which you follow closely")
        #expect(rows.first { $0.item?.id == 5 }?.context?.reason == "Mentions Rowan Vale", "no model reason for a low score")
        #expect(FeedRanking.rank(three) > FeedRanking.rank(two))
    }

    @Test func relevanceZeroSuppressesWeakBodyLiftButKeepsStrongLiftsAndTaughtRules() {
        var bodyZero = item(1, source: "Harbour Weekly", score: 0)
        bodyZero.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 11, place: .body)
        #expect(!FeedRanking.isPick(bodyZero), "explicit AI 0 suppresses a weak body-only mention")

        var titleZero = item(2, source: "Harbour Weekly", score: 0)
        titleZero.lift = FeedLift(text: "About Rowan Vale", name: "Rowan Vale", score: 41, place: .subject)
        #expect(FeedRanking.isPick(titleZero), "strong title lift still promotes")

        var authorZero = item(3, source: "Harbour Weekly", score: 0)
        authorZero.lift = FeedLift(text: "By Rowan Vale", name: "Rowan Vale", score: 51, place: .author)
        #expect(FeedRanking.isPick(authorZero), "strong creator lift still promotes")

        var bodyUnscored = item(4, source: "Harbour Weekly", score: nil)
        bodyUnscored.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 11, place: .body)
        #expect(FeedRanking.isPick(bodyUnscored), "unscored items still fall back to body lift")

        var taughtZero = bodyZero
        taughtZero.taught = TaughtMark(effect: .more, record: "r1", why: "You asked for more")
        #expect(FeedRanking.isPick(taughtZero), "explicit user rules still win")
    }

    @Test func withoutScoresTheRulesDecideAsBefore() {
        var lifted = item(1, source: "Quiet Press")
        lifted.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 31)
        var interest = item(2, source: "Garden Post", hours: 1)
        interest.interest = "gardening"
        let plain = item(3, source: "Daily Gadget", hours: 1)
        let rows = FeedRanking.build([plain, interest, lifted], favourites: FeedFavourites(), now: now, expanded: [])
        #expect(forYou(rows) == [1, 2])
        #expect(rows.first { $0.item?.id == 2 }?.context?.reason == "Touches on gardening")
        // One scored, one not: the scored pick and the rules' pick sit together.
        var mixed = [plain, interest, lifted]
        mixed[0].relevance = 3; mixed[0].relevanceWhy = "Chargers, which you read a lot"
        #expect(forYou(FeedRanking.build(mixed, favourites: FeedFavourites(), now: now, expanded: [])) == [3, 1, 2])
    }

    @Test func learnedWeightsMoveItemsInAndOut() {
        let maybe = item(1, source: "Lantern Security", score: 1)
        let likely = item(2, source: "Ball Talk", score: 2, topic: "Football")
        let at = Int(now.timeIntervalSince1970)
        let signals = [FeedSignal(ts: at, itemID: 9, source: "Lantern Security", topics: [], kind: .saved),
                       FeedSignal(ts: at, itemID: 9, source: "Lantern Security", topics: [], kind: .opened),
                       FeedSignal(ts: at, itemID: 9, source: "Lantern Security", topics: [], kind: .read),
                       FeedSignal(ts: at, itemID: 8, source: "Ball Talk", topics: ["Football"], kind: .muted)]
        let learning = FeedLearning.aggregate(signals, now: now)
        #expect(forYou(FeedRanking.build([maybe, likely], favourites: FeedFavourites(), now: now)) == [2])
        let options = FeedListOptions(learning: learning)
        #expect(forYou(FeedRanking.build([maybe, likely], favourites: FeedFavourites(), now: now, options: options)) == [1],
                "a 1 from a source you read comes in; a 2 from one you muted goes")
        #expect(FeedRanking.section(likely, favourites: FeedFavourites(), now: now, learning: learning) == .more)
    }

    @Test func groupsBelowPutPicksFirstOnlyWhenScored() {
        // Seen items fall below the tiers; within one source the higher score leads, unscored stay newest first.
        let a = item(1, source: "Quiet Press", hours: 1, score: 1, seen: true)
        let b = item(2, source: "Quiet Press", hours: 5, score: 3, seen: true)
        let c = item(3, source: "Other Desk", hours: 0.5, seen: true)
        let d = item(4, source: "Other Desk", hours: 6, seen: true)
        let rows = FeedRanking.build([a, b, c, d], favourites: FeedFavourites(), now: now, expanded: [])
        let groups = rows.compactMap(\.group)
        #expect(groups.map(\.label) == ["Quiet Press", "Other Desk"], "the group with a 3 comes first")
        #expect(groups[0].ids == [2, 1] && groups[1].ids == [3, 4])
        #expect(groups[0].newest == "Story 1", "the headline is still the newest")
    }

    @Test func theReaderShowsTheModelsReasonEvenForFavourites() {
        let fav = item(1, source: "Harbour Weekly", score: 2, why: "Harbour works update, which you follow")
        #expect(FeedRanking.reason(fav, favourites: FeedFavourites(["Harbour Weekly"])) == "Favourite source · Harbour works update, which you follow")
        let low = item(2, score: 0, why: "Transfer gossip, which you usually skip")
        #expect(FeedRanking.reason(low, favourites: FeedFavourites()) == "Transfer gossip, which you usually skip")
    }

    // MARK: Signals and thumbs

    @Test func thumbsReRankAtOnceAndAreRecorded() {
        let a = item(1, source: "Lantern Security", score: 2, topic: "Phone security")
        let b = item(2, source: "Ball Talk", hours: 1, score: 2, topic: "Football")
        let m = SocialModel(items: [a, b], feeds: 2, now: { now })
        var recorded: [FeedSignal] = []
        m.recordSignals = { recorded += $0 }
        m.rebuild()
        #expect(forYou(m.rows) == [2, 1])
        #expect(recorded.filter { $0.kind == .shown }.map(\.itemID).sorted() == [1, 2], "For you notes what it showed, once")
        m.like(b, false)
        #expect(forYou(m.rows) == [1], "a thumbs-down drops it out at once")
        #expect(m.thumb(b) == false && m.thumb(a) == nil)
        m.like(b, false)
        #expect(recorded.filter { $0.kind == .disliked }.count == 1, "a second press is not counted twice")
        m.like(a, true)
        #expect(m.learning.sources["lantern security"] ?? 0 > 0)
        #expect(recorded.last?.kind == .liked && recorded.last?.topics == ["Phone security"])
    }

    @Test func readingSavingAndArchivingAreNotedOnce() {
        var t = now
        let a = item(1, score: 3), b = item(2, hours: 1, score: 3), c = item(3, source: "Ball Talk", score: 2)
        let m = SocialModel(items: [a, b, c], feeds: 3, now: { t })
        var recorded: [FeedSignal] = []
        m.recordSignals = { recorded += $0 }
        m.openURL = { _ in }                     // never a real browser
        m.setLayout(.single)
        m.read(a); m.read(a)
        #expect(recorded.filter { $0.kind == .opened }.count == 1)
        m.select("i:2")                          // the reader opens b …
        t = t.addingTimeInterval(60)             // … for a minute
        m.select("i:1")
        #expect(recorded.contains { $0.kind == .read && $0.itemID == 2 })
        m.archive(c)
        #expect(recorded.contains { $0.kind == .archivedQuickly && $0.itemID == 3 }, "straight from its row: a quick archive")
        m.noteUse(key: "feed:1:1", .summarised)
        m.noteUse(key: "mail:5", .shared)
        #expect(recorded.filter { $0.kind == .summarised }.map(\.itemID) == [1] && !recorded.contains { $0.kind == .shared })
    }

    @Test func archiveAllCountsLittle() {
        let m = SocialModel(items: [item(1, score: 3), item(2, score: 3)], feeds: 1, now: { now })
        var recorded: [FeedSignal] = []
        m.recordSignals = { recorded += $0 }
        m.beginArchiveAll("h:forYou")
        m.confirmArchiveAll()
        #expect(recorded.filter { $0.kind == .cleared }.count == 2 && !recorded.contains { $0.kind == .archivedUnopened })
    }

    @Test func forYouRankedIsExposedForTheBrief() {
        let m = SocialModel(items: [item(1, score: 2), item(2, score: 3), item(3, score: 0)], feeds: 1, now: { now })
        #expect(m.forYouRanked.map(\.id) == [2, 1])
        #expect(m.rank(m.items[1]) == 3)
    }

    // MARK: Store

    func storeWithItems() throws -> (CounterphaseStore, FeedStore, [SocialItem]) {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://northwind.example.org/feed")!, kind: .blog, title: "Northwind Notes", now: now)
        try feeds.record(ParsedFeed(title: "Northwind Notes", link: nil, entries: [
            FeedEntry(guid: "a", title: "First", link: "https://northwind.example.org/a", author: nil, published: now, text: "One."),
            FeedEntry(guid: "b", title: "Second", link: "https://northwind.example.org/b", author: nil, published: now, text: "Two."),
        ]), feedID: id, now: now)
        return (store, feeds, try feeds.items())
    }

    @Test func scoresAreCachedPerItemAndReadBack() throws {
        let (_, feeds, items) = try storeWithItems()
        let first = try #require(items.first { $0.title == "First" })
        #expect(first.relevance == nil)
        try feeds.setRelevance([first.id: FeedRelevanceScore(score: 3, why: "Local rail news, which you follow", topic: "Rail")],
                               model: "qwen-test", now: now)
        let back = try #require(try feeds.items().first { $0.id == first.id })
        #expect(back.relevance == 3 && back.relevanceWhy == "Local rail news, which you follow" && back.relevanceTopic == "Rail")
        #expect(FeedRelevanceRun.candidates(try feeds.items(), favourites: FeedFavourites(), now: now).map(\.title) == ["Second"],
                "a scored item is not asked about again")
    }

    @Test func skippedIsWorkedOutAndResetForgetsEverything() throws {
        let (_, feeds, items) = try storeWithItems()
        let first = try #require(items.first { $0.title == "First" }), second = try #require(items.first { $0.title == "Second" })
        let shownAt = now.addingTimeInterval(-2 * 86_400)
        try feeds.record([first.signal(.shown, at: shownAt), second.signal(.shown, at: shownAt), second.signal(.opened, at: shownAt)])
        #expect(try feeds.markSkipped(now: now) == 1)
        #expect(try feeds.markSkipped(now: now) == 0, "once per item")
        let signals = try feeds.signals(now: now)
        #expect(signals.filter { $0.kind == .skipped }.map(\.itemID) == [first.id])
        #expect(signals.first?.source == "Northwind Notes")
        #expect((feeds.learning(now: now).sources["northwind notes"] ?? 0) != 0)
        try feeds.setRelevance([first.id: FeedRelevanceScore(score: 2, why: "x")], model: "m", now: now)
        try feeds.resetLearning()
        #expect(try feeds.signals(now: now).isEmpty)
        #expect(try feeds.items().allSatisfy { $0.relevance == nil })
    }

    // MARK: What goes to the model

    @Test func candidatesAreCappedUnreadFirstAndNeverBlockedOrAdverts() {
        var list: [SocialItem] = (1...30).map { item(Int64($0), hours: Double($0)) }
        list[0].aiBlocked = "Not summarised: this source's terms"
        list[1].commercial = true
        list[2].relevance = 2
        list[3].seen = true
        list.append(item(99, hours: 24 * 9))           // older than a week
        let picks = FeedRelevanceRun.candidates(list, favourites: FeedFavourites(), now: now)
        #expect(picks.count == FeedRelevancePrompt.perRefresh)
        #expect(!picks.contains { [1, 2, 3, 4, 99].contains($0.id) }, "the seen one waits behind the unread")
        #expect(picks.first?.id == 5 && picks.last?.id == 28, "newest first")
        let all = FeedRelevanceRun.candidates(list, favourites: FeedFavourites(), now: now, limit: 100)
        #expect(all.count == 27 && all.last?.id == 4)
        #expect(picks[0].relevanceInput.summary == "Some text 5.")
    }

    @Test func theProfileHoldsInterestsAndWritersButNotTheOwnerOrProjects() {
        let records = [
            KnowledgeRecord(id: "i-1", kind: .interest, says: "Phone security", created: 1,
                            interest: InterestBody(name: "Phone security", category: .topic)),
            KnowledgeRecord(id: "i-2", kind: .interest, says: "Rowan Vale", created: 1, interest: InterestBody(name: "Rowan Vale", category: .writer)),
            KnowledgeRecord(id: "i-3", kind: .interest, says: "Project Kestrel", created: 1,
                            interest: InterestBody(name: "Project Kestrel", category: .project)),
            KnowledgeRecord(id: KnowledgeRecord.ownerID, kind: .interest, says: "Sam Example", created: 1,
                            interest: InterestBody(name: "Sam Example", category: .person)),
            KnowledgeRecord(id: "l-1", kind: .list, says: "Writers I like", created: 1,
                            list: ListBody(name: "Writers I like", members: [KnowledgeEntity(name: "Ada Fernwood")])),
            KnowledgeRecord(id: "i-4", kind: .interest, says: "Old thing", state: .retired, created: 1,
                            interest: InterestBody(name: "Old thing", category: .topic)),
        ]
        let learning = FeedLearning.aggregate([FeedSignal(ts: Int(now.timeIntervalSince1970), itemID: 1, source: "Ball Talk", topics: [], kind: .muted)], now: now)
        let p = FeedRelevanceRun.profile(interests: ["gardening"], knowledge: KnowledgeContext(revision: 1, records: records), learning: learning)
        #expect(p.interests == ["gardening"] && p.topics == ["Phone security"])
        #expect(p.people == ["Rowan Vale", "Ada Fernwood"])
        #expect(p.skips == ["Ball Talk"] && p.often.isEmpty)
        let text = FeedRelevancePrompt.user([item(1).relevanceInput], profile: p)
        #expect(!text.contains("Project Kestrel") && !text.contains("Sam Example") && !text.contains("Old thing"))
    }
}
