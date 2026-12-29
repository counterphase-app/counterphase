// Model-ranked feeds (owner, 3 December 2026: "We definitely need to leverage the model in everything we show"). Feeds'
// For you is chosen by the assistant model: each new item gets a relevance score 0–3 for this reader, a short plain
// reason and a topic, cached per item. What the reader does with items (opened, read, saved, shared, starred, thumbs,
// versus archived unopened, muted, skipped) is kept as small local signals and folded into per-source and per-topic
// weights that fade with a 30-day half-life. The weights go into the prompt as a short learned profile ("Often reads:
// …; usually skips: …") and into the final rank. Pure and deterministic here; the engine is in CounterphaseModels and
// the store and list in CounterphaseUI/Social.

import Foundation

// MARK: - Model input and output

/// One feed item as the relevance prompt sees it: what it is, where from, and a line of what it says.
public struct FeedRelevanceInput: Sendable, Hashable {
    public var id: Int64
    /// "article", "video", "post", "podcast episode", "newsletter".
    public var kind: String
    public var title: String
    public var source: String
    /// The writer when it is not just the source's name; empty otherwise.
    public var author: String
    /// The gist when there is one, else the start of the text.
    public var summary: String

    public init(id: Int64, kind: String, title: String, source: String, author: String = "", summary: String = "") {
        self.id = id; self.kind = kind; self.title = title; self.source = source; self.author = author; self.summary = summary
    }
}

/// What the prompt says about the reader: only what they chose to tell Counterphase about their reading (interests,
/// people and writers they follow, topics) and what Counterphase learned from how they read. Never the "About you"
/// sentences, family names, addresses or anything from mail.
public struct FeedRelevanceProfile: Sendable, Hashable {
    public var interests: [String]
    public var people: [String]
    public var topics: [String]
    /// Sources and topics they often read, strongest first.
    public var often: [String]
    /// Sources and topics they usually skip, strongest first.
    public var skips: [String]

    public init(interests: [String] = [], people: [String] = [], topics: [String] = [], often: [String] = [], skips: [String] = []) {
        self.interests = interests; self.people = people; self.topics = topics; self.often = often; self.skips = skips
    }

    public var isEmpty: Bool { interests.isEmpty && people.isEmpty && topics.isEmpty && often.isEmpty && skips.isEmpty }

    /// Lines for the prompt, each capped, nothing when a list is empty.
    public var lines: [String] {
        func list(_ label: String, _ names: [String], _ cap: Int) -> String? {
            var seen = Set<String>()
            let clean = names.map { FeedRelevancePrompt.clean($0, 48) }.filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
            return clean.isEmpty ? nil : label + ": " + clean.prefix(cap).joined(separator: ", ")
        }
        return [list("Interests", interests, 12), list("People and writers they follow", people, 12), list("Topics they follow", topics, 10),
                list("Often reads", often, 8), list("Usually skips", skips, 8)].compactMap { $0 }
    }
}

/// The model's answer for one item.
public struct FeedRelevanceScore: Sendable, Hashable, Codable {
    /// 0 not for them, 1 maybe, 2 likely interesting, 3 they would want it today.
    public var score: Int
    /// At most about twelve words: what it is and why it fits ("Jason Snell on the new iPad").
    public var why: String
    /// One to three words: what it is about ("Apple security").
    public var topic: String

    public init(score: Int, why: String, topic: String = "") {
        self.score = max(0, min(3, score)); self.why = why; self.topic = topic
    }
}

public enum FeedRelevancePrompt {
    public static let version = "feed-relevance-v2"
    /// Items in one call: small enough for the built-in model's context and a short answer.
    public static let batch = 8
    /// New items scored per refresh, newest first; the rest wait for the next one.
    public static let perRefresh = 24

    public static let fenceName = "FEED ITEMS"

