// Slice 2's pure rules (plan §7 slice 2 acceptance): SolarPhase for the four phases at two latitudes, the outcome guess,
// the date reader on twenty invented lines, the Today merge, the canvas pause, and the Brief's words. Invented data only.

import Testing
import Foundation
import CounterphaseSync
import CounterphaseCore
import CounterphaseDesign
@testable import CounterphaseMobileCore
@testable import CounterphaseMobileServices

private func calendar(_ zone: String) -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: zone)!
    c.locale = Locale(identifier: "en_GB")
    return c
}

private func at(_ zone: String, _ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int = 0) -> Date {
    calendar(zone).date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
}

@Suite struct SolarPhaseTests {
    static let zurich = SolarPlace(latitude: 47.4, longitude: 8.5)
    static let sydney = SolarPlace(latitude: -33.9, longitude: 151.2)

    @Test func sunriseAndSunsetAreWithinMinutesOfTheAlmanac() throws {
        // Zurich, 21 June 2026: about 05:30 and 21:26 local summer time.
        guard case .times(let rise, let set) = SolarPhase.sun(on: at("Europe/Zurich", 2026, 6, 21, 12), place: Self.zurich) else {
            Issue.record("no sunrise"); return
        }
        #expect(abs(rise.timeIntervalSince(at("Europe/Zurich", 2026, 6, 21, 5, 30))) < 10 * 60)
        #expect(abs(set.timeIntervalSince(at("Europe/Zurich", 2026, 6, 21, 21, 26))) < 10 * 60)
    }

    @Test(arguments: [
        // Zurich in June: sunrise ~05:30, sunset ~21:26.
        ("Europe/Zurich", 6, 5, 45, AmbientPhase.dawn), ("Europe/Zurich", 6, 13, 0, .day),
        ("Europe/Zurich", 6, 21, 0, .dusk), ("Europe/Zurich", 6, 23, 30, .night),
        // Zurich in December: sunrise ~08:13, sunset ~16:44.
        ("Europe/Zurich", 12, 8, 30, .dawn), ("Europe/Zurich", 12, 12, 0, .day),
        ("Europe/Zurich", 12, 16, 0, .dusk), ("Europe/Zurich", 12, 19, 0, .night),
        // Sydney in December (its summer): sunrise ~05:41, sunset ~20:05 local.
        ("Australia/Sydney", 12, 6, 0, .dawn), ("Australia/Sydney", 12, 12, 0, .day),
        ("Australia/Sydney", 12, 19, 30, .dusk), ("Australia/Sydney", 12, 23, 0, .night),
        // Sydney in June (its winter): sunrise ~07:00, sunset ~16:54.
        ("Australia/Sydney", 6, 7, 30, .dawn), ("Australia/Sydney", 6, 16, 30, .dusk), ("Australia/Sydney", 6, 3, 0, .night),
    ])
    func theFourPhasesAtTwoLatitudes(_ zone: String, _ month: Int, _ hour: Int, _ minute: Int, _ want: AmbientPhase) {
        let place = zone == "Europe/Zurich" ? Self.zurich : Self.sydney
        #expect(SolarPhase.phase(at: at(zone, 2026, month, 21, hour, minute), place: place) == want)
    }

    @Test func polarSummerIsDayAtMidnightAndPolarWinterIsNightAtNoon() {
        let svalbard = SolarPlace(latitude: 78.2, longitude: 15.6)
        #expect(SolarPhase.phase(at: at("Europe/Oslo", 2026, 6, 21, 0), place: svalbard) == .day)
        #expect(SolarPhase.phase(at: at("Europe/Oslo", 2026, 12, 21, 12), place: svalbard) == .night)
    }

    @Test func thePlaceComesFromTheTimeZoneAlone() {
        #expect(SolarPlace.guess(for: TimeZone(identifier: "Europe/Zurich")!) == Self.zurich)
        // An unlisted zone: its standard offset, never daylight saving's.
        let guess = SolarPlace.guess(for: TimeZone(identifier: "America/Halifax")!, at: at("UTC", 2026, 7, 1, 12))
        #expect(guess.longitude == -60)
    }
}

@Suite struct AskOutcomeTests {
    static let now = at("Europe/London", 2026, 12, 4, 7, 40)     // Friday
    static let roster = ["Hermes", "Codex", "Claude Code"]

