import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing

struct ReadingStatsStoreTests {
    @Test func batchesMergeByDayAreaAndCategory() throws {
        let store = try CounterphaseStore.inMemory()
        let day = "2026-12-05"
        try store.mergeReadingStats([
            ReadingStat(day: day, area: .mail, category: "newsletter", seconds: 26),
            ReadingStat(day: day, area: .mail, category: "other", seconds: 5),
            ReadingStat(day: day, area: .brief, category: "newsletter", seconds: 8),
            ReadingStat(day: "2026-12-04", area: .mail, category: "newsletter", seconds: 99),
        ])
        try store.mergeReadingStats([ReadingStat(day: day, area: .mail, category: "newsletter", seconds: 15)])
        let stats = try store.stats(from: day, through: day)
        #expect(stats.reading.count == 3)
        #expect(ReadingStats.byArea(stats.reading) == [.mail: 46, .brief: 8])
        #expect(ReadingStats.byCategory(stats.reading) == ["newsletter": 49, "other": 5])
    }

    @Test func retentionPrunesBothTablesAndKeepsTheCutoffDay() throws {
        let store = try CounterphaseStore.inMemory()
        let zone = try #require(TimeZone(identifier: "Pacific/Auckland"))
        let calendar = ReadingStats.localCalendar(timeZone: zone)
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 5)))
        for age in [366, 365, 0] {
            let date = try #require(calendar.date(byAdding: .day, value: -age, to: now))
            let day = ReadingStats.day(date, calendar: calendar)
            try store.mergeReadingStats([ReadingStat(day: day, area: .mail, category: "", seconds: 10)])
            try store.appendWriteLog(WriteLogEntry(ts: Int(date.timeIntervalSince1970), account: "fixture",
                                                   folder: "INBOX", uid: 1, action: "send", result: "ok"),
                                     statsAction: .sent, timeZone: zone)
        }

        try store.pruneStats(now: now, calendar: calendar)
        let stats = try store.stats(from: "2025-12-01", through: "2026-12-05")
        #expect(stats.reading.map(\.day) == ["2025-12-05", "2026-12-05"])
        #expect(stats.mail.map(\.day) == ["2025-12-05", "2026-12-05"])
        #expect(try store.writeLog().count == 3)
    }

    @Test func onlyVerifiedSemanticMailActionsEnterTheDailyTotals() throws {
        let store = try CounterphaseStore.inMemory()
        let zone = try #require(TimeZone(identifier: "Pacific/Auckland"))
        let calendar = ReadingStats.localCalendar(timeZone: zone)
        let midnight = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 5)))

        func log(_ action: String, _ countedAs: StatsMailAction?, _ result: String = "ok") throws {
            try store.appendWriteLog(WriteLogEntry(ts: Int(midnight.timeIntervalSince1970), account: "fixture",
                                                   folder: "INBOX", uid: 1, action: action, result: result),
                                     statsAction: countedAs, timeZone: zone)
        }

        try log("send", .sent)
        try log("send", .sent)
        try log("send", .sent, "failed: refused")
        try log("move->Custom archive", .archived)
        try log("-InboxLabel", .archived)
        try log("move->Trash", .deleted)
        try log("move->INBOX", nil)
        try log("+InboxLabel", nil)

        let stats = try store.stats(from: "2026-12-05", through: "2026-12-05")
        #expect(Dictionary(uniqueKeysWithValues: stats.mail.map { ($0.action, $0.count) }) == [.sent: 2, .archived: 2, .deleted: 1])
        #expect(try store.stats(from: "2026-12-04", through: "2026-12-04").mail.isEmpty)
        #expect(try store.writeLog().count == 8)
    }
}
