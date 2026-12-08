// Apply closes the rule bar at once (7 December 2026: thumbs up, a rule in words, Apply, and the bar stayed open
// 5–10 seconds while the model read the words, then for a further confirmation). The click's rule is already saved;
// the words are read after the bar has gone and refine it ("… · Undo"), or are kept as a note; the Feeds list
// re-ranks off the main actor. A gated fake model and in-memory stores; no windows.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore

private let now = Date(timeIntervalSince1970: 1_800_000_000)

/// A model that answers only when the test opens the gate.
private actor Gate {
    private var open = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func wait() async {
        if open { return }
        await withCheckedContinuation { waiting.append($0) }
    }
    func release() {
        open = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}

private struct GatedParser: RuleParsing {
    let gate: Gate
    var result: RuleParseResult
    func available() async -> Bool { true }
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult {
        await gate.wait()
        return result
    }
}

private func item(_ id: Int64, source: String = "Field Notes") -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: "Ada Fernwood", title: "Story \(id)",
                       link: URL(string: "https://fieldnotes.example.org/\(id)"), published: now.addingTimeInterval(-Double(id) * 600),
                       text: "", kind: .blog, seen: false, gist: "")
    i.sourceTitle = source
    return i
}

@MainActor
private func center(_ parser: (any RuleParsing)?) async throws -> FeedbackCenter {
    let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
    c.now = { now }
    c.barSeconds = 600
    c.confirmSeconds = 600
    if let parser {
        c.parser = parser
        try await Task.sleep(for: .milliseconds(20))        // canType settles
    }
    return c
}

@MainActor @Suite struct RuleApplyClosesTests {
    @Test func applyClosesTheBarBeforeTheModelHasReadTheWords() async throws {
        let gate = Gate()
        let s = item(1).ruleSubject()
        let source = try #require(s.chips.first { $0.kind == .source })
        let c = try await center(GatedParser(gate: gate, result: .rule(RuleParse(effect: .more, targets: [source]))))
        #expect(c.canType)
        var notices: [String] = [], flushed: [Set<RuleDestination>] = []
        c.notice = { _, line in notices.append(line) }
        c.changed = { flushed.append($0) }

        c.give(.more, on: s, anchor: "feed:1")
        let clicked = try #require(c.bar?.recordID)
        c.setText("more from this source please")
        c.applyAndClose()
        // At once: the bar is gone, the click's rule stands, the screens re-sort, and the area says so.
        #expect(c.bar == nil)
        #expect(c.rules.map(\.id) == [clicked])
        #expect(flushed == [[.feeds]])
        #expect(notices.last == FeedbackCenter.savedLine)
        #expect(c.wordsTask != nil, "the model is still reading")

        await gate.release()
        await c.wordsTask?.value
        // The words refined the same rule, in place.
        #expect(c.rules.count == 1)
        let rule = try #require(c.rules.first)
        #expect(rule.targets == [source] && rule.rule?.note == "more from this source please" && rule.origin == .told)
        #expect(notices.last?.hasSuffix(" · Undo") == true && notices.last != FeedbackCenter.savedLine)
        #expect(flushed.count == 2, "the refined rule re-sorts again")
        #expect(c.notes.isEmpty)
        // ⌘Z takes back the click and the words together.
        c.undo()
        #expect(c.rules.isEmpty)
    }

    @Test func anUnsureReadingAfterApplyKeepsTheWordsAsANote() async throws {
        let gate = Gate()
        let s = item(2).ruleSubject()
        let c = try await center(GatedParser(gate: gate, result: .rule(RuleParse(effect: .less, targets: [], sure: false,
                                                                                     alternatives: [[s.chips[0]], [s.chips[1]]]))))
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.give(.less, on: s, anchor: "feed:2")
        c.setText("not so much of this")
        c.applyAndClose()
        #expect(c.bar == nil)
        await gate.release()
        await c.wordsTask?.value
        #expect(c.rules.count == 1, "the click's rule stands")
        #expect(c.notes.count == 1 && notices.last == "I kept your note.")
    }

    @Test func undoBeforeTheReadingArrivesTakesEverythingBack() async throws {
        let gate = Gate()
        let s = item(3).ruleSubject()
        let c = try await center(GatedParser(gate: gate, result: .rule(RuleParse(effect: .more, targets: [s.chips[0]]))))
        c.give(.more, on: s, anchor: "feed:3")
        c.setText("yes, more")
        c.applyAndClose()
        let reading = c.wordsTask
        c.undo()
        await gate.release()
        await reading?.value
        #expect(c.rules.isEmpty, "a late reading never brings an undone rule back")
    }

    @Test func applyWithNoWordsOrNoModelClosesAtOnceToo() async throws {
        let c = try await center(nil)
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.give(.less, on: item(4).ruleSubject(), anchor: "feed:4")
        c.applyAndClose()
        #expect(c.bar == nil && c.rules.count == 1)

        c.give(.less, on: item(5).ruleSubject(), anchor: "feed:5")
        c.setText("too long")
        c.applyAndClose()
        #expect(c.bar == nil && c.notes.count == 1 && notices.last == "I kept your note.")
    }

    @Test func returnOnTheShellTakesTheSamePath() async throws {
        let gate = Gate()
        let s = item(6).ruleSubject()
        let c = try await center(GatedParser(gate: gate, result: .rule(RuleParse(effect: .more, targets: [s.chips[0]]))))
        c.give(.more, on: s, anchor: "feed:6")
        c.setText("more like this")
        #expect(c.handle(.enter))
        #expect(c.bar == nil && c.wordsTask != nil, "Return reads the words after closing, not files them unread")
        await gate.release()
        await c.wordsTask?.value
        #expect(c.rules.first?.rule?.note == "more like this")
    }

    @Test func theBarClosesBeforeTheFeedsListHasReRanked() async throws {
        let c = try await center(nil)
        let social = SocialModel(items: [item(10), item(11, source: "Harbour Weekly"), item(12)], feeds: 3, now: { now })
        social.taught = c
        c.changed = { dests in if dests.contains(.feeds) { social.setRules(c.rules, offMain: true) } }
        func marked() -> Bool {
            social.rows.contains { row in if case .item(let i, _) = row.kind { i.id == 11 && i.taught != nil } else { false } }
        }
        #expect(!marked())

        c.give(.more, on: item(11, source: "Harbour Weekly").ruleSubject(), anchor: "feed:11")
        c.applyAndClose()
        // Closed at once; the ranking runs off the main actor and lands afterwards.
        #expect(c.bar == nil)
        #expect(!marked(), "the list has not been re-ranked yet when the bar closes")
        await social.pendingRank?.value
        #expect(marked())
    }
}
