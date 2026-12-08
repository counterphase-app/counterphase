// The "Learning" card at the top of Settings → What Counterphase learnt (7 December 2026, Option A of
// docs/proposals/2026-12-07-learning-progress-fable.md, with Marc's answers, then made to say what changed): one row per
// area with a state, a headline saying what Counterphase now does differently ("Puts Swift and Field Notes first;
// usually skips Football"), and a quieter line of real counts. Written by code from real records, never by a model. No
// bar, no percentage, no score. Calendar is folded into Brief until 0.2. Mail and the Brief only ever speak of rules:
// they do not learn from what you do in the beta, and archives teach nothing, so the card never mentions them.

import Foundation

/// One row on the card.
public enum LearningArea: String, CaseIterable, Sendable, Hashable {
    case mail, feeds, brief, ask, agents, writing

    public var title: String {
        switch self {
        case .mail: "Mail"
        case .feeds: "Feeds"
        case .brief: "Brief"
        case .ask: "Ask"
        case .agents: "Agents"
        case .writing: "Writing"
        }
    }

    /// The rules' destination for this row (Ask and Writing have none).
    public var destination: RuleDestination? {
        switch self {
        case .mail: .mail
        case .feeds: .feeds
        case .brief: .brief
        case .agents: .agents
        case .ask, .writing: nil
        }
    }
}

/// One meaning everywhere: nothing recorded, recording but nothing changed yet, or changing what you see.
public enum LearningState: String, Sendable, Hashable {
    case notStarted, listening, inUse
}

/// The counts and names behind the card. Every one comes from a table or setting that exists.
public struct LearningCounts: Sendable, Hashable {
    /// Rules kept per area (not retired, not expired), how often they were used in all and in the last 30 days, and
    /// the sentence of the most used one.
    public var rules: [RuleDestination: Int] = [:]
    public var used: [RuleDestination: Int] = [:]
    public var usedThisMonth: [RuleDestination: Int] = [:]
    public var topRule: [RuleDestination: String] = [:]
    /// Per rule id: items decided in the last 30 days (`know_fire`), read by the loader; `setRules` sums it per area.
    public var firedThisMonth: [String: Int] = [:]
    /// Feeds: reads, saves, skips and the rest in the last 30 days (never "shown", which weighs nothing).
    public var feedSignals = 0
    /// Feeds: sources and topics whose learnt weight reaches the relevance prompt (|w| ≥ 0.25), and the strongest
    /// names either way, as the prompt gets them.
    public var feedNoticed = 0
    public var feedOften: [String] = []
    public var feedSkips: [String] = []
    /// Feeds, hook for within-source learning (branch `t3/learning-within-source`): busy sources where Counterphase
    /// picks the few items you read. Empty until that lands; the card then shows one more line on the Feeds row.
    public var busySources: [String] = []
    /// Agents: Useful / Not useful thumbs in all, and the kinds of update that reached the threshold either way
    /// ("Hermes's results").
    public var thumbs = 0
    public var keptQuiet: [String] = []
    public var shown: [String] = []
    /// Writing: replies kept as samples, whether a style card shapes drafts, and the replies the cards were learnt from.
    public var replies = 0
    public var styleCard = false
    public var styleFrom = 0
    /// Writing: "Stop learning" in Settings → You turns this off.
    public var styleLearning = true
    /// Ask (8 December 2026): what it was asked in the last 30 days, by kind, and the facts it remembers.
    public var ask = AskLearning()

    public init() {}

    /// The rules part from the saved records.
    public mutating func setRules(_ records: [KnowledgeRecord], fired: [String: Int], now: Timestamp) {
        rules = [:]; used = [:]; usedThisMonth = [:]; topRule = [:]
        var best: [RuleDestination: (Int, KnowledgeRecord)] = [:]
        for r in records where r.kind == .rule && r.state != .retired && !r.isExpired(at: now) {
            let n = fired[r.id] ?? 0
            rules[r.destination, default: 0] += 1
            used[r.destination, default: 0] += n
            usedThisMonth[r.destination, default: 0] += firedThisMonth[r.id] ?? 0
            if n > 0, r.state == .active, n > (best[r.destination]?.0 ?? 0) { best[r.destination] = (n, r) }
        }
        topRule = best.mapValues { LearnedCopy.sentence($0.1) }
    }

