// The part of the day by the sun (UX spec §1.1): dawn, day, dusk or night, for the ambient sky. A small solar
// calculation (the sunrise equation, good to a few minutes) on a place guessed from the device's time zone, so the
// phone needs no location permission. Pure and tested at two latitudes.

import Foundation
import CounterphaseDesign

/// Where the sun is reckoned from: degrees, north and east positive.
public struct SolarPlace: Sendable, Equatable {
    public var latitude: Double
    public var longitude: Double

    public init(latitude: Double, longitude: Double) { self.latitude = latitude; self.longitude = longitude }

    /// A rough place for a time zone: a known city for the common ones, otherwise the zone's standard offset (15° an
    /// hour) at a middle latitude. Never the owner's real location.
    public static func guess(for zone: TimeZone, at date: Date = Date()) -> SolarPlace {
        if let known = cities[zone.identifier] { return known }
        let standard = Double(zone.secondsFromGMT(for: date)) - zone.daylightSavingTimeOffset(for: date)
        let south = ["Australia/", "Pacific/Auckland", "America/Argentina", "America/Santiago", "America/Sao_Paulo",
                     "Africa/Johannesburg"].contains { zone.identifier.hasPrefix($0) }
        return SolarPlace(latitude: south ? -33 : 45, longitude: standard / 240)
    }

    static let cities: [String: SolarPlace] = [
        "Europe/London": .init(latitude: 51.5, longitude: -0.1), "Europe/Dublin": .init(latitude: 53.3, longitude: -6.3),
        "Europe/Lisbon": .init(latitude: 38.7, longitude: -9.1), "Europe/Madrid": .init(latitude: 40.4, longitude: -3.7),
        "Europe/Paris": .init(latitude: 48.9, longitude: 2.4), "Europe/Zurich": .init(latitude: 47.4, longitude: 8.5),
        "Europe/Berlin": .init(latitude: 52.5, longitude: 13.4), "Europe/Rome": .init(latitude: 41.9, longitude: 12.5),
        "Europe/Amsterdam": .init(latitude: 52.4, longitude: 4.9), "Europe/Stockholm": .init(latitude: 59.3, longitude: 18.1),
        "America/New_York": .init(latitude: 40.7, longitude: -74.0), "America/Chicago": .init(latitude: 41.9, longitude: -87.6),
        "America/Denver": .init(latitude: 39.7, longitude: -105.0), "America/Los_Angeles": .init(latitude: 34.1, longitude: -118.2),
        "America/Sao_Paulo": .init(latitude: -23.6, longitude: -46.6), "Asia/Tokyo": .init(latitude: 35.7, longitude: 139.7),
        "Asia/Shanghai": .init(latitude: 31.2, longitude: 121.5), "Asia/Singapore": .init(latitude: 1.3, longitude: 103.8),
        "Asia/Kolkata": .init(latitude: 19.1, longitude: 72.9), "Asia/Dubai": .init(latitude: 25.2, longitude: 55.3),
        "Australia/Sydney": .init(latitude: -33.9, longitude: 151.2), "Pacific/Auckland": .init(latitude: -36.8, longitude: 174.8),
        "Africa/Johannesburg": .init(latitude: -26.2, longitude: 28.0),
    ]
}

public enum SolarPhase {
    /// Dawn runs from 30 minutes before sunrise to 90 after; dusk from 90 before sunset to 30 after.
    public static let dawnBefore: TimeInterval = 30 * 60, dawnAfter: TimeInterval = 90 * 60
    public static let duskBefore: TimeInterval = 90 * 60, duskAfter: TimeInterval = 30 * 60

    /// The sun on one solar day: both times, or the whole day lit or dark (polar summer and winter).
    public enum Sun: Equatable, Sendable {
        case times(rise: Date, set: Date)
        case alwaysUp, alwaysDown
    }

    public static func phase(at date: Date, place: SolarPlace) -> AmbientPhase {
        // The solar days either side, so a place far from Greenwich still finds the sunrise or sunset nearest to `date`.
        let suns = (-1...1).map { sun(day: julianDay(date) + Double($0), place: place) }
        var lit = false
        for s in suns {
            switch s {
            case .times(let rise, let set):
                if date >= rise.addingTimeInterval(-dawnBefore), date <= rise.addingTimeInterval(dawnAfter) { return .dawn }
                if date >= set.addingTimeInterval(-duskBefore), date <= set.addingTimeInterval(duskAfter) { return .dusk }
                if date > rise, date < set { lit = true }
            case .alwaysUp:
                if abs(date.timeIntervalSince(transit(day: julianDay(date), place: place))) < 43_200 { lit = true }
            case .alwaysDown:
                break
            }
        }
        return lit ? .day : .night
    }

    /// The phase with the guessed place for `zone`.
    public static func phase(at date: Date, in zone: TimeZone) -> AmbientPhase {
        phase(at: date, place: .guess(for: zone, at: date))
    }

    /// Sunrise and sunset on the solar day nearest to `date`.
    public static func sun(on date: Date, place: SolarPlace) -> Sun { sun(day: julianDay(date), place: place) }

    // MARK: The sunrise equation

    static func julianDay(_ date: Date) -> Double { (date.timeIntervalSince1970 / 86_400 + 2_440_587.5).rounded() - 2_451_545 }

    static func rad(_ d: Double) -> Double { d * .pi / 180 }
    static func deg(_ r: Double) -> Double { r * 180 / .pi }

    static func date(julian j: Double) -> Date { Date(timeIntervalSince1970: (j - 2_440_587.5) * 86_400) }

    /// Mean anomaly, ecliptic longitude and the transit's Julian date for day `n` (days since J2000).
    static func orbit(day n: Double, place: SolarPlace) -> (m: Double, lambda: Double, transit: Double) {
        let jStar = n - place.longitude / 360
        let m = (357.5291 + 0.98560028 * jStar).truncatingRemainder(dividingBy: 360)
        let c = 1.9148 * sin(rad(m)) + 0.0200 * sin(rad(2 * m)) + 0.0003 * sin(rad(3 * m))
        let lambda = (m + c + 180 + 102.9372).truncatingRemainder(dividingBy: 360)
        let transit = 2_451_545 + jStar + 0.0053 * sin(rad(m)) - 0.0069 * sin(rad(2 * lambda))
        return (m, lambda, transit)
    }

    static func transit(day n: Double, place: SolarPlace) -> Date { date(julian: orbit(day: n, place: place).transit) }

    static func sun(day n: Double, place: SolarPlace) -> Sun {
        let o = orbit(day: n, place: place)
        let sinDecl = sin(rad(o.lambda)) * sin(rad(23.4397))
        let decl = asin(sinDecl)
        let phi = rad(place.latitude)
        let cosOmega = (sin(rad(-0.833)) - sin(phi) * sinDecl) / (cos(phi) * cos(decl))
        if cosOmega < -1 { return .alwaysUp }
        if cosOmega > 1 { return .alwaysDown }
        let omega = deg(acos(cosOmega))
        return .times(rise: date(julian: o.transit - omega / 360), set: date(julian: o.transit + omega / 360))
    }
}
