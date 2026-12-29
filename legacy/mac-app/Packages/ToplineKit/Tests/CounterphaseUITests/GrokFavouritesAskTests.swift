// Favourite people on X and "Search X via Grok" in Ask (6 December 2026), on an in-memory store with a fake xAI:
// batching by xAI's 20-handle limit, the feed row and its items, the schedule and Refresh now, the topics' daily runs
// left alone, partial failures, the hand-made topic replaced, and Ask routing X questions to a live search (Feeds and
// the Brief). Synthetic handles and example domains only; no live calls; the test key is never printed.

import Testing
import Foundation
import Synchronization
import GRDB
import CounterphaseCore
import CounterphaseStore
import CounterphaseModels
@testable import CounterphaseUI

@Suite(.serialized) struct GrokFavouritesTests {
    typealias G = GrokResearchRunnerTests
    static let t0 = G.t0

    static func rig(people: Int, responses: [ConnectionHTTPResponse]? = nil, consent: Bool = true, key: Bool = true,
                    favourites: GrokFavouritesSettings = GrokFavouritesSettings(intervalHours: 6),
                    topics: [GrokTopicSpec] = [], dailyRuns: Int = 6) throws -> G.Rig {
        let r = try G.rig(responses ?? [G.answer()], consent: consent, key: key, topics: topics, dailyRuns: dailyRuns)
        try GrokStateBox.updateSettings(r.store) { $0.favourites = favourites }
        let store = FavouritePeopleStore(r.store.db)
        for i in 0..<people {
            try store.save(FavouritePerson(name: "Person \(i)", aliases: ["@person_\(i)"], address: "", prioritise: true), now: 100 + i)
        }
        return r
    }

    /// A per-person answer: handle → status ids (all cited). `replies` marks ids answered as replies to @dee_example,
    /// `quotes` as quotes of @eve_example.
    static func people(_ posts: [(String, [String])], replies: Set<String> = [], quotes: Set<String> = [],
                       cited: [String]? = nil) -> ConnectionHTTPResponse {
        var people: [[String: Any]] = []
        var ids: [String] = []
        for (handle, list) in posts {
            let items: [[String: Any]] = list.map { id in
                ids.append(id)
                let kind = replies.contains(id) ? "reply" : quotes.contains(id) ? "quote" : "post"
                let context: [String: Any] = kind == "reply"
                    ? ["handle": "dee_example", "display_name": "Dee", "url": "https://x.com/dee_example/status/9\(id)", "text": "Is the 7:10 ever on time?"]
                    : kind == "quote" ? ["handle": "eve_example", "display_name": "Eve", "url": "", "text": "A thread on fares."]
                    : ["handle": "", "display_name": "", "url": "", "text": ""]
                return ["url": "https://x.com/\(handle)/status/\(id)", "handle": handle, "display_name": "", "time": "2026-12-02T0\(id.last ?? "0"):00:00Z",
                        "kind": kind, "text": "Post \(id) from \(handle).", "context": context, "images": id.hasSuffix("7") ? ["A chart"] : []]
            }
            people.append(["handle": handle, "display_name": "", "headline": "What \(handle) said", "summary": "\(handle) talked about trains.",
                           "key_points": [], "posts": items])
        }
        let text = String(decoding: try! JSONSerialization.data(withJSONObject: ["people": people]), as: UTF8.self)
        let o: [String: Any] = [
            "id": "resp_\(UUID().uuidString.prefix(8))", "model": "grok-4.3", "status": "completed",
            "citations": (cited ?? ids).map { "https://x.com/i/status/\($0)" } + ids.map { "https://x.com/dee_example/status/9\($0)" },
            "output": [["type": "message", "role": "assistant", "content": [["type": "output_text", "text": text, "annotations": []]]]],
            "usage": ["input_tokens": 2000, "output_tokens": 3000, "total_tokens": 5000, "num_server_side_tools_used": 3,
                      "server_side_tool_usage_details": ["x_search_calls": 3, "x_posts_fetched": 30]],
        ]
        return ConnectionHTTPResponse(status: 200, data: try! JSONSerialization.data(withJSONObject: o))
    }

