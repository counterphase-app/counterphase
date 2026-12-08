// Daily forecasts for Upcoming's day headers (3 December 2026): what one day's weather is in one place, the WMO codes
// Open-Meteo answers with in words and SF Symbols, and the hover text. Pure; fetching and caching are in
// CounterphaseUI (Upcoming/UpcomingExtras.swift, Settings/Weather.swift).

import Foundation

/// A town as the geocoder found it. Coordinates are rounded to two places (about a kilometre) before they leave.
public struct GeoPlace: Sendable, Hashable, Codable {
    public var name: String
    public var latitude: Double
    public var longitude: Double
    public var country: String?

    public init(name: String, latitude: Double, longitude: Double, country: String? = nil) {
        self.name = name; self.latitude = latitude; self.longitude = longitude; self.country = country
    }

    public var point: TravelPoint { TravelPoint(latitude: latitude, longitude: longitude) }
    /// The forecast cache key: the rounded coordinates.
    public var key: String { String(format: "%.2f,%.2f", latitude, longitude) }
}

/// One day's forecast in one place.
public struct DayForecast: Sendable, Hashable, Codable {
    public var day: DayKey
    /// WMO weather code.
    public var code: Int
    public var high: Double
    public var low: Double
    /// Highest chance of rain that day, per cent.
    public var rainChance: Int?
    /// Strongest wind, km/h.
    public var wind: Double?
    /// "07:46" local time.
    public var sunrise: String?
    public var sunset: String?

    public init(day: DayKey, code: Int, high: Double, low: Double, rainChance: Int? = nil, wind: Double? = nil,
                sunrise: String? = nil, sunset: String? = nil) {
        self.day = day; self.code = code; self.high = high; self.low = low; self.rainChance = rainChance; self.wind = wind
        self.sunrise = sunrise; self.sunset = sunset
    }

    public var condition: String { WeatherCode.condition(code) }
    public var symbol: String { WeatherCode.symbol(code) }
    /// "9°", rounded.
    public var highText: String { "\(Int(high.rounded()))°" }
    /// "9° / 4°".
    public var rangeText: String { "\(Int(high.rounded()))° / \(Int(low.rounded()))°" }

    /// The hover line: "Light rain, 9° / 4°, rain 70%, wind 18 km/h, sunrise 07:46, sunset 15:53".
    public var detail: String {
        var parts = [condition, rangeText]
        if let r = rainChance, r >= 10 { parts.append("rain \(r)%") }
        if let w = wind, w >= 1 { parts.append("wind \(Int(w.rounded())) km/h") }
        if let s = sunrise { parts.append("sunrise \(s)") }
        if let s = sunset { parts.append("sunset \(s)") }
        return parts.joined(separator: ", ")
    }
}

/// A place's forecast as fetched.
public struct PlaceForecast: Sendable, Hashable, Codable {
    public var place: GeoPlace
    public var fetchedAt: Date
    public var days: [DayForecast]
    public init(place: GeoPlace, fetchedAt: Date, days: [DayForecast]) { self.place = place; self.fetchedAt = fetchedAt; self.days = days }

    public func day(_ key: DayKey) -> DayForecast? { days.first { $0.day == key } }
}

/// What a day header shows: home, and the town of a trip that day.
public struct DayWeather: Sendable, Hashable {
    public var homeName: String
    public var home: DayForecast?
    public var away: TripStop?
    public var awayName: String?
    public var awayForecast: DayForecast?

    public init(homeName: String, home: DayForecast?, away: TripStop? = nil, awayName: String? = nil, awayForecast: DayForecast? = nil) {
        self.homeName = homeName; self.home = home; self.away = away; self.awayName = awayName; self.awayForecast = awayForecast
    }

    /// Something to show.
    public var isEmpty: Bool { home == nil && awayForecast == nil }
    /// Both places show ("London 9° · Lisbon 17°").
    public var isTrip: Bool { awayForecast != nil }

    /// "London: Light rain, 9° / 4°, …" and the trip's line, then the credit Open-Meteo's licence asks for.
    public var help: String {
        var lines: [String] = []
        if let h = home { lines.append("\(homeName): \(h.detail)") }
        if let a = awayForecast, let name = awayName {
            lines.append("\(name)\(away.map { " (\($0.reason))" } ?? ""): \(a.detail)")
        }
        lines.append("Weather data by Open-Meteo.com")
        return lines.joined(separator: "\n")
    }

    /// For VoiceOver: "London, light rain, high 9, low 4; Lisbon, sunny, high 17, low 11".
    public var spoken: String {
        func say(_ name: String, _ f: DayForecast) -> String {
            "\(name), \(f.condition.lowercased()), high \(Int(f.high.rounded())), low \(Int(f.low.rounded()))"
        }
        var parts: [String] = []
        if let h = home { parts.append(say(homeName, h)) }
        if let a = awayForecast, let n = awayName { parts.append(say(n, a)) }
        return parts.joined(separator: "; ")
    }
}

/// WMO weather codes (Open-Meteo's `weather_code`).
public enum WeatherCode {
    public static func condition(_ code: Int) -> String {
        switch code {
        case 0: "Clear"
        case 1: "Mostly clear"
        case 2: "Partly cloudy"
        case 3: "Cloudy"
        case 45, 48: "Fog"
        case 51, 53: "Drizzle"
        case 55: "Heavy drizzle"
        case 56, 57: "Freezing drizzle"
        case 61: "Light rain"
        case 63: "Rain"
        case 65: "Heavy rain"
        case 66, 67: "Freezing rain"
        case 71: "Light snow"
        case 73: "Snow"
        case 75: "Heavy snow"
        case 77: "Snow grains"
        case 80: "Light showers"
        case 81: "Showers"
        case 82: "Heavy showers"
        case 85, 86: "Snow showers"
        case 95: "Thunderstorms"
        case 96, 99: "Thunderstorms and hail"
        default: "Mixed"
        }
    }

    public static func symbol(_ code: Int) -> String {
        switch code {
        case 0: "sun.max.fill"
        case 1: "sun.max"
        case 2: "cloud.sun.fill"
        case 3: "cloud.fill"
        case 45, 48: "cloud.fog.fill"
        case 51...57: "cloud.drizzle.fill"
        case 65, 82: "cloud.heavyrain.fill"
        case 61...67: "cloud.rain.fill"
        case 80, 81: "cloud.sun.rain.fill"
        case 71...77, 85, 86: "cloud.snow.fill"
        case 95...99: "cloud.bolt.rain.fill"
        default: "cloud.fill"
        }
    }
}

/// The home town when none is set: the time zone's city ("Europe/London" → "London").
public enum HomeTown {
    public static func fromTimeZone(_ zone: TimeZone) -> String? {
        let id = zone.identifier
        guard id.contains("/"), let last = id.split(separator: "/").last, !id.hasPrefix("Etc/") else { return nil }
        return last.replacingOccurrences(of: "_", with: " ")
    }

    /// Same town, however written ("lisboa" ≠ "Lisbon", but "São Paulo" = "sao paulo").
    public static func same(_ a: String, _ b: String) -> Bool {
        fold(a) == fold(b)
    }

    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).trimmingCharacters(in: .whitespaces)
    }
}
