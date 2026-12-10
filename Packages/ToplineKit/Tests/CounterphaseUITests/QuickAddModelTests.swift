// Quick add in Upcoming: the flow on fake model outputs (read through the real parser), the one follow-up with chips
// when the time is missing, a typed answer read on this Mac or by the model, the booking found in (fake) mail and its
// citation, the confirmation card and Add, Undo, the default destinations in Settings → Upcoming, the store's mail
// lookup, and Upcoming's keys. Nothing here opens a window, reaches the network, or writes to Calendar or Reminders.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

/// Answers each request with the JSON a model would give, read through `QuickAddPrompt.parse`.
private final class FakeInterpreter: QuickAddInterpreting, @unchecked Sendable {
    private let lock = NSLock()
    private var _asked: [String] = []
    /// Checked in order: the first key the request contains answers.
    let answers: KeyValuePairs<String, String>
    init(_ answers: KeyValuePairs<String, String>) { self.answers = answers }
    var asked: [String] { lock.withLock { _asked } }

    func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation {
        lock.withLock { _asked.append(text) }
        guard let json = answers.first(where: { text.lowercased().contains($0.key) })?.value else { return .failed("The model could not be reached") }
        guard let i = QuickAddPrompt.parse(json, request: text, today: TaskDay(now, calendar: calendar)) else { return .failed("unreadable") }
        return .intent(i)
    }
}

private struct FakeMail: QuickAddContextSearching {
    var hits: [QuickAddContextHit]
    func hits(for intent: QuickAddIntent) async -> [QuickAddContextHit] { hits }
}

private actor FakeWriter: QuickAddWriting {
    var events: [NewEvent] = []
    var reminders: [NewReminder] = []
    var removed: [String] = []
    func calendars() async throws -> [CalendarChoice] { [CalendarChoice(id: "cal-home", title: "Home"), CalendarChoice(id: "cal-work", title: "Work")] }
    func reminderLists() async throws -> [ReminderListChoice] { [ReminderListChoice(id: "list-1", title: "Inbox"), ReminderListChoice(id: "list-2", title: "Errands")] }
    func addEvent(_ event: NewEvent) async throws -> String { events.append(event); return "ev-\(events.count)" }
    func addReminder(_ reminder: NewReminder) async throws -> String { reminders.append(reminder); return "rem-\(reminders.count)" }
    func remove(id: String) async throws { removed.append(id) }
}

private func json(kind: String, title: String, date: String, time: String = "", moment: String = "", place: String = "",
                  people: [String] = []) -> String {
    let p = people.map { "\"\($0)\"" }.joined(separator: ",")
    return #"{"kind":"\#(kind)","title":"\#(title)","date":"\#(date)","time":"\#(time)","moment":"\#(moment)","minutes":0,"place":"\#(place)","people":[\#(p)],"allDay":false}"#
}

