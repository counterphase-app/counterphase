import CounterphaseCore
import Foundation
import GRDB

enum RetireRedditFeeds {
    static func migrate(_ db: Database) throws {
        for row in try Row.fetchAll(db, sql: "SELECT id, url FROM feed") {
            let address: String = row["url"]
            guard RetiredFeed.at(address) == .reddit else { continue }
            try retire(row["id"], in: db)
        }
        if let value = try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = 'feeds.hosts'"),
           let hosts = try? JSONDecoder().decode([String].self, from: Data(value.utf8)) {
            let remaining = hosts.filter { RetiredFeed.matching($0) != .reddit }
            if remaining != hosts {
                let json = String(decoding: try JSONEncoder().encode(remaining), as: UTF8.self)
                try db.execute(sql: "UPDATE setting SET value = ? WHERE key = 'feeds.hosts'", arguments: [json])
            }
        }
    }

    private static func retire(_ feedID: Int64, in db: Database) throws {
        // Reading list snapshots and highlights share a key made from both IDs. Keep the rows and their IDs for
        // protected content. Its parent becomes a local archive, hidden from the subscriptions and refresh paths.
        let removed = try Int64.fetchAll(db, sql: """
            DELETE FROM feed_item AS i WHERE i.feed_id = ? AND i.saved = 0
              AND NOT EXISTS (SELECT 1 FROM highlight WHERE mid = 'feed:' || i.feed_id || ':' || i.id)
              AND NOT EXISTS (
                SELECT 1 FROM saved_item
                WHERE ref = 'feed:' || i.feed_id || ':' || i.id AND status IN ('saved', 'done')
              )
            RETURNING id
            """, arguments: [feedID])
        for itemID in removed {
            try db.execute(sql: "DELETE FROM feed_signal WHERE origin = 'feed' AND item_id = ?", arguments: [itemID])
        }
        // Old Reading list snapshots can outlive their source. Drop links to absent records but keep the snapshot.
        try db.execute(sql: """
            UPDATE saved_item SET feed_id = NULL, feed_item_id = NULL WHERE feed_id = ?
              AND NOT EXISTS (
                SELECT 1 FROM feed_item WHERE feed_id = saved_item.feed_id AND id = saved_item.feed_item_id
              );
            DELETE FROM connection_state WHERE feed_id = ?;
            DELETE FROM feed WHERE id = ? AND NOT EXISTS (SELECT 1 FROM feed_item WHERE feed_id = feed.id);
            """, arguments: [feedID, feedID, feedID])
        // An item saved as Markdown used to stay in Feeds. Give it a Reading list entry if it has none.
        try db.execute(sql: """
            INSERT INTO saved_item(ref, kind, title, source, url, feed_id, feed_item_id, image, text, published, saved, gist)
            SELECT 'feed:' || f.id || ':' || i.id,
                   CASE f.kind WHEN 'post' THEN 'post' WHEN 'video' THEN 'video' WHEN 'podcast' THEN 'podcast' ELSE 'article' END,
                   i.title, COALESCE(NULLIF(f.title, ''), i.author, 'Reddit'), i.link, f.id, i.id, i.image,
                   substr(i.text, 1, ?), i.published, i.fetched, COALESCE(i.gist, '')
            FROM feed_item i JOIN feed f ON i.feed_id = f.id WHERE f.id = ? AND i.saved = 1
            ON CONFLICT(ref) DO NOTHING;
            UPDATE feed SET url = 'retired-feed:' || id, origin = 'retired', muted = 1, file_spec = NULL,
                            fetched = NULL, error = NULL, etag = NULL, last_modified = NULL, site = NULL
            WHERE id = ?;
            """, arguments: [ReadingListCopy.maxSnapshotText, feedID, feedID])
    }
}
