// Items arrived (3 December 2026): new feed items and agent posts reach the Brief as soon as they are stored, without
// a source change or a reload. From your feeds picks favourites, lifts and trending topics that touch your interests (with the higher bar of BriefFeedUseGreetingTests),
// each with its reason, never held-back or Telegram items, at most `cap`; Brief dismissals and archives show in Feeds.
// Synthetic data only: invented feeds on example.org, in-memory stores, temporary folders; no network, no windows.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = MailFixtures.now

private func item(_ id: Int64, source: String = "Fernwood Notes", creator: String = "Ada Fernwood", title: String? = nil,
                  hoursAgo: Double = 1, seen: Bool = false, commercial: Bool = false, lift: String? = nil,
                  interest: String? = nil, provenance: SourceProvenance = .standard) -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: creator, title: title ?? "Item \(id)", link: URL(string: "https://example.org/\(id)"),
                       published: now.addingTimeInterval(-hoursAgo * 3600), text: "", kind: .blog, seen: seen, commercial: commercial)
    i.sourceTitle = source
    i.source = provenance
    if let lift { i.lift = FeedLift(text: lift, name: lift, score: 3) }
    i.interest = interest
    return i
}

/// The model scored it 2: not enough alone, enough as a trending topic's best item.
private func scored(_ i: SocialItem) -> SocialItem { var i = i; i.relevance = 2; i.relevanceWhy = "Close to your interests"; return i }

// MARK: - What is Brief-worthy

@Suite struct BriefFeedPicksTests {
    let favs = FeedFavourites(["Fernwood Notes"])

    @Test func favouritesAndLiftsShowWithTheirReasonAndPlainItemsStayOff() {
        let items = [
            item(1),                                                                             // favourite source
            item(2, source: "Quiet Paths", creator: "Lee", lift: "Mentions Rowan Vale"),          // lifted
            item(3, source: "Quiet Paths", creator: "Lee", interest: "heat pumps"),               // an interest: Feeds only now
            item(4, source: "Other Weekly", creator: "Sam"),                                      // nothing: stays off
        ]
        let picks = BriefFeedPicks.pick(items, favourites: favs, now: now)
        #expect(picks.map(\.id) == [1, 2])
        #expect(picks.map(\.reason) == ["Favourite source", "Mentions Rowan Vale"])
        #expect(picks.map(\.why) == [.favourite, .lift])
        #expect(!picks.contains { $0.id == 3 }, "an interest alone is not enough for the Brief (3 December 2026)")
        #expect(!picks.contains { $0.id == 4 }, "a non-lifted item from a source you did not star stays off the Brief")
    }

    @Test func nothingNoisyReachesTheBrief() {
        let items = [
            item(1, commercial: true),                                                  // an advert: held back
            item(2, seen: true),                                                        // already seen
            item(3, hoursAgo: 72),                                                      // older than New
            item(4, lift: "Mentions Rowan Vale", provenance: .telegramChannel),         // Telegram
            item(5, source: "Quiet Paths", creator: "Lee", commercial: true, lift: "Mentions Rowan Vale"),
        ]
        var overBudget = item(6, source: "Quiet Paths", creator: "Lee", lift: "Mentions Rowan Vale")
        overBudget.overBudget = true
        #expect(BriefFeedPicks.pick(items + [overBudget], favourites: favs, now: now).isEmpty)
    }

    @Test func theCapAndTwoPerSource() {
        var items: [SocialItem] = []
        for n in 0..<6 { items.append(item(Int64(n + 1), hoursAgo: Double(n) + 1)) }        // six from one favourite source
        for n in 0..<4 {
            items.append(item(Int64(n + 10), source: "Source \(n)", creator: "W\(n)", hoursAgo: 1, lift: "Mentions Rowan Vale"))
        }
        let picks = BriefFeedPicks.pick(items, favourites: favs, now: now)
        #expect(picks.count == BriefFeedPicks.cap, "capped at \(BriefFeedPicks.cap)")
        #expect(picks.filter { $0.item.sourceTitle == "Fernwood Notes" }.count == 2, "two from one source, the newest")
        #expect(picks.prefix(2).map(\.id) == [1, 2])
        #expect(BriefFeedPicks.pick(items, favourites: favs, now: now, cap: 3).count == 3, "[brief.caps] feeds")
        #expect(BriefFeedPicks.pick(items, favourites: favs, now: now, cap: 0).isEmpty)
    }

