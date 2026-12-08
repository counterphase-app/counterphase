// Weather and holidays on Upcoming's days (owner's direction, 3 December 2026).
//
// Weather: each day within the forecast horizon (ten days) shows the forecast for home; a day with a trip in the
// calendar (a flight or train somewhere, a hotel stay, an event in another town: CounterphaseCore/Trips.swift) shows
// the destination too. Open-Meteo, under the same OK as the Brief's weather chip (or Settings → Upcoming's own
// switch). Only town names go to its geocoder and rounded coordinates to its forecast. Each place is fetched at most
// every four hours; forecasts and places are kept in the store, so a relaunch does not fetch again.
//
// Holidays: public holidays for the chosen regions from Nager.Date (only the country code and the year are sent),
// fetched once per country and year and checked again monthly; the festivals, occasions and clock changes are
// computed on this Mac (CounterphaseCore/Occasions.swift). Settings → Upcoming chooses the regions and categories.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// Settings → Upcoming.
public struct UpcomingPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.upcoming"
    public static let maxRegions = 4

    /// Weather on each day: nil follows the Brief (on while Open-Meteo has your OK there); true or false is this
    /// pane's own choice.
    public var weather: Bool? = nil
    /// When weather was switched on here (the disclosure beside the switch).
    public var weatherConsentAt: Date? = nil
    /// Home for the forecast; empty uses the Brief's weather place, then the time zone's city.
    public var place: String = ""
    /// Public holidays from Nager.Date.
    public var holidaysFromWeb: Bool = true
    /// Region codes ("GB-ENG", "ES"), home first. Empty uses the Mac's region.
    public var regions: [String] = []
    /// Categories switched off (raw values).
    public var hidden: [String] = []

    public init() {}

    enum CodingKeys: String, CodingKey { case weather, weatherConsentAt, place, holidaysFromWeb, regions, hidden }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        weather = try c.decodeIfPresent(Bool.self, forKey: .weather)
        weatherConsentAt = try c.decodeIfPresent(Date.self, forKey: .weatherConsentAt)
        place = try c.decodeIfPresent(String.self, forKey: .place) ?? ""
        holidaysFromWeb = try c.decodeIfPresent(Bool.self, forKey: .holidaysFromWeb) ?? true
        regions = try c.decodeIfPresent([String].self, forKey: .regions) ?? []
        hidden = try c.decodeIfPresent([String].self, forKey: .hidden) ?? []
    }

    /// The regions in force: the chosen ones (valid, at most four), else the Mac's region.
    public func holidayRegions(locale: Locale = .current) -> [HolidayRegion] {
        var seen = Set<String>()
        let chosen = regions.compactMap(HolidayRegion.init(code:)).filter { NagerCountries.codes.contains($0.country) && seen.insert($0.code).inserted }
        if !chosen.isEmpty { return Array(chosen.prefix(Self.maxRegions)) }
        return HolidayRegion.guess(locale: locale).map { [$0] } ?? []
    }

    public var enabled: Set<OccasionCategory> {
        Set(OccasionCategory.allCases.filter { !hidden.contains($0.rawValue) })
    }

    public func shows(_ c: OccasionCategory) -> Bool { !hidden.contains(c.rawValue) }

    public mutating func set(_ c: OccasionCategory, shown: Bool) {
        hidden.removeAll { $0 == c.rawValue }
        if !shown { hidden.append(c.rawValue) }
    }

    /// Whether Open-Meteo may be asked for Upcoming's weather.
    public func weatherAllowed(brief: BriefPreferences) -> Bool {
        weather ?? brief.consentedHosts.contains(BriefChipHosts.weather)
    }

    /// The home town: this pane's, else the Brief's weather place, else the time zone's city.
    public func homeTown(brief: BriefPreferences, file: [BriefChipSpec]?, timeZone: TimeZone) -> String? {
        let own = place.trimmingCharacters(in: .whitespaces)
        if !own.isEmpty { return own }
        if let p = BriefChipResolution.weatherPlace(brief, file: file) { return p }
        let last = brief.lastWeatherPlace.trimmingCharacters(in: .whitespaces)
        if !last.isEmpty { return last }
        return HomeTown.fromTimeZone(timeZone)
    }
}

/// What the day views read: weather and occasions by day. Filled by `UpcomingExtrasService`.
@MainActor @Observable
public final class UpcomingExtras {
    public internal(set) var weather: [DayKey: DayWeather] = [:]
    public internal(set) var occasions: [DayKey: [Occasion]] = [:]
    /// Today's forecast for the side panel's other weather places, by folded town name (4 December 2026).
    public internal(set) var elsewhere: [String: DayForecast] = [:]

    public init() {}

