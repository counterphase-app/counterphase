// Learning within a busy source, in Feeds (7 December 2026): the best two posts of a source that posts a lot rise, the
// rest fold into "More from … (N)" with the reason, the judge's verdict cached per item, the pass with a stub judge,
// the quick archive, and what a fresh install sees (no change). One invented outlet, "Tideline"; no model or network.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, source: String = "Tideline", hours: Double = 2, score: Int? = nil, fit: FeedWithinFit? = nil,
                  why: String = "", topic: String = "") -> SocialItem {
    var i = SocialItem(id: id, feedID: 1, creator: source, title: "Story \(id)", link: URL(string: "https://example.org/\(id)"),
                       published: now.addingTimeInterval(-hours * 3600), text: "Some text \(id).", kind: .blog, seen: false)
    i.sourceTitle = source
    i.relevance = score
    i.relevanceTopic = topic
    i.within = fit.map { FeedWithinVerdict(fit: $0, why: why) }
    return i
}

private func signal(_ kind: FeedSignalKind, _ id: Int64, source: String = "Tideline", topic: String, title: String) -> FeedSignal {
    FeedSignal(ts: Int(now.timeIntervalSince1970) - 86_400 + Int(id), itemID: id, source: source, topics: [topic], kind: kind, title: title)
}

/// A month of Tideline: 54 posts archived at once, 6 read.
private let history: [FeedSignal] = (1001...1054).map { signal(.archivedQuickly, Int64($0), topic: "Daily show", title: "Tideline Tonight \($0)") }
    + (1055...1057).map { signal(.read, Int64($0), topic: "Housing", title: "Rents, part \($0)") }
    + (1058...1060).map { signal(.read, Int64($0), topic: "Strikes", title: "Dock strike, week \($0)") }
private let busy = FeedLearning.aggregate(history, now: now)

private func forYou(_ rows: [FeedRow]) -> [Int64] { rows.compactMap { r in r.context?.section == .forYou ? r.item?.id : nil } }
private func busyRow(_ rows: [FeedRow]) -> (at: Int, hidden: Int, open: Bool, why: String)? {
    for (n, r) in rows.enumerated() { if case .busy(_, _, let hidden, let open, let why) = r.kind { return (n, hidden, open, why) } }
    return nil
}

/// Six new Tideline posts and one from elsewhere.
private func today() -> [SocialItem] {
    [item(1, hours: 1, score: 2, fit: .yes, why: "Housing, like posts you read here"),
     item(2, hours: 2, score: 1, fit: .yes),
     item(3, hours: 3, score: 3, fit: .yes, why: "Strikes, like posts you read here"),
     item(4, hours: 4, score: 3, fit: .no),
     item(5, hours: 5),
     item(6, hours: 6, score: 2, fit: .unsure),
     item(9, source: "Lantern Security", hours: 1, score: 3)]
}

/// The judge, standing in for the model: "yes" for a title that says housing, else "no"; counts its calls.
private final class StubJudge: FeedWithinJudging, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput])] = []
    var fails = false
    var calls: [(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput])] { lock.withLock { seen } }

    func judge(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput]) async -> [Int64: FeedWithinVerdict]? {
        lock.withLock { seen.append((source, examples, posts)) }
        if fails { return nil }
        var out: [Int64: FeedWithinVerdict] = [:]
        for p in posts { out[p.id] = FeedWithinVerdict(fit: p.title.contains("housing") ? .yes : .no, why: "stub") }
        out[-1] = FeedWithinVerdict(fit: .yes)          // an id nobody asked about
        return out
    }
}

@MainActor @Suite struct BusySourceFeedsTests {
    // MARK: Safe with little history