    @Test func aTrendingTopicThatTouchesYourInterestsBringsOneItem() {
        let items = [
            item(1, source: "Quiet Paths", creator: "Lee", hoursAgo: 30, seen: true, interest: "heat pumps"),   // seen: touches only
            scored(item(2, source: "Other Weekly", creator: "Sam", title: "Heat pump grants widen")),
            scored(item(3, source: "Third Post", creator: "Kim", title: "Installers busy")),
            item(4, source: "Fourth Daily", creator: "Ola", title: "Unrelated trend"),
            item(5, source: "Fifth Daily", creator: "Pat", title: "Unrelated again"),
        ]
        let touching = FeedTopic(id: "t1", name: "Heat pumps", why: "", itemIDs: [1, 2, 3], sources: 3, hue: .teal, named: true)
        let other = FeedTopic(id: "t2", name: "Something else", why: "", itemIDs: [4, 5], sources: 2, hue: .coral, named: true)
        let picks = BriefFeedPicks.pick(items, favourites: FeedFavourites(), topics: [touching, other], now: now)
        #expect(picks.count == 1, "one item per touching topic; a topic that touches nothing you care about stays off")
        #expect(picks.first?.why == .trending && picks.first?.reason == "Trending: Heat pumps")
        #expect([2, 3].contains(picks.first?.id ?? 0))
    }
}

// MARK: - The signal

@MainActor @Suite struct ItemArrivalsTests {
    @Test func aBurstIsOnePassWithEveryKind() async {
        let a = ItemArrivals()
        a.debounce = .milliseconds(60)
        var passes: [Set<ArrivalKind>] = []
        a.apply = { passes.append($0) }
        for _ in 0..<25 { a.post(.feeds) }
        a.post(.personalAgents)
        await a.settled()
        #expect(a.posts == 26)
        #expect(passes == [[.feeds, .personalAgents]], "25 feed loads and an agent post: one pass")
        a.post(.agents)
        await a.settled()
        #expect(passes.count == 2 && passes.last == [.agents], "a later arrival gets its own pass")
    }

    @Test func eventPathsMapToTheirKind() {
        let folders = [WatchedFolder(path: "/var/tmp/posts", kind: .personalAgents, matches: ArrivalFolders.post),
                       WatchedFolder(path: "/Users/x/Agents/status", kind: .agents, matches: ArrivalFolders.hookLine),
                       WatchedFolder(path: "/Users/x/.codex", kind: .agents, matches: ArrivalFolders.codex)]
        #expect(WatchedFolder.kind(of: "/private/var/tmp/posts/hermes/p1.json", in: folders) == .personalAgents, "FSEvents' real path")
        #expect(WatchedFolder.kind(of: "/var/tmp/posts/hermes/.p1.json.tmp", in: folders) == nil, "a half-written temp file")
        #expect(WatchedFolder.kind(of: "/Users/x/Agents/status/claude-code.jsonl", in: folders) == .agents)
        #expect(WatchedFolder.kind(of: "/Users/x/.codex/state_5.sqlite-wal", in: folders) == .agents)
        #expect(WatchedFolder.kind(of: "/Users/x/.codex/log/codex-tui.log", in: folders) == nil, "logs do not count")
        #expect(WatchedFolder.kind(of: "/Users/x/Agents/statusbar/a.jsonl", in: folders) == nil, "a sibling folder")
    }

    @Test func folderEventsSeeANewPostFile() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "arrivals-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root.appending(path: "hermes"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        var seen: [ArrivalKind] = []
        let events = FolderEvents { seen.append($0) }
        events.watch([WatchedFolder(path: root.path, kind: .personalAgents, matches: ArrivalFolders.post)], latency: 0.05)
        defer { events.stop() }
        try await Task.sleep(for: .milliseconds(200))       // the stream starts from "now"
        try Data("{}".utf8).write(to: root.appending(path: "hermes/p1.json"))
        let deadline = Date().addingTimeInterval(15)
        while seen.isEmpty && Date() < deadline { try await Task.sleep(for: .milliseconds(50)) }
        #expect(seen.first == .personalAgents, "a post file landing is an arrival")
    }
}

// MARK: - On the Brief

@MainActor @Suite struct BriefFeedsSectionTests {
    func models(_ items: [SocialItem]) -> (BriefModel, SocialModel, Recorded) {
        let social = SocialModel(items: items, feeds: 2, now: { now })
        social.favourites = FeedFavourites(["Fernwood Notes"])
        let rec = Recorded()
        social.markSeen = { rec.seen.append($0) }
        social.archive = { ids, on in rec.archived.append((ids, on)) }
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        brief.feeds = social
        brief.repickFeeds()
        return (brief, social, rec)
    }

