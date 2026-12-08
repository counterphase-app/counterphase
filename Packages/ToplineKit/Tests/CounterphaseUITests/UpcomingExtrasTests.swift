// Weather and holidays on Upcoming's days (3 December 2026), on fakes and an in-memory store: holidays fetched once
// per country and year and kept in the store, forecasts at most every four hours, nothing without Open-Meteo's OK,
// nothing past the ten-day horizon, a trip shows home and destination, categories and regions from Settings, and the
// day columns rendered light and dark (PNGs with COUNTERPHASE_SNAPSHOTS). No network; invented places and events.

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

actor FakeForecasts: ForecastFetching {
    static let places: [String: GeoPlace] = [
        "london": GeoPlace(name: "London", latitude: 51.51, longitude: -0.13, country: "GB"),
        "lisbon": GeoPlace(name: "Lisbon", latitude: 38.72, longitude: -9.14, country: "PT"),
        "croydon": GeoPlace(name: "Croydon", latitude: 51.37, longitude: -0.10, country: "GB"),
    ]
    let first: DayKey
    let calendar: Calendar
    private(set) var located: [String] = []
    private(set) var fetched: [String] = []

    init(first: DayKey, calendar: Calendar) { self.first = first; self.calendar = calendar }

    func locate(_ town: String, country: String?) async throws -> GeoPlace? {
        located.append(town)
        return Self.places[town.lowercased()]
    }

    /// Sixteen days whatever is asked, so the horizon is the app's own.
    func daily(at place: GeoPlace, days: Int) async throws -> [DayForecast] {
        fetched.append(place.name)
        let warm = place.name == "Lisbon"
        return (0..<16).map { n in
            DayForecast(day: first.adding(days: n, calendar: calendar), code: warm ? 0 : 61, high: warm ? 17 : 9, low: warm ? 11 : 4,
                        rainChance: warm ? 0 : 70, wind: 12, sunrise: "07:46", sunset: "15:53")
        }
    }
}

actor FakeHolidays: HolidayFetching {
    private(set) var calls: [String] = []
    var failing = false
    func setFailing(_ on: Bool) { failing = on }

    func holidays(year: Int, country: String) async throws -> [NagerHoliday] {
        calls.append("\(country)-\(year)")
        if failing { throw URLError(.notConnectedToInternet) }
        switch country {
        case "GB": return [NagerHoliday(date: "\(year)-12-25", name: "Christmas Day", countryCode: "GB"),
                           NagerHoliday(date: "\(year)-12-28", name: "Boxing Day", countryCode: "GB"),
                           NagerHoliday(date: "\(year)-12-30", name: "St Andrew's Day (substitute)", countryCode: "GB", global: false, counties: ["GB-SCT"])]
        case "ES": return [NagerHoliday(date: "\(year)-12-08", name: "Immaculate Conception", countryCode: "ES")]
        default: return []
        }
    }
}

@MainActor final class ExtrasHarness {
    let store: CounterphaseStore
    let calendar = MailFixtures.clock.calendar
    var now = MailFixtures.now
    var prefs = UpcomingPreferences()
    var brief = BriefPreferences()
    let forecasts: FakeForecasts
    let holidays = FakeHolidays()
    let extras = UpcomingExtras()
    lazy var service = make()

    init(store: CounterphaseStore? = nil) throws {
        self.store = try store ?? CounterphaseStore.inMemory()
        forecasts = FakeForecasts(first: DayKey.of(MailFixtures.now, calendar: MailFixtures.clock.calendar), calendar: MailFixtures.clock.calendar)
        prefs.regions = ["GB-ENG"]
    }

    func make(extras: UpcomingExtras? = nil) -> UpcomingExtrasService {
        UpcomingExtrasService(extras: extras ?? self.extras, store: store, forecasts: forecasts, holidays: holidays, calendar: calendar,
                              locale: Locale(identifier: "en_GB"), now: { [unowned self] in self.now },
                              preferences: { [unowned self] in self.prefs }, brief: { [unowned self] in (self.brief, nil) })
    }

    func day(_ n: Int) -> DayKey { DayKey.of(calendar.date(byAdding: .day, value: n, to: now)!, calendar: calendar) }

    func refresh() async {
        service.refresh()
        await service.settle()
    }

    func event(_ title: String, _ location: String = "", day: Int) -> EventRecord {
        let start = UpcomingFixtures.at(day, 9)
        return EventRecord(id: title, title: title, start: start, end: start.addingTimeInterval(3600), location: location)
    }
}