    public func weather(on date: Date, calendar: Calendar) -> DayWeather? {
        weather[.of(date, calendar: calendar)].flatMap { $0.isEmpty ? nil : $0 }
    }

    public func occasions(on date: Date, calendar: Calendar) -> [Occasion] { occasions[.of(date, calendar: calendar)] ?? [] }

    /// Public holidays from `from` for `days` days (the week and month tiles).
    public func holidays(from date: Date, days: Int, calendar: Calendar) -> [Occasion] {
        (0..<max(0, days)).flatMap { n -> [Occasion] in
            guard let d = calendar.date(byAdding: .day, value: n, to: date) else { return [] }
            return occasions(on: d, calendar: calendar).filter { $0.category == .publicHoliday }
        }
    }
}

/// The store's copies: forecasts by place, places by town, public holidays by country and year.
struct UpcomingExtrasCache: Codable, Sendable {
    static let key = "upcoming.extras.cache"

    struct Located: Codable, Sendable { var place: GeoPlace?; var at: Date }
    struct Holidays: Codable, Sendable { var rows: [NagerHoliday]; var at: Date }

    var forecasts: [String: PlaceForecast] = [:]
    var places: [String: Located] = [:]
    var holidays: [String: Holidays] = [:]
    /// Country-year → when a fetch last failed (tried again after `UpcomingExtrasService.failureWait`).
    var holidayFailures: [String: Date] = [:]

    static func load(_ store: CounterphaseStore) -> UpcomingExtrasCache { (try? store.setting(key, as: UpcomingExtrasCache.self)) ?? .init() }
    func save(_ store: CounterphaseStore) { try? store.setSetting(Self.key, json: self) }

    /// A country's regions: from its fetched holidays, and those with a known name.
    static func subdivisions(_ country: String, store: CounterphaseStore) -> [String] {
        let cache = load(store)
        var all = Set(cache.holidays.filter { $0.key.hasPrefix(country + "-") }.flatMap { $0.value.rows.flatMap { $0.counties ?? [] } })
        all.formUnion(HolidayRegion.subdivisionNames.keys.filter { $0.hasPrefix(country + "-") })
        return all.filter { $0.hasPrefix(country + "-") }.sorted { HolidayRegion(code: $0)?.name() ?? $0 < HolidayRegion(code: $1)?.name() ?? $1 }
    }

    static func placeKey(_ town: String, _ country: String?) -> String { HomeTown.fold(town) + "|" + (country ?? "") }
    static func holidayKey(_ country: String, _ year: Int) -> String { "\(country)-\(year)" }
}

@MainActor
public final class UpcomingExtrasService {
    /// Days with weather, today included: Open-Meteo's forecasts are useful about this far.
    public static let horizon = 10
    /// A place's forecast is fetched at most this often (a few times a day).
    public static let forecastAge: TimeInterval = 4 * 3600
    /// Public holidays are fetched once per country and year, then checked again after this.
    public static let holidayAge: TimeInterval = 30 * 86400
    /// A failed fetch or a town not found waits this long.
    public static let failureWait: TimeInterval = 6 * 3600
    public static let placeAge: TimeInterval = 90 * 86400
    /// Further than this from home is elsewhere.
    public static let awayMetres = 50_000.0
    /// New towns looked up per pass, so a full calendar never becomes a burst of requests.
    public static let lookupsPerPass = 8

    public let extras: UpcomingExtras
    let store: CounterphaseStore
    let forecasts: (any ForecastFetching)?
    let holidays: (any HolidayFetching)?
    let calendar: Calendar
    var now: @MainActor () -> Date
    var preferences: @MainActor () -> UpcomingPreferences
    var brief: @MainActor () -> (BriefPreferences, [BriefChipSpec]?)
    var locale: Locale

    /// The side panel's other weather places (weather chips after the Brief's), fetched under the Brief's Open-Meteo OK.
    public var places: @MainActor () -> [String] = { [] }
    /// Called after what the views read changed (the Brief takes the destination's and the places' forecasts).
    public var onApply: @MainActor () -> Void = {}

    private var cache: UpcomingExtrasCache
    private var events: [EventRecord] = []
    private var fetching: Task<Void, Never>?
    private var again = false
    /// Calls made, for tests.
    public private(set) var forecastRequests = 0
    public private(set) var lookupRequests = 0
    public private(set) var holidayRequests = 0

    public init(extras: UpcomingExtras, store: CounterphaseStore, forecasts: (any ForecastFetching)?, holidays: (any HolidayFetching)?,
                calendar: Calendar, locale: Locale = .current, now: @escaping @MainActor () -> Date,
                preferences: @escaping @MainActor () -> UpcomingPreferences,
                brief: @escaping @MainActor () -> (BriefPreferences, [BriefChipSpec]?)) {
        self.extras = extras; self.store = store; self.forecasts = forecasts; self.holidays = holidays; self.calendar = calendar
        self.locale = locale; self.now = now; self.preferences = preferences; self.brief = brief
        cache = UpcomingExtrasCache.load(store)
    }

