// Screenshot to Agenda's review: every row ticked by default, a batch defaulting to the Counterphase-only calendar,
// duplicates marked, the Add title, nothing written before approval and only ticked rows after; plus the local
// calendar read into Agenda beside EventKit and edited in place. Fakes only: no model, no Calendar, no real data.

import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

private actor ReviewWriter: QuickAddWriting {
    var events: [NewEvent] = []
    var reminders: [NewReminder] = []
    func calendars() async throws -> [CalendarChoice] { [CalendarChoice(id: "CAL-HOME", title: "Home"), CalendarChoice(id: "CAL-WORK", title: "Work")] }
    func reminderLists() async throws -> [ReminderListChoice] { [ReminderListChoice(id: "LIST-HOME", title: "Home")] }
    func addEvent(_ event: NewEvent) async throws -> String { events.append(event); return "E\(events.count)" }
    func addReminder(_ reminder: NewReminder) async throws -> String { reminders.append(reminder); return "R\(reminders.count)" }
    func remove(id: String) async throws {}
}

private struct FixedReader: AgendaImageReading {
    let result: AgendaImageResult
    func read(_ image: Data, now: Date, timeZone: TimeZone) async -> AgendaImageResult { result }
}

private let reviewZone = TimeZone(identifier: "Europe/London")!

private let week = AgendaExtraction(events: [
    ExtractedEvent(title: "Team stand-up", date: "2026-12-14", startTime: "09:00", endTime: "09:15", timeZone: "Europe/London", callPlatform: .teams),
    ExtractedEvent(title: "Client demo", date: "2026-12-15", startTime: "14:00", endTime: "15:00", timeZone: "America/New_York", callPlatform: .zoom),
    ExtractedEvent(title: "Offsite", date: "2026-12-18", allDay: true, timeZone: "Europe/London"),
], reminders: [
    ExtractedReminder(title: "Send notes", dueDate: "2026-12-15"),
    ExtractedReminder(title: "Book train"),
])

@MainActor @Suite struct ScreenshotReviewTests {
    fileprivate func model(_ result: AgendaImageResult, writer: ReviewWriter = ReviewWriter(), local: LocalCalendarStore? = nil) throws -> AgendaReviewModel {
        let store = try local ?? LocalCalendarStore(store: CounterphaseStore.inMemory())
        return AgendaReviewModel(reader: FixedReader(result: result), writer: writer, local: store, timeZone: reviewZone)
    }

    @Test func batchDefaultsToLocalWithEverythingTicked() async throws {
        let m = try model(.extracted(week))
        await m.read(Data([1]))
        #expect(m.phase == .review)
        #expect(m.eventDestination == .local)
        #expect(m.reminderListID == "LIST-HOME")
        #expect(m.selectedEvents == 3 && m.selectedReminders == 2)
        #expect(m.addTitle == "Add 3 events and 2 reminders")
        m.setAllReminders(false)
        #expect(m.addTitle == "Add 3 events")
        m.events[0].include = false
        m.events[1].include = false
        #expect(m.addTitle == "Add 1 event")
        m.setAllEvents(false)
        #expect(m.addTitle == "Add selected" && !m.canAdd)
    }

    @Test func singleEventDefaultsToCalendar() async throws {
        let m = try model(.extracted(AgendaExtraction(events: [week.events[0]])))
        await m.read(Data([1]))
        #expect(m.eventDestination == .calendar("CAL-HOME"))
    }

    @Test func nothingIsWrittenUntilApprovedAndOnlyTickedRows() async throws {
        let writer = ReviewWriter()
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        let m = try model(.extracted(week), writer: writer, local: local)
        await m.read(Data([1]))
        let range = (Date(timeIntervalSince1970: 1_790_000_000), Date(timeIntervalSince1970: 1_800_000_000))
        #expect(try local.events(from: range.0, to: range.1).isEmpty)
        #expect(await writer.events.isEmpty)
        #expect(await writer.reminders.isEmpty)

        m.events[2].include = false             // Offsite stays out
        m.reminders[1].include = false
        await m.approve()

        let stored = try local.events(from: range.0, to: range.1)
        #expect(stored.map(\.title) == ["Team stand-up", "Client demo"])
        #expect(stored.map(\.callPlatform) == ["Teams", "Zoom"])
        #expect(stored[1].timeZone == "America/New_York")
        #expect(await writer.events.isEmpty)    // never sent to Calendar
        #expect(await writer.reminders.map(\.title) == ["Send notes"])
        #expect(await writer.reminders.first?.listID == "LIST-HOME")
        #expect(m.phase == .added("Added 2 events to Counterphase and 1 reminder to Reminders."))
    }

    @Test func calendarDestinationWritesThroughEventKit() async throws {
        let writer = ReviewWriter()
        let store = try LocalCalendarStore(store: CounterphaseStore.inMemory())
        let settings = MemoryQuickAddSettings(QuickAddSettings(defaultEventAlert: .minutes(10)))
        let m = AgendaReviewModel(reader: FixedReader(result: .extracted(AgendaExtraction(events: [week.events[1]], reminders: [week.reminders[0]]))),
                                  writer: writer, local: store, quickAddSettings: settings, timeZone: reviewZone)
        await m.read(Data([1]))
        #expect(m.events.first?.alert == .minutes(10))
        m.eventDestination = .calendar("CAL-WORK")
        m.setReminderTime("09:00", at: 0)
        await m.approve()
        let added = await writer.events
        #expect(added.count == 1 && added[0].calendarID == "CAL-WORK" && added[0].notes.hasPrefix("Zoom call") && added[0].alert == .minutes(10))
        let rem = try #require(await writer.reminders.first)
        #expect(rem.timed == true)
    }