    /// The Feeds part: signals of the last 30 days (not "shown"), the sources and topics over the prompt level, and
    /// the strongest names either way.
    public mutating func setFeeds(_ signals: [FeedSignal], now: Date) {
        let since = Int(now.timeIntervalSince1970 - LearningCopy.feedWindow)
        feedSignals = signals.filter { $0.ts >= since && $0.kind != .shown }.count
        let l = FeedLearning.aggregate(signals, now: now)
        feedNoticed = (Array(l.sources.values) + Array(l.topics.values)).filter { abs($0) >= LearningCopy.noticedLevel }.count
        let p = l.profile(limit: 3)
        feedOften = p.often; feedSkips = p.skips
        busySources = l.busyNames
    }

    /// The Agents part from the thumbs' tallies, with the agents' names.
    public mutating func setAgents(_ t: NoiseTeaching, names: [String: String] = [:]) {
        thumbs = t.tallies.values.reduce(0) { $0 + $1.up + $1.down }
        func label(_ key: String) -> String? {
            let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return nil }
            let kind = (AgentPostKind(rawValue: parts[1])?.title ?? parts[1]).lowercased()
            return (names[parts[0]] ?? parts[0]) + "'s " + kind
        }
        let keys = t.tallies.keys.sorted()
        keptQuiet = keys.filter { t.tallies[$0]!.net <= -NoiseTeaching.threshold }.compactMap(label)
        shown = keys.filter { t.tallies[$0]!.net >= NoiseTeaching.threshold }.compactMap(label)
    }
}

/// A row as shown: its state, what Counterphase now does, and the counts behind it.
public struct LearningLine: Sendable, Hashable {
    public var area: LearningArea
    public var state: LearningState
    public var text: String
    public var detail: [String]

    public init(area: LearningArea, state: LearningState, text: String, detail: [String] = []) {
        self.area = area; self.state = state; self.text = text; self.detail = detail
    }
}

public enum LearningCopy {
    /// "This month" on the card: the last 30 days.
    public static let feedWindow: TimeInterval = 30 * 86_400
    /// The level at which a source or topic reaches the relevance prompt as "Often reads / Usually skips".
    public static let noticedLevel = 0.25

    public static let title = "Learning"
    public static let help = "What Counterphase does differently because of you, area by area. Click a row for the rules and what it noticed."
    public static let privacy = "Kept on this Mac."
    public static let privacyHelp = "What Counterphase learns stays in its store on this Mac. When you write a comment, your words and the item's title go to your assistant model."

    public static func lines(_ c: LearningCounts) -> [LearningLine] { LearningArea.allCases.map { line($0, c) } }

    public static func line(_ area: LearningArea, _ c: LearningCounts) -> LearningLine {
        switch area {
        case .mail: told(.mail, c, noun: ("mail", "mails"), nothing: "Nothing yet. Show and Hold back teach it.")
        case .brief: told(.brief, c, noun: ("item", "items"), nothing: "Nothing yet. Thumbs on the Brief teach it.")
        case .ask: ask(c)
        case .feeds: feeds(c)
        case .agents: agents(c)
        case .writing: writing(c)
        }
    }

    /// What each row counts, on hover.
    public static func help(_ area: LearningArea) -> String {
        switch area {
        case .mail: "Rules you made in Mail, and how many mails they sorted. Mail learns from what you tell it."
        case .feeds: "What you opened, read or listened to, saved and skipped in Feeds in the last 30 days, and the sources and topics it now ranks by. It fades if you stop."
        case .brief: "Rules you made on the Brief, events and reminders included, and how many items they decided. The Brief learns from what you tell it."
        case .ask: "What you told Ask to remember, addresses you picked, and the kinds of things you asked in the last 30 days (never your words). Each fact is listed below, to edit or forget."
        case .agents: "Your Useful and Not useful on agent updates, and rules you made. Two the same way change what is shown."
        case .writing: "Replies you sent. Drafts follow your style once a first style card is written, after \(StyleDistil.every) replies."
        }
    }

    // MARK: Pieces

