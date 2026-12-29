// The side panel's focus timer and sound (Side/FocusTools.swift; widgets on the Brief until 3 December 2026): the
// Pomodoro timer on dates, the one shared ambient sound (with focus reading), the record Settings and the panel share,
// the Brief without widgets but with the "+" beside Today, and the greeting's encouraging lines.
// No window is opened and no audio plays: the sound goes to recording or silent players.

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// Records what the engine was asked to do; makes no sound.
@MainActor final class RecordingAmbientPlayer: AmbientPlaying {
    var calls: [String] = []
    var chimes: Int { calls.filter { $0 == "chime" }.count }
    func play(_ kind: AmbientKind, volume: Double) { calls.append("play \(kind.rawValue) \(volume)") }
    func setVolume(_ volume: Double) { calls.append("volume \(volume)") }
    func stop() { calls.append("stop") }
    func chime() { calls.append("chime") }
}

// MARK: - Pomodoro

@MainActor @Suite struct PomodoroTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func model(_ prefs: FocusToolPreferences = FocusToolPreferences()) -> (PomodoroModel, RecordingAmbientPlayer, () -> [String?]) {
        let m = PomodoroModel()
        m.wakes = false
        let player = RecordingAmbientPlayer()
        m.sound = player
        var badges: [String?] = []
        m.badge = { badges.append($0) }
        m.apply(prefs)
        return (m, player, { badges })
    }

    @Test func aFocusStretchThenABreakThenTheNextFocusWaits() {
        let (m, player, _) = model()
        var now = t0
        m.now = { now }
        #expect(m.stretch == .focus && !m.isUnderway && m.label(at: now) == "25:00")
        m.toggle()
        #expect(m.isRunning)
        now = t0.addingTimeInterval(10 * 60)
        m.tick(at: now)
        #expect(m.label(at: now) == "15:00" && abs(m.progress(at: now) - 0.4) < 0.001)
        now = t0.addingTimeInterval(25 * 60)
        m.tick(at: now)
        #expect(player.chimes == 1, "one chime at the end")
        #expect(m.stretch == .rest && m.isRunning, "the break starts by itself")
        #expect(m.doneToday(at: now) == 1)
        m.tick(at: now)
        #expect(player.chimes == 1, "never twice")
        now = now.addingTimeInterval(5 * 60)
        m.tick(at: now)
        #expect(player.chimes == 2)
        #expect(m.stretch == .focus && !m.isRunning && m.label(at: now) == "25:00", "the next focus waits for you")
        #expect(m.doneToday(at: now.addingTimeInterval(86_400)) == 0, "a new day starts the count again")
    }

    @Test func startsAndEndsAreSignalledForTheCardsAnimations() {
        let (m, _, _) = model()
        var now = t0
        m.now = { now }
        var asked = 0
        m.attention = { asked += 1 }
        m.toggle()
        #expect(m.starts == 1 && m.finished == nil)
        m.toggle(); m.toggle()
        #expect(m.starts == 1, "pausing and carrying on is not a new start")
        now = t0.addingTimeInterval(25 * 60)
        m.tick(at: now)
        #expect(m.finished?.stretch == .focus && asked == 1)
        #expect(m.finishedLine == "Nice work. Time for a 5-minute break")
        #expect(m.starts == 2, "the break starting by itself counts as a start")
        m.settle()
        #expect(m.finished == nil && m.finishedLine == nil)
        m.skip()
        #expect(m.finished == nil && asked == 1, "a skip ends quietly")
    }

    @Test func pauseCarryOnResetAndSkip() {
        let (m, player, _) = model()
        var now = t0
        m.now = { now }
        m.toggle()
        now = t0.addingTimeInterval(60)
        m.toggle()                                   // pause
        #expect(!m.isRunning && m.isUnderway && m.label(at: now.addingTimeInterval(600)) == "24:00", "paused time stands still")
        m.toggle()
        #expect(m.isRunning)
        m.skip()
        #expect(m.stretch == .rest && !m.isRunning && player.chimes == 0 && m.doneToday(at: now) == 0, "a skip neither chimes nor counts")
        m.skip()
        #expect(m.stretch == .focus)
        m.toggle()
        m.reset()
        #expect(m.stretch == .focus && !m.isUnderway && m.label(at: now) == "25:00")
    }

    @Test func lengthsChimeAndBadgeFollowTheSettings() {
        var prefs = FocusToolPreferences()
        prefs.focusMinutes = 50; prefs.breakMinutes = 10; prefs.chime = false
        let (m, player, badges) = model(prefs)
        var now = t0
        m.now = { now }
        #expect(m.label(at: now) == "50:00")
        m.toggle()
        #expect(badges().last == "50m")
        // A running stretch keeps its length when the setting changes.
        prefs.focusMinutes = 25
        m.apply(prefs)
        #expect(m.label(at: now) == "50:00")
        now = t0.addingTimeInterval(50 * 60)
        m.tick(at: now)
        #expect(player.chimes == 0, "chime off")
        #expect(m.label(at: now) == "10:00", "the break is ten minutes")
        #expect(m.badgeText(at: now.addingTimeInterval(61)) == "9m")
        m.reset()
        #expect(m.label(at: now) == "25:00", "the new length once reset")
        #expect(badges().last == .some(nil), "no badge while stopped")
        prefs.dockBadge = false
        m.apply(prefs)
        m.toggle()
        #expect(m.badgeText(at: now) == nil)
    }

    @Test func helpSaysWhatHappensNext() {
        let (m, _, _) = model()
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/London")!
        m.calendar = cal
        let start = cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 9))!
        m.now = { start }
        #expect(m.help(at: start).hasPrefix("25 minutes of focus"))
        m.toggle()
        #expect(m.help(at: start) == "Focus until 09:25, then a 5-minute break")
    }
}