    @Test(arguments: [
        ("lunch with Tom Friday 1pm", AskOutcome.add),
        ("remind me to post the parcel", .add),
        ("dentist on Tuesday at 10:30", .add),
        ("have Codex fix the failing test", .send),
        ("Hermes, read the newsletters from this week", .send),
        ("ask Claude Code to tidy the sync tests", .send),
        ("hand this to Hermes", .send),
        ("what did Priya want about the lease", .ask),
        ("when is the venue booking due?", .ask),
        ("summarise what Hermes did overnight", .ask),
        ("is the dentist on Tuesday?", .ask),
        ("the agent bundle essay", .ask),
        ("", .ask),
    ])
    func theGuess(_ line: String, _ want: AskOutcome) {
        #expect(AskOutcome.guess(line, agents: Self.roster, now: Self.now, calendar: calendar("Europe/London")) == want)
    }

    @Test func tappingTheCapsuleCyclesTheOutcome() {
        #expect(AskOutcome.ask.next == .add && AskOutcome.add.next == .send && AskOutcome.send.next == .ask)
    }
}

@Suite struct PhoneAddTests {
    static let cal = calendar("Europe/London")
    static let now = at("Europe/London", 2026, 12, 4, 7, 40)     // Friday 4 December, 07:40

    struct Want: Sendable, CustomStringConvertible {
        var line: String
        var kind: QuickAddKind
        var title: String
        var day: Int, month: Int
        var time: String?          // "HH:mm", nil for no time
        var allDay = false
        var description: String { line }
    }

    static let lines: [Want] = [
        Want(line: "lunch with Tom Friday 1pm", kind: .event, title: "Lunch with Tom", day: 11, month: 12, time: "13:00"),
        Want(line: "remind me to call the plumber tomorrow", kind: .reminder, title: "Call the plumber", day: 5, month: 12, time: nil),
        Want(line: "dentist on Tuesday at 10:30", kind: .event, title: "Dentist", day: 8, month: 12, time: "10:30"),
        Want(line: "coffee with Sam at 3", kind: .event, title: "Coffee with Sam", day: 4, month: 12, time: "15:00"),
        Want(line: "team dinner tonight", kind: .event, title: "Team dinner", day: 4, month: 12, time: "18:00"),
        Want(line: "pay the electricity bill on Monday", kind: .reminder, title: "Pay the electricity bill", day: 7, month: 12, time: nil),
        Want(line: "yoga tomorrow morning", kind: .event, title: "Yoga", day: 5, month: 12, time: "09:00"),
        Want(line: "call the garage Sunday evening", kind: .reminder, title: "Call the garage", day: 6, month: 12, time: "18:00"),
        Want(line: "stand-up at 9:15", kind: .event, title: "Stand-up", day: 4, month: 12, time: "09:15"),
        Want(line: "book the car service next Wednesday", kind: .reminder, title: "Book the car service", day: 9, month: 12, time: nil),
        Want(line: "drinks at noon on Saturday", kind: .event, title: "Drinks", day: 5, month: 12, time: "12:00"),
        Want(line: "remind me to water the plants tonight", kind: .reminder, title: "Water the plants", day: 4, month: 12, time: "18:00"),
        Want(line: "school concert Thursday 6pm", kind: .event, title: "School concert", day: 10, month: 12, time: "18:00"),
        Want(line: "haircut tomorrow 17:45", kind: .event, title: "Haircut", day: 5, month: 12, time: "17:45"),
        Want(line: "send slides to Priya on Friday afternoon", kind: .reminder, title: "Send slides to Priya", day: 11, month: 12, time: "14:00"),
        Want(line: "lunch today at 12:30", kind: .event, title: "Lunch", day: 4, month: 12, time: "12:30"),
        Want(line: "run along the canal in the afternoon", kind: .event, title: "Run along the canal", day: 4, month: 12, time: "14:00"),
        Want(line: "early breakfast at 7am", kind: .event, title: "Early breakfast", day: 5, month: 12, time: "07:00"),
        Want(line: "gallery opening on 12 December", kind: .event, title: "Gallery opening", day: 12, month: 12, time: nil, allDay: true),
        Want(line: "buy a birthday card on Saturday", kind: .reminder, title: "Buy a birthday card", day: 5, month: 12, time: nil),
    ]

