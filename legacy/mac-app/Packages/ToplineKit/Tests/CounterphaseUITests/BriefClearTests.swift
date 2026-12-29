// Clearing a Brief section (Brief/BriefClear.swift) and the all-clear line (Brief/BriefAllClear.swift). Synthetic
// events, reminders, mail and feed items only; nothing is written to Calendar, Reminders or a mailbox.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

private let now = MailFixtures.now

private func feedItem(_ id: Int64, kind: FeedURL.Kind = .blog) -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: "Writer \(id)", title: "Item \(id)", link: URL(string: "https://example.org/\(id)"),
                       published: now.addingTimeInterval(-3600), text: "", kind: kind, seen: false)
    i.sourceTitle = "Source \(id)"
    return i
}

@MainActor @Suite struct BriefClearTests {
    @Test func todayMarksEventsDoneAndHidesRemindersThenZBringsThemBack() {
        let m = BriefFixtures.model()
        var savedDone: [String: Timestamp] = [:], savedHidden: [String: Timestamp] = [:]
        m.saveDoneEvents = { savedDone = $0 }
        m.saveHiddenHere = { savedHidden = $0 }
        let before = m.content.agenda.flatMap(\.cards)
        #expect(before.contains { $0.event != nil } && before.contains { $0.reminder != nil })
        #expect(m.canClear(.today))
        m.clear(.today)
        #expect(m.content.agenda.flatMap(\.cards).isEmpty, "the section empties")
        #expect(!savedDone.isEmpty && !savedHidden.isEmpty)
        #expect(m.status.hasPrefix("Cleared") && m.status.hasSuffix("Z to undo"))
        #expect(m.status.contains("Calendar and Reminders keep them"))
        #expect(m.handle(.char("z")))
        #expect(m.content.agenda.flatMap(\.cards).map(\.id) == before.map(\.id), "Z brings back exactly the batch")
        #expect(savedDone.isEmpty && savedHidden.isEmpty)
    }

    @Test func remindersAreNeverCompletedInBulk() async {
        let reminders = PreviewReminderCompletion()
        let m = BriefFixtures.model(reminderActions: reminders)
        m.clear(.today)
        await m.pending?.value
        #expect(await reminders.completed.isEmpty, "hidden from the Brief only")
    }

    @Test func hiddenRemindersStayOffAfterARelaunchUntilTomorrow() {
        let m = BriefFixtures.model()
        var saved: [String: Timestamp] = [:]
        m.saveHiddenHere = { saved = $0 }
        m.clear(.today)
        let again = BriefFixtures.model()
        again.loadHiddenHere(saved.merging(["r:old": BriefFixtures.nowStamp - 10]) { a, _ in a })
        #expect(!again.content.agenda.flatMap(\.cards).contains { $0.reminder != nil })
        #expect(again.hiddenHere["r:old"] == nil, "past entries are dropped")
        #expect(saved.values.allSatisfy { $0 > BriefFixtures.nowStamp && $0 <= BriefFixtures.nowStamp + 86_400 }, "until the day's end")
    }

    @Test func mailIsArchivedAsOneBatch() async {
        let actions = PreviewMailActions()
        let m = BriefFixtures.model(mailActions: actions)
        let shown = m.content.mail.filter { MailPresentation.archiveRefusal($0) == nil }.map(\.id)
        #expect(!shown.isEmpty && m.canClear(.mail))
        m.clear(.mail)
        #expect(m.status.hasPrefix("Archiving"))
        await m.pending?.value
        let calls = await actions.calls
        #expect(calls.map(\.0).allSatisfy { $0 == .archive })
        #expect(Set(calls.map(\.1)) == Set(shown), "exactly the mail shown")
        #expect(m.status.hasPrefix("Archived \(shown.count)"))
    }