    @Test func withNothingLearnedTheListIsExactlyAsBefore() {
        // Verdicts left on items mean nothing while the source is not busy: no fold line, nothing held out of For you.
        let items = today()
        let plain = items.map { i -> SocialItem in var i = i; i.within = nil; return i }
        let a = FeedRanking.build(items, favourites: FeedFavourites(), now: now, expanded: [])
        let b = FeedRanking.build(plain, favourites: FeedFavourites(), now: now, expanded: [])
        #expect(a.map(\.id) == b.map(\.id))
        #expect(busyRow(a) == nil)
        #expect(FeedRanking.isPick(item(4, score: 3, fit: .no)), "a 'no' from before the source calmed down hides nothing")
        // A little history (a few archives): still no fold line, and the item keeps its group under More.
        let little = FeedLearning.aggregate(Array(history.prefix(5)), now: now)
        let c = FeedRanking.build(items, favourites: FeedFavourites(), now: now, options: FeedListOptions(learning: little))
        #expect(busyRow(c) == nil)
    }

    // MARK: The list

    @Test func theBestTwoRiseAndTheRestFoldIntoOneLine() throws {
        let rows = FeedRanking.build(today(), favourites: FeedFavourites(), now: now, options: FeedListOptions(learning: busy))
        // Tideline's best two (3: 3 + yes, 1: 2 + yes) and the other source's pick; nothing else of Tideline shows.
        #expect(Set(forYou(rows)) == [3, 1, 9])
        let line = try #require(busyRow(rows))
        #expect(line.hidden == 4 && !line.open)
        #expect(line.why == "You read Tideline on housing and strikes; you skip its daily show posts.")
        #expect(rows[line.at].isSelectable && rows[line.at].id == "m:busy:tideline")
        // Right under Tideline's last shown post.
        #expect(rows[line.at - 1].item?.sourceTitle == "Tideline")
        // One line, not two: no Tideline group under More.
        #expect(!rows.contains { $0.group?.key == "source:tideline" })
        // The header counts and archives everything under it, folded or not.
        guard case .section(_, let ids) = try #require(rows.first { $0.section == .forYou }).kind else { return }
        #expect(Set(ids) == [1, 2, 3, 4, 5, 6, 9])
        // The risen rows carry the judge's reason, and the source's reason for the hover.
        let top = try #require(rows.first { $0.item?.id == 3 }?.context)
        #expect(top.reason == "Strikes, like posts you read here" && top.busyWhy == line.why)
        #expect(rows.first { $0.item?.id == 9 }?.context?.busyWhy == nil)
    }

    @Test func theLineOpensInPlaceBestFirstAndClosesAgain() throws {
        let open = FeedRanking.build(today(), favourites: FeedFavourites(), now: now,
                                     options: FeedListOptions(expanded: ["busy:tideline"], learning: busy))
        let line = try #require(busyRow(open))
        #expect(line.open && line.hidden == 4)
        // What was folded follows the line: the remaining picks by rank (2 and 6), then the rest (4 "no" last of all by rank, 5).
        let under = open[(line.at + 1)...].prefix(4).compactMap { $0.item?.id }
        #expect(Set(under) == [2, 6, 4, 5] && under.prefix(2).allSatisfy { [2, 6].contains($0) })
    }

    @Test func theModelFoldsAndUnfoldsTheLine() async throws {
        let m = SocialModel(items: today(), feeds: 1, now: { now })
        m.load = { (today(), 1) }
        m.loadSignals = { history }
        await m.refresh()
        #expect(m.learning.isBusy("Tideline"))
        let closed = try #require(busyRow(m.rows))
        #expect(!closed.open && !m.rows.contains { $0.item?.id == 5 })
        m.activate("m:busy:tideline")
        #expect(busyRow(m.rows)?.open == true && m.rows.contains { $0.item?.id == 5 }, "what was folded is one click away")
        m.activate("m:busy:tideline")
        #expect(busyRow(m.rows)?.open == false)
    }