    static func count(_ n: Int, _ one: String, _ many: String) -> String { n == 1 ? "1 " + one : "\(n) " + many }

    /// "A and B", "A, B and C".
    static func and(_ names: [String]) -> String {
        guard names.count > 1 else { return names.first ?? "" }
        return names.dropLast().joined(separator: ", ") + " and " + names.last!
    }

    /// "Your 6 rules sorted 140 mails this month"; nothing this month: "… have sorted 143 mails"; never used: "… not used yet".
    static func rulesHeadline(_ n: Int, used: Int, month: Int, noun: (String, String), verb: String) -> String {
        let rules = n == 1 ? "Your rule" : "Your \(n) rules"
        if month > 0 { return rules + " " + verb + " " + count(month, noun.0, noun.1) + " this month" }
        if used > 0 { return rules + " " + (n == 1 ? "has " : "have ") + verb + " " + count(used, noun.0, noun.1) }
        return rules + (n == 1 ? " is set · not used yet" : " are set · not used yet")
    }

    // MARK: Areas

    static func told(_ d: RuleDestination, _ c: LearningCounts, noun: (String, String), nothing: String) -> LearningLine {
        let area = LearningArea(rawValue: d.rawValue)!
        let n = c.rules[d] ?? 0, used = c.used[d] ?? 0
        if n == 0 { return LearningLine(area: area, state: .notStarted, text: nothing) }
        let verb = d == .mail ? "sorted" : "decided"
        let text = rulesHeadline(n, used: used, month: c.usedThisMonth[d] ?? 0, noun: noun, verb: verb)
        return LearningLine(area: area, state: used > 0 ? .inUse : .listening, text: text, detail: top(c, d))
    }

    static func top(_ c: LearningCounts, _ d: RuleDestination) -> [String] {
        c.topRule[d].map { ["Most used: " + $0] } ?? []
    }

    /// "Puts Swift and Field Notes first; usually skips Football."
    static func feedsHeadline(_ c: LearningCounts) -> String? {
        let often = Array(c.feedOften.prefix(2)), skips = Array(c.feedSkips.prefix(1))
        switch (often.isEmpty, skips.isEmpty) {
        case (false, false): return "Puts " + and(often) + " first; usually skips " + and(skips)
        case (false, true): return "Puts " + and(often) + " first"
        case (true, false): return "Usually skips " + and(Array(c.feedSkips.prefix(2)))
        default: return nil
        }
    }

    static func feeds(_ c: LearningCounts) -> LearningLine {
        let n = c.rules[.feeds] ?? 0, used = c.used[.feeds] ?? 0
        var busy: [String] = []
        if !c.busySources.isEmpty { busy = ["Busy sources: picks the few you read from " + and(Array(c.busySources.prefix(3)))] }
        if c.feedNoticed > 0 {
            let noticed = count(c.feedNoticed, "source or topic noticed", "sources and topics noticed")
            let from = "from " + count(c.feedSignals, "read, save or skip", "reads, saves and skips") + " this month"
            let text = feedsHeadline(c) ?? noticed
            var detail = busy + [feedsHeadline(c) == nil ? from : noticed + " · " + from]
            if n > 0 { detail.append(count(n, "rule you made", "rules you made") + " · " + times(used)) }
            return LearningLine(area: .feeds, state: .inUse, text: text, detail: detail)
        }
        if n > 0, used > 0 {
            let text = rulesHeadline(n, used: used, month: c.usedThisMonth[.feeds] ?? 0, noun: ("item", "items"), verb: "re-ranked")
            return LearningLine(area: .feeds, state: .inUse, text: text, detail: busy + top(c, .feeds))
        }
        if !busy.isEmpty { return LearningLine(area: .feeds, state: .inUse, text: busy[0]) }
        if c.feedSignals > 0 {
            return LearningLine(area: .feeds, state: .listening,
                                text: "Listening · " + count(c.feedSignals, "read or skip", "reads and skips") + " so far",
                                detail: ["Nothing stands out yet."])
        }
        if n > 0 { return LearningLine(area: .feeds, state: .listening, text: rulesHeadline(n, used: 0, month: 0, noun: ("", ""), verb: "")) }
        return LearningLine(area: .feeds, state: .notStarted, text: "Nothing yet. Reading, saving and skipping teach it.")
    }