    final class Recorded { var seen: [Int64] = []; var archived: [([Int64], Bool)] = [] }

    @Test func dismissOnTheBriefIsSeenInFeeds() {
        let (brief, social, rec) = models([item(1), item(2, source: "Quiet Paths", creator: "Lee", lift: "Mentions Rowan Vale")])
        #expect(brief.feedPicks.map(\.id) == [1, 2])
        let pick = brief.feedPicks[0]
        brief.dismissFeed(pick)
        #expect(brief.feedPicks.map(\.id) == [2], "gone from the Brief at once")
        #expect(rec.seen == [1], "stored as seen")
        #expect(social.items.first { $0.id == 1 }?.seen == true)
        #expect(FeedRanking.section(social.items[0], favourites: social.favourites, now: now) != .favourites,
                "no longer new in Feeds either")
        #expect(social.items.count == 2, "it stays in Feeds")
    }

    @Test func archiveOnTheBriefArchivesInFeedsAndUndoes() async {
        let (brief, social, rec) = models([item(1), item(2, hoursAgo: 2)])
        #expect(brief.feedPicks.map(\.id) == [1, 2], "newest first")
        brief.archiveFeed(brief.feedPicks[0])
        #expect(!social.items.contains { $0.id == 1 }, "archived in Feeds")
        #expect(rec.archived.first?.0 == [1] && rec.archived.first?.1 == true, "and in the store")
        #expect(brief.feedPicks.map(\.id) == [2])
        brief.undo()
        #expect(social.items.contains { $0.id == 1 })
        #expect(brief.feedPicks.map(\.id).sorted() == [1, 2], "Z brings it back on the Brief and in Feeds")
    }

    @Test func archiveInFeedsLeavesTheBriefThroughTheSignal() async {
        let (brief, social, _) = models([item(1), item(2, hoursAgo: 2)])
        let arrivals = ItemArrivals()
        arrivals.debounce = .milliseconds(30)
        arrivals.apply = { if $0.contains(.feeds) { brief.repickFeeds() } }
        social.itemsChanged = { arrivals.post(.feeds) }
        social.archive(social.items[0])
        await arrivals.settled()
        #expect(brief.feedPicks.map(\.id) == [2])
    }

    @Test func extrasShowTheSectionAndTheCapComesFromTheFile() {
        let (brief, social, _) = models((1...8).map { item(Int64($0), source: "S\($0)", creator: "W\($0)", lift: "Mentions Rowan Vale") })
        defer { withExtendedLifetime(social) {} }      // the Brief holds Feeds weakly, as the shell does
        #expect(brief.feedPicks.count == BriefFeedPicks.cap)
        #expect(brief.extras.showsWorld, "the section shows once feeds bring picks")
        brief.caps["feeds"] = 2
        #expect(brief.feedPicks.count == 2)
        #expect(BriefText.feedsSubtitle(brief.feedPicks) == "2 new items you may care about")
    }
}

// MARK: - Agents

private let key = String(repeating: "ab", count: 32)

