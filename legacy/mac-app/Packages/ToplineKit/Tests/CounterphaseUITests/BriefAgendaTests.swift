// The Brief's agenda (owner, 2 December 2026): the soon row, the short location, the day groups, which lower sections
// show and the held-back reminder count. Then the Brief rendered with 0, 2 and 8 agenda items in all four themes at 900
// and 620 pt. Synthetic events only. PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@Suite struct BriefAgendaRuleTests {
    let now = Timestamp(MailFixtures.now.timeIntervalSince1970)        // Tue 1 Dec 2026, 10:30 London
    let tz = TimeZone(identifier: "Europe/London")!
    var london: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = tz; c.locale = Locale(identifier: "en_GB"); return c }

    func ev(_ id: String, _ from: Int, _ to: Int, location: String = "", url: String = "") -> BriefEvent {
        BriefEvent(id: id, title: id, start: now + from * 60, end: now + to * 60, location: location, url: url)
    }

    // MARK: Soon

    @Test func soonIsHappeningNowOrWithinThirtyMinutes() {
        #expect(BriefAgenda.soon([ev("live", -10, 20)], now: now)?.id == "live")
        #expect(BriefAgenda.soon([ev("in25", 25, 60)], now: now)?.id == "in25")
        #expect(BriefAgenda.soon([ev("in30", 30, 60)], now: now)?.id == "in30")
        #expect(BriefAgenda.soon([ev("in31", 31, 60)], now: now) == nil)
        #expect(BriefAgenda.soon([ev("ended", -60, 0)], now: now) == nil, "ends exactly now: over")
        #expect(BriefAgenda.soon([], now: now) == nil)
    }

    @Test func onlyOneSoonRowTheNearestStartWins() {
        let block = ev("block", -120, 60), meeting = ev("meeting", 5, 35), later = ev("later", 20, 50)
        #expect(BriefAgenda.soon([block, later, meeting], now: now)?.id == "meeting")
        let justStarted = ev("started", -3, 30)
        #expect(BriefAgenda.soon([later, justStarted], now: now)?.id == "started")
        #expect(BriefAgenda.soon([ev("a", 10, 40), ev("b", -10, 40)], now: now)?.id == "b", "tie: the earlier start")
    }

    @Test func soonCountdown() {
        #expect(BriefAgenda.countdown(ev("x", 12, 40), now: now, calendar: london) == "in 12 min")
        #expect(BriefAgenda.countdown(BriefEvent(id: "x", title: "x", start: now + 30, end: now + 600), now: now, calendar: london) == "in 1 min")
        #expect(BriefAgenda.countdown(ev("x", -5, 30), now: now, calendar: london) == "now · ends 11:00")
        #expect(BriefAgenda.countdown(ev("x", 0, 30), now: now, calendar: london) == "now · ends 11:00")
    }

    // MARK: Location

    @Test func meetingServicesBecomeOneWord() {
        #expect(BriefLocation.clean("Microsoft Teams Meeting; TEAM-AS-HK-0042-Room") == "Teams")
        #expect(BriefLocation.clean("https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc") == "Teams")
        #expect(BriefLocation.clean("https://example.zoom.us/j/1234567890?pwd=abc") == "Zoom")
        #expect(BriefLocation.clean("Zoom Meeting") == "Zoom")
        #expect(BriefLocation.clean("https://meet.google.com/abc-defg-hij") == "Meet")
        #expect(BriefLocation.clean("Google Meet (instructions in description)") == "Meet")
        #expect(BriefLocation.clean("https://example.webex.com/meet/someone") == "Webex")
    }

    @Test func roomsAndAddressesStay() {
        #expect(BriefLocation.clean("Room 4.12") == "Room 4.12")
        #expect(BriefLocation.clean("  Riverside Primary  ") == "Riverside Primary")
        #expect(BriefLocation.clean("Harbour Dental\n12 Teacup Comet Street, Exampletown") == "Harbour Dental")
        #expect(BriefLocation.clean("Board room; Level 3") == "Board room")
        #expect(BriefLocation.clean("https://www.example.com/venue") == "example.com")
    }

    @Test func emptyLocationNamesTheLinksService() {
        #expect(BriefLocation.clean("") == "")
        #expect(BriefLocation.clean("", url: "https://meet.google.com/abc") == "Meet")
        #expect(BriefLocation.clean("", url: "https://meet.example.com/x") == "")
        #expect(BriefLocation.clean("Room 2", url: "https://example.zoom.us/j/1") == "Room 2", "a room beats the link")
    }

    // MARK: Days

    @Test func eventsGroupByDayAndRemindersJoinToday() {
        let rem = ReminderItem(id: "r", title: "r", due: now, matters: true, rank: 1, tier: .new)
        let days = BriefAgenda.days(events: [ev("tomorrow", 24 * 60, 25 * 60), ev("today", 60, 90), ev("live-from-yesterday", -14 * 60, 30)],
                                    reminders: [rem], now: now, timeZone: tz)
        #expect(days.map(\.offset) == [0, 1])
        #expect(days[0].cards.map(\.id) == ["e:live-from-yesterday", "e:today", "r:r"])
        #expect(days[1].cards.map(\.id) == ["e:tomorrow"])
        #expect(BriefAgenda.dayLabel(days[0], calendar: london) == "Today")
        #expect(BriefAgenda.dayLabel(days[1], calendar: london) == "Tomorrow · Wed 2 Dec")
        #expect(BriefAgenda.showsDayLabels(days))
        #expect(!BriefAgenda.showsDayLabels([days[0]]))
        #expect(BriefAgenda.showsDayLabels([days[1]]), "only tomorrow: say so")
    }

    @Test func screenOrderFollowsTheAgenda() {
        let c = BriefContent.compute(BriefFixtures.inputs, now: now, timeZone: tz)
        let ids = c.cards.prefix(5).map { $0.event?.title ?? $0.id }
        #expect(ids == ["Design review: winter release", "School pickup", "r:rem-1", "r:rem-2", "r:rem-3"])
    }

    // MARK: Held back

    @Test func heldBackCountsOnlyRelevantReminders() {
        func r(_ id: String, due: Int?, rank: Int, tier: Tier = .new, repeats: Bool = false, later: Timestamp? = nil) -> ReminderItem {
            ReminderItem(id: id, title: id, due: due.map { now + $0 * 60 }, repeats: repeats, matters: rank < 9, rank: rank, later: later, tier: tier)
        }
        let shown = r("shown", due: 60, rank: 1)
        let all = [
            shown,
            r("today", due: 120, rank: 1),                         // counts
            r("overdue", due: -26 * 60, rank: 0),                  // counts
            r("tomorrow", due: 22 * 60, rank: 2, tier: .recent),   // counts
            r("old-overdue", due: -60 * 24 * 60, rank: 0, tier: .earlier),
            r("next-week", due: 5 * 24 * 60, rank: 2, tier: .recent),
            r("undated", due: nil, rank: 9, tier: .held),
            r("snoozed", due: 60, rank: 1, later: now + 3600),
            r("routine", due: 600, rank: 1, repeats: true),
            r("routine-missed", due: -20 * 60, rank: 0, repeats: true), // counts
        ]
        #expect(BriefAgenda.heldReminders(all, shown: [shown], now: now, timeZone: tz) == 4)
        let noise = (0..<200).map { r("undated-\($0)", due: nil, rank: 9, tier: .held) }
        #expect(BriefAgenda.heldReminders(all + noise, shown: [shown], now: now, timeZone: tz) == 4, "undated ones never inflate it")
    }

    @Test func fixturesHoldBackOne() {
        let c = BriefContent.compute(BriefFixtures.inputs, now: now, timeZone: tz)
        #expect(c.heldReminders == 1, "the fourth due today; the routine waits for its hour, the rest are undated, later or snoozed")
    }

    // MARK: Lower sections

    @Test func emptySectionsStayOut() {
        let none = BriefExtras()
        #expect(!none.showsAgents && !none.showsWorld && none.showsSetupHint)
        let agentsOnly = BriefExtras(agentsSetUp: true)
        #expect(!agentsOnly.showsAgents && !agentsOnly.showsWorld && !agentsOnly.showsSetupHint, "set up but quiet: nothing")
        let feeds = BriefExtras(feedsSetUp: true)
        #expect(feeds.showsWorld && !feeds.showsAgents && !feeds.showsSetupHint)
        let posts = BriefExtras(personalPosts: true, agentsSetUp: true)
        #expect(posts.showsAgents && !posts.showsSetupHint)
        #expect(BriefExtras(agentItems: true).showsAgents)
    }

    @Test @MainActor func modelReadsItsSources() {
        let m = BriefFixtures.model()
        #expect(m.extras == BriefExtras(), "fixtures: nothing connected")
        m.worldNote = "Nothing new worth your time today."
        #expect(m.extras.showsWorld && !m.extras.showsSetupHint)
    }
}

