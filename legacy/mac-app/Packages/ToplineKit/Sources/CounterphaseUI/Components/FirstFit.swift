// One row chosen in code in place of `ViewThatFits` (3 December 2026, final review P1). `ViewThatFits` builds and
// measures every candidate row again on each width change; a populated Brief spent 83% of a resize inside it. Here the
// candidates' widths are worked out from the pills' parts (text measured once and cached), a small layout picks the
// first that fits the width it is offered and reports that width (as `ViewThatFits` does), and only the chosen row is
// built. The choice is kept as an index that changes only when a different row fits, so a resize of a few points
// redraws nothing.

import AppKit
import SwiftUI

/// The pure choice: the first width that fits, else the last. Nil or infinite room is the ideal size: the first.
public enum FirstFit {
    public static func index(_ widths: [CGFloat], available: CGFloat?) -> Int {
        guard let available, available.isFinite else { return 0 }
        return widths.firstIndex { $0 <= available } ?? max(0, widths.count - 1)
    }
}

/// Reports the width of the candidate that fits the proposal and places its one subview at the leading edge.
struct FirstFitLayout: Layout {
    var widths: [CGFloat]

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let height = subviews.first?.sizeThatFits(.unspecified).height ?? 0
        guard !widths.isEmpty else { return CGSize(width: 0, height: height) }
        return CGSize(width: widths[FirstFit.index(widths, available: proposal.width)], height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for s in subviews { s.place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: .unspecified) }
    }
}

/// Draws `content(i)` for the candidate `i` whose width (`widths[i]`, best first) fits; only that one is built.
struct FirstFitRow<Content: View>: View {
    var widths: [CGFloat]
    @ViewBuilder var content: (Int) -> Content
    @State private var chosen = 0

    var body: some View {
        let widths = widths
        FirstFitLayout(widths: widths) { content(min(chosen, max(0, widths.count - 1))) }
            // The layout reports the chosen candidate's width, so the drawn width says which one it is (half a point
            // for pixel rounding). Only a different answer sets the state.
            .onGeometryChange(for: Int.self) { FirstFit.index(widths, available: $0.size.width + 0.5) } action: { chosen = $0 }
    }
}

/// Widths of pills worked out from their parts, so a row's candidates can be compared without building them. The
/// constants mirror `ActionPill`, `PillButton`, `KeyCap`, `PillSymbol` and `PillOverflowButton`; a test checks them
/// against the drawn views.
@MainActor enum PillMetrics {
    private struct Key: Hashable { var text: String; var size: CGFloat; var weight: CGFloat; var rounded: Bool }
    private static var cache: [Key: CGFloat] = [:]

    /// A single line of system text, rounded up to the whole point: exact on a 1× screen, at most half a point over
    /// on Retina, so a row is never chosen that would not fit.
    static func text(_ s: String, size: CGFloat, weight: NSFont.Weight = .medium, rounded: Bool = false) -> CGFloat {
        let key = Key(text: s, size: size, weight: weight.rawValue, rounded: rounded)
        if let hit = cache[key] { return hit }
        var font = NSFont.systemFont(ofSize: size, weight: weight)
        if rounded, let d = font.fontDescriptor.withDesign(.rounded) { font = NSFont(descriptor: d, size: size) ?? font }
        let w = NSAttributedString(string: s, attributes: [.font: font]).size().width.rounded(.up)
        if cache.count > 4_000 { cache.removeAll() }
        cache[key] = w
        return w
    }

    static func keyCap(_ key: String) -> CGFloat {
        max(16, text(key, size: 10 * APType.scale, weight: .medium, rounded: true) + 8)
    }

    static func title(_ s: String, compact: Bool) -> CGFloat {
        text(s, size: (compact ? 12 : 13) * APType.scale, weight: .medium)
    }

    /// `PillOverflowButton`: the `…` or wave-mark pill.
    static func overflow(compact: Bool) -> CGFloat { compact ? 22 + 6 : 26 + 8 }

    /// `ActionPill`.
    static func action(_ s: PillSpec, iconOnly: Bool, keys: Bool, compact: Bool) -> CGFloat {
        if iconOnly { return 14 + 2 * (compact ? 6 : 8) }
        var w = 2 * (compact ? 9 : 11) + title(s.title, compact: compact)
        if !compact, s.symbol != nil || s.icon != nil { w += 14 + 6 }
        if keys, !compact, let key = s.key { w += 6 + keyCap(key) }
        return w
    }

    /// `PillButton`.
    static func button(_ s: PillSpec, keys: Bool, compact: Bool) -> CGFloat {
        var w = 2 * (compact ? 9 : 11) + title(s.title, compact: compact)
        if !compact, s.symbol != nil || s.icon != nil { w += 14 + 6 }
        if keys, !compact, let key = s.key { w += 6 + keyCap(key) }
        return w
    }

    /// Parts laid side by side with `spacing` between them.
    static func row(_ parts: [CGFloat], spacing: CGFloat) -> CGFloat {
        parts.reduce(0, +) + spacing * CGFloat(max(0, parts.count - 1))
    }
}