@MainActor @Suite struct BriefAgentArrivalTests {
    @Test func anAgentPostImportUpdatesTheBrief() async throws {
        let posts = FileManager.default.temporaryDirectory.appending(path: "pa-arrive-\(UUID().uuidString)", directoryHint: .isDirectory)
        let out = FileManager.default.temporaryDirectory.appending(path: "pa-out-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: posts.appending(path: "hermes"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: posts); try? FileManager.default.removeItem(at: out) }
        let store = try CounterphaseStore.inMemory()
        try store.savePersonalAgent(PersonalAgent(id: "hermes", name: "Hermes", created: now))
        try PersonalAgentFolders(posts: GrantedPath(path: posts.path), out: GrantedPath(path: out.path)).save(to: store)
        let calendar = MailFixtures.clock.calendar
        let personal = PersonalAgentsModel(engine: PersonalAgentsEngine(store: store, key: { _ in key }, calendar: calendar),
                                           now: { now }, calendar: calendar)
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        brief.personal = personal
        await personal.refresh()
        #expect(!brief.extras.personalPosts, "nothing posted yet")

        // Hermes posts a question; the folder event is an arrival and the posts folder is rescanned.
        let obj: [String: Any] = ["schema": "counterphase.post/1", "agent": "hermes", "id": "q1", "kind": "question",
                                  "title": "Book the table for Friday?", "ts": AgentPostDates.iso(now.addingTimeInterval(-120)),
                                  "options": [["id": "yes", "label": "Yes"], ["id": "no", "label": "No"]]]
        var signed = obj
        signed["sig"] = try AgentPostSignature.sign(try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]), keyHex: key)
        try JSONSerialization.data(withJSONObject: signed).write(to: posts.appending(path: "hermes/q1.json"))
        let arrivals = ItemArrivals()
        arrivals.debounce = .milliseconds(30)
        arrivals.apply = { if $0.contains(.personalAgents) { await personal.refresh() } }
        arrivals.post(.personalAgents)
        await arrivals.settled()
        #expect(brief.extras.personalPosts, "Your agents shows the question")
        #expect(personal.brief.questions.count == 1)
    }

    @Test func aCodingAgentWaitingForInputShowsOnTheBriefWhenItsLineLands() async throws {
        let h = try SourcesHarness()
        let drop = FileManager.default.temporaryDirectory.appending(path: "drop-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: drop, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: drop) }
        try AgentSourceSettings(dropFolder: GrantedPath(path: drop.path)).save(to: h.store)
        await h.started()
        h.runtime.arrivals.debounce = .milliseconds(30)
        #expect(h.runtime.shell.brief.agents?.briefItems.isEmpty ?? true)

        let ts = Int(now.timeIntervalSince1970) - 60
        let line = #"{"source":"claude-code","session":"s-9","state":"needs_you","kind":"question","request":"s-9-1","project":"seed-swap","ts":\#(ts)}"#
        try Data((line + "\n").utf8).write(to: drop.appending(path: "claude-code.jsonl"))
        let rebuilds = h.runtime.sources.rebuilds
        h.runtime.arrivals.post(.agents)          // what the folder watcher posts in the app
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.shell.brief.agents?.briefItems.map(\.thread) == ["s-9"])
        #expect(!(h.runtime.shell.brief.agents?.briefItems.isEmpty ?? true), "Agents need you shows it near the top")
        #expect(h.runtime.sources.rebuilds == rebuilds, "no source change, no rebuild")
        h.runtime.stop()
    }
}

// MARK: - On the runtime: a normal fetch, no source change

@MainActor @Suite struct BriefFeedArrivalRuntimeTests {
    static let emptyFeed = Data("""
        <?xml version="1.0"?><rss version="2.0"><channel><title>Fernwood Notes</title></channel></rss>
        """.utf8)

    @Test func aNewFavouriteItemReachesTheBriefAfterAFetch() async throws {
        let h = try SourcesHarness()
        try FavouritePreferences.save(Favourites(creators: [Creator(match: "Ada Fernwood", name: "Ada Fernwood", source: "manual", on: true)]),
                                      to: h.store)
        try FeedStore.allow("fernwood.example.org", in: h.store)
        _ = try FeedStore(h.store.db).add(SourcesHarness.feed, kind: .blog, now: SourcesHarness.now)
        h.runtime.feedFetcher = RecordingFetcher(log: h.log, responses: [SourcesHarness.feed: Self.emptyFeed])
        await h.started()
        h.runtime.arrivals.debounce = .milliseconds(30)
        #expect(h.log.all == [SourcesHarness.feed], "launch fetched it: nothing in it yet")
        #expect(h.runtime.shell.brief.feedPicks.isEmpty)

        // The site publishes; the next scheduled fetch (no Settings change) stores the post.
        let rebuilds = h.runtime.sources.rebuilds, reloads = h.runtime.reloadCount
        h.runtime.feedFetcher = RecordingFetcher(log: h.log, responses: [SourcesHarness.feed: FeedParserTests.rss])
        await h.runtime.fetchFeeds(force: true)
        await h.runtime.waitUntilIdle()
        let pick = try #require(h.runtime.shell.brief.feedPicks.first)
        #expect(pick.item.title.hasPrefix("Why my tomatoes"))
        #expect(pick.why == .favourite && pick.reason == "Favourite writer")
        #expect(h.runtime.shell.brief.feedPicks.count == 1, "the older post is not new")
        #expect(h.runtime.sources.rebuilds == rebuilds, "no source change was needed")
        #expect(h.runtime.reloadCount == reloads, "no reload: the Brief re-picked from memory")
        #expect(h.runtime.arrivals.passes > 0)
        h.runtime.stop()
    }
}
