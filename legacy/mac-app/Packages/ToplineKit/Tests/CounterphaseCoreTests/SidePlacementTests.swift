// Where each chip shows (4 December 2026): the placement rule per kind, a section's items and moves, the one-time
// "moved" wording, and the destination's reading on the Brief's weather chip. Synthetic values only.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct SidePlacementTests {
    let clock = BriefChipSpec(.clock)
    let hk = BriefChipSpec(.worldClock, zone: "Asia/Hong_Kong")
    let ny = BriefChipSpec(.worldClock, zone: "America/New_York")
    let home = BriefChipSpec(.weather, place: "Testville")
    let away = BriefChipSpec(.weather, place: "Otherton")
    let fx = BriefChipSpec(.currency, from: "GBP", to: "CHF")
    let coin = BriefChipSpec(.crypto, coin: "bitcoin", vs: "gbp")
    let share = BriefChipSpec(.stock, symbol: "EXMP")
    let holiday = BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24")
    let flight = BriefChipSpec(.flight, date: "2026-12-20", flight: "BA117")

    @Test func eachKindHasOnePlace() {
        let place = BriefChipPlacement.placements([fx, home, clock, hk, away, coin, share, holiday, flight])
        #expect(place[clock.id] == .dateLine)
        #expect(place[home.id] == .briefWeather, "the first weather chip is the Brief's")
        #expect(place[away.id] == .side(.weather), "later ones are places in Weather")
        #expect(place[hk.id] == .side(.clocks))
        #expect([fx, coin, share].allSatisfy { place[$0.id] == .side(.markets) })
        #expect(place[holiday.id] == .side(.countdowns) && place[flight.id] == .side(.trips))
        #expect(BriefChipKind.allCases.filter { $0 != .clock }.allSatisfy { $0.glance != nil } && BriefChipKind.clock.glance == nil)
    }

    @Test func sectionsHoldTheirItemsInYourOrder() {
        let list = [ny, clock, fx, hk, home]
        #expect(BriefChipPlacement.items(.clocks, in: list) == [ny, hk])
        #expect(BriefChipPlacement.items(.weather, in: list).isEmpty, "the only weather chip is the Brief's")
        #expect(BriefChipPlacement.glances(list) == [.clocks, .markets])
        #expect(BriefChipPlacement.glances([clock, home]).isEmpty, "clock and weather: nothing moves")
        #expect(BriefChipPlacement.briefWeather(list) == home)
    }

    @Test func movesStayWithinASection() {
        var list = [ny, clock, fx, hk, home]
        #expect(BriefChipPlacement.canMove(hk.id, by: -1, in: list) && !BriefChipPlacement.canMove(ny.id, by: -1, in: list))
        BriefChipPlacement.move(hk.id, by: -1, in: &list)
        #expect(list == [hk, clock, fx, ny, home], "past chips of other sections, onto the next clock")
        #expect(!BriefChipPlacement.canMove(fx.id, by: 1, in: list), "alone in Markets")
        #expect(!BriefChipPlacement.canMove(home.id, by: -1, in: list), "the Brief's weather is not a side item")
    }

    @Test func movedLineNamesWhatMoved() {
        #expect(BriefChipPlacement.movedLine([clock, home]) == nil)
        #expect(BriefChipPlacement.movedLine([clock, hk, fx]) == "Your clocks and rates are in the side panel now.")
        #expect(BriefChipPlacement.movedLine([flight, holiday, hk, home, away]) == "Your clocks, weather places, countdowns and flights are in the side panel now.")
    }

    func london() -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }

    func at(_ s: String) -> Date {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = london().timeZone
        f.dateFormat = "yyyy-MM-dd HH:mm"
        return f.date(from: s)!
    }

    @Test func destinationShowsOnTheTravelDayAndTheEveningBefore() {
        let cal = london()
        let trip = DayKey("2026-12-05")
        let days = [trip: DayWeather(homeName: "Testville", home: nil, away: TripStop(town: "Lisbon", kind: .flight, reason: "Flight to Lisbon"),
                                     awayName: "Lisbon", awayForecast: DayForecast(day: trip, code: 0, high: 17.4, low: 11))]
        #expect(TripWeatherNote.note(days: days, now: at("2026-12-05 08:00"), calendar: cal)?.text == "→ Lisbon 17°")
        #expect(TripWeatherNote.note(days: days, now: at("2026-12-04 18:30"), calendar: cal)?.text == "→ Lisbon 17° tomorrow")
        #expect(TripWeatherNote.note(days: days, now: at("2026-12-04 12:00"), calendar: cal) == nil, "not before 17:00 the day before")
        #expect(TripWeatherNote.note(days: days, now: at("2026-12-06 09:00"), calendar: cal) == nil, "not the day after")
        let home = [trip: DayWeather(homeName: "Testville", home: DayForecast(day: trip, code: 3, high: 9, low: 4))]
        #expect(TripWeatherNote.note(days: home, now: at("2026-12-05 08:00"), calendar: cal) == nil, "a day at home")
    }
}
