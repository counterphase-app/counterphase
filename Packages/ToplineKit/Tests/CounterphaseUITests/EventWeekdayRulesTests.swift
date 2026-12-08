// Weekday rules on repeating events (8 December 2026): a class on Monday, Wednesday and Saturday that the owner only goes
// to on Wednesdays. A thumbs down with "I only go on Wednesdays" becomes a series rule with weekdays; the Brief hides the
// other occurrences (and their travel), Agenda keeps them dimmed as "Not going", Undo brings everything back, words that
// cannot be read ask with the toggles, and the rule survives a relaunch. Synthetic events and places only; no windows.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

private let weekdayCal: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "Europe/London")!
    c.locale = Locale(identifier: "en_GB")
    return c
}()

private func at(_ day: Int, _ hour: Int) -> Date { weekdayCal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour))! }

/// Monday 7 December 2026, 09:00 in London.
private let monday: Date = at(7, 9)
private let place = "Riverside Leisure Centre, 4 Example Road"
private let mon = 2, wed = 4, sat = 7

private func ts(_ d: Date) -> Timestamp { Timestamp(d.timeIntervalSince1970) }

/// The class on Monday 16:00, Wednesday 16:00 and Saturday 10:00, as Calendar gives it (one series, its rule's days).
private func classRecords() -> [EventRecord] {
    [at(7, 16), at(9, 16), at(12, 10), at(14, 16)].map { start in
        EventRecord(id: "swim-series", title: "Swimming class", start: start, end: start.addingTimeInterval(45 * 60), location: place,
                    calendar: "Family", repeatDays: [mon, wed, sat])
    } + [EventRecord(id: "lunch", title: "Team lunch", start: at(8, 12), end: at(8, 13), calendar: "Work")]
}

private func briefEvents() -> [BriefEvent] {
    classRecords().map { r in
        BriefEvent(id: r.id, title: r.title, start: ts(r.start), end: ts(r.end), location: r.location,
                   calendar: r.calendar, repeatDays: r.repeatDays)
    }
}

private struct DaysParser: RuleParsing {
    var result: RuleParseResult
    func available() async -> Bool { true }
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult { .failed("old path") }
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String],
               repeatDays: [Int]) async -> RuleParseResult { result }
}

@MainActor
private struct Harness {
    let shell: ShellModel
    let brief: BriefModel
    let upcoming: UpcomingModel
    var center: FeedbackCenter { shell.taught }

    init(store: CounterphaseStore? = nil, parser: (any RuleParsing)? = nil) async throws {
        let brief = BriefModel(inputs: BriefInputs(calendar: .events(briefEvents())), mailActions: PreviewMailActions(), calendar: weekdayCal,
                               now: { monday })
        brief.caps["events"] = 10
        let upcoming = UpcomingModel(reminders: .fixtures(records: []), roles: MemoryListRoles(), calendar: weekdayCal, now: { monday },
                                     openURL: { _ in })
        let source = EventsSource(store: InMemoryEventStore(classRecords()), timeZone: weekdayCal.timeZone, clock: { monday })
        upcoming.loadEvents = { from, to in try await source.range(from: from, to: to) }
        let mail = MailViewModel(items: [], actions: PreviewMailActions(), clock: MailFixtures.clock)
        shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: brief, upcoming: upcoming)
        self.brief = brief
        self.upcoming = upcoming
        let center = shell.taught
        center.now = { monday }
        center.barSeconds = 600
        center.confirmSeconds = 600
        center.attach(KnowledgeStore((try store ?? CounterphaseStore.inMemory()).db))
        shell.pushRules(Set(RuleDestination.allCases))
        center.parser = parser
        if parser != nil { try await Task.sleep(for: .milliseconds(30)) }      // the parser's availability check
        await upcoming.start()
        await upcoming.pending?.value
    }

    var swimStarts: [Timestamp] {
        brief.cards.compactMap { if case .event(let e) = $0, e.title == "Swimming class" { e.start } else { nil } }
    }

    func card(_ start: Date) -> BriefCard? {
        brief.cards.first { if case .event(let e) = $0 { e.start == ts(start) } else { false } }
    }

    /// Agenda's row for the class on that day.
    func agendaRow(_ start: Date) -> UpcomingItem? {
        upcoming.index.days.flatMap(\.timed).first { $0.event?.start == ts(start) && $0.title == "Swimming class" }
    }

    /// A thumbs down on Monday's class, then words in the bar.
    func thumbsDownMonday(saying words: String) async throws {
        let card = try #require(card(at(7, 16)))
        center.give(.less, on: brief.subject(for: card), anchor: "brief:" + card.id)
        center.setText(words)
        await center.submitText(closeOnSuccess: true)
    }
}

