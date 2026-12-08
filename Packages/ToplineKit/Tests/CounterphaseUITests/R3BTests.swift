// R3-B Out there: the counterphase.toml merge, OPML in and out, Copy as TOML, the anti-noise filter (canonical links,
// "also in", already covered, budgets, fade, mutes, ranking, Brief picks), Hacker News and newsletters from mail.
// Invented people, feeds and domains only.

import Testing
import Foundation
import GRDB
import CounterphaseConfig
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_780_000_000)
private func hoursAgo(_ h: Double) -> Date { now.addingTimeInterval(-h * 3600) }

// MARK: - counterphase.toml merge

@Suite struct FeedFileMergeTests {
    @Test func fileAndSettingsMeetByNormalisedAddress() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let ui = try feeds.add(URL(string: "https://writer.example.org/feed")!, kind: .blog, title: "Example Writer", now: now)
        let other = try feeds.add(URL(string: "https://other.example.net/rss")!, kind: .blog, title: "Other", now: now)

        let specs = [
            FeedSpec(url: "http://www.Writer.example.org/feed/?utm_source=toml", title: "Writer (file)", mode: .live, budgetPerWeek: 4),
            FeedSpec(url: "https://other.example.net/rss", enabled: false),
            FeedSpec(url: "https://www.youtube.com/playlist?list=PLexample", label: "Watch later"),
            FeedSpec(url: "news.ycombinator.com", minPoints: 250),
        ]
        let r = try feeds.syncFile(specs, now: now)
        #expect(r.added == 2 && r.removed == 0)
        let all = try feeds.feeds()
        #expect(all.count == 4)
        let w = try #require(all.first { $0.id == ui })
        #expect(w.origin == .ui && w.inFile && w.displayTitle == "Writer (file)" && w.mode == .live && w.budget == 4)
        #expect(w.fileFields == ["url", "title", "mode", "budget_per_week"])
        let o = try #require(all.first { $0.id == other })
        #expect(!o.enabled, "enabled = false turns off a feed added in Settings")
        let yt = try #require(all.first { $0.url.absoluteString.contains("playlist_id=PLexample") })
        #expect(yt.origin == .file && yt.effectiveKind == .video && yt.label == "Watch later")
        let hn = try #require(all.first { $0.effectiveKind == .hackernews })
        #expect(hn.url == HackerNews.topStories && hn.minPoints == 250)

        // New sites from the file wait for the reader's OK; disabled feeds do not ask.
        try FeedStore.allow("writer.example.org", in: store)
        #expect(FeedStore.pendingHosts(all, allowed: FeedStore.allowedHosts(store)) == [HackerNews.host, "www.youtube.com"])

        // Removing entries: the file-only feed goes; the Settings feed stays, back to its own values.
        let r2 = try feeds.syncFile([FeedSpec(url: "news.ycombinator.com")], now: now)
        #expect(r2.removed == 1)
        let after = try feeds.feeds()
        #expect(after.count == 3)
        let w2 = try #require(after.first { $0.id == ui })
        #expect(!w2.inFile && w2.displayTitle == "Example Writer" && w2.mode == .digest && w2.budget == FeedDefaults.budgetPerWeek)
        #expect(after.first { $0.id == other }?.enabled == true)
    }

    @Test func addingInSettingsAFeedTheFileListsKeepsItWhenTheFileDropsIt() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        try feeds.syncFile([FeedSpec(url: "https://writer.example.org/feed")], now: now)
        let id = try feeds.add(URL(string: "https://writer.example.org/feed/")!, kind: .blog, now: now)
        #expect(try feeds.feeds().count == 1 && feeds.feeds()[0].id == id && feeds.feeds()[0].origin == .ui)
        try feeds.syncFile([], now: now)
        #expect(try feeds.feeds().count == 1, "an independent subscription is left")
    }

    @Test func refresherFetchesNothingFromAFileSiteBeforeItsOK() async throws {
        let store = try CounterphaseStore.inMemory()
        try FeedStore(store.db).syncFile([FeedSpec(url: "https://writer.example.org/feed")], now: now)
        let log = RecordingFetcher.Log()
        let fetched = await FeedRefresher(store: store, fetcher: RecordingFetcher(log: log)).refresh(now: now)
        #expect(fetched == 0 && log.all.isEmpty)
    }
}

// MARK: - OPML and TOML

