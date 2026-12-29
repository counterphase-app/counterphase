// R3-D Out there sources: OPML exports from the common readers (nested, missing titles, duplicates, http, bare
// ampersands, 1,000 feeds), feed autodiscovery, YouTube handles and Takeout CSV, Mastodon and Bluesky "who you follow"
// with pagination on a fake HTTP client, Google News / Bing URLs, the batch consent and `kind` round-trips through
// counterphase.toml. Invented names and example domains only.

import Testing
import Foundation
import CounterphaseConfig
import CounterphaseStore
@testable import CounterphaseUI

/// Answers per full address first, then per host; records every request.
final class ScriptedHTTP: ConnectionHTTP, @unchecked Sendable {
    var byURL: [String: ConnectionHTTPResponse] = [:]
    var byHost: [String: ConnectionHTTPResponse] = [:]
    private(set) var requests: [URL] = []
    private(set) var headers: [[String: String]] = []
    private let lock = NSLock()

    func get(_ url: URL, headers h: [String: String]) async throws -> ConnectionHTTPResponse {
        lock.withLock {
            requests.append(url)
            headers.append(h)
            return byURL[url.absoluteString] ?? byHost[url.host() ?? ""] ?? ConnectionHTTPResponse(status: 404, data: Data())
        }
    }
}

extension ConnectionHTTPResponse {
    static func json(_ text: String, link: String? = nil) -> ConnectionHTTPResponse {
        ConnectionHTTPResponse(status: 200, data: Data(text.utf8), headers: link.map { ["Link": $0] } ?? [:])
    }
}

// MARK: - OPML variants

@Suite struct R3DOPMLTests {
    static let feedly = """
        <?xml version="1.0" encoding="UTF-8"?>
        <opml version="1.0">
          <head><title>Ada subscriptions in feedly Cloud</title></head>
          <body>
            <outline text="Gardening" title="Gardening">
              <outline type="rss" text="Fernwood Notes" title="Fernwood Notes" xmlUrl="http://fernwood.example.org/feed" htmlUrl="http://fernwood.example.org"/>
              <outline type="rss" text="The Potting Shed" title="The Potting Shed" xmlUrl="https://shed.example.net/podcast.xml" htmlUrl="https://shed.example.net"/>
            </outline>
            <outline text="Tech" title="Tech">
              <outline type="rss" text="Fernwood Notes" title="Fernwood Notes" xmlUrl="https://www.fernwood.example.org/feed/" htmlUrl="https://fernwood.example.org"/>
              <outline type="rss" text="Search &amp; Find" title="Search &amp; Find" xmlUrl="https://find.example.com/rss?topic=a&amp;lang=en"/>
            </outline>
          </body>
        </opml>
        """

    /// Inoreader: folders one level deep, `title` and `text` both set, a `type="link"` bookmark mixed in.
    static let inoreader = """
        <?xml version="1.0" encoding="UTF-8"?>
        <opml version="1.0"><head><title>Subscriptions from Inoreader [https://www.inoreader.com]</title></head><body>
        <outline title="News" text="News">
          <outline text="Town Notes" title="Town Notes" type="rss" xmlUrl="https://notes.town.example.net/feed.xml" htmlUrl="https://notes.town.example.net"/>
          <outline text="A bookmark" title="A bookmark" type="link" url="https://bookmark.example.org/"/>
        </outline>
        <outline text="Loose" title="Loose" type="rss" xmlUrl="https://loose.example.org/atom.xml"/>
        </body></opml>
        """

    /// NetNewsWire: nested folders, no `type`, an empty title (text only) and one with neither.
    static let netNewsWire = """
        <?xml version="1.0" encoding="UTF-8"?>
        <opml version="1.1"><head><title>MySubscriptions.opml</title></head><body>
        <outline text="Reading">
          <outline text="Long reads">
            <outline text="Essay House" title="" xmlUrl="https://essays.example.org/feed.json"/>
            <outline xmlUrl="https://untitled.example.com/rss"/>
          </outline>
        </outline>
        </body></opml>
        """

    /// Reeder and Feedbin variants: an unescaped ampersand (which Foundation's parser rejects) and `url` instead of xmlUrl.
    static let sloppy = """
        <?xml version="1.0" encoding="UTF-8"?>
        <opml version="2.0"><head><title>Reeder & friends</title></head><body>
        <outline text="Weekly digest" type="rss" xmlUrl="https://digest.example.org/feed?a=1&b=2"/>
        <outline text="Feedbin style" type="rss" url="https://feedbin-style.example.org/feed"/>
        <outline text="Broken" type="rss" xmlUrl="javascript:alert(1)"/>
        <outline text="Empty" type="rss" xmlUrl=""/>
        </body></opml>
        """

