// The bonsai's state on screen: which plant grows, its record, a drink in progress and the short line under it after
// one. Where it shows is the side panel's Bonsai section (Side/BonsaiSection.swift). The runtime gives it the store
// (Runtime/RuntimeBonsai.swift); alone, as in fixtures and tests, it keeps everything in memory.

import Foundation
import Observation

/// A drink in progress, for the picture.
public struct BonsaiPour: Sendable, Hashable {
    public var started: Date
    /// How droopy the tree was, so it lifts from there.
    public var droopBefore: Double
    /// True when this drink unlocked a new branch stage (for a short growth perk-up).
    public var grew: Bool = false

    /// 0…1 through the animation; nil once it is over.
    public func progress(at date: Date) -> Double? {
        let t = date.timeIntervalSince(started) / BonsaiMotion.pourSeconds
        return t >= 0 && t < 1 ? t : nil
    }
}

@MainActor @Observable
public final class BonsaiModel {
    public private(set) var preferences = BonsaiPreferences()
    public private(set) var garden = BonsaiGarden()
    public private(set) var pour: BonsaiPour?
    /// "A new branch", or "Watered" where nothing may move; cleared after a few seconds.
    public private(set) var note: String?

    @ObservationIgnored public var now: @MainActor () -> Date = { Date() }
    @ObservationIgnored public var calendar: Calendar = .current
    /// Set by the runtime: where the two records are kept.
    @ObservationIgnored public var saveGarden: (@MainActor (BonsaiGarden) -> Void)?
    @ObservationIgnored public var savePreferences: (@MainActor (BonsaiPreferences) -> Void)?
    /// Opens Settings → Appearance.
    @ObservationIgnored public var openSettings: (@MainActor () -> Void)?
    /// Whether the model tidies up after a drink by itself (tests switch it off).
    @ObservationIgnored public var tidies = true
    @ObservationIgnored private var tidying: Task<Void, Never>?
    /// The last picture worked out, kept until something it depends on changes: the breeze asks for it six times a
    /// second and it changes every ten minutes.
    @ObservationIgnored private var settledScene: (key: SceneKey, scene: BonsaiScene, help: String, value: String)?
    @ObservationIgnored private var events = BonsaiEvents.Lookup()

    private struct SceneKey: Hashable {
        var settled: Date
        var style: BonsaiStyle
        var tree: BonsaiTree
        var dark: Bool
        var sky: BonsaiSky?
        var zone: TimeZone
    }

    public init(preferences: BonsaiPreferences = BonsaiPreferences(offerAnswered: true), garden: BonsaiGarden = BonsaiGarden()) {
        self.preferences = preferences
        self.garden = garden
    }

    // MARK: Derived

    /// The plant to show: none while off.
    public var showing: BonsaiStyle? { preferences.growing.flatMap { garden[$0] == nil ? nil : $0 } }
    /// Its record.
    public var tree: BonsaiTree? { showing.flatMap { garden[$0] } }
    public var pouring: Bool { pour != nil }

    /// The hover text.
    public func help(at date: Date? = nil) -> String {
        guard let style = showing else { return "" }
        return settled(style, at: date ?? now(), dark: false, sky: nil, reuse: true).help
    }

    /// VoiceOver's value.
    public func value(at date: Date? = nil) -> String {
        guard let style = showing else { return "" }
        return settled(style, at: date ?? now(), dark: false, sky: nil, reuse: true).value
    }

    /// The picture of the tree at `date`. Outside a drink it is the picture for the ten minutes `date` falls in
    /// (`BonsaiMotion.settled`), so breeze ticks get the same scene and nothing is redrawn. `weather` is the Brief's
    /// reading: rain keeps the soil damp and snow lies on the pot. `air` is what is passing (nil: nothing).
    public func scene(at date: Date, dark: Bool, weather: BonsaiWeather? = nil, air: BonsaiAir? = nil) -> BonsaiScene {
        let style = preferences.style
        var scene = settled(style, at: date, dark: dark, sky: weather?.sky, reuse: false).scene
        if let pour, let p = pour.progress(at: date) {
            scene.pour = p
            scene.grew = pour.grew
            scene.droop = pour.droopBefore * (1 - BonsaiLight.smooth(0.25, 0.85, p))
            scene.wet *= BonsaiLight.smooth(0.3, 0.7, p)
        }
        scene.air = air
        return scene
    }

    /// What is in the air at `date` (BonsaiEvents), if anything: nearly always nothing.
    public func air(at date: Date, weather: BonsaiWeather?) -> BonsaiAir? {
        events.air(at: date, style: preferences.style, weather: weather, calendar: calendar)
    }

