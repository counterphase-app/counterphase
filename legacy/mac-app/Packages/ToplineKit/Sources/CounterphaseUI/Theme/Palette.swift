// Design tokens from tools/nc/ui/app.css (the Brief/Mail/Reminders block). Colour says what a thing is;
// violet is always Counterphase speaking. Light or dark follows the system unless Settings → Appearance forces one; dark
// mode has three styles (Black, Mocha, Graphite).

import SwiftUI
import CounterphaseConfig
import CounterphaseDesign

/// One appearance's colours. Values are the prototype's CSS variables, one-to-one.
public struct APPalette: Sendable, Equatable {
    // Surfaces and text (--b-*)
    public var background: Color      // --b-bg
    public var card: Color            // --b-card
    public var card2: Color           // --b-card2
    public var line: Color            // --b-line
    public var ink: Color             // --b-ink
    public var text: Color            // --b-text
    public var dim: Color             // --b-dim
    public var faint: Color           // --b-faint
    public var selection: Color       // --sel (menu)
    public var hasShadow: Bool        // --shadow is light-only

    // Section colours
    public var today: Color           // Today, Reminders: teal
    public var mail: Color            // To process, Mail: amber
    public var agents: Color          // Your agents: indigo
    public var world: Color           // Out there: pink
    public var voice: Color           // Counterphase speaking: violet
    public var voiceBackground: Color
    public var voiceLine: Color
    public var overdue: Color

    /// Body text inside the message frame never follows dark mode (mail HTML assumes white).
    public var isDark: Bool

    // Two row levels and one selection (PaletteTokens).
    /// The selection ring (at 70%) and halo (at 15%) in every list.
    public var focus: Color = Color(hex: 0x2F6FDE)
    public var liftCard: Color = .white
    public var liftLine: Color = Color(hex: 0xE6DED0)
    public var liftEdge: Color = Color(hex: 0xE9A03B)
    /// A standard row's summary tint, lighter than `voiceBackground`.
    public var voiceSoft: Color = Color(hex: 0x7454DC).opacity(0.04)

    /// Light: clean and cool. Faint blue-grey ground, white cards, crisp hairlines, soft shadows.
    public static let light = APPalette(tokens: .light)

    /// Dark "Black": near-black ground, cards only just lifted, hairline borders, vivid section colours.
    public static let black = APPalette(tokens: .black)

    /// Dark "Mocha": soft desaturated blue-greys; section colours eased to pastels that sit on it.
    public static let mocha = APPalette(tokens: .mocha)

    /// Dark "Graphite": a soft cool grey like Obsidian's default dark, lighter than Black, no blue cast like Mocha.
    public static let graphite = APPalette(tokens: .graphite)

    /// The default dark palette.
    public static let dark = APPalette.forDarkStyle(.black)

    public static func forDarkStyle(_ style: DarkStyle) -> APPalette {
        switch style {
        case .black: .black
        case .mocha: .mocha
        case .graphite: .graphite
        }
    }

    /// The palette for the colour scheme in effect and the chosen dark style.
    public static func forScheme(_ scheme: ColorScheme, darkStyle: DarkStyle = .black) -> APPalette {
        scheme == .dark ? forDarkStyle(darkStyle) : .light
    }
}

extension APPalette {
    /// The hex tables live in CounterphaseDesign (PaletteTokens), shared with the iPhone companion (4 December 2026).
    public init(tokens t: PaletteTokens) {
        self.init(background: Color(hex: t.background), card: Color(hex: t.card), card2: Color(hex: t.card2), line: Color(hex: t.line),
                  ink: Color(hex: t.ink), text: Color(hex: t.text), dim: Color(hex: t.dim), faint: Color(hex: t.faint),
                  selection: Color(hex: t.selection), hasShadow: t.hasShadow,
                  today: Color(hex: t.today), mail: Color(hex: t.mail), agents: Color(hex: t.agents), world: Color(hex: t.world),
                  voice: Color(hex: t.voice), voiceBackground: Color(hex: t.voice).opacity(t.voiceBackgroundOpacity),
                  voiceLine: Color(hex: t.voice).opacity(t.voiceLineOpacity), overdue: Color(hex: t.overdue), isDark: t.isDark,
                  focus: Color(hex: t.focus), liftCard: Color(hex: t.liftCard), liftLine: Color(hex: t.liftLine),
                  liftEdge: Color(hex: t.liftEdge), voiceSoft: Color(hex: t.voice).opacity(t.voiceSoftOpacity))
    }
}

