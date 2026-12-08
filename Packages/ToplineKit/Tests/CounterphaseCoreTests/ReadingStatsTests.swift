import CounterphaseCore
import Foundation
import Testing

struct ReadingStatsTests {
    @Test func savingABatchDoesNotExtendTheIdleDeadline() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var session = ReadingSession()
        session.begin(at: start)
        #expect(session.sample(at: start.addingTimeInterval(30))?.duration == 30)
        #expect(session.sample(at: start.addingTimeInterval(95))?.duration == 30)
        #expect(session.idleDeadline == nil)
        #expect(session.sample(at: start.addingTimeInterval(120)) == nil)
        #expect(session.end(at: start.addingTimeInterval(150)) == nil)
    }

    @Test func inputAfterIdleStartsAtTheInputTime() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var session = ReadingSession()
        session.begin(at: start)
        #expect(session.interact(at: start.addingTimeInterval(180))?.duration == 60)
        #expect(session.end(at: start.addingTimeInterval(189))?.duration == 9)
        #expect(session.interact(at: start.addingTimeInterval(300)) == nil)
    }

    @Test func inputBeforeIdleExtendsTheDeadline() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var session = ReadingSession()
        session.begin(at: start)
        #expect(session.interact(at: start.addingTimeInterval(50))?.duration == 50)
        #expect(session.sample(at: start.addingTimeInterval(60))?.duration == 10)
        #expect(session.sample(at: start.addingTimeInterval(120))?.duration == 50)
        #expect(session.idleDeadline == nil)
    }

    @Test func aLateCheckpointSplitsTimeAcrossLocalMidnight() throws {
        let zone = try #require(TimeZone(identifier: "Europe/London"))
        let calendar = ReadingStats.localCalendar(timeZone: zone)
        let midnight = try #require(calendar.date(from: DateComponents(year: 2026, month: 3, day: 30)))
        var session = ReadingSession()
        session.begin(at: midnight.addingTimeInterval(-20))
        let intervalEnded = session.end(at: midnight.addingTimeInterval(80))
        let interval = try #require(intervalEnded)
        let parts = ReadingStats.split(interval, calendar: calendar)
        #expect(parts.map(\.day) == ["2026-03-29", "2026-03-30"])
        #expect(parts.map(\.seconds) == [20, 40])
        #expect(ReadingStats.lastDays(7, endingAt: midnight, calendar: calendar).first == "2026-03-24")
        #expect(ReadingStats.lastDays(30, endingAt: midnight, calendar: calendar).first == "2026-03-01")
    }

    @Test func areaCategoryAndDailyTotalsCountTheSameSessionsOnce() {
        let stats = [
            ReadingStat(day: "2026-12-01", area: .mail, category: "newsletter", seconds: 70),
            ReadingStat(day: "2026-12-01", area: .agenda, seconds: 50),
            ReadingStat(day: "2026-12-03", area: .feeds, category: "newsletter", seconds: 23),
            ReadingStat(day: "2026-12-03", area: .mail, category: "other", seconds: 7),
        ]
        #expect(ReadingStats.byArea(stats) == [.mail: 77, .agenda: 50, .feeds: 23])
        #expect(ReadingStats.byCategory(stats) == ["newsletter": 93, "other": 7])
        #expect(ReadingStats.series(stats, days: ["2026-12-01", "2026-12-02", "2026-12-03"]) == [120, 0, 30])
    }
}