// MARK: - The shared sound

@MainActor @Suite struct AmbientSessionTests {
    @Test func oneSoundWithItsStateAndNoRestartForTheSameSound() {
        let engine = RecordingAmbientPlayer()
        let s = AmbientSession(engine: engine)
        #expect(!s.isPlaying && s.chosen == .white)
        s.toggle()
        #expect(s.playing == .white && engine.calls == ["play white 0.5"])
        s.play(.white, volume: 0.5)
        #expect(engine.calls.count == 1, "the same sound again does not fade out and in")
        s.choose(.rain)
        #expect(s.playing == .rain && engine.calls.last == "play rain 0.5")
        s.setVolume(0.8)
        #expect(engine.calls.last == "volume 0.8")
        s.toggle()
        #expect(!s.isPlaying && engine.calls.last == "stop")
        s.stop()
        #expect(engine.calls.filter { $0 == "stop" }.count == 1, "stopping when quiet leaves a chime alone")
        s.choose(.brown)
        #expect(!s.isPlaying && s.chosen == .brown, "choosing while quiet only chooses")
        s.setVolume(2)
        #expect(s.volume == 1 && engine.calls.last == "stop", "no engine call while quiet")
        s.toggle()
        #expect(engine.calls.last == "play brown 1.0")
        s.chime()
        #expect(engine.chimes == 1)
    }

    @Test func focusReadingAndThePanelShareOneSound() {
        let shell = ShellModel.fixtures(tab: .brief)
        let engine = RecordingAmbientPlayer()
        let session = AmbientSession(engine: engine)
        shell.focus.player = session            // as the shell wires its own (checked below), with a recording engine
        shell.focusTools.ambient = session
        let services = MemoryFocusServices()
        services.prefs.ambient = .off
        services.prefs.volume = 0.3
        shell.focus.services = services

        // Rain from the panel; the reader shows it and leaves it playing.
        session.choose(.rain)
        session.toggle()
        shell.openFocusReader(5)
        let reading = try! #require(shell.focus.session)
        #expect(reading.preferences.ambient == .rain && !reading.ownsSound)
        reading.preferences.volume = 0.7
        #expect(session.volume == 0.7)
        #expect(services.prefs.ambient == .off && services.prefs.volume == 0.3, "the panel's sound is not the reader's default")
        reading.preferences.fontSize = 21
        #expect(services.prefs.ambient == .off)
        shell.closeFocusReader()
        #expect(session.playing == .rain, "it carries on after focus reading")

        // Started by the reader: it fades out on leaving, as before.
        session.stop()
        services.prefs.ambient = .pink
        shell.openFocusReader(5)
        #expect(session.playing == .pink)
        shell.closeFocusReader()
        #expect(session.playing == .off)
    }

    @Test func theShellsSessionIsThePanelsAndFocusReadings() {
        let shell = ShellModel.fixtures(tab: .brief)
        #expect(shell.focusTools.ambient === shell.ambient)
        #expect((shell.focus.player as? AmbientSession) === shell.ambient)
        #expect(shell.focusTools.pomodoro.sound as? AmbientSession === shell.ambient, "the timer's chime too")
    }
}

// MARK: - The record