@Suite struct OPMLTests {
    static let sample = Data("""
        <?xml version="1.0" encoding="UTF-8"?>
        <opml version="2.0"><head><title>Invented list</title></head><body>
          <outline text="Gardening">
            <outline type="rss" text="Example Writer" xmlUrl="https://writer.example.org/feed"/>
            <outline type="rss" text="Shed Talk" xmlUrl="https://shed.example.net/podcast.xml"/>
          </outline>
          <outline text="Video"><outline text="Nested"><outline text="Canal walks" xmlUrl="https://www.youtube.com/channel/UCcanal"/></outline></outline>
          <outline text="Already here" xmlUrl="http://www.old.example.com/rss/"/>
          <outline text="Twice" xmlUrl="https://writer.example.org/feed?utm_campaign=x"/>
          <outline text="Locked" xmlUrl="https://reader:pw@private.example.org/feed"/>
          <outline text="Gopher" xmlUrl="gopher://example.org/feed"/>
          <outline text="Empty" xmlUrl=""/>
        </body></opml>
        """.utf8)

    @Test func previewSortsAdditionsDuplicatesAndInvalidWithoutStoring() throws {
        let entries = try OPML.parse(Self.sample)
        #expect(entries.count == 8)
        #expect(entries[2].label == "Video / Nested")
        let existing = [FeedSource(id: 1, url: URL(string: "https://old.example.com/rss")!, title: "Old", kind: .blog)]
        let p = OPML.preview(entries, existing: existing)
        #expect(p.additions.map(\.title) == ["Example Writer", "Shed Talk", "Canal walks"])
        #expect(p.additions.map(\.label) == ["Gardening", "Gardening", "Video / Nested"])
        #expect(p.additions[2].url.absoluteString == "https://www.youtube.com/feeds/videos.xml?channel_id=UCcanal" && p.additions[2].kind == .video)
        #expect(p.duplicates == ["Already here", "Twice"])
        #expect(p.invalid.map(\.text) == ["Locked", "Gopher", "Empty"])
        #expect(p.invalid[0].reason.contains("password"))
        #expect(p.newHosts(allowed: ["shed.example.net"]) == ["writer.example.org", "www.youtube.com"])
        #expect(p.summary == "3 to add · 2 already followed · 3 not usable")
    }

    @Test func malformedAndForeignFilesAreRefused() {
        #expect(throws: OPMLError.notOPML) { try OPML.parse(Data("<rss><channel/></rss>".utf8)) }
        #expect(throws: OPMLError.notOPML) { try OPML.parse(Data("not xml at all".utf8)) }
        do {
            _ = try OPML.parse(Data("<opml version=\"2.0\"><body>\n<outline text=\"a\" xmlUrl=\"https://a.example.org/f\">\n</body></opml>".utf8))
            Issue.record("expected an error")
        } catch let OPMLError.malformed(line, _) {
            #expect(line >= 2)
        } catch { Issue.record("unexpected \(error)") }
    }

    @Test func exportRoundTripsTheEffectiveListWithoutCredentials() throws {
        var a = FeedSource(id: 1, url: URL(string: "https://writer.example.org/feed")!, title: "Example Writer & Co", kind: .blog)
        a.storedLabel = "Gardening"
        let b = FeedSource(id: 2, url: URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=UCcanal")!, title: "Canal walks", kind: .video,
                           fileSpec: FeedSpec(url: "https://www.youtube.com/feeds/videos.xml?channel_id=UCcanal", title: "Canals (file)", mode: .live))
        let locked = FeedSource(id: 3, url: URL(string: "https://private.example.org/feed?token=abc")!, title: "Locked", kind: .blog)
        let mail = FeedSource(id: 4, url: NewsletterMail.url(listID: "Weekly <weekly.example.org>"), title: "Weekly", kind: .newsletter)
        let off = FeedSource(id: 5, url: URL(string: "https://off.example.org/feed")!, title: "Off", kind: .blog,
                             fileSpec: FeedSpec(url: "https://off.example.org/feed", enabled: false))
        let xml = OPML.export([a, b, locked, mail, off])
        #expect(!xml.contains("private.example.org") && !xml.contains("mail-list") && !xml.contains("off.example.org"))
        #expect(xml.contains("Example Writer &amp; Co") && xml.contains("Canals (file)"))
        let back = try OPML.parse(Data(xml.utf8))
        #expect(back.map(\.url) == ["https://www.youtube.com/feeds/videos.xml?channel_id=UCcanal", "https://writer.example.org/feed"])
        #expect(back.map(\.label) == ["", "Gardening"] && back[1].title == "Example Writer & Co")

        let toml = FeedTOML.export([a, b, locked])
        let ev = ConfigValidator.evaluate(toml)
        let specs = try #require(ev.snapshot, "\(ev.issues)").values.feeds
        #expect(specs.count == 2 && specs[1].title == "Canals (file)" && specs[1].mode == .live && specs[0].label == "Gardening")
        #expect(specs[0].mode == nil, "defaults are not written")
    }
}

