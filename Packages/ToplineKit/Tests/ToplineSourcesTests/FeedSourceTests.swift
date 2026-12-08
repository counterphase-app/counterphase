import Foundation
import Testing
import ToplineCore
@testable import ToplineSources

@Suite struct FeedSourceTests {
    private static let now = Date(timeIntervalSince1970: 1_795_600_000)
    private static let goodURL = URL(string: "https://example.com/feed.xml")!
    private static let brokenURL = URL(string: "https://example.net/broken.xml")!
    private static let youtubeURL = URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=synthetic")!

    private static let rss = """
    <?xml version="1.0"?>
    <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
    <item><guid isPermaLink="false">notice-1</guid><title>Workshop notice</title><link>/workshop</link>
    <description>Short fallback</description>
    <content:encoded><![CDATA[<p>Five &amp; six</p><p>Seats&nbsp;available &#x1F680;</p>
    <style>
    .decorative-css { color: black; }
    </style>]]></content:encoded>
    <pubDate>Mon, 23 Nov 2026 11:30:00 +0100</pubDate>
    </item>
    <item><guid>notice-1</guid><title>Duplicate</title><pubDate>Sun, 22 Nov 2026 12:00:00 GMT</pubDate></item>
    </channel></rss>
    """

    @Test func atomAlternateAndLinkFallbackPreserveMixedText() throws {
        let xml = """
        <feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://example.com/news/">
        <entry xml:base="workshops/">
          <link rel="self" href="entry.xml"/><link href="tomorrow"/>
          <title>Tomorrow</title><author><name>Synthetic Author</name><email>author@example.com</email></author>
          <updated>2026-11-24T13:30:00.125Z</updated>
          <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>A <b>hands-on</b> workshop.</p><p>Bring a pen.</p></div></content>
        </entry>
        </feed>
        """
        let items = try FeedParser.items(in: Data(xml.utf8), baseURL: Self.goodURL, source: "test",
                                         isYouTube: false, fetchedAt: Self.now)
        let item = try #require(items.first)
        #expect(item.externalID.hasSuffix(":https://example.com/news/workshops/tomorrow"))
        #expect(item.author == Person(name: "Synthetic Author"))
        #expect(item.body == "A hands-on workshop.\nBring a pen.")
        let expected = try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse("2026-11-24T13:30:00.125Z")
        #expect(item.timestamp == expected)
    }

    @Test func datesRecordTheirProvenance() throws {
        // P3-N: publication date first, then the first valid Atom `updated`, else unknown. The fetch
        // time still orders the row but never dates it.
        let xml = """
        <feed xmlns="http://www.w3.org/2005/Atom">
        <entry><id>published</id><title>Published</title><published>2026-11-20T08:00:00Z</published>
          <updated>2026-11-24T08:00:00Z</updated></entry>
        <entry><id>updated</id><title>Updated only</title><updated>2026-11-21T08:00:00Z</updated>
          <updated>2026-11-25T08:00:00Z</updated></entry>
        <entry><id>undated</id><title>No date</title></entry>
        </feed>
        """
        let items = try FeedParser.items(in: Data(xml.utf8), baseURL: Self.goodURL, source: "test",
                                         isYouTube: false, fetchedAt: Self.now)
        let byTitle = Dictionary(uniqueKeysWithValues: items.map { ($0.title, $0) })
        #expect(byTitle["Published"]?.dateProvenance == .published)
        #expect(byTitle["Published"]?.noveltyDate?.ISO8601Format() == "2026-11-20T08:00:00Z")
        #expect(byTitle["Updated only"]?.dateProvenance == .updated)
        #expect(byTitle["Updated only"]?.noveltyDate?.ISO8601Format() == "2026-11-21T08:00:00Z")
        #expect(byTitle["No date"]?.dateProvenance == .unknown)
        #expect(byTitle["No date"]?.noveltyDate == nil)
        #expect(byTitle["No date"]?.dayDate == nil)
        #expect(byTitle["No date"]?.timestamp == Self.now)
    }

    @Test func rssOneUsesDublinCoreAndRdfItems() throws {
        let xml = """
        <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"
                 xmlns:dc="http://purl.org/dc/elements/1.1/">
          <channel rdf:about="https://example.com/feed"><title>Channel title</title></channel>
          <item rdf:about="https://example.com/post"><link>https://example.com/post</link><title>One story</title>
          <dc:creator>Synthetic Author</dc:creator><dc:date>2026-11-23T09:00:00Z</dc:date>
          <description>A story about trains.</description></item>
        </rdf:RDF>
        """
        let items = try FeedParser.items(in: Data(xml.utf8), baseURL: Self.goodURL, source: "test",
                                         isYouTube: false, fetchedAt: Self.now)
        let item = try #require(items.first)
        #expect(items.count == 1)
        #expect(item.externalID.hasSuffix(":https://example.com/post"))
        #expect(item.title == "One story")
        #expect(item.author?.name == "Synthetic Author")
        #expect(item.timestamp.ISO8601Format() == "2026-11-23T09:00:00Z")
    }

    @Test(arguments: ["<rss><channel><item>", "<html><body>Not a feed</body></html>", ""])
    func malformedFeedsAreRejected(xml: String) {
        #expect(throws: SourceError.self) {
            try FeedParser.items(in: Data(xml.utf8), baseURL: Self.goodURL, source: "test",
                                 isYouTube: false, fetchedAt: Self.now)
        }
    }

    @Test func sameEntryIDInTwoFeedsDoesNotCollide() {
        let a = FeedParser.externalID(feed: URL(string: "https://a.example/feed.xml")!, entryID: "1")
        let b = FeedParser.externalID(feed: URL(string: "https://b.example/feed.xml")!, entryID: "1")
        #expect(a != b)
        #expect(a == FeedParser.externalID(feed: URL(string: "https://a.example/feed.xml")!, entryID: "1"))
    }
}
