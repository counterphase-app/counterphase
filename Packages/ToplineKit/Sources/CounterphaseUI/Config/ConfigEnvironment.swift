// counterphase.toml in the views: the loaded values as an environment value, palette token overrides, and how the
// file's choices layer over Settings (file > Settings > defaults).

import SwiftUI
import AppKit
import CounterphaseConfig
import CounterphaseCore
import CounterphaseModels

private struct ConfigValuesKey: EnvironmentKey { static let defaultValue = ConfigValues.defaults }

extension EnvironmentValues {
    /// The values from counterphase.toml (the built-in ones when there is no file). `counterphaseTheme()` reads the tokens.
    public var apConfig: ConfigValues {
        get { self[ConfigValuesKey.self] }
        set { self[ConfigValuesKey.self] = newValue }
    }
}

extension APPalette {
    /// The palette's name in counterphase.toml: "light" or the dark style.
    public static func configName(_ scheme: ColorScheme, darkStyle: DarkStyle) -> String {
        scheme == .dark ? darkStyle.rawValue : "light"
    }

    /// The colours named in `tokens` (0xRRGGBB) replaced; the voice tints follow the voice colour.
    public func applying(_ tokens: [String: UInt32]) -> APPalette {
        guard !tokens.isEmpty else { return self }
        var p = self
        for (name, rgb) in tokens {
            guard let path = Self.tokenPaths[name] else { continue }
            p[keyPath: path] = Color(hex: rgb)
            if name == "voice" {
                p.voiceBackground = Color(hex: rgb).opacity(isDark ? 0.10 : 0.07)
                p.voiceLine = Color(hex: rgb).opacity(isDark ? 0.30 : 0.24)
                p.voiceSoft = Color(hex: rgb).opacity(isDark ? 0.06 : 0.04)
            }
        }
        return p
    }

    nonisolated(unsafe) static let tokenPaths: [String: WritableKeyPath<APPalette, Color>] = [
        "background": \.background, "card": \.card, "card2": \.card2, "line": \.line, "ink": \.ink, "text": \.text,
        "dim": \.dim, "faint": \.faint, "selection": \.selection, "today": \.today, "mail": \.mail, "agents": \.agents,
        "world": \.world, "voice": \.voice, "overdue": \.overdue,
    ]

    /// The built-in colours as 0xRRGGBB, for defaults.toml (the palettes stay the single source).
    public static func configDefaults() -> PaletteDefaults {
        var out: PaletteDefaults = [:]
        let palettes: [(String, APPalette)] = [("light", .light)] + DarkStyle.allCases.map { ($0.rawValue, .forDarkStyle($0)) }
        for (name, palette) in palettes {
            out[name] = tokenPaths.compactMapValues { rgb(palette[keyPath: $0]) }
        }
        return out
    }

    static func rgb(_ c: Color) -> UInt32? {
        guard let s = NSColor(c).usingColorSpace(.sRGB) else { return nil }
        func byte(_ v: CGFloat) -> UInt32 { UInt32(max(0, min(255, (v * 255).rounded()))) }
        return byte(s.redComponent) << 16 | byte(s.greenComponent) << 8 | byte(s.blueComponent)
    }
}

extension AppearancePreferences {
    /// Settings' choice with the file's appearance and dark style on top.
    public func overridden(by config: ConfigValues) -> AppearancePreferences {
        var a = self
        if let m = config.appearance.flatMap(AppearanceMode.init(rawValue:)) { a.mode = m }
        if let d = config.darkStyle.flatMap(DarkStyle.init(rawValue:)) { a.darkStyle = d }
        return a
    }
}

extension ConfigValues {
    /// Settings → You's interests with the file's added.
    public func readerContext(_ settings: ReaderContext) -> ReaderContext {
        guard !interests.isEmpty else { return settings }
        return ReaderContext(about: settings.about, names: settings.names,
                             interests: ProfilePreferences.clean(settings.interests + interests), sites: settings.sites)
    }

    /// The favourite writers with the file's added (switched on, marked as from the file).
    public func favourites(_ settings: Favourites) -> Favourites {
        guard !writers.isEmpty || !interests.isEmpty else { return settings }
        var f = settings
        let have = Set(f.creators.map { $0.match.lowercased() })
        for w in writers where !have.contains(w.lowercased()) {
            f.creators.append(Creator(match: w, name: w.contains("@") ? nil : w, source: "counterphase.toml", on: true))
        }
        f.interests = ProfilePreferences.clean(f.interests + interests)
        return f
    }
}