// MARK: - Anti-noise

@Suite struct OutThereFilterTests {
    func feed(_ id: Int64, _ host: String, mode: FeedMode = .live, budget: Int? = nil, mute: [String] = [], title: String? = nil) -> FeedSource {
        var f = FeedSource(id: id, url: URL(string: "https://\(host)/feed")!, title: title ?? host, kind: .blog)
        f.storedMode = mode
        f.storedBudget = budget
        f.storedMute = mute
        return f
    }

    func item(_ id: Int64, feed: Int64, _ title: String, link: String? = nil, hours: Double = 2, creator: String = "Ada Fernwood",
              seen: Bool = false, saved: Bool = false, text: String = "") -> SocialItem {
        var i = SocialItem(id: id, feedID: feed, creator: creator, title: title, link: link.flatMap(URL.init(string:)), published: hoursAgo(hours),
                           text: text, kind: .blog, seen: seen)
        i.saved = saved
        return i
    }

    @Test func sameStoryIsShownOnceWithAlsoIn() {
        let feeds = [feed(1, "a.example.org"), feed(2, "b.example.net"), feed(3, "c.example.com")]
        let items = [
            item(1, feed: 1, "Canal reopens after forty years", link: "https://news.example.org/canal?utm_source=a"),
            item(2, feed: 2, "The canal reopens", link: "http://www.news.example.org/canal/#comments", creator: "Ben"),
            item(3, feed: 3, "Canal reopens after forty years of waiting", link: "https://elsewhere.example.com/x", creator: "Cy"),
            item(4, feed: 3, "Something unrelated about bread", link: "https://elsewhere.example.com/bread", creator: "Cy"),
        ]
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: [], writers: [], newsletterLinks: [], now: now)
        #expect(out.count == 2)
        let canal = out.first { $0.title.lowercased().contains("canal") }!
        #expect(canal.alsoIn == 2, "a canonical link match and a near-identical title")
    }

    @Test func alreadyCoveredByNewsletterOrAnotherSource() {
        let feeds = [feed(1, "a.example.org"), feed(2, "b.example.net")]
        let items = [
            item(1, feed: 1, "Seed swap this Saturday", link: "https://library.example.org/seeds?ref=rss"),
            item(2, feed: 1, "Leek rust spreads early", link: "https://garden.example.org/leeks"),
            item(3, feed: 2, "Leek rust spreads early", link: "https://garden.example.org/leeks", creator: "Ben", seen: true),
        ]
        let covered: Set<String> = [FeedAddress.identity("https://library.example.org/seeds")]
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: [], writers: [], newsletterLinks: covered, now: now)
        #expect(out.first { $0.id == 1 }?.covered?.contains("newsletter") == true)
        let leek = out.first { $0.title.hasPrefix("Leek") }!
        #expect(leek.covered != nil || leek.seen, "read from another source")
        #expect(out.allSatisfy { SocialFeed.tier($0, now: now) != .new }, "covered items are never New")
    }

    @Test func weeklyBudgetKeepsTheBestAndSavesDoNotCount() {
        let feeds = [feed(1, "busy.example.org", budget: 2)]
        var items = (1...5).map { item(Int64($0), feed: 1, "Post number \($0) on things", hours: Double($0)) }
        items[4].saved = true
        items[3].text = "All about ceramics this week"
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: ["ceramics"], writers: [], newsletterLinks: [], now: now)
        let kept = out.filter { !$0.overBudget }.map(\.id)
        #expect(kept.contains(4), "your interest ranks first")
        #expect(kept.contains(5), "saved never counts against the budget")
        #expect(out.filter(\.overBudget).count == 2)
        #expect(out.first?.id == 4)
        #expect(out.filter(\.overBudget).allSatisfy { SocialFeed.tier($0, now: now) == .held })
    }

    @Test func aiRelevanceBeatsKeywordHitsForBudgetAndClusterRepresentative() {
        let feeds = [feed(1, "busy.example.org", budget: 1), feed(2, "mirror.example.net", budget: 5)]
        var keywordZero = item(1, feed: 1, "Ceramics sale today", hours: 1)
        keywordZero.text = "ceramics pots"
        keywordZero.relevance = 0
        var aiThree = item(2, feed: 1, "Quiet essay on craft", hours: 4)
        aiThree.text = "no matching keywords"
        aiThree.relevance = 3
        let budgeted = OutThereFilter.apply([keywordZero, aiThree], feeds: feeds, mutes: FeedMutes(),
                                            interests: ["ceramics", "pots"], writers: [], newsletterLinks: [], now: now)
        #expect(budgeted.first { $0.id == 2 }?.overBudget == false, "AI-scored 3 keeps the weekly budget slot")
        #expect(budgeted.first { $0.id == 1 }?.overBudget == true, "AI-scored 0 is held back despite keyword hits")

        // Cluster representative: AI-scored 3 wins over a same-link AI-scored 0 with keyword hits.
        var dupZero = item(3, feed: 1, "Canal reopens after forty years", link: "https://news.example.org/canal")
        dupZero.text = "ceramics"
        dupZero.relevance = 0
        var dupThree = item(4, feed: 2, "Canal reopens after forty years", link: "https://news.example.org/canal")
        dupThree.text = "plain"
        dupThree.relevance = 3
        let clustered = OutThereFilter.apply([dupZero, dupThree], feeds: feeds, mutes: FeedMutes(),
                                             interests: ["ceramics"], writers: [], newsletterLinks: [], now: now)
        #expect(clustered.count == 1 && clustered.first?.id == 4)
    }

    @Test func unreadFadesAfterFourteenDaysSavedPersists() {
        let feeds = [feed(1, "a.example.org")]
        let items = [
            item(1, feed: 1, "Old unread", hours: 15 * 24),
            item(2, feed: 1, "Old saved", hours: 15 * 24, saved: true),
            item(3, feed: 1, "Old read", hours: 15 * 24, seen: true),
            item(4, feed: 1, "Thirteen days", hours: 13 * 24),
        ]
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: [], writers: [], newsletterLinks: [], now: now)
        #expect(Set(out.map(\.id)) == [2, 3, 4])
    }

    @Test func mutesByCreatorDomainKeywordAndFeedWords() {
        let feeds = [feed(1, "a.example.org", mute: ["sponsored"]), feed(2, "b.example.net"), feed(3, "c.example.com")]
        let items = [
            item(1, feed: 1, "A sponsored look at hoses"),
            item(2, feed: 1, "Hoses, honestly"),
            item(3, feed: 2, "Hello", link: "https://www.loud.example.com/x", creator: "Ben"),
            item(4, feed: 3, "Bread", creator: "Noisy Nell"),
            item(5, feed: 2, "Giveaway inside!", creator: "Ben"),
            item(6, feed: 2, "Giveaways are fine as a substring? no: giveawayz", creator: "Ben"),
        ]
        let mutes = FeedMutes(creators: ["noisy nell"], domains: ["loud.example.com"], keywords: ["giveaway"])
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: mutes, interests: [], writers: [], newsletterLinks: [], now: now)
        #expect(out.map(\.id).sorted() == [2, 6], "whole words only")
    }

    @Test func digestAndLiveTiersAndDisabledFeeds() {
        var off = feed(3, "off.example.org")
        off.fileSpec = FeedSpec(url: "https://off.example.org/feed", enabled: false)
        let feeds = [feed(1, "live.example.org"), feed(2, "digest.example.org", mode: .digest), off]
        let items = [item(1, feed: 1, "Live one"), item(2, feed: 2, "Digest one", creator: "Ben"), item(3, feed: 2, "Digest yesterday", hours: 30, creator: "Ben"),
                     item(4, feed: 3, "Hidden", creator: "Cy")]
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: [], writers: [], newsletterLinks: [], now: now)
        #expect(!out.contains { $0.id == 4 })
        let tiers = Dictionary(uniqueKeysWithValues: out.map { ($0.id, SocialFeed.tier($0, now: now)) })
        #expect(tiers == [1: .new, 2: .digest, 3: .recent])
        let rows = SocialFeed.build(out, now: now, expanded: [])
        #expect(rows.contains { $0.id == "h:digest" })
    }

    @Test func briefPicksOnePerCreator() {
        let feeds = [feed(1, "a.example.org"), feed(2, "b.example.net")]
        let items = [item(1, feed: 1, "First from Ada", text: "ceramics"), item(2, feed: 1, "Second from Ada", hours: 1),
                     item(3, feed: 2, "One from Ben", creator: "Ben"), item(4, feed: 2, "Old from Cy", hours: 30, creator: "Cy")]
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: ["ceramics"], writers: [], newsletterLinks: [], now: now)
        let picks = OutThereFilter.briefPicks(out, now: now)
        #expect(picks.map(\.id) == [1, 3])
    }

    @Test func favouriteWritersRankHigher() {
        let feeds = [feed(1, "a.example.org")]
        let items = [item(1, feed: 1, "Plain", hours: 1, creator: "Someone"), item(2, feed: 1, "From a favourite", hours: 5, creator: "Example Writer")]
        let out = OutThereFilter.apply(items, feeds: feeds, mutes: FeedMutes(), interests: [], writers: ["example writer"], newsletterLinks: [], now: now)
        #expect(out.first?.id == 2)
    }
}

