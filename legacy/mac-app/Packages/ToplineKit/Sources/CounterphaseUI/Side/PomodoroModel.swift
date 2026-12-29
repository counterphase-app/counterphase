// The side panel's focus timer (a Pomodoro; on the Brief until 3 December 2026): a focus stretch (25 minutes by
// default), then a short break (5), each ending with the focus reader's soft chime. Built on `FocusTimer` (the reader's clock), so it runs on dates, not ticks: the view
// redraws once a second only while it runs and its section is open on screen, and the model wakes itself only when something changes
// (the end of a stretch; with the Dock badge, once a minute). It lives with the shell, so it keeps running while you
// are on another tab.

import Foundation
import Observation

@MainActor @Observable
public final class PomodoroModel {
    public enum Stretch: String, Sendable, Hashable {
        case focus, rest

        public var title: String { self == .focus ? "Focus" : "Break" }
    }

    public private(set) var stretch: Stretch = .focus
    public private(set) var timer: FocusTimer
    /// Focus stretches finished today.
    public private(set) var done = 0
    public private(set) var focusMinutes = 25
    public private(set) var breakMinutes = 5
    /// Goes up each time a stretch starts from the beginning: the card's start animation watches it.
    public private(set) var starts = 0
    /// The stretch that just finished on its own, and when: the card's "done" moment (cleared by `settle`).
    public private(set) var finished: (stretch: Stretch, at: Date)?

    @ObservationIgnored public var now: @MainActor () -> Date = { Date() }
    @ObservationIgnored public var calendar: Calendar = .current
    /// The chime's engine: the app's ambient sound (tests use silence).
    @ObservationIgnored public var sound: (any AmbientPlaying)?
    @ObservationIgnored public private(set) var chimes = true
    @ObservationIgnored public private(set) var showsBadge = true
    /// Puts text on the Dock icon, or clears it with nil. Set by the runtime; tests record it.
    @ObservationIgnored public var badge: (@MainActor (String?) -> Void)?
    /// Asks for attention when a stretch ends (a Dock bounce while the app is in the background). Set by the runtime.
    @ObservationIgnored public var attention: (@MainActor () -> Void)?
    /// Whether the model wakes itself (tests drive `tick` by hand).
    @ObservationIgnored public var wakes = true
    @ObservationIgnored private var wake: Task<Void, Never>?
    @ObservationIgnored private var doneDay: DateComponents?
    @ObservationIgnored private var lastBadge: String?

    public init(focusMinutes: Int = 25, breakMinutes: Int = 5) {
        self.focusMinutes = focusMinutes
        self.breakMinutes = breakMinutes
        timer = FocusTimer(mode: .session(minutes: focusMinutes))
    }

    // MARK: Settings

    /// New lengths and switches. A stretch not yet started takes a new length at once; one under way keeps its own.
    public func apply(_ p: FocusToolPreferences) {
        chimes = p.chime
        let badgeChanged = showsBadge != p.dockBadge
        showsBadge = p.dockBadge
        if focusMinutes != p.focusMinutes { focusMinutes = p.focusMinutes }
        if breakMinutes != p.breakMinutes { breakMinutes = p.breakMinutes }
        if timer.phase == .idle, timer.duration != TimeInterval(minutes(stretch) * 60) {
            timer = FocusTimer(mode: .session(minutes: minutes(stretch)))
        }
        if badgeChanged { schedule() }
    }

    func minutes(_ s: Stretch) -> Int { s == .focus ? focusMinutes : breakMinutes }

    // MARK: Controls

    public var isRunning: Bool { timer.isRunning }
    /// Started and not yet reset (running or paused).
    public var isUnderway: Bool { timer.phase != .idle }

    public func toggle() {
        let fresh = timer.phase == .idle
        timer.toggle(at: now())
        if fresh, timer.isRunning { starts += 1; finished = nil }
        schedule()
    }

    /// Back to a fresh focus stretch.
    public func reset() {
        finished = nil
        stretch = .focus
        timer = FocusTimer(mode: .session(minutes: focusMinutes))
        schedule()
    }

