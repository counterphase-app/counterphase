// Travel times as they apply: counterphase.toml's `[travel]` over Settings → Brief over the defaults (off; driving and
// public transport; from the current location). The file can switch travel times on only after the user has said
// yes once in the app, because the disclosure lives there.

import Foundation
import CounterphaseCore
import CounterphaseConfig
import CounterphaseStore

public struct TravelSettings: Sendable, Hashable {
    public enum Origin: Sendable, Hashable {
        /// This Mac's location (CoreLocation, when in use).
        case current
        /// A street address, looked up once and kept on this Mac.
        case address(String)
    }

    public var enabled: Bool
    public var modes: [TravelMode]
    public var origin: Origin
    /// The file asks for travel times but the user has not said yes in the app yet.
    public var waitingForConsent: Bool

    public init(enabled: Bool = false, modes: [TravelMode] = TravelMode.defaults, origin: Origin = .current, waitingForConsent: Bool = false) {
        self.enabled = enabled; self.modes = modes; self.origin = origin; self.waitingForConsent = waitingForConsent
    }

    public static let off = TravelSettings()

    public static func resolve(_ prefs: BriefPreferences, file: ConfigValues = .defaults) -> TravelSettings {
        let wanted = file.travelEnabled ?? prefs.travelOn
        let consented = prefs.travelConsentAt != nil
        var modes = file.travelModes ?? TravelMode.select(prefs.travelModes)
        if modes.isEmpty { modes = TravelMode.defaults }
        let origin: Origin
        if let from = file.travelFrom?.trimmingCharacters(in: .whitespaces), !from.isEmpty {
            origin = from.lowercased() == "current" ? .current : .address(from)
        } else {
            let home = prefs.travelHome.trimmingCharacters(in: .whitespaces)
            origin = prefs.travelFromHome && !home.isEmpty ? .address(home) : .current
        }
        return TravelSettings(enabled: wanted && consented, modes: modes, origin: origin, waitingForConsent: wanted && !consented)
    }

    /// The Privacy and data line.
    public var privacyDetail: String {
        guard enabled else {
            return waitingForConsent ? "Off until you allow it in Settings → Brief & Agenda (counterphase.toml asks for it)." : "Off."
        }
        let from = switch origin {
        case .current: "this Mac's location"
        case .address: "your home address"
        }
        return "For events in the next 12 hours with a street address, the address and \(from) go to Apple Maps "
            + "(\(modes.map { $0.label.lowercased() }.joined(separator: " and "))), at most every ten minutes."
    }
}

/// The home address as looked up: kept so it is sent to Apple Maps once, not on every refresh.
public struct TravelHomeFix: Codable, Sendable, Hashable {
    public static let key = "travel.home"
    public var address: String
    public var point: TravelPoint
    public init(address: String, point: TravelPoint) { self.address = address; self.point = point }

    /// The stored fix, when it is for this address.
    public static func load(_ address: String, from store: CounterphaseStore) -> TravelPoint? {
        guard let fix = try? store.setting(key, as: TravelHomeFix.self), EventPlace.normalised(fix.address) == EventPlace.normalised(address)
        else { return nil }
        return fix.point
    }

    public static func save(_ fix: TravelHomeFix, to store: CounterphaseStore) { try? store.setSetting(key, json: fix) }
}