// MARK: - Sources

@Suite struct OutThereSourceTests {
    static let jsonFeed = Data("""
        {"version": "https://jsonfeed.org/version/1.1", "title": "Invented Notes", "home_page_url": "https://notes.example.org/",
         "authors": [{"name": "Ada Fernwood"}],
         "items": [
           {"id": "1", "url": "https://notes.example.org/1", "title": "Pruning in winter", "content_html": "<p>Cut <b>back</b> hard.</p>",
            "date_published": "2026-05-20T10:00:00Z"},
           {"id": "2", "content_text": "A short note without a title, about frost cloth and fleece on cold nights.", "date_published": "2026-05-21T08:00:00Z",
            "attachments": [{"url": "https://notes.example.org/2.mp3", "mime_type": "audio/mpeg"}]}
         ]}
        """.utf8)

    @Test func parsesJSONFeed() throws {
        let f = try FeedParser.parse(Self.jsonFeed)
        #expect(f.title == "Invented Notes" && f.entries.count == 2 && f.isPodcast)
        #expect(f.entries[0].text == "Cut back hard." && f.entries[0].author == "Ada Fernwood" && f.entries[0].published != nil)
        #expect(f.entries[1].title.hasPrefix("A short note without a title"))
        #expect(throws: FeedParseError.notAFeed) { try FeedParser.parse(Data("{\"hello\": 1}".utf8)) }
    }

