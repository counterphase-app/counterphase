// Favourites relevance ranking, per-source throttling and Calmness curation in Feeds: prolific favourite channels
// never bury quieter favourites or relevant picks under generic newest-first clips, and changing Calmness resets
// manual tier/run/busy expansions immediately. Synthetic channels only; no network or real personal data.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, source: String, hours: Double, kind: FeedURL.Kind = .video,
                  relevance: Int? = nil, interest: String? = nil, score: Double = 0,
                  lift: FeedLift? = nil, taught: TaughtMark? = nil, topic: String = "") -> SocialItem {
    var i = SocialItem(id: id, feedID: Int64(abs(source.hashValue % 1000)), creator: source, title: "\(source) #\(id)",
                       link: URL(string: "https://example.org/\(id)"), published: now.addingTimeInterval(-hours * 3600),
                       text: "Summary for story \(id).", kind: kind, seen: false)
    i.sourceTitle = source
    i.relevance = relevance
    i.interest = interest
    i.score = score
    i.lift = lift
    i.taught = taught
    i.relevanceTopic = topic
    return i
}

private func favouriteItems(_ rows: [FeedRow]) -> [Int64] {
    rows.compactMap { r in r.context?.section == .favourites ? r.item?.id : nil }
}

private func runRow(_ rows: [FeedRow], source: String) -> (key: String, hidden: Int)? {
    for r in rows {
        if case .run(let key, let s, let hidden) = r.kind, s == source { return (key, hidden) }
    }
    return nil
}

/// 8 clips in 4 hours from a prolific channel (clip 6 matches an interest and high relevance, the rest are ordinary),
/// alongside 2 quieter favourite channels posting once.
private func prolificFixture() -> ([SocialItem], FeedFavourites) {
    let prolific = (1...8).map { n -> SocialItem in
        let isRelevant = n == 6
        return item(Int64(n), source: "Daily Politics Clips", hours: Double(n) * 0.5, kind: .video,
                    relevance: isRelevant ? 3 : 1, interest: isRelevant ? "AI" : nil)
    }
    let quietA = item(9, source: "AI Research Weekly", hours: 10, kind: .video, relevance: 2)
    let quietB = item(10, source: "Craft Workshop", hours: 18, kind: .blog)
    let favs = FeedFavourites(["Daily Politics Clips", "AI Research Weekly", "Craft Workshop"])
    return (prolific + [quietA, quietB], favs)
}

@MainActor @Suite struct FeedRankingFavouritesCalmnessTests {
    @Test func calmSurfacesBestPickFromProlificChannelAndProtectsQuieterFavourites() throws {
        let (list, favs) = prolificFixture()
        let rows = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions(calmness: .calm))

        // Only 1 post from Daily Politics Clips (clip 6, the interest/high-relevance match) + both quieter favourites.
        #expect(favouriteItems(rows) == [6, 9, 10])
        let run = try #require(runRow(rows, source: "Daily Politics Clips"))
        #expect(run.key == "run:favourites:daily politics clips" && run.hidden == 7)

