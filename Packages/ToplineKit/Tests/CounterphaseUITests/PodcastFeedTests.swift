// Podcast player, slice 1: a podcast feed's enclosures, `podcast:chapters`, `podcast:transcript` and Podlove chapters
// are kept with the episode, copied into a saved item, and filled in on refresh for episodes stored before.
// Synthetic feeds only (invented shows, example.org addresses); no network.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

enum PodcastFixtures {
    static let rss = """
        <?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0"
             xmlns:psc="http://podlove.org/simple-chapters" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <title>Slow Coffee Radio</title>
            <link>https://slowcoffee.example.org</link>
            <itunes:author>Slow Coffee</itunes:author>
            <item>
              <title>The patient pour</title>
              <guid>ep-41</guid>
              <pubDate>Thu, 03 Dec 2026 07:00:00 GMT</pubDate>
              <description>Two roasters test three pour speeds.</description>
              <enclosure url="http://media.example.org/scr/ep41.mp3?src=feed&amp;x=1" length="46080000" type="audio/mpeg"/>
              <itunes:duration>48:00</itunes:duration>
              <itunes:image href="https://img.example.org/ep41.jpg"/>
              <podcast:chapters url="https://slowcoffee.example.org/ep41/chapters.json" type="application/json+chapters"/>
              <podcast:transcript url="https://slowcoffee.example.org/ep41/transcript.vtt" type="text/vtt" language="en"/>
              <podcast:transcript url="https://slowcoffee.example.org/ep41/transcript.html" type="text/html"/>
            </item>
            <item>
              <title>Reading a ridge line</title>
              <guid>ep-40</guid>
              <pubDate>Thu, 26 Nov 2026 07:00:00 GMT</pubDate>
              <description><![CDATA[<p>00:00 Hello</p><p>04:20 Maps</p>]]></description>
              <media:content url="https://media.example.org/scr/ep40.m4a" type="audio/x-m4a" fileSize="1000" duration="3900"/>
              <psc:chapters version="1.2">
                <psc:chapter start="00:00:00.000" title="Hello"/>
                <psc:chapter start="00:04:20" title="Maps &amp; ridges" href="https://slowcoffee.example.org/maps" image="https://img.example.org/c.jpg"/>
                <psc:chapter start="bad" title="Ignored"/>
              </psc:chapters>
            </item>
            <item>
              <title>A trailer</title>
              <guid>ep-0</guid>
              <description>Video only.</description>
              <enclosure url="https://media.example.org/scr/trailer.mp4" length="10" type="video/mp4"/>
            </item>
          </channel>
        </rss>
        """

    static let json = """
        {"version": "https://jsonfeed.org/version/1.1", "title": "Six Strings Weekly", "items": [
          {"id": "s1", "title": "Open tunings", "content_text": "Why open tunings feel like home.",
           "attachments": [{"url": "https://media.example.org/ssw/1.mp3", "mime_type": "audio/mpeg", "size_in_bytes": 2048,
                            "duration_in_seconds": 1500}]}
        ]}
        """
}

@MainActor @Suite struct PodcastFeedTests {
    @Test func rssEnclosuresChaptersAndTranscriptsAreKept() throws {
        let feed = try FeedParser.parse(Data(PodcastFixtures.rss.utf8))
        #expect(feed.isPodcast)
        let ep41 = try #require(feed.entries.first { $0.guid == "ep-41" })
        let e = try #require(ep41.episode)
        #expect(e.audio == "http://media.example.org/scr/ep41.mp3?src=feed&x=1")
        #expect(e.type == "audio/mpeg")
        #expect(e.length == 46_080_000)
        #expect(e.chapters == "https://slowcoffee.example.org/ep41/chapters.json")
        #expect(e.transcripts.map(\.type) == ["text/vtt", "text/html"])
        #expect(e.transcripts.first?.language == "en")
        #expect(e.playURL?.scheme == "https")
        #expect(ep41.duration == 2880)
        #expect(ep41.image == "https://img.example.org/ep41.jpg")

        let ep40 = try #require(feed.entries.first { $0.guid == "ep-40" }?.episode)
        #expect(ep40.audio == "https://media.example.org/scr/ep40.m4a")
        #expect(ep40.length == 1000)
        #expect(ep40.psc.map(\.title) == ["Hello", "Maps & ridges"])
        #expect(ep40.psc.map(\.start) == [0, 260])
        #expect(ep40.psc[1].url == "https://slowcoffee.example.org/maps")
        #expect(feed.entries.first { $0.guid == "ep-40" }?.duration == 3900)

        #expect(feed.entries.first { $0.guid == "ep-0" }?.episode == nil, "video enclosures are not played in 0.1.1")
    }

    @Test func jsonFeedAttachments() throws {
        let feed = try FeedParser.parse(Data(PodcastFixtures.json.utf8))
        #expect(feed.isPodcast)
        let e = try #require(feed.entries.first?.episode)
        #expect(e.audio == "https://media.example.org/ssw/1.mp3")
        #expect(e.length == 2048)
        #expect(feed.entries.first?.duration == 1500)
    }

    @Test func recordKeepsTheEpisodeAndSavingCopiesIt() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://slowcoffee.example.org/feed")!, kind: .blog, now: now)
        try feeds.record(try FeedParser.parse(Data(PodcastFixtures.rss.utf8)), feedID: id, now: now)
        let items = try feeds.items()
        let ep = try #require(items.first { $0.title == "The patient pour" })
        #expect(ep.kind == .podcast)
        #expect(ep.episode?.chapters == "https://slowcoffee.example.org/ep41/chapters.json")
        let saved = SavedDraft.feed(ep)
        #expect(saved.kind == .podcast)
        #expect(saved.episode == ep.episode)
        try store.saveForLater(saved, now: now)
        #expect(try store.savedItem(ref: saved.ref)?.episode == ep.episode)
    }

    @Test func refreshFillsInEpisodesStoredBefore() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://slowcoffee.example.org/feed")!, kind: .podcast, now: now)
        // As 0.1.0 stored it: no audio address, already saved to Listen later.
        try store.db.write { db in
            try db.execute(sql: """
                INSERT INTO feed_item(id, feed_id, guid, title, published, text, fetched) VALUES (50, ?, 'ep-41', 'The patient pour', ?, '', ?)
                """, arguments: [id, Int64(now.timeIntervalSince1970) - 3600, Int64(now.timeIntervalSince1970) - 3600])
        }
        try store.saveForLater(SavedItem(ref: "feed:\(id):50", kind: .podcast, title: "The patient pour", feedID: id, feedItemID: 50, saved: now),
                               now: now)
        #expect(try store.savedItem(ref: "feed:\(id):50")?.episode == nil)
        try feeds.record(try FeedParser.parse(Data(PodcastFixtures.rss.utf8)), feedID: id, now: now)
        #expect(try feeds.items().first { $0.id == 50 }?.episode?.type == "audio/mpeg")
        #expect(try store.savedItem(ref: "feed:\(id):50")?.episode?.length == 46_080_000)
    }
}
