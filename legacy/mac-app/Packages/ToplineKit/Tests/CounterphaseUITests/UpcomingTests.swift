// Upcoming slice 1: day bucketing (month boundary, all-day events, recurring occurrences), the zoom levels per focus,
// the keys, clash detection, the reference-list heuristic and its override, the shelf cap, lazy reading ahead, the
// badge, and the cost of a focus move. Fixtures are invented (UpcomingFixtures); "now" is Tue 1 Dec 2026, 10:30 London.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct UpcomingBucketingTests {
    let cal = MailFixtures.clock.calendar
    let now = MailFixtures.now

    func date(_ days: Int, _ h: Int = 0, _ m: Int = 0) -> Date { UpcomingFixtures.at(days, h, m) }

    func build(_ events: [EventRecord], reminders: [ReminderItem] = [], parcels: [Tracker] = [], days: Int = 40) -> UpcomingIndex {
        UpcomingBuckets.build(events: events, reminders: reminders, parcels: parcels, now: now, days: days, calendar: cal)
    }

    @Test func daysRunFromTodayAcrossTheMonthBoundary() {
        let index = build([])
        let f = DateFormatter(); f.calendar = cal; f.timeZone = cal.timeZone; f.dateFormat = "yyyy-MM-dd"
        #expect(f.string(from: index.days[0].start) == "2026-12-01")
        #expect(f.string(from: index.days[30].start) == "2026-12-31")
        #expect(f.string(from: index.days[31].start) == "2027-01-01")
        #expect(index.days.map(\.offset) == Array(0..<40))
    }

    @Test func allDayEventsSitOnEveryDayTheyCoverAcrossAMonth() {
        // 31 December to 2 January inclusive: EventKit's end is the midnight after (exclusive).
        let trip = EventRecord(id: "TRIP", title: "Trip", start: UpcomingFixtures.day(30), end: UpcomingFixtures.day(33), allDay: true)
        let index = build([trip])
        let on = index.days.filter { $0.anyTime.contains { $0.id.hasPrefix("a:TRIP") } }.map(\.offset)
        #expect(on == [30, 31, 32])
        #expect(index.days[30].anyTime.first?.kind == .allDay)
        #expect(index.days[30].timed.isEmpty, "all-day is never timed")
        // An all-day event that began before today still shows today.
        let ongoing = EventRecord(id: "FEST", title: "Festival", start: UpcomingFixtures.day(-2), end: UpcomingFixtures.day(2), allDay: true)
        #expect(build([ongoing]).days.filter { !$0.anyTime.isEmpty }.map(\.offset) == [0, 1])
    }

    @Test func timedEventsSitOnTheirStartDayAndTheEndedOnesGo() {
        let late = EventRecord(id: "NYE", title: "Party", start: date(30, 23), end: date(31, 1))
        let ended = EventRecord(id: "EARLY", title: "Stand-up", start: date(0, 9), end: date(0, 9, 15))
        let running = EventRecord(id: "RUN", title: "Offsite", start: date(-1, 9), end: date(0, 17))
        let index = build([late, ended, running])
        #expect(index.days[30].timed.map(\.title) == ["Party"])
        #expect(index.days[31].timed.isEmpty)
        #expect(index.days[0].timed.map(\.title) == ["Offsite"], "ended events leave (no past); a running one stays on today")
    }

    @Test func recurringOccurrencesEachSitOnTheirOwnDay() {
        let index = build(UpcomingFixtures.events, days: 90)
        let sync = index.days.filter { $0.timed.contains { $0.title == "Team sync" } }.map(\.offset)
        #expect(sync == stride(from: 6, to: 90, by: 7).map { $0 })
        let ids = index.days[6].timed.map(\.id)
        #expect(Set(ids).count == ids.count)
    }

    @Test func remindersGoToTheirDayStillDueOrNowhere() {
        func r(_ id: String, due: Date?, later: Timestamp? = nil) -> ReminderItem {
            ReminderItem(id: id, title: id, list: "Home", due: due.map { Timestamp($0.timeIntervalSince1970) }, later: later)
        }
        let items = [r("OVERDUE", due: date(-3, 9)), r("TIMED", due: date(2, 16)), r("DATEONLY", due: date(2)),
                     r("EARLIER-TODAY", due: date(0, 8)), r("UNDATED", due: nil), r("SNOOZED", due: date(1, 9), later: 9_999_999_999)]
        let index = build([], reminders: items)
        #expect(index.stillDue.map(\.title) == ["OVERDUE"])
        #expect(index.stillDue.first?.overdue == true)
        #expect(index.days[2].timed.map(\.title) == ["TIMED"])
        #expect(index.days[2].anyTime.map(\.title) == ["DATEONLY"], "midnight means any time that day")
        #expect(index.days[0].timed.first { $0.title == "EARLIER-TODAY" }?.overdue == true)
        #expect(!index.days.contains { $0.items.contains { $0.title == "UNDATED" || $0.title == "SNOOZED" } })
    }

    @Test func parcelsSitOnTheirExpectedDayAndLateOnesAreStillDue() {
        var delivered = UpcomingFixtures.parcels[0]
        delivered.key = "T-DONE"; delivered.rank = 5
        let index = build([], parcels: UpcomingFixtures.parcels + [delivered])
        #expect(index.days[3].anyTime.map(\.title) == ["Walking boots"])
        #expect(index.days[8].anyTime.map(\.title) == ["Corner Bookshop"])
        #expect(index.stillDue.map(\.title) == ["Desk lamp"])
        #expect(!index.days.contains { $0.items.contains { $0.id == "p:T-DONE" } })
    }

    @Test func eventIDsMatchTheBriefsTravelKeys() {
        let index = build(UpcomingFixtures.events)
        let lunch = index.days[0].timed.first { $0.title == "Lunch with Noor" }
        #expect(lunch?.event.map { UpcomingFixtures.travel[$0.id] != nil } == true)
    }

    @Test func freeAfterTheLastEventBeforeTheEvening() {
        let index = build(UpcomingFixtures.events)
        let free = UpcomingBuckets.freeAfter(index.days[0], now: now, calendar: cal)
        #expect(free.map { UpcomingText.hm($0, calendar: cal) } == "16:00")
        #expect(UpcomingBuckets.freeAfter(index.days[3], now: now, calendar: cal) == nil, "Friday runs into the evening")
        #expect(UpcomingBuckets.freeAfter(index.days[4], now: now, calendar: cal) == nil, "an empty day says Nothing planned instead")
    }
}

