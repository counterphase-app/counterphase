// Model-ranked feeds (3 December 2026): migration "feeds-relevance-1" adds the score columns and the signal table,
// after the migrations before it.

import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct FeedRelevanceMigrationTests {
    @Test func migrationAddsScoresAndSignals() throws {
        let store = try CounterphaseStore.inMemory()
        let applied = try store.db.read { try CounterphaseSchema.migrator.appliedIdentifiers($0) }
        #expect(applied.contains("feeds-relevance-1"))
        let items = try store.db.read { try $0.columns(in: "feed_item").map(\.name) }
        for c in ["relevance", "relevance_why", "relevance_topic", "relevance_model", "relevance_at"] { #expect(items.contains(c), "missing \(c)") }
        let signals = try store.db.read { try $0.columns(in: "feed_signal").map(\.name) }
        #expect(Set(signals) == ["id", "ts", "item_id", "source", "topics", "kind", "origin", "title"],
                "origin since feed-signal-origin-1, title since feeds-within-1")
        for c in ["within_fit", "within_why", "within_model", "within_at"] { #expect(items.contains(c), "missing \(c)") }
        let order = CounterphaseSchema.migrator.migrations
        #expect((order.firstIndex(of: "feeds-relevance-1") ?? -1) > (order.firstIndex(of: "reading-list-1") ?? Int.max))
    }

    /// Newsletters in Mail teach Feeds (4 December 2026): every existing signal is a feed signal.
    @Test func originDefaultsToFeed() throws {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { try $0.execute(sql: "INSERT INTO feed_signal(ts, item_id, source, topics, kind) VALUES (1, 2, 'Northwind Notes', '[]', 'read')") }
        #expect(try store.db.read { try String.fetchOne($0, sql: "SELECT origin FROM feed_signal") } == "feed")
        let order = CounterphaseSchema.migrator.migrations
        #expect((order.firstIndex(of: "feed-signal-origin-1") ?? -1) > (order.firstIndex(of: "feeds-relevance-1") ?? Int.max))
    }
}