    @Test(arguments: lines)
    func theDateReaderOnTwentyLines(_ want: Want) throws {
        let draft = try #require(PhoneAdd.read(want.line, now: Self.now, calendar: Self.cal), "\(want.line)")
        #expect(draft.kind == want.kind, "\(want.line)")
        #expect(draft.title == want.title, "\(want.line)")
        let c = Self.cal.dateComponents([.day, .month, .hour, .minute], from: draft.start)
        #expect(c.day == want.day && c.month == want.month, "\(want.line): \(c)")
        if let time = want.time {
            #expect(draft.timed && String(format: "%02d:%02d", c.hour!, c.minute!) == time, "\(want.line): \(c)")
        } else {
            #expect(!draft.timed, "\(want.line)")
        }
        #expect(draft.allDay == want.allDay, "\(want.line)")
    }

    @Test func theCapsuleSaysWhatReturnWillDo() throws {
        let lunch = try #require(PhoneAdd.read("lunch with Tom Saturday 1pm", now: Self.now, calendar: Self.cal))
        #expect(lunch.capsule(now: Self.now, calendar: Self.cal) == "Add event · Tomorrow 13:00")
        let dentist = try #require(PhoneAdd.read("dentist on Tuesday at 10:30", now: Self.now, calendar: Self.cal))
        #expect(dentist.capsule(now: Self.now, calendar: Self.cal) == "Add event · Tue 10:30")
        let gallery = try #require(PhoneAdd.read("gallery opening on 12 December", now: Self.now, calendar: Self.cal))
        #expect(gallery.capsule(now: Self.now, calendar: Self.cal) == "Add event · 12 Dec, all day")
        let card = try #require(PhoneAdd.read("buy a birthday card on Monday", now: Self.now, calendar: Self.cal))
        #expect(card.capsule(now: Self.now, calendar: Self.cal) == "Add reminder · Mon")
        #expect(lunch.end.timeIntervalSince(lunch.start) == 3600)
    }
}

@Suite struct TodayMergeTests {
    static let t0 = at("UTC", 2026, 12, 4, 7, 40)

    func event(_ id: String, _ ext: String, minutes: Double, prep: String = "") -> EventCard {
        EventCard(id: id, title: "Design review", start: Self.t0.addingTimeInterval(minutes * 60),
                  end: Self.t0.addingTimeInterval(minutes * 60 + 3600), externalID: ext, prep: prep)
    }

    @Test func theSameEventOnBothTakesTheMacsNote() {
        let merged = TodayMerge.events(phone: [event("p1", "X1", minutes: 80)], mac: [event("m1", "X1", minutes: 80, prep: "Bring the plan")])
        #expect(merged.map(\.id) == ["p1"])
        #expect(merged[0].prep == "Bring the plan")
    }

    @Test func thePhoneDecidesWhenAndWhether() {
        // Moved on the phone after the Mac's Brief: the phone's time stands and the old note no longer matches.
        let moved = TodayMerge.events(phone: [event("p1", "X1", minutes: 140)], mac: [event("m1", "X1", minutes: 80, prep: "Old")])
        #expect(moved.count == 1 && moved[0].start == Self.t0.addingTimeInterval(140 * 60) && moved[0].prep.isEmpty)
        // Only on the Mac (deleted on the phone, or not synced yet): left out.
        #expect(TodayMerge.events(phone: [], mac: [event("m1", "X1", minutes: 80)]).isEmpty)
        // Only on the phone (added in Calendar, Mac asleep): shown.
        #expect(TodayMerge.events(phone: [event("p2", "X2", minutes: 30)], mac: []).map(\.id) == ["p2"])
    }

    @Test func anAmbiguousNoteIsLeftOut() {
        let twoOnMac = TodayMerge.events(phone: [event("p1", "X1", minutes: 80)],
                                         mac: [event("m1", "X1", minutes: 80, prep: "A"), event("m2", "X1", minutes: 80, prep: "B")])
        #expect(twoOnMac[0].prep.isEmpty)
        let noID = TodayMerge.events(phone: [event("p1", "", minutes: 80)], mac: [event("m1", "", minutes: 80, prep: "A")])
        #expect(noID[0].prep.isEmpty)
    }