    @Test func podcastsAreDetectedAndKeepMetadataOnly() throws {
        let rss = Data("""
            <?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
            <title>The Potting Shed</title><itunes:author>Invented Host</itunes:author>
            <item><title>Episode 88: compost myths</title><guid>ep88</guid><pubDate>Thu, 21 May 2026 08:00:00 GMT</pubDate>
            <enclosure url="https://shed.example.net/88.mp3" type="audio/mpeg" length="1"/><description>Three myths, gently busted.</description></item>
            </channel></rss>
            """.utf8)
        let f = try FeedParser.parse(rss)
        #expect(f.isPodcast && f.entries.count == 1 && f.entries[0].link == nil && f.entries[0].text == "Three myths, gently busted.")
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://shed.example.net/podcast.xml")!, kind: .blog, now: now)
        try feeds.record(f, feedID: id, now: now)
        #expect(try feeds.feeds()[0].kind == .podcast)
    }

    @Test func addressesForPlaylistsAndHackerNews() {
        #expect(FeedURL.normalise("https://www.youtube.com/playlist?list=PLabc")?.url.absoluteString == "https://www.youtube.com/feeds/videos.xml?playlist_id=PLabc")
        #expect(FeedURL.normalise("news.ycombinator.com")?.kind == .hackernews)
        #expect(FeedURL.normalise("https://news.ycombinator.com/news")?.url == HackerNews.topStories)
        #expect(FeedURL.normalise("") == nil && FeedURL.normalise("https://") == nil)
    }

    static func hnItem(_ id: Int, _ title: String, url: String?, score: Int, type: String = "story", dead: Bool = false) -> Data {
        var o: [String: Any] = ["id": id, "title": title, "score": score, "by": "invented_user", "time": 1_779_990_000, "type": type, "descendants": 12]
        if let url { o["url"] = url }
        if dead { o["dead"] = true }
        return try! JSONSerialization.data(withJSONObject: o)
    }