@MainActor @Suite struct QuickAddModelTests {
    let cal = Calendar.current
    /// Thursday 3 December 2026, 10:00 on this Mac's clock.
    var now: Date { Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 10))! }

    fileprivate func make(_ answers: KeyValuePairs<String, String>, mail: [QuickAddContextHit] = [], writer: FakeWriter = FakeWriter(),
              settings: MemoryQuickAddSettings = MemoryQuickAddSettings()) -> QuickAddModel {
        let now = now
        return QuickAddModel(interpreter: FakeInterpreter(answers), context: FakeMail(hits: mail), writer: writer, settings: settings,
                             calendar: cal, now: { now })
    }

    func time(of d: Date) -> String { QuickAddPrompt.formatter("EEE d MMM HH:mm", cal).string(from: d) }

    @Test func reminderAsksWhenOnSaturdayThenAddsAtTheMorningTime() async throws {
        let writer = FakeWriter()
        let m = make(["call mum": json(kind: "reminder", title: "Call mum", date: "2026-12-05", people: ["mum"])], writer: writer)
        m.text = "remind me to call mum on Saturday"
        m.submit()
        #expect(m.phase == .thinking)
        await m.settle()
        let q = try #require(m.question)
        #expect(q.text == "When on Saturday?")
        #expect(q.chips.map(\.label) == ["Morning", "Afternoon", "Evening", "A time…"])
        #expect(m.text.isEmpty && m.turns.map(\.text) == ["remind me to call mum on Saturday"])
        m.choose(q.chips[0])
        #expect(m.phase == .confirming)
        let d = try #require(m.draft)
        #expect(d.title == "Call mum" && d.kind == .reminder)
        #expect(d.whenText(calendar: cal) == "Sat 5 Dec · 09:00")
        #expect(m.destination == .reminders(nil))
        #expect(await writer.reminders.isEmpty, "nothing is added before Add")
        m.add()
        await m.settle()
        let r = try #require(await writer.reminders.first)
        #expect(r.title == "Call mum" && r.timed && r.listID == nil)
        #expect(time(of: try #require(r.due)) == "Sat 5 Dec 09:00")
        guard case .added(let a) = m.phase else { Issue.record("expected Added, got \(m.phase)"); return }
        #expect(a.line.hasPrefix("Added “Call mum” to ") && a.line.hasSuffix("· Sat 5 Dec · 09:00"))
        #expect(m.canUndo)
        m.undo()
        await m.settle()
        #expect(await writer.removed == ["rem-1"])
        #expect(m.phase == .idle && m.note == "Removed “Call mum”")
    }

    @Test func eventOffersTheBookingFoundInMailAndCitesIt() async throws {
        let writer = FakeWriter()
        let settings = MemoryQuickAddSettings(QuickAddSettings(calendarID: "cal-work"))
        let booking = QuickAddContextHit(id: "<b1@opentable.example>", sender: "OpenTable <no-reply@opentable.example>",
                                         subject: "Your reservation is confirmed",
                                         text: "Your reservation at Dishoom on Wednesday 9 December 2026 at 12:30 for 2 people is confirmed. Guest: Mike Example.",
                                         date: now.addingTimeInterval(-2 * 86_400))
        let m = make(["lunch with mike": json(kind: "event", title: "Lunch with Mike", date: "2026-12-09", people: ["Mike"])],
                     mail: [booking], writer: writer, settings: settings)
        m.text = "lunch with Mike on Wednesday"
        m.submit()
        await m.settle()
        let q = try #require(m.question)
        #expect(q.field == .context)
        #expect(q.text == "From your OpenTable confirmation, 12:30 at Dishoom. Use it?")
        #expect(q.chips.map(\.label) == ["Use it", "No"])
        m.choose(q.chips[0])
        #expect(m.phase == .confirming, "time and place are known: no more questions")
        let d = try #require(m.draft)
        #expect(d.whenText(calendar: cal) == "Wed 9 Dec · 12:30–13:30" && d.place == "Dishoom")
        #expect(d.notes == "From your OpenTable confirmation, 12:30 at Dishoom")
        #expect(m.destination == .calendar("cal-work"))
        m.add()
        await m.settle()
        let e = try #require(await writer.events.first)
        #expect(e.title == "Lunch with Mike" && e.location == "Dishoom" && e.calendarID == "cal-work" && !e.allDay)
        #expect(time(of: e.start) == "Wed 9 Dec 12:30" && time(of: e.end) == "Wed 9 Dec 13:30")
        #expect(e.notes.contains("OpenTable"))
    }

    @Test func nothingInMailAsksTimeThenPlaceWithTypedAnswers() async throws {
        let writer = FakeWriter()
        let m = make(["lunch with mike": json(kind: "event", title: "Lunch with Mike", date: "2026-12-09", people: ["Mike"])], writer: writer)
        m.text = "lunch with Mike on Wednesday"
        m.submit()
        await m.settle()
        var q = try #require(m.question)
        #expect(q.text == "What time on Wednesday?")
        #expect(q.chips.map(\.label) == ["12:00", "12:30", "13:00", "All day", "A time…"])
        m.choose(q.chips.last!)                                    // "A time…" only moves the keyboard
        #expect(m.answerFocusRequest == 1 && m.question == q)
        m.answer = "1.15pm"
        m.submitAnswer()
        q = try #require(m.question)
        #expect(q.field == .place && q.text == "Where?")
        m.answer = "Dishoom, King's Cross"
        m.submitAnswer()
        let d = try #require(m.draft)
        #expect(d.whenText(calendar: cal) == "Wed 9 Dec · 13:15–14:15" && d.place == "Dishoom, King's Cross" && d.notes.isEmpty)
        #expect(m.turns.map(\.text) == ["lunch with Mike on Wednesday", "What time on Wednesday?", "1.15pm", "Where?", "Dishoom, King's Cross"])
    }

    @Test func anAnswerThisMacCannotReadGoesBackToTheModel() async throws {
        let interpreter = FakeInterpreter([
            "after the school run": json(kind: "reminder", title: "Call mum", date: "2026-12-05", time: "09:30"),
            "call mum": json(kind: "reminder", title: "Call mum", date: "2026-12-05"),
        ])
        let now = now
        let m = QuickAddModel(interpreter: interpreter, writer: FakeWriter(), settings: MemoryQuickAddSettings(), calendar: cal, now: { now })
        m.text = "remind me to call mum on Saturday"
        m.submit()
        await m.settle()
        m.answer = "after the school run, 9.30"
        m.submitAnswer()                       // "9.30" alone would be read here; the sentence is not
        await m.settle()
        #expect(interpreter.asked.last == "remind me to call mum on Saturday. When on Saturday? after the school run, 9.30")
        #expect(m.draft?.whenText(calendar: cal) == "Sat 5 Dec · 09:30")
    }

    @Test func withoutAModelTheRequestIsStillReadOnThisMac() async throws {
        let now = now
        let m = QuickAddModel(interpreter: NoQuickAddInterpreter(), writer: FakeWriter(), settings: MemoryQuickAddSettings(), calendar: cal, now: { now })
        m.text = "remind me to call mum tomorrow at 5pm"
        m.submit()
        await m.settle()
        #expect(m.note == "No assistant model is set up; read it without one")
        let d = try #require(m.draft)
        #expect(d.title == "Call mum" && d.kind == .reminder)
        #expect(d.whenText(calendar: cal) == "Fri 4 Dec · 17:00")
    }

    @Test func cancelAddsNothing() async throws {
        let writer = FakeWriter()
        let m = make(["call mum": json(kind: "reminder", title: "Call mum", date: "2026-12-04")], writer: writer)
        m.text = "remind me to call mum on Friday"
        m.submit()
        await m.settle()
        m.cancel()
        m.add()
        await m.settle()
        #expect(m.phase == .idle && m.draft == nil)
        let reminders = await writer.reminders, events = await writer.events
        #expect(reminders.isEmpty && events.isEmpty)
    }

    @Test func theCardCanBeEditedAndSwitchedToAnEvent() async throws {
        let writer = FakeWriter()
        let m = make(["dentist": json(kind: "reminder", title: "Dentist", date: "2026-12-04", time: "15:00")], writer: writer)
        m.text = "dentist friday at 3"
        m.submit()
        await m.settle()
        #expect(m.phase == .confirming)
        m.draft?.title = "Dentist check-up"
        m.setKind(.event)
        #expect(m.destination == .calendar(nil))
        m.draft?.minutes = 30
        m.add()
        await m.settle()
        let e = try #require(await writer.events.first)
        #expect(e.title == "Dentist check-up" && time(of: e.end) == "Fri 4 Dec 15:30")
    }

    @Test func remindersCanGoToAConnectedTaskApp() async throws {
        let settings = MemoryQuickAddSettings()
        let m = make(["call mum": json(kind: "reminder", title: "Call mum", date: "2026-12-04", moment: "morning")], settings: settings)
        var sent: [TaskDraft] = []
        m.taskApps = { [.things] }
        m.addTask = { draft in sent.append(draft); return "Added to Things." }
        m.setReminderDestination(.task(.things))
        #expect(settings.settings.taskApp == .things && m.reminderDestination == .task(.things))
        m.text = "remind me to call mum on Friday morning"
        m.submit()
        await m.settle()
        #expect(m.destination == .task(.things))
        m.add()
        await m.settle()
        #expect(sent.first?.app == .things && sent.first?.title == "Call mum")
        #expect(sent.first?.due == TaskDay(year: 2026, month: 12, day: 4) && sent.first?.note == "At 09:00")
        #expect(!m.canUndo, "a task app has no undo here")
        // Things disconnected: reminders fall back to Reminders.
        m.taskApps = { [] }
        #expect(m.defaultDestination(for: .reminder) == .reminders(nil))
    }

    @Test func defaultDestinationsAndRoughTimesAreKept() async throws {
        let settings = MemoryQuickAddSettings()
        let m = make([:], settings: settings)
        m.loadDestinations()
        await m.settle()
        for _ in 0..<20 where m.calendars.isEmpty { await Task.yield() }
        #expect(m.calendars.map(\.title) == ["Home", "Work"] && m.lists.map(\.title) == ["Inbox", "Errands"])
        #expect(m.destinations(for: .event).map(\.1) == ["Default calendar", "Home", "Work"])
        m.setCalendar("cal-work")
        m.setReminderDestination(.reminders("list-2"))
        m.setTime(ClockTime(hour: 19, minute: 30)!, for: .evening)
        #expect(settings.settings == QuickAddSettings(calendarID: "cal-work", reminderListID: "list-2",
                                                       evening: ClockTime(hour: 19, minute: 30)!))
        #expect(m.destinationTitle(.calendar("cal-work")) == "Work" && m.destinationTitle(.reminders(nil)) == "Inbox (default)")
        let again = make([:], settings: settings)
        #expect(again.defaultDestination(for: .event) == .calendar("cal-work"))
        #expect(again.defaultDestination(for: .reminder) == .reminders("list-2"))
        #expect(QuickAddPlanner.next(QuickAddIntent(kind: .reminder, title: "x", day: TaskDay(year: 2026, month: 12, day: 4)),
                                     asked: [], settings: again.settings, now: now, calendar: cal)?.chips[2].help == "19:30, from Settings → Brief & Agenda")
    }

    @Test func storeSettingsRoundTrip() throws {
        let store = try CounterphaseStore.inMemory()
        let s = StoreQuickAddSettings(store: store)
        #expect(s.load() == QuickAddSettings())
        let updated = QuickAddSettings(calendarID: "c", taskApp: .todoist, defaultEventAlert: .minutes(15))
        s.save(updated)
        #expect(StoreQuickAddSettings(store: store).load() == updated)
    }

    @Test func eventInheritsDefaultAlertAndAllowsPerDraftOverride() async throws {
        let writer = FakeWriter()
        let settings = MemoryQuickAddSettings(QuickAddSettings(defaultEventAlert: .minutes(15)))
        let m = make(["dentist": json(kind: "event", title: "Dentist", date: "2026-12-04", time: "15:00", place: "Clinic")],
                     writer: writer, settings: settings)
        m.text = "dentist on Friday at 3 at Clinic"
        m.submit()
        await m.settle()
        #expect(m.draft?.alert == .minutes(15))
        m.add()
        await m.settle()
        #expect(await writer.events.first?.alert == .minutes(15))

        // Per-draft override and explicit .none
        m.present(QuickAddDraft(kind: .event, title: "Quiet block", hasDate: true, hasTime: true, start: now))
        #expect(m.draft?.alert == .minutes(15), "prefilled draft inherits default event alert")
        m.draft?.alert = .none
        m.add()
        await m.settle()
        let second = try #require(await writer.events.last)
        #expect(second.title == "Quiet block" && second.alert == .none)

        // Updating setting persists
        m.setDefaultEventAlert(.minutes(60))
        #expect(settings.settings.defaultEventAlert == .minutes(60))
    }

    @Test func quickAddDayOnlyReminderGetsTimedAlarmInOneClick() async throws {
        let writer = FakeWriter()
        let m = make([:], writer: writer)
        let day = cal.date(from: DateComponents(year: 2026, month: 12, day: 10))!
        m.present(QuickAddDraft(kind: .reminder, title: "Renew permit", hasDate: true, hasTime: false, start: day))
        #expect(m.draft?.hasDate == true && m.draft?.hasTime == false)
        m.setDraftTime(ClockTime(hour: 14, minute: 0)!)
        #expect(m.draft?.hasDate == true && m.draft?.hasTime == true)
        m.add()
        await m.settle()
        let r = try #require(await writer.reminders.first)
        #expect(r.timed == true)
        #expect(time(of: try #require(r.due)) == "Thu 10 Dec 14:00")
    }

    @Test func theStoreLookupFindsABookingInRecentMail() async throws {
        let store = try CounterphaseStore.inMemory()
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let ts = Int(now.timeIntervalSince1970) - 86_400
        try await store.db.write { db in
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject) VALUES (1, '<b1@example.org>', 'acct', ?, 'OpenTable', 'no-reply@opentable.example', 'Your reservation is confirmed')", arguments: [ts])
            try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (1, 'Table at Dishoom for Mike and you.', 1)")
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject) VALUES (2, '<old@example.org>', 'acct', 1, 'OpenTable', 'no-reply@opentable.example', 'Old reservation')")
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject) VALUES (3, '<n@example.org>', 'acct', ?, 'Example News', 'news@example.net', 'Weather')", arguments: [ts])
        }
        let hits = await StoreQuickAddContext(store: store, now: { now }).hits(for: QuickAddIntent(kind: .event, title: "Lunch with Mike", people: ["Mike"]))
        #expect(hits.map(\.id) == ["<b1@example.org>"], "matched, recent, newest first; old and unrelated mail stay out")
        #expect(hits.first?.sender == "OpenTable" && hits.first?.text.contains("Dishoom") == true)
    }
}

