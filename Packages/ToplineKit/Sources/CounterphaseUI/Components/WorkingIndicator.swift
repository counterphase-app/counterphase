import SwiftUI
import CounterphaseCore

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

// MARK: - The working phrase (9 December 2026)

/// Where the assistant model runs, for the working phrase and its hover. Set by the runtime from the "Summaries and
/// drafts" route each time the model chip is (Runtime/RuntimeR2D.swift); nil shows no phrase (fixtures, AI off).
@MainActor public enum WorkingPhraseSource {
    public struct Info: Equatable, Sendable {
        /// On this Mac or hosted.
        public var local: Bool
        /// The route is the built-in model, whose weights may be out of memory (`cold`).
        public var builtIn: Bool
        /// The plain fact for the hover: "Running locally on your Mac", "Using OpenAI · gpt-5-mini".
        public var detail: String

        public init(local: Bool, builtIn: Bool = false, detail: String) {
            self.local = local; self.builtIn = builtIn; self.detail = detail
        }
    }

    public static var current: Info?
    /// Whether the built-in model's weights are in memory (CounterphaseModels' `BuiltInModel.isLoaded`).
    public static var isWarm: (@Sendable () async -> Bool)?
    /// Calls this session, for the seed: two waits in a row start on different words.
    static var calls = 0

    static func nextSeed(now: Date = Date()) -> Int {
        calls += 1
        let day = Calendar(identifier: .gregorian).ordinality(of: .day, in: .year, for: now) ?? 0
        return ModelWorkingPhrase.seed(dayOfYear: day, call: calls)
    }

    /// The place for a wait starting now.
    static func place(_ info: Info) async -> ModelWorkingPhrase.Place {
        guard info.local else { return .cloud }
        guard info.builtIn, let isWarm else { return .local(cold: false) }
        return .local(cold: !(await isWarm()))
    }
}

/// A quiet line beside the working dots while the reader waits on a model they asked for: "Putting the kettle on" on
/// this Mac, "Waiting for it to pick up" for a hosted one (CounterphaseCore/ModelWorkingPhrase.swift). Nothing shows
/// for the first 400 ms, so a fast answer never flashes a phrase; then one phrase, the next at 5 s, then one every
/// 6 s, settling on the pool's last word after about 23 s. One `.task` sleeps between changes and goes with the view:
/// no timers when nothing is running. Reduce Motion keeps the first phrase. The hover names the model plainly;
/// VoiceOver keeps reading the dots' "Working". Off in Settings → AI & Usage ("Playful waiting notes").
public struct WorkingPhraseLine: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(ModelWorkingPhrase.defaultsKey) private var enabled = ModelWorkingPhrase.defaultOn
    /// Written before the phrase ("· "), where it follows a plain verb.
    var leading: String
    @State private var shown: String?
    @State private var detail = ""

    public init(leading: String = "") { self.leading = leading }

    public var body: some View {
        Group {
            if let shown {
                Text(leading + shown)
                    .font(.system(size: 11.5))
                    .foregroundStyle(p.faint)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .help(detail)
                    .accessibilityHidden(true)
                    .id(shown)
                    .transition(reduceMotion ? .identity : .opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: shown)
        .task(id: enabled && !staticRendering) { await run() }
    }

    private func run() async {
        shown = nil
        guard enabled, !staticRendering, let info = WorkingPhraseSource.current else { return }
        let clock = ContinuousClock()
        let start = clock.now
        let seed = WorkingPhraseSource.nextSeed()
        let reduce = reduceMotion
        detail = info.detail
        var place: ModelWorkingPhrase.Place?
        while !Task.isCancelled {
            guard let wake = ModelWorkingPhrase.wake(after: start.duration(to: clock.now), reduceMotion: reduce) else { return }
            do { try await clock.sleep(until: start.advanced(by: wake)) } catch { return }
            if place == nil { place = await WorkingPhraseSource.place(info) }
            guard !Task.isCancelled, let place else { return }
            shown = ModelWorkingPhrase.shown(at: start.duration(to: clock.now), place: place, seed: seed, reduceMotion: reduce)
        }
    }
}