    @Test func feedlyNestedDuplicatesAndHTTP() throws {
        let p = OPML.preview(try OPML.parse(Data(Self.feedly.utf8)), existing: [])
        #expect(p.additions.map(\.title) == ["Fernwood Notes", "The Potting Shed", "Search & Find"])
        #expect(p.additions[0].url.absoluteString == "https://fernwood.example.org/feed", "http read as https")
        #expect(p.upgraded == 1)
        #expect(p.duplicates == ["Fernwood Notes"], "the same feed with www. and a trailing slash")
        #expect(p.additions.map(\.label) == ["Gardening", "Gardening", "Tech"])
        #expect(p.additions[2].url.absoluteString == "https://find.example.com/rss?topic=a&lang=en")
        #expect(p.summary.contains("1 moved to https"))
    }

    @Test func inoreaderSkipsBookmarks() throws {
        let entries = try OPML.parse(Data(Self.inoreader.utf8))
        #expect(entries.map(\.url) == ["https://notes.town.example.net/feed.xml", "https://loose.example.org/atom.xml"])
        #expect(entries.map(\.label) == ["News", ""])
    }

    @Test func netNewsWireNestingAndMissingTitles() throws {
        let entries = try OPML.parse(Data(Self.netNewsWire.utf8))
        #expect(entries.map(\.title) == ["Essay House", ""], "an empty title falls back to text")
        #expect(entries.allSatisfy { $0.label == "Reading / Long reads" })
        let i = SourceImport(opml: OPML.preview(entries, existing: []))
        #expect(i.candidates[1].title == "untitled.example.com", "no title: the host")
        #expect(i.groups.count == 1 && i.chosen.count == 2)
    }

    @Test func repairsBareAmpersandsAndReadsURLAttribute() throws {
        let entries = try OPML.parse(Data(Self.sloppy.utf8))
        #expect(entries.count == 4)
        let p = OPML.preview(entries, existing: [])
        #expect(p.additions.map(\.url.absoluteString) == ["https://digest.example.org/feed?a=1&b=2", "https://feedbin-style.example.org/feed"])
        #expect(p.invalid.count == 2)
    }

    static func huge(_ n: Int) -> Data {
        var out = "<?xml version=\"1.0\"?><opml version=\"2.0\"><head><title>Huge</title></head><body>\n"
        for folder in 0..<20 {
            out += "<outline text=\"Folder \(folder)\">\n<outline text=\"Inner\">\n"
            for i in 0..<(n / 20) {
                let k = folder * (n / 20) + i
                out += "<outline type=\"rss\" text=\"Feed \(k)\" xmlUrl=\"\(k % 3 == 0 ? "http" : "https")://site\(k % 400).example.org/feed/\(k)?utm_source=x\"/>\n"
            }
            out += "</outline></outline>\n"
        }
        // A few duplicates of earlier feeds.
        for k in 0..<10 { out += "<outline type=\"rss\" text=\"Again \(k)\" xmlUrl=\"https://site\(k % 400).example.org/feed/\(k)\"/>\n" }
        return Data((out + "</body></opml>").utf8)
    }

    @Test func thousandFeedsUnderASecond() throws {
        let data = Self.huge(1000)
        let start = Date()
        let p = OPML.preview(try OPML.parse(data), existing: [])
        let i = SourceImport(opml: p)
        let hosts = i.newHosts(allowed: [])
        let elapsed = Date().timeIntervalSince(start)
        #expect(p.additions.count == 1000 && p.duplicates.count == 10)
        #expect(i.groups.count == 20 && hosts.count == 400)
        #expect(elapsed < 1.0, "parse and preview took \(elapsed) s")
    }

    @MainActor @Test func thousandFeedsConfirmInOneTransaction() throws {
        let h = try SettingsHarness()
        let m = h.model
        m.previewOPML(Self.huge(1000), name: "huge.opml")
        #expect(m.outThere.pendingImport?.heading == "From huge.opml" && m.outThere.section == .feeds)
        m.updateImport { $0.setGroup("Folder 0 / Inner", false) }
        #expect(m.outThere.pendingImport?.chosen.count == 950)
        let start = Date()
        m.confirmOPML()
        let elapsed = Date().timeIntervalSince(start)
        #expect(m.feeds.count == 950 && m.outThere.pendingImport == nil)
        #expect(elapsed < 2.0, "confirm took \(elapsed) s")
        #expect(m.feeds.first { $0.title == "Feed 60" }?.label == "Folder 1 / Inner")
    }
}

