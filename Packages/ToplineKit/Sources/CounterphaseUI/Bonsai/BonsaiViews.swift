// The bonsai's views: the tree with its line of text, and the three plants to pick from. They sit in the side panel's
// Bonsai section (Side/BonsaiSection.swift); until 3 December 2026 the tree stood beside the Brief.
//
// Cost: the tree is drawn when its picture changes (the light every ten minutes, a drink, growth), not for the breeze.
// The breeze is six ticks a second that lean the finished picture by a transform, and they run only while this window
// is the active one, the app is on screen, Low Power Mode is off and Reduce Motion is off. Once in a few minutes
// something small passes in the air for a few seconds (BonsaiEvents); only then is there a third layer, redrawn twenty
// times a second, and it is gone again after. While it rains, snows or blows, a weather layer (falling rain or snow,
// wind wisps) ticks at twenty-four a second; at night three stars twinkle on the breeze's ticks (BonsaiAtmosphere).
// Held still, that layer is one frame with no timer. Otherwise everything holds still. A folded or hidden section, or a closed
// panel, means this view is not in the window at all. See `BonsaiMotion` and BonsaiArt's note.

import SwiftUI
import AppKit

/// The view's timeline: `BonsaiTicks`.
struct BonsaiSchedule: TimelineSchedule {
    var conditions: BonsaiConditions
    var pouring: Bool
    var style: BonsaiStyle
    var weather: BonsaiWeather?
    var calendar: Calendar

    func entries(from start: Date, mode: TimelineScheduleMode) -> BonsaiTicks {
        var c = conditions
        if mode == .lowFrequency { c.visible = false }      // the system asks for fewer updates: hold still
        return BonsaiTicks(from: start, conditions: c, pouring: pouring, style: style, weather: weather, calendar: calendar)
    }
}

/// The tree itself, with the line of text under it.
struct BonsaiTreeView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.appearsActive) private var appearsActive
    var model: BonsaiModel
    var style: BonsaiStyle
    var weather: BonsaiWeather?
    var tile: CGSize
    /// Hides the section, for VoiceOver's actions.
    var hide: (() -> Void)?
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    @State private var appVisible = true
    @State private var windowVisible = true
    @State private var onScreen = false

    var conditions: BonsaiConditions {
        BonsaiConditions(reduceMotion: reduceMotion, lowPower: lowPower, windowActive: appearsActive,
                         visible: onScreen && appVisible && windowVisible, staticRendering: staticRendering)
    }

    var body: some View {
        let c = conditions
        VStack(spacing: 0) {
            Group {
                if staticRendering {
                    pictures(at: model.now(), conditions: c)
                } else {
                    TimelineView(BonsaiSchedule(conditions: c, pouring: model.pouring, style: style, weather: weather, calendar: model.calendar)) { timeline in
                        pictures(at: timeline.date, conditions: c)
                    }
                }
            }
            .frame(width: tile.width, height: tile.height)
            Text(model.note ?? " ")
                .font(.system(size: 11)).foregroundStyle(p.faint)
                .lineLimit(1)
                .frame(height: BonsaiLayout.noteHeight)
                .accessibilityHidden(model.note == nil)
        }
        .background(BonsaiWindowVisibilityProbe { windowVisible = $0 })
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeOcclusionStateNotification)) { _ in
            appVisible = NSApp?.occlusionState.contains(.visible) ?? true
        }
        .onAppear {
            onScreen = true
            appVisible = NSApp?.occlusionState.contains(.visible) ?? true
        }
        .onDisappear { onScreen = false }
    }

    private func pictures(at date: Date, conditions c: BonsaiConditions) -> some View {
        let sways = BonsaiMotion.sways(c)
        // The same scene from one breeze tick to the next, so the ground and the tree are not drawn again.
        let scene = model.scene(at: date, dark: p.isDark, weather: weather)
        let air = sways ? model.air(at: date, weather: weather) : nil
        var above = scene
        above.air = air
        let time: Double? = sways ? date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 86_400) : nil
        let transform = BonsaiMotion.treeTransform(style, time: time, droop: scene.droop, night: 1 - scene.light.day,
                                                   wind: weather?.wind ?? 0, gust: air?.gust ?? 0, tile: tile)
        // The weather part: rain, snow, wisps and a twinkle, on its own copy so the still parts are not drawn again.
        var weatherScene = scene
        weatherScene.wind = weather?.wind ?? 0
        weatherScene.ambient = time
        return ZStack {
            BonsaiPicture(scene: scene, part: .sky).equatable()
            BonsaiPicture(scene: scene, part: .ground).equatable()
            if BonsaiArt.hasWeather(weatherScene) {
                BonsaiPicture(scene: weatherScene, part: .weather).equatable()
            }
            BonsaiPicture(scene: scene, part: .tree).equatable()
                // The breeze + subtle leaf breathing: anchored at the soil line, zero Canvas redraws.
                .transformEffect(transform)
            if BonsaiArt.hasAir(above) {
                BonsaiPicture(scene: above, part: .air).equatable()
            }
        }
        .apHelp(model.help(at: date))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(BonsaiText.label(style))
        .accessibilityValue(model.value(at: date))
        .accessibilityHint("Waters it")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { model.water(animated: BonsaiMotion.pours(c)) }
        .accessibilityAction(named: "Hide the bonsai") { hide?() }
    }
}

