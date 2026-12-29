// Podcast player, slice 1: migration "podcast-1" keeps everything stored before it, and the positions, speeds and
// chapters it adds. Synthetic data only.

import CounterphaseCore
import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

private let now = Date(timeIntervalSince1970: 1_796_137_200)

@Suite struct PodcastStoreTests {
    @Test func migrationIsAdditiveAndKeepsEarlierRows() throws {
        var config = Configuration()
        config.foreignKeysEnabled = true
        let q = try DatabaseQueue(configuration: config)
        let migrator = CounterphaseSchema.migrator
        let ids = migrator.migrations
        let at = try #require(ids.firstIndex(of: "podcast-1"))
        try migrator.migrate(q, upTo: ids[at - 1])
        try q.write { db in
            try db.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (1, 'https://pod.example.org/feed', 'Slow Coffee Radio', 'podcast', 1)")
            try db.execute(sql: """
                INSERT INTO feed_item(id, feed_id, guid, title, published, text, fetched, duration)
                VALUES (7, 1, 'ep-41', 'The patient pour', 1, 'Notes', 1, 2880)
                """)
            try db.execute(sql: "INSERT INTO saved_item(ref, kind, title, saved, feed_id, feed_item_id) VALUES ('feed:1:7', 'podcast', 'The patient pour', 1, 1, 7)")
        }
        try migrator.migrate(q)
        let (title, duration, episode, saved, speed, tables) = try q.read { db in
            (try String.fetchOne(db, sql: "SELECT title FROM feed_item WHERE id = 7"),
             try Int.fetchOne(db, sql: "SELECT duration FROM feed_item WHERE id = 7"),
             try String.fetchOne(db, sql: "SELECT episode FROM feed_item WHERE id = 7"),
             try String.fetchOne(db, sql: "SELECT title FROM saved_item WHERE ref = 'feed:1:7'"),
             try Double.fetchOne(db, sql: "SELECT speed FROM feed WHERE id = 1"),
             try db.tableExists("episode_progress") && db.tableExists("episode_text"))
        }
        #expect(title == "The patient pour")
        #expect(duration == 2880)
        #expect(episode == nil)
        #expect(saved == "The patient pour")
        #expect(speed == nil)
        #expect(tables)
    }

    @Test func positionsAreKeptPerEpisodeAndMerged() throws {
        let store = try CounterphaseStore.inMemory()
        let episode = EpisodeMedia(audio: "https://media.example.org/41.mp3", type: "audio/mpeg")
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:1:7", position: 978, duration: 2880, played: now, feedID: 1,
                                                      title: "The patient pour", show: "Slow Coffee Radio", episode: episode))
        // A later save without the length or the titles keeps them.
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:1:7", position: 1000, played: now.addingTimeInterval(60)))
        let p = try #require(try store.episodeProgress(ref: "feed:1:7"))
        #expect(p.position == 1000)
        #expect(p.duration == 2880)
        #expect(p.title == "The patient pour")
        #expect(p.episode == episode)
        #expect(p.isStarted)
        #expect(p.remaining == 1880)
        #expect(try store.episodeProgress(refs: ["feed:1:7", "feed:1:8"]).keys.sorted() == ["feed:1:7"])
        #expect(try store.lastUnfinishedEpisode(now: now.addingTimeInterval(86_400))?.ref == "feed:1:7")
        #expect(try store.lastUnfinishedEpisode(now: now.addingTimeInterval(8 * 86_400)) == nil, "only the last 7 days")
        var done = p
        done.finished = now
        try store.saveEpisodeProgress(done)
        #expect(try store.lastUnfinishedEpisode(now: now) == nil)
        #expect(try store.episodeProgress(ref: "feed:1:7")?.fraction == 1)
    }

    @Test func positionsGoAfterNinetyDaysUnlessSaved() throws {
        let store = try CounterphaseStore.inMemory()
        let old = now.addingTimeInterval(-91 * 86_400)
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:1:1", position: 5, played: old))
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:1:2", position: 5, played: old))
        try store.saveEpisodeProgress(EpisodeProgress(ref: "feed:1:3", position: 5, played: now))
        try store.saveForLater(SavedItem(ref: "feed:1:2", kind: .podcast, title: "Kept", saved: old), now: old)
        try store.pruneEpisodeProgress(now: now)
        #expect(try store.episodeProgress(ref: "feed:1:1") == nil)
        #expect(try store.episodeProgress(ref: "feed:1:2") != nil)
        #expect(try store.episodeProgress(ref: "feed:1:3") != nil)
    }

    @Test func speedPerShow() throws {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { try $0.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (3, 'https://p.example.org/f', 'S', 'podcast', 1)") }
        #expect(try store.showSpeed(feedID: 3) == nil)
        try store.setShowSpeed(feedID: 3, 1.2)
        #expect(try store.showSpeed(feedID: 3) == 1.2)
        try store.setShowSpeed(feedID: 3, nil)
        #expect(try store.showSpeed(feedID: 3) == nil)
    }

    @Test func chaptersAreStoredWithTheirSourceAndCapped() throws {
        let store = try CounterphaseStore.inMemory()
        let c = [EpisodeChapter(start: 0, title: "Hello"), EpisodeChapter(start: 60, title: "Next")]
        try store.setEpisodeChapters(ref: "feed:1:7", c, source: .podlove, now: now)
        let t = try #require(try store.episodeText(ref: "feed:1:7"))
        #expect(t.chapters == c)
        #expect(t.source == .podlove)
        let huge = (0..<200).map { EpisodeChapter(start: Double($0), title: String(repeating: "x", count: 20_000)) }
        try store.setEpisodeChapters(ref: "feed:1:8", huge, source: .podcastJSON, now: now)
        let capped = try #require(try store.episodeText(ref: "feed:1:8"))
        #expect(!capped.chapters.isEmpty && capped.chapters.count < 200)
        try store.setEpisodeChapters(ref: "feed:1:9", [], source: nil, now: now)
        #expect(try store.episodeText(ref: "feed:1:9")?.chapters == [])
    }

    @Test func savedEpisodesKeepTheirAudio() throws {
        let store = try CounterphaseStore.inMemory()
        let episode = EpisodeMedia(audio: "https://media.example.org/41.mp3", chapters: "https://example.org/c.json")
        try store.saveForLater(SavedItem(ref: "feed:1:7", kind: .podcast, title: "The patient pour", saved: now, episode: episode), now: now)
        #expect(try store.savedItem(ref: "feed:1:7")?.episode == episode)
    }
}
