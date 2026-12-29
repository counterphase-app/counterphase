// Learning within a busy source (owner, 7 December 2026: "I dismiss a lot of items from one outlet because they post a
// lot. But I do care about some posts, just not the majority."). A source that posts a lot, where most posts are
// dismissed and a few are read, is busy (FeedLearning.busy): it has no weight of its own. Each new post is compared
// with a few posts the reader read from that source and a few they dismissed, by the assistant model, once, and the
// answer is cached on the item. The list then shows the best two and folds the rest into "More from … (12)".
// Pure here: the examples, the prompt, the parsing and the words. The call is FeedWithinEngine (CounterphaseModels);
// the store and the pass are in CounterphaseUI/Social/FeedWithinStore.swift.
// Proposal: docs/proposals/2026-12-07-learning-within-source-fable.md.

import Foundation

/// Whether a new post is like the ones the reader read from its source.
public enum FeedWithinFit: Int, Sendable, Hashable, Codable {
    case no = -1, unsure = 0, yes = 1

    /// What the verdict counts for in the rank, in place of the source's weight; nil leaves it to the topic cells.
    public var weight: Double? {
        switch self {
        case .yes: 1
        case .no: -1
        case .unsure: nil
        }
    }
}

/// The judge's answer for one post, cached on the item.
public struct FeedWithinVerdict: Sendable, Hashable, Codable {
    public var fit: FeedWithinFit
    /// At most eight words: what it is and which group it is like ("Housing, like posts you read here").
    public var why: String

    public init(fit: FeedWithinFit, why: String = "") { self.fit = fit; self.why = why }
}

/// One earlier post as the judge sees it: its title and what it was about.
public struct FeedWithinExample: Sendable, Hashable {
    public var title: String
    public var topic: String

    public init(title: String, topic: String = "") { self.title = title; self.topic = topic }
}

/// A few posts the reader read from one source and a few they dismissed, strongest and newest first.
public struct FeedWithinExamples: Sendable, Hashable {
    public static let cap = 6
    /// Fewer than this and the judge is not asked: it would be guessing.
    public static let minRead = 2
    public static let minDismissed = 3

    public var read: [FeedWithinExample]
    public var dismissed: [FeedWithinExample]

    public init(read: [FeedWithinExample] = [], dismissed: [FeedWithinExample] = []) { self.read = read; self.dismissed = dismissed }

    public var isEnough: Bool { read.count >= Self.minRead && dismissed.count >= Self.minDismissed }

    /// How much a signal says as an example; 0 is not an example. A thumb first, then what cost the reader most.
    static func strength(_ k: FeedSignalKind) -> Int {
        switch k {
        case .moreLikeThis, .lessLikeThis, .liked, .disliked: 5
        case .saved, .shared, .starred, .handedOver: 4
        case .readDeeply, .archivedQuickly: 3
        case .read, .summarised, .focused: 2
        case .opened, .archivedUnopened: 1
        case .shown, .skipped, .cleared, .bounced, .muted: 0
        }
    }

    static func isDismissal(_ k: FeedSignalKind) -> Bool { [.lessLikeThis, .disliked, .archivedQuickly, .archivedUnopened].contains(k) }

    /// The examples for one source from the signals: feed items with a title only, each post once (its strongest
    /// signal; a post both read and archived counts as read), strongest then newest first. Skipped and cleared posts
    /// are never examples: nobody judged them.
    public static func from(_ signals: [FeedSignal], source: String) -> FeedWithinExamples {
        let key = FeedLearning.fold(source)
        var best: [Int64: (s: FeedSignal, strength: Int, read: Bool)] = [:]
        // A thumb beats reading, reading beats archiving, and archiving beats a short look (opened for under 30
        // seconds, then archived, is a dismissal); then the stronger, then the newer.
        func order(_ e: (s: FeedSignal, strength: Int, read: Bool)) -> (Int, Int, Int) {
            (e.strength == 5 ? 3 : e.read && e.strength >= 2 ? 2 : e.read ? 0 : 1, e.strength, e.s.ts)
        }
        for s in signals where !s.fromMail && s.itemID != 0 && !s.title.isEmpty && FeedLearning.fold(s.source) == key {
            let strength = strength(s.kind)
            guard strength > 0 else { continue }
            let entry = (s: s, strength: strength, read: !isDismissal(s.kind))
            if let b = best[s.itemID], order(b) >= order(entry) { continue }
            best[s.itemID] = entry
        }
        func pick(_ read: Bool) -> [FeedWithinExample] {
            var seen = Set<String>()
            return best.values.filter { $0.read == read }
                .sorted { a, b in
                    if a.strength != b.strength { return a.strength > b.strength }
                    return a.s.ts != b.s.ts ? a.s.ts > b.s.ts : a.s.itemID > b.s.itemID
                }
                .filter { seen.insert($0.s.title.lowercased()).inserted }
                .prefix(cap)
                .map { FeedWithinExample(title: $0.s.title, topic: $0.s.topics.first ?? "") }
        }
        return FeedWithinExamples(read: pick(true), dismissed: pick(false))
    }
}

