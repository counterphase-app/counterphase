// The Brief's weather chip, opt-in (Settings → Brief). Only the place name goes out: to Open-Meteo's geocoder, then
// the rounded coordinates to its forecast (now and today's hours, in one request). No key, no account, at most once an
// hour.

import Foundation
import CounterphaseCore

public protocol WeatherFetching: Sendable {
    func weather(for place: String) async throws -> BriefWeather
}

public struct OpenMeteoWeather: WeatherFetching {
    let session: URLSession
    public init(session: URLSession = .shared) { self.session = session }

    struct Geo: Decodable { struct R: Decodable { var name: String; var latitude: Double; var longitude: Double }; var results: [R]? }
    struct Forecast: Decodable {
        struct C: Decodable { var temperature_2m: Double; var weather_code: Int; var is_day: Int?; var wind_speed_10m: Double? }
        struct H: Decodable { var time: [String]; var temperature_2m: [Double?]; var weather_code: [Int?]; var is_day: [Int?]? }
        var current: C
        var hourly: H?
        var utc_offset_seconds: Int?
    }

    public func weather(for place: String) async throws -> BriefWeather {
        var geo = URLComponents(string: "https://geocoding-api.open-meteo.com/v1/search")!
        geo.queryItems = [URLQueryItem(name: "name", value: place), URLQueryItem(name: "count", value: "1"),
                          URLQueryItem(name: "language", value: "en")]
        let (g, _) = try await session.data(from: geo.url!)
        guard let hit = try JSONDecoder().decode(Geo.self, from: g).results?.first else { throw URLError(.cannotFindHost) }
        let (f, _) = try await session.data(from: Self.forecastURL(latitude: hit.latitude, longitude: hit.longitude))
        return try Self.parseForecast(f, place: hit.name)
    }

    /// The forecast for the chip: now, and today's hours in the place's own time (same host, one request).
    static func forecastURL(latitude: Double, longitude: Double) -> URL {
        var fc = URLComponents(string: "https://api.open-meteo.com/v1/forecast")!
        fc.queryItems = [URLQueryItem(name: "latitude", value: String(format: "%.2f", latitude)),
                         URLQueryItem(name: "longitude", value: String(format: "%.2f", longitude)),
                         URLQueryItem(name: "current", value: "temperature_2m,weather_code,is_day,wind_speed_10m"),
                         URLQueryItem(name: "hourly", value: "temperature_2m,weather_code,is_day"),
                         URLQueryItem(name: "timezone", value: "auto"),
                         URLQueryItem(name: "forecast_days", value: "1")]
        return fc.url!
    }

    /// Open-Meteo's answer as the chip's reading. Hourly times are the place's local "2026-12-03T09:00"; with
    /// `utc_offset_seconds` they become real moments, and the hour of day stays the place's.
    public static func parseForecast(_ data: Data, place: String) throws -> BriefWeather {
        let f = try JSONDecoder().decode(Forecast.self, from: data)
        var hours: [WeatherHour] = []
        if let h = f.hourly {
            var utc = Calendar(identifier: .gregorian)
            utc.timeZone = TimeZone(identifier: "UTC")!
            let offset = TimeInterval(f.utc_offset_seconds ?? 0)
            for (i, stamp) in h.time.enumerated() {
                let parts = stamp.split(separator: "T")
                guard parts.count == 2, let day = BriefChipDates.day(String(parts[0])), let m = BriefChipDates.minutes(String(parts[1].prefix(5))),
                      i < h.temperature_2m.count, i < h.weather_code.count,
                      let t = h.temperature_2m[i], let code = h.weather_code[i] else { continue }
                var c = day
                c.calendar = nil
                c.hour = m / 60; c.minute = m % 60
                guard let local = utc.date(from: c) else { continue }
                let isDay = h.is_day.flatMap { i < $0.count ? $0[i] : nil }.map { $0 == 1 } ?? true
                hours.append(WeatherHour(time: local.addingTimeInterval(-offset), hour: m / 60, temperature: t, code: code, isDay: isDay))
            }
        }
        let now = f.current
        return BriefWeather(place: place, temperature: Int(now.temperature_2m.rounded()), sky: Self.sky(now.weather_code),
                            code: now.weather_code, isDay: now.is_day.map { $0 == 1 }, hours: hours, wind: now.wind_speed_10m)
    }

    /// WMO weather codes in a word or two.
    public static func sky(_ code: Int) -> String {
        switch code {
        case 0...3, 45, 48, 51...57, 61...67, 71...77, 80...82, 85, 86, 95...99: WeatherSky(code: code).word
        default: "mixed"
        }
    }
}

// MARK: - Daily forecasts (Upcoming)

