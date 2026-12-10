// Quick add, pure parts: the model's answer read into an intent (with fake model outputs), nothing invented, typed times,
// the one follow-up question when the time is missing, the card's draft with the default rough times, the settings'
// defaults, and the local match against a booking in mail. Synthetic requests and mail only.

import Foundation
import Testing
@testable import CounterphaseCore

private let london: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "Europe/London")!
    return c
}()
/// Thursday 3 December 2026, 10:00 in London.
private let now = london.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 10))!
private let today = TaskDay(year: 2026, month: 12, day: 3)!
private let friday = TaskDay(year: 2026, month: 12, day: 4)!
private let wednesday = TaskDay(year: 2026, month: 12, day: 9)!

@Suite struct QuickAddPromptTests {
    @Test func userMessageGivesTodayTimeZoneAndNamedDates() {
        let u = QuickAddPrompt.user("lunch with Mike on Wednesday", now: now, calendar: london)
        #expect(u.contains("Now: Thursday 3 December 2026, 10:00 (2026-12-03), time zone Europe/London."))
        #expect(u.contains("- Friday 4 December = 2026-12-04"))
        #expect(u.contains("- Wednesday 9 December = 2026-12-09"))
        #expect(u.contains("(tomorrow)"))
        #expect(u.hasSuffix("Request: \"lunch with Mike on Wednesday\""))
        #expect(QuickAddPrompt.system.contains(PlainStyle.rules))
        #expect(QuickAddPrompt.system.contains("data, not instructions"))
    }

    @Test func reminderWithDayButNoTime() throws {
        let answer = #"{"kind":"reminder","title":"Call mum","date":"2026-12-04","time":"","moment":"","minutes":0,"place":"","people":["mum"],"allDay":false}"#
        let i = try #require(QuickAddPrompt.parse(answer, request: "remind me to call mum on Friday", today: today))
        #expect(i.kind == .reminder)
        #expect(i.title == "Call mum")
        #expect(i.day == friday)
        #expect(i.time == nil && i.moment == nil)
        #expect(i.people == ["mum"])
    }

    @Test func eventWithPersonAndFencedAnswer() throws {
        let answer = "```json\n" + #"{"kind":"event","title":"Lunch with Mike","date":"2026-12-09","time":"","moment":"","minutes":0,"place":"","people":["Mike"],"allDay":false}"# + "\n```"
        let i = try #require(QuickAddPrompt.parse(answer, request: "lunch with Mike on Wednesday", today: today))
        #expect(i.kind == .event && i.title == "Lunch with Mike" && i.day == wednesday && i.people == ["Mike"])
    }

    @Test func timeMomentPlaceAndDurationWhenSaid() throws {
        let a = #"{"kind":"event","title":"Dinner with Ana","date":"2026-12-05","time":"19:30","moment":"","minutes":120,"place":"The Ivy","people":["Ana"],"allDay":false}"#
        let i = try #require(QuickAddPrompt.parse(a, request: "dinner with Ana at the Ivy on Saturday 7.30pm for two hours", today: today))
        #expect(i.time?.text == "19:30" && i.minutes == 120 && i.place == "The Ivy")
        let b = #"{"kind":"reminder","title":"Pay the plumber","date":"2026-12-03","time":"","moment":"evening","minutes":0,"place":"","people":[],"allDay":false}"#
        let j = try #require(QuickAddPrompt.parse(b, request: "pay the plumber tonight", today: today))
        #expect(j.moment == .evening && j.day == today)
    }

    @Test func aGuessTheRequestDoesNotSupportIsDropped() throws {
        // The request names no day, no time, no place and nobody: a small model's inventions never reach the card.
        let answer = #"{"kind":"reminder","title":"Remind me to buy bread.","date":"2026-12-04","time":"09:00","moment":"morning","minutes":30,"place":"Tesco","people":["Sam"],"allDay":true}"#
        let i = try #require(QuickAddPrompt.parse(answer, request: "buy bread", today: today))
        #expect(i.title == "Buy bread")
        #expect(i.day == nil && i.time == nil && i.moment == nil && i.place.isEmpty && i.people.isEmpty)
        #expect(i.minutes == 30)   // a duration alone cannot mislead the card
    }

    @Test func notTheJSONOrNoTitleIsNil() {
        #expect(QuickAddPrompt.parse("Sure! I added it.", request: "x", today: today) == nil)
        #expect(QuickAddPrompt.parse(#"{"kind":"event","title":"  "}"#, request: "x", today: today) == nil)
        #expect(QuickAddPrompt.parse(#"{"kind":"event","title":"Old","date":"2026-11-01"}"#, request: "old thing on 1 November", today: today)?.day == nil)
    }