@MainActor @Suite struct EventWeekdayRulesTests {
    @Test func theBarOffersThisOneEverySeriesTheCalendarAndSomeDays() async throws {
        let h = try await Harness()
        let card = try #require(h.card(at(7, 16)))
        let s = h.brief.subject(for: card)
        #expect(s.chips.map { $0.display(in: .brief) } == ["This one", "Every Swimming class", "Family"])
        #expect(s.weekday == mon && s.repeatDays == [mon, wed, sat] && s.offersDays)
        // A one-off event offers no series and no days.
        let lunch = try #require(h.card(at(8, 12)))
        let ls = h.brief.subject(for: lunch)
        #expect(ls.chips.map { $0.display(in: .brief) } == ["This one", "Work"] && !ls.offersDays)
    }

    @Test func onlyWednesdaysHidesTheOtherDaysOnTheBriefAndDimsThemOnAgendaInOneTick() async throws {
        let h = try await Harness(parser: DaysParser(result: .rule(RuleParse(effect: .less, targets: [], days: [wed]))))
        #expect(h.swimStarts == [ts(at(7, 16)), ts(at(9, 16)), ts(at(12, 10)), ts(at(14, 16))])
        try await h.thumbsDownMonday(saying: "I only go on Wednesdays")

        // The bar confirms in words before it closes; nothing has moved yet.
        let bar = try #require(h.center.bar)
        #expect(bar.daysLine == "Only on Wednesdays from now on")
        #expect(bar.days == [wed] && bar.recordID != nil)
        #expect(h.swimStarts.count == 4)
        let rule = try #require(h.center.rules.first { $0.keptDays != nil })
        #expect(rule.targets.map(\.isSeries) == [true] && rule.effect == .less && rule.destination == .brief)
        #expect(rule.rule?.note == "I only go on Wednesdays" && rule.origin == .told)
        #expect(RuleCopy.row(rule) == "Swimming class · only on Wednesdays")
        #expect(h.brief.status.contains("Only on Wednesdays from now on"))

        // The bar closes: the Brief and Agenda change together.
        h.center.done()
        #expect(h.swimStarts == [ts(at(9, 16))], "Monday the 7th and 14th and Saturday the 12th are hidden")
        #expect(h.card(at(12, 10)) == nil && h.card(at(7, 16)) == nil)
        #expect(h.card(at(8, 12)) != nil, "other events stay")
        let monRow = try #require(h.agendaRow(at(7, 16)))
        let satRow = try #require(h.agendaRow(at(12, 10)))
        let wedRow = try #require(h.agendaRow(at(9, 16)))
        #expect(h.upcoming.notGoing(monRow) == "Not going · Swimming class · only on Wednesdays")
        #expect(h.upcoming.notGoing(satRow) != nil)
        #expect(h.upcoming.notGoing(wedRow) == nil)
        #expect(h.upcoming.notGoing(try #require(h.upcoming.index.days.flatMap(\.timed).first { $0.title == "Team lunch" })) == nil)
    }

