// Find a podcast by name, a show's page and the back catalogue (8 December 2026). Synthetic shows on example.org,
// synthetic directory JSON; a fake HTTP client answers every request, so nothing reaches the network.

import Testing
import Foundation
import GRDB
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)   // 7 December 2026

/// Answers by URL prefix; records what was asked.
final class FakeDirectoryHTTP: ConnectionHTTP, @unchecked Sendable {
    let lock = NSLock()
    var answers: [(prefix: String, status: Int, body: String)] = []
    private(set) var asked: [URL] = []
    var fails = false

    init(_ answers: [(String, Int, String)] = [], fails: Bool = false) {
        self.answers = answers.map { ($0.0, $0.1, $0.2) }
        self.fails = fails
    }

    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        lock.withLock { asked.append(url) }
        if fails { throw URLError(.notConnectedToInternet) }
        let s = url.absoluteString
        guard let a = answers.first(where: { s.hasPrefix($0.prefix) }) else { return ConnectionHTTPResponse(status: 404, data: Data()) }
        return ConnectionHTTPResponse(status: a.status, data: Data(a.body.utf8))
    }

    var urls: [URL] { lock.withLock { asked } }
}

enum DirectoryFixtures {
    static let search = """
        {"resultCount": 3, "results": [
          {"wrapperType": "track", "kind": "podcast", "collectionId": 1111111, "collectionName": "The Lantern Hour",
           "artistName": "Lantern Audio", "feedUrl": "https://feeds.example.org/lantern", "artworkUrl100": "https://img.example.org/l100.jpg"},
          {"wrapperType": "track", "kind": "podcast", "collectionId": 2222222, "collectionName": "Lantern Lessons",
           "artistName": "Evening School", "feedUrl": "https://lessons.example.org/rss"},
          {"wrapperType": "track", "kind": "podcast", "collectionId": 3333333, "collectionName": "No Feed Here", "artistName": "Gone"}
        ]}
        """
    static let lookup = """
        {"resultCount": 1, "results": [
          {"wrapperType": "track", "kind": "podcast", "collectionId": 1111111, "collectionName": "The Lantern Hour",
           "artistName": "Lantern Audio", "feedUrl": "https://feeds.example.org/lantern"}
        ]}
        """
    static let episodes = """
        {"resultCount": 3, "results": [
          {"wrapperType": "podcastEpisode", "kind": "podcast-episode", "collectionId": 1111111, "collectionName": "The Lantern Hour",
           "trackName": "Lighthouses of the north", "episodeUrl": "https://media.example.org/lantern/e12.mp3",
           "episodeGuid": "lantern-12", "feedUrl": "https://feeds.example.org/lantern", "releaseDate": "2026-11-01T06:00:00Z",
           "trackTimeMillis": 2700000, "description": "Keepers and their lamps.", "episodeContentType": "audio",
           "artworkUrl160": "https://img.example.org/e12.jpg"},
          {"wrapperType": "podcastEpisode", "kind": "podcast-episode", "collectionName": "Lantern Lessons",
           "trackName": "No audio", "feedUrl": "https://lessons.example.org/rss"}
        ]}
        """
}

/// A show with `count` weekly episodes, the newest a month before `now`. Serial with seasons when asked.
func lanternFeed(count: Int, newestDaysAgo: Int = 30, serial: Bool = false, seasons: Bool = false) -> String {
    let fmt = DateFormatter()
    fmt.locale = Locale(identifier: "en_US_POSIX")
    fmt.timeZone = TimeZone(identifier: "GMT")
    fmt.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
    var items = ""
    for n in 1...count {
        let date = now.addingTimeInterval(-Double(newestDaysAgo + (count - n) * 7) * 86_400)
        let season = seasons ? "<itunes:season>\(n <= count / 2 ? 1 : 2)</itunes:season>" : ""
        let topic = n == 7 ? "Napoleon at Elba" : "Episode \(n) of the lantern story"
        items += """
            <item>
              <title>\(topic)</title>
              <guid>lantern-\(n)</guid>
              <pubDate>\(fmt.string(from: date))</pubDate>
              <description>Notes for \(n).\(n == 20 ? " With a word on Napoléon's exile." : "")</description>
              <enclosure url="https://media.example.org/lantern/e\(n).mp3" length="1000" type="audio/mpeg"/>
              <itunes:duration>40:00</itunes:duration>
              <itunes:episode>\(n)</itunes:episode>\(season)
            </item>
            """
    }
    return """
        <?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
          <channel>
            <title>The Lantern Hour</title>
            <itunes:type>\(serial ? "serial" : "episodic")</itunes:type>
            <itunes:image href="https://img.example.org/lantern.jpg"/>
            \(items)
          </channel>
        </rss>
        """
}