    static func times(_ n: Int) -> String { n == 0 ? "not used yet" : n == 1 ? "used once" : "used \(n) times" }

    static func agents(_ c: LearningCounts) -> LearningLine {
        let n = c.rules[.agents] ?? 0, used = c.used[.agents] ?? 0
        var does: [String] = []
        if !c.keptQuiet.isEmpty { does.append("keeps " + and(Array(c.keptQuiet.prefix(2))) + " quiet") }
        if !c.shown.isEmpty { does.append("shows " + and(Array(c.shown.prefix(2)))) }
        var detail: [String] = []
        if c.thumbs > 0 { detail.append("From " + count(c.thumbs, "thumb", "thumbs")) }
        if n > 0 { detail.append(count(n, "rule you made", "rules you made") + " · " + times(used)) }
        if !does.isEmpty {
            let text = does.joined(separator: "; ")
            return LearningLine(area: .agents, state: .inUse, text: text.prefix(1).uppercased() + text.dropFirst(), detail: [detail.joined(separator: " · ")])
        }
        if n > 0, used > 0 {
            let text = rulesHeadline(n, used: used, month: c.usedThisMonth[.agents] ?? 0, noun: ("update", "updates"), verb: "decided")
            return LearningLine(area: .agents, state: .inUse, text: text, detail: top(c, .agents))
        }
        if c.thumbs > 0 {
            return LearningLine(area: .agents, state: .listening, text: "Listening · " + count(c.thumbs, "thumb", "thumbs") + " so far",
                                detail: ["Two the same way change what is shown."])
        }
        if n > 0 { return LearningLine(area: .agents, state: .listening, text: rulesHeadline(n, used: 0, month: 0, noun: ("", ""), verb: "")) }
        return LearningLine(area: .agents, state: .notStarted, text: "Nothing yet. Useful and Not useful teach it.")
    }

    /// "Remembers 3 things you told it" over "From 14 questions this month · mostly mail lookups and emails drafted".
    static func ask(_ c: LearningCounts) -> LearningLine {
        let a = c.ask
        var asked: [String] = []
        if a.asked > 0 {
            var line = "From " + count(a.asked, "question", "questions") + " this month"
            if !a.top.isEmpty { line += " · mostly " + and(a.top.map(\.plural)) }
            asked.append(line)
        }
        let told = a.remembered - a.preferences
        if a.remembered > 0 {
            var parts: [String] = []
            if told > 0 { parts.append("Remembers " + count(told, "thing you told it", "things you told it")) }
            if a.preferences > 0 {
                parts.append((parts.isEmpty ? "Knows " : "knows ") + count(a.preferences, "address you picked", "addresses you picked"))
            }
            return LearningLine(area: .ask, state: .inUse, text: parts.joined(separator: "; "), detail: asked)
        }
        if a.asked > 0 {
            return LearningLine(area: .ask, state: .listening, text: "Listening · " + count(a.asked, "question", "questions") + " this month",
                                detail: [a.top.isEmpty ? "Remember… on an answer teaches it." : "Mostly " + and(a.top.map(\.plural))])
        }
        return LearningLine(area: .ask, state: .notStarted, text: "Nothing yet. Remember… on an answer teaches it.")
    }

    static func writing(_ c: LearningCounts) -> LearningLine {
        if c.styleCard {
            var detail = c.styleFrom > 0 ? ["Learnt from " + count(c.styleFrom, "reply", "replies")] : ["From the card you wrote"]
            if !c.styleLearning { detail[0] += " · not learning more" }
            return LearningLine(area: .writing, state: .inUse, text: "Drafts replies in your style", detail: detail)
        }
        if !c.styleLearning { return LearningLine(area: .writing, state: .notStarted, text: "Not learning how you write.") }
        if c.replies > 0 {
            return LearningLine(area: .writing, state: .listening, text: "Listening · " + count(c.replies, "reply", "replies") + " so far",
                                detail: [c.replies < StyleDistil.every ? "A first style card comes after \(StyleDistil.every)." : "Waiting for the first style card."])
        }
        return LearningLine(area: .writing, state: .notStarted, text: "Nothing yet. Replies you send teach it.")
    }
}