@MainActor @Suite struct UpcomingHolidayTests {
    @Test func holidaysAreFetchedOncePerCountryAndYearAndKept() async throws {
        let h = try ExtrasHarness()
        await h.refresh()
        #expect(await h.holidays.calls == ["GB-2026", "GB-2027"])
        let christmas = try #require(h.extras.occasions[DayKey("2026-12-25")])
        #expect(christmas.first?.name == "Christmas Day" && christmas.first?.category == .publicHoliday)
        #expect(christmas.filter { $0.name.contains("Christmas") }.count == 1)
        #expect(h.extras.occasions[DayKey("2026-12-30")] == nil, "a Scottish holiday stays out of England")
        #expect(h.extras.occasions[DayKey("2026-12-24")]?.map(\.name) == ["Christmas Eve"], "computed on this Mac")
        await h.refresh()
        #expect(await h.holidays.calls.count == 2, "cached")
        // A relaunch reads the store: shown at once, nothing fetched.
        let again = try ExtrasHarness(store: h.store)
        again.service.refresh()
        #expect(again.extras.occasions[DayKey("2026-12-25")]?.first?.name == "Christmas Day")
        await again.service.settle()
        #expect(await again.holidays.calls.isEmpty)
        // A month later it is checked again.
        again.now = h.now.addingTimeInterval(31 * 86400)
        await again.refresh()
        #expect(await again.holidays.calls.contains("GB-2027"))
    }

    @Test func aFailedFetchWaitsAndKeepsComputedOccasions() async throws {
        let h = try ExtrasHarness()
        await h.holidays.setFailing(true)
        await h.refresh()
        #expect(await h.holidays.calls.count == 2)
        #expect(h.extras.occasions[DayKey("2026-12-25")]?.first?.category == .festival, "Christmas still shows, as a festival")
        await h.refresh()
        #expect(await h.holidays.calls.count == 2, "waits six hours")
        h.now = h.now.addingTimeInterval(7 * 3600)
        await h.holidays.setFailing(false)
        await h.refresh()
        #expect(await h.holidays.calls.count == 4)
        #expect(h.extras.occasions[DayKey("2026-12-25")]?.first?.category == .publicHoliday)
    }

    @Test func regionsAndCategoriesFromSettings() async throws {
        let h = try ExtrasHarness()
        h.prefs.regions = ["GB-ENG", "ES"]
        h.prefs.set(.festival, shown: false)
        h.prefs.set(.occasion, shown: false)
        await h.refresh()
        #expect(await Set(h.holidays.calls) == ["GB-2026", "GB-2027", "ES-2026", "ES-2027"])
        let spanish = try #require(h.extras.occasions[DayKey("2026-12-08")]?.first)
        #expect(spanish.country == "ES" && OccasionStyle.title(spanish) == "Immaculate Conception (ES)")
        #expect(h.extras.occasions[DayKey("2026-12-24")] == nil, "festivals off")
        #expect(h.extras.occasions[DayKey("2026-12-31")] == nil, "occasions off")
        // Web holidays off: nothing fetched, nothing public shown.
        let off = try ExtrasHarness()
        off.prefs.holidaysFromWeb = false
        await off.refresh()
        #expect(await off.holidays.calls.isEmpty)
        #expect(off.extras.occasions.values.flatMap { $0 }.allSatisfy { $0.category != .publicHoliday })
    }
}

@MainActor @Suite struct UpcomingWeatherTests {
    @Test func nothingWithoutOpenMeteosOK() async throws {
        let h = try ExtrasHarness()
        h.prefs.place = "London"
        await h.refresh()
        #expect(h.extras.weather.isEmpty)
        #expect(await h.forecasts.located.isEmpty)
        #expect(await h.forecasts.fetched.isEmpty)
    }

    @Test func theBriefsWeatherOKAndPlaceAreEnoughAndForecastsWaitFourHours() async throws {
        let h = try ExtrasHarness()
        h.brief.weatherOn = true
        h.brief.weatherPlace = "London"
        await h.refresh()
        #expect(await h.forecasts.located == ["London"])
        #expect(await h.forecasts.fetched == ["London"])
        #expect(h.extras.weather.count == UpcomingExtrasService.horizon, "ten days, though sixteen came back")
        #expect(h.extras.weather[h.day(UpcomingExtrasService.horizon)] == nil)
        let today = try #require(h.extras.weather[h.day(0)])
        #expect(today.homeName == "London" && today.home?.condition == "Light rain" && !today.isTrip)
        await h.refresh()
        #expect(await h.forecasts.fetched.count == 1, "fresh for four hours")
        h.now = h.now.addingTimeInterval(4 * 3600 + 60)
        await h.refresh()
        #expect(await h.forecasts.fetched.count == 2)
        #expect(await h.forecasts.located.count == 1, "the town is kept")
        // Switched off here: gone, though the Brief still has its OK.
        h.prefs.weather = false
        h.service.refresh()
        #expect(h.extras.weather.isEmpty)
    }