/// Observes the hosting `NSWindow`'s visibility (occlusion + miniaturisation) so the bonsai never animates in a
/// hidden, occluded or minimised window.
private struct BonsaiWindowVisibilityProbe: NSViewRepresentable {
    var onChange: (Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onChange: onChange) }

    func makeNSView(context: Context) -> ProbeView {
        let v = ProbeView()
        v.onWindow = { [weak coord = context.coordinator] w in coord?.attach(w) }
        return v
    }

    func updateNSView(_ nsView: ProbeView, context: Context) {
        context.coordinator.onChange = onChange
    }

    static func dismantleNSView(_ nsView: ProbeView, coordinator: Coordinator) {
        coordinator.detach()
    }

    final class ProbeView: NSView {
        var onWindow: ((NSWindow?) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            onWindow?(window)
        }
    }

    @MainActor final class Coordinator {
        var onChange: (Bool) -> Void
        private weak var window: NSWindow?
        nonisolated(unsafe) private var tokens: [NSObjectProtocol] = []

        init(onChange: @escaping (Bool) -> Void) { self.onChange = onChange }

        func detach() {
            let nc = NotificationCenter.default
            for t in tokens { nc.removeObserver(t) }
            tokens = []
            window = nil
        }

        func attach(_ w: NSWindow?) {
            guard w !== window else { return }
            detach()
            window = w
            guard let w else { onChange(false); return }
            let report: @MainActor () -> Void = { [weak self, weak w] in
                guard let self, let w else { return }
                self.onChange(w.isVisible && !w.isMiniaturized && w.occlusionState.contains(.visible))
            }
            let nc = NotificationCenter.default
            for name in [NSWindow.didChangeOcclusionStateNotification,
                         NSWindow.didMiniaturizeNotification,
                         NSWindow.didDeminiaturizeNotification,
                         NSWindow.willCloseNotification] {
                tokens.append(nc.addObserver(forName: name, object: w, queue: .main) { _ in
                    Task { @MainActor in report() }
                })
            }
            report()
        }

        deinit {
            let nc = NotificationCenter.default
            for t in tokens { nc.removeObserver(t) }
        }
    }
}

/// The three plants to pick from, side by side, with the name of the one under the pointer.
struct BonsaiPicker: View {
    @Environment(\.apPalette) private var p
    var model: BonsaiModel
    @State private var over: BonsaiStyle?

    var body: some View {
        let date = model.now()
        VStack(spacing: 4) {
            HStack(spacing: BonsaiLayout.pickSpacing) {
                ForEach(BonsaiStyle.allCases) { style in
                    Button { model.accept(style) } label: {
                        BonsaiPicture(scene: BonsaiScene(style: style, growth: 3, light: .at(date, calendar: model.calendar),
                                                         year: BonsaiYear.phase(date, calendar: model.calendar), dark: p.isDark))
                            .frame(width: BonsaiLayout.pick.width, height: BonsaiLayout.pick.height)
                            .opacity(over == style ? 1 : over == nil ? 0.85 : 0.7)
                            .scaleEffect(over == style ? 1.06 : 1, anchor: .bottom)
                            .animation(.easeOut(duration: 0.15), value: over)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .pointerStyle(.link)
                    .onHover { inside in
                        if inside { over = style } else if over == style { over = nil }
                    }
                    .apHelp(BonsaiText.pick(style))
                    .accessibilityLabel("Grow the \(style.name)")
                    .accessibilityHint(style.blurb)
                }
            }
            Text(over.map { "\($0.title) · \($0.blurb)" } ?? BonsaiText.pickHint)
                .font(.system(size: 11)).foregroundStyle(over == nil ? p.faint : p.dim)
                .lineLimit(1)
                .accessibilityHidden(true)
        }
    }
}
