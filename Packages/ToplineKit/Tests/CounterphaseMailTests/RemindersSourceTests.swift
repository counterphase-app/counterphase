// RemindersSource and EventsSource on in-memory stores: synthetic reminders and events only; the real
// Reminders and Calendar are never read.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail

@Suite struct RemindersSourceTests {
    static let london = TimeZone(identifier: "Europe/London")!
    /// Tuesday 1 December 2026, 10:30 in London.
    static let now = Date(timeIntervalSince1970: 1_796_121_000)

    static func at(_ days: Int, _ hour: Int) -> Date {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = london
        let day = c.date(byAdding: .day, value: days, to: c.startOfDay(for: now))!
        return c.date(bySettingHour: hour, minute: 0, second: 0, of: day)!
    }

    static let records = [
        ReminderRecord(id: "A-1", title: "Overdue thing", list: "Home", due: at(-1, 17), created: at(-10, 9)),
        ReminderRecord(id: "B-2", title: "Today thing", list: "Work", due: at(0, 15), created: at(-3, 9), notes: "  two\n lines  "),
        ReminderRecord(id: "C-3", title: "Thursday thing", list: "Home", due: at(2, 9), created: at(-20, 9)),
        ReminderRecord(id: "D-4", title: "Shopping", list: "Shopping", created: at(-30, 9)),
        ReminderRecord(id: "E-5", title: "Daily routine", list: "Home", due: at(0, 8), created: at(-60, 9), repeats: true),
        ReminderRecord(id: "F-6", title: "Read-only", list: "Shared", due: at(0, 9), readOnly: true),
        ReminderRecord(id: "G-7", title: "Already done", list: "Home", completed: true),
    ]

    func source(_ store: InMemoryReminderStore, snoozes: any SnoozeStore = MemorySnoozes()) -> RemindersSource {
        RemindersSource(store: store, snoozes: snoozes, timeZone: Self.london, clock: { Self.now })
    }

    @Test func nowIsTheStatedMoment() {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = Self.london
        let x = c.dateComponents([.year, .month, .day, .hour, .minute, .weekday], from: Self.now)
        #expect([x.year, x.month, x.day, x.hour, x.minute, x.weekday] == [2026, 12, 1, 10, 30, 3])
    }

    @Test func recordsBecomeRemindctlShapedRawReminders() {
        let raw = Self.records[1].raw
        #expect(raw.dueDate == "2026-12-01T15:00:00Z")
        #expect(raw.listName == "Work")
        #expect(raw.priority == "none")
        #expect(ReminderView.timestamp(raw.dueDate) == Timestamp(Self.at(0, 15).timeIntervalSince1970))
        #expect(ReminderRecord.priorityName(1) == "high")
        #expect(ReminderRecord.priorityName(5) == "medium")
        #expect(ReminderRecord.priorityName(9) == "low")
        #expect(Self.records[4].raw.recurrenceRule?.truthy == true)
    }

    @Test func itemsGoThroughReminderView() async throws {
        let s = source(InMemoryReminderStore(Self.records))
        let items = try await s.items()
        #expect(items.map(\.id) == ["A-1", "E-5", "F-6", "B-2", "C-3", "D-4"], "completed ones are dropped; rank, then due")
        let a = try #require(items.first)
        #expect(a.why == "Overdue since yesterday")
        #expect(a.tier == .new)
        #expect(items.first { $0.id == "B-2" }?.note == "two lines")
        #expect(items.first { $0.id == "C-3" }?.tier == .recent)
        #expect(items.first { $0.id == "C-3" }?.dueText == "Thursday")
        #expect(items.first { $0.id == "D-4" }?.tier == .held)
    }

    @Test func completeIsReadBackAndReopenUndoesIt() async throws {
        let store = InMemoryReminderStore(Self.records)
        let s = source(store)
        #expect(try await s.complete("B-2") == .completed)
        #expect(try await !s.items().contains { $0.id == "B-2" })
        #expect(await store.records.first { $0.id == "B-2" }?.completed == true)
        try await s.reopen("B-2")
        #expect(try await s.items().contains { $0.id == "B-2" })
        #expect(await store.writes == 2)
    }

    @Test func aWriteThatDoesNotStickIsReported() async throws {
        let store = InMemoryReminderStore(Self.records)
        await store.setDropWrites(true)
        let s = source(store)
        await #expect(throws: RemindersError.notReadBack) { try await s.complete("B-2") }
        _ = try await s.complete("G-7")            // already completed: nothing written
        await #expect(throws: RemindersError.notReadBack) { try await s.reopen("G-7") }
    }

