// Every piece of custom Liquid Glass in the phone app lives in this file (plan §5.2 rule 2; a test fails if glass
// appears anywhere else in the module). The system already gives glass to the tab bar, the search orb, the bottom
// accessory, navigation bar items, toolbars, menus and partial sheets: nothing here goes on top of those.
//
// The rules: one layer of glass, never glass on glass, never glass under long text or in scrolling content, and one
// tinted prominent action a screen. With `companionFlatChrome` (snapshots) or off iOS, glass becomes a flat `card2` fill
// with a hairline, so renders are deterministic. Reduce Transparency and Increase Contrast are the system's job.

import SwiftUI
import CounterphaseMobileCore

// MARK: - The one modifier

extension View {
    /// Glass in `shape`, tinted and interactive only when asked. The single place `glassEffect` is called.
    @ViewBuilder
    func companionGlass<S: Shape>(in shape: S, tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(CompanionGlassModifier(shape: shape, tint: tint, interactive: interactive))
    }
}

struct CompanionGlassModifier<S: Shape>: ViewModifier {
    @Environment(\.companionPalette) private var p
    @Environment(\.companionFlatChrome) private var flat
    let shape: S
    let tint: Color?
    let interactive: Bool

    func body(content: Content) -> some View {
        #if os(iOS)
        if flat {
            flatBody(content)
        } else {
            content.glassEffect(glass, in: shape)
        }
        #else
        flatBody(content)
        #endif
    }

    #if os(iOS)
    private var glass: Glass {
        var g = Glass.regular
        if let tint { g = g.tint(tint.opacity(0.35)) }
        if interactive { g = g.interactive() }
        return g
    }
    #endif

    private func flatBody(_ content: Content) -> some View {
        content
            .background((tint.map { $0.opacity(0.16) } ?? p.card2), in: shape)
            .background(p.card2, in: shape)
            .overlay(shape.stroke(p.line, lineWidth: 0.5))
    }
}

/// Merges neighbouring glass shapes into one surface (one container a region of the screen, rule 4).
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 12
    @ViewBuilder var content: Content

    var body: some View {
        #if os(iOS)
        GlassEffectContainer(spacing: spacing) { content }
        #else
        content
        #endif
    }
}

// MARK: - Buttons

extension View {
    /// The screen's one main action: tinted prominent glass (UX spec §2.1 rule 3).
    @ViewBuilder
    func prominentGlassButton(_ tint: Color) -> some View {
        #if os(iOS)
        self.buttonStyle(.glassProminent).tint(tint)
        #else
        self.buttonStyle(.borderedProminent).tint(tint)
        #endif
    }

    /// Any other floating action.
    @ViewBuilder
    func glassButton() -> some View {
        #if os(iOS)
        self.buttonStyle(.glass)
        #else
        self.buttonStyle(.bordered)
        #endif
    }
}

// MARK: - Sync pill

/// "Synced 08:02", "Demo", "Waiting for your Mac", or amber "From 06:10 · Mac asleep?" when the Brief is over two hours
/// old. It sits in the navigation bar, which already gives it glass, so it adds none of its own (rule 1). Tapping it shows
/// the connection's status line.
struct SyncPill: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: {
            HStack(spacing: 6) {
                if model.syncIsStale {
                    Circle().fill(p.mail).frame(width: 7, height: 7)
                } else {
                    Image(systemName: model.mode == .demo ? "sparkles" : "arrow.triangle.2.circlepath")
                        .font(CompanionType.tiny)
                        .foregroundStyle(model.mode == .demo ? p.voice : p.today)
                }
                Text(model.syncLine)
                    .font(CompanionType.numerals)
                    .foregroundStyle(p.text)
                    .contentTransition(.numericText())
            }
            .padding(.horizontal, 4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(model.syncLine)
        .accessibilityHint("Shows the connection to your Mac")
        .popover(isPresented: $showing) {
            VStack(alignment: .leading, spacing: 10) {
                Text(model.syncLine).font(CompanionType.section).foregroundStyle(p.ink)
                Text(model.connectionLine).font(CompanionType.voice).foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
                if model.mode == .demo {
                    Button("Leave the demo") { showing = false; model.endDemo() }
                        .font(CompanionType.button).foregroundStyle(p.voice)
                }
            }
            .padding(18)
            .frame(width: 300, alignment: .leading)
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - Undo capsule

/// "Added to Calendar · Undo" for five seconds, with a ring that empties to the deadline (UX spec §3.1). Floats over the
/// content, so it is glass; it holds one line only.
struct UndoCapsule: View {
    @Environment(\.companionPalette) private var p
    let window: UndoWindow
    let undo: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(window.label)
                .font(CompanionType.name)
                .foregroundStyle(p.ink)
                .lineLimit(1)
            Button(action: undo) {
                HStack(spacing: 6) {
                    TimelineView(.animation(minimumInterval: 1.0 / 20)) { t in
                        Circle()
                            .trim(from: 0, to: window.remaining(at: t.date))
                            .stroke(p.voice, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                            .frame(width: 14, height: 14)
                    }
                    Text("Undo").font(CompanionType.button).foregroundStyle(p.voice)
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(p.voice.opacity(0.12), in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Undo")
        }
        .padding(.leading, 16)
        .padding(.trailing, 6)
        .frame(minHeight: 46)
        .companionGlass(in: Capsule(), interactive: true)
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Outcome capsule

/// What Return will do in the orb's field ("Add event · Fri 13:00"), tinted by outcome. Tapping cycles the guess.
struct OutcomeCapsule: View {
    @Environment(\.companionPalette) private var p
    let title: String
    let symbol: String
    let tint: Color
    let enabled: Bool
    let cycle: () -> Void

    var body: some View {
        Button(action: cycle) {
            HStack(spacing: 8) {
                Image(systemName: symbol).font(CompanionType.button)
                Text(title).font(CompanionType.button).lineLimit(1)
                Image(systemName: "arrow.left.arrow.right").font(CompanionType.tiny).opacity(0.6)
            }
            .foregroundStyle(enabled ? tint : p.dim)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .companionGlass(in: Capsule(), tint: enabled ? tint : nil, interactive: true)
        .accessibilityHint("Changes what Return does")
    }
}

// MARK: - Glass bar

/// A floating bar at the bottom of a screen (`safeAreaBar(edge: .bottom)`), its controls merged into one glass surface.
struct GlassBar<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        GlassGroup(spacing: 10) {
            HStack(spacing: 10) { content }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }
}
