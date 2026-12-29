// The bonsai's light: where the sun stands by the clock, how much day is left, how warm the light is, and where the
// year is for the maple's colours and the cherry's flowers. Pure numbers from a date; no location is asked for or
// used, so sunrise and sunset are the same all year.

import Foundation
import SwiftUI

/// The light at a moment.
public struct BonsaiLight: Sendable, Hashable {
    /// Where the light comes from: −1 low in the east (the left) in the morning, 0 overhead at about one o'clock,
    /// 1 low in the west in the evening. Shadows fall the other way.
    public var sun: Double
    /// 1 in full day, 0 at night, easing through dawn and dusk.
    public var day: Double
    /// 0 plain daylight, 1 the gold of an early morning or a late afternoon.
    public var warmth: Double

    public init(sun: Double, day: Double, warmth: Double) { self.sun = sun; self.day = day; self.warmth = warmth }

    public var isNight: Bool { day < 0.5 }

    /// Midday, for previews and Settings.
    public static let noon = BonsaiLight(sun: -0.15, day: 1, warmth: 0)

    public static func at(_ date: Date, calendar: Calendar) -> BonsaiLight {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return at(hour: Double(c.hour ?? 12) + Double(c.minute ?? 0) / 60)
    }

    /// `hour` is the clock as a number, 0…24 (17.5 is half past five).
    public static func at(hour: Double) -> BonsaiLight {
        let h = min(24, max(0, hour))
        let day = smooth(5.5, 7.5, h) * (1 - smooth(18.5, 21, h))
        let sun = min(1, max(-1, (h - 13) / 7))
        let warmth = max(bell(h, centre: 7, width: 1.6), bell(h, centre: 19, width: 1.9))
        return BonsaiLight(sun: sun, day: day, warmth: warmth * (0.35 + 0.65 * day))
    }

    static func smooth(_ a: Double, _ b: Double, _ x: Double) -> Double {
        let t = min(1, max(0, (x - a) / (b - a)))
        return t * t * (3 - 2 * t)
    }

    static func bell(_ x: Double, centre: Double, width: Double) -> Double {
        let d = (x - centre) / width
        return exp(-d * d)
    }
}

/// Where the year is, 0 at New Year to 1 at the next. Northern seasons.
public enum BonsaiYear {
    public static func phase(_ date: Date, calendar: Calendar) -> Double {
        let day = calendar.ordinality(of: .day, in: .year, for: date) ?? 1
        return min(1, max(0, (Double(day) - 1) / 365))
    }

    /// How much of the cherry is in flower: a cloud of it in spring, a scattering the rest of the year (it is the one
    /// that flowers, so it always has some).
    public static func blossom(_ phase: Double) -> Double {
        0.34 + 0.66 * BonsaiLight.bell(phase, centre: 0.27, width: 0.09)
    }

    /// How full the maple's canopy is: a little thinner in deep winter, never bare.
    public static func mapleCover(_ phase: Double) -> Double {
        let winter = max(BonsaiLight.bell(phase, centre: 0.03, width: 0.1), BonsaiLight.bell(phase, centre: 1.0, width: 0.08))
        return 1 - 0.24 * winter
    }

    /// The maple's leaf colour: bronze in winter, a fresh yellow-green in spring, green through summer, then orange
    /// and red.
    public static func mapleLeaf(_ phase: Double) -> BonsaiColor {
        let keys: [(Double, BonsaiColor)] = [
            (0.00, BonsaiColor(0xA04A3C)), (0.17, BonsaiColor(0xB0584A)), (0.23, BonsaiColor(0x9DBF57)), (0.40, BonsaiColor(0x6FA451)),
            (0.70, BonsaiColor(0x669A4C)), (0.77, BonsaiColor(0xE39A3B)), (0.86, BonsaiColor(0xD9532F)), (0.93, BonsaiColor(0xC2402F)),
            (1.00, BonsaiColor(0xA04A3C)),
        ]
        let p = min(1, max(0, phase))
        guard let i = keys.firstIndex(where: { $0.0 >= p }), i > 0 else { return keys[0].1 }
        let (a, b) = (keys[i - 1], keys[i])
        return a.1.mixed(b.1, (p - a.0) / (b.0 - a.0))
    }
}

/// A colour as plain numbers, so the art can be built and measured without a view.
public struct BonsaiColor: Sendable, Hashable {
    public var r: Double, g: Double, b: Double, a: Double

    public init(r: Double, g: Double, b: Double, a: Double = 1) { self.r = r; self.g = g; self.b = b; self.a = a }

    public init(_ hex: UInt32, _ alpha: Double = 1) {
        self.init(r: Double((hex >> 16) & 0xFF) / 255, g: Double((hex >> 8) & 0xFF) / 255, b: Double(hex & 0xFF) / 255, a: alpha)
    }

    public func mixed(_ other: BonsaiColor, _ t: Double) -> BonsaiColor {
        let t = min(1, max(0, t))
        return BonsaiColor(r: r + (other.r - r) * t, g: g + (other.g - g) * t, b: b + (other.b - b) * t, a: a + (other.a - a) * t)
    }

    public func alpha(_ a: Double) -> BonsaiColor { BonsaiColor(r: r, g: g, b: b, a: self.a * min(1, max(0, a))) }

    /// Lighter (above 1) or darker (below).
    public func lit(_ k: Double) -> BonsaiColor {
        k >= 1 ? mixed(BonsaiColor(0xFFFFFF, a), k - 1) : BonsaiColor(r: r * k, g: g * k, b: b * k, a: a)
    }

    /// Towards grey: 0 leaves it, 1 removes the colour.
    public func faded(_ t: Double) -> BonsaiColor {
        let y = 0.3 * r + 0.59 * g + 0.11 * b
        return mixed(BonsaiColor(r: y, g: y, b: y, a: a), t)
    }

    public var color: Color { Color(.sRGB, red: r, green: g, blue: b, opacity: a) }
}