    @Test func aRepeatingReminderMovesOnInsteadOfClosing() async throws {
        let s = source(InMemoryReminderStore(Self.records))
        #expect(try await s.complete("E-5") == .nextOccurrence)
        let e = try #require(try await s.items().first { $0.id == "E-5" })
        #expect(e.dueText == "8 Dec")
    }

    @Test func readOnlyUnknownAndMalformedIdentifiersAreRefused() async throws {
        let s = source(InMemoryReminderStore(Self.records))
        await #expect(throws: RemindersError.readOnly) { try await s.complete("F-6") }
        await #expect(throws: RemindersError.notFound) { try await s.complete("Z-9") }
        await #expect(throws: RemindersError.notFound) { try await s.complete("../etc") }
        await #expect(throws: RemindersError.notFound) { try await s.complete("") }
        #expect(RemindersSource.openURL("A-1")?.absoluteString == "x-apple-reminderkit://REMCDReminder/A-1")
        #expect(RemindersSource.openURL("a/b") == nil)
    }

    @Test func deniedAccessIsReportedAndNeverPrompted() async throws {
        let store = InMemoryReminderStore(Self.records, permission: .denied)
        let s = source(store)
        #expect(await s.requestAccess() == .denied)
        #expect(await store.requests == 0, "a decided permission is not asked again")
        await #expect(throws: RemindersError.notGranted) { try await s.items() }
        await #expect(throws: RemindersError.notGranted) { try await s.complete("B-2") }
    }

    @Test func undecidedAccessAsksOnce() async throws {
        let store = InMemoryReminderStore(Self.records, permission: .notDetermined, grantOnRequest: false)
        let s = source(store)
        #expect(await s.requestAccess() == .denied)
        #expect(await s.requestAccess() == .denied)
        #expect(await store.requests == 1)
        let granting = InMemoryReminderStore(Self.records, permission: .notDetermined)
        #expect(await source(granting).requestAccess() == .granted)
    }
    // Later moves the real due date: ReminderLaterTests.
}

@Suite struct EventsSourceTests {
    static let now = RemindersSourceTests.now
    static func at(_ d: Int, _ h: Int) -> Date { RemindersSourceTests.at(d, h) }

    @Test func timedEventsOfTodayAndTomorrowNotEnded() async throws {
        let store = InMemoryEventStore([
            EventRecord(id: "e1", title: "Ended", start: Self.at(0, 8), end: Self.at(0, 9)),
            EventRecord(id: "e2", title: "Running now", start: Self.at(0, 10), end: Self.at(0, 11), location: "Room 4",
                        calendar: "Work", colour: "#3366CC", notes: "Join: https://meet.google.com/abc-defg-hij"),
            EventRecord(id: "e3", title: "All day", start: Self.at(0, 0), end: Self.at(1, 0), allDay: true),
            EventRecord(id: "e4", title: "Tomorrow", start: Self.at(1, 14), end: Self.at(1, 15), calendar: "Home",
                        url: URL(string: "https://example.com/call")),
            EventRecord(id: "e5", title: "Day after", start: Self.at(2, 9), end: Self.at(2, 10)),
            EventRecord(id: "e6", title: "Plain link", start: Self.at(0, 13), end: Self.at(0, 14), location: "https://example.org/not-a-meeting",
                        url: URL(string: "http://example.com/insecure")),
        ])
        let s = EventsSource(store: store, timeZone: RemindersSourceTests.london, clock: { Self.now })
        let events = try await s.upcoming()
        #expect(events.map(\.title) == ["Running now", "Plain link", "Tomorrow"])
        #expect(events[0].url == "https://meet.google.com/abc-defg-hij")
        #expect(events[0].color == "#3366CC")
        #expect(events[0].calendar == "Work")
        #expect(events[0].location == "Room 4")
        #expect(events[1].url == "", "only https meeting links")
        #expect(events[2].url == "https://example.com/call")
        #expect(try await s.upcoming(cap: 2).count == 2)
    }

    @Test func deniedCalendarIsReported() async throws {
        let s = EventsSource(store: InMemoryEventStore([], permission: .denied), clock: { Self.now })
        await #expect(throws: EventsError.notGranted) { try await s.upcoming() }
    }
}
