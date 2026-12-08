// The focus timer and the ambient sound, in the side panel (owner, 3 December 2026: "bonsai, pomodoro and white noise
// should be widgets/options in the right side panel and not on the brief … accessible from anywhere in the app").
// Until then they were widgets on the Brief. Which of them shows is the side panel's business (`ExtrasPreferences`);
// this record holds how the timer behaves, and the greeting's encouraging lines, which have always lived here.
//
// One record in the `setting` table, under its old key (`prefs.briefWidgets`) so nothing is lost: the Brief's old list
// of widgets is still read, and written back unchanged, only so the panel can show what you had on the Brief
// (`ExtrasPreferences.meeting`). Settings and the panel both write the record, so each lays only what it changed over
// what is stored.

import Foundation
import Observation

public struct FocusToolPreferences: Codable, Sendable, Hashable {
    /// The Brief widgets' key, kept so the timer's lengths and the greeting switch carry over.
    public static let key = "prefs.briefWidgets"
    public static let focusChoices = [15, 20, 25, 30, 45, 50, 60]
    public static let breakChoices = [3, 5, 10, 15, 20]

    /// What was on the Brief before the move ("pomodoro", "sound"): read for the side panel's first look, never shown.
    public var legacyShown: [String] = []
    public var focusMinutes = 25
    public var breakMinutes = 5
    /// A soft chime when a stretch ends (at the Mac's own volume; silent when the Mac is muted).
    public var chime = true
    /// Minutes left on the Dock icon while the timer runs.
    public var dockBadge = true
    /// Encouraging lines in the Brief's greeting now and then ("Keep building", "One thing at a time"). Settings → Brief.
    public var encouraging = true

    public init() {}

    enum CodingKeys: String, CodingKey {
        case legacyShown = "shown", focusMinutes, breakMinutes, chime, dockBadge, encouraging
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var seen: Set<String> = []
        legacyShown = ((try? c.decodeIfPresent([String].self, forKey: .legacyShown)) ?? []).filter { seen.insert($0).inserted }
        focusMinutes = Self.clamp((try? c.decodeIfPresent(Int.self, forKey: .focusMinutes)) ?? nil, 1...180, 25)
        breakMinutes = Self.clamp((try? c.decodeIfPresent(Int.self, forKey: .breakMinutes)) ?? nil, 1...60, 5)
        chime = ((try? c.decodeIfPresent(Bool.self, forKey: .chime)) ?? nil) ?? true
        dockBadge = ((try? c.decodeIfPresent(Bool.self, forKey: .dockBadge)) ?? nil) ?? true
        encouraging = ((try? c.decodeIfPresent(Bool.self, forKey: .encouraging)) ?? nil) ?? true
    }

    private static func clamp(_ v: Int?, _ range: ClosedRange<Int>, _ fallback: Int) -> Int {
        guard let v else { return fallback }
        return min(max(v, range.lowerBound), range.upperBound)
    }

    /// The Pomodoro was on the Brief before the move.
    public var hadTimer: Bool { legacyShown.contains("pomodoro") }
    /// The Sound widget was on the Brief before the move.
    public var hadSound: Bool { legacyShown.contains("sound") }

    /// `self` with the fields that differ between `old` and `new` laid over it: how Settings and the panel save
    /// without undoing each other's changes.
    public func merging(from old: FocusToolPreferences, to new: FocusToolPreferences) -> FocusToolPreferences {
        var out = self
        if old.focusMinutes != new.focusMinutes { out.focusMinutes = new.focusMinutes }
        if old.breakMinutes != new.breakMinutes { out.breakMinutes = new.breakMinutes }
        if old.chime != new.chime { out.chime = new.chime }
        if old.dockBadge != new.dockBadge { out.dockBadge = new.dockBadge }
        if old.encouraging != new.encouraging { out.encouraging = new.encouraging }
        return out
    }
}

/// The focus timer and the app's one ambient sound, for the side panel. Lives with the shell, so the timer keeps
/// running on any tab and with the panel closed.
@MainActor @Observable
public final class FocusToolsModel {
    public private(set) var preferences = FocusToolPreferences()
    public let pomodoro: PomodoroModel
    /// The app's ambient sound, shared with focus reading. The shell sets it.
    public var ambient: AmbientSession {
        didSet { pomodoro.sound = ambient }
    }
    /// Where the record is kept (set by the runtime); nil keeps changes in memory.
    @ObservationIgnored public var save: (@MainActor (FocusToolPreferences) -> Void)?
    /// Reads the stored record, so a change here is laid over it rather than over what this model last read.
    @ObservationIgnored public var stored: (@MainActor () -> FocusToolPreferences)?

    public init(preferences: FocusToolPreferences = FocusToolPreferences(), ambient: AmbientSession = AmbientSession(),
                pomodoro: PomodoroModel = PomodoroModel()) {
        self.preferences = preferences
        self.ambient = ambient
        self.pomodoro = pomodoro
        pomodoro.sound = ambient
        pomodoro.apply(preferences)
    }

    /// The stored record, at launch and after Settings saves.
    public func load(_ p: FocusToolPreferences) {
        if p != preferences { preferences = p }
        pomodoro.sound = ambient
        pomodoro.apply(p)
    }

    /// A change made in the panel (the timer's ⋯): kept, and written over the stored record.
    public func update(_ change: (inout FocusToolPreferences) -> Void) {
        var next = preferences
        change(&next)
        guard next != preferences else { return }
        let old = preferences
        preferences = next
        pomodoro.apply(next)
        save?((stored?() ?? old).merging(from: old, to: next))
    }

    /// The section was hidden: the timer stops without a sound, or the sound stops.
    public func sectionHidden(_ section: ExtrasSection) {
        switch section {
        case .focusTimer: pomodoro.stopQuietly()
        case .sound: ambient.stop()
        default: break
        }
    }
}
