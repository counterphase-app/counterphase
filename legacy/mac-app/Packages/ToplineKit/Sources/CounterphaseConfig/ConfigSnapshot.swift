// What a loaded counterphase.toml means, as one immutable value. Precedence: file > Settings > defaults. Values that
// Settings also holds (appearance, dark style, interests, writers) stay optional or additive here so the caller can
// layer them; everything else is resolved to the file's value or the built-in default.

import Foundation
import CounterphaseCore

public enum Density: String, Sendable, Codable, CaseIterable { case comfortable, compact }

public struct ConfigValues: Sendable, Equatable {
    /// Nil: Settings → Appearance decides.
    public var appearance: String?
    public var darkStyle: String?
    public var textScale: Double
    public var density: Density
    /// palette → token → 0xRRGGBB. Only overridden tokens are present.
    public var tokens: [String: [String: UInt32]]
    public var sections: [SectionID: SectionText]
    public var briefCaps: [String: Int]
    public var freshness: FreshnessWindows
    public var languages: [String]
    /// Added to Settings → You.
    public var interests: [String]
    /// Added to the favourite writers.
    public var writers: [String]
    /// R3-B: `[[feeds]]`, merged with the feeds added in Settings by normalised address.
    public var feeds: [FeedSpec] = []
    /// R4: `[[personal_agents]]`, applied to agents paired in Settings (names, kinds, limits, expected times; never keys).
    public var personalAgents: [PersonalAgentSpec] = []
    /// `[travel]`. Nil: Settings → Brief decides.
    public var travelEnabled: Bool? = nil
    public var travelModes: [TravelMode]? = nil
    /// "current" or a street address.
    public var travelFrom: String? = nil
    /// R4: `[knowledge]` and `[[handover.presets]]` (KnowledgeConfig.swift).
    public var knowledge: KnowledgeValues = .defaults
    public var handoverPresets: [HandoverPresetSpec] = []
    /// `[accounts.outlook] client_id`: the owner's Entra app registration for Outlook OAuth. Nil: Settings decides.
    public var outlookClientID: String? = nil
    /// `[[brief.chips]]`: the Brief's top bar. Nil: Settings decides (file > Settings > defaults).
    public var briefChips: [BriefChipSpec]? = nil
    /// `[grok]` and `[[grok.topics]]`: Grok research. Nil: Settings decides. Never the key or consent.
    public var grok: GrokFileValues? = nil

    public static let defaults = ConfigValues(
        appearance: nil, darkStyle: nil, textScale: 1.0, density: .comfortable, tokens: [:],
        sections: Dictionary(uniqueKeysWithValues: SectionID.allCases.map { ($0, $0.builtIn) }),
        briefCaps: BriefPicks.caps, freshness: .standard, languages: [], interests: [], writers: [])

    public func section(_ id: SectionID) -> SectionText { sections[id] ?? id.builtIn }

    public func cap(_ name: String) -> Int { briefCaps[name] ?? BriefPicks.caps[name] ?? 0 }

    /// Overrides for one palette ("light", "black", "graphite", "mocha").
    public func tokens(for palette: String) -> [String: UInt32] { tokens[palette] ?? [:] }
}

public struct ConfigIssue: Sendable, Equatable, Codable, CustomStringConvertible {
    public enum Severity: String, Sendable, Codable { case error, warning }
    public var severity: Severity
    public var line: Int
    public var column: Int
    /// The dotted key, when the issue is about one.
    public var key: String?
    public var message: String

    public init(_ severity: Severity, _ message: String, key: String? = nil, at position: TOMLPosition) {
        self.severity = severity; self.message = message; self.key = key; line = position.line; column = position.column
    }

    public var description: String {
        "\(ConfigCatalogue.fileName):\(line):\(column): \(severity.rawValue): " + (key.map { "\($0): " } ?? "") + message
    }
}

/// One immutable load: the values plus where they came from.
public struct ConfigSnapshot: Sendable, Equatable {
    public var values: ConfigValues
    /// Dotted keys the file sets (for "Set in counterphase.toml").
    public var setKeys: Set<String>
    /// Short SHA-256 of the file's bytes; "defaults" when no file was read.
    public var revision: String
    public var loadedAt: Date?
    public var warnings: [ConfigIssue]

    public init(values: ConfigValues, setKeys: Set<String> = [], revision: String = "defaults", loadedAt: Date? = nil,
                warnings: [ConfigIssue] = []) {
        self.values = values; self.setKeys = setKeys; self.revision = revision; self.loadedAt = loadedAt; self.warnings = warnings
    }

    public static let defaults = ConfigSnapshot(values: .defaults)

    /// The file changes something.
    public var isCustom: Bool { !setKeys.subtracting(["schema"]).isEmpty }

    public func isSet(_ key: String) -> Bool { setKeys.contains(key) }
}

/// The result of checking one file: a snapshot when it is valid, and every issue found.
public struct ConfigEvaluation: Sendable, Equatable {
    public var revision: String
    public var snapshot: ConfigSnapshot?
    public var issues: [ConfigIssue]
    public var errors: [ConfigIssue] { issues.filter { $0.severity == .error } }
    public var warnings: [ConfigIssue] { issues.filter { $0.severity == .warning } }
    public var ok: Bool { snapshot != nil }
}
