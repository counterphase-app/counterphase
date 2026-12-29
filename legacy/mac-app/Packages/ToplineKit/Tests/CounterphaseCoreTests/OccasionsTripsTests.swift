// Upcoming's holidays and trips (3 December 2026): computed dates (Easter, the Islamic, Hebrew and Chinese calendars,
// Diwali, Mother's and Father's Day by country, clock changes), Nager.Date rows by region, merging, and the towns a
// calendar takes you to. Invented events and places only.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct OccasionsTests {
    let london = TimeZone(identifier: "Europe/London")!

    func days(_ year: Int, _ country: String?, _ name: String) -> [String] {
        BuiltInOccasions.year(year, country: country, timeZone: london).filter { $0.name == name }.map(\.day.text)
    }

    @Test func easterAndItsNeighbours() {
        #expect(BuiltInOccasions.easter(2026).text == "2026-04-05")
        #expect(BuiltInOccasions.easter(2027).text == "2027-03-28")
        #expect(BuiltInOccasions.easter(2028).text == "2028-04-16")
        #expect(days(2027, "GB", "Good Friday") == ["2027-03-26"])
        #expect(days(2027, "GB", "Ash Wednesday") == ["2027-02-10"])
    }

    @Test func otherCalendarsThroughFoundation() {
        #expect(days(2026, "GB", "Eid al-Fitr") == ["2026-03-20"])
        #expect(days(2026, "GB", "Ramadan begins") == ["2026-02-18"])
        #expect(days(2027, "GB", "Eid al-Adha") == ["2027-05-16"])
        #expect(days(2027, "GB", "Lunar New Year") == ["2027-02-06"])
        #expect(days(2026, "GB", "Hanukkah begins") == ["2026-12-05"])
        #expect(days(2026, "GB", "Rosh Hashanah") == ["2026-09-12"])
        #expect(days(2027, "GB", "Passover") == ["2027-04-22"], "Nisan in a Hebrew leap year")
        #expect(days(2026, "GB", "Diwali") == ["2026-11-08"])
        #expect(days(2040, "GB", "Diwali").isEmpty, "no table entry, no guess")
    }

    @Test func mothersAndFathersDayFollowTheHomeCountry() {
        #expect(days(2027, "GB", "Mother's Day") == ["2027-03-07"], "Mothering Sunday: three weeks before Easter")
        #expect(days(2027, "US", "Mother's Day") == ["2027-05-09"])
        #expect(days(2027, "ES", "Mother's Day") == ["2027-05-02"])
        #expect(days(2027, "GB", "Father's Day") == ["2027-06-20"])
        #expect(days(2027, "ES", "Father's Day") == ["2027-03-19"])
        #expect(days(2027, "AU", "Father's Day") == ["2027-09-05"])
        #expect(days(2027, nil, "Mother's Day").isEmpty, "no home country, no guess")
        #expect(days(2026, "GB", "Thanksgiving") == ["2026-11-26"])
    }

    @Test func clockChangesInTheHomeTimeZone() {
        let changes = BuiltInOccasions.clockChanges(year: 2027, timeZone: london)
        #expect(changes.map(\.day.text) == ["2027-03-28", "2027-10-31"])
        #expect(changes.map(\.name) == ["Clocks go forward", "Clocks go back"])
        #expect(changes[0].detail.contains("an hour") && changes[0].detail.contains("01:00"))
        #expect(changes[1].detail.contains("02:00"))
        #expect(BuiltInOccasions.clockChanges(year: 2027, timeZone: TimeZone(identifier: "Asia/Tokyo")!).isEmpty)
    }

    let rows: [NagerHoliday] = [
        NagerHoliday(date: "2027-01-01", name: "New Year's Day", countryCode: "GB", global: false, counties: ["GB-ENG", "GB-NIR", "GB-SCT", "GB-WLS"]),
        NagerHoliday(date: "2027-01-02", name: "2 January", countryCode: "GB", global: false, counties: ["GB-SCT"]),
        NagerHoliday(date: "2027-03-26", name: "Good Friday", countryCode: "GB"),
        NagerHoliday(date: "2027-03-29", name: "Easter Monday", countryCode: "GB", global: false, counties: ["GB-ENG", "GB-WLS", "GB-NIR"]),
        NagerHoliday(date: "2027-12-25", name: "Christmas Day", countryCode: "GB"),
        NagerHoliday(date: "2027-06-01", name: "Some Observance", countryCode: "GB", types: ["Observance"]),
    ]

    @Test func publicHolidaysByRegion() {
        let england = PublicHolidays.select(rows, region: HolidayRegion(country: "GB", subdivision: "GB-ENG"), home: true).map(\.name)
        #expect(england == ["New Year's Day", "Good Friday", "Easter Monday", "Christmas Day"])
        let scotland = PublicHolidays.select(rows, region: HolidayRegion(code: "GB-SCT")!, home: true).map(\.name)
        #expect(scotland == ["New Year's Day", "2 January", "Good Friday", "Christmas Day"])
        // The whole country: nationwide, or in at least half its regions.
        let whole = PublicHolidays.select(rows, region: HolidayRegion(country: "GB"), home: true).map(\.name)
        #expect(whole == ["New Year's Day", "Good Friday", "Easter Monday", "Christmas Day"])
        // Another country's holiday carries its code.
        let away = PublicHolidays.select(rows, region: HolidayRegion(country: "GB"), home: false)
        #expect(away.allSatisfy { $0.country == "GB" })
    }

    @Test func regionCodes() {
        #expect(HolidayRegion(code: "gb-eng")?.code == "GB-ENG")
        #expect(HolidayRegion(code: "ES")?.subdivision == nil)
        #expect(HolidayRegion(code: "England") == nil)
        #expect(HolidayRegion(country: "ES", subdivision: "GB-ENG").subdivision == nil, "a region of another country is dropped")
        #expect(HolidayRegion(code: "GB-SCT")?.name(locale: Locale(identifier: "en_GB")) == "Scotland")
        #expect(HolidayRegion.guess(locale: Locale(identifier: "en_GB"))?.code == "GB-ENG")
        #expect(HolidayRegion.guess(locale: Locale(identifier: "es_ES"))?.code == "ES")
    }

    @Test func mergingKeepsOneNamePerDayAndHonoursCategories() throws {
        let holidays = PublicHolidays.select(rows, region: HolidayRegion(code: "GB-ENG")!, home: true)
        let computed = BuiltInOccasions.year(2027, country: "GB", timeZone: london)
        let all = Occasions.byDay(public: holidays, computed: computed, enabled: Set(OccasionCategory.allCases))
        let christmas = try #require(all[DayKey("2027-12-25")])
        #expect(christmas.filter { $0.name.contains("Christmas") }.map(\.name) == ["Christmas Day"], "the festival is not repeated beside the bank holiday")
        #expect(christmas[0].category == .publicHoliday)
        #expect(christmas.map(\.name).contains("Hanukkah begins"), "other festivals that day stay")
        #expect(all[DayKey("2027-03-26")]?.map(\.name) == ["Good Friday"])
        #expect(all[DayKey("2027-03-28")]?.map(\.name).sorted() == ["Clocks go forward", "Easter Sunday"])
        let quiet = Occasions.byDay(public: holidays, computed: computed, enabled: [.publicHoliday])
        #expect(quiet[DayKey("2027-03-28")] == nil && quiet[DayKey("2027-12-25")]?.count == 1)
        let noBank = Occasions.byDay(public: holidays, computed: computed, enabled: [.festival])
        #expect(noBank[DayKey("2027-12-25")]?.first?.name == "Christmas Day" && noBank[DayKey("2027-12-25")]?[0].category == .festival)
        #expect(noBank[DayKey("2027-03-29")] == nil, "Easter Monday is a bank holiday only")
    }

    @Test func nagerRowsDecode() throws {
        let json = #"[{"date":"2027-05-03","localName":"Early May Bank Holiday","name":"Early May Bank Holiday","countryCode":"GB","fixed":false,"global":true,"counties":null,"launchYear":null,"types":["Public"]}]"#
        let rows = try PublicHolidays.decode(Data(json.utf8))
        #expect(rows.count == 1 && rows[0].counties == nil && rows[0].types == ["Public"])
    }
}