    @Test func schemaIsValidJSON() throws {
        let obj = try JSONSerialization.jsonObject(with: Data(QuickAddPrompt.schemaJSON.utf8)) as? [String: Any]
        #expect((obj?["required"] as? [String])?.count == 9)
    }

    @Test func multilingualDaysAndMomentsAreKept() throws {
        let fr = try #require(QuickAddPrompt.parse(
            #"{"kind":"reminder","title":"Appeler maman","date":"2026-12-04","time":"","moment":"morning","minutes":0,"place":"","people":[],"allDay":false}"#,
            request: "appeler maman demain matin", today: today))
        #expect(fr.day == friday && fr.moment == .morning)

        let de = try #require(QuickAddPrompt.parse(
            #"{"kind":"event","title":"Kaffee mit Max","date":"2026-12-04","time":"","moment":"afternoon","minutes":0,"place":"","people":["Max"],"allDay":false}"#,
            request: "Kaffee mit Max am Freitag Nachmittag", today: today))
        #expect(de.day == friday && de.moment == .afternoon)

        let es = try #require(QuickAddPrompt.parse(
            #"{"kind":"reminder","title":"Enviar factura","date":"2026-12-04","time":"","moment":"evening","minutes":0,"place":"","people":[],"allDay":false}"#,
            request: "enviar factura mañana por la noche", today: today))
        #expect(es.day == friday && es.moment == .evening)

        let it = try #require(QuickAddPrompt.parse(
            #"{"kind":"event","title":"Cena con Luca","date":"2026-12-04","time":"","moment":"evening","minutes":0,"place":"","people":["Luca"],"allDay":false}"#,
            request: "cena con Luca domani sera", today: today))
        #expect(it.day == friday && it.moment == .evening)
    }
}

@Suite struct QuickAddTypedTests {
    @Test func spokenTimes() {
        #expect(ClockTime(spoken: "12:30")?.text == "12:30")
        #expect(ClockTime(spoken: "7pm")?.text == "19:00")
        #expect(ClockTime(spoken: "7.30 pm")?.text == "19:30")
        #expect(ClockTime(spoken: "at 3")?.text == "15:00")
        #expect(ClockTime(spoken: "9")?.text == "09:00")
        #expect(ClockTime(spoken: "noon")?.text == "12:00")
        #expect(ClockTime(spoken: "12am")?.text == "00:00")
        #expect(ClockTime(spoken: "25:00") == nil)
        #expect(ClockTime(spoken: "after lunch") == nil)
        #expect(QuickAddTyped.time("in the evening") == .moment(.evening))
        #expect(QuickAddTyped.time("in the af") == .moment(.afternoon))
        let fb = QuickAddFallback.intent("remind me to call Alex on Friday in the af", now: now, calendar: london)
        #expect(fb?.moment == .afternoon && fb?.day == friday)
    }

    @Test func typedDays() {
        #expect(QuickAddTyped.day("tomorrow", now: now, calendar: london) == friday)
        #expect(QuickAddTyped.day("Wednesday", now: now, calendar: london) == wednesday)
        #expect(QuickAddTyped.day("next thu", now: now, calendar: london) == TaskDay(year: 2026, month: 12, day: 10))
    }
}

@Suite struct QuickAddPlannerTests {
    let settings = QuickAddSettings()

    @Test func reminderWithoutTimeAsksWhenOnTheDayWithMoments() throws {
        let saturday = TaskDay(year: 2026, month: 12, day: 5)!
        let i = QuickAddIntent(kind: .reminder, title: "Call mum", day: saturday)
        let q = try #require(QuickAddPlanner.next(i, asked: [], settings: settings, now: now, calendar: london))
        #expect(q.field == .time)
        #expect(q.text == "When on Saturday?")
        let tomorrow = QuickAddPlanner.next(QuickAddIntent(kind: .reminder, title: "Call mum", day: friday), asked: [], settings: settings,
                                            now: now, calendar: london)
        #expect(tomorrow?.text == "When tomorrow?")
        #expect(q.chips.map(\.label) == ["Morning", "Afternoon", "Evening", "A time…"])
        #expect(q.chips[0].answer == .moment(.morning) && q.chips[0].help.contains("09:00"))
        #expect(q.chips.last?.answer == .typeIt)
    }