@MainActor @Suite struct UpcomingClashTests {
    func item(_ id: String, _ start: Int, _ end: Int, kind: UpcomingKind = .event) -> UpcomingItem {
        UpcomingItem(id: id, kind: kind, title: id, start: start, end: end)
    }

    @Test func overlapsClashTouchingEndsDoNot() {
        let (ids, pairs) = UpcomingBuckets.clashPairs([item("A", 0, 60), item("B", 30, 90), item("C", 90, 120), item("D", 200, 260)])
        #expect(ids == ["A", "B"] && pairs == 1)
    }

    @Test func oneLongEventClashesWithEachInside() {
        let (ids, pairs) = UpcomingBuckets.clashPairs([item("DAY", 0, 600), item("X", 60, 120), item("Y", 300, 360)])
        #expect(ids == ["DAY", "X", "Y"] && pairs == 2)
    }

    @Test func remindersAndZeroLengthEventsNeverClash() {
        let r = UpcomingItem(id: "R", kind: .reminder, title: "R", start: 30)
        #expect(UpcomingBuckets.clashes([item("A", 0, 60), r, item("P", 30, 30)]).isEmpty)
    }

    @Test func theCrowdedFridayHasTwoClashes() {
        let index = UpcomingBuckets.build(events: UpcomingFixtures.events, reminders: [], parcels: [], now: MailFixtures.now, days: 7,
                                          calendar: MailFixtures.clock.calendar)
        let friday = index.days[3]
        #expect(friday.clashPairs == 2)
        #expect(friday.clashes.count == 4)
        #expect(friday.timed.filter { friday.clashes.contains($0.id) }.map(\.title).sorted()
                == ["1:1 with Sam", "Accessibility workshop", "Sprint planning", "Supplier call"])
        #expect(!index.days[4].hasClash && !index.days[0].hasClash)
    }
}