    private func settled(_ style: BonsaiStyle, at date: Date, dark: Bool, sky: BonsaiSky?, reuse: Bool) -> (scene: BonsaiScene, help: String, value: String) {
        let tree = garden[style] ?? BonsaiTree(planted: date)
        let moment = BonsaiMotion.settled(date)
        var key = SceneKey(settled: moment, style: style, tree: tree, dark: dark, sky: sky, zone: calendar.timeZone)
        if let last = settledScene {
            // The words do not depend on the palette or the sky: any picture of this tree at this time has them.
            if reuse { key.dark = last.key.dark; key.sky = last.key.sky }
            if last.key == key { return (last.scene, last.help, last.value) }
        }
        var wet = BonsaiCare.wet(tree, now: moment)
        if sky == .rain || sky == .drizzle { wet = max(wet, 0.6) }      // rained on
        let scene = BonsaiScene(style: style, growth: BonsaiCare.growth(tree), droop: BonsaiCare.droop(tree, now: moment, calendar: calendar),
                                light: .at(moment, calendar: calendar), year: BonsaiYear.phase(moment, calendar: calendar), dark: dark, sky: sky, wet: wet)
        // The words are for the same ten minutes, but never from before the last drink.
        let at = max(moment, tree.lastWatered ?? moment)
        let made = (key: key, scene: scene, help: BonsaiText.help(style, tree: tree, now: at, calendar: calendar),
                    value: BonsaiText.value(tree, now: at, calendar: calendar))
        settledScene = made
        return (made.scene, made.help, made.value)
    }

    // MARK: From the store

    /// The saved records (at launch, and when Settings changes). The chosen plant is potted if it is not yet; a change
    /// of plant made in Settings keeps your care, as it does from the tree's menu.
    public func load(preferences: BonsaiPreferences, garden: BonsaiGarden) {
        let before = self.preferences
        self.preferences = preferences
        self.garden = garden
        var changed = false
        if before.enabled, preferences.enabled, before.style != preferences.style {
            changed = self.garden.carry(from: before.style, to: preferences.style)
        }
        plantChosen(changed: changed)
    }

    private func plantChosen(changed: Bool = false) {
        guard preferences.enabled else { return }
        let planted = garden.plant(preferences.style, at: now())
        if planted || changed { saveGarden?(garden) }
    }

    private func change(_ edit: (inout BonsaiPreferences) -> Void) {
        var p = preferences
        edit(&p)
        guard p != preferences else { return }
        let before = preferences
        preferences = p
        savePreferences?(p)
        let carried = before.enabled && p.enabled && before.style != p.style && garden.carry(from: before.style, to: p.style)
        plantChosen(changed: carried)
    }

    // MARK: Actions

    /// A click on the tree. `animated` says whether the picture will show it (false with Reduce Motion): then a word
    /// stands in.
    @discardableResult
    public func water(animated: Bool = true) -> BonsaiWatering? {
        guard let style = showing, var tree = garden[style] else { return nil }
        let date = now()
        let result = BonsaiCare.water(&tree, now: date, calendar: calendar)
        garden[style] = tree
        saveGarden?(garden)
        pour = animated ? BonsaiPour(started: date, droopBefore: result.droopBefore, grew: result.grew) : nil
        note = BonsaiText.note(result, animated: animated)
        tidy(pour: animated, note: note != nil)
        return result
    }

    /// The picture is done with a drink (also called by the timer below).
    public func finishPour() { pour = nil }
    public func clearNote() { note = nil }

    private func tidy(pour: Bool, note: Bool, hold: Double = 3.2) {
        tidying?.cancel()
        guard tidies, pour || note else { return }
        tidying = Task { [weak self] in
            if pour {
                try? await Task.sleep(for: .seconds(BonsaiMotion.pourSeconds))
                if Task.isCancelled { return }
                self?.finishPour()
            }
            if note {
                try? await Task.sleep(for: .seconds(hold))
                if Task.isCancelled { return }
                self?.clearNote()
            }
        }
    }

    /// A plant picked in the section's empty state (or Settings): it is potted, and says how to look after it.
    public func accept(_ style: BonsaiStyle) {
        change { $0.enabled = true; $0.style = style; $0.offerAnswered = true }
        note = BonsaiText.welcome
        tidy(pour: false, note: true, hold: 8)
    }

    /// Another of the three plants, from the tree's menu. Your care goes with you (`BonsaiGarden.carry`).
    public func choose(_ style: BonsaiStyle) {
        change { $0.style = style }
    }
}

/// What the side panel's Bonsai section shows.
public enum BonsaiSectionState: Sendable, Hashable {
    /// The section is switched off.
    case hidden
    /// On, with no tree yet: the plant picker.
    case notPlanted
    /// A tree grows.
    case growing(BonsaiStyle)

    @MainActor public init(shown: Bool, model: BonsaiModel) {
        if !shown { self = .hidden } else if let style = model.showing { self = .growing(style) } else { self = .notPlanted }
    }
}
