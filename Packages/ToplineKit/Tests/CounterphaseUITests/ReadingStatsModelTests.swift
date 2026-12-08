import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor
struct ReadingStatsModelTests {
    @Test func focusChangesBatchBothAreasAndIgnoreTimeWithoutAnItem() async throws {
        let store = try CounterphaseStore.inMemory()
        let utc = try #require(TimeZone(secondsFromGMT: 0))
        let model = ReadingStatsModel(store: store, calendar: ReadingStats.localCalendar(timeZone: utc))
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let day = ReadingStats.day(start, calendar: model.calendar)
        let firstWindow = UUID()
        let secondWindow = UUID()

        model.view(ReadingTarget(area: .mail, id: "fixture-1", category: .newsletter), in: firstWindow, at: start)
        model.view(ReadingTarget(area: .mail, id: "fixture-2", category: .newsletter), in: firstWindow, at: start.addingTimeInterval(45))
        model.view(ReadingTarget(area: .agenda, id: "fixture-event"), in: secondWindow, at: start.addingTimeInterval(90))
        #expect(try store.stats(from: day, through: day).reading.isEmpty)

        model.view(nil, in: firstWindow, at: start.addingTimeInterval(95))
        model.view(nil, in: secondWindow, at: start.addingTimeInterval(300))
        model.noteActivity(in: secondWindow, at: start.addingTimeInterval(360))
        model.view(nil, in: secondWindow, at: start.addingTimeInterval(600))

        await model.waitForWrites()
        let stats = try store.stats(from: day, through: day).reading
        #expect(ReadingStats.byArea(stats) == [.mail: 90, .agenda: 60])
        #expect(ReadingStats.byArea(stats)[.mail] == ReadingStats.byCategory(stats)["newsletter"])
    }
}