    @Test func hackerNewsParsingAndThreshold() throws {
        #expect(try HackerNews.parseTop(Data("[101, 102, 103]".utf8)) == [101, 102, 103])
        #expect(throws: FeedParseError.self) { try HackerNews.parseTop(Data("{}".utf8)) }
        let items = [
            HackerNews.parseItem(Self.hnItem(101, "A field guide to quiet software", url: "https://www.longread.example.com/quiet", score: 412))!,
            HackerNews.parseItem(Self.hnItem(102, "Ask HN: Favourite allotment tools?", url: nil, score: 200))!,
            HackerNews.parseItem(Self.hnItem(103, "Low scorer", url: "https://x.example.org", score: 20))!,
            HackerNews.parseItem(Self.hnItem(104, "Dead one", url: "https://y.example.org", score: 900, dead: true))!,
            HackerNews.parseItem(Self.hnItem(105, "A job", url: "https://z.example.org", score: 900, type: "job"))!,
        ]
        #expect(HackerNews.parseItem(Data("{\"id\": 1}".utf8)) == nil)
        let f = HackerNews.feed(items, minPoints: 150)
        #expect(f.entries.map(\.guid) == ["hn:101", "hn:102"])
        #expect(f.entries[0].author == "longread.example.com" && f.entries[0].points == 412 && f.entries[0].text.contains("412 points"))
        #expect(f.entries[1].author == "Hacker News" && f.entries[1].link == HackerNews.discussion(102))
    }

