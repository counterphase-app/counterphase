// The Reading list's table on an in-memory store: the migration, save and de-duplicate, done and dismissed with Undo,
// the badge count, the tidy's columns, and a saved mail keeping its body after it leaves the inbox. Synthetic data only.

import CounterphaseCore
import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct ReadingListStoreTests {
    let now = Date(timeIntervalSince1970: 1_796_000_000)

    func article(_ n: Int, kind: SavedKind = .article, mailID: Int64? = nil) -> SavedItem {
        SavedItem(ref: mailID.map { "<m\($0)@example.test>" } ?? "feed:1:\(n)", kind: kind, title: "Story \(n)", source: "Example Weekly",
                  url: URL(string: "https://example.test/\(n)"), mailID: mailID, feedID: mailID == nil ? 1 : nil,
                  feedItemID: mailID == nil ? Int64(n) : nil, text: "Some words for story \(n).", saved: now, gist: "A gist \(n)", minutes: 4)
    }

    @Test func migrationAddsTheTable() throws {
        let store = try CounterphaseStore.inMemory()
        let applied = try store.db.read { try CounterphaseSchema.migrator.appliedIdentifiers($0) }
        #expect(applied.contains("reading-list-1"))
        let columns = try store.db.read { try $0.columns(in: "saved_item").map(\.name) }
        for c in ["ref", "kind", "title", "source", "url", "mail_id", "feed_id", "feed_item_id", "text", "saved", "opened", "gist",
                  "minutes", "priority", "tier", "tier_why", "let_go", "status", "status_at"] {
            #expect(columns.contains(c), "missing \(c)")
        }
        // Appended after the migrations that were there before it (later ones may follow).
        let order = CounterphaseSchema.migrator.migrations
        #expect((order.firstIndex(of: "reading-list-1") ?? -1) > (order.firstIndex(of: "share-1") ?? Int.max))
    }

    @Test func legacyMailReadingStateKeepsItsAccountAndAmbiguousHighlightsStayInTheLibrary() throws {
        let db = try DatabaseQueue()
        let migrator = CounterphaseSchema.migrator
        try migrator.migrate(db, upTo: "message-conversation-root-1")
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO message(id, mid, account, ts) VALUES
                  (1, 'same@example.test', 'first', 100), (2, 'same@example.test', 'second', 100),
                  (3, 'unknown@example.test', 'first', 100), (4, 'unknown@example.test', 'second', 100);
                INSERT INTO saved_item(id, ref, mail_id, kind, saved, text, status)
                  VALUES (8, 'same@example.test', 1, 'mail', 100, 'Kept text', 'done');
                INSERT INTO highlight_item(key, title, mail_id, updated) VALUES ('same@example.test', 'First copy', 1, 100);
                INSERT INTO highlight(id, mid, start, length, text, created) VALUES
                  (9, 'same@example.test', 0, 4, 'Kept', 100), (10, 'unknown@example.test', 0, 4, 'Also kept', 100);
                INSERT INTO knowledge_save(item, ts, file, auto)
                  VALUES ('highlights:same@example.test', 100, 'First.md', 1);
                """)
        }
        try migrator.migrate(db)
        try db.read { db in
            let savedRef = try String.fetchOne(db, sql: "SELECT ref FROM saved_item WHERE id = 8 AND status = 'done'")
            let knownHighlight = try String.fetchOne(db, sql: "SELECT mid FROM highlight WHERE id = 9")
            let ambiguousHighlight = try String.fetchOne(db, sql: "SELECT mid FROM highlight WHERE id = 10")
            let metadataKey = try String.fetchOne(db, sql: "SELECT key FROM highlight_item WHERE mail_id = 1")
            let savedNoteKey = try String.fetchOne(db, sql: "SELECT item FROM knowledge_save WHERE file = 'First.md'")
            #expect(savedRef == "mail:1")
            #expect(knownHighlight == "mail:1")
            #expect(ambiguousHighlight == "unknown@example.test")
            #expect(metadataKey == "mail:1")
            #expect(savedNoteKey == "highlights:mail:1")
        }
    }

    @Test func savingTwiceIsANoOp() throws {
        let store = try CounterphaseStore.inMemory()
        guard case .saved(let first) = try store.saveForLater(article(1), now: now) else { Issue.record("expected saved"); return }
        #expect(first.id > 0 && first.status == .saved)
        guard case .already(let again) = try store.saveForLater(article(1), now: now.addingTimeInterval(60)) else {
            Issue.record("expected already"); return
        }
        #expect(again.id == first.id && again.saved == first.saved)
        #expect(try store.savedItems().count == 1)
    }

    @Test func savingARemovedItemBringsItBack() throws {
        let store = try CounterphaseStore.inMemory()
        let id = try store.saveForLater(article(1), now: now).item.id
        try store.setSavedStatus([id], to: .dismissed, now: now)
        #expect(try store.savedItems().isEmpty)
        let later = now.addingTimeInterval(3_600)
        guard case .restored(let back, let previous) = try store.saveForLater(article(1), now: later) else {
            Issue.record("expected restored"); return
        }
        #expect(previous == .dismissed && back.id == id && back.status == .saved && back.saved == later)
    }

    @Test func doneAndDismissedUndo() throws {
        let store = try CounterphaseStore.inMemory()
        let a = try store.saveForLater(article(1), now: now).item.id
        let b = try store.saveForLater(article(2), now: now).item.id
        let before = try store.setSavedStatus([a], to: .done, now: now)
        #expect(before == [a: .saved])
        #expect(try store.savedItems().first { $0.id == a }?.status == .done)
        #expect(try store.savedItems(includeDone: false).map(\.id) == [b])
        let cleared = try store.setSavedStatus([a, b], to: .dismissed, now: now)
        #expect(cleared == [a: .done, b: .saved])
        #expect(try store.savedItems().isEmpty)
        try store.restoreSavedStatus(cleared, now: now)
        #expect(Set(try store.savedItems().map(\.status)) == [.done, .saved])
    }

    @Test func badgeCountsUnopenedSavedItems() throws {
        let store = try CounterphaseStore.inMemory()
        let a = try store.saveForLater(article(1), now: now).item.id
        let b = try store.saveForLater(article(2), now: now).item.id
        _ = try store.saveForLater(article(3), now: now)
        #expect(try store.unreadSavedCount() == 3)
        try store.markSavedOpened(a, now: now)
        try store.setSavedStatus([b], to: .done, now: now)
        #expect(try store.unreadSavedCount() == 1)
    }

    @Test func tidyWritesTiersAndLetGoWithoutDeleting() throws {
        let store = try CounterphaseStore.inMemory()
        let a = try store.saveForLater(article(1), now: now).item.id
        var noGist = article(2)
        noGist.gist = ""
        let b = try store.saveForLater(noGist, now: now).item.id
        let result = ReadingTidyResult(tags: [a: ReadingTidyTag(tier: .top, why: "Short and timely"),
                                              b: ReadingTidyTag(tier: .someday, why: "Old news", gist: "What it was about")],
                                       letGo: [b: "Saved 3 weeks ago, never opened"])
        try store.applySavedTidy(result, looked: [a, b])
        let rows = try store.savedItems()
        let ra = try #require(rows.first { $0.id == a }), rb = try #require(rows.first { $0.id == b })
        #expect(ra.tier == .top && ra.tierWhy == "Short and timely" && ra.letGo == nil && ra.gist == "A gist 1")
        #expect(rb.tier == .someday && rb.letGo == "Saved 3 weeks ago, never opened" && rb.gist == "What it was about")
        #expect(rows.count == 2 && rows.allSatisfy { $0.status == .saved })
    }

    @Test func keptTextByRef() throws {
        let store = try CounterphaseStore.inMemory()
        _ = try store.saveForLater(article(7), now: now)
        #expect(try store.savedText(ref: "feed:1:7") == "Some words for story 7.")
        #expect(try store.savedText(ref: "feed:1:8") == nil)
    }

    @Test func aSavedMailKeepsItsBodyAfterLeavingTheInbox() throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([StoreTests.fetched(1, mid: "a@x"), StoreTests.fetched(2, mid: "b@x")], now: 1)
        let ids = try store.inboxLocations().keys.sorted()
        for id in ids {
            try store.saveBody(StoredBody(msgID: id, raw: Data("raw".utf8), text: "text", kind: "plain", rich: false, attachments: [], fetched: 1))
        }
        let saved = try store.saveForLater(article(1, kind: .newsletter, mailID: ids[0]), now: now).item
        try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [1, 2], now: 2)
        #expect(try store.pruneBodies() == 1)                  // the other mail's body goes
        #expect(try store.body(msgID: ids[0]) != nil)          // the saved one stays readable in Focus
        try store.setSavedStatus([saved.id], to: .done, now: now)
        #expect(try store.pruneBodies() == 1)                  // once done, it goes like any other
    }
}