    @Test func withoutAccessTheMacsCopyStands() {
        let mac = [event("m2", "X2", minutes: 200), event("m1", "X1", minutes: 80)]
        #expect(TodayMerge.events(phone: nil, mac: mac).map(\.id) == ["m1", "m2"])
    }

    @Test func aTickedReminderStaysHiddenAgainstAnOldSnapshot() {
        let r = ReminderCard(id: "phone-r1", title: "Renew bike insurance", list: "Home", due: Self.t0, externalID: "R1")
        let old = ReminderCard(id: "mac-r1", title: "Renew bike insurance", list: "Home", due: Self.t0, externalID: "R1")
        // Ticked on the phone: gone from the phone's list and from the Mac's older copy, matched by external id.
        #expect(TodayMerge.reminders(phone: [r], mac: [old], ticked: ["phone-r1", "R1"]).isEmpty)
        #expect(TodayMerge.reminders(phone: nil, mac: [old], ticked: ["phone-r1", "R1"]).isEmpty)
        #expect(TodayMerge.reminders(phone: nil, mac: [old], ticked: []).map(\.id) == ["mac-r1"])
    }

    @Test func theStripShowsWhatIsLeftOfToday() {
        let cal = calendar("UTC")
        let past = EventCard(id: "a", title: "Early", start: Self.t0.addingTimeInterval(-7200), end: Self.t0.addingTimeInterval(-3600))
        let now = EventCard(id: "b", title: "Now", start: Self.t0.addingTimeInterval(-600), end: Self.t0.addingTimeInterval(600))
        let next = EventCard(id: "c", title: "Next", start: Self.t0.addingTimeInterval(1440), end: Self.t0.addingTimeInterval(3600))
        let tomorrow = EventCard(id: "d", title: "Tomorrow", start: Self.t0.addingTimeInterval(86_400), end: Self.t0.addingTimeInterval(90_000))
        let due = ReminderCard(id: "r", title: "Due", list: "", due: Self.t0.addingTimeInterval(3600))
        let later = ReminderCard(id: "s", title: "Next week", list: "", due: Self.t0.addingTimeInterval(7 * 86_400))
        let strip = TodayStripContent(events: [past, now, next, tomorrow], reminders: [due, later], now: Self.t0, calendar: cal)
        #expect(strip.events.map(\.id) == ["b", "c"])
        #expect(strip.reminders.map(\.id) == ["r"])
        #expect(strip.next?.id == "c")
        #expect(TodayStripContent.countdown(to: next.start, now: Self.t0) == "in 24 min")
        #expect(TodayStripContent.countdown(to: Self.t0.addingTimeInterval(95 * 60), now: Self.t0) == "in 1 h 35 min")
        #expect(TodayStripContent.countdown(to: Self.t0.addingTimeInterval(4 * 3600), now: Self.t0) == nil)
    }
}

@Suite struct CanvasAndWordsTests {
    @Test func theSkyMovesOnlyWhenEverythingAllowsIt() {
        #expect(CanvasConditions().mode == .drifting)
        #expect(CanvasConditions(appActive: false).mode == .still)
        #expect(CanvasConditions(atTop: false).mode == .still)
        #expect(CanvasConditions(lowPower: true).mode == .still)
        #expect(CanvasConditions(reduceMotion: true).mode == .still)
        #expect(CanvasConditions(snapshot: true).mode == .still)
        #expect(CanvasConditions(reduceTransparency: true).mode == .flat)
        #expect(CanvasConditions(atTop: false, increaseContrast: true).mode == .flat)
    }

    @Test func theHeadlineCountsDown() {
        #expect(Headline.line(needs: 3, worthReading: 4) == "Three things need you.")
        #expect(Headline.line(needs: 1, worthReading: 0) == "One thing needs you.")
        #expect(Headline.line(needs: 12, worthReading: 0) == "12 things need you.")
        #expect(Headline.line(needs: 0, worthReading: 2) == "Nothing needs you. Two things worth a look.")
        #expect(Headline.line(needs: 0, worthReading: 2, cleared: true) == "All clear.")
        #expect(Headline.line(needs: 0, worthReading: 0) == "All clear.")
    }