// MARK: - Autodiscovery and YouTube

@Suite struct R3DDiscoveryTests {
    static let page = """
        <!doctype html><html><head>
        <base href="https://writer.example.org/blog/">
        <link rel="stylesheet" href="/s.css">
        <link rel="alternate" hreflang="fr" href="https://writer.example.org/fr/">
        <link rel="alternate" type="application/rss+xml" title="Comments" href="comments/feed">
        <link rel='alternate' type='application/atom+xml' title='Writer &amp; Co' href='/atom.xml'>
        <link type="application/rss+xml" rel="alternate home" href="http://feeds.example.net/writer">
        <link rel="alternate" type="application/json" href="/wp-json/wp/v2/pages/2">
        <link rel="alternate" type="application/feed+json" href="feed.json" title="JSON">
        <link rel="alternate" type="application/atom+xml" href="https://writer.example.org/atom.xml">
        </head><body></body></html>
        """

    @Test func findsAdvertisedFeeds() {
        let found = FeedDiscovery.feeds(inHTML: Self.page, page: URL(string: "https://writer.example.org/")!)
        #expect(found.map(\.url.absoluteString) == [
            "https://writer.example.org/atom.xml", "https://feeds.example.net/writer", "https://writer.example.org/blog/feed.json",
            "https://writer.example.org/blog/comments/feed",
        ])
        #expect(found[0].title == "Writer & Co" && found[0].format == "Atom" && found[2].format == "JSON Feed")
        #expect(FeedDiscovery.feeds(inHTML: "<html><head></head></html>", page: URL(string: "https://a.example.org")!).isEmpty)
    }

    @Test func youTubeTargets() {
        #expect(YouTubeAddress.target("@gardenchannel") == .page(URL(string: "https://www.youtube.com/@gardenchannel")!, handle: "@gardenchannel"))
        #expect(YouTubeAddress.target("https://www.youtube.com/@gardenchannel/videos") == .page(URL(string: "https://www.youtube.com/@gardenchannel")!, handle: "@gardenchannel"))
        let id = "UCabcdefghijklmnopqrstuv"
        #expect(YouTubeAddress.target(id) == .feed(YouTubeAddress.feed(channelID: id)))
        #expect(YouTubeAddress.target("youtube.com/channel/\(id)") == .feed(YouTubeAddress.feed(channelID: id)))
        #expect(YouTubeAddress.target("https://www.youtube.com/user/oldname") == .feed(URL(string: "https://www.youtube.com/feeds/videos.xml?user=oldname")!))
        #expect(YouTubeAddress.target("https://example.org/@x") == nil)
    }

    @Test func channelIDFromPage() {
        let html = """
            <html><head><meta property="og:title" content="Garden &amp; Shed"><link rel="canonical" href="https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv"></head>
            <script>var x = {"channelId":"UCzzzzzzzzzzzzzzzzzzzzzz"}</script></html>
            """
        #expect(YouTubeAddress.channelID(inHTML: html) == "UCabcdefghijklmnopqrstuv")
        #expect(YouTubeAddress.channelTitle(inHTML: html) == "Garden & Shed")
        #expect(YouTubeAddress.channelID(inHTML: #"{"externalId":"UCyyyyyyyyyyyyyyyyyyyyyy"}"#) == "UCyyyyyyyyyyyyyyyyyyyyyy")
        #expect(YouTubeAddress.channelID(inHTML: "<html>consent</html>") == nil)
    }

    @Test func takeoutCSV() {
        let csv = "\u{FEFF}Channel Id,Channel Url,Channel Title\r\nUCabcdefghijklmnopqrstuv,http://www.youtube.com/channel/UCabcdefghijklmnopqrstuv,\"Garden, Shed and Pond\"\r\nUCabcdefghijklmnopqrstuv,http://www.youtube.com/channel/UCabcdefghijklmnopqrstuv,Again\r\nnot-an-id,x,y\r\nUCyyyyyyyyyyyyyyyyyyyyyy,http://www.youtube.com/channel/UCyyyyyyyyyyyyyyyyyyyyyy,\"Say \"\"hello\"\"\"\r\n"
        #expect(ExportedFollows.format(csv) == .youtubeTakeout)
        let list = ExportedFollows.youtubeTakeout(csv)
        #expect(list.map(\.title) == ["Garden, Shed and Pond", "Say \"hello\""])
        #expect(list[0].url == YouTubeAddress.feed(channelID: "UCabcdefghijklmnopqrstuv") && list[0].kind == .video)
    }
}