@MainActor @Suite struct BriefAgendaSnapshotTests {
    typealias Theme = MailPolishSnapshotTests.Theme
    static var now: Timestamp { Timestamp(MailFixtures.now.timeIntervalSince1970) }
    static func at(_ m: Int) -> Timestamp { now + m * 60 }

    /// Synthetic events. The supplier call is the soon row (in 12 min, nearer than the stand-up that began 15 min ago).
    static let events: [BriefEvent] = [
        BriefEvent(id: "standup", title: "Team stand-up", start: at(-15), end: at(15), location: "Room 4.12", calendar: "Work", color: "#5B9CF0"),
        BriefEvent(id: "supplier", title: "Supplier call: spring range samples and the revised delivery schedule", start: at(12), end: at(42),
                   location: "Microsoft Teams Meeting; TEAM-AS-XX-0042-Example", calendar: "Work",
                   url: "https://teams.microsoft.com/l/meetup-join/example", color: "#5B9CF0"),
        BriefEvent(id: "lunch", title: "Lunch with Sam", start: at(150), end: at(210), location: "The Corner Café", calendar: "Family", color: "#3FB27F"),
        BriefEvent(id: "dentist", title: "Dentist", start: at(270), end: at(300), location: "Harbour Dental\n12 Teacup Comet Street, Exampletown",
                   calendar: "Family", color: "#3FB27F"),
        BriefEvent(id: "quarterly", title: "Quarterly review", start: at(22 * 60 + 30), end: at(23 * 60 + 30), location: "",
                   calendar: "Work", url: "https://example.zoom.us/j/1234567890", color: "#C46BD8"),
    ]