/// Upcoming's day headers: a town's coordinates, then its daily forecast. Only the town's name goes to the geocoder and
/// only rounded coordinates to the forecast; nothing else about you. Tests use a fake.
public protocol ForecastFetching: Sendable {
    func locate(_ town: String, country: String?) async throws -> GeoPlace?
    func daily(at place: GeoPlace, days: Int) async throws -> [DayForecast]
}

extension OpenMeteoWeather: ForecastFetching {
    struct GeoFull: Decodable {
        struct R: Decodable { var name: String; var latitude: Double; var longitude: Double; var country_code: String? }
        var results: [R]?
    }
    struct Daily: Decodable {
        struct D: Decodable {
            var time: [String]
            var weather_code: [Int?]
            var temperature_2m_max: [Double?]
            var temperature_2m_min: [Double?]
            var precipitation_probability_max: [Double?]?
            var wind_speed_10m_max: [Double?]?
            var sunrise: [String?]?
            var sunset: [String?]?
        }
        var daily: D
    }

    public func locate(_ town: String, country: String?) async throws -> GeoPlace? {
        var geo = URLComponents(string: "https://geocoding-api.open-meteo.com/v1/search")!
        var items = [URLQueryItem(name: "name", value: town), URLQueryItem(name: "count", value: "1"),
                     URLQueryItem(name: "language", value: "en")]
        if let country, country.count == 2 { items.append(URLQueryItem(name: "countryCode", value: country)) }
        geo.queryItems = items
        let (data, _) = try await session.data(from: geo.url!)
        guard let hit = try JSONDecoder().decode(GeoFull.self, from: data).results?.first else { return nil }
        return GeoPlace(name: hit.name, latitude: (hit.latitude * 100).rounded() / 100, longitude: (hit.longitude * 100).rounded() / 100,
                        country: hit.country_code)
    }

    public func daily(at place: GeoPlace, days: Int) async throws -> [DayForecast] {
        var fc = URLComponents(string: "https://api.open-meteo.com/v1/forecast")!
        fc.queryItems = [URLQueryItem(name: "latitude", value: String(format: "%.2f", place.latitude)),
                         URLQueryItem(name: "longitude", value: String(format: "%.2f", place.longitude)),
                         URLQueryItem(name: "daily", value: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset"),
                         URLQueryItem(name: "timezone", value: "auto"),
                         URLQueryItem(name: "forecast_days", value: String(max(1, min(16, days))))]
        let (data, _) = try await session.data(from: fc.url!)
        return try Self.parseDaily(data)
    }

    /// Open-Meteo's daily block as forecasts; days with no code or temperature are left out.
    public static func parseDaily(_ data: Data) throws -> [DayForecast] {
        let d = try JSONDecoder().decode(Daily.self, from: data).daily
        func at<T>(_ list: [T?]?, _ i: Int) -> T? { guard let list, i < list.count else { return nil }; return list[i] }
        func clock(_ s: String?) -> String? { s.flatMap { $0.split(separator: "T").last.map(String.init) } }
        return d.time.indices.compactMap { i in
            guard let code = at(d.weather_code, i), let high = at(d.temperature_2m_max, i), let low = at(d.temperature_2m_min, i) else { return nil }
            return DayForecast(day: DayKey(d.time[i]), code: code, high: high, low: low,
                               rainChance: at(d.precipitation_probability_max ?? nil, i).map { Int($0.rounded()) },
                               wind: at(d.wind_speed_10m_max ?? nil, i), sunrise: clock(at(d.sunrise ?? nil, i)),
                               sunset: clock(at(d.sunset ?? nil, i)))
        }
    }
}

// MARK: - Public holidays (Upcoming)

/// Public holidays for one country and year. Only the country code and the year are sent.
public protocol HolidayFetching: Sendable {
    func holidays(year: Int, country: String) async throws -> [NagerHoliday]
}

/// Nager.Date's public holiday API: free, no key, open source (date.nager.at).
public struct NagerHolidays: HolidayFetching {
    public static let host = "date.nager.at"
    let session: URLSession
    public init(session: URLSession = .shared) { self.session = session }

    public func holidays(year: Int, country: String) async throws -> [NagerHoliday] {
        guard country.count == 2, country.allSatisfy(\.isLetter),
              let url = URL(string: "https://\(Self.host)/api/v3/PublicHolidays/\(year)/\(country.uppercased())") else { return [] }
        let (data, response) = try await session.data(from: url)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 200
        if status == 204 || status == 404 { return [] }          // a country it does not cover
        guard (200..<300).contains(status) else { throw URLError(.badServerResponse) }
        return try PublicHolidays.decode(data)
    }
}
