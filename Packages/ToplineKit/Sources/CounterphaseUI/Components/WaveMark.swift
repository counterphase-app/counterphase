// The Counterphase mark from tools/nc/ui/icon.svg: six sound-wave bars, cut by a gap and crossed by a slash.
// Drawn on the SVG's 32 × 32 grid and scaled, so it stays crisp at 14 pt in the menu and 26 pt in the footer.

import SwiftUI

public struct WaveMark: View {
    var bars: Color
    var slash: Color
    var cut: Bool

    /// - Parameter cut: true cuts the bars around the slash as the app icon does; false is the plain
    ///   in-text mark (`WAVE` in app.js), used inside the voice callout.
    public init(bars: Color, slash: Color, cut: Bool = true) {
        self.bars = bars; self.slash = slash; self.cut = cut
    }

    static let barSegments: [(x: CGFloat, top: CGFloat, bottom: CGFloat)] = [
        (3, 13, 19), (8, 9, 23), (13, 5, 27), (19, 5, 27), (24, 9, 23), (29, 13, 19),
    ]

    public var body: some View {
        Canvas { context, size in
            let s = min(size.width, size.height) / 32
            context.translateBy(x: (size.width - 32 * s) / 2, y: (size.height - 32 * s) / 2)
            context.scaleBy(x: s, y: s)
            var barPath = Path()
            for b in Self.barSegments {
                barPath.move(to: CGPoint(x: b.x, y: b.top))
                barPath.addLine(to: CGPoint(x: b.x, y: b.bottom))
            }
            context.drawLayer { layer in
                layer.stroke(barPath, with: .color(bars), style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
                if cut {
                    var gap = Path()
                    gap.move(to: CGPoint(x: 21, y: 2))
                    gap.addLine(to: CGPoint(x: 11, y: 30))
                    layer.blendMode = .destinationOut
                    layer.stroke(gap, with: .color(.black), style: StrokeStyle(lineWidth: 7))
                }
            }
            var line = Path()
            line.move(to: CGPoint(x: 20.6, y: 3))
            line.addLine(to: CGPoint(x: 11.4, y: 29))
            context.stroke(line, with: .color(slash), style: StrokeStyle(lineWidth: cut ? 2 : 2.2, lineCap: .round))
        }
        .accessibilityHidden(true)
    }
}

/// Small crisp `BETA` pill shown next to the Counterphase wordmark.
public struct BetaBadge: View {
    @Environment(\.apPalette) private var p
    public init() {}

    public var body: some View {
        Text("BETA")
            .font(.system(size: 8.5, weight: .bold))
            .tracking(0.6)
            .foregroundStyle(p.voice)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(Capsule().fill(p.voice.opacity(p.isDark ? 0.18 : 0.11)))
            .overlay(Capsule().strokeBorder(p.voice.opacity(p.isDark ? 0.38 : 0.28), lineWidth: 0.75))
            .lineLimit(1)
            .fixedSize()
            .help("Counterphase Beta")
    }
}