@MainActor @Suite struct UpcomingRunwayTests {
    let cal = MailFixtures.clock.calendar
    var today: Date { cal.startOfDay(for: MailFixtures.now) }

    @Test func zoomLevelsFollowTheFocus() {
        #expect(UpcomingRunway.zoom(offset: 0, focus: 0) == .full)
        #expect(UpcomingRunway.zoom(offset: 1, focus: 0) == .summary)
        #expect(UpcomingRunway.zoom(offset: 2, focus: 0) == .summary)
        #expect(UpcomingRunway.zoom(offset: 3, focus: 0) == .sliver)
        #expect(UpcomingRunway.zoom(offset: 0, focus: 3) == .sliver)
        #expect(UpcomingRunway.zoom(offset: 3, focus: 3) == .full)
        #expect(UpcomingRunway.zoom(offset: 5, focus: 3) == .summary)
    }

    @Test func todayFocusedThenAWeekThenWeekTilesToTheMonthEndThenMonths() {
        let slots = UpcomingRunway.slots(focus: 0, today: today, calendar: cal)
        let days = slots.compactMap { s -> String? in s.zoom.map { "\(s.start):\($0.rawValue)" } }
        #expect(days == ["0:full", "1:summary", "2:summary", "3:sliver", "4:sliver", "5:sliver", "6:sliver"])
        let tiles = slots.filter(\.isTile)
        // Tue 8 Dec is offset 7: weeks 8–13 Dec, 14–20, 21–27, 28–31; then January and February.
        #expect(tiles == [.week(start: 7, end: 13), .week(start: 13, end: 20), .week(start: 20, end: 27), .week(start: 27, end: 31),
                          .month(start: 31, end: 62), .month(start: 62, end: 90)])
        #expect(UpcomingText.weekRange(start: 7, end: 13, today: today, calendar: cal) == "8–13 Dec")
        #expect(UpcomingText.weekRange(start: 27, end: 31, today: today, calendar: cal) == "28–31 Dec")
        #expect(UpcomingText.monthName(start: 31, today: today, calendar: cal) == "January 2027")
        #expect(UpcomingRunway.horizon(slots) == 90)
    }

    @Test func aDistantFocusKeepsTodayAndTwoDaysBefore() {
        let slots = UpcomingRunway.slots(focus: 30, today: today, calendar: cal)
        let days = slots.filter { !$0.isTile }
        #expect(days.first == .day(offset: 0, zoom: .sliver), "today keeps its place at any distance")
        #expect(days.dropFirst().map(\.start) == Array(28...36))
        #expect(days.first { $0.zoom == .full }?.start == 30)
        // The month boundary: 31 Dec (focus) then 1 Jan; week tiles then run to the end of January.
        #expect(slots.filter(\.isTile).first == .week(start: 37, end: 41))
    }

    @Test func widthsGiveTheFocusAboutFortyPercent() {
        let w = UpcomingRunway.widths(UpcomingRunway.slots(focus: 0, today: today, calendar: cal))
        let total = w.full + 2 * w.summary + 4 * w.sliver + w.later
        #expect(abs(total - 1) < 0.0001)
        #expect(w.full > 0.37 && w.full < 0.45)
    }

    @Test func milestonesAndCounts() {
        let index = UpcomingBuckets.build(events: UpcomingFixtures.events, reminders: [], parcels: UpcomingFixtures.parcels,
                                          now: MailFixtures.now, days: 40, calendar: cal)
        let week = UpcomingSpan.summarise(index, from: 13, to: 20)
        #expect(UpcomingText.milestone(week.milestone!, today: today, calendar: cal) == "18th · Launch")
        #expect(week.countText == "2 events")
        #expect(UpcomingSpan.ordinal(1) == "1st" && UpcomingSpan.ordinal(22) == "22nd" && UpcomingSpan.ordinal(13) == "13th")
        #expect(UpcomingSpan.summarise(index, from: 35, to: 50).complete == false)
    }
}

@MainActor @Suite struct UpcomingModelTests {
    func model(roles: MemoryListRoles = MemoryListRoles()) async -> UpcomingModel {
        let m = UpcomingModel.fixtures(roles: roles)
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        return m
    }