        // Opening the folded run shows the remaining 7 clips from Daily Politics Clips in place.
        let opened = FeedRanking.build(list, favourites: favs, now: now,
                                       options: FeedListOptions(expanded: [run.key], calmness: .calm))
        let openedIDs = favouriteItems(opened)
        #expect(openedIDs.count == 10)
        #expect(Array(openedIDs.prefix(8)) == [6, 1, 2, 3, 4, 5, 7, 8])
    }

    @Test func calmAllowsSecondPostOnlyForExplicitSignalNotPlainSourceStar() throws {
        // Source-star TaughtMark on every clip must NOT bypass Calm's 1-per-source cap.
        let starMark = TaughtMark(effect: .more, record: "star-1", why: "More · Daily Politics Clips · your rule", isSourceStar: true)
        let starredClips: [SocialItem] = (1...8).map { (n: Int) -> SocialItem in
            let rel: Int = n == 6 ? 3 : 1
            let interest: String? = n == 6 ? "AI" : nil
            return item(Int64(n), source: "Daily Politics Clips", hours: Double(n) * 0.5,
                        relevance: rel, interest: interest, taught: starMark)
        }
        let quiet = item(9, source: "AI Research Weekly", hours: 10, relevance: 2)
        let favs = FeedFavourites(["Daily Politics Clips", "AI Research Weekly"])

        let starOnlyRows = FeedRanking.build(starredClips + [quiet], favourites: favs, now: now,
                                             options: FeedListOptions(calmness: .calm))
        #expect(favouriteItems(starOnlyRows) == [6, 9], "a source star alone still caps Calm at 1 per source")
        #expect(runRow(starOnlyRows, source: "Daily Politics Clips")?.hidden == 7)

        // When a second post has an explicit non-star taught-more match, Calm allows 2 posts from that source.
        var withSecondMatch = starredClips
        withSecondMatch[3].taught = TaughtMark(effect: .more, record: "topic-1", why: "More · Energy policy · your rule", isSourceStar: false)
        let twoMatchRows = FeedRanking.build(withSecondMatch + [quiet], favourites: favs, now: now,
                                             options: FeedListOptions(calmness: .calm))
        #expect(favouriteItems(twoMatchRows) == [6, 9, 4], "interleaved: second explicit match surfaces after quieter favourite")
        #expect(runRow(twoMatchRows, source: "Daily Politics Clips")?.hidden == 6)
    }

    @Test func balancedInterleavesUpToTwoBestPostsPerFavouriteSource() throws {
        let (list, favs) = prolificFixture()
        let rows = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions(calmness: .balanced))

        // Round 0: top pick from every favourite source [6, 9, 10]; Round 1: 2nd best from Daily Politics Clips [1].
        #expect(favouriteItems(rows) == [6, 9, 10, 1])
        let run = try #require(runRow(rows, source: "Daily Politics Clips"))
        #expect(run.hidden == 6)
    }

    @Test func showMoreSurfacesGenerousStreamBeforeFolding() throws {
        let (list, favs) = prolificFixture()
        let rows = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions(calmness: .showMore))

        // Up to 4 from Daily Politics Clips + 2 quieter favourites = 6 shown, 4 folded.
        #expect(favouriteItems(rows) == [6, 9, 10, 1, 2, 3])
        let run = try #require(runRow(rows, source: "Daily Politics Clips"))
        #expect(run.hidden == 4)
    }

    @Test func relevanceSignalsOutrankRawRecencyWhileEqualRelevanceStaysNewestFirst() {
        let clickbait = item(1, source: "Daily Politics Clips", hours: 0.2, relevance: 0)
        let ordinaryNew = item(2, source: "Daily Politics Clips", hours: 0.5)
        let ordinaryOld = item(3, source: "Daily Politics Clips", hours: 8.0)
        let highScore = item(4, source: "Daily Politics Clips", hours: 20.0, score: 4.5)
        let lifted = item(5, source: "Daily Politics Clips", hours: 24.0,
                          lift: FeedLift(text: "About Rowan Vale", name: "Rowan Vale", score: 25, place: .subject))

        let ordered = FeedRanking.favouritesOrder([clickbait, ordinaryOld, ordinaryNew, highScore, lifted], now: now)
        #expect(ordered.map(\.id) == [5, 4, 2, 3, 1], "lift and high filter score beat newer ordinary clips; AI 0 sinks last")

        // Learned topic preference also lifts a relevant post from a prolific favourite channel.
        let t = Int(now.timeIntervalSince1970)
        let signals = [
            FeedSignal(ts: t, itemID: 90, source: "Other", topics: ["Semiconductors"], kind: .readDeeply),
            FeedSignal(ts: t, itemID: 91, source: "Other", topics: ["Semiconductors"], kind: .saved),
            FeedSignal(ts: t, itemID: 92, source: "Other", topics: ["Gossip"], kind: .disliked),
        ]
        let learning = FeedLearning.aggregate(signals, now: now)
        let gossip = item(11, source: "Daily Politics Clips", hours: 0.5, topic: "Gossip")
        let chips = item(12, source: "Daily Politics Clips", hours: 12.0, topic: "Semiconductors")
        let learnedOrder = FeedRanking.favouritesOrder([gossip, chips], learning: learning, now: now)
        #expect(learnedOrder.map(\.id) == [12, 11])
    }

    @Test func switchingCalmnessInSocialModelResetsExpandedTiersAndRunsImmediately() throws {
        let (favItems, favs) = prolificFixture()
        let moreGroup = [
            item(20, source: "Tech Desk", hours: 2, kind: .blog),
            item(21, source: "Tech Desk", hours: 4, kind: .blog),
        ]
        let forYouItems: [SocialItem] = (30...35).map { (n: Int) -> SocialItem in
            item(Int64(n), source: "Source \(n)", hours: Double(n - 29), kind: .blog, relevance: 3)
        }
        let m = SocialModel(items: favItems + moreGroup + forYouItems, feeds: 10, now: { now })
        m.favourites = favs
        m.calmness = .showMore

        // User manually expands Favourites, For you, a source run and a More group.
        m.expanded = ["tier:favourites", "tier:forYou", "run:favourites:daily politics clips", "busy:tideline", "source:tech desk"]
        #expect(favouriteItems(m.rows).count == 10, "all 10 favourites shown while expanded")

        // Switching to Calm immediately collapses tier/run/busy expansions and re-curates the list.
        m.calmness = .calm
        #expect(!m.expanded.contains("tier:favourites"))
        #expect(!m.expanded.contains("tier:forYou"))
        #expect(!m.expanded.contains("run:favourites:daily politics clips"))
        #expect(!m.expanded.contains("busy:tideline"))
        #expect(m.expanded.contains("source:tech desk"), "ordinary More groups stay untouched")
        #expect(favouriteItems(m.rows) == [6, 9, 10])
        #expect(runRow(m.rows, source: "Daily Politics Clips")?.hidden == 7)

        // Switching Calmness from Settings via reloadListModes() also collapses manual expansion at once.
        let suiteName = "feeds-calm-reset-\(UUID().uuidString)"
        let store = try #require(UserDefaults(suiteName: suiteName))
        defer { store.removePersistentDomain(forName: suiteName) }
        m.listStore = store
        m.calmness = .balanced
        m.toggle("tier:favourites")
        #expect(favouriteItems(m.rows).count == 10)
        FeedCalmness.save(.calm, forKey: FeedCalmness.feedsKey, defaults: store)
        m.reloadListModes()
        #expect(m.calmness == .calm)
        #expect(!m.expanded.contains("tier:favourites"))
        #expect(favouriteItems(m.rows) == [6, 9, 10])
    }
}