    @Test func hackerNewsRefreshUsesOnlyTheDisclosedHost() async throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        try feeds.syncFile([FeedSpec(url: "https://news.ycombinator.com", minPoints: 300)], now: now)
        try FeedStore.allow(HackerNews.host, in: store)
        let log = RecordingFetcher.Log()
        let fetcher = RecordingFetcher(log: log, responses: [
            HackerNews.topStories: Data("[7, 8]".utf8),
            URL(string: "https://hacker-news.firebaseio.com/v0/item/7.json")!: Self.hnItem(7, "Big story", url: "https://big.example.org/a", score: 350),
            URL(string: "https://hacker-news.firebaseio.com/v0/item/8.json")!: Self.hnItem(8, "Small story", url: "https://small.example.org/b", score: 299),
        ])
        #expect(await FeedRefresher(store: store, fetcher: fetcher).refresh(now: now) == 1)
        #expect(log.all.allSatisfy { $0.host() == HackerNews.host } && log.all.count == 3)
        let items = try feeds.items()
        #expect(items.map(\.title) == ["Big story"] && items[0].kind == .hackernews && items[0].points == 350)
        #expect(FeedStore.disclosure(host: HackerNews.host).contains("official API"))
    }

    func mailStore() throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { db in
            func msg(_ id: Int, list: String?, from: String, addr: String, subject: String, hours: Double, body: String) throws {
                try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, list_id) VALUES (?, ?, 'acct', ?, ?, ?, ?, ?)",
                               arguments: [id, "m\(id)@example.org", Int64(hoursAgo(hours).timeIntervalSince1970), from, addr, subject, list])
                try db.execute(sql: """
                    INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid)
                    VALUES (?, 'acct', 'INBOX', 'inbox', 1, ?)
                    """, arguments: [id, id])
                try db.execute(sql: "UPDATE message SET snippet = 'Short preview' WHERE id = ?", arguments: [id])
                try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (?, ?, 0)", arguments: [id, body])
            }
            try msg(1, list: "Weekly Allotment <weekly.allotment.example.org>", from: "Weekly Allotment", addr: "hello@allotment.example.org",
                    subject: "Seeds, sheds and a rainy week", hours: 10, body: "This week: https://garden.example.org/leeks?utm_source=newsletter, and more.")
            try msg(2, list: "Weekly Allotment <weekly.allotment.example.org>", from: "Weekly Allotment", addr: "hello@allotment.example.org",
                    subject: "Issue 40", hours: 24 * 8, body: "Older issue.")
            try msg(3, list: "Town Notes <notes.town.example.net>", from: "Town Notes", addr: "news@town.example.net", subject: "Bins", hours: 5, body: "Bin day moves.")
            try msg(4, list: nil, from: "A Person", addr: "person@example.com", subject: "Lunch?", hours: 2, body: "https://private.example.com/menu")
        }
        return store
    }

    @Test func newslettersComeFromChosenSendersWithoutNetwork() async throws {
        let store = try mailStore()
        let senders = try NewsletterMail.senders(store.db)
        #expect(senders.map(\.title) == ["Weekly Allotment", "Town Notes"])
        #expect(senders[0].count == 2)
        let feeds = FeedStore(store.db)
        let url = NewsletterMail.url(listID: senders[0].listID)
        #expect(NewsletterMail.listID(url) == senders[0].listID)
        try feeds.add(url, kind: .newsletter, title: senders[0].title, now: now)
        let log = RecordingFetcher.Log()
        #expect(await FeedRefresher(store: store, fetcher: RecordingFetcher(log: log)).refresh(now: now) == 1)
        #expect(log.all.isEmpty, "no network for newsletters")
        let items = try feeds.items()
        #expect(items.map(\.title) == ["Seeds, sheds and a rainy week", "Issue 40"] && items[0].kind == .newsletter)
        #expect(items[0].why == "From Weekly Allotment, a newsletter in your mail")
        #expect(FeedStore.pendingHosts(try feeds.feeds(), allowed: []).isEmpty, "nothing to allow")

        let covered = try NewsletterMail.coveredLinks(store.db, now: now)
        #expect(covered == [FeedAddress.identity("https://garden.example.org/leeks")], "only mailing-list mail, last 14 days")
    }

    @Test func newsletterTextAndCoverageSurviveArchiveButTrashHidesBoth() async throws {
        let store = try mailStore()
        let list = try #require(try NewsletterMail.senders(store.db).first)
        let feeds = FeedStore(store.db)
        try feeds.add(NewsletterMail.url(listID: list.listID), kind: .newsletter, title: list.title, now: now)
        let refresher = FeedRefresher(store: store, fetcher: RecordingFetcher(log: .init()))
        #expect(await refresher.refresh(now: now) == 1)
        let issue = try #require(try feeds.items().first)
        #expect(issue.text.contains("garden.example.org"))
        try feeds.setSaved(issue.id)

        try await store.db.write {
            try $0.execute(sql: "UPDATE location SET role = 'archive' WHERE msg_id = 1")
        }
        #expect(try store.pruneBodies() == 1)
        #expect(try store.body(msgID: 1) == nil)
        #expect(await refresher.refresh(now: now, force: true) == 1)
        #expect(try feeds.items().first?.text == issue.text)
        #expect(try NewsletterMail.coveredLinks(store.db, now: now) == [FeedAddress.identity("https://garden.example.org/leeks")])

        try await store.db.write {
            try $0.execute(sql: "UPDATE location SET role = 'trash' WHERE msg_id = 1")
        }
        #expect(try feeds.items().map(\.title) == ["Issue 40"])
        #expect(try NewsletterMail.feed(store.db, listID: list.listID, now: now).entries.map(\.title) == ["Issue 40"])
        #expect(try NewsletterMail.coveredLinks(store.db, now: now).isEmpty)

        try await store.db.write {
            try $0.execute(sql: "UPDATE location SET role = 'archive' WHERE msg_id = 1")
        }
        #expect(try feeds.items().first?.text == issue.text)
    }

    @Test @MainActor func settledNewsletterDeleteUpdatesFeedsWithoutAFetch() async throws {
        let store = try mailStore()
        let when = now
        let list = try #require(try NewsletterMail.senders(store.db).first)
        let feeds = FeedStore(store.db)
        try feeds.add(NewsletterMail.url(listID: list.listID), kind: .newsletter, title: list.title, now: when)
        let refresher = FeedRefresher(store: store, fetcher: RecordingFetcher(log: .init()))
        #expect(await refresher.refresh(now: when) == 1)

        let runtime = try lifecycleRuntime(store, now: { when })
        await runtime.shell.social.refresh()
        #expect(runtime.shell.social.items.contains { $0.title == "Seeds, sheds and a rainy week" })
        try await store.db.write {
            try $0.execute(sql: "UPDATE location SET role = 'trash' WHERE msg_id = 1")
        }
        let mail = MailItem(id: 1, from: "Weekly Allotment", subject: "Seeds, sheds and a rainy week",
                            ts: Int(when.timeIntervalSince1970), category: .newsletter)
        await runtime.settled(.delete, on: mail)
        #expect(!runtime.shell.social.items.contains { $0.title == mail.subject })
    }

    @Test func fadePruneAndSavesInTheStore() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://a.example.org/feed")!, kind: .blog, now: now)
        try FeedRetention.set(30, in: store)       // the longest "Keep items for": the fade still applies first
        try feeds.record(ParsedFeed(title: "A", link: nil, entries: [
            FeedEntry(guid: "1", title: "Keep me", link: nil, author: nil, published: hoursAgo(24 * 20), text: ""),
            FeedEntry(guid: "2", title: "Let me go", link: nil, author: nil, published: hoursAgo(24 * 20), text: ""),
        ]), feedID: id, now: now)
        let keep = try #require(try feeds.items().first { $0.title == "Keep me" })
        try feeds.setSaved(keep.id)
        #expect(try feeds.outThere(now: now).map(\.title) == ["Keep me"], "unread faded; the save persists")
        try feeds.record(ParsedFeed(title: "A", link: nil, entries: []), feedID: id, now: now.addingTimeInterval(15 * 86_400))
        #expect(try feeds.items().map(\.title) == ["Keep me"], "the retention prune spares saves")
        try feeds.mute(.domain, "www.Loud.example.com", now: now)
        try feeds.mute(.keyword, "giveaway", now: now)
        #expect(try feeds.mutes() == FeedMutes(domains: ["loud.example.com"], keywords: ["giveaway"]))
        try feeds.unmute(.keyword, "giveaway")
        #expect(try feeds.mutes().keywords.isEmpty)
    }
}