    @Test func keysMoveTheFocusByDayAndWeekAndBackToToday() async {
        let m = await model()
        var shift = false
        m.shiftDown = { shift }
        #expect(m.focus == 0)
        #expect(m.handle(.left) && m.focus == 0, "no past")
        m.handle(.right)
        #expect(m.focus == 1)
        shift = true
        m.handle(.right)
        #expect(m.focus == 8)
        m.handle(.left)
        #expect(m.focus == 1)
        shift = false
        m.handle(.char("t"))
        #expect(m.focus == 0)
        #expect(m.slots.first { $0.zoom == .full }?.start == 0)
    }

    @Test func jAndKMoveWithinTheFocusedDayAndEnterOpens() async {
        let m = await model()
        var opened: [URL] = []
        m.openURL = { opened.append($0) }
        let rows = m.rows
        #expect(rows.first?.overdue == true, "today starts with Still due")
        m.handle(.char("j"))
        #expect(m.selectedID == rows[0].id)
        m.handle(.char("j")); m.handle(.char("j"))
        #expect(m.selectedID == rows[2].id)
        m.handle(.char("k"))
        #expect(m.selectedID == rows[1].id)
        // ↵ on an event with a meeting link opens the link.
        let call = try! #require(rows.first { $0.title == "Call with the builder" })
        m.select(call.id)
        m.handle(.enter)
        #expect(opened.last?.absoluteString == "https://meet.example.com/builder")
        // A focus move leaves the selection behind; Esc clears it.
        m.handle(.char("j"))
        m.handle(.right)
        #expect(m.selectedID == nil)
        m.handle(.char("j"))
        #expect(m.handle(.escape) && m.selectedID == nil)
        #expect(!m.handle(.escape))
    }

    @Test func reminderKeysKeepTheirMeaning() async {
        let m = await model()
        let plumber = try! #require(m.rows.first { $0.reminder?.id == "R-PLUMBER" })
        m.select(plumber.id)
        #expect(m.reminders.current?.id == "R-PLUMBER", "Summarise and ⇧T act on the selected reminder")
        m.handle(.char("x"))
        await m.reminders.pending?.value
        await m.settle()
        #expect(m.reminders.status == "Completed · Z to undo")
        #expect(!m.rows.contains { $0.reminder?.id == "R-PLUMBER" })
        m.handle(.char("z"))
        await m.reminders.pending?.value
        await m.settle()
        #expect(m.rows.contains { $0.reminder?.id == "R-PLUMBER" })
        // L then 1–4, through the shell's routing.
        let slides = try! #require(m.rows.first { $0.reminder?.id == "R-SLIDES" })
        m.select(slides.id)
        m.handle(.char("l"))
        #expect(m.reminders.choosingLater)
        m.handle(.char("2"))
        await m.reminders.pending?.value
        await m.settle()
        #expect(m.reminders.status.hasPrefix("Moved to"), "Later moves the date in Reminders")
        #expect(!m.rows.contains { $0.reminder?.id == "R-SLIDES" })
    }

    @Test func shellRoutesUpcomingKeysAndRespectsTheTypingGuard() async {
        let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        let shell = ShellModel.fixtures(tab: .reminders, reminders: reminders)
        await reminders.refresh(requestAccess: true)
        await shell.upcoming.start()
        await shell.upcoming.settle()
        shell.upcoming.shiftDown = { false }
        #expect(shell.tab.title == "Agenda")
        #expect(!shell.handlePlain(.right, textHasKeyboard: true), "typing in a field: arrows are text")
        #expect(shell.upcoming.focus == 0)
        #expect(shell.handlePlain(.right, textHasKeyboard: false))
        #expect(shell.upcoming.focus == 1)
        #expect(shell.status.hasPrefix("Wed 2 Dec"))
        #expect(shell.keyHints.first?.0 == "J K" && shell.keyHints.contains { $0.0 == "← →" })
        shell.handle(.char("1"))
        #expect(shell.tab == .brief)
        shell.handle(.char("3"))
        #expect(shell.tab == .reminders)
    }

    @Test func openingATileExpandsIt() async {
        let m = await model()
        let week = try! #require(m.slots.first { if case .week = $0 { true } else { false } })
        m.openTile(week)
        #expect(m.focus == week.start)
        #expect(m.slots.first { $0.zoom == .full }?.start == week.start)
    }