@Suite struct TripsTests {
    var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }()

    func at(_ day: Int, _ hour: Int = 9) -> Date {
        cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour))!
    }

    func event(_ title: String, _ location: String = "", day: Int, to: Int? = nil, allDay: Bool = false) -> TripEvent {
        TripEvent(id: title, title: title, location: location, start: allDay ? at(day, 0) : at(day),
                  end: allDay ? at((to ?? day) + 1, 0) : at(to ?? day, 11), allDay: allDay)
    }

    @Test func travelTitles() {
        #expect(TripText.destination("Flight to Lisbon (TP1351)") == "Lisbon")
        #expect(TripText.destination("Flight from London to Lisbon") == "Lisbon")
        #expect(TripText.destination("BA117 LHR → JFK") == "New York")
        #expect(TripText.destination("LHR-LIS") == "Lisbon")
        #expect(TripText.destination("London – Paris by Eurostar") == "Paris")
        #expect(TripText.destination("Flight to Lisbon – the long weekend") == "Lisbon")
        #expect(TripText.read(event("Train to Bristol", day: 3))?.1 == "Bristol")
        #expect(TripText.read(event("Flight to Lisbon", day: 3))?.0 == .flight)
        #expect(TripText.read(event("Eurostar to Paris", day: 3))?.0 == .train)
        // Not trips.
        #expect(TripText.read(event("A1 2025 review", day: 3)) == nil)
        #expect(TripText.read(event("Talk to Sam about the budget", day: 3)) == nil)
        #expect(TripText.read(event("Stand-up", "https://meet.example.com/abc", day: 3)) == nil)
        #expect(TripText.read(event("Dentist", "Room 4", day: 3)) == nil)
    }

    @Test func townsFromAddresses() {
        #expect(TripText.town(fromAddress: "Rua Augusta 1, 1100-048 Lisboa, Portugal")! == ("Lisboa", "PT"))
        #expect(TripText.town(fromAddress: "1 Cloudmoth Road, Cupertino, CA 95014, United States")! == ("Cupertino", "US"))
        #expect(TripText.town(fromAddress: "12 Clockwork Turnip Way, Bristol BS1 4DJ, UK")! == ("Bristol", "GB"))
        #expect(TripText.town(fromAddress: "Lisbon") == nil, "one part is not enough for any event")
        #expect(TripText.town(fromAddress: "Lisbon", single: true)! == ("Lisbon", nil))
        #expect(TripText.town(fromAddress: "Hotel Example, Avenida da Liberdade 10, Lisbon")! == ("Lisbon", nil))
        #expect(TripText.read(event("Hotel check-in", "Hotel Example, Rua Nova 2, Porto, Portugal", day: 3))! == (.stay, "Porto", "PT"))
        #expect(TripText.read(event("Workshop", "Example Hall, 5 Paper Planet Lane, Leeds, UK", day: 3))! == (.event, "Leeds", "GB"))
    }

    @Test func aTripCoversTheDaysBetweenOutboundAndReturn() {
        let events = [event("Flight to Lisbon", day: 4), event("Dinner", "10 Rua Nova, Lisbon, Portugal", day: 5),
                      event("Flight to London", day: 7), event("Lunch", "1 Mooncrumpet Lane, Bristol, UK", day: 10)]
        let signals = Trips.signals(events, calendar: cal)
        #expect(signals.map(\.town) == ["Lisbon", "Lisbon", "London", "Bristol"])
        let away: Set<String> = ["Lisbon", "Bristol"]
        let days = Trips.days(signals, isAway: { away.contains($0) }, calendar: cal)
        #expect(days.keys.map(\.text).sorted() == ["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-10"])
        #expect(days[DayKey("2026-12-04")]?.kind == .flight && days[DayKey("2026-12-05")]?.kind == .event)
        #expect(days[DayKey("2026-12-06")]?.reason == "Flight to Lisbon")
    }

    @Test func anOutboundWithNoReturnIsOneDayAndAStayCoversItsNights() {
        let out = Trips.signals([event("Flight to Lisbon", day: 4)], calendar: cal)
        #expect(Trips.days(out, isAway: { _ in true }, calendar: cal).keys.map(\.text) == ["2026-12-04"])
        let stay = Trips.signals([event("Stay in Porto", day: 12, to: 14, allDay: true)], calendar: cal)
        #expect(stay.first?.kind == .stay)
        #expect(Trips.days(stay, isAway: { _ in true }, calendar: cal).keys.map(\.text).sorted() == ["2026-12-12", "2026-12-13", "2026-12-14"])
        #expect(Trips.days(stay, isAway: { _ in false }, calendar: cal).isEmpty, "near home is not a trip")
    }
}

@Suite struct DayForecastTests {
    @Test func wordsSymbolsAndHover() {
        let f = DayForecast(day: DayKey("2026-12-03"), code: 61, high: 9.4, low: 3.6, rainChance: 70, wind: 18.2, sunrise: "07:46", sunset: "15:53")
        #expect(f.condition == "Light rain" && f.symbol == "cloud.rain.fill" && f.rangeText == "9° / 4°")
        #expect(f.detail == "Light rain, 9° / 4°, rain 70%, wind 18 km/h, sunrise 07:46, sunset 15:53")
        let trip = DayWeather(homeName: "London", home: f, away: TripStop(town: "Lisbon", kind: .flight, reason: "Flight to Lisbon"),
                              awayName: "Lisbon", awayForecast: DayForecast(day: f.day, code: 0, high: 17, low: 11))
        #expect(trip.isTrip && trip.help.contains("Lisbon (Flight to Lisbon): Clear, 17° / 11°") && trip.help.hasSuffix("Open-Meteo.com"))
        #expect(HomeTown.fromTimeZone(TimeZone(identifier: "America/New_York")!) == "New York")
        #expect(HomeTown.same("São Paulo", "sao paulo"))
    }
}