@MainActor @Suite struct FocusToolPreferenceTests {
    @Test func defaultsAndTolerantWhenRead() throws {
        let fresh = FocusToolPreferences()
        #expect(fresh.legacyShown.isEmpty && fresh.focusMinutes == 25 && fresh.breakMinutes == 5 && fresh.chime && fresh.dockBadge && fresh.encouraging)
        #expect(FocusToolPreferences.key == "prefs.briefWidgets", "the Brief widgets' record is read where it always was")
        let odd = Data(#"{"shown":["sound","clock","sound","pomodoro"],"focusMinutes":900,"breakMinutes":"x","encouraging":false,"addStripHidden":true}"#.utf8)
        let read = try JSONDecoder().decode(FocusToolPreferences.self, from: odd)
        #expect(read.legacyShown == ["sound", "clock", "pomodoro"], "repeats dropped; the rest kept as written")
        #expect(read.hadTimer && read.hadSound)
        #expect(read.focusMinutes == 180 && read.breakMinutes == 5 && !read.encouraging && read.chime)
        let back = try JSONDecoder().decode(FocusToolPreferences.self, from: JSONEncoder().encode(read))
        #expect(back == read, "the old list is written back unchanged, so an older build still finds it")
        #expect(try JSONDecoder().decode(FocusToolPreferences.self, from: Data("{}".utf8)) == fresh)
        #expect(!fresh.hadTimer && !fresh.hadSound)
    }

    @Test func changesAreLaidOverWhatIsStored() {
        var stored = FocusToolPreferences()
        stored.breakMinutes = 10
        stored.legacyShown = ["sound"]
        let old = FocusToolPreferences()
        var new = old
        new.focusMinutes = 45
        let merged = stored.merging(from: old, to: new)
        #expect(merged.focusMinutes == 45 && merged.breakMinutes == 10 && merged.legacyShown == ["sound"])
    }

    @Test func thePanelSavesOverTheStoredRecord() {
        let engine = RecordingAmbientPlayer()
        let tools = FocusToolsModel(ambient: AmbientSession(engine: engine))
        tools.pomodoro.wakes = false
        var stored = FocusToolPreferences()
        stored.encouraging = false          // Settings changed this meanwhile
        var saved: [FocusToolPreferences] = []
        tools.stored = { stored }
        tools.save = { saved.append($0); stored = $0 }
        tools.update { $0.focusMinutes = 30 }
        #expect(tools.pomodoro.label(at: Date()) == "30:00")
        #expect(saved.last?.focusMinutes == 30 && saved.last?.encouraging == false)
        tools.update { $0.focusMinutes = 30 }
        #expect(saved.count == 1, "no change, no save")
    }

    @Test func hidingTheSectionsStopsTheTimerAndTheSound() {
        let shell = ShellModel.fixtures()
        let engine = RecordingAmbientPlayer()
        shell.focusTools.ambient = AmbientSession(engine: engine)
        shell.focusTools.pomodoro.wakes = false
        shell.focusTools.ambient.toggle()
        shell.focusTools.pomodoro.toggle()
        shell.extras.toggleFold(.sound)
        shell.extras.toggleFold(.focusTimer)
        #expect(shell.focusTools.ambient.isPlaying && shell.focusTools.pomodoro.isRunning, "folding stops nothing")
        shell.extras.setShown(.sound, false)
        #expect(!shell.focusTools.ambient.isPlaying, "hiding Sound stops the sound")
        shell.extras.setShown(.focusTimer, false)
        #expect(!shell.focusTools.pomodoro.isUnderway, "hiding Focus timer stops it, quietly")
        #expect(engine.chimes == 0)
        // Switched off in Settings: the reload stops it too.
        shell.extras.setShown(.focusTimer, true)
        shell.focusTools.pomodoro.toggle()
        var p = shell.extras.preferences
        p.hidden.append(.focusTimer)
        shell.extras.load(p)
        #expect(!shell.focusTools.pomodoro.isUnderway)
    }

    @Test func theTimerKeepsRunningOnEveryTabWithThePanelClosed() {
        let shell = ShellModel.fixtures(tab: .brief)
        let m = shell.focusTools.pomodoro
        m.wakes = false
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        m.now = { now }
        shell.sideOpen = true
        m.toggle()
        shell.toggleTracking()
        #expect(!shell.showsSidePanel)
        shell.select(.mail)
        now = now.addingTimeInterval(25 * 60)
        m.tick(at: now)
        #expect(m.stretch == .rest && m.doneToday(at: now) == 1, "the stretch ended while the panel was closed on another tab")
    }

    @Test func aRunningTimerShowsOnTheToolbarWhileThePanelIsClosed() {
        let shell = ShellModel.fixtures(tab: .mail)
        let m = shell.focusTools.pomodoro
        m.wakes = false
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/London")!
        m.calendar = cal
        let start = cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 9))!
        m.now = { start }
        shell.sideOpen = false
        #expect(!shell.showsTimerCue, "nothing running: no cue")
        m.toggle()
        #expect(shell.showsTimerCue)
        #expect(shell.rightButtonHelp == "Show the side panel: focus until 09:25 (])")
        shell.toggleTracking()
        #expect(shell.showsSidePanel && !shell.showsTimerCue, "the panel is open: the section shows it")
        shell.toggleTracking()
        m.toggle()
        #expect(!shell.showsTimerCue, "paused: nothing is running away")
        #expect(m.until(at: start) == nil)
    }

    @Test func settingsSavesOnlyWhatChanged() throws {
        let harness = try SettingsHarness()
        let store = harness.store
        let settings = harness.model
        settings.reload()
        // The panel changed the break after Settings read the record.
        var panel = FocusToolPreferences()
        panel.breakMinutes = 15
        panel.legacyShown = ["pomodoro"]
        try store.setSetting(FocusToolPreferences.key, json: panel)
        settings.focusTools.focusMinutes = 50
        settings.focusTools.encouraging = false
        let read = store.preference(FocusToolPreferences.key, default: FocusToolPreferences())
        #expect(read.focusMinutes == 50 && read.breakMinutes == 15 && !read.encouraging && read.legacyShown == ["pomodoro"])
    }
}