    static func handlesSent(_ r: G.Rig) -> [[String]] {
        r.http.sent.map { (($0.body["tools"] as? [[String: Any]])?.first?["allowed_x_handles"] as? [String]) ?? [] }
    }

    static func items(_ r: G.Rig) throws -> [SocialItem] {
        try FeedStore(r.store.db).items().filter { $0.sourceTitle == GrokFavourites.title }
    }

    @Test func refreshSendsBatchesOfTwentyAndMakesOneItemPerPerson() async throws {
        let r = try Self.rig(people: 25, responses: [Self.people([("person_0", ["11"]), ("person_20", ["21", "22"])])])
        let outcome = await r.runner.refreshFavourites(now: Self.t0, manual: false)
        #expect(outcome == .done(posts: 3, batches: 2), "person_0 from the first batch, person_20 from the second")
        let sent = Self.handlesSent(r)
        #expect(sent.map(\.count) == [20, 5])
        #expect(Set(sent.flatMap { $0 }).count == 25)
        let user = try #require((r.http.sent.first?.body["input"] as? [[String: Any]])?.first?["content"] as? String)
        #expect(user.hasPrefix("Accounts, each with the start of its period (UTC):\n@person_0 since 2026-12-01 08:00") && user.contains("at most 24 notable posts"))
        #expect(!user.contains("Person 0"), "names from Favourite people never go to xAI")
        let format = (r.http.sent.first?.body["text"] as? [String: Any])?["format"] as? [String: Any]
        #expect(format?["name"] as? String == XPeopleAPI.schemaName)
        #expect(r.http.sent.allSatisfy { $0.headers["Authorization"] == "Bearer \(G.key)" })

        let feeds = try FeedStore(r.store.db).feeds()
        #expect(feeds.contains { $0.url == GrokFavouritesFeed.url && $0.title == GrokFavourites.title })
        let items = try Self.items(r)
        #expect(items.count == 2 && items.allSatisfy { $0.source == .grokResearch && SocialModel.isGrokFavourites($0) })
        let byCreator = Dictionary(uniqueKeysWithValues: items.map { ($0.creator, $0) })
        let p20 = try #require(byCreator["Person 20"]?.x?.person, "the card carries the favourite's own name")
        #expect(p20.handle == "person_20" && p20.posts.map(\.id) == ["22", "21"] && p20.favouriteName == "Person 20")
        #expect(byCreator["Person 20"]?.title == "What person_20 said" && byCreator["Person 20"]?.gist == "person_20 talked about trains.")
        #expect(byCreator["Person 0"]?.link?.absoluteString == "https://x.com/person_0/status/11")

        let state = GrokStateBox.state(r.store)
        #expect(state.tally.runs == 2 && state.tally.runsUsed(now: Self.t0, calendar: r.runner.calendar) == 0,
                "counted in the totals, not the topics' daily runs")
        #expect(state.favourites?.guids.count == 2 && state.favourites?.lastUsage?.xPostsFetched == 60)
    }

    @Test func aPersonsNewCardReplacesTheirUnseenOlderOneAndOldBatchItemsGo() async throws {
        let r = try Self.rig(people: 3, responses: [Self.people([("person_0", ["11"]), ("person_1", ["12"])])])
        // A one-per-batch item from before 7 December, unseen.
        let feedID = try GrokFavouritesFeed.ensureRow(r.store, now: Self.t0)
        try FeedStore(r.store.db).record(ParsedFeed(title: GrokFavourites.title, link: nil, entries: [
            FeedEntry(guid: "grok:favourites:0:resp_old", title: "Old batch", link: nil, author: "Grok summary", published: Self.t0, text: "Old.")]),
                                         feedID: feedID, now: Self.t0)
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true).ran)
        #expect(try Self.items(r).map(\.title).sorted() == ["What person_0 said", "What person_1 said"])
        var runner = GrokResearchRunner(store: r.store, http: FakeGrokSequence([Self.people([("person_0", ["13"])])]), secrets: r.secrets, file: nil)
        runner.calendar = r.runner.calendar
        #expect(await runner.refreshFavourites(now: Self.t0.addingTimeInterval(7 * 3600), manual: true) == .done(posts: 1, batches: 1))
        let items = try Self.items(r)
        #expect(items.count == 2, "person_0's new card replaced the older one; person_1, quiet this time, keeps theirs")
        let p0 = try #require(items.first { $0.creator == "Person 0" }?.x?.person)
        #expect(p0.posts.map(\.id) == ["13"] && p0.quiet == ["person_1", "person_2"])
    }

    @Test func postsModeMakesOneItemPerPostAndKeepsAPostOnce() async throws {
        let r = try Self.rig(people: 3, responses: [Self.people([("person_0", ["11", "12"]), ("person_1", ["13"])])],
                             favourites: GrokFavouritesSettings(intervalHours: 6, showAs: .posts))
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 3, batches: 1))
        var items = try Self.items(r)
        #expect(Set(items.map(\.title)) == ["Post 11 from person_0.", "Post 12 from person_0.", "Post 13 from person_1."])
        #expect(items.allSatisfy { $0.x?.post != nil && $0.x?.person == nil && $0.gist.isEmpty && $0.gistTried })
        #expect(items.first { $0.title.hasPrefix("Post 13") }?.creator == "Person 1")
        // The same post found again stays one item; a new one is added; earlier unseen posts stay, like a timeline.
        var runner = GrokResearchRunner(store: r.store, http: FakeGrokSequence([Self.people([("person_0", ["12", "14"])])]), secrets: r.secrets, file: nil)
        runner.calendar = r.runner.calendar
        #expect(await runner.refreshFavourites(now: Self.t0.addingTimeInterval(7 * 3600), manual: true).ran)
        items = try Self.items(r)
        #expect(items.count == 4 && Set(items.compactMap { $0.x?.post?.id }) == ["11", "12", "13", "14"])
    }

    @Test func switchingLayoutRewritesTheFeedWithoutARequest() async throws {
        let r = try Self.rig(people: 3, responses: [Self.people([("person_0", ["11", "12"]), ("person_1", ["13"])])])
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true).ran)
        #expect(try Self.items(r).count == 2)
        #expect(r.runner.relayoutFavourites(.posts, now: Self.t0.addingTimeInterval(60)))
        let posts = try Self.items(r)
        #expect(posts.count == 3 && posts.allSatisfy { $0.x?.post != nil })
        #expect(r.runner.relayoutFavourites(.people, now: Self.t0.addingTimeInterval(120)))
        let people = try Self.items(r)
        #expect(people.count == 2 && people.allSatisfy { $0.x?.person != nil })
        #expect(r.http.count == 1, "only the refresh went to xAI")
        // Off: the feed and the kept digests go.
        try GrokStateBox.updateSettings(r.store) { $0.favourites.enabled = false }
        _ = await r.runner.runDue(now: Self.t0.addingTimeInterval(180))
        #expect(GrokFavouritesDigests.load(r.store).people.isEmpty && !r.runner.relayoutFavourites(.posts, now: Self.t0))
    }

    @Test func leaveOutRepliesAsksForLessAndDropsReplies() async throws {
        let answer = Self.people([("person_0", ["11", "12"])], replies: ["12"])
        let on = try Self.rig(people: 2, responses: [answer], favourites: GrokFavouritesSettings(intervalHours: 6, leaveOutReplies: true))
        #expect(await on.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 1, batches: 1))
        #expect((on.http.sent.first?.body["instructions"] as? String)?.contains("Leave out replies") == true)
        #expect(try Self.items(on).first?.x?.person?.posts.map(\.id) == ["11"])
        let off = try Self.rig(people: 2, responses: [answer])
        #expect(await off.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 2, batches: 1), "replies are in by default")
        #expect((off.http.sent.first?.body["instructions"] as? String)?.contains("Leave out replies") == false)
    }

    @Test func cardsCarryReplyAndQuoteContextAndOnlyCitedPosts() async throws {
        let answer = Self.people([("person_0", ["11", "12", "17"]), ("person_1", ["18"])], replies: ["11"], quotes: ["12"],
                                 cited: ["11", "12", "17"])
        let r = try Self.rig(people: 2, responses: [answer])
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 3, batches: 1))
        let item = try #require(try Self.items(r).first)
        let d = try #require(item.x?.person)
        let reply = try #require(d.posts.first { $0.id == "11" })
        #expect(reply.kind == .reply && reply.context?.handle == "dee_example" && reply.context?.url != nil)
        let quote = try #require(d.posts.first { $0.id == "12" })
        #expect(quote.kind == .quote && quote.context?.text == "A thread on fares." && quote.context?.url == nil)
        #expect(d.posts.first { $0.id == "17" }?.images == ["A chart"])
        #expect(d.quiet == ["person_1"], "person_1's only post was not cited")
        #expect(item.text.contains("Replying to @dee_example (Dee): Is the 7:10 ever on time?") && item.text.contains("Picture: A chart"))
        #expect(item.text.contains(GrokFavouritesFeed.footer))
        #expect(GrokStateBox.state(r.store).favourites?.status?.contains("1 left out") == true)
    }

    @Test func nothingRunsWithoutConsentKeyOrHandles() async throws {
        let noConsent = try Self.rig(people: 2, consent: false)
        #expect(await noConsent.runner.refreshFavourites(now: Self.t0, manual: true) == .needsConsent)
        #expect(await noConsent.runner.runDue(now: Self.t0) == 0)
        let noKey = try Self.rig(people: 2, key: false)
        #expect(await noKey.runner.refreshFavourites(now: Self.t0, manual: true) == .needsKey)
        let nobody = try Self.rig(people: 0)
        #expect(await nobody.runner.refreshFavourites(now: Self.t0, manual: true) == .noHandles)
        #expect(await nobody.runner.runDue(now: Self.t0) == 0)
        let off = try Self.rig(people: 2, favourites: GrokFavouritesSettings(enabled: false, intervalHours: 6))
        #expect(await off.runner.refreshFavourites(now: Self.t0, manual: true) == .off)
        for r in [noConsent, noKey, nobody, off] { #expect(r.http.count == 0) }
    }

    @Test func scheduleAndRefreshNow() async throws {
        // All three post each time, so none of them is checked less often.
        let r = try Self.rig(people: 3, responses: [Self.people([("person_0", ["11"]), ("person_1", ["12"]), ("person_2", ["13"])])])
        #expect(await r.runner.runDue(now: Self.t0) == 1)
        #expect(await r.runner.runDue(now: Self.t0.addingTimeInterval(3600)) == 0, "every 6 hours")
        #expect(GrokFavouritesSettings().intervalHours == 6)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(60), manual: true) == .recent)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(3600), manual: true).ran, "Refresh now skips the schedule")
        #expect(await r.runner.runDue(now: Self.t0.addingTimeInterval(7 * 3600 + 60)) == 1)
        #expect(r.http.count == 3)
        // Each account from its last check (an hour of overlap), not a fixed day: the third refresh starts at 08:00,
        // an hour before Refresh now at 09:00.
        let user = try #require((r.http.sent[2].body["input"] as? [[String: Any]])?.first?["content"] as? String)
        #expect(user.contains("@person_0 since 2026-12-02 08:00\n@person_1 since 2026-12-02 08:00"))
    }

    @Test func favouritesRunWhenTheTopicsBudgetIsSpent() async throws {
        // Its own topic: the runner's "already running" lock is per topic id across the whole test process.
        let topic = GrokTopicSpec(query: "wind farm consents")
        let r = try Self.rig(people: 2, topics: [topic], dailyRuns: 1)
        #expect(await r.runner.runDue(now: Self.t0) == 2, "the topic, then the favourites")
        #expect(await r.runner.run(topic.id, now: Self.t0, manual: true) == .overBudget(dailyRuns: 1))
        #expect(r.http.count == 2)
    }

    @Test func aFailedBatchKeepsItsEarlierItem() async throws {
        let both = Self.people([("person_0", ["11"]), ("person_20", ["21"])])
        let r = try Self.rig(people: 25, responses: [both, both])
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 2, batches: 2))
        let before = Set(GrokStateBox.state(r.store).favourites?.guids ?? [])
        // Next refresh: batch 1 answers, batch 2 fails.
        let later = Self.t0.addingTimeInterval(7 * 3600)
        let flaky = FakeGrokSequence([Self.people([("person_0", ["12"])]), G.status(400, message: "bad request")])
        var runner = GrokResearchRunner(store: r.store, http: flaky, secrets: r.secrets, file: nil)
        runner.calendar = r.runner.calendar
        let outcome = await runner.refreshFavourites(now: later, manual: false)
        #expect(outcome == .done(posts: 1, batches: 1))
        let after = Set(GrokStateBox.state(r.store).favourites?.guids ?? [])
        #expect(after.count == 2 && after.intersection(before).count == 1, "person_20's card from the failed batch stays")
        #expect(try Self.items(r).count == 2)
        #expect(GrokStateBox.state(r.store).favourites?.status?.contains("one batch failed") == true)
    }

    @Test(arguments: [401, 403])
    func anAuthFailureStopsTheRemainingBatches(status: Int) async throws {
        let r = try Self.rig(people: 45, responses: [Self.people([("person_0", ["11"])]), G.status(status), G.answer()])
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 1, batches: 1))
        #expect(r.http.count == 2)
        #expect(GrokStateBox.state(r.store).tally.runs == 2)
        #expect(GrokStateBox.state(r.store).favourites?.status?.contains("HTTP \(status)") == true)
    }

    @Test func losingTheKeyStopsTheRemainingBatches() async throws {
        final class TransientKey: SecretReading {
            let reads = Mutex(0)

            func get(_ account: String) throws -> String? {
                // The first read checks the preflight. Lose the key when the second batch tries to use it.
                reads.withLock { count in
                    count += 1
                    return count == 3 ? nil : G.key
                }
            }
        }
        var r = try Self.rig(people: 45, responses: [Self.people([("person_0", ["11"])])])
        let key = TransientKey()
        r.runner.secrets = key
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true) == .done(posts: 1, batches: 1))
        #expect(r.http.count == 1)
        #expect(key.reads.withLock { $0 } == 3)
        #expect(GrokStateBox.state(r.store).tally.runs == 1)
    }

    @Test func allBatchesFailingBacksOff() async throws {
        let r = try Self.rig(people: 2, responses: [G.status(500)])
        guard case .failed = await r.runner.refreshFavourites(now: Self.t0, manual: false) else { Issue.record("expected a failure"); return }
        #expect(GrokStateBox.state(r.store).favourites?.failures == 1)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(7 * 3600), manual: false) != .notDue)
        #expect(try Self.items(r).isEmpty)
    }

    @Test func theHandMadeTopicIsReplacedAndTheFeedGoesWhenOff() async throws {
        let legacy = GrokTopicSpec(query: "Latest notable posts and threads from these people", label: GrokFavourites.title, include: ["person_0"])
        let r = try Self.rig(people: 1, topics: [legacy, GrokTopicSpec(query: "wind farm consents", cadence: .manual)])
        _ = try GrokResearchFeeds.sync(r.store, topics: [legacy], now: Self.t0)
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: true).ran)
        #expect(GrokStateBox.settings(r.store).topics.map(\.query) == ["wind farm consents"])
        #expect(GrokFavouritesFeed.hasRow(r.store))
        // The topic list's sync keeps the favourites row.
        _ = try GrokResearchFeeds.sync(r.store, topics: [], now: Self.t0)
        #expect(GrokFavouritesFeed.hasRow(r.store))
        // Turned off: the next cycle removes the feed with its items.
        try GrokStateBox.updateSettings(r.store) { $0.favourites.enabled = false }
        _ = await r.runner.runDue(now: Self.t0.addingTimeInterval(60))
        #expect(!GrokFavouritesFeed.hasRow(r.store))
        #expect(try Self.items(r).isEmpty)
    }

    // MARK: Search X in Ask

    @Test func searchXNarrowsToANamedFavouriteAndCountsARun() async throws {
        let r = try G.rig([G.answer(headline: "Jo on housing", summary: "Jo argued for more homes.")], topics: [])
        try FavouritePeopleStore(r.store.db).save(FavouritePerson(name: "Jo Example", aliases: ["@jo_example"], address: "", prioritise: true), now: 1)
        guard case .found(let result) = await r.runner.searchX("what is jo example saying on x", now: Self.t0) else {
            Issue.record("no result"); return
        }
        #expect(result.summary == "Jo argued for more homes." && result.posts.count == 1)
        let tool = try #require((r.http.sent.first?.body["tools"] as? [[String: Any]])?.first)
        #expect(tool["allowed_x_handles"] as? [String] == ["jo_example"])
        #expect(tool["from_date"] as? String == "2026-11-25", "a week when the accounts are named")
        #expect(tool["enable_image_understanding"] as? Bool == true)
        let user = try #require((r.http.sent.first?.body["input"] as? [[String: Any]])?.first?["content"] as? String)
        #expect(user.hasPrefix("Question from the reader"))
        #expect(GrokStateBox.state(r.store).tally.runsUsed(now: Self.t0, calendar: r.runner.calendar) == 1)

        let doc = GrokSummaryDocument(result)
        #expect(doc.posts.first?.handle == "@example_fitter" && doc.posts.first?.url?.host() == "x.com")
    }

    @Test func searchXSaysWhereToTurnItOn() async throws {
        let r = try G.rig(consent: false, topics: [])
        #expect(await r.runner.searchX("latest tweets about trains", now: Self.t0) == .unavailable(GrokResearchRunner.xUnavailable))
        #expect(!r.runner.xConnected() && r.http.count == 0)
        let k = try G.rig(topics: [])
        #expect(k.runner.xConnected())
    }


}

