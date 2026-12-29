// The Brief: picks equal M1's golden BriefPicks outputs, empty sections collapse, the countdown and closing
// text match the prototype, keys route to the right protocol, and nothing on the Brief marks mail as read.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// The golden file M1 wrote from tools/nc/tests/golden.py, read from the Core tests' folder.
enum BriefGolden {
    struct File: Decodable {
        struct PM: Decodable { let items: [MailItem]; let cap: Int; let chosen: [Int64]; let more: Int; let todo: Int; let recent: Int; let held: Int }
        struct PR: Decodable { let items: [ReminderItem]; let cap: Int; let chosen: [String]; let more: Int }
        struct Ev: Decodable { let raw: JSONValue; let cap: Int; let expected: [BriefPicks.Event] }
        let now: Int
        let pick_mail: [PM]
        let pick_reminders: [PR]
        let events: [Ev]
    }

    static let zurich = TimeZone(identifier: "Europe/Zurich")!

    static func load() throws -> File {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("CounterphaseCoreTests/Golden/brief.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
    }
}

@Suite struct BriefPicksParityTests {
    let caps = BriefPicks.caps

    @Test func mailPicksMatchGolden() throws {
        let f = try BriefGolden.load()
        let cases = f.pick_mail.filter { $0.cap == caps["mail"] }
        #expect(cases.count >= 3)
        for p in cases {
            let c = BriefContent.compute(BriefInputs(mail: p.items), now: f.now, timeZone: BriefGolden.zurich)
            #expect(c.mail.map(\.id) == p.chosen)
            #expect(c.mailMore == p.more && c.todo == p.todo && c.recent == p.recent && c.heldMail == p.held)
            #expect(c.cards.compactMap(\.mail).map(\.id) == p.chosen, "cards follow the picks, never backfilled")
        }
    }

    @Test func reminderPicksMatchGolden() throws {
        let f = try BriefGolden.load()
        let cases = f.pick_reminders.filter { $0.cap == caps["reminders"] }
        #expect(!cases.isEmpty)
        for p in cases {
            // The golden rule, plus routines missed earlier the same day (owner, 3 December 2026). The pure rule
            // without that is still checked against the golden file in FactTrackerReminderBriefTests.
            var cal = Calendar(identifier: .gregorian); cal.timeZone = BriefGolden.zurich
            let expected = BriefPicks.pickReminders(p.items, cap: p.cap, now: f.now, sameDay: cal)
            let c = BriefContent.compute(BriefInputs(reminders: p.items), now: f.now, timeZone: BriefGolden.zurich)
            #expect(c.reminders.map(\.id) == expected.0.map(\.id) && c.remindersMore == expected.1)
            let golden = Set(p.chosen), shown = Set(c.reminders.map(\.id))
            #expect(golden.isSubset(of: shown) || c.remindersMore > 0, "everything the golden rule picks still shows")
        }
    }

    @Test func eventPicksMatchGolden() throws {
        let f = try BriefGolden.load()
        for e in f.events where e.cap == caps["events"] {
            let c = BriefContent.compute(BriefInputs(calendar: .raw(e.raw)), now: f.now, timeZone: BriefGolden.zurich)
            #expect(c.events == e.expected.map(BriefEvent.init))
        }
    }

    /// EventKit events go through the same picks via their `ical` form: the uncapped golden output, plus an ended
    /// and an all-day event, comes back as the capped golden output.
    @Test func eventKitEventsRoundTripThroughThePicks() throws {
        let f = try BriefGolden.load()
        let all = try #require(f.events.first { $0.cap > 2 }).expected.map(BriefEvent.init)
        let capped = try #require(f.events.first { $0.cap == 2 }).expected.map(BriefEvent.init)
        var input = all.map { e -> BriefEvent in
            var e = e
            e.id = String(e.id.split(separator: ":").first ?? "")
            return e
        }
        input.append(BriefEvent(id: "ended", title: "Ended", start: f.now - 7200, end: f.now - 3600))
        input.append(BriefEvent(id: "allday", title: "All day", start: f.now - 3600, end: f.now + 86400, allDay: true))
        let c = BriefContent.compute(BriefInputs(calendar: .events(input.shuffled())), now: f.now, timeZone: BriefGolden.zurich)
        #expect(c.events == capped)
    }

    @MainActor @Test func modelUsesThePicks() throws {
        let f = try BriefGolden.load()
        let p = try #require(f.pick_mail.first { $0.cap == 3 && !$0.chosen.isEmpty })
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = BriefGolden.zurich
        let m = BriefModel(inputs: BriefInputs(mail: p.items), mailActions: PreviewMailActions(), calendar: cal,
                           now: { Date(timeIntervalSince1970: TimeInterval(f.now)) })
        #expect(m.cards.compactMap(\.mail).map(\.id) == p.chosen)
        #expect(m.selectedID == "m:\(p.chosen[0])")
    }
}

@Suite struct BriefCollapseTests {
    let now = Timestamp(MailFixtures.now.timeIntervalSince1970)
    let tz = TimeZone(identifier: "Europe/London")!