struct RecordingFetcher: FeedFetching {
    final class Log: @unchecked Sendable {
        let lock = NSLock()
        var urls: [URL] = []
        func add(_ u: URL) { lock.withLock { urls.append(u) } }
        var all: [URL] { lock.withLock { urls } }
    }
    let log: Log
    var responses: [URL: Data] = [:]
    func fetch(_ url: URL, etag: String?, lastModified: String?) async throws -> FeedResponse {
        log.add(url)
        return FeedResponse(data: responses[url] ?? Data("<rss><channel><title>x</title></channel></rss>".utf8))
    }
}

// MARK: - Settings → Out there

@MainActor @Suite struct OutThereSettingsTests {
    @Test func opmlPreviewThenConfirmAllowAndNewsletters() throws {
        let h = try SettingsHarness(store: try OutThereSourceTests().mailStore())
        let m = h.model
        m.reload()
        m.previewOPML(Data("<html/>".utf8))
        #expect(m.opmlProblem == OPMLError.notOPML.description && m.opmlPreview == nil)
        m.previewOPML(OPMLTests.sample)
        #expect(m.opmlPreview?.additions.count == 4 && m.feeds.isEmpty, "a preview stores nothing")
        m.confirmOPML()
        #expect(m.feeds.count == 4 && m.opmlPreview == nil)
        #expect(m.feeds.first { $0.displayTitle == "Example Writer" }?.label == "Gardening")
        #expect(m.pendingHosts == ["shed.example.net", "writer.example.org", "www.old.example.com", "www.youtube.com"])
        #expect(m.notice?.contains("4 sites wait for your OK") == true)
        m.allowHost("writer.example.org")
        #expect(!m.pendingHosts.contains("writer.example.org") && m.allowedHosts == ["writer.example.org"])

        #expect(m.newsletterSenders.count == 2)
        m.followNewsletter(m.newsletterSenders[1])
        #expect(m.isFollowing(m.newsletterSenders[1]) && m.feeds.contains { $0.effectiveKind == .newsletter })
        m.followNewsletter(m.newsletterSenders[1])
        #expect(!m.isFollowing(m.newsletterSenders[1]))

        m.muteDraft = "giveaway"
        m.addKeywordMute()
        #expect(m.feedMutes.keywords == ["giveaway"] && m.muteDraft.isEmpty)
        m.unmute(.keyword, "giveaway")
        #expect(m.feedMutes.isEmpty)
        #expect(m.tomlExport.contains("[[feeds]]") && m.opmlExport.contains("<opml"))
    }

    @Test func fileFeedsCannotBeRemovedInSettings() throws {
        let h = try SettingsHarness()
        try FeedStore(h.store.db).syncFile([FeedSpec(url: "https://writer.example.org/feed", mode: .live)], now: h.now)
        let m = h.model
        m.reload()
        let f = try #require(m.feeds.first)
        #expect(f.origin == .file && f.fileFields.contains("mode"))
        m.removeFeed(f.id)
        #expect(m.feeds.count == 1 && m.notice?.contains("counterphase.toml") == true)
        m.setFeedMode(f.id, .digest)
        #expect(m.feeds[0].mode == .live, "the file wins")
    }
}