// MARK: - Mastodon and Bluesky

@Suite struct R3DSocialTests {
    @Test func mastodonAddresses() {
        #expect(MastodonAddress.parse("@ada@social.example")?.feed.absoluteString == "https://social.example/@ada.rss")
        #expect(MastodonAddress.parse("ada@Social.Example")?.instance == "social.example")
        #expect(MastodonAddress.parse("https://social.example/@ada")?.handle == "@ada@social.example")
        #expect(MastodonAddress.parse("social.example/@ada.rss")?.user == "ada")
        #expect(MastodonAddress.parse("https://social.example/users/ada")?.user == "ada")
        #expect(MastodonAddress.parse("@ada") == nil && MastodonAddress.parse("ada@nodot") == nil)
        #expect(FeedURL.normalise("@ada@social.example")?.url.absoluteString == "https://social.example/@ada.rss")
    }

    @Test func blueskyHandles() {
        #expect(BlueskyAddress.parse("@Ada.bsky.social") == "ada.bsky.social")
        #expect(BlueskyAddress.parse("https://bsky.app/profile/ada.example.org/post/3k") == "ada.example.org")
        #expect(BlueskyAddress.parse("did:plc:abc123") == "did:plc:abc123")
        #expect(BlueskyAddress.parse("ada") == nil)
    }

    @Test func linkHeader() {
        let h = #"<https://social.example/api/v1/accounts/1/following?max_id=7>; rel="next", <https://social.example/api/v1/accounts/1/following?since_id=9>; rel="prev""#
        #expect(MastodonFollowing.nextLink(h)?.absoluteString == "https://social.example/api/v1/accounts/1/following?max_id=7")
        #expect(MastodonFollowing.nextLink(#"<https://x.example/a>; rel="prev""#) == nil)
    }

    static func accounts(_ range: ClosedRange<Int>) -> String {
        "[" + range.map { n in
            #"{"id":"\#(n)","username":"user\#(n)","acct":"user\#(n)@remote\#(n % 3).example","display_name":"User \#(n)","url":"https://remote\#(n % 3).example/@user\#(n)"}"#
        }.joined(separator: ",") + "]"
    }

    @Test func mastodonFollowingPaginates() async throws {
        let http = ScriptedHTTP()
        http.byURL["https://social.example/api/v1/accounts/lookup?acct=ada"] = .json(#"{"id":"42","following_count":5}"#)
        let first = "https://social.example/api/v1/accounts/42/following?limit=80"
        let second = "https://social.example/api/v1/accounts/42/following?limit=80&max_id=3"
        http.byURL[first] = .json(Self.accounts(1...3), link: "<\(second)>; rel=\"next\"")
        let bridged = #"{"id":"9","username":"bob.bsky.social","acct":"bob.bsky.social@bsky.brid.gy","display_name":"","url":"https://bsky.brid.gy/r/https://bsky.app/profile/bob.bsky.social"}"#
        let threads = #"{"id":"8","username":"cy","acct":"cy@threads.net","display_name":"Cy","url":"https://www.threads.net/@cy"}"#
        http.byURL[second] = .json("[" + [bridged, threads].joined(separator: ",") + "," + Self.accounts(1...1).dropFirst(), link: "<https://evil.example/next>; rel=\"next\"")
        let list = try await MastodonFollowing.fetch(MastodonAddress.parse("@ada@social.example")!, http: http)
        #expect(list.count == 5, "the repeated account is listed once")
        #expect(list[0].url?.absoluteString == "https://remote1.example/@user1.rss" && list[0].title == "User 1")
        #expect(list[3].url == BlueskyAddress.feed("bob.bsky.social"))
        #expect(list[4].url == nil && list[4].problem != nil, "Threads has no profile feed")
        #expect(http.requests.allSatisfy { $0.host() == "social.example" }, "never follows a next page to another host")
        #expect(http.requests.count == 3)
    }

    @Test func mastodonPrivateAndMissing() async {
        let http = ScriptedHTTP()
        http.byURL["https://social.example/api/v1/accounts/lookup?acct=ada"] = .json(#"{"id":"42","following_count":12}"#)
        http.byURL["https://social.example/api/v1/accounts/42/following?limit=80"] = .json("[]")
        await #expect(throws: SourceImportError.privateList("@ada@social.example")) {
            try await MastodonFollowing.fetch(MastodonAddress.parse("@ada@social.example")!, http: http)
        }
        await #expect(throws: SourceImportError.accountNotFound("@nobody@social.example")) {
            try await MastodonFollowing.fetch(MastodonAddress.parse("@nobody@social.example")!, http: http)
        }
    }