/// Answers in order, then fails.
final class FakeGrokSequence: GrokHTTP, @unchecked Sendable {
    private let lock = NSLock()
    private var queue: [ConnectionHTTPResponse]
    init(_ responses: [ConnectionHTTPResponse]) { queue = responses }
    func post(_ url: URL, headers: [String: String], body: Data) async throws -> ConnectionHTTPResponse {
        try lock.withLock {
            guard !queue.isEmpty else { throw URLError(.notConnectedToInternet) }
            return queue.removeFirst()
        }
    }
}

@MainActor @Suite struct GrokXAskTests {
    nonisolated static let result = GrokResearchResult(responseID: "r1", model: "grok-4.3", headline: "Jo on housing", summary: "Jo argued for more homes.",
                                           keyPoints: ["More homes"], posts: [GrokNotablePost(handle: "jo_example", url: URL(string: "https://x.com/jo_example/status/1")!,
                                                                                               gist: "Calls for more homes.", time: nil)],
                                           sources: [], usage: GrokUsage(), incomplete: false, droppedPosts: 0)

    final class Calls: @unchecked Sendable { var x: [String] = []; var ask = 0 }

    @Test func refreshingAvailabilityUpdatesBothModelsAfterKeyAndConsentChanges() async throws {
        let r = try GrokResearchRunnerTests.rig(key: false)
        let runtime = ArchiveFixture.runtime(r.store, actions: HeldMailbox(store: r.store))
        let brief = runtime.shell.brief.ask
        let feed = runtime.shell.social.insights
        await runtime.refreshGrokAvailability(secrets: r.secrets).value
        #expect(!brief.canSearchX && !feed.canSearchX)

        try r.secrets.set(GrokResearchRunnerTests.key, for: GrokResearchRunner.keychainAccount)
        await runtime.refreshGrokAvailability(secrets: r.secrets).value
        #expect(brief.canSearchX && feed.canSearchX)

        try GrokStateBox.updateSettings(r.store) { $0.consent = nil }
        await runtime.refreshGrokAvailability(secrets: r.secrets).value
        #expect(!brief.canSearchX && !feed.canSearchX)
    }