    /// The events Upcoming has read changed: trips may have too.
    public func eventsChanged(_ events: [EventRecord]) {
        guard events != self.events else { return }
        self.events = events
        refresh()
    }

    /// Shows what is cached at once, then fetches what is missing or old. One fetch at a time; a request during one
    /// becomes one more pass.
    public func refresh() {
        apply()
        guard fetching == nil else { again = true; return }
        fetching = Task { [weak self] in
            guard let self else { return }
            repeat {
                self.again = false
                await self.fetchDue()
                self.apply()
            } while self.again
            self.fetching = nil
        }
    }

    /// Waits for the fetch in flight (tests).
    public func settle() async {
        while let f = fetching { await f.value }
    }

    /// Everything fetched is forgotten (Settings → Privacy, a wipe).
    public func clear() {
        cache = UpcomingExtrasCache()
        try? store.setSetting(UpcomingExtrasCache.key, nil)
        apply()
    }

    // MARK: Showing

    private var today: DayKey { .of(now(), calendar: calendar) }

    func apply() {
        let prefs = preferences()
        extras.occasions = occasions(prefs)
        extras.weather = weatherDays(prefs)
        extras.elsewhere = elsewhereToday()
        onApply()
    }

    /// Whether Open-Meteo may be asked for the side panel's places: the Brief's OK (not Agenda's own switch).
    private var placesAllowed: Bool { brief().0.consentedHosts.contains(BriefChipHosts.weather) }

    func elsewhereToday() -> [String: DayForecast] {
        guard placesAllowed else { return [:] }
        var out: [String: DayForecast] = [:]
        for town in places() {
            if let p = cache.places[UpcomingExtrasCache.placeKey(town, nil)]?.place, let f = cache.forecasts[p.key]?.day(today) {
                out[HomeTown.fold(town)] = f
            }
        }
        return out
    }

    func occasions(_ prefs: UpcomingPreferences) -> [DayKey: [Occasion]] {
        let regions = prefs.holidayRegions(locale: locale)
        let year = today.year
        var holidays: [Occasion] = []
        if prefs.holidaysFromWeb {
            for (i, r) in regions.enumerated() {
                for y in [year, year + 1] {
                    if let rows = cache.holidays[UpcomingExtrasCache.holidayKey(r.country, y)]?.rows {
                        holidays += PublicHolidays.select(rows, region: r, home: i == 0)
                    }
                }
            }
        }
        let home = regions.first?.country
        let computed = [year, year + 1].flatMap { BuiltInOccasions.year($0, country: home, timeZone: calendar.timeZone) }
        let from = today
        return Occasions.byDay(public: holidays.filter { $0.day >= from }, computed: computed.filter { $0.day >= from },
                               enabled: prefs.enabled)
    }

    /// The towns away from home by day, within the horizon. Towns not looked up yet count as home until they are.
    func trips(home: GeoPlace?) -> [DayKey: TripStop] {
        guard let home else { return [:] }
        let signals = tripSignals()
        return Trips.days(signals, isAway: { town in
            guard !HomeTown.same(town, home.name) else { return false }
            let key = UpcomingExtrasCache.placeKey(town, signals.first { $0.town == town }?.country)
            guard let p = cache.places[key]?.place else { return false }
            return p.point.distance(to: home.point) > Self.awayMetres
        }, calendar: calendar)
    }

    /// Trip signals that touch the forecast horizon.
    func tripSignals() -> [TripSignal] {
        let first = today, last = today.adding(days: Self.horizon - 1, calendar: calendar)
        let trip = events.map { TripEvent(id: $0.id, title: $0.title, location: $0.location, start: $0.start, end: $0.end, allDay: $0.allDay) }
        let all = Trips.signals(trip, calendar: calendar)
        // A trip that began before the horizon still covers its later days (an outbound flight last week).
        return all.filter { $0.through >= first.adding(days: -Trips.longestTrip, calendar: calendar) && $0.from <= last }
    }

    private func homePlace(_ prefs: UpcomingPreferences) -> GeoPlace? {
        let (b, file) = brief()
        guard let town = prefs.homeTown(brief: b, file: file, timeZone: calendar.timeZone) else { return nil }
        return cache.places[UpcomingExtrasCache.placeKey(town, nil)]?.place
    }