    @Test func blueskyFollowingPaginates() async throws {
        let http = ScriptedHTTP()
        func page(_ handles: [String], cursor: String?) -> ConnectionHTTPResponse {
            let follows = handles.map { #"{"did":"did:plc:\#($0.prefix(3))","handle":"\#($0)","displayName":"\#($0.uppercased())"}"# }.joined(separator: ",")
            return .json(#"{"follows":[\#(follows)]\#(cursor.map { #","cursor":"\#($0)""# } ?? "")}"#)
        }
        http.byURL[BlueskyFollowing.url(actor: "ada.bsky.social", cursor: nil).absoluteString] = page(["one.bsky.social", "two.example.org"], cursor: "c+1")
        http.byURL[BlueskyFollowing.url(actor: "ada.bsky.social", cursor: "c+1").absoluteString] = page(["three.bsky.social"], cursor: nil)
        let list = try await BlueskyFollowing.fetch("ada.bsky.social", http: http)
        #expect(list.map(\.detail) == ["@one.bsky.social", "@two.example.org", "@three.bsky.social"])
        #expect(list[0].url?.absoluteString == "https://bsky.app/profile/one.bsky.social/rss")
        #expect(http.requests.count == 2 && http.requests[1].absoluteString.contains("cursor=c%2B1"))
        #expect(http.requests.allSatisfy { $0.host() == BlueskyAddress.apiHost })
    }

    @Test func mastodonCSV() {
        let csv = "Account address,Show boosts,Notify on new posts,Languages\nada@social.example,true,false,\nbob.bsky.social@bsky.brid.gy,true,false,\"en,fr\"\n"
        #expect(ExportedFollows.format(csv) == .mastodon)
        let list = ExportedFollows.mastodon(csv)
        #expect(list.map(\.url?.absoluteString) == ["https://social.example/@ada.rss", "https://bsky.app/profile/bob.bsky.social/rss"])
        let old = "ada@social.example\ncy@other.example\n"
        #expect(ExportedFollows.format(old) == .mastodon && ExportedFollows.mastodon(old).count == 2)
    }
}

// MARK: - Topics

@Suite struct R3DTopicTests {
    let gb = NewsLocale(language: "en", region: "GB")

    @Test func googleNewsURL() {
        #expect(TopicFeed.url(query: "  heat   pumps ", provider: .googleNews, locale: gb)?.absoluteString
                == "https://news.google.com/rss/search?q=heat%20pumps&hl=en-GB&gl=GB&ceid=GB:en")
        #expect(TopicFeed.url(query: #""climate & energy" site:example.org OR when:7d"#, provider: .googleNews, locale: gb)?.absoluteString
                == "https://news.google.com/rss/search?q=%22climate%20%26%20energy%22%20site%3Aexample.org%20OR%20when%3A7d&hl=en-GB&gl=GB&ceid=GB:en")
        #expect(TopicFeed.url(query: "énergie+solaire", provider: .googleNews, locale: NewsLocale(language: "fr", region: "CH"))?.absoluteString
                == "https://news.google.com/rss/search?q=%C3%A9nergie%2Bsolaire&hl=fr&gl=CH&ceid=CH:fr")
        #expect(TopicFeed.url(query: "   ", provider: .googleNews, locale: gb) == nil)
        #expect(TopicFeed.url(query: "heat pumps", provider: .bingNews, locale: gb)?.absoluteString
                == "https://www.bing.com/news/search?q=heat%20pumps&format=rss&setlang=en&cc=GB")
    }

    @Test func localeFromLanguages() {
        #expect(NewsLocale.resolve(languages: ["fr", "en"], locale: Locale(identifier: "fr_CH")) == NewsLocale(language: "fr", region: "CH"))
        #expect(NewsLocale.resolve(languages: [], locale: Locale(identifier: "en_GB")) == NewsLocale(language: "en", region: "GB"))
    }

    @Test func recognisesTopicsAndAlerts() {
        let alert = "https://www.google.com/alerts/feeds/01234567890123456789/98765432109876543210"
        #expect(TopicFeed.googleAlert("google.com/alerts/feeds/01234567890123456789/98765432109876543210")?.absoluteString == alert)
        #expect(TopicFeed.googleAlert("https://www.google.com/alerts") == nil)
        #expect(FeedURL.normalise(alert)?.kind == .topic)
        let g = TopicFeed.url(query: "x y", provider: .googleNews, locale: gb)!
        #expect(FeedURL.normalise(g.absoluteString)?.kind == .topic && TopicFeed.query(of: g) == "x y")
        #expect(!TopicFeed.isTopic(URL(string: "https://www.bing.com/news/search?q=x")!), "the page, not its RSS")
    }

    @Test func shapesItemsForDedupe() {
        let feed = ParsedFeed(title: "\"heat pumps\" - Google News", link: nil, entries: [
            FeedEntry(guid: "1", title: "Council backs heat pump grants for older homes - The Example Times", link: "https://news.google.com/rss/articles/abc",
                      author: nil, published: nil, text: "Council backs heat pump grants for older homes The Example Times"),
            FeedEntry(guid: "2", title: "Heat pumps explained", link: "https://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3a%2f%2fwww.paper.example.org%2fstory%3fid%3d7&c=1",
                      author: nil, published: nil, text: "Body"),
        ])
        let s = TopicFeed.shape(feed)
        #expect(s.title.isEmpty, "the topic keeps the reader's name")
        #expect(s.entries[0].title == "Council backs heat pump grants for older homes" && s.entries[0].author == "The Example Times" && s.entries[0].text.isEmpty)
        #expect(s.entries[1].link == "https://www.paper.example.org/story?id=7" && s.entries[1].author == "paper.example.org")
        #expect(TopicFeed.shape(ParsedFeed(title: "Google Alert - heat pumps", link: nil, entries: []), keepTitle: true).title == "Alert: heat pumps")
    }
}

