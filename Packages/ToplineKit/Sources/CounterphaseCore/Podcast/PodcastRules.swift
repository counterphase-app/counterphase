// Podcast player, slice 2 (docs/proposals/2026-12-07-podcast-player-fable.md §3 Controls and Resume, §4 Queue, §7):
// the rules the player follows, pure and tested without AVFoundation. The player (CounterphaseUI/Podcast) asks these.

import Foundation

public enum PodcastRules {
    // MARK: Skip

    public static let skipBack: Double = 15
    public static let skipForward: Double = 30

    // MARK: Speed

    /// 0.8× to 2.5× in small steps (§3 Controls).
    public static let speeds: [Double] = [0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.7, 2.0, 2.2, 2.5]
    public static let defaultSpeed: Double = 1.0

    /// The nearest listed speed (a stored value from an older list, or a typo in a setting).
    public static func clampSpeed(_ s: Double) -> Double {
        guard s.isFinite else { return defaultSpeed }
        return speeds.min { abs($0 - s) < abs($1 - s) } ?? defaultSpeed
    }

    /// `]`: one step faster (stays at 2.5×).
    public static func faster(_ s: Double) -> Double { speeds.first { $0 > clampSpeed(s) + 0.001 } ?? speeds.last! }

    /// `[`: one step slower (stays at 0.8×).
    public static func slower(_ s: Double) -> Double { speeds.last { $0 < clampSpeed(s) - 0.001 } ?? speeds.first! }

    /// "1.2×", "1×", "2.5×".
    public static func speedText(_ s: Double) -> String {
        let v = clampSpeed(s)
        return v == v.rounded() ? "\(Int(v))×" : String(format: "%.1f×", v)
    }

    // MARK: Finished and resume

    /// Finished means the last 60 s or 97% was reached (§3 Resume). A clip of two minutes or less (a trailer) goes by
    /// the 97% alone, or pressing Play would already count as finished.
    public static func isFinished(position: Double, duration: Double?) -> Bool {
        guard let duration, duration > 0, position.isFinite else { return false }
        if duration <= 120 { return position >= duration * 0.97 }
        return position >= duration - 60 || position >= duration * 0.97
    }

    /// Coming back after more than 5 minutes starts 5 s earlier.
    public static let rewindAfter: TimeInterval = 5 * 60
    public static let rewindBy: Double = 5

    /// Where playback starts: from the top when finished (or never started), else the saved position, 5 s earlier
    /// after a break of more than 5 minutes.
    public static func startPosition(saved: Double?, finished: Bool, lastPlayed: Date?, now: Date) -> Double {
        guard let saved, saved.isFinite, saved > 0, !finished else { return 0 }
        guard let lastPlayed, now.timeIntervalSince(lastPlayed) > rewindAfter else { return saved }
        return max(0, saved - rewindBy)
    }

    /// The position is saved every 15 s while playing (and on pause, Stop and quit).
    public static let saveEvery: TimeInterval = 15

    // MARK: Listening signals (§7)

    public enum Signal: String, Sendable, Hashable { case opened, read, readDeeply, bounced }

    /// What a stretch of listening says: half or 20 minutes is a read, finished is a deep read.
    public static func signal(listened: Double, duration: Double?, finished: Bool) -> Signal? {
        if finished { return .readDeeply }
        if listened >= 20 * 60 { return .read }
        if let duration, duration > 0, listened >= duration / 2 { return .read }
        return nil
    }

    /// Stopped inside 2 minutes and not resumed in 7 days: a bounce.
    public static let bounceListen: Double = 120
    public static let bounceWait: TimeInterval = 7 * 86_400
}

// MARK: - Sleep timer

/// 15, 30, 45, 60 minutes, End of chapter, End of episode (§3 Controls). One timer, no ticking.
public enum SleepTimer: Sendable, Hashable, Identifiable {
    case minutes(Int)
    case endOfChapter
    case endOfEpisode

    public static let choices: [SleepTimer] = [.minutes(15), .minutes(30), .minutes(45), .minutes(60), .endOfChapter, .endOfEpisode]
    /// The volume fades over the last 10 s, then playback pauses and the position is saved.
    public static let fade: TimeInterval = 10

    public var id: String { title }

    public var title: String {
        switch self {
        case .minutes(let m): "\(m) minutes"
        case .endOfChapter: "End of chapter"
        case .endOfEpisode: "End of episode"
        }
    }

    /// Seconds of wall-clock time until it fires, from `position` playing at `rate`; nil when it cannot be worked out
    /// (end of chapter with no chapter after this one and no known length).
    public func seconds(position: Double, rate: Double, chapters: [EpisodeChapter], duration: Double?) -> TimeInterval? {
        let r = rate > 0 && rate.isFinite ? rate : 1
        switch self {
        case .minutes(let m):
            return TimeInterval(m * 60)
        case .endOfEpisode:
            guard let duration, duration > position else { return nil }
            return (duration - position) / r
        case .endOfChapter:
            let next = chapters.first { $0.start > position + 0.5 }?.start ?? duration
            guard let end = next, end > position else { return nil }
            return (end - position) / r
        }
    }

    /// The mini-player's line while it runs: "Stops in 18 min".
    public static func remainingText(_ seconds: TimeInterval) -> String {
        let m = max(1, Int((seconds / 60).rounded(.up)))
        return "Stops in \(m) min"
    }
}

// MARK: - After an episode

/// Settings → Feeds → Podcasts → After an episode (§4, question 2: stop and offer Next by default).
public enum PodcastAfterEpisode: String, Codable, Sendable, CaseIterable {
    case stop, keepPlaying

    public static let key = "counterphase.podcasts.afterEpisode"

    public var title: String {
        switch self {
        case .stop: "Stop and offer the next one"
        case .keepPlaying: "Keep playing Listen later"
        }
    }
}

// MARK: - Errors in plain words

public enum PodcastPlaybackError: Error, Sendable, Hashable {
    case unreachable, notFound, unsupported, noAudio, other

    /// One short line for the mini-player and the episode page.
    public var line: String {
        switch self {
        case .unreachable: "Can't reach the show's server"
        case .notFound: "The show's server no longer has this episode"
        case .unsupported: "This episode's audio can't be played here"
        case .noAudio: "This episode has no audio to play"
        case .other: "The episode stopped playing"
        }
    }

    /// From a URL loading error code (NSURLErrorDomain) or an HTTP status.
    public static func from(urlErrorCode code: Int?, httpStatus: Int? = nil) -> PodcastPlaybackError {
        if let s = httpStatus, s == 404 || s == 410 { return .notFound }
        guard let code else { return .other }
        switch code {
        case -1009, -1004, -1003, -1001, -1005, -1200, -1202, -1206, -1022: return .unreachable   // offline, host, timeout, TLS, ATS
        case -1100, -1011: return .notFound
        case -1102, -11828, -11829, -11800: return .unsupported
        default: return .other
        }
    }
}