    @Test func undoBringsBackTheBriefAndAgenda() async throws {
        let h = try await Harness(parser: DaysParser(result: .rule(RuleParse(effect: .less, targets: [], days: [wed]))))
        try await h.thumbsDownMonday(saying: "only wednesdays")
        h.center.done()
        #expect(h.card(at(7, 16)) == nil)
        h.center.undo()
        #expect(h.swimStarts.count == 4)
        #expect(h.upcoming.notGoing(try #require(h.agendaRow(at(7, 16)))) == nil)
        #expect(h.center.rules.filter { $0.inForce(at: ts(monday)) }.isEmpty, "the thumbs down and its days both went")
    }

    @Test func hiddenOccurrencesLoseTheirTravel() async throws {
        let h = try await Harness(parser: DaysParser(result: .rule(RuleParse(effect: .less, targets: [], days: [wed]))))
        let store = try CounterphaseStore.inMemory()
        let fake = StubTravelEstimator(points: [place: TravelPoint(latitude: 51.55, longitude: -0.05)])
        let travel = TravelCoordinator(store: store, brief: h.brief, estimator: fake,
                                       locator: FixedLocator(point: TravelPoint(latitude: 51.50, longitude: -0.12)), now: { monday })
        travel.apply(TravelSettings(enabled: true, modes: [.driving]))
        await travel.pending?.value
        let today = "swim-series:\(ts(at(7, 16)))"
        #expect(h.brief.travel[today] != nil, "Monday's class has a Leave-by before the rule")

        try await h.thumbsDownMonday(saying: "I only go on Wednesdays")
        h.center.done()
        travel.briefRefreshed()
        await travel.pending?.value
        #expect(h.brief.travel.isEmpty, "no travel and no Leave-by for an occurrence the Brief hides")
    }

    @Test func wordsThatCannotBeReadAskWithTheToggles() async throws {
        let h = try await Harness(parser: DaysParser(result: .failed("Couldn't read that.")))
        try await h.thumbsDownMonday(saying: "it's complicated")
        let bar = try #require(h.center.bar)
        guard case .days(let line)? = bar.ask else { Issue.record("expected the days question, got \(String(describing: bar.ask))"); return }
        #expect(line == "Which days do you go? It repeats on Mondays, Wednesdays and Saturdays.")
        #expect(bar.daysOpen && bar.days == [wed, sat], "pre-filled: every day but this one")
        #expect(!h.center.rules.contains { $0.keptDays != nil }, "nothing changes until Save")
        h.center.toggleDay(sat)
        #expect(h.center.bar?.days == [wed])
        h.center.confirm()
        #expect(h.center.bar?.daysLine == "Only on Wednesdays from now on")
        #expect(h.center.rules.first { $0.keptDays != nil }?.keptDays == [wed])
    }

    @Test func withoutAModelTheCodeReadsWeekdays() async throws {
        let h = try await Harness()
        try await h.thumbsDownMonday(saying: "I don't go on Mondays or Saturdays")
        #expect(h.center.bar?.daysLine == "Only on Wednesdays from now on")
        let h2 = try await Harness()
        try await h2.thumbsDownMonday(saying: "nope")
        guard case .days? = h2.center.bar?.ask else { Issue.record("it should ask, never do nothing"); return }
    }

    @Test func theModelsDaysAreValidatedAgainstTheSeries() async throws {
        // Fridays: the class never falls on a Friday. The code refuses it and asks.
        let h = try await Harness(parser: DaysParser(result: .rule(RuleParse(effect: .less, targets: [], days: [6]))))
        try await h.thumbsDownMonday(saying: "only Fridays")
        guard case .days? = h.center.bar?.ask else { Issue.record("expected the question"); return }
        #expect(!h.center.rules.contains { $0.keptDays != nil })

        #expect(EventWeekdays.validate([wed], repeating: [mon, wed, sat]) == [wed])
        #expect(EventWeekdays.validate([sat, wed, wed], repeating: [mon, wed, sat]) == [wed, sat])
        #expect(EventWeekdays.validate([6], repeating: [mon, wed, sat]) == nil, "not a day it repeats on")
        #expect(EventWeekdays.validate([], repeating: [mon, wed, sat]) == nil, "at least one day")
        #expect(EventWeekdays.validate([mon, wed, sat], repeating: [mon, wed, sat]) == nil, "all of them changes nothing")
        #expect(EventWeekdays.validate([wed], repeating: [wed]) == nil, "a weekly event has no days to choose")
        #expect(EventWeekdays.validate(nil, repeating: [mon, wed]) == nil)
    }