    @Test func aVerdictDecidesThePickOnlyForABusySource() {
        #expect(FeedRanking.isPick(item(1, score: 1, fit: .yes), learning: busy), "like what you read: a 1 comes in")
        #expect(!FeedRanking.isPick(item(1, score: 0, fit: .yes), learning: busy), "but never a 0")
        #expect(FeedRanking.isPick(item(1, fit: .yes), learning: busy), "not scored yet")
        #expect(!FeedRanking.isPick(item(1, score: 3, fit: .no), learning: busy), "like what you dismissed: never")
        var lifted = item(1, score: 3, fit: .no)
        lifted.lift = FeedLift(text: "About Rowan Vale", name: "Rowan Vale", score: 41, place: .subject)
        #expect(FeedRanking.isPick(lifted, learning: busy), "what you follow still wins")
        // Unsure, or not judged: the topic cells, then the usual rule. A busy source is not marked down as a whole.
        #expect(FeedRanking.isPick(item(1, score: 2, fit: .unsure), learning: busy))
        #expect(FeedRanking.isPick(item(1, score: 1, topic: "Housing"), learning: busy), "a topic you read there lifts a 1")
        #expect(!FeedRanking.isPick(item(1, score: 2, topic: "Daily show"), learning: busy), "a topic you skip there drops a 2")
        #expect(FeedRanking.learned(item(1, score: 2), busy) == 0)
    }

    @Test func aBusySourceWithNoPickTodayStaysAsItsGroup() {
        let quiet = [item(1, score: 2, fit: .no), item(2, score: 1, fit: .no), item(9, source: "Lantern Security", score: 3)]
        let rows = FeedRanking.build(quiet, favourites: FeedFavourites(), now: now, options: FeedListOptions(learning: busy))
        #expect(busyRow(rows) == nil && forYou(rows) == [9])
        #expect(rows.contains { $0.group?.key == "source:tideline" }, "still one visible line for it")
    }

    @Test func oneOrTwoPicksAndNothingElseNeedNoLine() {
        let rows = FeedRanking.build([item(1, score: 3, fit: .yes), item(2, score: 2, fit: .yes)], favourites: FeedFavourites(), now: now,
                                     options: FeedListOptions(learning: busy))
        #expect(busyRow(rows) == nil && forYou(rows) == [1, 2])
    }

    // MARK: Quick archive

    @Test func archivingAtOnceIsQuickAndAfterALookIsNot() {
        var t = now
        let m = SocialModel(items: [item(1, score: 3), item(2, hours: 1, score: 3), item(3, hours: 3, score: 3), item(4, hours: 4, score: 3)],
                            feeds: 1, now: { t })
        var recorded: [FeedSignal] = []
        m.recordSignals = { recorded += $0 }
        m.setLayout(.single)
        m.select("i:1")
        m.archive(m.items.first { $0.id == 4 }!)                    // straight from its row
        let quick = recorded.first { $0.kind == .archivedQuickly && $0.itemID == 4 }
        #expect(quick?.title == "Story 4", "quick, and the title goes with it for the judge's examples")
        m.select("i:2")
        t = t.addingTimeInterval(2)
        m.archive(m.items.first { $0.id == 2 }!)                    // two seconds in the reader
        #expect(recorded.contains { $0.kind == .archivedQuickly && $0.itemID == 2 })
        m.select("i:3")
        t = t.addingTimeInterval(9)
        m.archive(m.items.first { $0.id == 3 }!)                    // looked at for nine seconds first
        #expect(recorded.contains { $0.kind == .archivedUnopened && $0.itemID == 3 })
        #expect(!recorded.contains { $0.kind == .archivedQuickly && $0.itemID == 3 })
    }

    // MARK: Store and the pass

    func storeWithItems() throws -> (CounterphaseStore, FeedStore, [SocialItem]) {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://tideline.example.org/feed")!, kind: .blog, title: "Tideline", now: now)
        try feeds.record(ParsedFeed(title: "Tideline", link: nil, entries: (1...20).map { n in
            FeedEntry(guid: "g\(n)", title: n % 4 == 0 ? "On housing \(n)" : "Tideline Tonight \(n)", link: "https://tideline.example.org/\(n)",
                      author: nil, published: now.addingTimeInterval(-Double(n) * 600), text: "Text \(n).")
        }), feedID: id, now: now)
        return (store, feeds, try feeds.items())
    }