/// Settings → Appearance: follow the system, or always light or dark.
public enum AppearanceMode: String, Codable, Sendable, CaseIterable, Identifiable {
    case system, light, dark
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .system: "System"
        case .light: "Light"
        case .dark: "Dark"
        }
    }

    /// The colour scheme forced on the app, or nil to follow the system.
    public var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

/// Which palette dark mode uses.
public enum DarkStyle: String, Codable, Sendable, CaseIterable, Identifiable {
    case black, mocha, graphite
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .black: "Black"
        case .mocha: "Mocha"
        case .graphite: "Graphite"
        }
    }

    public var blurb: String {
        switch self {
        case .black: "True black with lifted cards and vivid colours."
        case .mocha: "Soft blue-greys, easy on the eyes at night."
        case .graphite: "Soft grey, lighter than Black, like Obsidian's dark theme."
        }
    }
}

/// Fixed chip and group-dot hues (`.c-*` in app.css); the same in both appearances.
public enum ChipHue: String, Sendable, CaseIterable {
    case coral, amber, violet, blue, green, teal, sand, grey

    public func color(_ p: APPalette) -> Color {
        switch self {
        case .coral: Color(hex: 0xEF6F5E)
        case .amber: Color(hex: 0xE9A03B)
        case .violet: Color(hex: 0xA78BFA)
        case .blue: Color(hex: 0x5B9CF0)
        case .green: Color(hex: 0x3FB27F)
        case .teal: Color(hex: 0x2FB3A6)
        case .sand: Color(hex: 0xC9A26B)
        case .grey: p.dim
        }
    }
}

/// Type sizes from app.css. SF Pro throughout; no monospace in the guided screens.
public enum APType {
    /// counterphase.toml's `theme.text_scale`; the root view re-renders when it changes.
    nonisolated(unsafe) public static var scale: CGFloat = 1
    public static var body: Font { .system(size: 13 * scale) }
    public static var name: Font { .system(size: 14.5 * scale, weight: .semibold) }      // .pname
    public static var meta: Font { .system(size: 12.5 * scale) }                         // .pmeta
    public static var subject: Font { .system(size: 16 * scale, weight: .semibold) }     // .psubj
    public static var snippet: Font { .system(size: 14.5 * scale) }                      // .psnip
    public static var voice: Font { .system(size: 14 * scale) }                          // .vsum
    public static var why: Font { .system(size: 12.5 * scale, weight: .semibold) }       // .vwhy
    public static var whyInline: Font { .system(size: 12.5 * scale, weight: .medium) }   // .cwhy2
    /// A compact row's second line: what Counterphase says, a touch under the callout's size.
    public static var rowVoice: Font { .system(size: 13 * scale) }
    public static var pill: Font { .system(size: 13 * scale, weight: .medium) }
    public static var key: Font { .system(size: 10.5 * scale, design: .monospaced) }     // kbd
    public static var chip: Font { .system(size: 11.5 * scale, weight: .semibold) }
    public static var sectionTitle: Font { .system(size: 17 * scale, weight: .semibold) }
    public static var sectionSub: Font { .system(size: 13 * scale) }
    public static var groupLabel: Font { .system(size: 14 * scale, weight: .semibold) }
    public static var peek: Font { .system(size: 13 * scale) }
    public static var row: Font { .system(size: 13.5 * scale) }                          // .crow
    /// A lifted row's subject: a touch larger than `row` (7 December 2026).
    public static var liftedRow: Font { .system(size: 14.25 * scale, weight: .medium) }
    /// A lifted card's subject: a touch larger than `subject`.
    public static var liftedSubject: Font { .system(size: 16.75 * scale, weight: .semibold) }
    public static var time: Font { .system(size: 12 * scale) }
    public static var readerSubject: Font { .system(size: 19 * scale, weight: .semibold) }
    public static var menu: Font { .system(size: 14 * scale) }
    public static var brand: Font { .system(size: 13 * scale, weight: .semibold) }
    public static var footer: Font { .system(size: 12 * scale) }
    public static var bar: Font { .system(size: 11 * scale) }
}