// MARK: - Config kinds

@Suite struct R3DConfigKindTests {
    @Test func kindsRoundTripThroughTheFile() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [[feeds]]
            url = "https://social.example/@ada.rss"
            kind = "mastodon"

            [[feeds]]
            url = "https://news.google.com/rss/search?q=heat%20pumps&hl=en-GB&gl=GB&ceid=GB:en"
            title = "heat pumps"
            kind = "topic"

            [[feeds]]
            url = "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv"
            kind = "youtube"

            [[feeds]]
            url = "https://bsky.app/profile/ada.bsky.social/rss"
            kind = "bluesky"
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        let specs = snap.values.feeds
        #expect(specs.map(\.kind) == ["mastodon", "topic", "youtube", "bluesky"])
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        try feeds.syncFile(specs, now: Date(timeIntervalSince1970: 1_780_000_000))
        let list = try feeds.feeds()
        #expect(list.map { OutThereSection.of($0) } == [.mastodon, .topics, .youtube, .bluesky])
        #expect(list.map(\.effectiveKind) == [.post, .topic, .video, .post])
        let toml = FeedTOML.export(list)
        for k in ["mastodon", "topic", "youtube", "bluesky"] { #expect(toml.contains("kind = \"\(k)\"")) }
        let again = try #require(ConfigValidator.evaluate("schema = 1\n" + toml).snapshot)
        #expect(again.values.feeds.map(\.kind) == specs.map(\.kind) && again.values.feeds.map(\.url) == specs.map(\.url))
        #expect(ConfigValidator.evaluate("schema = 1\n[[feeds]]\nurl = \"https://a.example.org/f\"\nkind = \"tiktok\"\n").snapshot == nil)
    }

    @Test func sectionsFromAddresses() {
        func s(_ url: String, kind: FeedURL.Kind = .blog) -> OutThereSection {
            OutThereSection.of(FeedSource(id: 1, url: URL(string: url)!, title: "", kind: kind))
        }
        #expect(s("https://fernwood.example.org/feed") == .feeds)
        #expect(s("https://shows.example.org/garden-hour.xml", kind: .podcast) == .podcasts)
        #expect(OutThereSection.visible.count == 9 && OutThereSection.visible[1] == .podcasts)
        #expect(s("https://social.example/@ada.rss", kind: .post) == .mastodon)
        #expect(s("https://bsky.app/profile/ada.bsky.social/rss", kind: .post) == .bluesky)
        #expect(s("https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv", kind: .video) == .youtube)
        #expect(s("https://news.google.com/rss/search?q=x", kind: .topic) == .topics)
        #expect(s(HackerNews.topStories.absoluteString, kind: .hackernews) == .hackernews)
        #expect(s("https://t.me/s/gardenbulletin", kind: .post) == .telegramChannels)
        #expect(s(NewsletterMail.url(listID: "x").absoluteString, kind: .newsletter) == .newsletters)
    }
}