@MainActor @Suite struct QuickAddUpcomingTests {
    @Test func nFocusesTheFieldAddedShowsItsDayAndZUndoes() async throws {
        let upcoming = UpcomingModel.fixtures()
        await upcoming.start()
        let writer = FakeWriter()
        let cal = upcoming.calendar
        let now = MailFixtures.now                     // Tue 1 Dec 2026, 10:30 London
        let quick = QuickAddModel(interpreter: FakeInterpreter(["call mum": json(kind: "reminder", title: "Call mum", date: "2026-12-04", moment: "morning")]),
                                  writer: writer, settings: MemoryQuickAddSettings(), calendar: cal, now: { now })
        upcoming.quickAdd = quick
        #expect(upcoming.handle(.char("n")) && quick.focusRequest == 1)
        quick.text = "remind me to call mum on Friday morning"
        quick.submit()
        await quick.settle()
        #expect(upcoming.handle(.escape) && quick.phase == .idle, "esc cancels the quick add first")
        quick.text = "remind me to call mum on Friday morning"
        quick.submit()
        await quick.settle()
        quick.add()
        await quick.settle()
        #expect(upcoming.focus == 3, "Friday is three days after the fixtures' Tuesday")
        #expect(upcoming.handle(.char("z")))
        await quick.settle()
        #expect(await writer.removed == ["rem-1"])
        #expect(UpcomingModel.keyHints.contains { $0.0 == "⌘N" })
    }
}
