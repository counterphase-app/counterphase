// The companion's colours and type. Colours come from CounterphaseDesign, the same tables as the Mac's APPalette, so a
// section reads the same on both: teal for Today, amber for mail, indigo for agents, pink for Out there, violet when
// Counterphase speaks. Type follows Dynamic Type on iOS; on macOS (tests rendering the screens) it uses the iPhone's
// default sizes, so snapshots look like the phone.

import SwiftUI
import CounterphaseDesign

public struct CompanionPalette: Sendable, Equatable {
    public var background, card, card2, line, ink, text, dim, faint: Color
    public var today, mail, agents, world, voice, voiceBackground, overdue: Color
    public var hasShadow: Bool

    public init(_ t: PaletteTokens) {
        background = Color(token: t.background); card = Color(token: t.card); card2 = Color(token: t.card2)
        line = Color(token: t.line); ink = Color(token: t.ink); text = Color(token: t.text); dim = Color(token: t.dim)
        faint = Color(token: t.faint); today = Color(token: t.today); mail = Color(token: t.mail)
        agents = Color(token: t.agents); world = Color(token: t.world); voice = Color(token: t.voice)
        voiceBackground = Color(token: t.voice).opacity(t.voiceBackgroundOpacity); overdue = Color(token: t.overdue)
        hasShadow = t.hasShadow
    }

    public static let light = CompanionPalette(.light)
    /// The phone uses the Mac's default dark style.
    public static let dark = CompanionPalette(.black)

    public static func forScheme(_ s: ColorScheme) -> CompanionPalette { s == .dark ? .dark : .light }
}

extension Color {
    init(token hex: UInt32) {
        let c = srgbComponents(hex)
        self.init(.sRGB, red: c.red, green: c.green, blue: c.blue, opacity: 1)
    }
}

/// Type for the phone (UX spec §1.2). iOS: text styles, so Dynamic Type applies through AX5. Elsewhere (the Mac rendering
/// snapshots): the iPhone's default point sizes, or each style's AX5 size when a snapshot sets `macLargest`.
@MainActor enum CompanionType {
    #if os(iOS)
    static var hero: Font { .largeTitle.weight(.bold) }
    static var headline: Font { .title3.weight(.medium) }
    static var title: Font { .title2.weight(.semibold) }
    static var section: Font { .headline }
    static var name: Font { .subheadline.weight(.semibold) }
    static var body: Font { .body }
    static var subject: Font { .body.weight(.semibold) }
    static var voice: Font { .subheadline }
    static var meta: Font { .footnote }
    static var chip: Font { .subheadline.weight(.semibold) }
    static var button: Font { .subheadline.weight(.semibold) }
    static var tiny: Font { .caption2.weight(.semibold) }
    static var numerals: Font { .footnote.weight(.semibold).monospacedDigit() }
    static var reading: Font { .system(.body, design: .serif) }
    #else
    /// The largest Dynamic Type size (AX5) for snapshots: each style's own AX5 size, as iOS draws it.
    static var macLargest = false
    static func size(_ s: Double, ax5: Double, _ w: Font.Weight = .regular, design: Font.Design = .default) -> Font {
        .system(size: macLargest ? ax5 : s, weight: w, design: design)
    }
    static var hero: Font { size(34, ax5: 60, .bold) }
    static var headline: Font { size(20, ax5: 55, .medium) }
    static var title: Font { size(22, ax5: 56, .semibold) }
    static var section: Font { size(17, ax5: 53, .semibold) }
    static var name: Font { size(15, ax5: 49, .semibold) }
    static var body: Font { size(17, ax5: 53) }
    static var subject: Font { size(17, ax5: 53, .semibold) }
    static var voice: Font { size(15, ax5: 49) }
    static var meta: Font { size(13, ax5: 44) }
    static var chip: Font { size(15, ax5: 49, .semibold) }
    static var button: Font { size(15, ax5: 49, .semibold) }
    static var tiny: Font { size(11, ax5: 40, .semibold) }
    static var numerals: Font { size(13, ax5: 44, .semibold).monospacedDigit() }
    static var reading: Font { size(17, ax5: 53, design: .serif) }
    #endif
}

/// Snapshots and screenshots: glass becomes a flat `card2` fill and the sky its still average (UX spec §5).
struct FlatChromeKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    public var companionFlatChrome: Bool {
        get { self[FlatChromeKey.self] }
        set { self[FlatChromeKey.self] = newValue }
    }
}

/// The sections, each with its colour: teal Today, amber mail, indigo agents, pink Out there, violet Counterphase.
enum Section: Sendable { case today, mail, agents, world, voice }

extension CompanionPalette {
    func tint(_ s: Section) -> Color {
        switch s {
        case .today: today
        case .mail: mail
        case .agents: agents
        case .world: world
        case .voice: voice
        }
    }
}

struct PaletteKey: EnvironmentKey { static let defaultValue = CompanionPalette.light }

extension EnvironmentValues {
    public var companionPalette: CompanionPalette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
}

/// Sets the palette from the colour scheme in effect.
struct CompanionThemed: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        content.environment(\.companionPalette, CompanionPalette.forScheme(scheme))
    }
}

extension View {
    public func companionTheme() -> some View { modifier(CompanionThemed()) }

    /// A card: the palette's card colour, a hairline, the shared radius, a soft shadow in light mode. Cards are solid:
    /// they are read, so they never sit on glass (UX spec §2.1).
    func companionCard(_ p: CompanionPalette, padding: CGFloat = 14) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(p.card, in: RoundedRectangle(cornerRadius: RadiusTokens.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: RadiusTokens.card, style: .continuous).stroke(p.line, lineWidth: 0.5))
            .shadow(color: Color.black.opacity(p.hasShadow ? 0.05 : 0), radius: 10, y: 4)
            .contextMenuShape()
    }

    @ViewBuilder
    fileprivate func contextMenuShape() -> some View {
        #if os(iOS)
        self.contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: RadiusTokens.card, style: .continuous))
        #else
        self
        #endif
    }

    /// A chip inside a card: a tinted fill, never glass (UX spec §2.1). `strong` is the card's first choice.
    func cardChip(_ tint: Color, strong: Bool = false) -> some View {
        self
            .font(CompanionType.chip)
            .foregroundStyle(tint)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 13)
            .padding(.vertical, 7)
            .frame(minHeight: 36)
            .background(tint.opacity(strong ? 0.2 : 0.11), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    /// A quiet chip: the second surface with a hairline ("Open", the pencil).
    func quietChip(_ p: CompanionPalette) -> some View {
        self
            .font(CompanionType.chip)
            .foregroundStyle(p.text)
            .lineLimit(1)
            .padding(.horizontal, 13)
            .frame(minWidth: 36, minHeight: 36)
            .background(p.card2, in: Capsule())
            .overlay(Capsule().stroke(p.line, lineWidth: 1))
            .contentShape(Capsule())
    }
}

/// A row that becomes a column at the accessibility text sizes, so names and times never truncate to a letter.
struct AdaptiveRow<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var spacing: CGFloat = 8
    @ViewBuilder var content: Content

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .center, spacing: spacing))
        layout { content }
    }
}

/// A card that gives under the finger (UX spec §5: scale 0.98, smooth).
struct PressableCardStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.smooth(duration: 0.2), value: configuration.isPressed)
    }
}
