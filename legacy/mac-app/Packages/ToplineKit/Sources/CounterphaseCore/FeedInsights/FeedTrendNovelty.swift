// Fresher trends (3 December 2026, owner: "AI", "Apple" and "Epstein files" showed for a long time because ranking had
// no notion of novelty). Three pure parts, kept in the store by the app as one `FeedTrendState`:
//
// - `FeedTermHistory`: per day, how many sources used each term (names, words and pairs, as FeedTerms reads them),
//   at most `termsPerDay` terms a day and `maxDays` days, pruned with the "Keep items for" window. Closed days are
//   counted once; today and yesterday are counted again on each run (a day's count only ever grows, so items the feed
//   has since deleted still count).
// - `FeedTermBaseline`: the seven whole days that ended at least a day ago. A term's novelty compares the sources that used it in the last
//   twelve hours with its daily rate; a term present on most baseline days is evergreen and is demoted unless it spikes.
// - `FeedTrendMemory`: rotation. Each topic shown is remembered by its seed term: when it was first shown, when it last
//   grew (two new items using its term), whether the reader saw or clicked it. Seen topics weigh 0.8, clicked 0.5 on the
//   next refresh; a topic shown for more than a day without growing fades out until it grows; a dismissed topic stays
//   hidden for three days. Topics never seen carry the "New" dot.
//
// `FeedTrendCadence` is the refresh throttle: after a fetch (debounced), at most every 30 minutes; ↻ skips it.

import Foundation

// MARK: - History

public struct FeedTermHistory: Sendable, Hashable, Codable {
    /// Today, yesterday and the seven baseline days.
    public static let maxDays = 9
    public static let termsPerDay = 800
    public static let baselineDays = 7

    /// Day number (days since 1970, UTC) as text → term key → sources that used it that day.
    public var days: [String: [String: Int]] = [:]

    public init() {}

    public static func day(_ d: Date) -> Int { Int((d.timeIntervalSince1970 / 86_400).rounded(.down)) }

    /// Counts the items' days into the history. `keepDays` is the feed's "Keep items for" window: no day older than it
    /// (or than `maxDays`) is kept.
    public mutating func record(_ items: [FeedDigestItem], now: Date, keepDays: Int) {
        let today = Self.day(now)
        let span = min(Self.maxDays - 1, max(1, keepDays + 1))
        let oldest = today - span
        var byDay: [Int: [FeedDigestItem]] = [:]
        for item in items where item.published <= now.addingTimeInterval(3600) {
            let d = Self.day(item.published)
            guard d >= oldest, d <= today else { continue }
            // Closed days are counted once.
            if d < today - 1, days[String(d)] != nil { continue }
            byDay[d, default: []].append(item)
        }
        for (d, list) in byDay {
            var sources: [String: Set<String>] = [:]
            for item in list {
                for t in FeedTerms.terms(FeedTrends.text(item)) { sources[t.key, default: []].insert(item.sourceKey) }
            }
            var counts = days[String(d)] ?? [:]
            for (k, s) in sources { counts[k] = max(counts[k] ?? 0, s.count) }
            if counts.count > Self.termsPerDay {
                let kept = counts.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.prefix(Self.termsPerDay)
                counts = Dictionary(uniqueKeysWithValues: kept.map { ($0.key, $0.value) })
            }
            days[String(d)] = counts
        }
        days = days.filter { (Int($0.key) ?? 0) >= oldest }
    }

    /// The `baselineDays` days that ended at least a day ago, so the last day's stories (which may straddle midnight)
    /// are never their own baseline.
    public func baseline(now: Date) -> FeedTermBaseline {
        let last = Self.day(now.addingTimeInterval(-24 * 3600)) - 1
        var b = FeedTermBaseline()
        for d in (last - Self.baselineDays + 1)...last {
            guard let counts = days[String(d)] else { continue }
            b.days += 1
            for (k, n) in counts where n > 0 {
                b.total[k, default: 0] += n
                b.present[k, default: 0] += 1
            }
        }
        return b
    }
}

public struct FeedTermBaseline: Sendable, Hashable {
    /// Baseline days with a record.
    public var days = 0
    /// Term → sources over all baseline days.
    public var total: [String: Int] = [:]
    /// Term → days it was used on.
    public var present: [String: Int] = [:]

    public init() {}

    /// Sources a day.
    public func rate(_ key: String) -> Double { days == 0 ? 0 : Double(total[key] ?? 0) / Double(days) }
    public func presence(_ key: String) -> Double { days == 0 ? 0 : Double(present[key] ?? 0) / Double(days) }

    /// Used on most days: an umbrella subject ("Apple", "AI"), not a story.
    public func isEvergreen(_ key: String) -> Bool { days >= 3 && presence(key) >= 0.6 }

    /// The last twelve hours against the daily rate, per day.
    public func spike(_ key: String, recentSources: Int) -> Double {
        (Double(recentSources) * 2 + 1) / (rate(key) + 1)
    }

    /// The seed's multiplier: 1 without a baseline; up to 2.5 for a new or rising term, down to 0.4 for a fading one;
    /// an evergreen term that is not spiking (less than twice its rate) weighs a third as much again.
    public func novelty(_ key: String, recentSources: Int) -> Double {
        guard days >= 2 else { return 1 }
        let s = spike(key, recentSources: recentSources)
        var m = min(2.5, max(0.4, s.squareRoot()))
        if isEvergreen(key) && s < 2 { m *= 0.35 }
        return m
    }
}

/// What the clustering takes besides the items.
public struct FeedTrendRanking: Sendable {
    public var baseline: FeedTermBaseline
    /// Terms that may not seed a group: dismissed, faded, or shown when "Find new" asks.
    public var excluded: Set<String>
    /// Term → multiplier for topics already shown (seen, clicked).
    public var penalty: [String: Double]

