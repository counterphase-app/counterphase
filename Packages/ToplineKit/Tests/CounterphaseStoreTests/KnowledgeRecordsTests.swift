// R4: the deep-summary migration and the note, save and hand-over records. Synthetic data only.

import CounterphaseCore
import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct KnowledgeRecordsTests {
    @Test func migrationIsAppendedLastAndAdditive() throws {
        let ids = CounterphaseSchema.migrator.migrations
        // Later migrations (r5-agent-dispatch) are appended after it; it stays after R3-C.
        #expect(ids.firstIndex(of: "r4-deep-summary")! < ids.firstIndex(of: "r5-agent-dispatch")!)
        #expect(ids.firstIndex(of: "r3c-connections")! < ids.firstIndex(of: "r4-deep-summary")!)
        let store = try CounterphaseStore.inMemory()
        let applied = try store.db.read { try CounterphaseSchema.migrator.appliedIdentifiers($0) }
        #expect(applied.contains("r4-deep-summary"))
        for t in ["deep_summary", "item_note", "knowledge_save", "handover", "summary", "highlight"] {
            #expect(try store.db.read { try $0.tableExists(t) }, "\(t)")
        }
        let pk = try store.db.read { try $0.primaryKey("deep_summary").columns }
        #expect(pk == ["item", "version", "model"])
    }

    @Test func noteIsSavedAndClearedWhenEmpty() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(try store.itemNote("a@example.org") == "")
        try store.setItemNote("a@example.org", "Worth a reread.", now: 10)
        #expect(try store.itemNote("a@example.org") == "Worth a reread.")
        try store.setItemNote("a@example.org", "  \n", now: 11)
        #expect(try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM item_note") } == 0)
    }

    @Test func savesAndHandovers() throws {
        let store = try CounterphaseStore.inMemory()
        try store.recordKnowledgeSave(item: "feed:1:2", file: "2026-12-01 Title.md", auto: true, now: 5)
        #expect(try store.knowledgeSaves(item: "feed:1:2") == [KnowledgeSaveRecord(item: "feed:1:2", ts: 5, file: "2026-12-01 Title.md", auto: true)])
        try store.recordHandover(item: "m1@example.org", title: "Old", agent: "codex", file: nil, now: 100)
        try store.recordHandover(item: "m1@example.org", title: "New", agent: "claude_code", file: "f.md", now: 200)
        try store.recordHandover(item: "m2@example.org", title: "Other", agent: "other", file: nil, now: 50)
        #expect(try store.lastHandover(item: "m1@example.org")?.agent == "claude_code")
        #expect(try store.handovers(since: 60).map(\.title) == ["New", "Old"])
    }

    @Test func handoverStatusMigrationAndDispatchJoin() throws {
        let ids = CounterphaseSchema.migrator.migrations
        #expect(ids.last == "r7-handover-status" || ids.firstIndex(of: "r7-handover-status")! > ids.firstIndex(of: "r6-handled")!)
        let store = try CounterphaseStore.inMemory()
        try store.recordHandover(item: "m1@example.org", title: "Opened", agent: "claude_code", file: "a.md", status: "opened", via: "claude-cli", now: 100)
        try store.recordHandover(item: "m2@example.org", title: "Default", agent: "other", file: "b.md", now: 110)
        try store.db.write {
            try $0.execute(sql: """
                INSERT INTO dispatch_send(id, agent, origin, title, item, body, status, created, window_start, run_status)
                VALUES ('send-1', 'helper', 'counterphase', 'T', 'm3@example.org', x'00', 'sent', 120, 120, 'completed')
                """)
        }
        try store.recordHandover(item: "m3@example.org", title: "Agent", agent: "dispatch:helper", file: nil, status: "queued", ref: "send-1", now: 120)
        let one = try #require(try store.lastHandover(item: "m1@example.org"))
        #expect(one.status == "opened" && one.via == "claude-cli" && one.dispatchStatus == nil)
        #expect(try store.lastHandover(item: "m2@example.org")?.status == "saved")
        let three = try #require(try store.lastHandover(item: "m3@example.org"))
        #expect(three.ref == "send-1" && three.dispatchStatus == "sent" && three.runStatus == "completed")
        #expect(try store.handovers(since: 0).count == 3)
    }

    @Test func autoHighlightsFileIsRemembered() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(try store.autoHighlightsFile(item: "feed:1:2") == nil)
        try store.recordAutoHighlights(item: "feed:1:2", file: "2026-12-01 Highlights.md", now: 5)
        try store.recordAutoHighlights(item: "feed:1:2", file: "2026-12-01 Highlights.md", now: 6)
        #expect(try store.autoHighlightsFile(item: "feed:1:2") == "2026-12-01 Highlights.md")
        #expect(try store.knowledgeSaves(item: "feed:1:2").isEmpty, "highlight files are not summary saves")
    }
}
