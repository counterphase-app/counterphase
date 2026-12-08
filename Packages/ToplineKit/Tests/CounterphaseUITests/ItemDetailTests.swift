// The detail popover's state (owner, 4 December 2026): a click opens a reminder's or event's details in the Brief
// and the Agenda, Space toggles them, Esc and moving the selection close them, parcels and mail have none, and the
// popover's buttons reach the existing paths. Also the event-id split and the in-memory reader. Synthetic data only;
// no windows open.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct ItemDetailTests {
    let now = MailFixtures.now
    var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }

    // MARK: Brief

    func brief() -> BriefModel {
        let meeting = BriefEvent(id: "EV-1:\(stamp + 3600)", title: "Design review", start: stamp + 3600, end: stamp + 7200,
                                 location: "Room 4", calendar: "Work", url: "https://meet.example.com/review", color: "#3366CC")
        let lunch = BriefEvent(id: "EV-2:\(stamp + 9000)", title: "Lunch", start: stamp + 9000, end: stamp + 12600)
        let due = ReminderItem(id: "R-1", title: "Water the plants", list: "Home", due: stamp - 600, matters: true, rank: 1,
                               why: "Due today", tier: .new)
        let m = BriefFixtures.model(inputs: BriefInputs(reminders: [due], calendar: .events([meeting, lunch])),
                                    settings: BriefSettings(chips: [BriefChipSpec(.clock)]))
        m.caps = ["events": 5, "reminders": 3]
        return m
    }

    @Test func aClickOpensTheDetailsOfAReminderOrEventButNotMail() throws {
        let m = brief()
        let event = try #require(m.cards.first { $0.event?.title == "Design review" })
        m.showDetail(event.id)
        #expect(m.selectedID == event.id && m.detailID == event.id)
        let reminder = try #require(m.cards.first { $0.reminder != nil })
        m.showDetail(reminder.id)
        #expect(m.detailID == reminder.id)
        m.closeDetail()
        #expect(m.detailID == nil)
        m.showDetail("missing")
        #expect(m.detailID == nil, "an id that is not on the Brief opens nothing")
    }

    @Test func spaceTogglesEscClosesAndMovingCloses() throws {
        let m = brief()
        let event = try #require(m.cards.first { $0.event?.title == "Design review" })
        m.select(event.id)
        #expect(m.handle(.char(" ")) && m.detailID == event.id)
        #expect(m.handle(.char(" ")) && m.detailID == nil)
        m.handle(.char(" "))
        #expect(m.handle(.escape) && m.detailID == nil)
        #expect(!m.handle(.escape), "Esc without details is not the Brief's")
        m.handle(.char(" "))
        m.handle(.char("j"))
        #expect(m.detailID == nil)
    }

    @Test func theBriefsButtonsGoThroughItsOwnPaths() throws {
        let m = brief()
        var went: [BriefNavigation] = []
        m.navigate = { went.append($0) }
        let event = try #require(m.cards.first { $0.event?.title == "Design review" })
        let actions = m.detailActions(event)
        actions.join?(URL(string: "https://meet.example.com/review")!)
        actions.openInCalendar?()
        #expect(went == [.url(URL(string: "https://meet.example.com/review")!), .appURL(UpcomingModel.calendarAppURL)])
        #expect(actions.complete == nil)
        let reminder = try #require(m.cards.first { $0.reminder != nil })
        let r = m.detailActions(reminder)
        r.openInReminders?()
        #expect(went.last == .appURL(URL(string: "x-apple-reminderkit://REMCDReminder/R-1")!))
        r.complete?()
        #expect(!m.cards.contains { $0.reminder?.id == "R-1" }, "Done leaves the Brief at once, as the tick does")
    }

    // MARK: Agenda

    func upcoming() async -> UpcomingModel {
        let m = UpcomingModel.fixtures()
        await m.reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        return m
    }

    @Test func agendaClickSelectsAndOpensSpaceTogglesSelectionChangeCloses() async throws {
        let m = await upcoming()
        let call = try #require(m.rows.first { $0.title == "Call with the builder" })
        m.showDetail(call.id)
        #expect(m.selectedID == call.id && m.detailID == call.id)
        #expect(m.handle(.char(" ")) && m.detailID == nil)
        #expect(m.handle(.char(" ")) && m.detailID == call.id)
        #expect(m.handle(.escape) && m.detailID == nil && m.selectedID == call.id, "Esc closes the details first")
        m.handle(.char(" "))
        m.handle(.char("j"))
        #expect(m.detailID == nil, "a new selection closes the details")
    }

    @Test func spaceNoLongerCompletesButXStillDoes() async throws {
        let m = await upcoming()
        let plumber = try #require(m.rows.first { $0.reminder?.id == "R-PLUMBER" })
        m.select(plumber.id)
        m.handle(.char(" "))
        await m.reminders.pending?.value
        #expect(m.detailID == plumber.id)
        #expect(m.rows.contains { $0.reminder?.id == "R-PLUMBER" })
        m.handle(.char("x"))
        await m.reminders.pending?.value
        await m.settle()
        #expect(!m.rows.contains { $0.reminder?.id == "R-PLUMBER" })
    }

    @Test func doubleClickPathStillOpensInTheApp() async throws {
        let m = await upcoming()
        var opened: [URL] = []
        m.openURL = { opened.append($0) }
        let call = try #require(m.rows.first { $0.title == "Call with the builder" })
        m.open(call)
        #expect(opened.last?.absoluteString == "https://meet.example.com/builder")
        let actions = m.detailActions(call)
        actions.openInCalendar?()
        #expect(opened.last == UpcomingModel.calendarAppURL)
        #expect(m.status == "Opened Calendar")
    }

    @Test func subjectsLeaveParcelsOut() {
        let parcel = UpcomingItem(id: "p:1", kind: .parcel, title: "Parcel")
        #expect(parcel.detailSubject == nil)
        let r = ReminderItem(id: "R-9", title: "Call the bank")
        #expect(UpcomingItem(id: "r:R-9", kind: .reminder, title: r.title, reminder: r, completedAt: 5).detailSubject == .reminder(r, done: true))
        #expect(BriefCard.reminder(r).detailSubject == .reminder(r))
    }

    // MARK: Reading the item

    @Test func briefEventIDsSplitBackIntoTheirParts() async {
        let key = EventDetailKey.split("ABC:DEF-123:1764585000")
        #expect(key?.id == "ABC:DEF-123", "EventKit ids may hold colons; the start is after the last")
        #expect(key?.start == Date(timeIntervalSince1970: 1_764_585_000))
        #expect(EventDetailKey.split("no-start") == nil)
        #expect(EventDetailKey.split(":123") == nil)
        let details = InMemoryCalendarDetails(
            reminders: [ReminderDetail(id: "R-1", title: "Water the plants", notes: "Twice a week")],
            events: [EventDetail(id: "ABC:DEF-123", title: "Review", start: now, end: now, notes: "Join https://zoom.us/j/123 here",
                                 attendees: ["Ana Lima"])])
        #expect(await details.reminder(id: "R-1")?.notes == "Twice a week")
        let e = await details.event(briefID: "ABC:DEF-123:1764585000")
        #expect(e?.meetingLink == "https://zoom.us/j/123", "the join link is found as everywhere else")
        #expect(await details.reminder(id: "gone") == nil)
    }
}