    public init(baseline: FeedTermBaseline = FeedTermBaseline(), excluded: Set<String> = [], penalty: [String: Double] = [:]) {
        self.baseline = baseline; self.excluded = excluded; self.penalty = penalty
    }
}

// MARK: - Rotation

public struct FeedTrendMemory: Sendable, Hashable, Codable {
    public static let fadeAfter: TimeInterval = 24 * 3600
    public static let dismissFor: TimeInterval = 3 * 24 * 3600
    /// A record not shown for this long is forgotten.
    public static let forgetAfter: TimeInterval = 4 * 24 * 3600
    /// New items using the term that count as growth.
    public static let growth = 2
    public static let seenWeight = 0.8
    public static let clickedWeight = 0.5

    public struct Shown: Sendable, Hashable, Codable {
        /// The seed term first, then the names and pairs it shares.
        public var terms: [String]
        public var firstShown: Date
        public var lastShown: Date
        /// When it last grew (or was first shown).
        public var grewAt: Date
        public var seen = false
        public var clicked = false
    }

    /// By seed term.
    public var shown: [String: Shown] = [:]
    /// Term → hidden until.
    public var dismissed: [String: Date] = [:]
    public var lastLooked: Date?

    public init() {}

    /// The record a group belongs to: its own seed, or a record that shares its seed term.
    public func recordKey(_ key: String) -> String? {
        if shown[key] != nil { return key }
        return shown.first { $0.value.terms.contains(key) }?.key
    }

    public func isNew(_ key: String) -> Bool { recordKey(key).map { !(shown[$0]?.seen ?? false) } ?? true }

    func faded(_ r: Shown, now: Date) -> Bool {
        now.timeIntervalSince(r.firstShown) > Self.fadeAfter && now.timeIntervalSince(r.grewAt) > Self.fadeAfter
    }

    /// Terms that may not seed a group now.
    public func excluded(now: Date) -> Set<String> {
        var out = Set(dismissed.filter { $0.value > now }.keys)
        for r in shown.values where faded(r, now: now) { out.formUnion(r.terms) }
        return out
    }

    public func penalties() -> [String: Double] {
        var out: [String: Double] = [:]
        for r in shown.values where r.seen || r.clicked {
            let w = r.clicked ? Self.clickedWeight : Self.seenWeight
            for t in r.terms { out[t] = min(out[t] ?? 1, w) }
        }
        return out
    }

    /// The seed term's growth marks, for `FeedTrends.mentions`.
    public var growthMarks: [String: Date] { Dictionary(shown.map { ($0.key, $0.value.grewAt) }, uniquingKeysWith: { a, _ in a }) }

    /// `mentions`: new items per seed term since its mark. Two or more is growth (and lifts a fade).
    public mutating func noteGrowth(_ mentions: [String: Int], now: Date) {
        for (k, n) in mentions where n >= Self.growth { shown[k]?.grewAt = now }
    }

    /// The groups on show now.
    public mutating func markShown(_ clusters: [FeedTrendCluster], now: Date) {
        for c in clusters {
            if let k = recordKey(c.key) {
                shown[k]?.lastShown = now
                // Keep the terms current, seed first.
                if var r = shown[k] { r.terms = Array(([k] + c.termKeys + r.terms).uniqued().prefix(6)); shown[k] = r }
            } else {
                shown[c.key] = Shown(terms: Array(([c.key] + c.termKeys).uniqued().prefix(6)), firstShown: now, lastShown: now, grewAt: now)
            }
        }
    }

    /// The reader looked at these topics: no "New" dot, and they weigh a little less next time.
    public mutating func markSeen(_ keys: [String], now: Date) {
        for key in keys { if let k = recordKey(key) { shown[k]?.seen = true } }
        lastLooked = now
    }

    public mutating func markClicked(_ key: String) {
        if let k = recordKey(key) { shown[k]?.clicked = true; shown[k]?.seen = true }
    }

    /// ✕: the terms stay hidden for three days.
    public mutating func dismiss(_ terms: [String], now: Date) {
        for t in terms { dismissed[t] = now.addingTimeInterval(Self.dismissFor) }
    }

    public mutating func prune(now: Date) {
        dismissed = dismissed.filter { $0.value > now }
        shown = shown.filter { now.timeIntervalSince($0.value.lastShown) <= Self.forgetAfter }
    }
}

/// The history and the rotation, as stored (`setting` key `feeds.trending.state`).
public struct FeedTrendState: Sendable, Hashable, Codable {
    public static let key = "feeds.trending.state"
    public var history = FeedTermHistory()
    public var memory = FeedTrendMemory()
    public init() {}
}

// MARK: - Cadence

public enum FeedTrendCadence {
    public static let minInterval: TimeInterval = 30 * 60

    /// How long to wait before recomputing after the feed changed: the debounce, or until `minInterval` has passed
    /// since the last run.
    public static func delay(lastRun: Date?, now: Date, debounce: TimeInterval, minInterval: TimeInterval = minInterval) -> TimeInterval {
        guard let lastRun else { return debounce }
        return max(debounce, minInterval - now.timeIntervalSince(lastRun))
    }

    /// "Updated just now", "Updated 12 min ago", "Updated 3 h ago".
    public static func updatedLine(_ last: Date?, now: Date) -> String? {
        guard let last else { return nil }
        let mins = Int(max(0, now.timeIntervalSince(last)) / 60)
        if mins < 1 { return "Updated just now" }
        if mins < 60 { return "Updated \(mins) min ago" }
        let h = mins / 60
        if h < 48 { return "Updated \(h) h ago" }
        return "Updated \(h / 24) days ago"
    }
}

extension Array where Element: Hashable {
    func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
