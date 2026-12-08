import SwiftUI

/// How often the working indicators redraw, and when they hold still (overnight audit, 7 December 2026). Agent rows and
/// the sidebar can show dots for hours while a session runs, so they redraw at 20 frames a second (the 1.2 s wave
/// still reads smoothly) and stop entirely while Counterphase is in the background: no wake-ups for an animation
/// nobody is looking at.
enum WorkingIndicatorPace {
    /// Seconds between frames of the dots.
    static let dotsInterval: TimeInterval = 1.0 / 20
    /// Seconds between frames of the thin bar (it moves across, so a little faster than the dots).
    static let barInterval: TimeInterval = 1.0 / 30
    /// True when the animation should pause: the app is not active (another app is in front).
    static func paused(_ state: ControlActiveState) -> Bool { state == .inactive }
}

/// "A model is working": three small dots that pulse in turn, used wherever the user waits on a model (a draft, a
/// summary, a run). Static in `ImageRenderer` snapshots and with Reduce Motion (the dots then sit at mid opacity).
public struct WorkingDots: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.controlActiveState) private var activeState
    var tint: Color?
    var size: CGFloat

    public init(tint: Color? = nil, size: CGFloat = 5) {
        self.tint = tint; self.size = size
    }

    public var body: some View {
        let colour = tint ?? p.voice
        Group {
            if staticRendering || reduceMotion {
                dots(colour) { _ in 0.55 }
            } else {
                TimelineView(.animation(minimumInterval: WorkingIndicatorPace.dotsInterval,
                                         paused: WorkingIndicatorPace.paused(activeState))) { context in
                    let t = context.date.timeIntervalSinceReferenceDate
                    dots(colour) { i in WorkingDots.opacity(at: t, index: i) }
                }
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Working")
    }

    private func dots(_ colour: Color, opacity: @escaping (Int) -> Double) -> some View {
        HStack(spacing: size * 0.7) {
            ForEach(0..<3, id: \.self) { i in
                Circle().fill(colour).frame(width: size, height: size).opacity(opacity(i))
            }
        }
    }

    /// One dot's opacity: a 1.2 s wave, each dot a third of a cycle behind the one before.
    static func opacity(at t: TimeInterval, index: Int) -> Double {
        let phase = (t / 1.2 - Double(index) / 3).truncatingRemainder(dividingBy: 1)
        let wave = 0.5 + 0.5 * cos(2 * .pi * (phase < 0 ? phase + 1 : phase))
        return 0.25 + 0.75 * wave
    }
}

/// A thin indeterminate bar along the top of a box that is being filled by a model (the reply composer, say).
public struct WorkingBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.controlActiveState) private var activeState
    var tint: Color?

    public init(tint: Color? = nil) { self.tint = tint }

    public var body: some View {
        let colour = tint ?? p.voice
        GeometryReader { geo in
            let w = geo.size.width
            let segment = max(40, w * 0.28)
            ZStack(alignment: .leading) {
                Capsule().fill(colour.opacity(0.15))
                if staticRendering || reduceMotion {
                    Capsule().fill(colour.opacity(0.6)).frame(width: segment)
                } else {
                    TimelineView(.animation(minimumInterval: WorkingIndicatorPace.barInterval,
                                             paused: WorkingIndicatorPace.paused(activeState))) { context in
                        let t = context.date.timeIntervalSinceReferenceDate
                        let x = (t / 1.4).truncatingRemainder(dividingBy: 1) * (w + segment) - segment
                        Capsule()
                            .fill(LinearGradient(colors: [colour.opacity(0), colour, colour.opacity(0)],
                                                 startPoint: .leading, endPoint: .trailing))
                            .frame(width: segment)
                            .offset(x: x)
                    }
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: 2)
        .accessibilityElement()
        .accessibilityLabel("Working")
    }
}