// MARK: - Settings flows

@MainActor @Suite struct R3DSettingsTests {
    func model(_ http: ScriptedHTTP) throws -> (SettingsHarness, SettingsModel) {
        let h = try SettingsHarness()
        var s = h.services
        s.sourcesHTTP = http
        return (h, SettingsModel(services: s))
    }

    @Test(arguments: [
        "https://reddit.com/r/example/.rss",
        "old.reddit.com/r/example/top/.rss?t=week",
        "https://WWW.REDDIT.COM./r/example/",
    ])
    func redditAddressIsRefusedWithOneLine(_ address: String) async throws {
        let http = ScriptedHTTP()
        let (_, m) = try model(http)
        m.openSection(.feeds)
        m.feedDraft = address
        m.feedConsentTicked = true
        let message = "Reddit no longer allows apps to read its feeds."
        #expect(m.feedMissing == message)
        #expect(m.feedCandidate == nil)
        #expect(m.feedDisclosure == nil)
        await m.findFeed()
        m.addFeedAnyway()
        #expect(m.outThere.problem == message)
        #expect(http.requests.isEmpty && m.feeds.isEmpty && m.allowedHosts.isEmpty)
    }

    @Test func importedRedditAddressesAreSkipped() throws {
        let (h, m) = try model(ScriptedHTTP())
        let reddit = "https://www.reddit.com/r/example/top/.rss?t=week"
        let other = "https://notreddit.com/feed"
        let preview = OPML.preview([
            .init(title: "Retired", url: reddit, label: ""),
            .init(title: "Other", url: other, label: ""),
        ], existing: [])
        #expect(preview.additions.map(\.url.absoluteString) == [other])
        #expect(preview.invalid.map(\.reason) == ["Reddit no longer allows apps to read its feeds."])
        let feeds = FeedStore(h.store.db)
        let result = try feeds.syncFile([FeedSpec(url: reddit), FeedSpec(url: other)], now: h.now)
        #expect(result.added == 1)
        m.reload()
        #expect(m.pendingHosts == ["notreddit.com"])
    }

    @Test func websiteAutodiscoveryAfterConsent() async throws {
        let http = ScriptedHTTP()
        http.byURL["https://writer.example.org"] = .json(R3DDiscoveryTests.page)
        let (_, m) = try model(http)
        m.openSection(.feeds)
        m.feedDraft = "writer.example.org"
        await m.findFeed()
        #expect(http.requests.isEmpty, "nothing is fetched before the host is agreed")
        m.feedConsentTicked = true
        await m.findFeed()
        guard case .choose(let found) = m.outThere.lookup else { Issue.record("expected a choice"); return }
        #expect(found.count == 4 && m.allowedHosts == ["writer.example.org"])
        m.pickDiscovered(found[0])
        #expect(m.feeds.map(\.url.absoluteString) == ["https://writer.example.org/atom.xml"] && m.feeds[0].title == "Writer & Co")
        // A feed on another host needs its own OK.
        m.feedDraft = "writer.example.org"
        await m.findFeed()
        guard case .choose(let again) = m.outThere.lookup else { Issue.record("expected a choice"); return }
        m.pickDiscovered(again[1])
        #expect(m.feeds.count == 1 && m.disclosure(for: "feeds.example.net") != nil)
        m.outThere.discoveredTicked = true
        m.addDiscovered()
        #expect(m.feeds.count == 2 && m.allowedHosts.contains("feeds.example.net"))
    }

    @Test func aFeedAddressIsAddedWithItsTitle() async throws {
        let http = ScriptedHTTP()
        http.byHost["plain.example.org"] = .json("<rss><channel><title>Plain Writing</title><item><title>a</title><guid>1</guid></item></channel></rss>")
        let (_, m) = try model(http)
        m.feedDraft = "http://plain.example.org/rss"
        m.feedConsentTicked = true
        await m.findFeed()
        #expect(m.feeds.first?.url.absoluteString == "https://plain.example.org/rss" && m.feeds.first?.title == "Plain Writing")
        m.feedDraft = "https://gone.example.org/"
        m.feedConsentTicked = true
        await m.findFeed()
        guard case .failed = m.outThere.lookup else { Issue.record("expected a failure"); return }
        m.addFeedAnyway()
        #expect(m.feeds.count == 2)
    }