    @Test func readsLaterWeeksLazilyAsTheFocusMovesForward() async {
        let m = await model()
        #expect(m.index.loadedDays >= UpcomingModel.initialDays)
        let first = m.index.loadedDays
        m.setFocus(70)
        await m.settle()
        #expect(m.index.loadedDays > first)
        #expect(m.index.loadedDays >= UpcomingRunway.horizon(m.slots))
        #expect(m.day(74).anyTime.contains { $0.title == "Anniversary" })
        #expect(m.day(38).anyTime.contains { $0.title == "Ski trip" } && m.day(40).anyTime.contains { $0.title == "Ski trip" })
    }

    @Test func withoutCalendarTheRunwayStillShowsRemindersAndParcels() async {
        let m = UpcomingModel.fixtures(calendarPermission: .denied)
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        #expect(m.calendarState == .unavailable(UpcomingModel.calendarOffText))
        #expect(m.day(3).anyTime.contains { $0.title == "Walking boots" })
        #expect(m.day(3).timed.contains { $0.reminder?.id == "R-PRESENT" })
        #expect(!m.day(3).timed.contains { $0.kind == .event })
    }

    @Test func withoutCalendarCounterphaseLocalEventsStillShowBesideTheLine() async {
        let m = UpcomingModel.fixtures(calendarPermission: .denied)
        m.loadLocalEvents = { from, _ in
            let start = from.addingTimeInterval(2 * 86400 + 10 * 3600)
            return [EventRecord(id: LocalCalendar.idPrefix + "L1", title: "Screenshot sync", start: start, end: start.addingTimeInterval(3600),
                                calendar: LocalCalendar.name, colour: LocalCalendar.colour)]
        }
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        #expect(m.calendarState == .unavailable(UpcomingModel.calendarOffText))
        #expect(m.day(2).timed.contains { $0.kind == .event && $0.title == "Screenshot sync" })
    }

    @Test func badgeCountsDueTodayAndOverdue() async {
        let m = await model()
        // Overdue: insurance, pension; today: plumber, slides, plants (the library books are snoozed).
        #expect(m.dueCount == 5)
    }

    @Test func revealFocusesAReminderFromTheBrief() async {
        let m = await model()
        m.reveal(reminderID: "R-PRESENT")
        #expect(m.focus == 3 && m.selected?.reminder?.id == "R-PRESENT")
    }
}

@MainActor @Suite struct UpcomingReferenceListTests {
    let now = Timestamp(MailFixtures.now.timeIntervalSince1970)

    func items() async -> [ReminderItem] {
        let r = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        await r.refresh(requestAccess: true)
        return r.items
    }