public enum APRadius {
    // Shared with the iPhone companion (CounterphaseDesign.RadiusTokens).
    public static let card = CGFloat(RadiusTokens.card)      // .post, .mrow
    public static let group = CGFloat(RadiusTokens.group)    // .grow, .crow.solo, .trow
    public static let tile = CGFloat(RadiusTokens.tile)      // .stile
    public static let icon = CGFloat(RadiusTokens.icon)      // menu icon tile
    public static let voice = CGFloat(RadiusTokens.voice)
}

public enum APLayout {
    public static let menuWidth: CGFloat = 184
    public static let contentMax: CGFloat = 780
    public static let sidePanelWidth: CGFloat = 280
    /// Text under a card's avatar starts here (.pbody padding-left: 51px).
    public static let cardIndent: CGFloat = 51
    public static let barHeight: CGFloat = 26
}

// MARK: - Environment

private struct PaletteKey: EnvironmentKey { static let defaultValue = APPalette.light }

extension EnvironmentValues {
    public var apPalette: APPalette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
}

private struct DarkStyleKey: EnvironmentKey { static let defaultValue = DarkStyle.black }

extension EnvironmentValues {
    /// The dark style chosen in Settings → Appearance; `counterphaseTheme()` reads it.
    public var apDarkStyle: DarkStyle {
        get { self[DarkStyleKey.self] }
        set { self[DarkStyleKey.self] = newValue }
    }
}

/// Sets `apPalette` from the colour scheme in effect and the dark style, so one view tree renders correctly in all.
struct PaletteFromScheme: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.apDarkStyle) private var darkStyle
    @Environment(\.apConfig) private var config
    func body(content: Content) -> some View {
        content.environment(\.apPalette, APPalette.forScheme(scheme, darkStyle: darkStyle)
            .applying(config.tokens(for: APPalette.configName(scheme, darkStyle: darkStyle))))
    }
}

extension View {
    public func counterphaseTheme() -> some View { modifier(PaletteFromScheme()).safeLinks() }

    /// The light-mode card shadow (`--shadow`), soft and warm; nothing in dark mode.
    func apShadow(_ p: APPalette) -> some View {
        shadow(color: Color(hex: 0x3A2E1C).opacity(p.hasShadow ? 0.05 : 0), radius: 10, y: 4)
            .shadow(color: Color(hex: 0x3A2E1C).opacity(p.hasShadow ? 0.04 : 0), radius: 1, y: 1)
    }

    /// A lifted row's deeper warm shadow (`0 3px 10px rgba(60,40,10,.13), 0 1px 2px rgba(60,40,10,.08)`); nothing in
    /// dark mode, where `liftCard` and `liftLine` do the lifting.
    func apLiftShadow(_ p: APPalette) -> some View {
        shadow(color: Color(hex: 0x3C280A).opacity(p.hasShadow ? 0.13 : 0), radius: 5, y: 3)
            .shadow(color: Color(hex: 0x3C280A).opacity(p.hasShadow ? 0.08 : 0), radius: 1, y: 1)
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255, opacity: 1)
    }

    /// CSS `hsl(h s% l%)`.
    init(hue h: Double, saturation s: Double, lightness l: Double) {
        let c = (1 - abs(2 * l - 1)) * s
        let hp = h / 60
        let x = c * (1 - abs(hp.truncatingRemainder(dividingBy: 2) - 1))
        let (r, g, b): (Double, Double, Double) = switch hp {
        case ..<1: (c, x, 0)
        case ..<2: (x, c, 0)
        case ..<3: (0, c, x)
        case ..<4: (0, x, c)
        case ..<5: (x, 0, c)
        default: (c, 0, x)
        }
        let m = l - c / 2
        self.init(.sRGB, red: r + m, green: g + m, blue: b + m, opacity: 1)
    }
}
