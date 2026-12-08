// The ambient sky (UX spec §1.1, plan §5.2 rule 6): a 3 × 3 mesh behind the top 280 pt of each tab's root, fading into
// the background through a mask, never behind body text. Colours by the sun's phase (SolarPhase, from the time zone,
// no location), one bloom in the colour of the section that most needs you, gone when you are clear.
//
// It drifts over a 24-second loop at no more than 20 frames a second, and only while the app is active, the screen is at
// its top, Low Power Mode and Reduce Motion are off (CanvasConditions). Otherwise it is drawn once and left still.
// Reduce Transparency or Increase Contrast: no sky at all. A change of phase crossfades over 1.2 s.

import SwiftUI
import CounterphaseDesign
import CounterphaseMobileCore

struct AmbientCanvas: View {
    @Environment(\.companionPalette) private var p
    let phase: AmbientPhase
    let bloom: Color?
    let mode: CanvasMode

    var body: some View {
        Group {
            switch mode {
            case .flat:
                Color.clear
            case .still:
                mesh(at: 0)
            case .drifting:
                TimelineView(.animation(minimumInterval: 1 / AmbientTokens.maxFramesPerSecond)) { t in
                    mesh(at: t.date.timeIntervalSinceReferenceDate)
                }
            }
        }
        .frame(height: AmbientTokens.height)
        .frame(maxWidth: .infinity)
        .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.3),
                                     .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
        .animation(.easeInOut(duration: AmbientTokens.phaseCrossfade), value: phase)
        .animation(.easeInOut(duration: AmbientTokens.phaseCrossfade), value: bloom)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// The mesh at time `t` (seconds); 0 is the still frame.
    private func mesh(at t: Double) -> some View {
        let a = 2 * Double.pi * t / AmbientTokens.driftPeriod
        let dx = Float(sin(a)) * 0.07, dy = Float(cos(a)) * 0.05
        return MeshGradient(width: 3, height: 3, points: [
            [0, 0], [0.5 + dx, 0], [1, 0],
            [0, 0.5 + dy], [0.5 + dx, 0.5 - dy], [1, 0.5 - dy],
            [0, 1], [0.5 - dx, 1], [1, 1],
        ], colors: colors)
    }

    var colors: [Color] { Self.colors(phase: phase, palette: p, bloom: bloom) }

    static func colors(phase: AmbientPhase, palette p: CompanionPalette, bloom: Color?) -> [Color] {
        let ground = p.background
        let stops = AmbientTokens.stops(phase, dark: p == .dark).map { $0.map { Color(token: $0) } ?? ground }
        let (s0, s1, s2) = (stops[0], stops[1], stops[2])
        // The lower-leading point carries the bloom: whatever is there, mixed 14 % towards the section's colour.
        let lowerLeading = (bloom.map { s2.mix(with: $0, by: AmbientTokens.bloomStrength) } ?? s2)
        return [
            s0, s1, s2,
            lowerLeading, s0.mix(with: ground, by: 0.35), s1.mix(with: ground, by: 0.3),
            ground, ground, ground,
        ]
    }
}

/// The sky behind a tab's root, with every pause condition gathered from the environment.
struct AmbientBackground: ViewModifier {
    @Environment(\.companionPalette) private var p
    @Environment(\.companionFlatChrome) private var flat
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    let bloom: Color?
    let atTop: Bool
    let now: () -> Date
    let zone: TimeZone

    func body(content: Content) -> some View {
        content
            .background(alignment: .top) {
                ZStack(alignment: .top) {
                    p.background
                    TimelineView(.everyMinute) { t in
                        AmbientCanvas(phase: SolarPhase.phase(at: flat ? now() : t.date, in: zone), bloom: bloom, mode: conditions.mode)
                    }
                }
                .ignoresSafeArea()
            }
            .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)) { _ in
                lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
            }
    }

    var conditions: CanvasConditions {
        CanvasConditions(appActive: scenePhase == .active, atTop: atTop, lowPower: lowPower, reduceMotion: reduceMotion,
                         reduceTransparency: reduceTransparency, increaseContrast: contrast == .increased, snapshot: flat)
    }
}

extension View {
    /// The ambient sky behind this screen. `atTop`: whether the screen is scrolled to its top (the sky stops otherwise).
    func ambientBackground(bloom: Color?, atTop: Bool = true, now: @escaping () -> Date = { Date() },
                           zone: TimeZone = .current) -> some View {
        modifier(AmbientBackground(bloom: bloom, atTop: atTop, now: now, zone: zone))
    }
}