// MARK: - The Brief without widgets

@MainActor @Suite struct BriefWithoutWidgetsTests {
    /// The Brief renders its chips, greeting and quick-add "+" with no widget row and no "+ Widget" at its foot: the
    /// focus timer, sound and bonsai are in the side panel (owner, 3 December 2026).
    @Test func theBriefRendersWithoutWidgetsAndKeepsTheQuickAddPlus() throws {
        for scheme in [ColorScheme.light, .dark] {
            let model = ShellModel.fixtures()
            model.focusTools.pomodoro.wakes = false
            model.brief.quickAdd = QuickAddModel(interpreter: NoQuickAddInterpreter(), writer: nil, settings: MemoryQuickAddSettings())
            for width in [1320.0, 760] {
                let view = ShellView(model: model)
                    .counterphaseTheme()
                    .environment(\.colorScheme, scheme)
                    .environment(\.apStaticRendering, true)
                    .frame(width: width, height: 900)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                let image = try #require(renderer.cgImage)
                #expect(image.width == Int(width * 2))
                if let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] {
                    try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                    let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
                    try data.write(to: URL(fileURLWithPath: dir)
                        .appendingPathComponent("brief-no-widgets-\(Int(width))-\(scheme == .dark ? "dark" : "light").png"))
                }
            }
        }
    }

    /// The Brief's own source no longer places the widget row, the "+ Widget" menu or the bonsai beside it.
    @Test func theBriefsViewsNoLongerPlaceWidgets() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/CounterphaseUI")
        let brief = try String(contentsOf: root.appendingPathComponent("Brief/BriefView.swift"), encoding: .utf8)
        let shell = try String(contentsOf: root.appendingPathComponent("RootView.swift"), encoding: .utf8)
        for gone in ["BriefWidgetsRow", "AddWidgetMenu", "BriefAddStrip", "widgets."] { #expect(!brief.contains(gone), "\(gone) on the Brief") }
        #expect(!shell.contains("bonsaiCompanion"), "no bonsai beside the Brief")
        #expect(brief.contains("BriefQuickAddButton"), "the quick-add + beside Today stays")
    }
}

// MARK: - Encouraging greetings