    @Test func emptyDayCollapsesEverySection() {
        let c = BriefContent.compute(BriefInputs(), now: now, timeZone: tz)
        #expect(!c.showsToday && !c.showsToProcess && c.cards.isEmpty)
        #expect(BriefText.closing(heldMail: c.heldMail, heldReminders: c.heldReminders) == "That's everything.")
    }

    @Test func olderMailNeverBackfills() {
        let recent = MailFixtures.items.filter { $0.tier != .new }
        let c = BriefContent.compute(BriefInputs(mail: recent), now: now, timeZone: tz)
        #expect(c.mail.isEmpty && c.mailMore == 0)
        #expect(c.todo > 0 && c.showsToProcess, "the Still to do line keeps To process open")
        let quiet = recent.map { m -> MailItem in var m = m; m.todo = false; return m }
        #expect(!BriefContent.compute(BriefInputs(mail: quiet), now: now, timeZone: tz).showsToProcess)
    }

    @Test func todayShowsReasonsWhenSourcesFail() {
        let c = BriefContent.compute(BriefInputs(remindersError: "Reminders access is off", calendar: .unavailable("")), now: now, timeZone: tz)
        #expect(c.showsToday && c.events.isEmpty && c.reminders.isEmpty)
        #expect(c.errors == ["Calendar could not be read", "Reminders access is off"])
        #expect(BriefContent.privacyLink(for: c.errors[1])?.absoluteString.hasSuffix("Privacy_Reminders") == true, "a link turns access on")
        #expect(BriefContent.privacyLink(for: c.errors[0]) == nil)
        let off = BriefContent.compute(BriefInputs(calendar: .unavailable("Calendar access is off; allow it in System Settings → Privacy & Security → Calendars")), now: now, timeZone: tz)
        #expect(off.errors == ["Calendar access is off"], "short on the Brief; the link says where")
        #expect(BriefContent.privacyLink(for: off.errors[0])?.absoluteString.hasSuffix("Privacy_Calendars") == true)
    }

    @Test func fixturesFillEverySection() {
        let c = BriefContent.compute(BriefFixtures.inputs, now: now, timeZone: tz)
        #expect(c.events.map(\.title) == ["Design review: winter release", "School pickup"])
        #expect(c.reminders.map(\.id) == ["rem-1", "rem-2", "rem-3"] && c.remindersMore == 1)
        #expect(c.mail.map(\.id) == [1, 4, 6] && c.mailMore == 2 && c.todo == 5)
        #expect(c.heldReminders == 1, "only the fourth due today; undated, later and snoozed ones never count")
        #expect(c.cards.count == 8)
    }
}

@Suite struct BriefTextTests {
    var london: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }
    let now = Timestamp(MailFixtures.now.timeIntervalSince1970)   // 10:30

    @Test func countdownMatchesThePrototype() {
        func until(_ s: Int, _ e: Int) -> String { BriefText.countdown(start: now + s * 60, end: now + e * 60, now: now, calendar: london) }
        #expect(until(25, 60) == "In 25 min")
        #expect(until(60, 90) == "In 1 h")
        #expect(until(65, 90) == "In 1 h 5 min")
        #expect(until(-15, 30) == "Now · ends in 30 min")
        #expect(until(-15, 135) == "Now · ends in 2 h 15 min")
        #expect(until(0, 45) == "Now · ends in 45 min")
        #expect(until(23 * 60, 24 * 60) == "Tomorrow 09:30")
        #expect(until(47 * 60, 48 * 60) == "Thursday 09:30")
        #expect(until(8 * 24 * 60, 8 * 24 * 60 + 30) == "Wed 9 Dec 10:30")
        #expect(until(-60, -5) == "Ended")
        // Math.round: half a minute rounds up.
        #expect(BriefText.countdown(start: now + 90, end: now + 600, now: now, calendar: london) == "In 2 min")
        #expect(BriefText.countdown(start: now + 89, end: now + 600, now: now, calendar: london) == "In 1 min")
    }

    @Test func greetingDateAndClocks() {
        #expect(BriefText.greeting(hour: 4) == "Good night")
        #expect(BriefText.greeting(hour: 10) == "Good morning")
        #expect(BriefText.greeting(hour: 12) == "Good afternoon")
        #expect(BriefText.greeting(hour: 18) == "Good evening")
        #expect(BriefText.longDate(MailFixtures.now, calendar: london) == "Tuesday 1 December")
        #expect(BriefText.clock(MailFixtures.now, timeZone: "America/New_York", calendar: london) == "05:30")
        #expect(BriefText.clock(MailFixtures.now, timeZone: "Nowhere/Atlantis", calendar: london) == nil)
    }