    func model(_ n: Int) -> BriefModel {
        let evs: [BriefEvent] = n == 0 ? [] : n == 2 ? [Self.events[1], Self.events[2]] : Self.events
        let rems = n == 8 ? BriefFixtures.reminders : []
        let m = BriefFixtures.model(inputs: BriefInputs(mail: MailFixtures.items, reminders: rems, calendar: .events(evs)),
                                    settings: BriefSettings(chips: [BriefChipSpec(.clock)]))
        m.caps = ["events": 5, "reminders": 3]
        return m
    }

    func render(_ n: Int, theme: Theme, width: CGFloat, suffix: String = "", configure: (BriefModel) -> Void = { _ in }) throws {
        let m = model(n)
        configure(m)
        let height: CGFloat = n == 8 ? 1900 : 1500
        let content = BriefView(model: m)
            .counterphaseTheme()
            .environment(\.colorScheme, theme == .light ? .light : .dark)
            .environment(\.apDarkStyle, theme == .graphite ? .graphite : theme == .mocha ? .mocha : .black)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(n) items, \(theme)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("agenda-\(n)\(suffix)-\(Int(width))-\(theme.rawValue).png"))
    }

    @Test func itemCounts() {
        #expect(model(0).content.agenda.isEmpty)
        #expect(model(2).cards.filter { $0.mail == nil }.count == 2)
        #expect(model(8).cards.filter { $0.mail == nil }.count == 8)
        #expect(BriefAgenda.soon(model(8).content.events, now: Self.now)?.id.hasPrefix("supplier") == true)
    }

    @Test(arguments: Theme.allCases)
    func agenda(_ theme: Theme) throws {
        for width: CGFloat in [900, 620] {
            for n in [0, 2, 8] { try render(n, theme: theme, width: width) }
        }
        // A selected ordinary row shows its "⋯" and Join's ↵; Out there connected replaces the setup line.
        try render(8, theme: theme, width: 900, suffix: "-selected") { m in
            if let q = m.cards.first(where: { $0.event?.title == "Quarterly review" }) { m.select(q.id) }
            m.worldNote = "Winter light (Example Journal) · A slower web (Sample Weekly)"
        }
    }

    @Test func aMissedRoutineStaysOnTodaysBriefUntilTheDayEnds() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "Europe/London")!
        let eight = Timestamp(cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 20))!.timeIntervalSince1970)
        let r = ReminderItem(id: "hair", title: "Routine", due: eight, repeats: true, matters: true, rank: 1, tier: .new)
        let eleven = eight + 3 * 3600
        #expect(BriefPicks.pickReminders([r], now: eleven).0.isEmpty, "without a calendar: the hour around its time only")
        #expect(BriefPicks.pickReminders([r], now: eleven, sameDay: cal).0.map(\.id) == ["hair"], "missed at 23:00: still today")
        #expect(BriefPicks.pickReminders([r], now: eight + 5 * 3600, sameDay: cal).0.isEmpty, "gone the next day")
        #expect(BriefPicks.pickReminders([r], now: eight - 3 * 3600, sameDay: cal).0.isEmpty, "not hours before its time")
    }
}