    @Test func feedAskRoutesXQuestionsToALiveSearch() async throws {
        let calls = Calls()
        let m = FeedInsightsModel(services: FeedInsightServices(
            ask: { _ in calls.ask += 1; return nil },
            x: { q in calls.x.append(q); return .found(Self.result) }), now: { FI.now })
        m.canSearchX = true
        m.debounce = .seconds(3600)
        m.itemsChanged(FI.social(FI.all))
        #expect(m.canSearchX)
        await m.ask("what is jo example saying on x")
        let ex = try #require(m.exchanges.last)
        #expect(ex.state == .onX && ex.x == .done(.found(Self.result)))
        #expect(calls.x == ["what is jo example saying on x"] && calls.ask == 0)
    }

    @Test func feedAskOffersSearchXOnlyWhenConnected() async throws {
        let calls = Calls()
        let off = FeedInsightsModel(services: FeedInsightServices(x: { q in calls.x.append(q); return .found(Self.result) }), now: { FI.now })
        off.itemsChanged(FI.social(FI.all))
        #expect(!off.canSearchX)
        await off.ask("what is jo example saying on x")
        #expect(off.exchanges.last?.state != .onX && calls.x.isEmpty, "not set up: the feed answers as before")

        let on = FeedInsightsModel(services: FeedInsightServices(x: { q in calls.x.append(q); return .found(Self.result) }),
                                   now: { FI.now })
        on.canSearchX = true
        on.itemsChanged(FI.social(FI.all))
        await on.ask("Who won the chess final?")
        let ex = try #require(on.exchanges.last)
        #expect(ex.state == .notInFeed && ex.x == nil)
        on.searchX(ex.id)
        for _ in 0..<50 where on.exchanges.last?.x == .working || on.exchanges.last?.x == nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(on.exchanges.last?.x == .done(.found(Self.result)) && calls.x == ["Who won the chess final?"])
    }

    @Test func briefAskRoutesAndOffersSearchX() async throws {
        let calls = Calls()
        let m = AskModel(scope: .brief)
        m.services = AskServices(retrieve: { _ in [] }, ask: { _ in nil })
        m.services.xSearch = { q in calls.x.append(q); return .found(Self.result) }
        m.canSearchX = true
        await m.ask("latest tweets from @jo_example")
        #expect(m.state == .idle && m.x == .done(.found(Self.result)) && m.hasResult)
        // Not an X question: the areas answer; "Search X via Grok" is offered and runs the same question.
        await m.ask("anything about housing?")
        #expect(m.state == .notFound && m.x == nil && m.canSearchX)
        m.searchX()
        for _ in 0..<50 where m.x == .working || m.x == nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(calls.x == ["latest tweets from @jo_example", "anything about housing?"])
        m.clear()
        #expect(m.x == nil && !m.hasResult && m.lastQuestion == nil)
        // Not set up: no chip, no routing.
        m.canSearchX = false
        await m.ask("latest tweets from @jo_example")
        #expect(m.state == .notFound && m.x == nil && !m.canSearchX)
    }
}