    @Test func theMacsGreetingOnlyWhileItIsTheSamePartOfTheDay() {
        let cal = calendar("UTC")
        let morning = at("UTC", 2026, 12, 4, 7, 40)
        #expect(Greeting.line(mac: "Good morning, Alex", composed: morning, name: "Alex", now: morning.addingTimeInterval(3600), calendar: cal)
                == "Good morning, Alex")
        #expect(Greeting.line(mac: "Good morning, Alex", composed: morning, name: "Alex", now: at("UTC", 2026, 12, 4, 19), calendar: cal)
                == "Good evening, Alex")
        #expect(Greeting.line(mac: nil, composed: nil, name: "", now: at("UTC", 2026, 12, 4, 14), calendar: cal) == "Good afternoon")
    }

    @Test func theBloomFollowsWhatMostNeedsYou() {
        #expect(Bloom.section(waitingAgents: 1, needsYouMail: 3, todayLeft: 2) == .agents)
        #expect(Bloom.section(waitingAgents: 0, needsYouMail: 3, todayLeft: 2) == .mail)
        #expect(Bloom.section(waitingAgents: 0, needsYouMail: 0, todayLeft: 2) == .today)
        #expect(Bloom.section(waitingAgents: 0, needsYouMail: 0, todayLeft: 0) == nil)
    }

    @Test func undoEndsAtAFixedMomentAndSurvivesARelaunch() throws {
        let t = at("UTC", 2026, 12, 4, 7, 40)
        let w = UndoWindow(label: "Added to Calendar", from: t)
        #expect(w.isOpen(at: t.addingTimeInterval(4.9)))
        #expect(!w.isOpen(at: t.addingTimeInterval(5)))
        #expect(w.remaining(at: t.addingTimeInterval(2.5)) == 0.5)
        let back = try JSONDecoder().decode(UndoWindow.self, from: JSONEncoder().encode(w))
        #expect(back == w)
    }

    @Test func everyPhaseHasASkyInBothAppearances() {
        for phase in AmbientPhase.allCases {
            for dark in [false, true] {
                let stops = AmbientTokens.stops(phase, dark: dark)
                #expect(stops.count == 3 && stops[0] != nil)
            }
        }
    }
}

@Suite struct CalendarServiceFakeTests {
    static let t0 = at("UTC", 2026, 12, 4, 7, 40)

    @Test func askingTurnsNeverAskedIntoTheAnswerAndNeverAsksTwice() async {
        let fake = FakeCalendarService(access: .unknown, answer: .denied)
        #expect(await fake.access() == .unknown)
        #expect(await fake.requestAccess() == CalendarAccessState(events: .denied, reminders: .denied))
        let granted = FakeCalendarService(access: CalendarAccessState(events: .denied, reminders: .notDetermined), answer: .granted)
        #expect(await granted.requestAccess() == CalendarAccessState(events: .denied, reminders: .granted))
    }

    @Test func addAndUndoLeaveNothingBehind() async throws {
        let fake = FakeCalendarService()
        let draft = try #require(PhoneAdd.read("lunch with Tom Friday 1pm", now: Self.t0, calendar: calendar("UTC")))
        let id = try await fake.add(draft)
        #expect(try await fake.events(from: Self.t0, to: Self.t0.addingTimeInterval(8 * 86_400)).map(\.title) == ["Lunch with Tom"])
        try await fake.remove(id)
        #expect(try await fake.events(from: Self.t0, to: Self.t0.addingTimeInterval(8 * 86_400)).isEmpty)
    }

    @Test func aTickedReminderLeavesTheListAndUndoBringsItBack() async throws {
        let r = ReminderCard(id: "r1", title: "Post the parcel", list: "Errands", due: Self.t0)
        let fake = FakeCalendarService(reminders: [r])
        try await fake.setCompleted("r1", true)
        #expect(try await fake.reminders(dueBefore: Self.t0.addingTimeInterval(60)).isEmpty)
        try await fake.setCompleted("r1", false)
        #expect(try await fake.reminders(dueBefore: Self.t0.addingTimeInterval(60)).map(\.id) == ["r1"])
    }

    @Test func noAccessMeansNoWrites() async throws {
        let fake = FakeCalendarService(access: CalendarAccessState(events: .denied, reminders: .denied))
        let draft = try #require(PhoneAdd.read("lunch with Tom Friday 1pm", now: Self.t0, calendar: calendar("UTC")))
        await #expect(throws: CalendarServiceError.noAccess) { _ = try await fake.add(draft) }
    }
}
