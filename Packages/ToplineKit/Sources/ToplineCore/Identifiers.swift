import Foundation

/// Identifies one configured source instance, e.g. `mail.icloud`, `rss.default`, `calendar.eventkit`.
/// Stable across launches; chosen when the user connects the source.
public struct SourceID: RawRepresentable, Hashable, Codable, Sendable, CustomStringConvertible, ExpressibleByStringLiteral {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }
    public var description: String { rawValue }
}

/// Globally unique item identifier: `<sourceID>|<externalID>`.
/// Deterministic, so re-syncing the same upstream object always maps to the same item.
public struct ItemID: RawRepresentable, Hashable, Codable, Sendable, CustomStringConvertible {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(source: SourceID, externalID: String) {
        self.rawValue = "\(source.rawValue)|\(externalID)"
    }
    public var description: String { rawValue }
}
