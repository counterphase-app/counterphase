// What happens in the air around the bonsai, and when. Rare and gentle: time is cut into five-minute slots and each
// holds at most one small event of a few seconds (a leaf falling, a butterfly or a bee, a firefly at night or on a
// warm summer dusk, a small bird perching, a passing shower, a snow flurry, a glint of sun, a drift of mist, a gust). Which it is follows the hour, the season and the
// real weather the Brief already has for its weather chip; nothing here asks the network for anything.
//
// It is all a pure function of the clock, so there is no state to keep and nothing to schedule: the view asks "is
// something in the air now?" on its breeze ticks, and draws faster only for those seconds (BonsaiMotion.event).

import Foundation

/// The sky, as far as the tree cares.
public enum BonsaiSky: String, Sendable, Hashable, CaseIterable {
    case clear, cloudy, mist, drizzle, rain, snow

    /// Water or snow is falling.
    public var falls: Bool { self == .drizzle || self == .rain || self == .snow }
}

/// The weather beside the tree: the Brief's own reading (Brief/BriefTypes.swift, fetched for its weather chip at most
/// once an hour), put in the tree's terms.
public struct BonsaiWeather: Sendable, Hashable {
    public var sky: BonsaiSky
    /// 0 calm … 1 a strong wind.
    public var wind: Double

    public init(sky: BonsaiSky, wind: Double = 0) { self.sky = sky; self.wind = min(1, max(0, wind)) }

    /// From the Brief's reading. Nil when there is none (the weather chip is off, or has not answered yet): then the
    /// tree has fair weather and no rain, snow or mist. Prefers the WMO `code` when present, falling back to `sky`.
    public init?(_ reading: BriefWeather?) {
        guard let reading else { return nil }
        let mapped = reading.code.map(Self.sky(code:)) ?? Self.sky(reading.sky)
        self.init(sky: mapped, wind: Self.windiness(reading.wind))
    }

    /// Open-Meteo's WMO weather code directly in the tree's terms.
    public static func sky(code: Int) -> BonsaiSky {
        switch code {
        case 0, 1, 2: return .clear
        case 3: return .cloudy
        case 45, 48: return .mist
        case 51, 53, 55, 56, 57: return .drizzle
        case 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99: return .rain
        case 71, 73, 75, 77, 85, 86: return .snow
        default: return .cloudy
        }
    }

    /// The Brief's word for the sky (`OpenMeteoWeather.sky`, from the WMO code) as the tree's. Thunder rains; sleet
    /// falls as snow; a word not known here is plain cloud.
    public static func sky(_ word: String) -> BonsaiSky {
        let w = word.lowercased()
        if w.contains("snow") || w.contains("sleet") { return .snow }
        if w.contains("drizzle") { return .drizzle }
        if w.contains("rain") || w.contains("shower") || w.contains("thunder") { return .rain }
        if w.contains("fog") || w.contains("mist") { return .mist }
        if w.contains("clear") || w.contains("sun") || w.contains("partly") { return .clear }
        return .cloudy
    }

    /// Wind speed in km/h as 0…1: nothing below a light breeze (12 km/h), full at a strong wind (50 km/h).
    public static func windiness(_ kmh: Double?) -> Double {
        guard let kmh, kmh.isFinite else { return 0 }
        return min(1, max(0, (kmh - 12) / 38))
    }
}

public enum BonsaiEventKind: String, Sendable, Hashable, CaseIterable {
    /// A leaf or a petal lets go and drifts down.
    case leaf
    case butterfly, bee
    /// At night.
    case firefly
    /// Drizzle or rain: fine drops for a few seconds.
    case shower
    /// Snow.
    case flurry
    /// The sun catches the leaves.
    case glint
    case mist
    /// The tree leans over for a moment; a leaf may go with it.
    case gust
    /// A small bird flies in, perches on the foliage for a few seconds, and is off.
    case bird

    /// Seconds from start to finish.
    public var length: TimeInterval {
        switch self {
        case .leaf: 9
        case .butterfly: 11
        case .bee: 8
        case .firefly: 14
        case .shower: 12
        case .flurry: 14
        case .glint: 5
        case .mist: 18
        case .gust: 6
        case .bird: 10
        }
    }
}

/// One event: what, and when.
public struct BonsaiEvent: Sendable, Hashable {
    public var kind: BonsaiEventKind
    /// Seconds since the reference date.
    public var start: TimeInterval
    /// Tells one butterfly from the next: its colour, its side, its path.
    public var seed: Int

    public var end: TimeInterval { start + kind.length }

    /// Seconds into the event at `date`; nil before it and after it.
    public func time(at date: Date) -> Double? {
        let t = date.timeIntervalSinceReferenceDate - start
        return t >= 0 && t < kind.length ? t : nil
    }