    @Test func theHeuristicFindsCollectionsNotTasks() async {
        let all = await items()
        #expect(ReferenceLists.candidates(all, now: now) == ["Bucket List", "Films to watch", "Hikes"],
                "Ideas is large and undated but had something added two days ago; Shopping and Someday are small")
        // A repeating item makes it a task list.
        var withRepeat = all
        if let i = withRepeat.firstIndex(where: { $0.list == "Hikes" }) { withRepeat[i].repeats = true }
        #expect(!ReferenceLists.candidates(withRepeat, now: now).contains("Hikes"))
        // Mostly dated is not a collection.
        var dated = all
        for i in dated.indices where dated[i].list == "Films to watch" { dated[i].due = now + 86400 }
        #expect(!ReferenceLists.candidates(dated, now: now).contains("Films to watch"))
    }

    @Test func oneClickConfirmsNotThisOneOverridesAndTheCardGoes() async {
        let roles = MemoryListRoles()
        let m = UpcomingModel.fixtures(roles: roles)
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        #expect(m.suggestion == ["Bucket List", "Films to watch", "Hikes"])
        #expect(m.keptAside.isEmpty, "a suggestion alone changes nothing")
        m.notThisOne("Hikes")
        #expect(roles.roles["Hikes"] == .task && m.suggestion == ["Bucket List", "Films to watch"])
        m.keepAside()
        #expect(m.suggestion.isEmpty && roles.suggestionDone)
        #expect(m.keptAside == ["Bucket List", "Films to watch"])
        #expect(!m.shelf.visible.contains { $0.list == "Bucket List" || $0.list == "Films to watch" })
        // A dated item in a reference list still shows on its day (18 December, the Launch day).
        await m.settle()
        #expect(m.day(17).anyTime.contains { $0.title == "See the northern lights" })
        // Bring back: a task list again.
        m.bringBack("Films to watch")
        #expect(m.keptAside == ["Bucket List"] && roles.roles["Films to watch"] == .task)
        #expect(m.suggestion.isEmpty, "the card never returns once answered")
    }

    @Test func dismissLeavesListsAlone() async {
        let roles = MemoryListRoles()
        let m = UpcomingModel.fixtures(roles: roles)
        await m.reminders.refresh(requestAccess: true)
        m.dismissSuggestion()
        #expect(m.suggestion.isEmpty && m.keptAside.isEmpty && roles.suggestionDone)
    }

    @Test func rolesPersistInDefaults() {
        let suite = "counterphase.tests.upcoming.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let a = DefaultsListRoles(defaults: defaults)
        a.setRole(.reference, for: "Hikes")
        a.suggestionDone = true
        let b = DefaultsListRoles(defaults: defaults)
        #expect(b.roles == ["Hikes": .reference] && b.suggestionDone)
        b.setRole(nil, for: "Hikes")
        #expect(DefaultsListRoles(defaults: defaults).roles.isEmpty)
    }

    @Test func theShelfShowsSevenNewestAndCountsTheRest() {
        let items = (0..<12).map { n in
            ReminderItem(id: "U\(n)", title: "Task \(n)", list: "Home", created: now - n * 3600)
        } + [ReminderItem(id: "DATED", title: "Dated", list: "Home", due: now + 86400),
             ReminderItem(id: "SNOOZED", title: "Snoozed", list: "Home", later: now + 86400),
             ReminderItem(id: "REF", title: "Kyoto", list: "Bucket List")]
        let shelf = NoDateShelf.build(items, roles: ["Bucket List": .reference])
        #expect(shelf.visible.count == 7 && shelf.more == 5)
        #expect(shelf.visible.map(\.id) == (0..<7).map { "U\($0)" }, "newest first")
        #expect(NoDateShelf.build(Array(items.prefix(3)), roles: [:]).more == 0)
    }
}

@MainActor @Suite struct UpcomingPerformanceTests {
    /// A heavy calendar: 30 events a day for five weeks, plus the fixtures' reminders.
    static func heavyEvents() -> [EventRecord] {
        (0..<35).flatMap { d in
            (0..<30).map { n in
                UpcomingFixtures.event("H-\(d)-\(n)", "Busy \(n)", d, 7 + n / 3, (n % 3) * 20, minutes: 45)
            }
        }
    }

    @Test func aFocusMoveCostsWellUnderAFrame() async {
        let m = UpcomingModel.fixtures(events: Self.heavyEvents())
        await m.reminders.refresh(requestAccess: true)
        let clock = ContinuousClock()
        let reminders = m.reminders.items, events = Self.heavyEvents(), cal = MailFixtures.clock.calendar
        let build = clock.measure {
            _ = UpcomingBuckets.build(events: events, reminders: reminders, parcels: UpcomingFixtures.parcels, now: MailFixtures.now,
                                      days: 35, calendar: cal)
        }
        let first = await clock.measure { await m.start(); await m.settle() }
        #expect(m.index.days[3].timed.filter { $0.kind == .event }.count == 30)
        m.loadEvents = nil      // measure the model's work, not the read ahead
        var worst = Duration.zero
        let moves = 300
        let total = clock.measure {
            for n in 0..<moves {
                let t = clock.measure {
                    m.moveFocus(by: n % 20 < 10 ? 1 : -1)
                    _ = m.slots.filter(\.isTile).map { m.span($0) }        // what the Later column reads
                    _ = m.rows
                }
                worst = max(worst, t)
            }
        }
        let average = total / moves
        print("Upcoming timing: bucketing 1,050 events \(build) (off the main thread); first show with reads \(first); "
              + "focus move average \(average), worst \(worst) over \(moves) moves")
        #expect(average < .milliseconds(16))
        #expect(worst < .milliseconds(16))
    }
}
