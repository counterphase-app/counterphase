// The learning system's 0.1.0 slice (docs/proposals/2026-12-07-learning-system-fable.md §8; Marc's answers, 7 December
// 2026): a feed hidden in Feeds leaves the Brief, "No Leave by" drops travel, written comments never end silently,
// confirmed words count as a click (narrowest wins), and the learned page and Agenda say why in plain sentences.
// In-memory stores and synthetic items only.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore
import CounterphaseMail

@MainActor
private func learningCenter(_ now: Date) throws -> FeedbackCenter {
    let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
    c.now = { now }
    c.barSeconds = 600
    return c
}

private func briefFeedItem(_ id: Int64) -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: "Writer \(id)", title: "Item \(id)", link: URL(string: "https://example.org/\(id)"),
                       published: MailFixtures.now.addingTimeInterval(-3600), text: "", kind: .blog, seen: false)
    i.sourceTitle = "Source \(id)"
    return i
}

@MainActor @Suite struct HiddenFeedLeavesTheBriefTests {
    func brief() -> (BriefModel, SocialModel) {
        let now = MailFixtures.now
        let social = SocialModel(items: [briefFeedItem(1), briefFeedItem(2), briefFeedItem(3)], feeds: 3, now: { now })
        social.favourites = FeedFavourites(["Source 1", "Source 2", "Source 3"])
        let b = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        b.feeds = social
        b.repickFeeds()
        return (b, social)
    }