    @Test func aTripShowsHomeAndDestination() async throws {
        let h = try ExtrasHarness()
        h.prefs.weather = true
        h.prefs.place = "London"
        h.service.eventsChanged([h.event("Flight to Lisbon", day: 2), h.event("Flight to London", day: 5),
                                 h.event("Dentist", "4 Teacup Planet Mews, Croydon, UK", day: 7)])
        await h.service.settle()
        for n in 2...5 {
            let w = try #require(h.extras.weather[h.day(n)])
            #expect(w.isTrip && w.awayName == "Lisbon" && w.awayForecast?.highText == "17°" && w.home?.highText == "9°", "day \(n)")
        }
        #expect(h.extras.weather[h.day(1)]?.isTrip == false && h.extras.weather[h.day(6)]?.isTrip == false)
        #expect(h.extras.weather[h.day(7)]?.isTrip == false, "Croydon is near home")
        #expect(await Set(h.forecasts.fetched) == ["London", "Lisbon"])
        #expect(h.extras.weather[h.day(3)]?.help.contains("Lisbon (Flight to Lisbon): Clear, 17° / 11°") == true)
        // The same events again ask for nothing.
        let before = await h.forecasts.located.count
        h.service.eventsChanged([h.event("Flight to Lisbon", day: 2), h.event("Flight to London", day: 5),
                                 h.event("Dentist", "4 Teacup Planet Mews, Croydon, UK", day: 7)])
        await h.service.settle()
        #expect(await h.forecasts.located.count == before)
    }

    @Test func homeFallsBackToTheBriefThenTheTimeZone() {
        var prefs = UpcomingPreferences()
        var brief = BriefPreferences()
        let zone = TimeZone(identifier: "Europe/Madrid")!
        #expect(prefs.homeTown(brief: brief, file: nil, timeZone: zone) == "Madrid")
        brief.weatherOn = true
        brief.weatherPlace = "Getafe"
        #expect(prefs.homeTown(brief: brief, file: nil, timeZone: zone) == "Getafe")
        prefs.place = "Toledo"
        #expect(prefs.homeTown(brief: brief, file: nil, timeZone: zone) == "Toledo")
        #expect(prefs.weatherAllowed(brief: brief), "follows the Brief's OK")
        prefs.weather = false
        #expect(!prefs.weatherAllowed(brief: brief))
    }

    @Test func openMeteosDailyBlockParses() throws {
        let json = #"{"daily":{"time":["2026-12-03","2026-12-04"],"weather_code":[53,null],"temperature_2m_max":[10.9,11.8],"temperature_2m_min":[8.6,9.8],"precipitation_probability_max":[93,9],"wind_speed_10m_max":[17.6,8.3],"sunrise":["2026-12-03T07:46","2026-12-04T07:47"],"sunset":["2026-12-03T15:53","2026-12-04T15:53"]}}"#
        let days = try OpenMeteoWeather.parseDaily(Data(json.utf8))
        #expect(days.count == 1, "a day without a code is left out")
        #expect(days[0].day == DayKey("2026-12-03") && days[0].rainChance == 93 && days[0].sunrise == "07:46" && days[0].condition == "Drizzle")
    }

    @Test func everyHostIsDisclosed() {
        let all = NetworkDestinations.all
        #expect(all.first { $0.name == "Public holidays" }?.hosts == NagerHolidays.host)
        #expect(all.first { $0.name == "Weather" }?.what.contains("Agenda") == true)
    }
}

@MainActor @Suite struct UpcomingExtrasModelTests {
    static let tripEvents: [EventRecord] = {
        let out = UpcomingFixtures.at(3, 7), back = UpcomingFixtures.at(5, 18)
        return UpcomingFixtures.events + [
            EventRecord(id: "E-FLY-OUT", title: "Flight to Lisbon", start: out, end: out.addingTimeInterval(9000), calendar: "Travel", colour: "#5B8DEF"),
            EventRecord(id: "E-FLY-BACK", title: "Flight to London", start: back, end: back.addingTimeInterval(9000), calendar: "Travel", colour: "#5B8DEF"),
        ]
    }()

    /// Upcoming over the fixtures with weather and holidays wired as the app does.
    static func model(_ h: ExtrasHarness, reminders: RemindersViewModel) -> (UpcomingModel, UpcomingExtrasService) {
        let upcoming = UpcomingModel.fixtures(reminders: reminders, events: tripEvents)
        let service = h.make(extras: upcoming.extras)
        upcoming.eventsRead = { [weak service] in service?.eventsChanged($0) }
        return (upcoming, service)
    }