    @Test func verdictsAndTitlesAreKeptAndForgotten() throws {
        let (_, feeds, items) = try storeWithItems()
        let first = try #require(items.first)
        #expect(first.within == nil)
        try feeds.setWithin([first.id: FeedWithinVerdict(fit: .yes, why: "Housing, like posts you read here")], model: "stub", now: now)
        #expect(try feeds.items().first { $0.id == first.id }?.within == FeedWithinVerdict(fit: .yes, why: "Housing, like posts you read here"))
        try feeds.record([first.signal(.archivedQuickly, at: now), first.signal(.shown, at: now)])
        let back = try feeds.signals(now: now)
        #expect(back.first { $0.kind == .archivedQuickly }?.title == first.title)
        #expect(back.first { $0.kind == .shown }?.title == "")
        // An "unsure" is asked again after a thumb on that feed; a "yes" stays.
        let second = items[1]
        try feeds.setWithin([second.id: FeedWithinVerdict(fit: .unsure)], model: "stub", now: now)
        try feeds.clearUnsureWithin(feedOf: first.id)
        #expect(try feeds.items().first { $0.id == second.id }?.within == nil)
        #expect(try feeds.items().first { $0.id == first.id }?.within?.fit == .yes)
        try feeds.resetLearning()
        #expect(try feeds.signals(now: now).isEmpty && feeds.items().allSatisfy { $0.within == nil })
    }

    @Test func thePassAsksOnceInBatchesAndOnlyWithEnoughExamples() async throws {
        let (_, feeds, items) = try storeWithItems()
        // Not busy, or busy without titled examples: no job, so no call. This is every fresh install.
        #expect(FeedWithinRun.jobs(items, signals: [], learning: .none, now: now).isEmpty)
        #expect(FeedWithinRun.jobs(items, signals: history.map { s in var s = s; s.title = ""; return s }, learning: busy, now: now).isEmpty)
        var blocked = items
        blocked[0].aiBlocked = "Not summarised: this source's terms"
        blocked[1].within = FeedWithinVerdict(fit: .no)
        blocked[2].seen = true
        let jobs = FeedWithinRun.jobs(blocked, signals: history, learning: busy, now: now)
        #expect(jobs.count == 1 && jobs[0].source == "Tideline")
        #expect(jobs[0].posts.count == FeedWithinPrompt.perSource, "newest first, capped")
        #expect(!jobs[0].posts.contains { [blocked[0].id, blocked[1].id, blocked[2].id].contains($0.id) })
        #expect(jobs[0].examples.read.count == 6 && jobs[0].examples.dismissed.count == 6)

        let judge = StubJudge()
        let n = await FeedWithinRun.judge(jobs, judge: judge) { try? feeds.setWithin($0, model: "stub", now: now) }
        #expect(n == 16 && judge.calls.count == 2 && judge.calls.allSatisfy { $0.posts.count == FeedWithinPrompt.batch })
        let after = try feeds.items()
        #expect(after.filter { $0.within?.fit == .yes }.allSatisfy { $0.title.contains("housing") })
        #expect(after.filter { $0.within != nil }.count == 16, "the invented id wrote nothing")
        // Asked once: what was judged is not sent again.
        #expect(FeedWithinRun.jobs(after, signals: history, learning: busy, now: now).first?.posts.count == 4)
        // A failing judge writes nothing and stops; the calls are capped.
        let failing = StubJudge(); failing.fails = true
        #expect(await FeedWithinRun.judge(jobs, judge: failing) { _ in } == 0 && failing.calls.count == 1)
        let capped = StubJudge()
        _ = await FeedWithinRun.judge(jobs, judge: capped, maxCalls: 1) { _ in }
        #expect(capped.calls.count == 1)
    }

    // MARK: Settings → What Counterphase learned

    @Test func noticedSaysBusyPlainlyAndOffersNoRule() throws {
        let noticed = TaughtNoticed.feeds(busy)
        let row = try #require(noticed.first)
        #expect(row.line == "Tideline posts a lot. Counterphase picks the few you read." && !row.keepable)
        #expect(row.help == "You read Tideline on housing and strikes; you skip its daily show posts.")
        #expect(!noticed.contains { $0.line == "You often skip Tideline" })
        #expect(TaughtNoticed.feeds(.none).isEmpty)
    }
}