    @Test func duplicatesAreMarkedAndFollowEdits() async throws {
        let m = try model(.extracted(week))
        let standup = try #require(week.events[0].interval()).start
        m.isOnCalendar = { title, start in title == "Team stand-up" && start == standup }
        await m.read(Data([1]))
        #expect(m.events.map(\.duplicate) == [true, false, false])
        m.events[0].event.startTime = "09:30"
        #expect(m.events[0].duplicate == false)
    }

    @Test func failuresShowACalmLine() async throws {
        let off = try model(.aiOff)
        await off.read(Data([1]))
        guard case .failed(let why) = off.phase else { Issue.record("expected failed"); return }
        #expect(why.contains("AI is off"))
        let none = try model(.nothingFound)
        await none.read(Data([1]))
        #expect(none.phase == .failed("No events or reminders found in that image."))
        none.close()
        #expect(none.phase == .idle && !none.isPresented)
    }

    // MARK: The local calendar in Agenda

    @Test func localEventsMergeAndEditInPlace() async throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        let start = Date(timeIntervalSince1970: 1_796_000_400)
        try local.insert(LocalEvent(id: "L1", title: "Work sync", start: start, end: start.addingTimeInterval(1800), callPlatform: "Teams"))
        let base = InMemoryEventStore([EventRecord(id: "EK1", title: "Dinner", start: start.addingTimeInterval(7200), end: start.addingTimeInterval(9000))],
                                      permission: .granted)
        let merged = MergedEventStore(base: base, local: local)
        let read = try await merged.events(from: start.addingTimeInterval(-60), to: start.addingTimeInterval(86400))
        #expect(read.map(\.id).sorted() == ["EK1", "counterphase-local:L1"])
        let mine = try #require(read.first { LocalCalendar.isLocal($0.id) })
        #expect(mine.calendar == "Counterphase" && mine.colour == LocalCalendar.colour && mine.notes.hasPrefix("Teams call"))

        let editor = LocalAwareItemEditor(base: InMemoryItemEditor(), local: local)
        let editable = try #require(await editor.event(id: mine.id, occurrence: mine.start))
        #expect(editable.values.calendarID == LocalCalendar.calendarID && editable.account == .local)
        var edit = editable.values
        edit.title = "Work sync (moved)"
        try await editor.saveEvent(id: mine.id, occurrence: mine.start, edit, span: .thisEvent)
        #expect(try local.event(id: "L1")?.title == "Work sync (moved)")
        try await editor.moveEvent(id: mine.id, occurrence: mine.start, start: start.addingTimeInterval(3600), end: start.addingTimeInterval(5400))
        #expect(try local.event(id: "L1")?.start == start.addingTimeInterval(3600))
        try await editor.deleteEvent(id: mine.id, occurrence: mine.start, span: .thisEvent)
        #expect(try local.event(id: "L1") == nil)
        await #expect(throws: ItemEditError.gone) { try await editor.deleteEvent(id: mine.id, occurrence: mine.start, span: .thisEvent) }
    }

    @Test func localEventsStillReadWhenCalendarAccessIsDeclined() async throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        let start = Date(timeIntervalSince1970: 1_796_000_400)
        try local.insert(LocalEvent(id: "L1", title: "Work sync", start: start, end: start.addingTimeInterval(1800)))
        let base = InMemoryEventStore([EventRecord(id: "EK1", title: "Dinner", start: start, end: start.addingTimeInterval(1800))],
                                      permission: .denied)
        let merged = MergedEventStore(base: base, local: local)
        let window = (start.addingTimeInterval(-60), start.addingTimeInterval(86400))
        // The merged read no longer throws: Counterphase's own events come back alone.
        #expect(try await merged.events(from: window.0, to: window.1).map(\.id) == ["counterphase-local:L1"])
        #expect(await merged.permission() == .denied)

        let source = EventsSource(store: merged, timeZone: TimeZone(identifier: "UTC")!, clock: { start.addingTimeInterval(-3600) })
        await #expect(throws: EventsError.notGranted) { try await source.range(from: window.0, to: window.1) }
        #expect(await source.localRange(from: window.0, to: window.1).map(\.title) == ["Work sync"])
        #expect(await source.upcomingLocal().map(\.title) == ["Work sync"])
        // A plain EventKit store has no local events.
        #expect(await EventsSource(store: base).localRange(from: window.0, to: window.1).isEmpty)
    }

    @Test func briefShowsLocalEventsAndTheCalendarOffLine() {
        let start: Timestamp = 1_796_000_400
        let event = BriefEvent(id: LocalCalendar.idPrefix + "L1", title: "Work sync", start: start, end: start + 1800)
        let inputs = BriefInputs(calendar: .events([event]), calendarNote: "Calendar access is off; allow it in System Settings")
        let c = BriefContent.compute(inputs, now: start - 3600, timeZone: TimeZone(identifier: "UTC")!)
        #expect(c.events.map(\.title) == ["Work sync"])
        #expect(c.errors == [BriefContent.calendarOff])
    }
}