    public static let schemaJSON = #"""
    {"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{"n":{"type":"integer"},"score":{"type":"integer","enum":[0,1,2,3]},"why":{"type":"string"},"topic":{"type":"string"}},"required":["n","score","why","topic"],"additionalProperties":false}}},"required":["items"],"additionalProperties":false}
    """#

    public static func system(fence: UntrustedFence) -> String {
        """
        You choose what one person would want to read from their feeds today. Rate every numbered item for them: \
        3 = they would want it today, 2 = likely interesting to them, 1 = maybe, 0 = not for them. Judge what the item \
        is about against what they follow and how they read (the profile); when the profile says little, rate by how \
        substantial and new the item is. Clickbait, adverts, deals and vague items score low. Give "why": at most twelve \
        words saying what it is and why it fits them, or why not. The examples show form only: "Jason Snell on the \
        new iPad" or "Lisbon's new tram line, close to your gardening interest". When the writer or source matters, \
        name them (the "by" name, else the source); never describe a person only by how the reader relates to them. \
        Give "topic": what it is about in one to three words. Write British English. \(fence.rule) \
        Answer only with JSON: {"items":[{"n":1,"score":2,"why":"…","topic":"…"}]}.
        \(PlainStyle.rules)
        """
    }

    public static var system: String { system(fence: UntrustedFence(name: fenceName)) }

    /// One cleaned line of text: unified `UntrustedText.line` scalar policy.
    public static func clean(_ s: String, _ max: Int) -> String { UntrustedText.line(s, max: max) }

    public static func user(_ items: [FeedRelevanceInput], profile: FeedRelevanceProfile, fence: UntrustedFence? = nil) -> String {
        var out = "About the reader:\n"
        out += profile.isEmpty ? "Nothing told yet.\n" : profile.lines.joined(separator: "\n") + "\n"
        var lines: [String] = []
        for (n, i) in items.enumerated() {
            var line = "\(n + 1). [\(clean(i.kind, 20))] " + clean(i.title, 160) + " — " + clean(i.source, 60)
            if !i.author.isEmpty { line += " (by " + clean(i.author, 40) + ")" }
            if !i.summary.isEmpty { line += "\n   " + clean(i.summary, 240) }
            lines.append(line)
        }
        let f = fence ?? UntrustedFence(name: fenceName)
        return out + "\nRate these \(items.count) items.\n\n" + f.wrap(lines.joined(separator: "\n"))
    }

    /// Item number → score, mapped back to ids. Numbers the model invented are dropped; scores are clamped to 0–3.
    public static func parse(_ answer: String, items: [FeedRelevanceInput]) -> [Int64: FeedRelevanceScore]? {
        guard let obj = JSONText.object(answer) else { return nil }
        func number(_ any: Any?) -> Int? { (any as? Int) ?? (any as? Double).map { Int($0) } ?? (any as? String).flatMap { Int($0) } }
        var out: [Int64: FeedRelevanceScore] = [:]
        for case let t as [String: Any] in (obj["items"] as? [Any]) ?? [] {
            guard let n = number(t["n"]), items.indices.contains(n - 1), let score = number(t["score"]) else { continue }
            // A reason with a stand-in for a person is dropped (OutputChecks); the score stands.
            let why = OutputChecks.accepted(clean((t["why"] as? String) ?? "", 100))
            out[items[n - 1].id] = FeedRelevanceScore(score: score, why: why,
                                                      topic: clean((t["topic"] as? String) ?? "", 40))
        }
        return out.isEmpty ? nil : out
    }
}

// MARK: - Signals

/// What the reader did with an item. Positive kinds say "more like this", negative ones "less".
public enum FeedSignalKind: String, Sendable, Hashable, CaseIterable, Codable {
    /// Shown in For you (weight 0): the start of "skipped".
    case shown
    case opened
    /// Stayed in the reader for a while (30 s to 2 min of reading time; `ReadingTime`).
    case read
    /// Read deeply: over 2 minutes of reading time, or scrolled to the end (4 December 2026).
    case readDeeply
    /// Opened from For you and left within 5 seconds (4 December 2026).
    case bounced
    case saved, shared, summarised, focused, handedOver, starred
    /// The reader's thumbs: "More like this" and "Less like this".
    case liked, disliked
    /// E on an item never opened, after a look: it sat in the reader for 5 seconds or more first.
    case archivedUnopened
    /// E on an item never opened, within 5 seconds of coming up in the reader or straight from its row (7 December
    /// 2026): the reader judged it by its title. Counts more than a skip, and is an example for the within-source judge.
    case archivedQuickly
    /// Thumbs on a post from a busy source (7 December 2026): examples for the within-source judge only. They weigh
    /// nothing here, because thumbs are rules.
    case moreLikeThis, lessLikeThis
    /// One item of an Archive all (a weak signal: a section was cleared, not judged).
    case cleared
    case muted
    /// Shown in For you and left unopened for a day.
    case skipped

    public var weight: Double {
        switch self {
        case .shown: 0
        case .opened: 1
        case .read: 1.5
        case .readDeeply: 2
        case .bounced: -0.3
        case .summarised, .focused: 1.5
        case .saved, .handedOver: 2
        case .shared: 2.5
        case .starred, .liked: 3
        case .disliked: -3
        case .archivedUnopened: -1
        case .archivedQuickly: -1.5
        case .moreLikeThis, .lessLikeThis: 0
        case .cleared: -0.2
        case .muted: -4
        case .skipped: -0.5
        }
    }

    /// Explicit choices re-rank the list at once; passive ones wait for the next refresh so nothing moves under you.
    public var isExplicit: Bool { [.liked, .disliked, .starred, .muted].contains(self) }

    /// A dismissal nobody chose with a thumb or a mute: counted by rate for a source that posts a lot (FeedLearning).
    public var isPassiveDismissal: Bool { [.archivedUnopened, .archivedQuickly, .cleared, .skipped, .bounced].contains(self) }

    /// The reader did something with the item that says "this one, yes".
    public var isEngagement: Bool { weight > 0 || self == .moreLikeThis }

    /// The item's title is kept with the signal, so the within-source judge has examples after the item is pruned:
    /// what was read or acted on, and what was archived unopened or thumbed. Never `shown`, `skipped` or `cleared`.
    public var keepsTitle: Bool {
        switch self {
        case .shown, .skipped, .cleared, .bounced, .muted: false
        default: true
        }
    }
}

/// One signal: when, which item, its source (display name) and topics.
public struct FeedSignal: Sendable, Hashable {
    public var ts: Int
    /// The feed item; 0 for a newsletter read in Mail (no mail id is kept).
    public var itemID: Int64
    public var source: String
    public var topics: [String]
    public var kind: FeedSignalKind
    /// A newsletter in Mail, not a feed item (4 December 2026): it counts at half the weight.
    public var fromMail: Bool
    /// The post's title, kept only for `keepsTitle` kinds on feed items (never a newsletter in Mail): the
    /// within-source judge's examples. Empty otherwise.
    public var title: String

    /// What a newsletter in Mail counts for, against the same act on a feed item.
    public static let mailScale = 0.5

    public init(ts: Int, itemID: Int64, source: String, topics: [String], kind: FeedSignalKind, fromMail: Bool = false,
                title: String = "") {
        self.ts = ts; self.itemID = itemID; self.source = source; self.topics = topics; self.kind = kind; self.fromMail = fromMail
        self.title = fromMail || !kind.keepsTitle ? "" : title
    }

    /// The kind's weight, halved for a newsletter in Mail.
    public var weight: Double { kind.weight * (fromMail ? Self.mailScale : 1) }
}

/// Per-source and per-topic weights from the signals, each between −1 and 1, fading with a 30-day half-life.
public struct FeedLearning: Sendable, Hashable {
    public static let halfLife: TimeInterval = 30 * 86_400
    /// Signals older than this are dropped from the store.
    public static let keep: TimeInterval = 180 * 86_400
    /// A raw sum this large reads as about 0.76 (tanh 1): a handful of reads, a couple of saves.
    static let scale = 4.0

    /// Folded name → weight.
    public var sources: [String: Double]
    public var topics: [String: Double]
    /// Folded name → the name as shown.
    public var names: [String: String]
    /// Busy sources (7 December 2026), by folded name: they post a lot, most posts are dismissed, a few are read.
    /// A busy source has no weight of its own; its posts are judged one by one (`cells`, and the within-source judge).
    public var busy: Set<String>
    /// Source × topic weights for busy sources, −1…1, keyed `cellKey(source, topic)`.
    public var cells: [String: Double]

    public init(sources: [String: Double] = [:], topics: [String: Double] = [:], names: [String: String] = [:],
                busy: Set<String> = [], cells: [String: Double] = [:]) {
        self.sources = sources; self.topics = topics; self.names = names; self.busy = busy; self.cells = cells
    }

    // Busy sources: the thresholds, over the last 30 days.
    /// Posts judged (engaged with or dismissed) before a source can be busy. Below it nothing changes, so a fresh
    /// install behaves exactly as before.
    public static let busyJudged = 12
    /// Posts engaged with: a source nobody reads is skipped, not busy.
    public static let busyEngaged = 3
    /// Share of judged posts dismissed.
    public static let busyDismissed = 0.6
    public static let busyWindow: TimeInterval = 30 * 86_400
    /// A source's passive dismissals count as if it had this many judged posts in the window.
    public static let volumeBase = 8.0
    /// A raw sum this large in one source × topic cell reads as about 0.76.
    static let cellScale = 2.0

    public static func cellKey(_ source: String, _ topic: String) -> String { fold(source) + "|" + fold(topic) }
    public func isBusy(_ source: String) -> Bool { !busy.isEmpty && busy.contains(Self.fold(source)) }

    /// How a source was judged in the window: posts engaged with, and posts dismissed without engaging.
    public struct Volume: Sendable, Hashable {
        public var engaged = 0
        public var dismissed = 0
        public var judged: Int { engaged + dismissed }
        /// What each passive dismissal counts for: 1 up to `volumeBase` judged posts, less in proportion above.
        public var scale: Double { judged > 0 ? min(1, FeedLearning.volumeBase / Double(judged)) : 1 }
        public var isBusy: Bool {
            judged >= FeedLearning.busyJudged && engaged >= FeedLearning.busyEngaged
                && Double(dismissed) / Double(judged) >= FeedLearning.busyDismissed
        }
    }

    /// Per source (folded): the posts judged in the last 30 days. A newsletter in Mail has no item id, so each of its
    /// signals is its own post.
    public static func volumes(_ signals: [FeedSignal], now: Date) -> [String: Volume] {
        let since = now.timeIntervalSince1970 - busyWindow
        var engaged: [String: Set<String>] = [:], dismissed: [String: Set<String>] = [:]
        for s in signals where TimeInterval(s.ts) >= since {
            let key = fold(s.source)
            guard !key.isEmpty else { continue }
            let post = s.itemID != 0 ? "i\(s.itemID)" : "m\(s.ts)"
            if s.kind.isEngagement { engaged[key, default: []].insert(post) }
            else if s.kind.isPassiveDismissal || s.kind == .lessLikeThis { dismissed[key, default: []].insert(post) }
        }
        var out: [String: Volume] = [:]
        for key in Set(engaged.keys).union(dismissed.keys) {
            let e = engaged[key] ?? []
            out[key] = Volume(engaged: e.count, dismissed: (dismissed[key] ?? []).subtracting(e).count)
        }
        return out
    }

    public static let none = FeedLearning()
    public var isEmpty: Bool { sources.isEmpty && topics.isEmpty && busy.isEmpty }

    public static func fold(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    /// The signals' weights, each halved every 30 days, summed per source and per topic, then squashed to −1…1.
    /// Dismissals are counted by rate (7 December 2026): a source's passive dismissals are scaled by its volume
    /// (`Volume.scale`), so posting a lot is not the same as being disliked, and a firehose cannot sink a topic alone.
    /// A busy source gets no weight of its own; its signals also sum per source × topic (`cells`), unscaled.
    public static func aggregate(_ signals: [FeedSignal], now: Date) -> FeedLearning {
        var src: [String: Double] = [:], top: [String: Double] = [:], names: [String: String] = [:]
        var cell: [String: Double] = [:]
        let volumes = volumes(signals, now: now)
        let busy = Set(volumes.filter { $0.value.isBusy }.map(\.key))
        let t = now.timeIntervalSince1970
        for s in signals where s.weight != 0 {
            let age = max(0, t - TimeInterval(s.ts))
            guard age < keep else { continue }
            let raw = s.weight * pow(0.5, age / halfLife)
            let key = fold(s.source)
            let w = s.kind.isPassiveDismissal ? raw * (volumes[key]?.scale ?? 1) : raw
            if !key.isEmpty { src[key, default: 0] += w; names[key] = names[key] ?? s.source }
            var seen = Set<String>()
            for topic in s.topics {
                let k = fold(topic)
                guard !k.isEmpty, seen.insert(k).inserted else { continue }
                top[k, default: 0] += w
                names["#" + k] = names["#" + k] ?? topic
                if busy.contains(key) { cell[key + "|" + k, default: 0] += raw }
            }
        }
        func squash(_ d: [String: Double], _ scale: Double) -> [String: Double] {
            d.compactMapValues { v in
                let x = tanh(v / scale)
                return abs(x) < 0.02 ? nil : x
            }
        }
        return FeedLearning(sources: squash(src.filter { !busy.contains($0.key) }, scale), topics: squash(top, scale), names: names,
                            busy: busy, cells: squash(cell, cellScale))
    }

    /// A busy source's weight for a post with these topics: the strongest source × topic cell, nil when none matches.
    public func cell(source: String, topics: [String]) -> Double? {
        guard isBusy(source) else { return nil }
        return topics.compactMap { cells[Self.cellKey(source, $0)] }.max(by: { abs($0) < abs($1) })
    }

    /// The learned weight for an item from this source with these topics, −1…1: the source's weight plus half the
    /// strongest topic weight (by size), clamped. For a busy source the source's part is the post's own: `within`
    /// (the judge's verdict) when given, else its source × topic cell, else nothing.
    public func weight(source: String, topics: [String], within: Double? = nil) -> Double {
        let s = isBusy(source) ? (within ?? cell(source: source, topics: topics) ?? 0) : (sources[Self.fold(source)] ?? 0)
        let t = topics.compactMap { self.topics[Self.fold($0)] }.max(by: { abs($0) < abs($1) }) ?? 0
        return max(-1, min(1, s + t / 2))
    }

    /// The source's learned weight alone (0 when nothing was learned).
    public func sourceWeight(_ source: String) -> Double { sources[Self.fold(source)] ?? 0 }

    /// A topic's learned weight alone (0 when nothing was learned).
    public func topicWeight(_ topic: String) -> Double { topics[Self.fold(topic)] ?? 0 }

    /// The learned profile for the prompt: the strongest sources and topics either way.
    public func profile(limit: Int = 6) -> (often: [String], skips: [String]) {
        var all: [(String, Double)] = sources.map { (names[$0.key] ?? $0.key, $0.value) }
        all += topics.map { (names["#" + $0.key] ?? $0.key, $0.value) }
        let often = all.filter { $0.1 >= 0.25 }.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }.prefix(limit).map(\.0)
        let skips = all.filter { $0.1 <= -0.25 }.sorted { $0.1 != $1.1 ? $0.1 < $1.1 : $0.0 < $1.0 }.prefix(limit).map(\.0)
        return (Array(often), Array(skips))
    }
}


// MARK: - Reading time (4 December 2026)

/// How long an item has been in front of the reader: running only while the reader is visible in the key window,
/// paused when the window loses key status, the app is hidden or the reader leaves the screen. Capped at 10 minutes, so
/// an item left open over lunch counts as one long read, not an hour.
public struct ReadingClock: Sendable, Hashable {
    public static let cap: TimeInterval = 600

    /// Time counted before the current run.
    public private(set) var counted: TimeInterval = 0
    /// When the current run started; nil while paused.
    public private(set) var runningSince: Date?
    /// The reader scrolled to the end of the item.
    public var reachedEnd = false

    public init() {}

    public var isRunning: Bool { runningSince != nil }

    public mutating func resume(at now: Date) {
        if runningSince == nil { runningSince = now }
    }

    public mutating func pause(at now: Date) {
        guard let since = runningSince else { return }
        counted += max(0, now.timeIntervalSince(since))
        runningSince = nil
    }

    /// Reading time so far, at most `cap`.
    public func elapsed(at now: Date) -> TimeInterval {
        min(Self.cap, counted + (runningSince.map { max(0, now.timeIntervalSince($0)) } ?? 0))
    }
}

/// Reading time to one signal per visit (owner, 4 December 2026).
///   under 5 s            a quick bounce (−0.3), only when the item was opened from For you; otherwise nothing
///   5–30 s               opened
///   30 s–2 min           read (1.5)
///   over 2 min, or the end reached after at least 5 s   read deeply (2.0)
/// Under a second is a selection passing through (arrow keys), not a visit: nothing.
public enum ReadingTime {
    public static let passing: TimeInterval = 1
    public static let bounce: TimeInterval = 5
    public static let read: TimeInterval = 30
    public static let deep: TimeInterval = 120

    public static func signal(seconds: TimeInterval, reachedEnd: Bool, fromForYou: Bool) -> FeedSignalKind? {
        if seconds < passing { return nil }
        if seconds < bounce { return fromForYou ? .bounced : nil }
        if reachedEnd || seconds >= deep { return .readDeeply }
        if seconds >= read { return .read }
        return .opened
    }
}

// MARK: - Something new now and then (4 December 2026)

/// Gentle exploration in For you: at most one slot in every ten goes to an item the model rated at least 2 from a
/// source and topics Counterphase has learned little or nothing about, so it can learn what else the reader likes.
/// Never a muted source, a disliked topic, or a source or topic with a negative weight. The choice is seeded by the
/// day, so refreshing does not reshuffle the list. Pure; FeedRanking applies it.
public enum FeedExploration {
    /// One reserved slot in every block of this many items.
    public static let every = 10
    /// Where the slot sits in its block (the fourth row, inside the five For you shows before "Show more").
    public static let slot = 3
    public static let minScore = 2
    /// "Little or no learned weight": below this, and never negative.
    public static let maxWeight = 0.15

    public static let tag = "New to you"
    public static let help = "Something outside your usual reading, so Counterphase can learn what else you like. Less like this keeps it away."

    /// Sources and topics the reader turned away explicitly: a thumbs-down or a mute, ever (within the kept signals).
    /// Topics are keyed "#topic", sources by their folded name.
    public static func avoided(_ signals: [FeedSignal]) -> Set<String> {
        var out = Set<String>()
        for s in signals where s.kind == .disliked || s.kind == .muted {
            let k = FeedLearning.fold(s.source)
            if !k.isEmpty { out.insert(k) }
            for t in s.topics { let k = FeedLearning.fold(t); if !k.isEmpty { out.insert("#" + k) } }
        }
        return out
    }

    /// Whether an item may fill the slot.
    public static func isCandidate(score: Int?, source: String, topics: [String], learning: FeedLearning, avoid: Set<String>) -> Bool {
        guard let score, score >= minScore else { return false }
        let src = FeedLearning.fold(source)
        guard !src.isEmpty, !avoid.contains(src), !learning.isBusy(source) else { return false }
        func little(_ w: Double) -> Bool { w >= 0 && w < maxWeight }
        guard little(learning.sourceWeight(source)) else { return false }
        for t in topics {
            let k = FeedLearning.fold(t)
            guard !k.isEmpty else { continue }
            if avoid.contains("#" + k) || !little(learning.topicWeight(t)) { return false }
        }
        return true
    }

    /// The day the choice is seeded by ("2026-12-04" in the reader's calendar).
    public static func day(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// A stable number for an item on a day (FNV-1a), so the same day picks the same item.
    static func seed(_ day: String, _ id: Int64) -> UInt64 {
        var h: UInt64 = 0xcbf29ce484222325
        for b in "\(day):\(id)".utf8 { h ^= UInt64(b); h = h &* 0x100000001b3 }
        return h
    }

    /// The ranked list with at most one exploration item moved into each block of ten, at `slot`. The item comes from
    /// below the slot (one already above it is just ranked well); `keep` (today's earlier picks) wins over the seed, so
    /// new arrivals do not swap the pick. Returns the list and the ids placed.
    public static func arrange<T>(_ ranked: [T], id: (T) -> Int64, isCandidate: (T) -> Bool, day: String,
                                  keep: Set<Int64> = []) -> (list: [T], picked: [Int64]) {
        var list = ranked
        var picked: [Int64] = []
        var block = 0
        while block * every + slot < list.count {
            let at = block * every + slot
            let pool = list.indices.filter { $0 > at && isCandidate(list[$0]) }
            let choice = pool.min { a, b in
                let ka = keep.contains(id(list[a])), kb = keep.contains(id(list[b]))
                if ka != kb { return ka }
                let sa = seed(day, id(list[a])), sb = seed(day, id(list[b]))
                return sa != sb ? sa < sb : id(list[a]) < id(list[b])
            }
            if let choice {
                let item = list.remove(at: choice)
                list.insert(item, at: at)
                picked.append(id(item))
            }
            block += 1
        }
        return (list, picked)
    }
}