/// A new post as the judge sees it.
public struct FeedWithinInput: Sendable, Hashable {
    public var id: Int64
    public var title: String
    /// The gist when there is one, else the start of the text.
    public var summary: String

    public init(id: Int64, title: String, summary: String = "") { self.id = id; self.title = title; self.summary = summary }
}

/// The judge, so tests and the fixture shell can stand in for the model.
public protocol FeedWithinJudging: Sendable {
    /// Verdicts for the posts, or nil when the model could not be reached or its answer could not be read.
    func judge(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput]) async -> [Int64: FeedWithinVerdict]?
}

public enum FeedWithinPrompt {
    public static let version = "feed-within-v1"
    /// Posts of one source in one call.
    public static let batch = 8
    /// New posts judged per busy source at one refresh, newest first; the rest wait for the next one.
    public static let perSource = 16
    /// Calls at one refresh, over every busy source.
    public static let maxCalls = 4

    public static let fenceName = "SOURCE POSTS"

    public static let schemaJSON = #"""
    {"type":"object","properties":{"posts":{"type":"array","items":{"type":"object","properties":{"n":{"type":"integer"},"fit":{"type":"string","enum":["yes","no","unsure"]},"why":{"type":"string"}},"required":["n","fit","why"],"additionalProperties":false}}},"required":["posts"],"additionalProperties":false}
    """#

    public static func system(fence: UntrustedFence) -> String {
        """
        A person follows a source that posts a lot. They read a few of its posts and dismiss most. You get posts \
        they read, posts they dismissed, and new posts, all from that source. For each numbered new post answer \
        "fit": "yes" if it is like the ones they read, "no" if it is like the ones they dismissed, "unsure" if you \
        cannot tell. Judge by subject and format (a daily show, a live blog, a long read), not by wording. Give \
        "why": at most eight words saying what it is and which group it is like, such as "Housing, like posts you \
        read here". Write British English. \(fence.rule) \
        Answer only with JSON: {"posts":[{"n":1,"fit":"yes","why":"…"}]}.
        \(PlainStyle.rules)
        """
    }

    static func clean(_ s: String, _ max: Int) -> String { UntrustedText.line(s, max: max) }

    /// Everything here is third-party text (the source's name, the titles, the summaries), so all of it is fenced.
    public static func user(source: String, examples: FeedWithinExamples, posts: [FeedWithinInput], fence: UntrustedFence) -> String {
        func example(_ e: FeedWithinExample) -> String {
            "- " + clean(e.title, 120) + (e.topic.isEmpty ? "" : " [" + clean(e.topic, 30) + "]")
        }
        var lines = ["Source: " + clean(source, 60), "Read:"]
        lines += examples.read.prefix(FeedWithinExamples.cap).map(example)
        lines.append("Dismissed:")
        lines += examples.dismissed.prefix(FeedWithinExamples.cap).map(example)
        lines.append("New:")
        for (n, p) in posts.enumerated() {
            lines.append("\(n + 1). " + clean(p.title, 160))
            if !p.summary.isEmpty { lines.append("   " + clean(p.summary, 160)) }
        }
        return "Judge these \(posts.count) new posts.\n\n" + fence.wrap(lines.joined(separator: "\n"))
    }

    /// Post number → verdict, mapped back to ids. Numbers the model invented are dropped; a fit outside the three
    /// words reads as unsure.
    public static func parse(_ answer: String, posts: [FeedWithinInput]) -> [Int64: FeedWithinVerdict]? {
        guard let obj = JSONText.object(answer) else { return nil }
        func number(_ any: Any?) -> Int? { (any as? Int) ?? (any as? Double).map { Int($0) } ?? (any as? String).flatMap { Int($0) } }
        var out: [Int64: FeedWithinVerdict] = [:]
        for case let t as [String: Any] in (obj["posts"] as? [Any]) ?? [] {
            guard let n = number(t["n"]), posts.indices.contains(n - 1) else { continue }
            let fit: FeedWithinFit = switch ((t["fit"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            case "yes": .yes
            case "no": .no
            default: .unsure
            }
            out[posts[n - 1].id] = FeedWithinVerdict(fit: fit, why: clean((t["why"] as? String) ?? "", 80))
        }
        return out.isEmpty ? nil : out
    }
}

extension FeedLearning {
    /// Why a busy source's posts are picked or folded, written by code from its source × topic cells: "You read
    /// Tideline on housing and strikes; you skip its daily show posts." Nil when the source is not busy.
    public func busyReason(_ source: String) -> String? {
        guard isBusy(source) else { return nil }
        let key = Self.fold(source)
        let name = names[key] ?? source
        let mine = cells.compactMap { k, w -> (String, Double)? in
            guard k.hasPrefix(key + "|") else { return nil }
            let topic = String(k.dropFirst(key.count + 1))
            // Two decimals, so near-equal topics keep a steady (alphabetical) order from one refresh to the next.
            return (BusySourceCopy.topicWord(names["#" + topic] ?? topic), (w * 100).rounded() / 100)
        }
        let reads = mine.filter { $0.1 >= BusySourceCopy.cellShown }.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }.prefix(2).map(\.0)
        let skips = mine.filter { $0.1 <= -BusySourceCopy.cellShown }.sorted { $0.1 != $1.1 ? $0.1 < $1.1 : $0.0 < $1.0 }.prefix(2).map(\.0)
        return BusySourceCopy.reason(source: name, reads: Array(reads), skips: Array(skips))
    }

    /// Busy sources by the name shown, in order.
    public var busyNames: [String] { busy.map { names[$0] ?? $0 }.sorted { $0.lowercased() < $1.lowercased() } }
}

/// The words for busy sources, in one place so they are tested without a window.
public enum BusySourceCopy {
    /// A source × topic cell this strong is named in the reason.
    static let cellShown = 0.3

    /// The Learning card's Feeds row, when a busy source exists.
    public static let cardLine = "Busy sources: Counterphase picks the few you read"

    public static func cardHelp(_ names: [String]) -> String {
        let who = names.isEmpty ? "A busy source" : list(Array(names.prefix(3)))
        return who + (names.count > 1 ? " post" : " posts")
            + " a lot. Counterphase compares each new post with the ones you read and the ones you archived, shows the best two and folds the rest."
    }

    /// Noticed, in place of "You often skip …".
    public static func noticed(_ source: String) -> String { source + " posts a lot. Counterphase picks the few you read." }

    /// The fold line under a busy source's best posts.
    public static func foldTitle(_ source: String, _ hidden: Int) -> String { "More from \(source) (\(hidden))" }

    public static func moreLikeThis(_ source: String) -> String { "More like this from " + source }

    /// Settings → Privacy & storage and Feeds → For you.
    public static let privacy = "For sources that post a lot, the titles of posts you read or archived are kept on this Mac for 180 days and go to your assistant model with each new post from that source."

    static func list(_ words: [String]) -> String {
        switch words.count {
        case 0: ""
        case 1: words[0]
        default: words.dropLast().joined(separator: ", ") + " and " + words[words.count - 1]
        }
    }

    /// A topic inside a sentence: lower case unless it looks like a name or an acronym ("Housing" → "housing"; "NHS"
    /// and "Rowan Vale" stay).
    static func topicWord(_ t: String) -> String {
        let words = t.split(separator: " ")
        guard words.count == 1, let w = words.first, w.dropFirst().allSatisfy({ !$0.isUppercase }) else {
            // Several words: lower the first only when the rest are lower case ("Daily show" → "daily show").
            if words.count > 1, words.dropFirst().allSatisfy({ $0.first?.isUppercase != true }), let f = words.first,
               f.dropFirst().allSatisfy({ !$0.isUppercase }) {
                return ([f.lowercased()] + words.dropFirst().map(String.init)).joined(separator: " ")
            }
            return t
        }
        return w.lowercased()
    }

    public static func reason(source: String, reads: [String], skips: [String]) -> String {
        switch (reads.isEmpty, skips.isEmpty) {
        case (false, false): "You read \(source) on \(list(reads)); you skip its \(list(skips)) posts."
        case (false, true): "You read \(source) on \(list(reads)). The rest is folded here."
        case (true, false): "You read a few \(source) posts and skip most, such as its \(list(skips)) posts."
        case (true, true): "\(source) posts a lot. You read a few of its posts and archive most."
        }
    }
}
