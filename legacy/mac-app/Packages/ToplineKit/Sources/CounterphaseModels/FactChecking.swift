// The facts check every summary passes (brief §2): a summary may only carry a date, time, amount or name the message
// itself contains. The checker is M1's `FactCheck` in CounterphaseCore (port of tools/nc/nclib/facts.py), not merged when
// this was written, so the engine depends on this protocol.
//
import CounterphaseCore
import Foundation

/// Everything the message says, in the order the prototype builds its `Hay`: subject, sender name, sender address,
/// the date line, then the body text.
public struct FactSource: Sendable, Hashable {
    public var texts: [String]
    /// The year the message was sent, for checking a weekday against a date.
    public var year: Int

    public init(texts: [String], year: Int) {
        self.texts = texts
        self.year = year
    }
}

public protocol FactChecking: Sendable {
    /// The details in `text` that `source` does not contain. Names in `allowed` always pass.
    func unverified(_ text: String, in source: FactSource, allowed: [String]) -> [String]
    /// `text` without every sentence that carries an unverified detail, and the details dropped.
    func keepVerified(_ text: String, in source: FactSource, allowed: [String]) -> (text: String, dropped: [String])
}

/// The real check: CounterphaseCore's `FactCheck` (port of facts.py, golden-tested). Names that are also ordinary words
/// are skipped using the system dictionary, as the prototype does; without it every capitalised word counts as a name.
public struct CoreFactCheck: FactChecking {
    public let commonWords: Set<String>

    public init(commonWords: Set<String> = CoreFactCheck.systemWords) { self.commonWords = commonWords }

    public static let systemWords: Set<String> = {
        guard let text = try? String(contentsOfFile: "/usr/share/dict/words", encoding: .utf8) else { return [] }
        return Set(text.split(separator: "\n").map { $0.lowercased() })
    }()

    public func unverified(_ text: String, in source: FactSource, allowed: [String]) -> [String] {
        FactCheck.unverified(text, FactCheck.Hay(source.texts, year: source.year), allowed: allowed, commonWords: commonWords)
    }

    public func keepVerified(_ text: String, in source: FactSource, allowed: [String]) -> (text: String, dropped: [String]) {
        FactCheck.keepVerified(text, FactCheck.Hay(source.texts, year: source.year), allowed: allowed, commonWords: commonWords)
    }
}

/// Checks nothing. For tests that are not about the fact check.
public struct PassThroughFactCheck: FactChecking {
    public init() {}
    public func unverified(_ text: String, in source: FactSource, allowed: [String]) -> [String] { [] }
    public func keepVerified(_ text: String, in source: FactSource, allowed: [String]) -> (text: String, dropped: [String]) { (text, []) }
}