@Suite struct BriefCheerTests {
    var london: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }

    func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int, _ min: Int = 0) -> Date {
        london.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
    }

    /// A look at the Brief in each day-part for months, the greeting before carried along as the Brief does: about
    /// one greeting in four cheers, never two in a row, and always with a line that fits the hour.
    @Test func aboutOneInFourNeverTwiceInARowAndFittingTheHour() {
        var cheered = 0, total = 0, lastCheered = false
        let pushy: Set<String> = ["Ship it, {name}", "Keep building, {name}"]
        for day in 0..<150 {
            for hour in [2, 8, 14, 19, 23] {
                let now = at(2027, 1, 4, hour).addingTimeInterval(TimeInterval(day * 86_400))
                var c = BriefGreetingContext(now: now, calendar: london, name: "Ada", visit: BriefVisit(started: now))
                c.afterCheer = lastCheered
                let cheers = BriefGreeting.cheering(c)
                let line = BriefGreeting.line(c)
                if cheers {
                    cheered += 1
                    #expect(!lastCheered, "never two in a row: \(now)")
                    #expect(BriefGreeting.cheerPool(c.part).map { BriefGreeting.fill($0, name: "Ada") }.contains(line))
                    #expect(c.part != .lateNight)
                }
                #expect(!line.contains("!") && line.count <= 34, "calm and short: \(line)")
                lastCheered = cheers
                if hour != 2 { total += 1 }
            }
        }
        for part in [DayPart.evening, .night] {
            #expect(!BriefGreeting.cheerPool(part).contains { pushy.contains($0) }, "no Ship it in the evening or at night")
        }
        #expect(BriefGreeting.cheerPool(.lateNight).isEmpty)
        let share = Double(cheered) / Double(total)
        #expect(share > 0.17 && share < 0.33, "about one in four: \(cheered) of \(total)")
    }

    @MainActor @Test func theBriefNeverCheersTwiceInARow() {
        var clock = at(2027, 1, 4, 8)
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), calendar: london, now: { clock })
        var last = false, cheers = 0
        for step in 0..<400 {
            clock = at(2027, 1, 4, 8).addingTimeInterval(TimeInterval(step * 5 * 3600))     // a new day-part each time
            brief.noteVisit()
            let line = brief.greeting(at: clock)
            #expect(brief.greeting(at: clock) == line, "steady")
            let now = BriefGreeting.cheerPool(DayPart.of(hour: london.component(.hour, from: clock)))
                .map { BriefGreeting.fill($0, name: nil) }.contains(line)
            #expect(!(now && last), "never two in a row")
            if now { cheers += 1 }
            last = now
        }
        #expect(cheers > 40)
    }

    @Test func steadyAcrossRedraws() {
        var found = false
        for day in 0..<60 {
            let morning = at(2027, 3, 1, 8).addingTimeInterval(TimeInterval(day * 86_400))
            let visit = BriefVisit(started: morning)
            let a = BriefGreetingContext(now: morning, calendar: london, name: nil, visit: visit)
            #expect(BriefGreeting.line(a) == BriefGreeting.line(BriefGreetingContext(now: morning.addingTimeInterval(1800), calendar: london, name: nil, visit: visit)))
            if BriefGreeting.cheering(a) { found = true }
            var after = a
            after.afterCheer = true
            #expect(!BriefGreeting.cheering(after))
        }
        #expect(found)
    }

    @Test func notOnHolidaysOrWhenSwitchedOff() {
        var anyOn = false
        for day in 0..<60 {
            let now = at(2027, 2, 1, 10).addingTimeInterval(TimeInterval(day * 86_400))
            var c = BriefGreetingContext(now: now, calendar: london, name: "Ada", visit: BriefVisit(started: now))
            if BriefGreeting.cheering(c) { anyOn = true }
            c.encouraging = false
            #expect(!BriefGreeting.cheering(c))
            #expect(BriefGreeting.candidates(c).map { BriefGreeting.fill($0, name: "Ada") }.contains(BriefGreeting.line(c)))
        }
        #expect(anyOn)
        for hour in [8, 14, 19] {
            let christmas = BriefGreetingContext(now: at(2026, 12, 25, hour), calendar: london, name: nil, visit: BriefVisit(started: at(2026, 12, 25, hour)))
            #expect(!BriefGreeting.cheering(christmas))
        }
    }

    @MainActor @Test func theBriefFollowsTheSwitch() {
        var cal = london
        cal.locale = Locale(identifier: "en_GB")
        // Find a morning that cheers (bounded, so a bad hash fails rather than hangs).
        var day = at(2027, 1, 4, 9)
        for _ in 0..<120 where !BriefGreeting.cheering(BriefGreetingContext(now: day, calendar: cal, name: nil,
                                                                             visit: BriefVisit(started: cal.startOfDay(for: day)))) {
            day = day.addingTimeInterval(86_400)
        }
        #expect(BriefGreeting.cheering(BriefGreetingContext(now: day, calendar: cal, name: nil, visit: BriefVisit(started: cal.startOfDay(for: day)))))
        let clock = day
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), calendar: cal, now: { clock })
        let pool = BriefGreeting.cheerPool(.morning).map { BriefGreeting.fill($0, name: nil) }
        #expect(pool.contains(brief.greeting(at: clock)))
        brief.encouraging = false
        #expect(!pool.contains(brief.greeting(at: clock)))
    }
}