    func weatherDays(_ prefs: UpcomingPreferences) -> [DayKey: DayWeather] {
        let (b, _) = brief()
        guard prefs.weatherAllowed(brief: b), forecasts != nil || !cache.forecasts.isEmpty, let home = homePlace(prefs) else { return [:] }
        let homeForecast = cache.forecasts[home.key]
        let away = trips(home: home)
        var out: [DayKey: DayWeather] = [:]
        var d = today
        for _ in 0..<Self.horizon {
            var day = DayWeather(homeName: home.name, home: homeForecast?.day(d))
            if let stop = away[d], let p = cache.places[UpcomingExtrasCache.placeKey(stop.town, stop.country)]?.place,
               let f = cache.forecasts[p.key]?.day(d) {
                day.away = stop
                day.awayName = p.name
                day.awayForecast = f
            }
            if !day.isEmpty { out[d] = day }
            d = d.adding(days: 1, calendar: calendar)
        }
        return out
    }

    // MARK: Fetching

    private func fetchDue() async {
        await fetchHolidays()
        await fetchWeather()
    }

    private func fetchHolidays() async {
        let prefs = preferences()
        guard prefs.holidaysFromWeb, let holidays else { return }
        let year = today.year, at = now()
        var changed = false
        for r in prefs.holidayRegions(locale: locale) {
            for y in [year, year + 1] {
                let key = UpcomingExtrasCache.holidayKey(r.country, y)
                if let have = cache.holidays[key], at.timeIntervalSince(have.at) < Self.holidayAge { continue }
                if let failed = cache.holidayFailures[key], at.timeIntervalSince(failed) < Self.failureWait { continue }
                holidayRequests += 1
                do {
                    let rows = try await holidays.holidays(year: y, country: r.country)
                    cache.holidays[key] = .init(rows: rows, at: at)
                    cache.holidayFailures[key] = nil
                } catch {
                    cache.holidayFailures[key] = at       // the cached copy, if any, stays in use
                }
                changed = true
            }
        }
        if changed { cache.save(store) }
    }

    private func fetchWeather() async {
        let prefs = preferences()
        let (b, file) = brief()
        guard let forecasts else { return }
        var changed = false
        var lookups = 0
        func locate(_ town: String, _ country: String?) async -> GeoPlace? {
            let key = UpcomingExtrasCache.placeKey(town, country)
            let at = now()
            if let have = cache.places[key], at.timeIntervalSince(have.at) < (have.place == nil ? Self.failureWait : Self.placeAge) {
                return have.place
            }
            guard lookups < Self.lookupsPerPass else { return nil }
            lookups += 1
            lookupRequests += 1
            do {
                let place = try await forecasts.locate(town, country: country)
                cache.places[key] = .init(place: place, at: at)
                changed = true
                return place
            } catch {
                cache.places[key] = .init(place: nil, at: at)
                changed = true
                return nil
            }
        }
        func forecast(_ place: GeoPlace) async {
            let at = now()
            if let have = cache.forecasts[place.key], at.timeIntervalSince(have.fetchedAt) < Self.forecastAge, at >= have.fetchedAt { return }
            forecastRequests += 1
            guard let days = try? await forecasts.daily(at: place, days: Self.horizon) else { return }
            cache.forecasts[place.key] = PlaceForecast(place: place, fetchedAt: at, days: days)
            changed = true
        }
        // The side panel's other places first (few, and asked for by name).
        var placeKeys: [String] = []
        if placesAllowed {
            for town in places() {
                if let p = await locate(town, nil) { await forecast(p); placeKeys.append(p.key) }
            }
        }
        guard prefs.weatherAllowed(brief: b), let town = prefs.homeTown(brief: b, file: file, timeZone: calendar.timeZone),
              let home = await locate(town, nil) else { if changed { cache.save(store) }; return }
        await forecast(home)
        // Look up the trips' towns, then fetch the forecast for those far from home.
        var seen = Set<String>()
        for s in tripSignals() where !HomeTown.same(s.town, home.name) && seen.insert(UpcomingExtrasCache.placeKey(s.town, s.country)).inserted {
            _ = await locate(s.town, s.country)
        }
        for stop in Set(trips(home: home).values.map { UpcomingExtrasCache.placeKey($0.town, $0.country) }) {
            if let p = cache.places[stop]?.place { await forecast(p) }
        }
        // Forecasts for places no longer needed are dropped once old.
        let keep = Set(trips(home: home).values.compactMap { cache.places[UpcomingExtrasCache.placeKey($0.town, $0.country)]?.place?.key } + [home.key] + placeKeys)
        let before = cache.forecasts.count
        cache.forecasts = cache.forecasts.filter { keep.contains($0.key) || now().timeIntervalSince($0.value.fetchedAt) < Self.forecastAge }
        if changed || cache.forecasts.count != before { cache.save(store) }
    }
}
