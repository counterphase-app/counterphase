// The weather chip's day at a glance (owner, 3 December 2026): when the sky changes during the day the chip breaks the
// rest of it into Morning, Midday, Afternoon and Evening (only the parts still ahead); when it holds, one line says so
// ("drizzle all day"). Built from Open-Meteo's hourly forecast for the place, in the place's own hours.

import Foundation

/// One hour of the forecast. `hour` is the hour of day at the place (0–23), so the parts follow the place's clock.
public struct WeatherHour: Sendable, Hashable, Codable {
    public var time: Date
    public var hour: Int
    public var temperature: Double
    public var code: Int
    public var isDay: Bool

    public init(time: Date, hour: Int, temperature: Double, code: Int, isDay: Bool = true) {
        self.time = time; self.hour = hour; self.temperature = temperature; self.code = code; self.isDay = isDay
    }
}

public enum WeatherDayPart: Int, Sendable, Hashable, CaseIterable, Comparable {
    case morning, midday, afternoon, evening

    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }

    public var title: String {
        switch self {
        case .morning: "Morning"
        case .midday: "Midday"
        case .afternoon: "Afternoon"
        case .evening: "Evening"
        }
    }

    /// The place's hours that make the part: 06–11, 11–14, 14–18, 18–23.
    public var hours: Range<Int> {
        switch self {
        case .morning: 6..<11
        case .midday: 11..<14
        case .afternoon: 14..<18
        case .evening: 18..<23
        }
    }
}

/// What the sky does, coarsely: the words and symbols the chip uses, and how much it matters (rain outranks cloud).
public enum WeatherSky: Int, Sendable, Hashable, Comparable {
    case clear, partly, cloudy, fog, drizzle, rain, snow, thunder

    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }

    public init(code: Int) {
        switch code {
        case 0: self = .clear
        case 1, 2: self = .partly
        case 3: self = .cloudy
        case 45, 48: self = .fog
        case 51...57: self = .drizzle
        case 61...67, 80...82: self = .rain
        case 71...77, 85, 86: self = .snow
        case 95...99: self = .thunder
        default: self = .cloudy
        }
    }

    public var word: String {
        switch self {
        case .clear: "clear"
        case .partly: "partly cloudy"
        case .cloudy: "cloudy"
        case .fog: "fog"
        case .drizzle: "drizzle"
        case .rain: "rain"
        case .snow: "snow"
        case .thunder: "thunder"
        }
    }

    public var wet: Bool { self >= .drizzle }

    /// SF Symbol, with the night versions of clear and partly cloudy.
    public func symbol(isDay: Bool = true) -> String {
        switch self {
        case .clear: isDay ? "sun.max" : "moon.stars"
        case .partly: isDay ? "cloud.sun" : "cloud.moon"
        case .cloudy: "cloud"
        case .fog: "cloud.fog"
        case .drizzle: "cloud.drizzle"
        case .rain: "cloud.rain"
        case .snow: "cloud.snow"
        case .thunder: "cloud.bolt.rain"
        }
    }
}

/// One part of the day: its sky and a temperature (the hours' mean, rounded).
public struct DayPartWeather: Sendable, Hashable {
    public var part: WeatherDayPart
    public var sky: WeatherSky
    public var temperature: Int
    public var isDay: Bool

    public init(part: WeatherDayPart, sky: WeatherSky, temperature: Int, isDay: Bool) {
        self.part = part; self.sky = sky; self.temperature = temperature; self.isDay = isDay
    }

    public var symbol: String { sky.symbol(isDay: isDay) }
}

public enum WeatherDay: Sendable, Hashable {
    /// The same sky for every part still ahead, temperatures within a few degrees.
    case steady(sky: WeatherSky, low: Int, high: Int, parts: [WeatherDayPart])
    /// Each part still ahead, in order.
    case changing([DayPartWeather])
}

public enum WeatherDayParts {
    /// Degrees the parts may differ by and still count as steady.
    public static let steadySpread = 3

    /// The parts of today still ahead at `now` (the part under way included, from the current hour on).
    public static func parts(_ hours: [WeatherHour], now: Date) -> [DayPartWeather] {
        guard let first = hours.min(by: { $0.time < $1.time }) else { return [] }
        // One day only: the hours of the forecast's first day (a reading from yesterday has nothing ahead).
        let dayEnd = first.time.addingTimeInterval(TimeInterval(24 - first.hour) * 3600)
        let today = hours.filter { $0.time < dayEnd && $0.time.addingTimeInterval(3600) > now }
        return WeatherDayPart.allCases.compactMap { part in
            let hs = today.filter { part.hours.contains($0.hour) }
            guard !hs.isEmpty else { return nil }
            return DayPartWeather(part: part, sky: sky(of: hs),
                                  temperature: Int((hs.map(\.temperature).reduce(0, +) / Double(hs.count)).rounded()),
                                  isDay: hs.filter(\.isDay).count * 2 >= hs.count)
        }
    }

    /// The sky that describes a few hours: rain (or worse) when it falls for a third of them, else the commonest sky
    /// (ties go to the heavier one).
    static func sky(of hours: [WeatherHour]) -> WeatherSky {
        let skies = hours.map { WeatherSky(code: $0.code) }
        var count: [WeatherSky: Int] = [:]
        for s in skies { count[s, default: 0] += 1 }
        if let wet = count.filter({ $0.key.wet && $0.value * 3 >= skies.count }).max(by: { ($0.value, $0.key) < ($1.value, $1.key) }) {
            return wet.key
        }
        return count.max { ($0.value, $0.key) < ($1.value, $1.key) }!.key
    }

    /// Steady or changing for the rest of today; nil when nothing is left of it (late at night, or an old reading).
    public static func summarise(_ hours: [WeatherHour], now: Date) -> WeatherDay? {
        let ps = parts(hours, now: now)
        guard let first = ps.first else { return nil }
        let temps = ps.map(\.temperature)
        let steady = ps.allSatisfy { $0.sky == first.sky } && temps.max()! - temps.min()! <= steadySpread
        return steady ? .steady(sky: first.sky, low: temps.min()!, high: temps.max()!, parts: ps.map(\.part)) : .changing(ps)
    }

    /// "all day", "rest of the day", "tonight": how long a steady sky holds, for the chip's note.
    public static func steadyPhrase(_ parts: [WeatherDayPart]) -> String {
        switch parts.first {
        case .morning?, .midday?: "all day"
        case .afternoon?: "rest of the day"
        case .evening?: "tonight"
        case nil: ""
        }
    }

    /// A short note for a changing day when there is no room for the strip: "rain later", "drier later", "clearer later"…
    public static func laterPhrase(now: WeatherSky, ahead: [DayPartWeather]) -> String {
        let later = ahead.dropFirst().map(\.sky)
        if !now.wet, let wet = later.filter(\.wet).max() { return "\(wet.word) later" }
        if now.wet, later.contains(where: { !$0.wet }) { return "drier later" }
        if let l = later.last, l < now { return "clearer later" }
        if let l = later.last, l > now { return "cloudier later" }
        return "changing"
    }

    /// "Morning cloudy 9°, midday rain 11°, afternoon cloudy 10°, evening clear 7°."
    public static func sentence(_ parts: [DayPartWeather]) -> String {
        let s = parts.enumerated().map { i, p in
            (i == 0 ? p.part.title : p.part.title.lowercased()) + " \(p.sky.word) \(p.temperature)°"
        }.joined(separator: ", ")
        return s.isEmpty ? "" : s + "."
    }
}