    /// What the picture draws at `date`.
    public func air(at date: Date, wind: Double = 0) -> BonsaiAir? {
        time(at: date).map { BonsaiAir(kind: kind, seed: seed, time: $0, wind: wind) }
    }
}

/// Something in the air at one moment, for the picture.
public struct BonsaiAir: Sendable, Hashable {
    public var kind: BonsaiEventKind
    public var seed: Int
    /// Seconds since it began.
    public var time: Double
    /// 0 calm … 1 strong wind, carried from the Brief's weather so rain, snow and falling leaves drift at an angle
    /// without forcing the cached ground/tree scene to redraw.
    public var wind: Double

    public init(kind: BonsaiEventKind, seed: Int = 0, time: Double, wind: Double = 0) {
        self.kind = kind; self.seed = seed; self.time = time; self.wind = min(1, max(0, wind))
    }

    /// 0…1 through the event.
    public var progress: Double { min(1, max(0, time / kind.length)) }

    /// How far a gust pushes the tree over: 0 → 1 → 0.
    public var gust: Double { kind == .gust ? pow(sin(.pi * progress), 2) : 0 }
}

public enum BonsaiEvents {
    /// Five minutes: at most one event in each.
    public static let slot: TimeInterval = 300
    /// An event starts in the first two minutes of its slot, so two are never closer than about two and a half
    /// minutes (`slot − latestStart − the longest event`).
    public static let latestStart: TimeInterval = 120
    /// The share of slots in which something happens at all, when anything can.
    public static let chance: Double = 0.7

    /// What decides which event a slot may hold.
    public struct Setting: Sendable, Hashable {
        public var style: BonsaiStyle
        /// `BonsaiLight.day`: 1 full day … 0 night.
        public var day: Double
        /// `BonsaiYear.phase`.
        public var year: Double
        /// Nil: no reading, so fair weather.
        public var weather: BonsaiWeather?
        /// After midday: tells dusk from dawn, which have the same light.
        public var evening: Bool

        public init(style: BonsaiStyle, day: Double = 1, year: Double = 0.45, weather: BonsaiWeather? = nil, evening: Bool = false) {
            self.style = style; self.day = day; self.year = year; self.weather = weather; self.evening = evening
        }
    }

    /// How much of spring and summer `year` is: 0 through the cold months, 1 from April to early September.
    public static func warmth(_ year: Double) -> Double {
        BonsaiLight.smooth(0.17, 0.27, year) * (1 - BonsaiLight.smooth(0.68, 0.8, year))
    }

    /// How much of autumn `year` is: peaks in October (~0.82), 0 outside late September through November.
    public static func autumn(_ year: Double) -> Double {
        BonsaiLight.bell(year, centre: 0.82, width: 0.085)
    }

    /// How likely each kind is, relative to the others. Zero means never: no butterflies at night, in winter or in the
    /// rain; no rain without rain.
    public static func weights(_ s: Setting) -> [BonsaiEventKind: Double] {
        let night = s.day < 0.3, daytime = s.day > 0.7
        let sky = s.weather?.sky
        let wind = s.weather?.wind ?? 0
        let falls = sky?.falls ?? false
        let warm = warmth(s.year)
        let fall = autumn(s.year)
        var w: [BonsaiEventKind: Double] = [:]
        // A leaf or a petal: the juniper keeps its needles, and nothing lets go at night. More frequent in autumn and wind.
        w[.leaf] = s.style == .juniper || night ? 0 : 2 * (1 + wind + 0.85 * fall)
        // Visitors come by day in spring and summer, in dry and fairly still air; the cherry in flower draws more bees.
        let visitors = daytime && !falls && sky != .mist ? warm * (1 - 0.8 * wind) : 0
        w[.butterfly] = 2.5 * visitors
        w[.bee] = 2 * visitors * (s.style == .cherry ? 1 + BonsaiYear.blossom(s.year) : 1)
        // Fireflies at night, and on a warm summer dusk (never at dawn).
        let dusk = s.evening && !night && !daytime && warm > 0.3
        w[.firefly] = falls ? 0 : night ? 3 : dusk ? 2.5 * warm : 0
        // A small bird by day, in dry and fairly still air: in spring and summer, or on a clear winter's day.
        w[.bird] = daytime && !falls && sky != .mist && wind < 0.6 && (warm > 0.2 || sky == .clear) ? 1.2 * (1 - wind) : 0
        w[.shower] = sky == .drizzle || sky == .rain ? 4 : 0
        w[.flurry] = sky == .snow ? 4 : 0
        // The sun catches it on a clear day (and when there is no reading at all, a little).
        w[.glint] = daytime ? (sky == .clear ? 2 : sky == nil ? 1 : 0) : 0
        w[.mist] = sky == .mist ? 4 : 0
        w[.gust] = wind > 0.4 ? 3 * wind : 0
        return w
    }

