// Every enum inside a record decodes leniently (docs/proposals/2026-12-06-iphone-architecture.md §2.3, rule 2): a value
// a newer device wrote and this build does not know becomes the enum's fallback instead of failing the whole snapshot.
// Without this, one new shelf or outcome on a newer Mac would blank an older phone.

import Foundation

/// A string enum that decodes an unknown value as `fallback`. Encoding is the raw value, as before.
public protocol LenientEnum: RawRepresentable, Codable, Sendable, Hashable where RawValue == String {
    /// What an unknown value becomes: an `unknown` case, or a safe existing one.
    static var fallback: Self { get }
}

extension LenientEnum {
    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? Self.fallback
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

extension KeyedDecodingContainer {
    /// `decodeIfPresent` with a default, for fields added after schema 1.
    func value<T: Decodable>(_ key: Key, or fallback: @autoclosure () -> T) throws -> T {
        try decodeIfPresent(T.self, forKey: key) ?? fallback()
    }
}