    @Test func theDaysAndTilesCarryWeatherAndHolidays() async throws {
        let h = try ExtrasHarness()
        h.prefs.weather = true
        h.prefs.place = "London"
        let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        let (m, service) = Self.model(h, reminders: reminders)
        await reminders.refresh(requestAccess: true)
        await m.start()
        await m.settle()
        await service.settle()
        let today = try #require(m.extras.weather(on: m.day(0).start, calendar: m.calendar))
        #expect(!today.isTrip && today.home != nil)
        #expect(m.extras.weather(on: m.day(4).start, calendar: m.calendar)?.awayName == "Lisbon")
        #expect(m.extras.weather(on: m.day(12).start, calendar: m.calendar) == nil, "past the horizon")
        // Christmas sits in a later tile.
        let tile = try #require(m.slots.first { $0.isTile && $0.start <= 24 && $0.end > 24 })
        #expect(m.holidays(in: tile).map(\.name).contains("Christmas Day"))
    }
}

@MainActor @Suite struct UpcomingSettingsTests {
    @Test func weatherRegionsAndCategoriesSave() throws {
        let h = try SettingsHarness()
        let m = h.model
        #expect(!m.upcomingWeatherOn && m.upcoming.weather == nil, "off until Open-Meteo has an OK")
        m.upcomingWeatherOn = true
        #expect(m.upcoming.weather == true && m.upcoming.weatherConsentAt == h.now)
        m.upcoming.regions = ["GB-ENG"]
        m.addHolidayCountry("ES")
        m.addHolidayCountry("ES")
        #expect(m.upcoming.regions == ["GB-ENG", "ES"])
        m.setHolidaySubdivision(HolidayRegion(code: "ES")!, to: "ES-CT")
        #expect(m.upcoming.regions == ["GB-ENG", "ES-CT"])
        #expect(m.holidaySubdivisions("GB").contains("GB-SCT"))
        m.upcoming.set(.clocks, shown: false)
        let again = h.reopened()
        #expect(again.upcoming.regions == ["GB-ENG", "ES-CT"] && !again.upcoming.shows(.clocks) && again.upcomingWeatherOn)
        again.removeHolidayRegion(HolidayRegion(code: "GB-ENG")!)
        again.removeHolidayRegion(HolidayRegion(code: "ES-CT")!)
        #expect(again.upcoming.regions == ["ES-CT"], "the last region stays")
    }
}

@MainActor @Suite struct UpcomingExtrasSnapshotTests {
    static let size = CGSize(width: 1320, height: 900)

    @Test(arguments: [ColorScheme.light, .dark])
    func weatherAndHolidays(_ scheme: ColorScheme) async throws {
        let s = scheme == .dark ? "dark" : "light"
        for (name, focus) in [("upcoming-weather-today", 0), ("upcoming-weather-trip", 3), ("upcoming-holiday-christmas", 24)] {
            let h = try ExtrasHarness()
            h.prefs.weather = true
            h.prefs.place = "London"
            let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
            let shell = ShellModel.fixtures(tab: .reminders, reminders: reminders)
            let roles = MemoryListRoles(["Bucket List": .reference, "Hikes": .reference, "Films to watch": .reference], suggestionDone: true)
            let upcoming = UpcomingModel.fixtures(reminders: reminders, roles: roles, events: UpcomingExtrasModelTests.tripEvents)
            let service = h.make(extras: upcoming.extras)
            upcoming.eventsRead = { [weak service] in service?.eventsChanged($0) }
            let model = ShellModel(tab: .reminders, sideOpen: false, mail: shell.mail, reminders: reminders, brief: shell.brief,
                                   agents: shell.agents, social: shell.social, upcoming: upcoming)
            await reminders.refresh(requestAccess: true)
            await upcoming.start()
            await upcoming.settle()
            upcoming.setFocus(focus)
            await upcoming.settle()
            await service.settle()
            #expect(!upcoming.extras.weather.isEmpty && !upcoming.extras.occasions.isEmpty)
            let view = ShellView(model: model)
                .counterphaseTheme()
                .environment(\.colorScheme, scheme)
                .environment(\.apStaticRendering, true)
                .frame(width: Self.size.width, height: Self.size.height)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            let image = try #require(renderer.cgImage, "render \(name)")
            #expect(image.width == Int(Self.size.width * 2))
            guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { continue }
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(s).png"))
        }
    }
}
