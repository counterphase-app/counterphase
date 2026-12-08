// Upcoming's Show completed (3 December 2026): the toggle (off by default, remembered), placement of ticked-off
// reminders by due day or completion day, the Completed section's groups and cap, un-tick with undo, the Brief and the
// badge never counting completed items, and completed reminders read only while the toggle is on. Fixtures are
// invented (UpcomingFixtures.completedRecords); "now" is Tue 1 Dec 2026, 10:30 London.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct UpcomingCompletedTests {
    let cal = MailFixtures.clock.calendar
    let now = MailFixtures.now

    func ts(_ d: Date) -> Timestamp { Timestamp(d.timeIntervalSince1970) }
    func at(_ days: Int, _ h: Int = 0, _ m: Int = 0) -> Date { UpcomingFixtures.at(days, h, m) }

    /// Upcoming over its own in-memory store, so the test can count reads of completed reminders.
    func harness(roles: MemoryListRoles = MemoryListRoles(), records: [ReminderRecord] = UpcomingFixtures.reminderRecords)
        async -> (UpcomingModel, InMemoryReminderStore) {
        let store = InMemoryReminderStore(records, clock: { MailFixtures.now })
        let source = RemindersSource(store: store, snoozes: MemorySnoozes(), timeZone: cal.timeZone, clock: { MailFixtures.now })
        let reminders = RemindersViewModel(source: source, now: { MailFixtures.now }, calendar: cal, openURL: { _ in })
        let m = UpcomingModel.fixtures(reminders: reminders, roles: roles)
        await reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        return (m, store)
    }

    func done(_ id: String, due: Date?, at doneAt: Date) -> CompletedReminder {
        CompletedReminder(item: ReminderItem(id: id, title: id, list: "Home", due: due.map(ts)), completed: ts(doneAt))
    }

    // MARK: The toggle

    @Test func theToggleIsOffByDefaultAndPersists() async {
        let suite = "counterphase.tests.upcoming.completed.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let a = DefaultsListRoles(defaults: defaults)
        #expect(!a.showCompleted && a.completedPlacement == .both, "off by default; Both once switched on")
        #expect(!MemoryListRoles().showCompleted)

        let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        let m = UpcomingModel(reminders: reminders, roles: a, calendar: cal, now: { MailFixtures.now }, openURL: { _ in })
        #expect(!m.showCompleted && !reminders.wantsCompleted)
        m.setShowCompleted(true)
        m.setCompletedPlacement(.inPlace)
        await m.settle()
        let b = DefaultsListRoles(defaults: defaults)
        #expect(b.showCompleted && b.completedPlacement == .inPlace)
        let again = UpcomingModel(reminders: RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords), roles: b,
                                  calendar: cal, now: { MailFixtures.now }, openURL: { _ in })
        #expect(again.showCompleted && again.completedPlacement == .inPlace && again.reminders.wantsCompleted)
    }

    @Test func shiftHTogglesAndTheMenuChoiceSwitchesItOn() async {
        let (m, _) = await harness()
        #expect(m.handle(.char("H")))
        await m.settle()
        #expect(m.showCompleted)
        #expect(m.handle(.char("H")))
        await m.settle()
        #expect(!m.showCompleted && m.index.days[0].items.allSatisfy { !$0.isPast })
        m.setCompletedPlacement(.section)
        await m.settle()
        #expect(m.showCompleted && m.completedPlacement == .section)
    }

    // MARK: Placement

    @Test func completedItemsArePlacedByDueDayOrCompletionDay() {
        let completed = [
            done("DUE-THU", due: at(2, 16), at: at(0, 9)),          // ticked early: Thursday, at its time
            done("DUE-THU-DAY", due: at(2), at: at(0, 9)),           // date only: Thursday, any time
            done("NO-DATE-TODAY", due: nil, at: at(0, 8)),           // no date: the day it was done
            done("NO-DATE-YESTERDAY", due: nil, at: at(-1, 8)),      // done on an earlier day: Completed section only
            done("OVERDUE-CLEARED", due: at(-3, 9), at: at(0, 7)),   // due earlier, done today: under "Still due"
            done("OVERDUE-OLD", due: at(-3, 9), at: at(-2, 7)),      // due and done earlier: section only
        ]
        let index = UpcomingBuckets.build(events: [], reminders: [], parcels: [], now: now, days: 10, calendar: cal, completed: completed)
        #expect(index.days[2].timed.map(\.title) == ["DUE-THU"])
        #expect(index.days[2].timed.first?.isDone == true)
        #expect(index.days[2].anyTime.map(\.title) == ["DUE-THU-DAY"])
        #expect(index.days[0].anyTime.map(\.title) == ["NO-DATE-TODAY"])
        #expect(index.stillDueDone.map(\.title) == ["OVERDUE-CLEARED"])
        #expect(index.stillDue.isEmpty, "a cleared item never counts as still due")
        let everywhere = index.days.flatMap(\.items).map(\.title) + index.stillDueDone.map(\.title)
        #expect(!everywhere.contains("NO-DATE-YESTERDAY") && !everywhere.contains("OVERDUE-OLD"))
        // Ticked-off items never count, never make a milestone.
        #expect(UpcomingSpan.summarise(index, from: 0, to: 10).isEmpty)
        #expect(UpcomingSpan.summarise(index, from: 0, to: 10).milestone == nil)
    }

    @Test func doneItemsFollowTheOpenOnesInTheAnyTimeTray() {
        let open = ReminderItem(id: "Z-OPEN", title: "Z open", list: "Home", due: ts(at(2)))
        let index = UpcomingBuckets.build(events: [], reminders: [open], parcels: [], now: now, days: 5, calendar: cal,
                                          completed: [done("A-DONE", due: at(2), at: at(0, 9))])
        #expect(index.days[2].anyTime.map(\.title) == ["Z open", "A-DONE"])
    }

    @Test func todaysEndedEventsAreDimmedNotStruckAndNeverClash() {
        let ended = EventRecord(id: "STANDUP", title: "Stand-up", start: at(0, 9), end: at(0, 9, 15))
        let overlap = EventRecord(id: "EARLY", title: "Early call", start: at(0, 9), end: at(0, 9, 30))
        let yesterday = EventRecord(id: "OLD", title: "Yesterday", start: at(-1, 9), end: at(-1, 10))
        let later = EventRecord(id: "LATER", title: "Review", start: at(0, 14), end: at(0, 15))
        let off = UpcomingBuckets.build(events: [ended, later], reminders: [], parcels: [], now: now, days: 3, calendar: cal)
        #expect(off.days[0].timed.map(\.title) == ["Review"], "off: no past")
        let on = UpcomingBuckets.build(events: [ended, overlap, yesterday, later], reminders: [], parcels: [], now: now, days: 3,
                                       calendar: cal, showEnded: true)
        #expect(on.days[0].timed.map(\.title) == ["Early call", "Stand-up", "Review"])
        let standup = on.days[0].timed.first { $0.title == "Stand-up" }
        #expect(standup?.ended == true && standup?.isDone == false, "dimmed, not struck through")
        #expect(!on.days[0].hasClash, "ended events never clash")
        #expect(UpcomingSpan.summarise(on, from: 0, to: 1).events == 1)
    }

    @Test func theModelPlacesTheFixturesInPlace() async {
        let (m, _) = await harness()
        m.setShowCompleted(true)
        await m.settle()
        let today = m.rows(for: 0)
        #expect(today.contains { $0.title == "Pick up the dry cleaning" && $0.isDone && $0.start != nil })
        #expect(today.contains { $0.title == "Text Noor about lunch" && $0.isDone && $0.start == nil })
        #expect(m.index.stillDueDone.map(\.title) == ["Pay the parking fine"])
        #expect(m.day(2).anyTime.contains { $0.title == "Book the train tickets" && $0.isDone })
        #expect(today.contains { $0.title == "Stand-up" && $0.ended }, "today's ended stand-up is back, dimmed")
        #expect(!m.index.days.flatMap(\.items).contains { $0.title == "Put out the recycling" })

        m.setCompletedPlacement(.section)
        await m.settle()
        #expect(!m.rows(for: 0).contains { $0.isPast }, "section only: nothing struck through on the runway")
        #expect(m.completedSection.count == 7)
    }

    // MARK: The Completed section

    @Test func theCompletedSectionGroupsNewestFirstAndCaps() {
        // Tue 1 Dec: this week began Mon 30 Nov.
        let items = [done("TODAY-1", due: nil, at: at(0, 8)), done("TODAY-2", due: nil, at: at(0, 9)),
                     done("MONDAY", due: nil, at: at(-1, 18)), done("LAST-THU", due: nil, at: at(-5, 9)),
                     done("TWO-WEEKS", due: nil, at: at(-13, 9)), done("TOO-OLD", due: nil, at: at(-14, 9))]
        let s = CompletedSection.build(items, now: now, calendar: cal)
        #expect(s.groups.map(\.title) == ["Today", "This week", "Older"])
        #expect(s.groups[0].items.map(\.id) == ["TODAY-2", "TODAY-1"], "newest first")
        #expect(s.groups[1].items.map(\.id) == ["MONDAY"])
        #expect(s.groups[2].items.map(\.id) == ["LAST-THU", "TWO-WEEKS"], "capped at 14 days")
        #expect(s.more == 0)

        let many = (0..<12).map { done("D\($0)", due: nil, at: at(0, 9).addingTimeInterval(-Double($0) * 3600)) }
            + [done("MON", due: nil, at: at(-1, 9))]
        let capped = CompletedSection.build(many, now: now, calendar: cal)
        #expect(capped.groups.map(\.title) == ["Today"] && capped.groups[0].items.count == CompletedSection.cap)
        #expect(capped.more == 13 - CompletedSection.cap)
        let all = CompletedSection.build(many, now: now, calendar: cal, expanded: true)
        #expect(all.more == 0 && all.count == 13 && all.groups.map(\.title) == ["Today", "This week"])
    }

    @Test func showMoreExpandsTheSection() async {
        var records = UpcomingFixtures.reminderRecords
        for n in 0..<10 {
            records.append(ReminderRecord(id: "R-EXTRA-\(n)", title: "Extra \(n)", list: "Home", completed: true,
                                          completedAt: at(-2, 9).addingTimeInterval(Double(n) * 60)))
        }
        let (m, _) = await harness(records: records)
        m.setShowCompleted(true)
        await m.settle()
        #expect(m.completedSection.more == 17 - CompletedSection.cap)
        m.toggleCompletedExpanded()
        #expect(m.completedSection.more == 0 && m.completedSection.count == 17)
    }

    // MARK: Un-tick

    @Test func unTickReopensAndZTicksItOffAgain() async {
        let (m, store) = await harness()
        m.setShowCompleted(true)
        await m.settle()
        let row = try! #require(m.rows(for: 0).first { $0.title == "Pick up the dry cleaning" })
        m.select(row.id)
        #expect(m.handle(.char("x")), "X on a ticked-off row un-ticks it")
        await m.reminders.pending?.value
        await m.settle()
        #expect(await store.records.first { $0.id == "R-DONE-CLEANING" }?.completed == false)
        #expect(m.reminders.items.contains { $0.id == "R-DONE-CLEANING" })
        #expect(m.rows(for: 0).contains { $0.id == "r:R-DONE-CLEANING" && !$0.isDone }, "back as an open reminder")
        #expect(m.selectedID == "r:R-DONE-CLEANING", "the selection follows it")
        #expect(m.reminders.undoStep == .recomplete(id: "R-DONE-CLEANING"))

        m.undo()
        await m.reminders.pending?.value
        await m.settle()
        #expect(await store.records.first { $0.id == "R-DONE-CLEANING" }?.completed == true)
        #expect(m.rows(for: 0).contains { $0.id == "c:R-DONE-CLEANING" && $0.isDone })
        #expect(m.reminders.status == "Undone")
    }

    @Test func tickingOffWithTheToggleOnStrikesItThroughInPlace() async {
        let (m, _) = await harness()
        m.setShowCompleted(true)
        await m.settle()
        let slides = try! #require(m.rows(for: 0).first { $0.title == "Send the workshop slides to Priya" })
        m.select(slides.id)
        m.complete()
        await m.reminders.pending?.value
        await m.settle()
        #expect(m.rows(for: 0).contains { $0.id == "c:R-SLIDES" && $0.isDone })
        #expect(m.selectedID == "c:R-SLIDES")
        #expect(m.completedSection.groups.first?.items.first?.id == "R-SLIDES", "newest first in the section")
    }

    // MARK: Counts

    @Test func badgesAndTheBriefExcludeCompletedItems() async throws {
        let (m, _) = await harness()
        let before = m.dueCount
        let counts = UpcomingSpan.summarise(m.index, from: 0, to: 1).countText, status = m.statusLine(for: 0)
        m.setShowCompleted(true)
        await m.settle()
        #expect(!m.reminders.completed.isEmpty)
        #expect(m.dueCount == before, "the badge counts open reminders only")
        #expect(!m.reminders.items.contains { $0.id.hasPrefix("R-DONE") }, "the Brief reads `items`, which are open only")
        #expect(m.rows(for: 0).contains { $0.isPast }, "struck-through and ended rows are showing")
        #expect(UpcomingSpan.summarise(m.index, from: 0, to: 1).countText == counts, "the day's counts are unchanged")
        #expect(m.statusLine(for: 0) == status)

        // Through the runtime: the Brief's inputs never carry a completed reminder.
        let h = try SourcesHarness()
        try await h.reminders.replace([ReminderRecord(id: "R-1", title: "Water the seedlings", list: "Home"),
                                       ReminderRecord(id: "R-2", title: "Mend the fence", list: "Home", completed: true,
                                                      completedAt: SourcesHarness.now.addingTimeInterval(-600))])
        await h.started()
        h.runtime.shell.upcoming.setShowCompleted(true)
        await h.runtime.shell.upcoming.settle()
        await h.runtime.shell.reminders.refresh()
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.shell.reminders.completed.map(\.id) == ["R-2"])
        h.runtime.shell.upcoming.setShowCompleted(false)          // leave the shared defaults as they were
        #expect(h.runtime.shell.brief.inputs.reminders.map { $0.title } == ["Water the seedlings"])
    }

    // MARK: Light reads

    @Test func completedRemindersAreReadOnlyWhileTheToggleIsOn() async {
        let (m, store) = await harness()
        #expect(await store.completedReads == 0, "off: never read")
        await m.reminders.refresh()
        #expect(await store.completedReads == 0)
        m.setShowCompleted(true)
        await m.settle()
        #expect(await store.completedReads == 1)
        #expect(m.reminders.completed.map(\.id).contains("R-DONE-CLEANING"))
        #expect(!m.reminders.completed.contains { $0.id == "R-DONE-GYM" }, "older than 14 days")
        await m.reminders.refresh()
        #expect(await store.completedReads == 2, "on: every read of Reminders includes them")
        m.setShowCompleted(false)
        await m.settle()
        #expect(m.reminders.completed.isEmpty)
        await m.reminders.refresh()
        #expect(await store.completedReads == 2, "off again: no more reads")
    }
}
