// Liquid Glass, used with restraint. Glass is for controls and chrome that float above content (the reader's bar
// controls and close button, the floating Highlight pill, the Brief's time chips, the side panel's edge tab); content
// itself (mail cards, the reading column, settings cards) stays a solid card. The sidebars show the system sidebar
// material under a wash of the theme's ground, so Light, Graphite, Black and Mocha keep their colour.
//
// Glass is drawn only on macOS 26 and later, never in `ImageRenderer` (`apStaticRendering`), and never with Reduce
// Transparency on. Everywhere else the solid look it replaces is drawn instead, so older systems are unchanged.

import SwiftUI
#if os(macOS)
import AppKit
#endif

/// When glass is drawn.
public enum APGlass {
    /// Whether this system has Liquid Glass at all.
    public static var available: Bool {
        if #available(macOS 26, iOS 26, *) { return true }
        return false
    }

    /// Glass needs the system (macOS 26), a live window (`ImageRenderer` cannot draw it) and transparency.
    public static func enabled(staticRendering: Bool, reduceTransparency: Bool) -> Bool {
        available && !staticRendering && !reduceTransparency
    }

    /// The tint for a primary glass control: the section colour, eased so ink text on it keeps AA contrast.
    static func tint(_ color: Color, _ p: APPalette) -> Color { color.opacity(p.isDark ? 0.30 : 0.24) }
}

private struct GlassDisabledKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// Turns glass off below this point (a control already sitting on glass must not stack another layer).
    var apGlassDisabled: Bool {
        get { self[GlassDisabledKey.self] }
        set { self[GlassDisabledKey.self] = newValue }
    }
}

/// Reads whether glass is on here: the system, static rendering, Reduce Transparency and `apGlassDisabled`.
struct GlassReader<Content: View>: View {
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.apGlassDisabled) private var disabled
    @ViewBuilder var content: (Bool) -> Content

    var body: some View {
        content(!disabled && APGlass.enabled(staticRendering: staticRendering, reduceTransparency: reduceTransparency))
    }
}

/// A floating control's surface: glass when it can be, else the solid fill, hairline and light-mode shadow it had.
struct APGlassSurface<S: InsettableShape>: ViewModifier {
    @Environment(\.apPalette) private var p
    var shape: S
    /// A section colour for a primary control; nil for plain glass.
    var tint: Color?
    var interactive: Bool
    /// The solid look: fill, hairline and whether it casts the light-mode shadow.
    var fill: Color?
    var stroke: Color?
    var shadow: Bool

    func body(content: Content) -> some View {
        GlassReader { on in
            if on, #available(macOS 26, iOS 26, *) {
                // A faint wash of the section colour on the glass carries the colour cue; `Glass.tint` at an alpha
                // low enough for ink text to stay AA barely shows.
                content
                    .background(shape.fill(tint.map { APGlass.tint($0, p) } ?? .clear))
                    .glassEffect(glass, in: shape)
            } else {
                content
                    .background(shape.fill(fill ?? p.card))
                    .overlay(shape.strokeBorder(stroke ?? p.line, lineWidth: 1))
                    .apShadow(shadow ? p : p.withoutShadow)
            }
        }
    }

    @available(macOS 26, iOS 26, *)
    private var glass: Glass {
        interactive ? Glass.regular.interactive() : Glass.regular
    }
}

/// Groups neighbouring glass controls so they blend and morph together; a plain stack where glass is off.
struct APGlassGroup<Content: View>: View {
    var spacing: CGFloat
    @ViewBuilder var content: Content

    init(spacing: CGFloat = 8, @ViewBuilder content: () -> Content) {
        self.spacing = spacing; self.content = content()
    }

    var body: some View {
        GlassReader { on in
            if on, #available(macOS 26, iOS 26, *) {
                GlassEffectContainer(spacing: spacing) { content }
            } else {
                content
            }
        }
    }
}

extension View {
    /// A floating control's surface: Liquid Glass on macOS 26, otherwise the solid fill and hairline it replaces.
    /// - Parameters:
    ///   - tint: a section colour, for a primary action only.
    ///   - fill: the solid fallback fill (default the card colour); `stroke` its hairline (default the line colour).
    func apGlass<S: InsettableShape>(in shape: S, tint: Color? = nil, interactive: Bool = false,
                                     fill: Color? = nil, stroke: Color? = nil, shadow: Bool = false) -> some View {
        modifier(APGlassSurface(shape: shape, tint: tint, interactive: interactive, fill: fill, stroke: stroke, shadow: shadow))
    }

    /// A sidebar's ground: the system sidebar material under a wash of the theme's colour on macOS 26, else `solid`.
    func apSidebarBackground(_ solid: Color) -> some View {
        modifier(SidebarBackground(solid: solid))
    }
}

extension APPalette {
    /// The same palette with the light-mode card shadow off, for fallbacks that never had one.
    var withoutShadow: APPalette {
        var p = self
        p.hasShadow = false
        return p
    }
}

/// The sidebar ground. The wash keeps each theme's hue (Mocha's blue-grey, Graphite's grey) while the system material
/// lets a little of the desktop through, as native sidebars do; the wash is strong enough that dim text keeps AA.
struct SidebarBackground: ViewModifier {
    @Environment(\.apPalette) private var p
    var solid: Color

    func body(content: Content) -> some View {
        GlassReader { on in
            #if os(macOS)
            if on {
                content.background {
                    ZStack {
                        SidebarMaterial()
                        solid.opacity(APGlass.sidebarWash(p))
                    }
                    .ignoresSafeArea()
                }
            } else {
                content.background(solid)
            }
            #else
            content.background(solid)
            #endif
        }
    }
}

extension APGlass {
    /// How much of the theme's ground covers the sidebar material.
    static func sidebarWash(_ p: APPalette) -> Double { p.isDark ? 0.62 : 0.55 }
}

#if os(macOS)
/// The system sidebar material, blending with what is behind the window.
struct SidebarMaterial: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = .sidebar
        v.blendingMode = .behindWindow
        v.state = .followsWindowActiveState
        return v
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}
#endif

/// Text on a filled colour: white or the dark ink, whichever has more contrast (WCAG relative luminance).
enum APContrast {
    static let darkInk = Color(hex: 0x10141A)

    static func label(on fill: Color, in environment: EnvironmentValues) -> Color {
        let r = fill.resolve(in: environment)
        return prefersDarkText(red: Double(r.linearRed), green: Double(r.linearGreen), blue: Double(r.linearBlue)) ? darkInk : .white
    }

    /// Linear sRGB components in, whether near-black text beats white on that colour.
    static func prefersDarkText(red: Double, green: Double, blue: Double) -> Bool {
        let l = 0.2126 * red + 0.7152 * green + 0.0722 * blue
        let dark = 0.0069    // relative luminance of #10141A
        return (l + 0.05) / (dark + 0.05) > 1.05 / (l + 0.05)
    }
}