@Suite struct PodcastDirectoryTests {
    @Test func searchSendsOnlyTheWords() throws {
        let url = try #require(PodcastDirectory.searchURL("  The  Rest is   History "))
        let c = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        #expect(c.host == "itunes.apple.com" && c.path == "/search")
        #expect(Dictionary(uniqueKeysWithValues: (c.queryItems ?? []).map { ($0.name, $0.value ?? "") })
                == ["media": "podcast", "term": "The Rest is History", "limit": "8"])
        let ep = try #require(PodcastDirectory.episodeSearchURL("napoleon"))
        #expect(ep.absoluteString.contains("entity=podcastEpisode") && ep.absoluteString.contains("term=napoleon"))
        #expect(PodcastDirectory.episodesLookupURL(42).absoluteString == "https://itunes.apple.com/lookup?id=42&entity=podcastEpisode&limit=200")
        #expect(PodcastDirectory.searchURL("   ") == nil)
    }

    @Test func showsFromSearchAndLookup() throws {
        let shows = try PodcastDirectory.shows(fromJSON: Data(DirectoryFixtures.search.utf8))
        #expect(shows.map(\.name) == ["The Lantern Hour", "Lantern Lessons"], "a show without a feed is left out")
        #expect(shows[0].publisher == "Lantern Audio")
        #expect(shows[0].feedURL.absoluteString == "https://feeds.example.org/lantern")
        #expect(shows[0].artwork?.absoluteString == "https://img.example.org/l100.jpg")
        #expect(shows[0].itunesID == 1111111)
        #expect(try PodcastDirectory.shows(fromJSON: Data(DirectoryFixtures.lookup.utf8)).count == 1)
        #expect(try PodcastDirectory.shows(fromJSON: Data(DirectoryFixtures.episodes.utf8)).isEmpty, "episodes are not shows")
    }

    @Test func episodesFromTheDirectory() throws {
        let eps = try PodcastDirectory.episodes(fromJSON: Data(DirectoryFixtures.episodes.utf8))
        #expect(eps.count == 1, "an episode without audio is left out")
        let e = try #require(eps.first)
        #expect(e.title == "Lighthouses of the north" && e.show == "The Lantern Hour")
        #expect(e.key == "lantern-12" && e.duration == 2700 && e.collectionID == 1111111)
        #expect(e.media?.audio == "https://media.example.org/lantern/e12.mp3")
        #expect(e.published == ISO8601DateFormatter().date(from: "2026-11-01T06:00:00Z"))
        #expect(e.detachedRef == "episode:" + FeedAddress.identity("https://feeds.example.org/lantern") + "#lantern-12")
    }

    @Test func namesLinksAndAddresses() {
        #expect(PodcastDirectory.query("The Rest Is History") == .name("The Rest Is History"))
        #expect(PodcastDirectory.query("lantern") == .name("lantern"))
        #expect(PodcastDirectory.query("writer.example.org") == .none)
        #expect(PodcastDirectory.query("https://writer.example.org/feed") == .none)
        #expect(PodcastDirectory.query("@ada@social.example") == .none)
        #expect(PodcastDirectory.query("") == .none)
        #expect(PodcastDirectory.query("https://podcasts.apple.com/gb/podcast/the-lantern-hour/id1111111") == .appleID(1111111))
        #expect(PodcastDirectory.query("podcasts.apple.com/us/podcast/x/id1111111?i=1000600000000") == .appleID(1111111))
        #expect(PodcastDirectory.query("https://itunes.apple.com/us/podcast/x/id42424242") == .appleID(42424242))
        #expect(PodcastDirectory.query("https://overcast.fm/itunes1111111/the-lantern-hour") == .appleID(1111111))
        #expect(PodcastDirectory.query("https://overcast.fm/+AbCdEfG") == .page(URL(string: "https://overcast.fm/+AbCdEfG")!))
        #expect(PodcastDirectory.query("https://pca.st/xyz123?t=5") == .page(URL(string: "https://pca.st/xyz123")!))
        #expect(PodcastDirectory.query("https://pocketcasts.com/podcast/lantern/abc") == .page(URL(string: "https://pocketcasts.com/podcast/lantern/abc")!))
        #expect(PodcastDirectory.query("https://podcasts.apple.com/gb/browse") == .none, "an Apple link without an id is just an address")
        #expect(PodcastDirectory.query("https://overcast.fm/") == .none)
    }

    @Test func cluesInAppPages() {
        let page = URL(string: "https://overcast.fm/+AbCdEfG")!
        let overcast = #"<html><a href="https://overcast.fm/itunes1111111/the-lantern-hour">Show</a></html>"#
        #expect(PodcastDirectory.clues(inHTML: overcast, page: page).itunesID == 1111111)
        let apple = #"<a href="https://podcasts.apple.com/gb/podcast/lantern/id2222222">Apple Podcasts</a>"#
        #expect(PodcastDirectory.clues(inHTML: apple, page: page).itunesID == 2222222)
        let rss = #"<head><link rel="alternate" type="application/rss+xml" title="The Lantern Hour" href="https://feeds.example.org/lantern"></head>"#
        let c = PodcastDirectory.clues(inHTML: rss, page: page)
        #expect(c.itunesID == nil && c.feed?.absoluteString == "https://feeds.example.org/lantern")
        let none = PodcastDirectory.clues(inHTML: "<p>nothing</p>", page: page)
        #expect(none.itunesID == nil && none.feed == nil)
    }

    @Test func pageResolvesByIdThenByFeed() async throws {
        let http = FakeDirectoryHTTP([
            ("https://overcast.fm/+A", 200, #"<a href="https://overcast.fm/itunes1111111/x">x</a>"#),
            ("https://pca.st/rss", 200, #"<link rel="alternate" type="application/rss+xml" title="Lessons" href="https://lessons.example.org/rss">"#),
            ("https://pca.st/none", 200, "<p>nothing</p>"),
            ("https://itunes.apple.com/lookup?id=1111111", 200, DirectoryFixtures.lookup),
        ])
        let client = PodcastDirectoryClient(http: http)
        #expect(try await client.resolve(page: URL(string: "https://overcast.fm/+A")!).first?.name == "The Lantern Hour")
        #expect(try await client.resolve(page: URL(string: "https://pca.st/rss")!).first?.feedURL.absoluteString == "https://lessons.example.org/rss")
        await #expect(throws: PodcastDirectoryClient.Failure.unreadableLink) { try await client.resolve(page: URL(string: "https://pca.st/none")!) }
    }
}

@MainActor @Suite struct PodcastFinderTests {
    func finder(_ http: FakeDirectoryHTTP) -> PodcastFinder {
        let f = PodcastFinder(http: http)
        f.debounce = .zero
        return f
    }

    @Test func aNameFindsShowsAndAddFollowsOnce() async {
        let http = FakeDirectoryHTTP([("https://itunes.apple.com/search", 200, DirectoryFixtures.search)])
        let f = finder(http)
        var added: [PodcastShow] = []
        f.add = { added.append($0); return true }
        f.isFollowing = { $0.absoluteString == "https://lessons.example.org/rss" }
        await f.run(.name("lantern"))
        guard case .shows(let shows) = f.state else { Issue.record("no shows"); return }
        #expect(shows.count == 2)
        #expect(f.isAdded(shows[1]), "already followed reads Added")
        #expect(f.follow(shows[0]))
        #expect(!f.follow(shows[0]), "not twice")
        #expect(added.map(\.name) == ["The Lantern Hour"])
        let searches = http.urls.filter { $0.host == "itunes.apple.com" }
        #expect(searches.count == 1 && searches[0].query?.contains("term=lantern") == true)
        #expect(http.urls.allSatisfy { $0.host == "itunes.apple.com" || $0.host == "img.example.org" })
    }

    @Test func episodesComeWithShowsInFeeds() async {
        let http = FakeDirectoryHTTP([
            ("https://itunes.apple.com/search?media=podcast&entity=podcastEpisode", 200, DirectoryFixtures.episodes),
            ("https://itunes.apple.com/search", 200, DirectoryFixtures.search),
        ])
        let f = finder(http)
        f.searchesEpisodes = true
        var played: [PodcastEpisodeRef] = [], saved: [SavedItem] = []
        f.playEpisode = { played.append($0) }
        f.saveEpisode = { saved.append($0); return "Saved to listen later" }
        await f.run(.name("lighthouses"))
        #expect(f.episodes.map(\.title) == ["Lighthouses of the north"])
        let ep = f.episodes[0]
        f.play(ep)
        #expect(played.first?.episode.audio == "https://media.example.org/lantern/e12.mp3")
        #expect(played.first?.ref.hasPrefix("episode:") == true, "played without following")
        f.listenLater(ep)
        #expect(saved.first?.kind == .podcast && saved.first?.episode?.audio == "https://media.example.org/lantern/e12.mp3")
        #expect(f.savedEpisodes.contains(ep.id))
        #expect(f.show(of: ep)?.feedURL.absoluteString == "https://feeds.example.org/lantern")
    }

    @Test func failureFallsBackToPastingTheAddress() async {
        let f = finder(FakeDirectoryHTTP(fails: true))
        await f.run(.name("lantern"))
        #expect(f.state == .failed)
        #expect(f.line?.contains("Paste the feed address") == true)
        let g = finder(FakeDirectoryHTTP([("https://itunes.apple.com/search", 200, #"{"resultCount":0,"results":[]}"#)]))
        await g.run(.name("zzzz"))
        #expect(g.state == .nothing)
    }

    @Test func anUnreadableLinkSaysSo() async {
        let f = finder(FakeDirectoryHTTP([("https://pca.st/", 200, "<p>no clues</p>")]))
        await f.run(.page(URL(string: "https://pca.st/abc")!))
        #expect(f.state == .unreadableLink)
        #expect(f.line == "Counterphase can't read that link. Paste the show's feed address instead.")
    }

    @Test func typingWaitsThenAsksOnce() async throws {
        let http = FakeDirectoryHTTP([("https://itunes.apple.com/search", 200, DirectoryFixtures.search)])
        let f = PodcastFinder(http: http)
        f.debounce = .milliseconds(80)
        f.update("lan")
        f.update("lante")
        f.update("lantern")
        #expect(f.state == .searching)
        for _ in 0..<60 where http.urls.filter({ $0.host == "itunes.apple.com" }).isEmpty {
            try await Task.sleep(for: .milliseconds(50))
        }
        try await Task.sleep(for: .milliseconds(100))
        let searches = http.urls.filter { $0.host == "itunes.apple.com" }
        #expect(searches.count == 1, "only the last text is asked about")
        #expect(searches.first?.query?.contains("term=lantern") == true)
        f.update("writer.example.org")
        #expect(f.state == .idle)
    }

    @Test func addingFollowsAsAPodcastAndAllowsTheHost() throws {
        let store = try CounterphaseStore.inMemory()
        let show = PodcastShow(name: "The Lantern Hour", publisher: "", feedURL: URL(string: "https://feeds.example.org/lantern")!)
        let id = try FeedStore.addPodcast(show, in: store, now: now)
        let feeds = try FeedStore(store.db).feeds()
        #expect(feeds.first { $0.id == id }?.kind == .podcast)
        #expect(feeds.first?.title == "The Lantern Hour")
        #expect(FeedStore.allowedHosts(store).contains("feeds.example.org"))
        #expect(FeedStore(store.db).follows(URL(string: "https://feeds.example.org/lantern/")!) || FeedStore(store.db).follows(show.feedURL))
    }
}

@MainActor @Suite struct PodcastBackCatalogueTests {
    /// A show just followed, whose 30 episodes are all older than the window: the latest 10 are stored and listed,
    /// playable, under the show only (not new, not For you, not the Brief).
    @Test func latestEpisodesArriveOnAdd() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try FeedStore.addPodcast(feedURL: URL(string: "https://feeds.example.org/lantern")!, name: "The Lantern Hour", in: store, now: now)
        try feeds.record(try FeedParser.parse(Data(lanternFeed(count: 30).utf8)), feedID: id, now: now)
        let stored = try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM feed_item WHERE feed_id = ?", arguments: [id]) }
        #expect(stored == PodcastShelf.count)
        let items = try feeds.outThere(now: now)
        #expect(items.count == 10)
        #expect(Set(items.map(\.title)).contains("Episode 30 of the lantern story"))
        #expect(!items.contains { $0.title == "Episode 20 of the lantern story" })
        #expect(items.allSatisfy { $0.backCatalogue && PodcastEpisodeRef.feed($0) != nil })
        #expect(items.allSatisfy { !FeedRanking.isNew($0, now: now) })
        #expect(items.allSatisfy { FeedRanking.section($0, favourites: FeedFavourites(), now: now) == .more })
        #expect(BriefFeedPicks.pick(items, favourites: FeedFavourites(), now: now).isEmpty)
        #expect(FeedRelevanceRun.candidates(items, favourites: FeedFavourites(), now: now).isEmpty)
        // Purging and fetching again keep them.
        try feeds.purge(now: now)
        try feeds.record(try FeedParser.parse(Data(lanternFeed(count: 30).utf8)), feedID: id, now: now.addingTimeInterval(3600))
        #expect(try feeds.outThere(now: now).count == 10)
    }

    @Test func aNewEpisodePushesTheOldestOff() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try FeedStore.addPodcast(feedURL: URL(string: "https://feeds.example.org/lantern")!, name: "The Lantern Hour", in: store, now: now)
        try feeds.record(try FeedParser.parse(Data(lanternFeed(count: 30).utf8)), feedID: id, now: now)
        let oldest = try #require(try feeds.items().min { $0.published < $1.published })
        try feeds.record(try FeedParser.parse(Data(lanternFeed(count: 31, newestDaysAgo: 23).utf8)), feedID: id, now: now)
        #expect(try !feeds.items().contains { $0.id == oldest.id })
    }

    /// Episodes being heard (an unfinished position) or saved are never pruned; a finished one may go.
    @Test func inProgressAndSavedEpisodesStay() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try FeedStore.addPodcast(feedURL: URL(string: "https://feeds.example.org/lantern")!, name: "The Lantern Hour", in: store, now: now)
        try feeds.record(try FeedParser.parse(Data(lanternFeed(count: 30).utf8)), feedID: id, now: now)
        let list = try feeds.items().sorted { $0.published < $1.published }
        let heard = list[0], saved = list[1], finished = list[2]
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:\(id):\(heard.id)", position: 120, played: now))
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:\(id):\(finished.id)", position: 2400, finished: now, played: now))
        try store.saveForLater(SavedDraft.feed(saved), now: now)
        // Ten newer episodes arrive: the three oldest leave the shelf.
        try feeds.record(try FeedParser.parse(Data(lanternFeed(count: 40, newestDaysAgo: -40).utf8)), feedID: id, now: now)
        try feeds.purge(now: now)
        let ids = Set(try feeds.items().map(\.id))
        #expect(ids.contains(heard.id), "being heard")
        #expect(ids.contains(saved.id), "saved")
        #expect(!ids.contains(finished.id), "finished and unsaved")
        #expect(try feeds.outThere(now: now).first { $0.id == heard.id }?.backCatalogue == true, "listed under its show")
    }

    @Test func articleFeedsStillDropOldItems() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://writer.example.org/feed")!, kind: .blog, now: now)
        let old = ParsedFeed(title: "Writer", link: nil, entries: [
            FeedEntry(guid: "a", title: "Old essay", link: nil, author: nil, published: now.addingTimeInterval(-40 * 86_400), text: "x")])
        try feeds.record(old, feedID: id, now: now)
        #expect(try feeds.items().isEmpty)
    }
}

@MainActor @Suite struct PodcastShowPageTests {
    func page(_ feed: String, http: FakeDirectoryHTTP = FakeDirectoryHTTP(), feedID: Int64? = nil, stored: [String: Int64] = [:],
              played: @escaping (PodcastEpisodeRef) -> Void = { _ in }, saved: @escaping (SavedItem) -> String = { _ in "Saved" }) -> PodcastShowPage {
        let data = Data(feed.utf8)
        let services = PodcastShowServices(fetchFeed: { _ in data }, directory: PodcastDirectoryClient(http: http),
                                           storedIDs: { _ in stored }, play: played, listenLater: saved, now: { now })
        return PodcastShowPage(show: PodcastShowInfo(name: "The Lantern Hour", feedURL: URL(string: "https://feeds.example.org/lantern")!,
                                                     feedID: feedID), services: services)
    }

    @Test func listsEveryEpisodeNewestFirst() async {
        let p = page(lanternFeed(count: 30))
        await p.start()
        #expect(p.load == .loaded)
        #expect(p.episodes.count == 30)
        let all = p.sections.flatMap(\.episodes)
        #expect(all.count == 30 && p.sections.count == 1 && p.sections[0].title == nil)
        #expect(all.first?.title == "Episode 30 of the lantern story")
        #expect(all.last?.title == "Episode 1 of the lantern story")
        #expect(all.allSatisfy { $0.hasAudio })
        #expect(p.first == nil, "not serial: no Start from episode 1")
        #expect(p.show.artwork?.absoluteString == "https://img.example.org/lantern.jpg")
    }

    @Test func filterSearchesTitlesAndNotes() async {
        let p = page(lanternFeed(count: 30))
        await p.start()
        p.filter = "napoleon"
        #expect(p.sections.flatMap(\.episodes).map(\.key) == ["lantern-20", "lantern-7"], "accents ignored, notes searched")
        p.filter = "napoleon elba"
        #expect(p.sections.flatMap(\.episodes).map(\.key) == ["lantern-7"])
        p.filter = "zeppelin"
        #expect(p.sections.isEmpty && p.filterLine == "No episode mentions that.")
    }

    @Test func serialShowsStartFromEpisodeOneByseason() async {
        var played: [PodcastEpisodeRef] = []
        let p = page(lanternFeed(count: 30, serial: true, seasons: true), played: { played.append($0) })
        await p.start()
        #expect(p.serial)
        #expect(p.sections.map(\.title) == ["Season 1", "Season 2"])
        #expect(p.sections[0].episodes.first?.key == "lantern-1")
        #expect(p.sections[1].episodes.first?.key == "lantern-16")
        p.startFromEpisodeOne()
        #expect(played.first?.title == "Episode 1 of the lantern story")
    }

    @Test func episodicSeasonsNewestFirst() {
        let list = (1...4).map { n in
            PodcastListing(key: "k\(n)", title: "T\(n)", show: "S", published: now.addingTimeInterval(Double(n) * 86_400), season: n <= 2 ? 1 : 2)
        }
        let s = PodcastShowList.sections(list, serial: false)
        #expect(s.map(\.title) == ["Season 2", "Season 1"])
        #expect(s[0].episodes.map(\.key) == ["k4", "k3"])
    }

    @Test func playUsesFeedsRefWhenStoredElseADetachedOne() async {
        var played: [PodcastEpisodeRef] = []
        var saved: [SavedItem] = []
        let p = page(lanternFeed(count: 30), feedID: 9, stored: ["lantern-30": 501], played: { played.append($0) },
                     saved: { saved.append($0); return "Saved" })
        await p.start()
        let all = p.sections.flatMap(\.episodes)
        p.play(all[0])
        #expect(played.last?.ref == "feed:9:501" && played.last?.feedItemID == 501)
        p.play(all[29])
        #expect(played.last?.ref.hasPrefix("episode:") == true)
        p.listenLater(all[29])
        #expect(saved.first?.episode?.audio == "https://media.example.org/lantern/e1.mp3")
        #expect(saved.first?.kind == .podcast && saved.first?.feedID == 9 && saved.first?.feedItemID == nil)
        #expect(p.isSaved(all[29]))
        // Open: an episode Feeds does not list opens within the page.
        p.open(all[29])
        #expect(p.opened?.key == "lantern-1")
    }

    @Test func olderEpisodesFromAppleWhenTheFeedStopsShort() async {
        let older = """
            {"resultCount": 3, "results": [
              {"wrapperType": "track", "kind": "podcast", "collectionId": 1111111, "collectionName": "The Lantern Hour", "feedUrl": "https://feeds.example.org/lantern"},
              {"wrapperType": "podcastEpisode", "collectionName": "The Lantern Hour", "trackName": "Episode 30 of the lantern story",
               "episodeUrl": "https://media.example.org/lantern/e30.mp3", "episodeGuid": "lantern-30", "releaseDate": "2026-11-07T06:00:00Z"},
              {"wrapperType": "podcastEpisode", "collectionName": "The Lantern Hour", "trackName": "The very first lamp",
               "episodeUrl": "https://media.example.org/lantern/e0.mp3", "episodeGuid": "lantern-0", "releaseDate": "2020-01-01T06:00:00Z"}
            ]}
            """
        let http = FakeDirectoryHTTP([
            ("https://itunes.apple.com/lookup?id=1111111&entity=podcastEpisode", 200, older),
            ("https://itunes.apple.com/search", 200, DirectoryFixtures.search),
        ])
        let p = page(lanternFeed(count: 5), http: http)
        await p.start()
        #expect(p.older == .offer)
        await p.loadOlder()
        #expect(p.older == .loaded(1))
        #expect(p.episodes.count == 6)
        #expect(p.sections.flatMap(\.episodes).last?.title == "The very first lamp")
        #expect(p.sections.flatMap(\.episodes).last?.fromDirectory == true)
        // The show's id was found by its name: the only words sent.
        #expect(http.urls.first?.query?.contains("term=The%20Lantern%20Hour") == true)
    }

    @Test func aFeedThatCannotBeReadSaysSo() async {
        let services = PodcastShowServices(fetchFeed: { _ in throw URLError(.timedOut) },
                                           directory: PodcastDirectoryClient(http: FakeDirectoryHTTP()))
        let p = PodcastShowPage(show: PodcastShowInfo(name: "X", feedURL: URL(string: "https://feeds.example.org/x")!), services: services)
        await p.start()
        guard case .failed = p.load else { Issue.record("expected failure"); return }
    }

    @Test func parserReadsSerialSeasonsAndNumbers() throws {
        let f = try FeedParser.parse(Data(lanternFeed(count: 4, serial: true, seasons: true).utf8))
        #expect(f.serial)
        #expect(f.image == "https://img.example.org/lantern.jpg")
        #expect(f.entries.map(\.number) == [1, 2, 3, 4])
        #expect(f.entries.map(\.season) == [1, 1, 2, 2])
        #expect(try !FeedParser.parse(Data(lanternFeed(count: 2).utf8)).serial)
    }
}