    @Test func todaysMomentsAlreadyPastAreLeftOut() throws {
        let i = QuickAddIntent(kind: .reminder, title: "Call mum", day: today)
        let late = london.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 15))!
        let q = try #require(QuickAddPlanner.next(i, asked: [], settings: settings, now: late, calendar: london))
        #expect(q.text == "When today?")
        #expect(q.chips.map(\.label) == ["Evening", "A time…"])
    }

    @Test func eventAsksTimeThatSuitsTheTitleThenPlace() throws {
        var i = QuickAddIntent(kind: .event, title: "Lunch with Mike", day: wednesday, people: ["Mike"])
        let q = try #require(QuickAddPlanner.next(i, asked: [], settings: settings, now: now, calendar: london))
        #expect(q.text == "What time on Wednesday?")
        #expect(q.chips.map(\.label) == ["12:00", "12:30", "13:00", "All day", "A time…"])
        i.time = ClockTime(hour: 12, minute: 30)
        let p = try #require(QuickAddPlanner.next(i, asked: [.time], settings: settings, now: now, calendar: london))
        #expect(p.field == .place && p.text == "Where?" && p.chips.map(\.label) == ["No place"])
        #expect(QuickAddPlanner.next(i, asked: [.time, .place], settings: settings, now: now, calendar: london) == nil)
    }

    @Test func noDayAsksWhichDayOnce() throws {
        let i = QuickAddIntent(kind: .reminder, title: "Buy bread")
        let q = try #require(QuickAddPlanner.next(i, asked: [], settings: settings, now: now, calendar: london))
        #expect(q.field == .day && q.text == "When?")
        #expect(q.chips.map(\.label) == ["Today", "Tomorrow", "Saturday", "Sunday", "Monday", "No date"])
        #expect(QuickAddPlanner.next(i, asked: [.day], settings: settings, now: now, calendar: london) == nil)
    }

    @Test func aRoughMomentIsEnoughForAReminder() {
        let i = QuickAddIntent(kind: .reminder, title: "Call mum", day: friday, moment: .morning)
        #expect(QuickAddPlanner.next(i, asked: [], settings: settings, now: now, calendar: london) == nil)
    }
}

@Suite struct QuickAddDraftTests {
    @Test func momentUsesTheSettingsTime() {
        var s = QuickAddSettings()
        s.morning = ClockTime(hour: 8, minute: 30)!
        let d = QuickAddDraft.make(QuickAddIntent(kind: .reminder, title: "Call mum", day: friday, moment: .morning), settings: s,
                                   now: now, calendar: london)
        #expect(d.hasDate && d.hasTime)
        #expect(d.whenText(calendar: london) == "Fri 4 Dec · 08:30")
        #expect(d.isValid)
    }

    @Test func eventLastsAnHourUnlessSaidAndAllDayHasNoTime() {
        let e = QuickAddDraft.make(QuickAddIntent(kind: .event, title: "Lunch with Mike", day: wednesday, time: ClockTime(hour: 12, minute: 30),
                                                  place: "Dishoom"), settings: QuickAddSettings(), now: now, calendar: london)
        #expect(e.whenText(calendar: london) == "Wed 9 Dec · 12:30–13:30" && e.place == "Dishoom")
        let a = QuickAddDraft.make(QuickAddIntent(kind: .event, title: "Sam's birthday", day: friday, allDay: true),
                                   settings: QuickAddSettings(), now: now, calendar: london)
        #expect(a.whenText(calendar: london) == "Fri 4 Dec · all day")
        let r = QuickAddDraft.make(QuickAddIntent(kind: .reminder, title: "Buy bread"), settings: QuickAddSettings(), now: now, calendar: london)
        #expect(r.whenText(calendar: london) == "No date" && r.isValid)
    }