    @Test func readingWeekdayWords() {
        let all = [mon, wed, sat]
        #expect(EventWeekdays.read("I only go on Wednesdays", repeating: all) == [wed])
        #expect(EventWeekdays.read("wed and sat only", repeating: all) == [wed, sat])
        #expect(EventWeekdays.read("Not on Mondays", repeating: all) == [wed, sat])
        #expect(EventWeekdays.read("never Saturdays or Mondays", repeating: all) == [wed])
        #expect(EventWeekdays.read("I go on Wednesdays, not Mondays", repeating: all) == [wed])
        #expect(EventWeekdays.read("too far away", repeating: all) == nil)
        #expect(EventWeekdays.plural([sat, mon, wed]) == "Mondays, Wednesdays and Saturdays")
    }

    @Test func theTogglesApplyAtOnceAndChipsTakeTheRuleBack() async throws {
        let h = try await Harness()
        let card = try #require(h.card(at(7, 16)))
        h.center.give(.less, on: h.brief.subject(for: card), anchor: "brief:" + card.id)
        h.center.openDays()
        #expect(h.center.bar?.days == [wed, sat] && h.center.bar?.daysLine == "Only on Wednesdays and Saturdays from now on")
        h.center.toggleDay(sat)
        #expect(h.center.bar?.days == [wed])
        h.center.toggleDay(wed)
        #expect(h.center.bar?.days == [wed] && h.center.bar?.note.isEmpty == false, "at least one day stays")
        let live = h.center.rules.filter { $0.inForce(at: ts(monday)) }
        #expect(live.count == 1 && live[0].keptDays == [wed], "one rule, revised")
        // "Every Swimming class": the whole series, without days.
        let series = try #require(h.brief.subject(for: card).series)
        h.center.toggle(series)
        #expect(h.center.bar?.days == nil && h.center.rules.filter { $0.inForce(at: ts(monday)) }.first?.keptDays == nil)
        h.center.undo()
        #expect(h.center.rules.filter { $0.inForce(at: ts(monday)) }.isEmpty)
    }

    @Test func theRuleSurvivesARelaunch() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("weekday-rule-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("counterphase.sqlite")
        do {
            let h = try await Harness(store: try CounterphaseStore(url: url),
                                      parser: DaysParser(result: .rule(RuleParse(effect: .less, targets: [], days: [wed]))))
            try await h.thumbsDownMonday(saying: "I only go on Wednesdays")
            h.center.done()
        }
        let again = try await Harness(store: try CounterphaseStore(url: url))
        let rule = try #require(again.center.rules.first { $0.keptDays != nil })
        #expect(rule.keptDays == [wed] && rule.rule?.seriesDays == [mon, wed, sat])
        #expect(again.card(at(7, 16)) == nil && again.card(at(12, 10)) == nil && again.card(at(9, 16)) != nil)
        #expect(again.upcoming.notGoing(try #require(again.agendaRow(at(12, 10)))) != nil)
    }