    @Test func youTubeHandleIsResolvedAfterConsent() async throws {
        let http = ScriptedHTTP()
        http.byURL["https://www.youtube.com/@gardenchannel"] = .json(#"<meta property="og:title" content="Garden Channel"><link rel="canonical" href="https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv">"#)
        let (_, m) = try model(http)
        m.outThere.profileDraft = "@gardenchannel"
        #expect(m.profileHost(.youtube) == "www.youtube.com" && m.disclosure(for: "www.youtube.com") != nil)
        await m.addProfile(.youtube)
        #expect(http.requests.isEmpty && m.feeds.isEmpty)
        m.outThere.profileTicked = true
        await m.addProfile(.youtube)
        #expect(m.feeds.first?.url == YouTubeAddress.feed(channelID: "UCabcdefghijklmnopqrstuv") && m.feeds.first?.title == "Garden Channel")
        #expect(http.headers.first?["Cookie"] == "SOCS=CAI")
        #expect(m.feeds(in: .youtube).count == 1 && m.cardStatus(.youtube).count == 1)
    }

    @Test func importWhoYouFollowWithBatchConsent() async throws {
        let http = ScriptedHTTP()
        http.byURL["https://social.example/api/v1/accounts/lookup?acct=ada"] = .json(#"{"id":"42","following_count":3}"#)
        http.byURL["https://social.example/api/v1/accounts/42/following?limit=80"] = .json(R3DSocialTests.accounts(1...3))
        let (h, m) = try model(http)
        try FeedStore(h.store.db).add(URL(string: "https://remote1.example/@user1.rss")!, kind: .post, title: "User 1", now: h.now)
        m.reload()
        m.openSection(.mastodon)
        m.social.mastodonDraft = "@ada@social.example"
        #expect(m.social.mastodonDisclosure?.contains("social.example") == true)
        await m.publicMastodon()
        var i = try #require(m.outThere.pendingImport)
        #expect(i.candidates.count == 2 && i.already == ["User 1"] && i.chosen.isEmpty, "a following list starts with nothing picked")
        m.updateImport { $0.setAll(true) }
        i = try #require(m.outThere.pendingImport)
        #expect(i.newHosts(allowed: m.allowedHosts) == ["remote0.example", "remote2.example"])
        m.updateImport { $0.hostsTicked = ["remote2.example"] }
        m.confirmImport()
        #expect(m.feeds.count == 3 && m.allowedHosts == ["remote2.example"])
        #expect(m.pendingHosts == ["remote0.example", "remote1.example"])
        m.outThere.waitingTicked = ["remote0.example"]
        m.allowWaiting()
        #expect(m.pendingHosts == ["remote1.example"] && m.cardStatus(.mastodon).tone == .waiting)
    }

    @Test func csvDropAndTopics() throws {
        let (_, m) = try model(ScriptedHTTP())
        m.previewCSV(Data("Channel Id,Channel Url,Channel Title\nUCabcdefghijklmnopqrstuv,x,Garden\n".utf8), name: "subscriptions.csv")
        #expect(m.outThere.section == .youtube && m.outThere.pendingImport?.chosen.count == 1, "a file is picked in full")
        m.confirmImport()
        #expect(m.feeds.count == 1 && m.pendingHosts == ["www.youtube.com"])

        m.openSection(.topics)
        m.outThere.topicDraft = "heat pumps"
        m.followTopic()
        #expect(m.feeds.count == 1, "the query goes to Google only after the OK")
        m.outThere.topicTicked = true
        m.followTopic()
        let topic = try #require(m.feeds(in: .topics).first)
        #expect(topic.title == "heat pumps" && topic.effectiveKind == .topic && topic.mode == .digest)
        #expect(m.allowedHosts.contains("news.google.com"))
        #expect(FeedStore.disclosure(host: "news.google.com").contains("Google"))

        m.outThere.alertDraft = "https://www.google.com/alerts/feeds/01234567890123456789/98765432109876543210"
        m.outThere.alertTicked = true
        m.addAlert()
        #expect(m.feeds(in: .topics).count == 2)

        m.openSection(.hackernews)
        m.outThere.profileTicked = true
        m.followHackerNews()
        #expect(m.followsHackerNews && m.cardStatus(.hackernews).text == "All reading")
    }
}