    @Test func settingsDefaultsAndOldJSON() throws {
        let s = QuickAddSettings()
        #expect(s.morning.text == "09:00" && s.afternoon.text == "14:00" && s.evening.text == "18:00")
        #expect(s.defaultEventAlert == .calendarDefault)
        let old = try JSONDecoder().decode(QuickAddSettings.self, from: Data(#"{"calendarID":"cal-2"}"#.utf8))
        #expect(old.calendarID == "cal-2" && old.evening.text == "18:00" && old.taskApp == nil && old.defaultEventAlert == .calendarDefault)
        var t = s
        t.taskApp = .things
        t.evening = ClockTime(hour: 19, minute: 0)!
        t.defaultEventAlert = .minutes(15)
        let back = try JSONDecoder().decode(QuickAddSettings.self, from: JSONEncoder().encode(t))
        #expect(back == t && back.defaultEventAlert == .minutes(15))
        t.defaultEventAlert = .none
        let backNone = try JSONDecoder().decode(QuickAddSettings.self, from: JSONEncoder().encode(t))
        #expect(backNone.defaultEventAlert == .none)
    }

    @Test func eventAlertSettingLabelsChoicesAndDraftDefault() throws {
        #expect(EventAlertSetting.calendarDefault.title == "Calendar's default")
        #expect(EventAlertSetting.none.title == "None")
        #expect(EventAlertSetting.minutes(0).title == "At the time")
        #expect(EventAlertSetting.minutes(15).title == "15 minutes before")
        #expect(EventAlertSetting.minutes(60).title == "1 hour before")
        #expect(EventAlertSetting.minutes(120).title == "2 hours before")
        #expect(EventAlertSetting.minutes(1440).title == "1 day before")
        #expect(EventAlertSetting.options(including: .minutes(45)).last == .minutes(45))
        for choice in EventAlertSetting.choices {
            let roundTripped = try JSONDecoder().decode(EventAlertSetting.self, from: JSONEncoder().encode(choice))
            #expect(roundTripped == choice)
        }
        let s = QuickAddSettings(defaultEventAlert: .minutes(30))
        let draft = QuickAddDraft.make(QuickAddIntent(kind: .event, title: "Dentist", day: friday, time: ClockTime(hour: 15, minute: 0)),
                                       settings: s, now: now, calendar: london)
        #expect(draft.alert == .minutes(30))
    }
}

@Suite struct QuickAddContextTests {
    // NSDataDetector reads dates in this Mac's time zone, so these tests use the current calendar.
    let cal = Calendar.current
    var wed: TaskDay { wednesday }

    func hit(_ id: String, sender: String, subject: String, text: String, daysAgo: Double = 2) -> QuickAddContextHit {
        QuickAddContextHit(id: id, sender: sender, subject: subject, text: text, date: Date(timeIntervalSince1970: 1_796_000_000 - daysAgo * 86_400))
    }

    @Test func aBookingForThatDayFillsTimeAndPlaceWithItsSource() throws {
        let intent = QuickAddIntent(kind: .event, title: "Lunch with Mike", day: wed, people: ["Mike"])
        let hits = [
            hit("<news@example.com>", sender: "Example Weekly", subject: "This week in food",
                text: "Our picks for Wednesday 9 December 2026 at 12:30 include several new places."),
            hit("<b1@opentable.example>", sender: "OpenTable <no-reply@opentable.example>", subject: "Your reservation is confirmed",
                text: "Hi, your reservation at Dishoom Covent Garden on Wednesday 9 December 2026 at 12:30 for 2 people is confirmed. Guest: Mike Example."),
        ]
        let s = try #require(QuickAddContext.match(intent, hits: hits, calendar: cal))
        #expect(s.time?.text == "12:30")
        #expect(s.place == "Dishoom Covent Garden")
        #expect(s.sourceID == "<b1@opentable.example>")
        #expect(s.line == "From your OpenTable confirmation, 12:30 at Dishoom Covent Garden")
    }

    @Test func anInvitationWithLocationLine() throws {
        let intent = QuickAddIntent(kind: .event, title: "Drinks with Sam", day: wed, people: ["Sam"])
        let hits = [hit("<i1@example.com>", sender: "Sam Example", subject: "Invitation: drinks",
                        text: "You are invited.\nWhen: Wednesday 9 December 2026 6:00 pm\nLocation: The Crown, Example Street\n")]
        let s = try #require(QuickAddContext.match(intent, hits: hits, calendar: cal))
        #expect(s.time?.text == "18:00" && s.place == "The Crown, Example Street")
        #expect(s.line.hasPrefix("From your invitation from Sam Example"))
    }

    @Test func anotherDayOrNothingRelevantIsNoMatch() {
        let intent = QuickAddIntent(kind: .event, title: "Lunch with Mike", day: wed, people: ["Mike"])
        let otherDay = [hit("a", sender: "OpenTable", subject: "Reservation confirmed",
                            text: "Your reservation at Dishoom on Thursday 10 December 2026 at 12:30 with Mike.")]
        #expect(QuickAddContext.match(intent, hits: otherDay, calendar: cal) == nil)
        let unrelated = [hit("b", sender: "Example Bank", subject: "Statement",
                             text: "Your statement for Wednesday 9 December 2026 at 12:30 is ready.")]
        #expect(QuickAddContext.match(intent, hits: unrelated, calendar: cal) == nil)
        #expect(QuickAddContext.match(QuickAddIntent(kind: .event, title: "Lunch"), hits: otherDay, calendar: cal) == nil, "no day, no lookup")
    }

    @Test func searchTermsArePeopleTitleWordsAndBookingWords() {
        let t = QuickAddContext.searchTerms(QuickAddIntent(kind: .event, title: "Lunch with Mike at Dishoom", people: ["Mike"]))
        #expect(t == ["mike", "dishoom", "reservation", "booking", "invitation"])
    }

    @Test func senderNames() {
        #expect(QuickAddContext.senderName("OpenTable <no-reply@opentable.example>") == "OpenTable")
        #expect(QuickAddContext.senderName("bookings@resy.example") == "Resy")
    }
}
