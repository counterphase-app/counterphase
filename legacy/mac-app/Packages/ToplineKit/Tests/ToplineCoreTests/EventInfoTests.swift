import Foundation
import Testing
import ToplineCore

struct EventInfoTests {
    @Test func decodesRowsWrittenBeforeCalendarColours() throws {
        let json = #"{"startsAt":816000000,"endsAt":816003600,"isAllDay":false,"location":"Example room"}"#
        let info = try JSONDecoder().decode(EventInfo.self, from: Data(json.utf8))
        #expect(info.calendarColour == nil)
        #expect(info.startsAt == Date(timeIntervalSinceReferenceDate: 816_000_000))
        #expect(info.location == "Example room")
    }

    @Test func roundTripsCalendarColour() throws {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let info = EventInfo(startsAt: start, endsAt: start.addingTimeInterval(3600), calendarColour: "#1234AB")
        let data = try JSONEncoder().encode(info)
        #expect(try JSONDecoder().decode(EventInfo.self, from: data) == info)
    }
}