    /// The event in slot number `slot` (time since the reference date ÷ `slot`), if it has one. The same slot and
    /// setting always give the same answer.
    public static func event(slot: Int, _ setting: Setting) -> BonsaiEvent? {
        let weights = weights(setting)
        let total = BonsaiEventKind.allCases.reduce(0) { $0 + (weights[$1] ?? 0) }
        guard total > 0 else { return nil }
        var rng = BonsaiArt.SplitMix(seed: UInt64(bitPattern: Int64(slot)) &* 0x9E37_79B9_7F4A_7C15 &+ 0xB0A5)
        guard Double(rng.unit()) < chance else { return nil }
        var pick = Double(rng.unit()) * total
        let offset = Double(rng.unit()) * latestStart
        let seed = Int(rng.next() & 0xFFFF)
        for kind in BonsaiEventKind.allCases {
            let weight = weights[kind] ?? 0
            guard weight > 0 else { continue }
            if pick < weight { return BonsaiEvent(kind: kind, start: Double(slot) * self.slot + offset, seed: seed) }
            pick -= weight
        }
        return nil
    }

    public static func slot(of date: Date) -> Int { Int((date.timeIntervalSinceReferenceDate / slot).rounded(.down)) }

    /// The setting for a slot: the light and the season at its start.
    public static func setting(slot: Int, style: BonsaiStyle, weather: BonsaiWeather?, calendar: Calendar) -> Setting {
        let start = Date(timeIntervalSinceReferenceDate: Double(slot) * self.slot)
        let light = BonsaiLight.at(start, calendar: calendar)
        return Setting(style: style, day: light.day, year: BonsaiYear.phase(start, calendar: calendar), weather: weather, evening: light.sun > 0)
    }

    /// Looks up the slot's event, remembering the last answer: the breeze asks six times a second and the answer
    /// changes once in five minutes.
    public struct Lookup: Sendable {
        private var key: Key?
        private var found: BonsaiEvent?

        private struct Key: Hashable {
            var slot: Int
            var style: BonsaiStyle
            var weather: BonsaiWeather?
            var zone: TimeZone
        }

        public init() {}

        /// The event of the slot `date` falls in (whether or not it has begun or is over).
        public mutating func event(at date: Date, style: BonsaiStyle, weather: BonsaiWeather?, calendar: Calendar) -> BonsaiEvent? {
            let key = Key(slot: BonsaiEvents.slot(of: date), style: style, weather: weather, zone: calendar.timeZone)
            if key != self.key {
                self.key = key
                found = BonsaiEvents.event(slot: key.slot, BonsaiEvents.setting(slot: key.slot, style: style, weather: weather, calendar: calendar))
            }
            return found
        }

        /// What is in the air at `date`, if anything.
        public mutating func air(at date: Date, style: BonsaiStyle, weather: BonsaiWeather?, calendar: Calendar) -> BonsaiAir? {
            event(at: date, style: style, weather: weather, calendar: calendar)?.air(at: date, wind: weather?.wind ?? 0)
        }
    }
}

/// The moments the picture is looked at again, from `start` on: six a second for the breeze, twenty-four while it
/// rains, snows or blows (BonsaiAtmosphere), twenty a second while
/// something is in the air (mist excepted: it is slow enough for six), thirty for a drink, and only each ten-minute mark when it is held still (Reduce Motion,
/// Low Power Mode, a window that is not the active one, off screen). The view's timeline runs on these.
public struct BonsaiTicks: Sequence, IteratorProtocol, Sendable {
    var date: Date
    let conditions: BonsaiConditions
    let pouring: Bool
    let style: BonsaiStyle
    let weather: BonsaiWeather?
    let calendar: Calendar
    var lookup = BonsaiEvents.Lookup()

    public init(from start: Date, conditions: BonsaiConditions, pouring: Bool = false, style: BonsaiStyle, weather: BonsaiWeather? = nil,
                calendar: Calendar) {
        date = start; self.conditions = conditions; self.pouring = pouring; self.style = style; self.weather = weather
        self.calendar = calendar
    }

    public mutating func next() -> Date? {
        let tick = date
        let event = BonsaiMotion.sways(conditions) ? lookup.air(at: tick, style: style, weather: weather, calendar: calendar)?.kind : nil
        date = BonsaiMotion.next(after: tick, conditions, pouring: pouring, event: event, weather: weather)
        return tick
    }
}