    @Test func feedsAndOneGroupAreDismissedAndComeBack() {
        let social = SocialModel(items: [feedItem(1), feedItem(2, kind: .video), feedItem(3)], feeds: 3, now: { now })
        social.favourites = FeedFavourites(["Source 1", "Source 2", "Source 3"])
        var seen: [Int64] = [], unseen: [Int64] = []
        social.markSeen = { seen.append($0) }
        social.markUnseen = { unseen.append($0) }
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        brief.feeds = social
        brief.repickFeeds()
        let all = brief.feedPicks.map(\.id)
        #expect(all.count == 3)
        // One group: only To watch.
        let watch = FeedUse.of(feedItem(2, kind: .video))
        brief.clear(.feeds(watch))
        #expect(seen == [2] && brief.feedPicks.map(\.id).sorted() == [1, 3])
        #expect(brief.status.contains("They stay in Feeds"))
        brief.undo()
        #expect(unseen == [2] && brief.feedPicks.count == 3)
        // The whole section.
        brief.clear(.feeds(nil))
        #expect(brief.feedPicks.isEmpty && social.items.count == 3, "they stay in Feeds")
        brief.undo()
        #expect(brief.feedPicks.map(\.id).sorted() == all.sorted())
    }

    @Test func helpSaysWhatHappens() {
        #expect(BriefClearSection.feeds(nil).help == "Clear these from the Brief. They stay in Feeds")
        #expect(BriefClearSection.today.help.contains("reminders hidden"))
        #expect(BriefClearText.today(events: 1, reminders: 2).hasPrefix("Cleared 1 event and 2 reminders"))
        #expect(BriefClearText.mail(BulkArchiveOutcome(archived: [1, 2], failed: [3])) == "Archived 2 mails; 1 stayed in the inbox")
    }
}

// MARK: - All clear

@MainActor @Suite struct BriefAllClearTests {
    var london: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }

    func at(_ d: Int, _ h: Int) -> Date { london.date(from: DateComponents(year: 2027, month: 3, day: d, hour: h))! }

    @Test func linesFitTheHourAndTheWeather() {
        let rain = BriefWeather(place: "Town", temperature: 9, sky: "Light rain", code: 61)
        let sun = BriefWeather(place: "Town", temperature: 18, sky: "Clear", code: 0)
        #expect(BriefAllClear.sky(rain) == .wet && BriefAllClear.sky(sun) == .dry && BriefAllClear.sky(nil) == .unknown)
        #expect(BriefAllClear.sky(BriefWeather(place: "T", temperature: 1, sky: "Snow showers")) == .wet)
        #expect(BriefAllClear.fitting(hour: 2, sky: .wet).count == BriefAllClear.pool.count, "facts fit any hour")
        for topic in BriefAllClearLine.Topic.allCases {
            #expect(BriefAllClear.pool.filter { $0.topic == topic }.count >= 8, "plenty of \(topic)")
        }
        #expect(Set(BriefAllClear.pool.map(\.id)).count == BriefAllClear.pool.count, "ids are unique")
        for line in BriefAllClear.pool {
            #expect(!line.text.contains("!") && line.text.count <= 120 && line.text.hasSuffix("."), "short and calm: \(line.text)")
            #expect(!line.symbol.isEmpty)
        }
    }

    @Test func steadyPerVisitAndNeverTwiceInARow() {
        var last: String?
        var seen: Set<String> = []
        for day in 1...28 {
            for hour in [8, 13, 19] {
                let date = at(day, hour)
                let pick = BriefAllClear.pick(now: date, calendar: london, visitStarted: date, weather: nil, last: last)
                #expect(pick.id != last, "never the same twice in a row")
                #expect(BriefAllClear.pick(now: date.addingTimeInterval(600), calendar: london, visitStarted: date, weather: nil, last: last) == pick,
                        "steady through redraws")
                seen.insert(pick.id)
                last = pick.id
            }
        }
        #expect(seen.count >= 20, "varied")
    }

    @Test func theBriefShowsItOnlyWhenNothingIsLeft() {
        let full = BriefFixtures.model()
        #expect(!full.isAllClear)
        var clock = at(3, 10)
        let empty = BriefModel(inputs: BriefInputs(calendar: .events([])), mailActions: PreviewMailActions(), calendar: london, now: { clock })
        #expect(empty.isAllClear)
        let first = empty.allClearLine(at: clock)
        #expect(empty.allClearLine(at: clock.addingTimeInterval(300)) == first, "steady")
        clock = at(3, 14)                   // a new day-part: a new line, never the same one
        empty.noteVisit()
        #expect(empty.allClearLine(at: clock) != first)
    }
}
