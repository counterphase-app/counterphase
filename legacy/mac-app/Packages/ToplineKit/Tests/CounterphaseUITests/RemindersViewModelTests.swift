// The Reminders tab's rows, keys, undo and access states, on synthetic reminders in memory.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct RemindersViewModelTests {
    final class Opened: @unchecked Sendable { var urls: [URL] = [] }

    func model(_ store: InMemoryReminderStore? = nil, opened: Opened = Opened()) -> (RemindersViewModel, InMemoryReminderStore) {
        let store = store ?? InMemoryReminderStore(ReminderFixtures.records)
        let snoozes = MemorySnoozes()
        let clock = MailFixtures.clock
        let source = RemindersSource(store: store, snoozes: snoozes, timeZone: clock.calendar.timeZone, clock: { MailFixtures.now })
        return (RemindersViewModel(source: source, now: { MailFixtures.now }, calendar: clock.calendar, openURL: { opened.urls.append($0) }), store)
    }

    func ready(_ opened: Opened = Opened()) async -> (RemindersViewModel, InMemoryReminderStore) {
        let (m, s) = model(opened: opened)
        await m.refresh(requestAccess: true)
        return (m, s)
    }

    @Test func rowsFollowThePrototypeHierarchy() async {
        let (m, _) = await ready()
        #expect(m.phase == .ready)
        #expect(m.rows.map(\.id) == [
            "h:new", "r:R-INSURANCE", "r:R-PLANTS", "r:R-PLUMBER", "r:R-SLIDES",
            "h:recent", "r:R-LIBRARY", "r:R-DENTIST", "r:R-WINDOWS", "r:R-PRESENT",
            "g:rem:earlier",
            "h:rest", "g:rem:Shopping", "g:rem:Someday",
        ], "nothing is hidden by a local Later any more")
        let earlier = m.rows.first { $0.id == "g:rem:earlier" }?.group
        #expect(earlier?.items.map(\.id) == ["R-PENSION", "R-LEASE", "R-BAKERY"])
        #expect(earlier?.peek == "3 long overdue, high priority or just added · still wanted?")
        let shopping = m.rows.first { $0.id == "g:rem:Shopping" }?.group
        #expect(shopping?.peek == "Coffee beans, Olive oil, AA batteries")
        #expect(m.selectedID == "r:R-INSURANCE")
    }

    @Test func tilesCarryTheirReasonOnlyWhenItAddsInformation() async {
        let (m, _) = await ready()
        let overdue = m.rows.first { $0.id == "r:R-INSURANCE" }!.item!
        #expect(overdue.dueText == "yesterday")
        #expect(overdue.rank == 0)
        #expect(ReminderTile.showsWhy(overdue), "Overdue since yesterday says more than the pill")
        let today = m.rows.first { $0.id == "r:R-PLUMBER" }!.item!
        #expect(today.why == "Due today")
        #expect(!ReminderTile.showsWhy(today), "the pill says today")
        var thursday = m.rows.first { $0.id == "r:R-DENTIST" }!.item!
        #expect(thursday.why == "Due Thursday")
        #expect(!ReminderTile.showsWhy(thursday), "the pill already says when")
        thursday.why = ""
        #expect(!ReminderTile.showsWhy(thursday))
    }

    @Test func emptyAndHeldOnlyFeeds() {
        let held = ReminderItem(id: "x", title: "Held", list: "", tier: .held)
        let rows = RemindersFeed.build(items: [held], expanded: ["rem:"])
        #expect(rows.map(\.id) == ["h:new", "h:rest", "g:rem:", "r:rem::x"])
        #expect(rows.first?.kind == .head(.dueNow, empty: "Nothing is due today."))
        #expect(rows[2].group?.label == "No list")
        #expect(RemindersFeed.build(items: [], expanded: []).map(\.id) == ["h:new"])
    }

    @Test func keysMoveOpenAndToggleGroups() async {
        let opened = Opened()
        let (m, _) = await ready(opened)
        #expect(m.handle(.char("j")))
        #expect(m.selectedID == "r:R-PLANTS")
        m.handle(.char("k")); m.handle(.up)
        #expect(m.selectedID == "r:R-INSURANCE", "nothing selectable above the first tile")
        m.handle(.enter)
        #expect(opened.urls.map(\.absoluteString) == ["x-apple-reminderkit://REMCDReminder/R-INSURANCE"])
        #expect(m.status == "Opened in Reminders")
        for _ in 0..<8 { m.handle(.char("j")) }
        #expect(m.selectedID == "g:rem:earlier", "J skips the section headers")
        m.handle(.enter)
        #expect(m.expanded == ["rem:earlier"])
        #expect(m.rows.contains { $0.id == "r:rem:earlier:R-PENSION" })
        m.handle(.left)
        #expect(m.expanded.isEmpty)
        m.handle(.right)
        #expect(m.expanded == ["rem:earlier"])
        #expect(m.handle(.char("q")) == false, "other keys are the shell's")
    }

    @Test func completeThenUndoReopens() async throws {
        let (m, store) = await ready()
        m.select("r:R-PLUMBER")
        m.handle(.char("x"))
        await m.pending?.value
        #expect(m.status == "Completed · Z to undo")
        #expect(!m.items.contains { $0.id == "R-PLUMBER" })
        #expect(await store.records.first { $0.id == "R-PLUMBER" }?.completed == true)
        #expect(m.selectedID == "r:R-SLIDES", "the selection stays in place")
        m.handle(.char("z"))
        await m.pending?.value
        #expect(m.status == "Undone")
        #expect(m.items.contains { $0.id == "R-PLUMBER" })
        #expect(await store.records.first { $0.id == "R-PLUMBER" }?.completed == false)
        m.handle(.char("z"))
        #expect(m.status == "Nothing to undo")
    }

    @Test func completingARepeatingReminderCannotBeUndone() async {
        let (m, _) = await ready()
        m.select("r:R-PLANTS")
        m.handle(.char(" "))
        await m.pending?.value
        #expect(m.status.contains("repeats"))
        #expect(m.undoStep == nil)
        let next = m.rows.first { $0.id == "r:R-PLANTS" }
        #expect(next?.item?.dueText == "8 Dec", "next week's occurrence moves to This week")
        if case .compact = next?.kind {} else { Issue.record("expected a This week row") }
    }

    @Test func aFailedReadBackIsSaid() async {
        let store = InMemoryReminderStore(ReminderFixtures.records)
        await store.setDropWrites(true)
        let (m, _) = model(store)
        await m.refresh(requestAccess: true)
        m.handle(.char("x"))
        await m.pending?.value
        #expect(m.status == RemindersError.notReadBack.errorDescription)
        #expect(m.undoStep == nil)
    }

    @Test func laterMovesTheDueDateInRemindersAndUndoPutsItBack() async throws {
        let (m, store) = await ready()
        m.select("r:R-SLIDES")      // due today at 16:00
        m.handle(.char("l"))
        #expect(m.choosingLater)
        #expect(m.status == LaterChoice.reminderKeysHint)
        #expect(m.laterChoices.map(\.title) == ["This evening", "Tomorrow", "This weekend", "Next week"])
        #expect(m.laterChoices.map(\.when) == ["today 18:00", "Wed 2 Dec, 16:00", "Sat 5 Dec, 16:00", "Mon 7 Dec, 16:00"],
                "the time of day is kept")
        m.handle(.char("2"))
        #expect(!m.choosingLater)
        #expect(m.items.first { $0.id == "R-SLIDES" }?.dueText == "tomorrow", "the row moves at once")
        await m.pending?.value
        #expect(m.status == "Moved to Wed 2 Dec, 16:00 · Z to undo")
        #expect(await store.writes == 1, "written to Reminders")
        #expect(try await store.reminder(id: "R-SLIDES")?.due == ReminderFixtures.at(1, 16))
        #expect(m.laterNotice?.kind == .moved)
        m.handle(.char("z"))
        await m.pending?.value
        #expect(try await store.reminder(id: "R-SLIDES")?.due == ReminderFixtures.at(0, 16), "Undo puts the exact date back")
        #expect(m.items.first { $0.id == "R-SLIDES" }?.dueText == "today")
        #expect(m.laterNotice == nil)
        m.handle(.char("l"))
        m.handle(.escape)
        #expect(!m.choosingLater)
        #expect(m.status == "")
    }

    @Test func pickADayKeepsTheTime() async throws {
        let (m, store) = await ready()
        m.select("r:R-PLUMBER")     // today at 12:00
        m.handle(.char("l"))
        m.handle(.char("5"))
        #expect(m.choosingLater && m.pickingDay)
        #expect(!m.handle(.char("2")), "the day picker has the keyboard")
        m.later(on: ReminderFixtures.at(9, 0))
        await m.pending?.value
        #expect(try await store.reminder(id: "R-PLUMBER")?.due == ReminderFixtures.at(9, 12))
        #expect(!m.choosingLater && !m.pickingDay)
    }

    @Test func aRepeatingReminderIsLeftForRemindersWithOpenInReminders() async throws {
        let opened = Opened()
        let (m, store) = await ready(opened)
        m.select("r:R-PLANTS")      // repeats; its rule is not known here
        let before = m.items.first { $0.id == "R-PLANTS" }
        m.handle(.char("l"))
        m.handle(.char("2"))
        #expect(m.items.first { $0.id == "R-PLANTS" } == before, "a repeating one waits for Reminders")
        await m.pending?.value
        #expect(m.status == "Repeating reminders move in Reminders")
        #expect(await store.writes == 0)
        let notice = try #require(m.laterNotice)
        #expect(notice.kind == .repeats && notice.item.id == "R-PLANTS")
        m.openInReminders(notice.item)
        #expect(opened.urls == [RemindersSource.openURL("R-PLANTS")!])
    }

    @Test func after1730TheChooserStartsAtTomorrow() async {
        let clock = MailFixtures.clock
        let evening = clock.calendar.date(bySettingHour: 17, minute: 45, second: 0, of: MailFixtures.now)!
        let store = InMemoryReminderStore(ReminderFixtures.records)
        let source = RemindersSource(store: store, snoozes: MemorySnoozes(), timeZone: clock.calendar.timeZone, clock: { evening })
        let m = RemindersViewModel(source: source, now: { evening }, calendar: clock.calendar, openURL: { _ in })
        await m.refresh(requestAccess: true)
        m.select("r:R-SLIDES")
        m.handle(.char("l"))
        #expect(m.laterChoices.map(\.number) == [2, 3, 4])
        #expect(m.laterChoices.first?.title == "Tomorrow")
        m.handle(.char("1"))
        #expect(m.choosingLater, "1 (this evening) is not offered after 17:30")
        #expect(await store.writes == 0)
    }

    @Test func deniedAccessShowsTheNotice() async {
        let (m, store) = model(InMemoryReminderStore(ReminderFixtures.records, permission: .denied))
        #expect(m.phase == .loading)
        #expect(m.rows.first?.kind == .head(.dueNow, empty: "Reading Reminders…"))
        await m.start()
        #expect(m.phase == .denied)
        #expect(m.rows.map(\.id) == ["h:new"])
        #expect(m.rows.first?.kind == .head(.dueNow, empty: "Reminders access is not granted. Allow Counterphase in System Settings → Privacy & Security → Reminders."))
        #expect(m.handle(.char("x")) == false, "nothing to complete")
        #expect(await store.requests == 0)
        // Granted later in System Settings: the next refresh reads.
        await store.setPermission(.granted)
        await m.refresh()
        #expect(m.phase == .ready)
        #expect(m.rows.count > 1)
    }

    @Test func firstLaunchAsksAndHandlesDenial() async {
        let (m, store) = model(InMemoryReminderStore(ReminderFixtures.records, permission: .notDetermined, grantOnRequest: false))
        await m.refresh(requestAccess: false)
        #expect(m.phase == .loading, "not asked yet")
        await m.start()
        #expect(await store.requests == 1)
        #expect(m.phase == .denied)
    }

    @Test func changesInRemindersRefreshTheTab() async throws {
        let (m, store) = model()
        await m.start()
        #expect(m.items.contains { $0.id == "R-OIL" })
        await store.replace(ReminderFixtures.records.filter { $0.id != "R-OIL" })
        for _ in 0..<100 where m.items.contains(where: { $0.id == "R-OIL" }) { try await Task.sleep(for: .milliseconds(10)) }
        #expect(!m.items.contains { $0.id == "R-OIL" })
    }

    /// Key 3 is Upcoming since 3 December 2026; its reminder keys keep their meaning (L then 1 is "this evening").
    @Test func theShellRoutesKeysToReminders() async {
        let shell = ShellModel.fixtures(tab: .mail)
        await shell.reminders.refresh(requestAccess: true)
        shell.handle(.char("3"))
        #expect(shell.tab == .reminders)
        await shell.upcoming.start()
        await shell.upcoming.settle()
        #expect(shell.keyHints.map(\.0) == UpcomingModel.keyHints.map(\.0))
        let plumber = shell.upcoming.rows.first { $0.reminder?.id == "R-PLUMBER" }
        shell.upcoming.select(plumber?.id)
        #expect(shell.reminders.current?.id == "R-PLUMBER")
        shell.handle(.char("l"))
        #expect(shell.handle(.char("1")))
        #expect(shell.tab == .reminders, "1 picks this evening while choosing Later, not the Brief")
        await shell.reminders.pending?.value
        #expect(shell.status.hasPrefix("Moved to today 18:00"))
        shell.handle(.char("2"))
        #expect(shell.tab == .mail)
    }
}
