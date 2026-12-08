// The Learning card's copy (7 December 2026): one row per area and state, from synthetic counts and invented names
// only. The lines the proposal lists as untrue (archives, percentages, "getting smarter") must never appear.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct LearningCopyTests {
    func line(_ a: LearningArea, _ c: LearningCounts) -> LearningLine { LearningCopy.line(a, c) }

    func counts(_ build: (inout LearningCounts) -> Void) -> LearningCounts {
        var c = LearningCounts()
        build(&c)
        return c
    }

    @Test func sixRowsCalendarFoldedIntoBriefAskAfterIt() {
        #expect(LearningCopy.lines(LearningCounts()).map(\.area.title) == ["Mail", "Feeds", "Brief", "Ask", "Agents", "Writing"])
    }

    @Test func nothingYetEverywhere() {
        let c = LearningCounts()
        #expect(LearningCopy.lines(c).allSatisfy { $0.state == .notStarted && $0.detail.isEmpty })
        #expect(line(.mail, c).text == "Nothing yet. Show and Hold back teach it.")
        #expect(line(.feeds, c).text == "Nothing yet. Reading, saving and skipping teach it.")
        #expect(line(.brief, c).text == "Nothing yet. Thumbs on the Brief teach it.")
        #expect(line(.agents, c).text == "Nothing yet. Useful and Not useful teach it.")
        #expect(line(.writing, c).text == "Nothing yet. Replies you send teach it.")
    }

    @Test func mailAndBriefSayWhatTheRulesDid() {
        var c = counts {
            $0.rules = [.mail: 6, .brief: 2]; $0.used = [.mail: 143, .brief: 0]; $0.usedThisMonth = [.mail: 140]
            $0.topRule = [.mail: "Source 1 shows in Worth reading."]
        }
        #expect(line(.mail, c) == LearningLine(area: .mail, state: .inUse, text: "Your 6 rules sorted 140 mails this month",
                                               detail: ["Most used: Source 1 shows in Worth reading."]))
        #expect(line(.brief, c) == LearningLine(area: .brief, state: .listening, text: "Your 2 rules are set · not used yet"))
        c.rules = [.mail: 1, .brief: 3]; c.used = [.mail: 1, .brief: 11]; c.usedThisMonth = [:]; c.topRule = [:]
        #expect(line(.mail, c).text == "Your rule has sorted 1 mail")
        #expect(line(.brief, c).text == "Your 3 rules have decided 11 items")
        // Feeds' activity never shows on Mail's row.
        c.feedSignals = 400; c.feedNoticed = 9; c.feedOften = ["Topic 1"]
        #expect(line(.mail, c).text == "Your rule has sorted 1 mail")
    }

    @Test func feedsSaysWhatItPutsFirstAndSkips() {
        var c = counts { $0.feedSignals = 6 }
        #expect(line(.feeds, c) == LearningLine(area: .feeds, state: .listening, text: "Listening · 6 reads and skips so far",
                                                detail: ["Nothing stands out yet."]))
        c.feedSignals = 1
        #expect(line(.feeds, c).text == "Listening · 1 read or skip so far")
        c.feedSignals = 318; c.feedNoticed = 9; c.feedOften = ["Topic 1", "Source 1", "Topic 2"]; c.feedSkips = ["Topic 3"]
        #expect(line(.feeds, c) == LearningLine(area: .feeds, state: .inUse, text: "Puts Topic 1 and Source 1 first; usually skips Topic 3",
                                                detail: ["9 sources and topics noticed · from 318 reads, saves and skips this month"]))
        c.feedOften = []; c.feedSkips = ["Topic 3", "Source 2"]
        #expect(line(.feeds, c).text == "Usually skips Topic 3 and Source 2")
        c.feedOften = ["Topic 1"]; c.feedSkips = []
        c.rules = [.feeds: 2]; c.used = [.feeds: 5]
        #expect(line(.feeds, c).text == "Puts Topic 1 first")
        #expect(line(.feeds, c).detail.last == "2 rules you made · used 5 times")
    }

    @Test func feedsRulesAloneAndBusySourcesHook() {
        var c = counts { $0.rules = [.feeds: 4] }
        #expect(line(.feeds, c) == LearningLine(area: .feeds, state: .listening, text: "Your 4 rules are set · not used yet"))
        c.used = [.feeds: 7]; c.usedThisMonth = [.feeds: 3]
        #expect(line(.feeds, c).text == "Your 4 rules re-ranked 3 items this month")
        // Within-source learning (another branch) fills busySources; until then the row has no such line.
        #expect(!line(.feeds, c).detail.contains { $0.hasPrefix("Busy sources") })
        c.busySources = ["Source 1", "Source 2"]
        #expect(line(.feeds, c).detail.first == "Busy sources: picks the few you read from Source 1 and Source 2")
    }

    @Test func agentsNameWhatTheyKeepQuietOrShow() {
        var c = counts { $0.thumbs = 1 }
        #expect(line(.agents, c) == LearningLine(area: .agents, state: .listening, text: "Listening · 1 thumb so far",
                                                 detail: ["Two the same way change what is shown."]))
        var t = NoiseTeaching()
        for _ in 0..<2 { t.record(agent: "a1", kind: "brief", show: false) }
        for _ in 0..<3 { t.record(agent: "a2", kind: "result", show: true) }
        t.record(agent: "a1", kind: "note", show: true)
        c = LearningCounts()
        c.setAgents(t, names: ["a1": "Agent One", "a2": "Agent Two"])
        #expect(c.thumbs == 6 && c.keptQuiet == ["Agent One's digests"] && c.shown == ["Agent Two's results"])
        #expect(line(.agents, c) == LearningLine(area: .agents, state: .inUse,
                                                 text: "Keeps Agent One's digests quiet; shows Agent Two's results", detail: ["From 6 thumbs"]))
    }

    @Test func writingStates() {
        var c = counts { $0.replies = 3 }
        #expect(line(.writing, c) == LearningLine(area: .writing, state: .listening, text: "Listening · 3 replies so far",
                                                  detail: ["A first style card comes after 5."]))
        c.replies = 6
        #expect(line(.writing, c).detail == ["Waiting for the first style card."])
        c.replies = 14; c.styleCard = true; c.styleFrom = 14
        #expect(line(.writing, c) == LearningLine(area: .writing, state: .inUse, text: "Drafts replies in your style",
                                                  detail: ["Learnt from 14 replies"]))
        c.styleLearning = false
        #expect(line(.writing, c).detail == ["Learnt from 14 replies · not learning more"])
        c = counts { $0.replies = 3; $0.styleLearning = false }
        #expect(line(.writing, c) == LearningLine(area: .writing, state: .notStarted, text: "Not learning how you write."))
    }

    @Test func rulesAreCountedPerAreaWithoutRetiredOrExpired() {
        let now: Timestamp = 1_000_000
        func rule(_ d: RuleDestination, _ key: String, expires: Timestamp? = nil) -> KnowledgeRecord {
            let body = RuleBody.taught(.less, destination: d, targets: [RuleTarget(.source, key: key, label: key)], expires: expires, now: now - 100)
            return KnowledgeRecord.taught(body, now: now - 100)
        }
        let mail = rule(.mail, "a"), quiet = rule(.mail, "e"), brief = rule(.brief, "b"), expired = rule(.brief, "c", expires: now - 10)
        var retired = rule(.feeds, "d"); retired.state = .retired
        var c = LearningCounts()
        c.firedThisMonth = [mail.id: 2, expired.id: 4]
        c.setRules([mail, quiet, brief, expired, retired], fired: [mail.id: 5, quiet.id: 1, expired.id: 9, retired.id: 2], now: now)
        #expect(c.rules == [.mail: 2, .brief: 1])
        #expect(c.used[.mail] == 6 && (c.used[.brief] ?? 0) == 0)
        #expect(c.usedThisMonth[.mail] == 2 && (c.usedThisMonth[.brief] ?? 0) == 0)
        #expect(c.topRule[.mail] == LearnedCopy.sentence(mail) && c.topRule[.brief] == nil)
        #expect(line(.brief, c).state == .listening)
    }

    @Test func feedsCountsTheLastThirtyDaysAndTheNoticedLevel() {
        let now = Date(timeIntervalSince1970: 100 * 86_400)
        let t = Int(now.timeIntervalSince1970)
        var signals: [FeedSignal] = []
        for i in 0..<6 { signals.append(FeedSignal(ts: t - i * 3600, itemID: Int64(i), source: "Source 1", topics: ["Topic 1"], kind: .saved)) }
        for i in 0..<6 { signals.append(FeedSignal(ts: t - i * 3600, itemID: Int64(20 + i), source: "Source 4", topics: [], kind: .disliked)) }
        signals.append(FeedSignal(ts: t - 60, itemID: 9, source: "Source 2", topics: [], kind: .shown))
        signals.append(FeedSignal(ts: t - 40 * 86_400, itemID: 10, source: "Source 3", topics: [], kind: .opened))
        var c = LearningCounts()
        c.setFeeds(signals, now: now)
        #expect(c.feedSignals == 12, "shown and older than 30 days are left out")
        #expect(c.feedNoticed == 3, "Source 1, Topic 1 and Source 4 are past 0.25; a single old open is not")
        #expect(Set(c.feedOften) == ["Source 1", "Topic 1"] && c.feedSkips == ["Source 4"])
        c.setFeeds([], now: now)
        #expect(c.feedSignals == 0 && c.feedNoticed == 0 && c.feedOften.isEmpty, "after a reset the counts go back to nothing")
    }

    @Test func neverTheUntrueLines() {
        let full = counts {
            $0.rules = [.mail: 3, .feeds: 1, .brief: 2, .agents: 1]; $0.used = [.mail: 2, .feeds: 1, .brief: 4, .agents: 1]
            $0.feedSignals = 412; $0.feedNoticed = 3; $0.feedOften = ["Topic 1"]; $0.feedSkips = ["Topic 2"]
            $0.thumbs = 4; $0.keptQuiet = ["Agent One's digests"]; $0.replies = 9; $0.styleCard = true; $0.styleFrom = 9
        }
        let words = [LearningCounts(), full].flatMap { LearningCopy.lines($0).flatMap { [$0.text] + $0.detail } }
            + LearningArea.allCases.map(LearningCopy.help) + [LearningCopy.help, LearningCopy.privacy, LearningCopy.privacyHelp]
        for w in words {
            #expect(!w.contains("%") && !w.lowercased().contains("archive") && !w.contains("smarter") && !w.contains("knows you")
                    && !w.contains("learned") && !w.contains("files newsletters"), "\(w)")
        }
    }
}