    @Test func closingLine() {
        #expect(BriefText.closing(heldMail: 12, heldReminders: 4) == "That's everything. Counterphase held back 12 emails and 4 reminders that can wait.")
        #expect(BriefText.closing(heldMail: 1, heldReminders: 0) == "That's everything. Counterphase held back 1 email that can wait.")
        #expect(BriefText.closing(heldMail: 0, heldReminders: 1) == "That's everything. Counterphase held back 1 reminder that can wait.")
    }

    @Test func trackersFromDeliveryMail() {
        let c = BriefContent.compute(BriefFixtures.inputs, now: now, timeZone: london.timeZone)
        #expect(c.trackers.map(\.msgId) == [29, 30, 27])
        #expect(BriefText.trackerLine(c.trackers[0], calendar: london) == "Shipped · DPD · expected Wed 2 Dec" && c.trackers[0].order == "5521-0937")
        #expect(BriefText.trackerLine(c.trackers[1], calendar: london) == "Shipped · expected Fri 4 Dec" && c.trackers[1].order == "HG-20417")
        #expect(c.trackers[2].status == "Delivered" && c.trackers[2].delivered)
        var late = c.trackers[1]
        late.late = true
        #expect(BriefText.trackerLine(late, calendar: london) == "Shipped · was due Fri 4 Dec")
    }
}

@MainActor @Suite struct BriefKeyTests {
    @Test func briefIsTheLandingTab() {
        #expect(ShellModel.fixtures().tab == .brief)
        #expect(ShellModel(mail: MailViewModel(items: [], actions: PreviewMailActions())).tab == .brief)
        let s = ShellModel.fixtures()
        #expect(s.showsSidePanel && s.tracking.cards.map(\.tracker.msgId).sorted() == [27, 29, 30])
        s.handle(.char("]"))
        #expect(!s.showsSidePanel && s.showsEdgeTab)
    }

    @Test func jkMoveAcrossCardsAndStopAtTheEnds() {
        let m = BriefFixtures.model()
        #expect(m.selectedID == "e:ev-review:\(m.content.events[0].start)")
        m.handle(.char("k"))
        #expect(m.selectedID == m.cards[0].id)
        for _ in 0..<20 { m.handle(.char("j")) }
        #expect(m.selectedID == "m:6")
        m.handle(.up)
        #expect(m.selectedID == "m:4")
    }

