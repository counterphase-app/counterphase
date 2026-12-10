// The Counterphase-only calendar: the migration, CRUD, range reads and the duplicate check. Fixture data only.

import CounterphaseStore
import Foundation
import GRDB
import Testing

@Suite struct LocalCalendarStoreTests {
    let t0 = Date(timeIntervalSince1970: 1_796_000_400)     // a fixed instant, on the minute

    func event(_ title: String, at offset: TimeInterval, hours: Double = 1, id: String = UUID().uuidString) -> LocalEvent {
        LocalEvent(id: id, title: title, start: t0.addingTimeInterval(offset), end: t0.addingTimeInterval(offset + hours * 3600),
                   timeZone: "Europe/London", callPlatform: "Teams", sourceNote: "Added from a screenshot", createdAt: t0)
    }

    @Test func migrationCreatesTheTableAndIsIdempotent() throws {
        let q = try CounterphaseSchema.open()
        let cols = try q.read { try $0.columns(in: "local_event").map(\.name) }
        #expect(cols == ["id", "title", "start_at", "end_at", "all_day", "time_zone", "location", "notes", "call_platform",
                         "source_note", "created_at"])
        // Running the migrator again does nothing and fails nothing.
        try CounterphaseSchema.migrator.migrate(q)
        let applied = try q.read { try CounterphaseSchema.migrator.appliedIdentifiers($0) }
        #expect(applied.contains("local-calendar-1"))
    }

    @Test func insertReadUpdateDelete() throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        let e = event("Design review", at: 0, id: "A")
        try local.insert(e)
        #expect(try local.event(id: "A") == e)

        var changed = e
        changed.title = "Design review (moved)"
        changed.start = t0.addingTimeInterval(1800); changed.end = t0.addingTimeInterval(5400)
        changed.callPlatform = nil
        try local.update(changed)
        #expect(try local.event(id: "A") == changed)

        try local.delete(id: "A")
        #expect(try local.event(id: "A") == nil)
        #expect(throws: LocalCalendarError.notFound) { try local.delete(id: "A") }
        #expect(throws: LocalCalendarError.notFound) { try local.update(changed) }
    }

    @Test func refusesEmptyTitlesAndBackwardsTimes() throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        #expect(throws: LocalCalendarError.self) { try local.insert(event("   ", at: 0)) }
        var backwards = event("Backwards", at: 0)
        backwards.end = backwards.start.addingTimeInterval(-60)
        #expect(throws: LocalCalendarError.self) { try local.insert(backwards) }
    }

    @Test func rangeReturnsOverlappingEventsSoonestFirst() throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        try local.insert(event("Later", at: 86400 * 3, id: "C"))
        try local.insert(event("Before", at: -7200, id: "Z"))              // ends one hour before t0
        try local.insert(event("Spanning", at: -1800, id: "B"))            // overlaps t0
        try local.insert(event("First", at: 600, id: "A"))
        let day = try local.events(from: t0, to: t0.addingTimeInterval(86400))
        #expect(day.map(\.id) == ["B", "A"])
        #expect(try local.events(from: t0, to: t0).isEmpty)
        #expect(try local.events(from: t0.addingTimeInterval(-86400), to: t0.addingTimeInterval(86400 * 7)).map(\.id) == ["Z", "B", "A", "C"])
    }

    @Test func duplicateIsTitleAndStartMinute() throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        try local.insert(event("Weekly  Sync", at: 0))
        #expect(try local.hasDuplicate(title: "weekly sync", start: t0))
        #expect(try local.hasDuplicate(title: "Weekly Sync", start: t0.addingTimeInterval(30)))
        #expect(try !local.hasDuplicate(title: "Weekly Sync", start: t0.addingTimeInterval(60)))
        #expect(try !local.hasDuplicate(title: "Other", start: t0))
    }
}
