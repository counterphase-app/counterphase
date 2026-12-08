// What Counterphase knows on disk (migration "knowledge-1"): records round-trip, every change appends a revision,
// undo restores exactly and only grows the history, and the revision number moves with each change. Invented data.

import Foundation
import Testing
import GRDB
import CounterphaseCore
@testable import CounterphaseStore

@Suite struct KnowledgeStoreTests {
    static let t0: Timestamp = 1_796_000_000

    static func rule() -> KnowledgeRecord {
        KnowledgeRecord(id: "r-1", kind: .rule, says: "The Contrarian: worth reading only when it links to a writer in ‘Writers I like’.",
                        scope: KnowledgeScope(.list, key: "contrarian.example", label: "The Contrarian"), created: t0,
                        examples: [KnowledgeExample(mid: "<a@example.org>", subject: "This week", ts: t0)],
                        rule: RuleBody(condition: .linksToAuthorIn(list: "l-1"), effect: .worthReading, fallback: .held))
    }

    static func list() -> KnowledgeRecord {
        KnowledgeRecord(id: "l-1", kind: .list, says: "‘Writers I like’: Rowan Vale.", created: t0,
                        list: ListBody(name: "Writers I like", members: [KnowledgeEntity(name: "Rowan Vale", aliases: ["R. Vale"])]))
    }

    @Test func theMigrationAddsTheTables() throws {
        let store = try CounterphaseStore.inMemory()
        let tables = try store.db.read { try String.fetchAll($0, sql: "SELECT name FROM sqlite_master WHERE type = 'table'") }
        for t in ["know_record", "know_revision", "item_mention", "know_decision", "know_judgement"] { #expect(tables.contains(t)) }
        let migrations = try store.db.read { try String.fetchAll($0, sql: "SELECT identifier FROM grdb_migrations") }
        #expect(migrations.contains("knowledge-1"))
        #expect(try KnowledgeStore(store.db).revision() == 0)
    }

    @Test func recordsRoundTripWithTheirBodies() throws {
        let k = KnowledgeStore(try CounterphaseStore.inMemory().db)
        try k.save([Self.list(), Self.rule()], now: Self.t0)
        let back = try k.records()
        #expect(back.count == 2)
        #expect(back.first { $0.id == "r-1" } == Self.rule())
        #expect(back.first { $0.id == "l-1" } == Self.list())
        #expect(try k.revision() == 2)
    }

    @Test func undoRestoresAndHistoryOnlyGrows() throws {
        let k = KnowledgeStore(try CounterphaseStore.inMemory().db)
        let made = try k.save([Self.list(), Self.rule()], now: Self.t0)
        let paused = try #require(try k.setState("r-1", .paused, now: Self.t0 + 10))
        #expect(try k.record("r-1")?.state == .paused)
        #expect(try k.lastUndoableBatch() == paused)

        try k.undo(batch: paused, now: Self.t0 + 20)
        #expect(try k.record("r-1")?.state == .active)
        #expect(try k.lastUndoableBatch() == made)          // the pause is undone; the save is next

        let deleted = try k.delete(["r-1"], now: Self.t0 + 30)
        #expect(try k.record("r-1") == nil)
        try k.undo(batch: deleted, now: Self.t0 + 40)
        #expect(try k.record("r-1") == Self.rule())          // back exactly as it was

        try k.undo(batch: made, now: Self.t0 + 50)           // undoing the first save removes what it created
        #expect(try k.records().isEmpty)
        let history = try k.history("r-1")
        #expect(history.map(\.action) == ["undo", "undo", "delete", "undo", "pause", "create"])
        #expect(history.first?.undoes == made)
        #expect(try k.revision() == 8)
        #expect(try k.undo(batch: "no-such-batch", now: Self.t0) == nil)
    }

    @Test func editsKeepBeforeAndAfter() throws {
        let k = KnowledgeStore(try CounterphaseStore.inMemory().db)
        try k.save([Self.list()], now: Self.t0)
        var edited = Self.list()
        edited.list?.members.append(KnowledgeEntity(name: "Ada Reyes"))
        try k.save([edited], now: Self.t0 + 5)
        let rev = try #require(try k.history("l-1").first)
        #expect(rev.action == "update" && rev.before == Self.list() && rev.after == edited)
        try k.confirm("l-1", now: Self.t0 + 9)
        #expect(try k.record("l-1")?.confirmed == Self.t0 + 9)
    }
}
