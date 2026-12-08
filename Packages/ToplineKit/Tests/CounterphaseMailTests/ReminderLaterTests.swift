// Later on a reminder moves its real due date in Reminders (8 December 2026). Synthetic reminders in memory only; the
// real Reminders is never read. "Now" is Tuesday 1 December 2026, 10:30 in London unless a test says otherwise.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseMail

@Suite struct ReminderLaterTests {
    static let london = TimeZone(identifier: "Europe/London")!
    static var cal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = london
        return c
    }

    /// 1 December 2026 is a Tuesday.
    static func date(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }

    static let now = date(1, 10, 30)

    static func target(_ c: ReminderLater, _ due: ReminderDue?, now: Date = now) -> ReminderDue {
        ReminderLaterPlan.target(c, from: due, now: now, calendar: cal)
    }

    func source(_ store: InMemoryReminderStore, snoozes: any SnoozeStore = MemorySnoozes(), now: Date = now) -> RemindersSource {
        RemindersSource(store: store, snoozes: snoozes, timeZone: Self.london, clock: { now })
    }

    // MARK: The plan

    @Test func theFourChoicesFromATuesdayMorningKeepTheTimeOfDay() {
        let due = ReminderDue(date: Self.date(1, 15, 45), timed: true)
        #expect(Self.target(.evening, due) == ReminderDue(date: Self.date(1, 18), timed: true), "this evening is 18:00 today")
        #expect(Self.target(.tomorrow, due) == ReminderDue(date: Self.date(2, 15, 45), timed: true))
        #expect(Self.target(.weekend, due) == ReminderDue(date: Self.date(5, 15, 45), timed: true), "Saturday")
        #expect(Self.target(.nextWeek, due) == ReminderDue(date: Self.date(7, 15, 45), timed: true), "Monday")
        #expect(Self.target(.day(Self.date(10, 12)), due) == ReminderDue(date: Self.date(10, 15, 45), timed: true))
    }

    @Test func aReminderWithoutATimeTakesTheChoicesTimeButAPickedDayStaysADay() {
        let day = ReminderDue(date: Self.date(1, 0), timed: false)
        #expect(Self.target(.tomorrow, day) == ReminderDue(date: Self.date(2, 8), timed: true))
        #expect(Self.target(.weekend, day) == ReminderDue(date: Self.date(5, 9), timed: true))
        #expect(Self.target(.nextWeek, day) == ReminderDue(date: Self.date(7, 8), timed: true))
        #expect(Self.target(.day(Self.date(3, 17)), day) == ReminderDue(date: Self.date(3, 0), timed: false))
        #expect(Self.target(.tomorrow, nil) == ReminderDue(date: Self.date(2, 8), timed: true), "no date at all: the choice's time")
    }

    @Test func acrossMidnightTomorrowIsTheNextCalendarDay() {
        let lateTuesday = Self.date(1, 23, 50)
        let due = ReminderDue(date: Self.date(1, 23, 55), timed: true)
        #expect(Self.target(.tomorrow, due, now: lateTuesday) == ReminderDue(date: Self.date(2, 23, 55), timed: true))
        let earlyWednesday = Self.date(2, 0, 10)
        #expect(Self.target(.tomorrow, due, now: earlyWednesday) == ReminderDue(date: Self.date(3, 23, 55), timed: true),
                "ten past midnight is already Wednesday")
        let overdue = ReminderDue(date: Self.date(28, 9).addingTimeInterval(-30 * 86400), timed: true)
        #expect(Self.target(.tomorrow, overdue) == ReminderDue(date: Self.date(2, 9), timed: true), "from today, not from the old date")
    }

    @Test func theWeekendAndNextWeekAcrossTheWeekend() {
        let due = ReminderDue(date: Self.date(1, 9), timed: true)
        // Saturday 5 December: the weekend is a week on, as in Mail; next week is Monday the 7th.
        #expect(Self.target(.weekend, due, now: Self.date(5, 10)).date == Self.date(12, 9))
        #expect(Self.target(.nextWeek, due, now: Self.date(5, 10)).date == Self.date(7, 9))
        // Sunday 6 December: next week is tomorrow; the weekend is the next Saturday.
        #expect(Self.target(.nextWeek, due, now: Self.date(6, 10)).date == Self.date(7, 9))
        #expect(Self.target(.weekend, due, now: Self.date(6, 10)).date == Self.date(12, 9))
        // Monday 7 December: next week is the Monday after.
        #expect(Self.target(.nextWeek, due, now: Self.date(7, 10)).date == Self.date(14, 9))
        // Friday 4 December, late: tomorrow is Saturday.
        #expect(Self.target(.tomorrow, due, now: Self.date(4, 22)).date == Self.date(5, 9))
    }

    @Test func after1730TheChoicesStartAtTomorrow() {
        #expect(ReminderLaterPlan.choices(now: Self.date(1, 17, 29), calendar: Self.cal) == [.evening, .tomorrow, .weekend, .nextWeek])
        #expect(ReminderLaterPlan.choices(now: Self.date(1, 17, 30), calendar: Self.cal) == [.tomorrow, .weekend, .nextWeek])
        #expect(ReminderLaterPlan.choices(now: Self.date(1, 23, 0), calendar: Self.cal) == [.tomorrow, .weekend, .nextWeek])
        #expect(ReminderLater(number: 2) == .tomorrow && ReminderLater(number: 5) == nil && ReminderLater.day(Self.now).number == nil)
    }

    @Test func aRepeatMovesOnlyWhenNoOccurrenceIsSkipped() {
        let daily = RepeatRule(.daily)
        let due = Self.date(1, 8)
        func safe(_ rule: RepeatRule?, to: Date, from: Date? = due) -> Bool {
            ReminderLaterPlan.repeatMovesSafely(rule, from: from, to: to, now: Self.now, calendar: Self.cal)
        }
        #expect(safe(daily, to: Self.date(1, 18)), "this evening")
        #expect(safe(daily, to: Self.date(2, 8)), "tomorrow: today's merges with tomorrow's")
        #expect(!safe(daily, to: Self.date(7, 8)), "next week would swallow six days")
        #expect(safe(daily, to: Self.date(2, 8), from: Self.date(1, 8).addingTimeInterval(-3 * 86400)), "overdue: from today")
        let weekdays = RepeatRule(.weekly, days: [2, 3, 4, 5, 6].map { RepeatRule.Day($0) })
        #expect(safe(weekdays, to: Self.date(2, 8)))
        #expect(!safe(weekdays, to: Self.date(5, 9)), "Wednesday comes first")
        let friday = Self.date(4, 8)
        #expect(safe(weekdays, to: Self.date(7, 8), from: friday), "Friday's to Monday skips nothing")
        #expect(!safe(RepeatRule(.weekly), to: Self.date(2, 8)), "a weekly rule without days follows the due date: the series would move")
        #expect(!safe(RepeatRule(.daily, interval: 2), to: Self.date(2, 8)))
        #expect(!safe(RepeatRule(.monthly, monthDays: [1]), to: Self.date(2, 8)))
        #expect(!safe(RepeatRule(.yearly), to: Self.date(2, 8)))
        #expect(!safe(nil, to: Self.date(2, 8)), "a rule that could not be read")
    }

    // MARK: The source, on an in-memory Reminders

    static let records = [
        ReminderRecord(id: "T-1", title: "Timed today", list: "Home", due: date(1, 15, 45), dueHasTime: true),
        ReminderRecord(id: "D-2", title: "Day only", list: "Home", due: date(1, 0), dueHasTime: false),
        ReminderRecord(id: "R-3", title: "Daily routine", list: "Home", due: date(1, 8), dueHasTime: true, repeatRule: RepeatRule(.daily)),
        ReminderRecord(id: "M-4", title: "Monthly bill", list: "Home", due: date(1, 9), dueHasTime: true, repeatRule: RepeatRule(.monthly)),
        ReminderRecord(id: "X-5", title: "Repeats, rule unknown", list: "Home", due: date(1, 9), repeats: true),
        ReminderRecord(id: "O-6", title: "Read-only", list: "Shared", due: date(1, 9), readOnly: true),
        ReminderRecord(id: "U-7", title: "No date", list: "Home"),
    ]

    @Test func laterMovesTheDueDateInRemindersAndUndoPutsItBackExactly() async throws {
        let store = InMemoryReminderStore(Self.records)
        let s = source(store)
        let move = try await s.later("T-1", .tomorrow, calendar: Self.cal)
        #expect(move.from == ReminderDue(date: Self.date(1, 15, 45), timed: true))
        #expect(move.to == ReminderDue(date: Self.date(2, 15, 45), timed: true))
        #expect(await store.writes == 1, "written to Reminders, so every device agrees")
        let moved = try #require(try await s.items().first { $0.id == "T-1" })
        #expect(moved.due == Timestamp(Self.date(2, 15, 45).timeIntervalSince1970) && moved.dueText == "tomorrow")
        #expect(moved.later == nil, "nothing is hidden in Counterphase")
        try await s.undoLater(move)
        let back = try #require(try await store.reminder(id: "T-1"))
        #expect(back.due == Self.date(1, 15, 45) && back.dueHasTime == true)
    }

    @Test func aDayOnlyReminderComesBackAsADayOnUndo() async throws {
        let store = InMemoryReminderStore(Self.records)
        let s = source(store)
        let move = try await s.later("D-2", .nextWeek, calendar: Self.cal)
        #expect(move.to == ReminderDue(date: Self.date(7, 8), timed: true))
        try await s.undoLater(move)
        let back = try #require(try await store.reminder(id: "D-2"))
        #expect(back.due == Self.date(1, 0) && back.dueHasTime == false)
        // An undated reminder gets a date, and Undo takes it away again.
        let undated = try await s.later("U-7", .weekend, calendar: Self.cal)
        #expect(undated.from == nil && undated.to == ReminderDue(date: Self.date(5, 9), timed: true))
        try await s.undoLater(undated)
        #expect(try await store.reminder(id: "U-7")?.due == nil)
    }

    @Test func aRepeatingReminderMovesOnlyThisOccurrenceOrIsLeftForReminders() async throws {
        let store = InMemoryReminderStore(Self.records)
        let s = source(store)
        let move = try await s.later("R-3", .tomorrow, calendar: Self.cal)
        #expect(move.to.date == Self.date(2, 8), "every day: tomorrow's occurrence")
        await #expect(throws: RemindersError.repeatsMoveInReminders) { try await s.later("R-3", .nextWeek, calendar: Self.cal) }
        await #expect(throws: RemindersError.repeatsMoveInReminders) { try await s.later("M-4", .tomorrow, calendar: Self.cal) }
        await #expect(throws: RemindersError.repeatsMoveInReminders) { try await s.later("X-5", .tomorrow, calendar: Self.cal) }
        #expect(await store.writes == 1, "only the safe move was written")
        #expect(try await store.reminder(id: "M-4")?.due == Self.date(1, 9))
        #expect(RemindersError.repeatsMoveInReminders.errorDescription == "Repeating reminders move in Reminders")
    }

    @Test func refusalsChangeNothing() async throws {
        let store = InMemoryReminderStore(Self.records)
        let s = source(store, now: Self.date(1, 19))
        await #expect(throws: RemindersError.readOnly) { try await s.later("O-6", .tomorrow, calendar: Self.cal) }
        await #expect(throws: RemindersError.invalidTime) { try await s.later("T-1", .evening, calendar: Self.cal) }
        await #expect(throws: RemindersError.invalidTime) { try await s.later("T-1", .day(Self.date(1, 0).addingTimeInterval(-86400)), calendar: Self.cal) }
        await #expect(throws: RemindersError.notFound) { try await s.later("NOPE", .tomorrow, calendar: Self.cal) }
        #expect(await store.writes == 0)
        await store.setDropWrites(true)
        await #expect(throws: RemindersError.notReadBack) { try await s.later("T-1", .tomorrow, calendar: Self.cal) }
    }

    @Test func theOldLocalSnoozesAreClearedSoNothingStaysHidden() async throws {
        let snoozes = MemorySnoozes()
        try snoozes.setSnooze(kind: RemindersSource.snoozeKind, key: "T-1", until: Timestamp(Self.date(3, 8).timeIntervalSince1970), now: 0)
        let s = source(InMemoryReminderStore(Self.records), snoozes: snoozes)
        let t = try #require(try await s.items().first { $0.id == "T-1" })
        #expect(t.later == nil && t.why == "Due today")
        #expect(try snoozes.snoozedKeys(kind: RemindersSource.snoozeKind, now: 0).isEmpty)
    }
}
