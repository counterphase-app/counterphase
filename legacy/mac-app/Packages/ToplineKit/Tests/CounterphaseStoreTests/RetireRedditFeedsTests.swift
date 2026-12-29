import CounterphaseStore
import GRDB
import Testing

@Suite struct RetireRedditFeedsTests {
    @Test func migrationRemovesSubscriptionsAndKeepsSavedAndHighlightedItems() throws {
        let db = try DatabaseQueue()
        let migrator = CounterphaseSchema.migrator
        try migrator.migrate(db, upTo: "feed-item-payload-1")
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO feed(id, url, title, kind, added, origin, error) VALUES
                  (1, 'https://www.reddit.com/r/example/top/.rss?t=week', 'Example Club', 'post', 100, 'file', 'Old failure'),
                  (2, 'https://reddit.com/r/another/.rss', 'Another Club', 'blog', 100, 'ui', NULL),
                  (3, 'https://notreddit.com/feed', 'Independent', 'blog', 100, 'ui', NULL);
                INSERT INTO feed_item(id, feed_id, guid, title, text, published, fetched, saved) VALUES
                  (11, 1, 'a', 'Saved as Markdown', 'Saved text', 100, 101, 1),
                  (12, 1, 'b', 'Highlighted', 'Highlighted text', 100, 101, 0),
                  (13, 1, 'c', 'In the Reading list', 'Reading list text', 100, 101, 0),
                  (14, 1, 'd', 'Discarded', 'Discarded text', 100, 101, 0),
                  (21, 2, 'e', 'Unread', 'Unread text', 100, 101, 0),
                  (31, 3, 'f', 'Independent', 'Independent text', 100, 101, 0);
                INSERT INTO highlight(mid, start, length, text, created) VALUES ('feed:1:12', 0, 11, 'Highlighted', 101);
                INSERT INTO saved_item(ref, kind, feed_id, feed_item_id, text, saved, status) VALUES
                  ('feed:1:13', 'post', 1, 13, 'Saved snapshot', 101, 'saved'),
                  ('feed:1:14', 'post', 1, 14, 'Dismissed snapshot', 101, 'dismissed');
                INSERT INTO connection_state(feed_id, failures) VALUES (1, 2), (2, 3);
                INSERT INTO feed_signal(ts, item_id, kind, origin) VALUES (100, 14, 'opened', 'feed'), (100, 14, 'opened', 'mail');
                INSERT INTO setting(key, value) VALUES ('feeds.hosts', '["www.reddit.com","reddit.com","notreddit.com"]');
                """)
        }

        try migrator.migrate(db)
        try migrator.migrate(db)

        try db.read { db throws in
            #expect(try String.fetchAll(db, sql: "SELECT url FROM feed ORDER BY id") == ["retired-feed:1", "https://notreddit.com/feed"])
            #expect(try Int64.fetchAll(db, sql: "SELECT id FROM feed_item ORDER BY id") == [11, 12, 13, 31])
            #expect(try String.fetchOne(db, sql: "SELECT text FROM saved_item WHERE ref = 'feed:1:11'") == "Saved text")
            #expect(try String.fetchOne(db, sql: "SELECT text FROM saved_item WHERE ref = 'feed:1:13'") == "Saved snapshot")
            #expect(try String.fetchOne(db, sql: """
                SELECT text FROM saved_item WHERE ref = 'feed:1:14' AND feed_id IS NULL AND feed_item_id IS NULL
                """) == "Dismissed snapshot")
            #expect(try String.fetchOne(db, sql: "SELECT text FROM feed_item WHERE id = 12") == "Highlighted text")
            #expect(try String.fetchOne(db, sql: "SELECT text FROM highlight WHERE mid = 'feed:1:12'") == "Highlighted")
            #expect(try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM connection_state") == 0)
            #expect(try String.fetchAll(db, sql: "SELECT origin FROM feed_signal") == ["mail"])
            #expect(try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = 'feeds.hosts'") == #"["notreddit.com"]"#)
            #expect(try Row.fetchAll(db, sql: "PRAGMA foreign_key_check").isEmpty)
        }
    }
}
