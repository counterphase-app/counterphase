import Foundation

/// A small piece of context shown on an item card: deadline, weather, travel time, clash…
public struct ContextChip: Codable, Hashable, Sendable {
    public var kind: ChipKind
    /// Short label rendered on the chip, e.g. "Due Fri", "14°C rain", "Leave 18:20".
    public var label: String
    /// Longer explanation for the tooltip or expanded card.
    public var detail: String?
    public var severity: Severity
    /// Enricher that produced it, e.g. `enricher.weather`. Lets an enricher replace only its own chips.
    public var producedBy: String
    /// The typed values behind the label, for consumers that must not parse display text (the
    /// briefing input). Optional and additive (P3-B).
    public var facts: ChipFacts?

    public enum Severity: String, Codable, Sendable { case info, notice, warning }

    public init(kind: ChipKind, label: String, detail: String? = nil, severity: Severity = .info, producedBy: String,
                facts: ChipFacts? = nil) {
        self.kind = kind
        self.label = label
        self.detail = detail
        self.severity = severity
        self.producedBy = producedBy
        self.facts = facts
    }
}

/// Typed facts an enricher computed for a chip. Holds no coordinates or addresses.
public struct ChipFacts: Codable, Hashable, Sendable {
    public struct Travel: Codable, Hashable, Sendable {
        /// Start minus travel time, rounded down to five minutes. May be in the past ("leave now").
        public var leaveBy: Date
        public var minutes: Int
        /// `car`, `transit` or `walk`.
        public var mode: String
        public init(leaveBy: Date, minutes: Int, mode: String) {
            self.leaveBy = leaveBy
            self.minutes = minutes
            self.mode = mode
        }
    }

    public struct Weather: Codable, Hashable, Sendable {
        public var temperature: Int
        /// `celsius` or `fahrenheit`.
        public var unit: String
        /// A stable English condition such as `rain` or `heavy snow`, from the WMO code.
        public var condition: String
        public var isSevere: Bool
        public init(temperature: Int, unit: String, condition: String, isSevere: Bool) {
            self.temperature = temperature
            self.unit = unit
            self.condition = condition
            self.isSevere = isSevere
        }
    }

    public struct Clash: Codable, Hashable, Sendable {
        /// Overlapping events, earliest first.
        public var itemIDs: [ItemID]
        public init(itemIDs: [ItemID]) { self.itemIDs = itemIDs }
    }

    public var travel: Travel?
    public var weather: Weather?
    public var clash: Clash?

    public init(travel: Travel? = nil, weather: Weather? = nil, clash: Clash? = nil) {
        self.travel = travel
        self.weather = weather
        self.clash = clash
    }
}

/// Open set of chip kinds. Add new constants here; the UI falls back to a neutral style for unknown kinds.
public struct ChipKind: RawRepresentable, Hashable, Codable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let deadline = ChipKind(rawValue: "deadline")
    public static let weather = ChipKind(rawValue: "weather")
    public static let travelTime = ChipKind(rawValue: "travelTime")
    public static let clash = ChipKind(rawValue: "clash")
    public static let attachment = ChipKind(rawValue: "attachment")
    public static let topic = ChipKind(rawValue: "topic")
    public static let readTime = ChipKind(rawValue: "readTime")
    public static let localTime = ChipKind(rawValue: "localTime")
    public static let preparation = ChipKind(rawValue: "preparation")
}