    /// Ends this stretch now and moves to the next, without the chime or a count.
    public func skip() {
        advance(at: now(), finished: false)
        schedule()
    }

    /// The section was hidden: the timer stops without a sound and the badge goes.
    func stopQuietly() {
        guard isUnderway || stretch != .focus else { return }
        reset()
    }

    /// Advances the clock; a stretch that has reached its end chimes once and the next begins.
    public func tick(at date: Date) {
        guard timer.tick(at: date) else { return }
        advance(at: date, finished: true)
    }

    private func advance(at date: Date, finished: Bool) {
        if finished {
            if chimes { sound?.chime() }
            self.finished = (stretch, date)
            attention?()
        } else {
            self.finished = nil
        }
        switch stretch {
        case .focus:
            if finished { countDone(at: date) }
            stretch = .rest
            timer = FocusTimer(mode: .session(minutes: breakMinutes))
            if finished { timer.start(at: date); starts += 1 }     // a break starts by itself after a focus stretch
        case .rest:
            stretch = .focus
            timer = FocusTimer(mode: .session(minutes: focusMinutes))   // the next focus waits for you
        }
    }

    private func countDone(at date: Date) {
        let day = calendar.dateComponents([.year, .month, .day], from: date)
        if day != doneDay { done = 0; doneDay = day }
        done += 1
    }

    /// Focus stretches finished today (0 once the day has turned).
    public func doneToday(at date: Date) -> Int {
        calendar.dateComponents([.year, .month, .day], from: date) == doneDay ? done : 0
    }

    /// The "done" moment is over (the card shows it for a few seconds).
    public func settle() { finished = nil }

    /// The line the card shows for a few seconds after a stretch ends.
    public var finishedLine: String? {
        guard let f = finished else { return nil }
        return f.stretch == .focus ? "Nice work. Time for a \(breakMinutes)-minute break" : "Break's over. Ready when you are"
    }

    // MARK: Reading

    public func label(at date: Date) -> String { timer.label(at: date) }
    public func progress(at date: Date) -> Double { timer.progress(at: date) ?? 0 }

    /// "18m", the minutes left, for the Dock while running; nil otherwise.
    public func badgeText(at date: Date) -> String? {
        guard showsBadge, timer.isRunning, let left = timer.remaining(at: date) else { return nil }
        return "\(max(1, Int((left / 60).rounded(.up))))m"
    }

    /// The hover text: what it is and what happens next.
    public func help(at date: Date) -> String {
        switch (stretch, timer.phase) {
        case (.focus, .idle): "\(focusMinutes) minutes of focus, then a \(breakMinutes)-minute break. Click play to start"
        case (.focus, _): "Focus until \(endTime(at: date)), then a \(breakMinutes)-minute break"
        case (.rest, .idle): "A \(breakMinutes)-minute break. Start it, or skip to the next focus"
        case (.rest, _): "Break until \(endTime(at: date)). The next focus waits for you"
        }
    }

    /// "until 09:25" while it runs; nil otherwise. For a folded section and the toolbar's cue, which never tick.
    public func until(at date: Date) -> String? {
        timer.isRunning ? "until " + endTime(at: date) : nil
    }

    private func endTime(at date: Date) -> String {
        let left = timer.remaining(at: date) ?? 0
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "HH:mm"
        return f.string(from: date.addingTimeInterval(left))
    }

    // MARK: Waking

    /// Sleeps until the next moment that matters: the end of the stretch, or (with the badge) the next minute.
    private func schedule() {
        wake?.cancel()
        wake = nil
        let date = now()
        setBadge(badgeText(at: date))
        guard wakes, timer.isRunning, let left = timer.remaining(at: date) else { return }
        var delay = left
        if showsBadge {
            let minuteMark = left - ((left / 60).rounded(.up) - 1) * 60
            delay = min(delay, minuteMark)
        }
        delay = max(0.25, delay)
        wake = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.tick(at: self.now())
            self.schedule()
        }
    }

    private func setBadge(_ text: String?) {
        guard text != lastBadge else { return }
        lastBadge = text
        badge?(text)
    }
}
