// A quiet line beside the working dots that says where the thinking happens (9 December 2026; docs/proposals/
// 2026-12-09-omnibar-actions-and-whimsy-fable.md §4): "Putting the kettle on" for a model on this Mac, "Waiting for it
// to pick up" for a hosted one. Charm that carries information: local or cloud, at the moment the reader is waiting.
// Pure and tested without a clock: the view (CounterphaseUI/Components/WorkingIndicator.swift, `WorkingPhraseLine`)
// sleeps until `wake(after:)` and asks `shown(at:)` what to draw. No randomness: the same seed and step always give
// the same words.

import Foundation

public enum ModelWorkingPhrase {
    /// Where the model runs.
    public enum Place: Sendable, Hashable {
        /// On this Mac. `cold`: the built-in model's weights are not in memory yet, so the wake-up phrases come first.
        case local(cold: Bool)
        /// A hosted model.
        case cloud

        public var isLocal: Bool { if case .local = self { true } else { false } }
    }

    /// Settings → AI & Usage, "Playful waiting notes"; on by default.
    public static let defaultsKey = "counterphase.workingPhrases"
    public static let defaultOn = true

    /// Nothing new before this: a fast answer never flashes a phrase.
    public static let showAfter: Duration = .milliseconds(400)
    /// The second phrase comes this long after the call began.
    public static let firstSwap: Duration = .seconds(5)
    /// Then one every this long.
    public static let interval: Duration = .seconds(6)
    /// After this many phrases, the pool's last word stays (about 23 s in).
    public static let rotations = 4
    /// House rule: no phrase is longer than this.
    public static let maxLength = 34

    // MARK: The words

    /// On this Mac, while the built-in model wakes (cold calls only, so "Warming up" is only said when it is true).
    public static let waking = [
        "Warming up on your Mac",
        "Putting the kettle on",
        "Waking the model, gently",
        "Finding its glasses",
    ]

    /// On this Mac.
    public static let local = [
        "Your Mac is having a think",
        "Working it out in-house",
        "Thinking it over, here at home",
        "This one stays on your Mac",
        "A small model, thinking hard",
        "Doing the sums by hand",
        "Sharpening a pencil",
        "Chewing it over quietly",
    ]
    public static let localLast = "Still at it. Local takes a while"

    /// A hosted model.
    public static let cloud = [
        "Dialling in",
        "Waiting for it to pick up",
        "It is ringing",
        "On hold, without the music",
        "Out for a second opinion",
        "Asked politely, now waiting",
        "Sent first class",
        "A long-distance call. Bear with it",
        "Gone to ask someone well read",
        "Waiting to hear back",
    ]
    public static let cloudLast = "Still on the line"

    /// Every phrase that can show, for the house-rules test.
    public static var all: [String] { waking + local + cloud + [localLast, cloudLast] }

    // MARK: Choosing

    /// The phrase for `step` (0 is the first shown). A cold local call opens with the wake-up words; after
    /// `rotations` steps the pool's last word stays.
    public static func line(_ place: Place, seed: Int, step: Int) -> String {
        let s = max(0, seed), n = max(0, step)
        switch place {
        case .cloud:
            if n >= rotations { return cloudLast }
            return cloud[(s + n) % cloud.count]
        case .local(let cold):
            if n >= rotations { return localLast }
            if cold, n < 2 { return waking[(s + n) % waking.count] }
            return local[(s + n) % local.count]
        }
    }

    /// The seed for a call: the day of the year plus a count of calls this session, so two calls in a row start on
    /// different words.
    public static func seed(dayOfYear: Int, call: Int) -> Int { max(0, dayOfYear) + max(0, call) }

    /// Which step shows `elapsed` after the call began: nil before `showAfter`; with Reduce Motion, always the first.
    public static func step(at elapsed: Duration, reduceMotion: Bool = false) -> Int? {
        guard elapsed >= showAfter else { return nil }
        if reduceMotion || elapsed < firstSwap { return 0 }
        let since = elapsed - firstSwap
        let more = Int((since / interval).rounded(.down))
        return min(rotations, 1 + more)
    }

    /// The words on screen `elapsed` after the call began, or nil while nothing shows.
    public static func shown(at elapsed: Duration, place: Place, seed: Int, reduceMotion: Bool = false) -> String? {
        step(at: elapsed, reduceMotion: reduceMotion).map { line(place, seed: seed, step: $0) }
    }

    /// When the view next needs to wake, measured from the call's start; nil once nothing more will change (the last
    /// word, or the first phrase with Reduce Motion). At most one wake every six seconds while a call runs.
    public static func wake(after elapsed: Duration, reduceMotion: Bool = false) -> Duration? {
        if elapsed < showAfter { return showAfter }
        if reduceMotion { return nil }
        if elapsed < firstSwap { return firstSwap }
        let current = step(at: elapsed) ?? 0
        guard current < rotations else { return nil }
        return firstSwap + interval * current
    }

    // MARK: The hover

    /// The plain fact behind the phrase: "Running locally on your Mac" or "Using OpenAI · gpt-5-mini".
    public static func detail(local: Bool, provider: String, model: String) -> String {
        if local { return "Running locally on your Mac" }
        let m = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let p = provider.trimmingCharacters(in: .whitespacesAndNewlines)
        if p.isEmpty { return m.isEmpty ? "Using a hosted model" : "Using \(m)" }
        return m.isEmpty ? "Using \(p)" : "Using \(p) · \(m)"
    }
}