    @Test func settingsListsItInPlainWordsAndEditsTheDays() async throws {
        let h = try await Harness(parser: DaysParser(result: .rule(RuleParse(effect: .less, targets: [], days: [wed]))))
        try await h.thumbsDownMonday(saying: "I only go on Wednesdays")
        h.center.done()
        let rule = try #require(h.center.rules.first { $0.keptDays != nil })
        let rows = TaughtFilter().grouped(h.center.rules, now: ts(monday)).flatMap(\.1)
        #expect(rows.map(RuleCopy.row) == ["Swimming class · only on Wednesdays"])
        #expect(RuleCopy.line(rule) == "Swimming class shows on the Brief only on Wednesdays.")
        _ = h.center.edit(rule.id, effect: .less, targets: rule.targets, destination: .brief, days: [wed, sat])
        #expect(h.center.rules.first { $0.id == rule.id }?.keptDays == [wed, sat])
        #expect(h.card(at(12, 10)) != nil && h.card(at(7, 16)) == nil, "Saturday is back on the Brief at once")
        _ = h.center.edit(rule.id, effect: .less, targets: rule.targets, destination: .brief, days: [6])
        #expect(h.center.rules.first { $0.id == rule.id }?.keptDays == [wed, sat], "Friday is refused")
        _ = h.center.delete(rule.id)
        #expect(h.swimStarts.count == 4)
    }

    @Test func theSeriesDaysReachTheBriefFromCalendar() async throws {
        // Three weekly events with the same title make one series too; the Brief reads two weeks to know its days.
        let records = [at(7, 16), at(9, 16), at(12, 10)].enumerated().map { n, start in
            EventRecord(id: "swim-\(n)", title: "Swimming class", start: start, end: start.addingTimeInterval(2700), calendar: "Family",
                        repeatDays: [weekdayCal.component(.weekday, from: start)])
        }
        let source = EventsSource(store: InMemoryEventStore(records), timeZone: weekdayCal.timeZone, clock: { monday })
        let picked = try await source.upcoming().map(BriefEvent.init)
        #expect(picked.map(\.start) == [ts(at(7, 16))], "only today and tomorrow are picked")
        #expect(picked.first?.repeatDays == [mon, wed, sat])
        let round = BriefPicks.events(.array(picked.map(\.ical)), now: ts(monday), cap: 5, timeZone: weekdayCal.timeZone)
        #expect(round.first?.repeatDays == [mon, wed, sat], "the days survive the Brief's own re-pick")
    }

    @Test func thePromptAsksForDaysOnlyForARepeatingEvent() throws {
        let schema = try JSONSerialization.jsonObject(with: Data(RuleParsePrompt.schemaWithDaysJSON.utf8)) as? [String: Any]
        #expect((schema?["required"] as? [String])?.contains("days") == true)
        #expect(((schema?["properties"] as? [String: Any])?["days"]) != nil)
        #expect(RuleParsePrompt.schema(days: false) == RuleParsePrompt.schemaJSON)
        #expect(!RuleParsePrompt.system(conditions: false).contains("\"days\""))
        #expect(RuleParsePrompt.system(conditions: false, days: true).contains("\"days\""))
        let user = RuleParsePrompt.user(sentence: "I only go on Wednesdays", effect: .less, destination: .brief, targets: [], lists: [],
                                        repeatDays: [sat, mon, wed])
        #expect(user.contains("The event repeats on: monday, wednesday, saturday"))
        let parsed = RuleParsePrompt.parse(#"{"effect":"less","targets":["t2"],"new_targets":[],"condition":"always","list":"","fallback":"usual","sure":true,"alternatives":[],"days":["wednesday"]}"#,
                                           targets: [RuleTarget(.item, key: "event:x", label: "This one"),
                                                     RuleTarget.series(title: "Swimming class", calendar: "Family")],
                                           destination: .brief)
        #expect(parsed?.days == [wed] && parsed?.targets.first?.isSeries == true)
    }

    @Test func weekdayRulesNeverSortMail() {
        let body = { () -> RuleBody in
            var b = RuleBody.taught(.less, destination: .brief, targets: [RuleTarget.series(title: "Swimming class", calendar: "Family")],
                                    now: ts(monday))
            b.days = [wed]
            return b
        }()
        let r = KnowledgeRecord.taught(body, now: ts(monday))
        #expect(!r.sortsMailFromBrief)
        #expect(r.rank == 2, "a series is narrower than its calendar")
    }
}