    @Test func neverInFeedsLeavesFromYourFeeds_unlessANarrowerBriefRuleSaysMore() throws {
        let (b, social) = brief()
        let c = try learningCenter(MailFixtures.now)
        b.taught = c
        #expect(b.feedPicks.map(\.id).sorted() == [1, 2, 3])
        let s = social.items[1].ruleSubject()
        c.give(.never, on: s, anchor: "feed:2", group: [try #require(s.targets.first { $0.kind == .source })])
        c.closeBar()
        social.setRules(c.rules)
        social.favourites = FeedFavourites(["Source 1", "Source 2", "Source 3"])     // setRules re-reads the stored stars
        b.setRules(c.rules)
        b.repickFeeds()
        #expect(b.feedPicks.map(\.id).sorted() == [1, 3], "hidden in Feeds, so not on the Brief")
        // A narrower Brief rule (More on this one item) brings it back: the narrowest wins.
        c.give(.more, on: social.items[1].ruleSubject(.brief), anchor: "brief:f:2")
        c.closeBar()
        b.setRules(c.rules)
        #expect(b.feedPicks.map(\.id).sorted() == [1, 2, 3])
    }

    @Test func lessInFeedsOnlyRanksLower() throws {
        let (b, social) = brief()
        let c = try learningCenter(MailFixtures.now)
        c.give(.less, on: social.items[0].ruleSubject(), anchor: "feed:1")
        c.closeBar()
        social.setRules(c.rules)
        social.favourites = FeedFavourites(["Source 1", "Source 2", "Source 3"])
        b.repickFeeds()
        #expect(b.feedPicks.contains { $0.item.id == 1 }, "Less is not hide")
    }

    @Test func neverInFeedsLeavesFromYourFavourites() async throws {
        let (b, social) = FavDemo.brief(model: FavDemo.Model())
        let c = try learningCenter(FavDemo.now)
        await b.favourites.settled()
        #expect(b.favourites.groups.flatMap(\.items).contains { $0.id == "f:610" }, "Owen's newsletter is a favourite")
        let quiet = try #require(social.items.first { $0.id == 610 })
        let s = quiet.ruleSubject()
        c.give(.never, on: s, anchor: "feed:610", group: [try #require(s.targets.first { $0.kind == .source })])
        c.closeBar()
        social.setRules(c.rules)
        b.repickFeeds()
        #expect(!b.favourites.groups.flatMap(\.items).contains { $0.id == "f:610" })
    }
}

@MainActor @Suite struct NoLeaveByTests {
    let now = Date(timeIntervalSince1970: 1_764_590_400)
    let place = "Riverside Climbing, Unit 17, Example Road"

    func brief() -> BriefModel {
        let start = Timestamp(now.timeIntervalSince1970) + 2 * 3600
        let events = [BriefEvent(id: "e1", title: "Climbing", start: start, end: start + 3600, location: place, calendar: "Family")]
        let now = now
        return BriefModel(inputs: BriefInputs(calendar: .events(events)), mailActions: PreviewMailActions(), now: { now })
    }

    @Test func noLeaveByDropsTravelTimeAndLeaveByUntilUndone() async throws {
        let store = try CounterphaseStore.inMemory()
        let b = brief()
        let c = try learningCenter(now)
        b.taught = c
        c.changed = { _ in b.setRules(c.rules) }
        let fake = StubTravelEstimator(points: [place: TravelPoint(latitude: 51.55, longitude: -0.05)])
        let now = now
        let t = TravelCoordinator(store: store, brief: b, estimator: fake,
                                  locator: FixedLocator(point: TravelPoint(latitude: 51.50, longitude: -0.12)), now: { now })
        b.onRefreshed = { t.briefRefreshed() }
        t.apply(TravelSettings(enabled: true))
        await t.pending?.value
        let e = try #require(b.cards.compactMap { if case .event(let e) = $0 { e } else { nil } }.first)
        #expect(b.travelLine(e) != nil)

        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        b.setNoTravel(e, true)
        #expect(b.noTravelRule(e) != nil && b.travelLine(e) == nil && b.travel.isEmpty, "gone at once")
        #expect(notices.last == "No Leave by for Climbing · Undo")
        #expect(c.rules.count == 1 && c.rules[0].cue == .noTravel)
        #expect(b.rules.isEmpty, "a cue never places: the event stays on the Brief")
        #expect(b.cards.contains { $0.id == BriefCard.event(e).id })
        let routes = await fake.routes
        t.briefRefreshed()
        await t.pending?.value
        #expect(await fake.routes == routes && b.travel.isEmpty, "the planner is not asked for it")

        c.undo()
        #expect(b.noTravelRule(e) == nil)
        await t.pending?.value
        #expect(b.travelLine(e) != nil, "Undo brings Leave by back")

        // Back on, then "Show Leave by again" lifts it.
        b.setNoTravel(e, true)
        b.setNoTravel(e, false)
        #expect(b.noTravelRule(e) == nil && c.rules.isEmpty)
    }

    @Test func aCueRuleNeverReplacesAThumbOnTheSameEvent() throws {
        let b = brief()
        let c = try learningCenter(now)
        b.taught = c
        c.changed = { _ in b.setRules(c.rules) }
        let e = try #require(b.cards.compactMap { if case .event(let e) = $0 { e } else { nil } }.first)
        b.setNoTravel(e, true)
        c.give(.less, on: BriefRuleSubjects.event(e), anchor: "brief:x")
        c.closeBar()
        #expect(c.rules.count == 2, "the click does not retire the cue, nor the cue the click")
        #expect(RuleCopy.cueLine(try #require(c.rules.first { $0.cue != nil })) == "No Leave by for Climbing.")
    }
}

@MainActor @Suite struct LearnedPageTests {
    @Test func rowsAreSentencesWithWhereTheyCameFrom() throws {
        let now = MailFixtures.now
        let c = try learningCenter(now)
        let s = briefFeedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        c.give(.less, on: s, anchor: "feed:1", group: [source])
        c.closeBar()
        let r = try #require(c.rules.first)
        #expect(LearnedCopy.sentence(r) == "Source 1 ranks lower in Feeds.")
        let stamp = Timestamp(now.timeIntervalSince1970)
        #expect(LearnedCopy.source(r, fired: 3, now: stamp) == "You clicked Less on " + RuleCopy.day(r.created) + " · used 3 times")

        c.give(.never, on: s, anchor: "feed:1", group: [source])
        c.closeBar()
        let hidden = try #require(c.rules.first)
        #expect(LearnedCopy.sentence(hidden) == "Source 1 is hidden in Feeds and on the Brief.")

        let e = BriefEvent(id: "e9", title: "Junior judo", start: stamp + 3600, end: stamp + 7200, calendar: "Family")
        let es = BriefRuleSubjects.event(e)
        var withTitle = es
        withTitle.title = e.title
        c.give(.less, on: withTitle, anchor: "brief:e9")
        c.closeBar()
        let one = try #require(c.rules.first { $0.destination == .brief })
        #expect(LearnedCopy.sentence(one) == "‘Junior judo’ is left out of the Brief.")
        c.give(.less, on: es, anchor: "brief:e9b", group: [try #require(es.targets.first { $0.kind == .source })])
        c.closeBar()
        let cal = try #require(c.rules.first { $0.destination == .brief && $0.targets.first?.kind == .source })
        #expect(LearnedCopy.sentence(cal) == "Family is left out of the Brief.")
        #expect(SettingsPane.taught.title == "Learning & You")
    }

    @Test func aCueRuleReadsAsItsCue() throws {
        let now = MailFixtures.now
        let r = KnowledgeRecord.cueRule(.noTravel, targets: [RuleTarget(.item, key: "event:e1:1", label: "This event")], title: "Climbing",
                                        now: Timestamp(now.timeIntervalSince1970))
        #expect(LearnedCopy.sentence(r) == "No Leave by for Climbing.")
        #expect(LearnedCopy.source(r, fired: 0, now: Timestamp(now.timeIntervalSince1970)).hasPrefix("You chose this on "))
    }
}

private struct WordsParser: RuleParsing {
    var result: RuleParseResult
    var delay: Duration = .zero
    func available() async -> Bool { true }
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult {
        if delay != .zero { try? await Task.sleep(for: delay) }
        return result
    }
}

/// A written comment always ends visibly: understood (applied, a sentence, Undo), unsure (chips), or kept as a note.
@MainActor @Suite struct WrittenCommentsNeverEndSilentlyTests {
    let now = MailFixtures.now

    func center(_ parser: (any RuleParsing)?) async throws -> FeedbackCenter {
        let c = try learningCenter(now)
        c.parser = parser
        try await Task.sleep(for: .milliseconds(20))
        return c
    }

    @Test func understoodAppliesAtOnceWithASentenceAndUndo() async throws {
        let s = briefFeedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        let c = try await center(WordsParser(result: .rule(RuleParse(effect: .less, targets: [source]))))
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.give(.less, on: s, anchor: "feed:1")
        c.setText("less from this feed")
        await c.submitText()
        let bar = try #require(c.bar)
        #expect(bar.ask == nil, "no preview step")
        #expect(c.rules.count == 1 && c.rules[0].targets == [source] && c.rules[0].origin == .told)
        #expect(c.rules[0].rule?.note == "less from this feed")
        #expect(bar.heard == .understood("Source 1 ranks lower in Feeds.") && bar.note == "Source 1 ranks lower in Feeds.")
        #expect(notices.last?.hasSuffix("· Undo") == true)
        c.closeBar()
        #expect(c.notes.isEmpty, "understood words are the rule's, not a note")
        c.undo()
        #expect(c.rules.isEmpty)
    }

    @Test func unsureOffersChipsAndAClosedBarKeepsTheWords() async throws {
        let s = briefFeedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        let author = try #require(s.targets.first { $0.kind == .author })
        let c = try await center(WordsParser(result: .rule(RuleParse(effect: .more, targets: [], sure: false, alternatives: [[source], [author]]))))
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.compose(on: s, anchor: "feed:1")
        c.setText("more from them")
        await c.submitText()
        #expect(c.bar?.heard == .unsure)
        guard case .unsure = c.bar?.ask else { Issue.record("expected chips"); return }
        #expect(c.rules.isEmpty)
        c.closeBar()
        #expect(c.notes.map(\.says) == ["more from them"] && notices.last == "I kept your note.")
        #expect(FeedbackNote.destination(c.notes[0]) == .feeds)
    }

    @Test func noModelKeepsTheNote() async throws {
        let c = try await center(nil)
        let s = briefFeedItem(1).ruleSubject()
        c.give(.less, on: s, anchor: "feed:1")
        c.setText("too much about heat pumps")
        await c.submitText()
        #expect(c.bar?.heard == .kept && c.bar?.note == "No assistant model, so pick chips. I kept your note.")
        #expect(c.notes.map(\.says) == ["too much about heat pumps"])
        #expect(c.rules.count == 1 && c.rules[0].origin == .chip, "the click stands")
        c.closeBar()
        #expect(c.notes.count == 1, "kept once, not again on close")
    }

    @Test func aFailedReadingKeepsTheNote() async throws {
        let c = try await center(WordsParser(result: .failed("The model is busy")))
        c.give(.less, on: briefFeedItem(1).ruleSubject(), anchor: "feed:1")
        c.setText("not on weekends")
        await c.submitText()
        #expect(c.bar?.heard == .kept && c.bar?.note == "The model is busy. I kept your note.")
        #expect(c.notes.count == 1)
        // Deleting it from the learned page, with Undo.
        let batch = try #require(c.deleteNote(c.notes[0].id))
        #expect(c.notes.isEmpty)
        c.undo(batch: batch)
        #expect(c.notes.count == 1)
    }

    @Test func theBarClosingWhileReadingKeepsTheWords() async throws {
        let s = briefFeedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        let c = try await center(WordsParser(result: .rule(RuleParse(effect: .less, targets: [source])), delay: .milliseconds(150)))
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.give(.less, on: s, anchor: "feed:1")
        c.setText("only the long ones")
        let reading = Task { await c.submitText() }
        try await Task.sleep(for: .milliseconds(30))
        #expect(c.bar?.parsing == true)
        c.closeBar()
        await reading.value
        #expect(c.bar == nil && c.notes.map(\.says) == ["only the long ones"] && notices.last == "I kept your note.")
        #expect(c.rules.count == 1 && c.rules[0].targets != [source], "the late reading changes nothing")
    }

    @Test func cancellingTheQuestionKeepsTheWords() async throws {
        let s = briefFeedItem(1).ruleSubject()
        let source = try #require(s.targets.first { $0.kind == .source })
        let author = try #require(s.targets.first { $0.kind == .author })
        let c = try await center(WordsParser(result: .rule(RuleParse(effect: .more, targets: [], sure: false, alternatives: [[source], [author]]))))
        c.compose(on: s, anchor: "feed:1")
        c.setText("more like this")
        await c.submitText()
        c.cancelAsk()
        c.closeBar()
        #expect(c.notes.map(\.says) == ["more like this"])
    }
}

/// Marc, 7 December 2026: confirmed words count the same as a click; the narrowest preference wins; noticed rules
/// come after anything stated.
@Suite struct PrecedenceTests {
    var cal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }
    func day(_ d: Int) -> Timestamp {
        Timestamp(cal.date(from: DateComponents(year: 2026, month: 12, day: d, hour: 16))!.timeIntervalSince1970)
    }
    func event(_ d: Int) -> BriefEvent {
        BriefEvent(id: "judo:\(day(d))", title: "Junior judo", start: day(d), end: day(d) + 3600, calendar: "Family", repeatDays: [2, 4, 7])
    }
    func rule(_ effect: RuleEffect, _ targets: [RuleTarget], origin: KnowledgeOrigin, at t: Timestamp, days: [Int]? = nil) -> KnowledgeRecord {
        var body = RuleBody.taught(effect, destination: .brief, targets: targets, now: t)
        body.days = days
        body.seriesDays = days == nil ? nil : [2, 4, 7]
        return KnowledgeRecord.taught(body, origin: origin, now: t)
    }

    @Test func aNewerNarrowerWrittenRuleBeatsAnOlderBroadClick() {
        let calendar = RuleTarget(.source, key: "calendar:Family", label: "Family")
        let series = RuleTarget.series(title: "Junior judo", calendar: "Family")
        let hideCalendar = rule(.less, [calendar], origin: .chip, at: day(1))
        let onlyWednesdays = rule(.less, [series], origin: .told, at: day(5), days: [4])
        let rules = [hideCalendar, onlyWednesdays]
        let wednesday = BriefRuleSubjects.event(event(9), calendar: cal)      // Wednesday 9 December
        let monday = BriefRuleSubjects.event(event(14), calendar: cal)        // Monday 14 December
        #expect(RuleResolver.winner(wednesday, rules: rules, now: day(6)) == nil, "it shows on Wednesdays")
        #expect(RuleResolver.winner(monday, rules: rules, now: day(6))?.record.id == onlyWednesdays.id)
        // Age does not matter: the narrower rule wins even when the broad click is newer.
        let laterClick = rule(.less, [calendar], origin: .chip, at: day(7))
        #expect(RuleResolver.winner(wednesday, rules: [onlyWednesdays, laterClick], now: day(8)) == nil)
        // A brand-new event in the same calendar is still hidden by the calendar rule.
        let other = BriefEvent(id: "x", title: "Dentist", start: day(9), end: day(9) + 600, calendar: "Family")
        #expect(RuleResolver.winner(BriefRuleSubjects.event(other, calendar: cal), rules: rules, now: day(6))?.record.id == hideCalendar.id)
    }

    @Test func wordsCountAsAClickAndNoticedComesLast() {
        let item = RuleTarget(.item, key: "event:judo:1", label: "This one")
        let calendar = RuleTarget(.source, key: "calendar:Family", label: "Family")
        let told = rule(.more, [calendar], origin: .told, at: day(5))
        let click = rule(.less, [calendar], origin: .chip, at: day(3))
        #expect(RuleResolver.ordered([click, told], destination: .brief, now: day(6)).first?.id == told.id, "the newest stated rule")
        let same = rule(.more, [calendar], origin: .told, at: day(3))
        #expect(RuleResolver.ordered([same, click], destination: .brief, now: day(6)).first?.id == click.id, "a click wins only the last tie")
        let noticed = rule(.never, [item], origin: .inferred, at: day(5))
        #expect(RuleResolver.ordered([noticed, click], destination: .brief, now: day(6)).first?.id == click.id, "stated before noticed")
    }
}

/// Agenda never loses an event; a hidden one says why on hover, with a link to the rule.
@MainActor @Suite struct AgendaWhyHiddenTests {
    @Test func aHiddenEventSaysWhyAndLinksToTheRule() async throws {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/London")!
        let monday = cal.date(from: DateComponents(year: 2026, month: 12, day: 7, hour: 9))!
        let lunch = cal.date(from: DateComponents(year: 2026, month: 12, day: 8, hour: 12))!
        let records = [EventRecord(id: "lunch", title: "Team lunch", start: lunch, end: lunch.addingTimeInterval(3600), calendar: "Work"),
                       EventRecord(id: "dentist", title: "Dentist", start: lunch.addingTimeInterval(7200), end: lunch.addingTimeInterval(9000),
                                   calendar: "Family")]
        let upcoming = UpcomingModel(reminders: .fixtures(records: []), roles: MemoryListRoles(), calendar: cal, now: { monday },
                                     openURL: { _ in })
        let source = EventsSource(store: InMemoryEventStore(records), timeZone: cal.timeZone, clock: { monday })
        upcoming.loadEvents = { from, to in try await source.range(from: from, to: to) }
        await upcoming.start()
        await upcoming.pending?.value
        let row = try #require(upcoming.index.days.flatMap(\.timed).first { $0.title == "Team lunch" })
        let other = try #require(upcoming.index.days.flatMap(\.timed).first { $0.title == "Dentist" })
        #expect(upcoming.hiddenWhy(row) == nil)

        let t = Timestamp(monday.timeIntervalSince1970)
        let work = RuleTarget(.source, key: "calendar:Work", label: "Work")
        let rule = KnowledgeRecord.taught(RuleBody.taught(.less, destination: .brief, targets: [work], now: t), origin: .chip, now: t)
        upcoming.setRules([rule])
        #expect(upcoming.hiddenWhy(row) == "Hidden from the Brief: Work is left out of the Brief. You chose this on 7 Dec.")
        #expect(upcoming.hiddenWhy(other) == nil)
        #expect(upcoming.notGoing(row) == nil, "not a weekday rule: listed as usual, not dimmed")
        var shown: String?
        upcoming.showRule = { shown = $0 }
        upcoming.showWhy(row)
        #expect(shown == rule.id)
    }

    @Test func aWeekdayRuleReadsAsItsDays() {
        let t = Timestamp(1_765_000_000)
        var body = RuleBody.taught(.less, destination: .brief, targets: [RuleTarget.series(title: "Junior judo", calendar: "Family")], now: t)
        body.days = [4]
        body.seriesDays = [2, 4, 7]
        let r = KnowledgeRecord.taught(body, origin: .told, now: t)
        #expect(LearnedCopy.sentence(r) == "Junior judo shows on the Brief only on Wednesdays.")
        #expect(LearnedCopy.why(r).hasSuffix("You wrote this on " + RuleCopy.day(t) + "."))
    }
}