    @Test func returnOpensMailInTheReaderWithoutMarkingItRead() async {
        let actions = PreviewMailActions()
        let s = ShellModel(mail: MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock),
                           brief: BriefFixtures.model(mailActions: actions))
        s.brief.select("m:1")
        #expect(s.handle(.enter))
        #expect(s.tab == .mail && s.mail.openItem?.id == 1)
        #expect(s.mail.openItem?.unread == true)
        #expect(await actions.calls.isEmpty, "opening asks the mailbox for nothing")
    }

    @Test func briefNeverMarksRead() async {
        let actions = PreviewMailActions()
        let m = BriefFixtures.model(mailActions: actions)
        m.select("m:4")
        for key in "jkmMoreu".map(ShellKey.char) + [.enter, .escape] { m.handle(key) }
        m.perform(.markRead)
        await m.pending?.value
        #expect(await !actions.calls.contains { $0.0 == .markRead || $0.0 == .markUnread })
    }

    @Test func mailKeysGoThroughMailActions() async {
        let actions = PreviewMailActions()
        var went: [BriefNavigation] = []
        let m = BriefFixtures.model(mailActions: actions)
        m.navigate = { went.append($0) }
        m.select("m:6")
        m.handle(.char("e")); await m.pending?.value
        m.handle(.char("p")); await m.pending?.value
        m.handle(.char("r")); await m.pending?.value
        m.handle(.char("l"))
        #expect(m.choosingLater)
        m.handle(.char("2")); await m.pending?.value
        let calls = await actions.calls
        #expect(calls.map(\.1) == [6, 6, 6])
        #expect(calls.map(\.0).prefix(2) == [.archive, .pin], "reply writes nothing from the Brief")
        if case .later(let until) = calls[2].0 { #expect(until == MailFixtures.clock.later(2)) } else { Issue.record("no later") }
        #expect(went == [.reply(m.content.mail.first { $0.id == 6 }!, choice: nil)], "reply opens Mail's reply box")
        m.handle(.char("z")); await m.pending?.value
        #expect(await actions.undos == 1)
    }

    @Test func eHidesReminderFromBriefAndXCompletesReminders() async {
        let actions = PreviewMailActions(), reminders = PreviewReminderCompletion()
        let m = BriefFixtures.model(mailActions: actions, reminderActions: reminders)
        m.select("r:rem-2")
        #expect(!m.handle(.char("r")))
        // E hides the reminder from the Brief only (never completes it in Reminders); Z brings it back.
        #expect(m.handle(.char("e")))
        #expect(!m.cards.contains { $0.id == "r:rem-2" })
        #expect(await reminders.completed.isEmpty)
        #expect(m.handle(.char("z")))
        #expect(m.cards.contains { $0.id == "r:rem-2" })

        m.select("r:rem-2")
        #expect(m.handle(.char("x")))
        await m.pending?.value
        m.select("m:1")
        #expect(!m.handle(.char("x")))
        #expect(await reminders.completed == ["rem-2"])
        #expect(await actions.calls.isEmpty)
    }

    @Test func returnOnAnEventJoinsAndOnAReminderMarksDoneWhileOOpensReminders() async {
        let s = ShellModel.fixtures()
        var opened: [URL] = []
        s.openURL = { opened.append($0) }
        s.handle(.enter)
        #expect(opened == [URL(string: "https://meet.example.com/design-review")!] && s.tab == .brief)
        s.brief.select("r:rem-1")
        s.handle(.enter)
        await s.brief.pending?.value
        #expect(s.tab == .brief, "Return on a reminder marks it done rather than jumping to Agenda")
        #expect(!s.brief.cards.contains { $0.id == "r:rem-1" })
        // O still opens Agenda when selected on another reminder.
        s.brief.select("r:rem-2")
        s.handle(.char("o"))
        #expect(s.tab == .reminders)
    }

    @Test func laterChoiceWinsOverTabKeysOnTheBrief() {
        let s = ShellModel.fixtures()
        s.brief.select("m:1")
        s.handle(.char("l"))
        s.handle(.char("3"))
        #expect(s.tab == .brief, "3 picks 'the weekend', not Reminders")
    }

    @Test func tuneStoresARefineNote() async {
        let feedback = PreviewBriefFeedback()
        let m = BriefFixtures.model(feedback: feedback)
        m.select("m:5")
        #expect(m.selectedID != "m:5", "5 is not picked: 1, 4 and 6 are")
        m.select("m:4")
        m.handle(.char("t"))
        #expect(m.tuningID == "m:4")
        #expect(!m.handle(.char("j")), "typing goes to the field")
        m.tuneText = "  More swim club news, please  "
        m.submitTune()
        await m.pending?.value
        #expect(m.tuningID == nil && m.status == "Noted for mail like this")
        let notes = await feedback.notes
        #expect(notes.count == 1 && notes[0].0 == RefineNote(text: "More swim club news, please", scope: "mail:kids' activity") && notes[0].1 == 4)

        m.select("r:rem-2")
        m.handle(.char("t"))
        m.handle(.escape)
        #expect(m.tuningID == nil)
        m.handle(.char("t"))
        m.tuneText = "Home jobs can wait for the weekend"
        m.submitTune()
        await m.pending?.value
        let all = await feedback.notes
        #expect(all.count == 2 && all[1].0.scope == "reminder:Home" && all[1].1 == nil)
    }

    @Test func storeFeedbackAppendsARefineEvent() async throws {
        let store = try CounterphaseStore.inMemory()
        try await StoreBriefFeedback(store: store).refine(RefineNote(text: "Fewer receipts", scope: "mail:shopping"), msgID: 7)
        let rows = try store.feedback(kind: "refine")
        #expect(rows.count == 1 && rows[0].msgID == 7)
        #expect(rows[0].payload.contains("Fewer receipts") && rows[0].payload.contains("mail:shopping"))
    }

    @Test func refreshKeepsTheSelection() async {
        let m = BriefFixtures.model()
        m.select("m:6")
        var inputs = BriefFixtures.inputs
        inputs.mail.removeAll { $0.id == 1 }
        m.update(inputs)
        #expect(m.selectedID == "m:6", "the same card stays selected when others go")
        let at = m.cards.firstIndex { $0.id == "m:6" }!
        inputs.mail.removeAll { $0.id == 6 }
        m.update(inputs)
        #expect(m.cards.firstIndex { $0.id == m.selectedID } == min(at, m.cards.count - 1), "else the same position")

        m.select("r:rem-2")
        m.handle(.char("t"))
        m.update(BriefInputs())
        #expect(m.cards.count > 0, "nothing re-renders under an open Tune field")
        m.closeTune()
        #expect(m.cards.isEmpty && m.selectedID == nil)
    }

    @Test func refreshReadsThroughTheLoader() async {
        let m = BriefFixtures.model()
        m.load = { BriefInputs(mail: MailFixtures.items) }
        m.refresh()
        await m.pending?.value
        #expect(m.content.events.isEmpty && m.content.mail.count == 3)
    }
}
