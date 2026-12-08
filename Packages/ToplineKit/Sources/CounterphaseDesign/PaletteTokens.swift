// The colour tokens shared by the Mac app and the iPhone companion (4 December 2026). Plain sRGB hex values, so this
// file has no platform imports; `CounterphaseUI`'s `APPalette` and `CounterphaseMobileUI` both build their colours from
// these tables. Values are the prototype's CSS variables (tools/nc/ui/app.css), one-to-one.

import Foundation

/// One appearance's colours as 0xRRGGBB. `voiceBackground` and `voiceLine` are the voice colour at an opacity.
public struct PaletteTokens: Sendable, Equatable {
    // Surfaces and text (--b-*)
    public var background: UInt32
    public var card: UInt32
    public var card2: UInt32
    public var line: UInt32
    public var ink: UInt32
    public var text: UInt32
    public var dim: UInt32
    public var faint: UInt32
    public var selection: UInt32
    public var hasShadow: Bool

    // Section colours
    public var today: UInt32
    public var mail: UInt32
    public var agents: UInt32
    public var world: UInt32
    public var voice: UInt32
    public var voiceBackgroundOpacity: Double
    public var voiceLineOpacity: Double
    public var overdue: UInt32
    public var isDark: Bool

    // Two row levels and one selection (7 December 2026). Lifted rows (Mail's Matters now, Feeds' Favourites, the
    // Trending cards, the Brief's To process) sit higher; every other row is a flat card with a hairline.
    /// The selection ring and its soft halo, in every list.
    public var focus: UInt32 = 0x2F6FDE
    /// A lifted row's card: white in light mode; a touch brighter than `card` in the dark styles, which have no shadow.
    public var liftCard: UInt32 = 0xFFFFFF
    /// A lifted row's warm hairline; stronger in the dark styles, where it stands in for the shadow.
    public var liftLine: UInt32 = 0xE6DED0
    /// The amber edge at a lifted row's left (not on Trending cards).
    public var liftEdge: UInt32 = 0xE9A03B
    /// A standard row's summary tint: the voice colour, lighter than a lifted row's `voiceBackgroundOpacity`.
    public var voiceSoftOpacity: Double = 0.04

    /// Light: clean and cool. Faint blue-grey ground, white cards, crisp hairlines, soft shadows.
    public static let light = PaletteTokens(
        background: 0xF4F6F9, card: 0xFFFFFF, card2: 0xF7F9FB, line: 0xE2E6EC,
        ink: 0x10141A, text: 0x2A313B, dim: 0x5A6472, faint: 0x8A93A0, selection: 0xE6EBF2, hasShadow: true,
        today: 0x10998A, mail: 0xD2801A, agents: 0x5A60E0, world: 0xCC4E8B,
        voice: 0x7454DC, voiceBackgroundOpacity: 0.07, voiceLineOpacity: 0.24, overdue: 0xDE5F56, isDark: false,
        focus: 0x2F6FDE, liftCard: 0xFFFFFF, liftLine: 0xE6DED0, liftEdge: 0xE9A03B, voiceSoftOpacity: 0.04)

    /// Dark "Black": near-black ground, cards only just lifted, hairline borders, vivid section colours.
    public static let black = PaletteTokens(
        background: 0x050506, card: 0x0F1012, card2: 0x16171A, line: 0x222327,
        ink: 0xF3F3F4, text: 0xD5D6DA, dim: 0x9C9DA5, faint: 0x696A72, selection: 0x1B1C20, hasShadow: false,
        today: 0x2FD0BA, mail: 0xF7AA3C, agents: 0x8E92FF, world: 0xF27AB8,
        voice: 0xB89DFF, voiceBackgroundOpacity: 0.10, voiceLineOpacity: 0.30, overdue: 0xF0675E, isDark: true,
        focus: 0x6EA8FF, liftCard: 0x16171A, liftLine: 0x3B3730, liftEdge: 0xF7AA3C, voiceSoftOpacity: 0.06)

    /// Dark "Mocha": soft desaturated blue-greys; section colours eased to pastels that sit on it.
    public static let mocha = PaletteTokens(
        background: 0x1E1E2E, card: 0x252536, card2: 0x2E2E42, line: 0x38394F,
        ink: 0xE6EAFB, text: 0xCDD5F2, dim: 0xA3A9C8, faint: 0x767B98, selection: 0x323249, hasShadow: false,
        today: 0x86D6C8, mail: 0xF4BF86, agents: 0x98A4F6, world: 0xF1A3CB,
        voice: 0xC6A8F8, voiceBackgroundOpacity: 0.10, voiceLineOpacity: 0.30, overdue: 0xF08B96, isDark: true,
        focus: 0x6EA8FF, liftCard: 0x2B2B3E, liftLine: 0x504C62, liftEdge: 0xF4BF86, voiceSoftOpacity: 0.06)

    /// Dark "Graphite": a soft cool grey like Obsidian's default dark, lighter than Black, no blue cast like Mocha.
    public static let graphite = PaletteTokens(
        background: 0x25282F, card: 0x2D3039, card2: 0x343843, line: 0x3D424D,
        ink: 0xEDEFF3, text: 0xD5D8DF, dim: 0xA2A8B3, faint: 0x767C88, selection: 0x363A45, hasShadow: false,
        today: 0x45C7B5, mail: 0xF2A845, agents: 0x939AFA, world: 0xEE82BA,
        voice: 0xBBA4FF, voiceBackgroundOpacity: 0.10, voiceLineOpacity: 0.30, overdue: 0xEC6F66, isDark: true,
        focus: 0x6EA8FF, liftCard: 0x33363F, liftLine: 0x524F4B, liftEdge: 0xF2A845, voiceSoftOpacity: 0.06)
}

/// Corner radii from app.css, shared by both apps.
public enum RadiusTokens {
    public static let card: Double = 16      // .post, .mrow
    public static let group: Double = 12     // .grow, .crow.solo, .trow
    public static let tile: Double = 10      // .stile
    public static let icon: Double = 7       // menu icon tile
    public static let voice: Double = 12
}

/// sRGB components of a 0xRRGGBB value, each 0…1.
public func srgbComponents(_ hex: UInt32) -> (red: Double, green: Double, blue: Double) {
    (Double((hex >> 16) & 0xFF) / 255, Double((hex >> 8) & 0xFF) / 255, Double(hex & 0xFF) / 255)
}
