// The owner's report of 7 December 2026 (Feeds reader): a thumbs down left the article in the list, and the note "not
// interested in royal family that much" ended behind a greyed-out "Save rule". Now a thumbs down takes the item off
// its list at once (Undo brings it back), a topic named in the words applies at once with a sentence, anything else
// the words name is a one-click chip, and nothing waits behind a disabled button. In-memory stores, synthetic items.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore
import CounterphaseMail

private struct NoteParser: RuleParsing {
    var result: RuleParseResult
    func available() async -> Bool { true }
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult { result }
}

private func article(_ id: Int64, source: String = "Northgate Weekly", writer: String = "Sam Example") -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: writer, title: "Estate charges a clinic rent \(id)",
                       link: URL(string: "https://example.org/a/\(id)"), published: MailFixtures.now.addingTimeInterval(-Double(id) * 600),
                       text: "", kind: .blog, seen: false)
    i.sourceTitle = source
    return i
}

@MainActor
private func wired(_ social: SocialModel, brief: BriefModel? = nil, parser: (any RuleParsing)? = nil) async throws -> FeedbackCenter {
    let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
    c.now = { MailFixtures.now }
    c.barSeconds = 600
    c.confirmSeconds = 600
    c.itemLeaves = { anchor in
        if anchor.hasPrefix("brief:") { return brief?.leaveOnThumbsDown(anchor: anchor) ?? false }
        return social.leaveOnThumbsDown(anchor: anchor)
    }
    c.itemReturns = { anchor in
        if anchor.hasPrefix("brief:") { brief?.returnAfterThumbsDown(anchor: anchor) } else { social.returnAfterThumbsDown(anchor: anchor) }
    }
    social.taught = c
    brief?.taught = c
    if let parser {
        c.parser = parser
        try await Task.sleep(for: .milliseconds(20))
    }
    return c
}

@MainActor @Suite struct ThumbsDownLeavesTests {
    let royal = RuleTarget(.topic, key: "royal family", label: "royal family")

    func feeds() -> SocialModel {
        SocialModel(items: [article(1), article(2), article(3)], feeds: 3, now: { MailFixtures.now })
    }

    @Test func aThumbsDownInTheReaderRemovesTheItemAndOpensTheNextUntilUndo() async throws {
        let social = feeds()
        let c = try await wired(social)
        social.select("i:1")
        #expect(social.openID == 1)
        social.like(article(1), false)                      // the reader's thumbs down
        #expect(!social.items.contains { $0.id == 1 }, "it left Feeds at once, with the bar still open")
        #expect(social.openID != nil && social.openID != 1, "the reader moved to the next item")
        let bar = try #require(c.bar)
        #expect(bar.left && bar.recordID != nil && bar.effect == .less)
        #expect(FeedbackLeftCopy.line(bar) == "‘Estate charges a clinic rent 1’ left Feeds.")
        #expect(!bar.alsoChips.isEmpty && bar.alsoChips.allSatisfy { $0.kind != .item },
                "Also less of offers the item's other targets, never the item itself")
        #expect(bar.alsoChips.contains { $0.label == "Northgate Weekly" })
        c.undo()
        #expect(social.items.contains { $0.id == 1 }, "Undo brings it back")
        #expect(social.openID == 1)
        #expect(c.rules.isEmpty)
    }

    @Test func neverAndARowThumbsDownLeaveToo_butMoreDoesNot() async throws {
        let social = feeds()
        let c = try await wired(social)
        social.never(article(2), reader: false)
        #expect(!social.items.contains { $0.id == 2 })
        c.closeBar()
        social.like(article(3), true, reader: false)
        #expect(social.items.contains { $0.id == 3 }, "More keeps it")
        #expect(c.bar?.left == false)
    }

    @Test func switchingTheBarToMoreBringsTheItemBack() async throws {
        let social = feeds()
        let c = try await wired(social)
        social.like(article(1), false)
        #expect(!social.items.contains { $0.id == 1 })
        c.setEffect(.more)
        #expect(social.items.contains { $0.id == 1 })
        #expect(c.bar?.left == false)
    }

    @Test func zAfterTheBarClosedStillBringsTheItemBack() async throws {
        let social = feeds()
        let c = try await wired(social)
        social.like(article(1), false)
        c.closeBar()
        #expect(!social.items.contains { $0.id == 1 })
        social.undoLast()                                    // ⌘Z in Feeds
        #expect(social.items.contains { $0.id == 1 })
        #expect(c.rules.isEmpty)
    }

    /// The owner's case: "not interested in royal family that much" names a topic the model offered. It applies at once,
    /// with a sentence written by code and Undo; no question, no disabled Save.
    @Test func aTopicNamedInTheNoteAppliesAtOnceWithASentence() async throws {
        let social = feeds()
        let c = try await wired(social, parser: NoteParser(result: .rule(RuleParse(effect: .less, targets: [], inferredTargets: [royal]))))
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        social.like(article(1), false)
        c.setText("not interested in royal family that much")
        await c.submitText()
        let bar = try #require(c.bar)
        #expect(bar.ask == nil, "no preview, nothing to enable")
        #expect(c.rules.count == 1 && c.rules[0].targets == [royal] && c.rules[0].effect == .less && c.rules[0].origin == .told)
        #expect(c.rules[0].rule?.note == "not interested in royal family that much")
        guard case .understood(let sentence) = bar.heard else { Issue.record("expected an understood reading"); return }
        #expect(sentence.contains("royal family") && bar.note == sentence)
        #expect(bar.alsoChips.contains(royal) && bar.fromNote(royal) && bar.isSelected(royal))
        #expect(notices.last?.hasSuffix("· Undo") == true)
        #expect(!social.items.contains { $0.id == 1 }, "the article stays gone")
        c.undo()
        #expect(c.rules.isEmpty && social.items.contains { $0.id == 1 })
    }

    /// A writer named only in words is never saved unasked: it is a one-click chip, the bar says so, and Return on the
    /// same words applies it.
    @Test func aWriterNamedInWordsIsAOneClickChipAndReturnAppliesIt() async throws {
        let social = feeds()
        let writer = RuleTarget(.author, key: "Lee Other", label: "Lee Other")
        let c = try await wired(social, parser: NoteParser(result: .rule(RuleParse(effect: .less, targets: [], inferredTargets: [writer]))))
        social.like(article(1), false)
        c.setText("less from Lee Other")
        await c.submitText()
        #expect(c.bar?.ask == nil)
        #expect(c.bar?.heard == .unsure)
        #expect(c.bar?.note.contains("Lee Other") == true, "it says how to apply it")
        #expect(c.rules.count == 1 && c.rules[0].targets.first?.kind == .item, "only the thumbs down's own rule so far")
        await c.submitText()                                 // Return again on the same words
        #expect(c.rules.count == 1 && c.rules[0].targets == [writer])
        if case .understood = c.bar?.heard {} else { Issue.record("expected the sentence") }
    }

    @Test func aSuggestedChipAppliesInOneClick() async throws {
        let social = feeds()
        let writer = RuleTarget(.author, key: "Lee Other", label: "Lee Other")
        let c = try await wired(social, parser: NoteParser(result: .rule(RuleParse(effect: .less, targets: [], inferredTargets: [writer, royal]))))
        social.like(article(1), false)
        c.setText("less royal family, less Lee Other")
        await c.submitText()
        // The topic applied at once; the writer waits as a chip, one click away.
        #expect(c.rules.count == 1 && c.rules[0].targets == [royal])
        #expect(c.bar?.suggested == [writer, royal])
        c.applySuggested(writer)
        #expect(c.rules.count == 1 && c.rules[0].targets == [writer])
        #expect(c.bar?.isSelected(writer) == true)
    }

    @Test func saveIsNeverDisabledWithoutSayingWhy() {
        // The preview a model reading could once leave behind now names what to do in words, never "choose a target".
        let p = RulePreview(effect: .less, destination: .feeds, targets: [], inferredTargets: [royal])
        #expect(!p.summary.contains("choose a target below"))
    }

    @Test func aChipInTheDockTakesItsNumberFromAlsoLessOf() async throws {
        let social = feeds()
        let c = try await wired(social)
        social.like(article(1), false)
        let first = try #require(c.bar?.alsoChips.first)
        #expect(c.handle(.char("1")))
        #expect(c.rules.count == 1 && c.rules[0].targets == [first])
        #expect(!social.items.contains { $0.id == 1 }, "a retarget does not bring it back")
    }
}

@MainActor @Suite struct ThumbsDownOnTheBriefTests {
    @Test func aFeedPickLeavesTheBriefAtOnceAndUndoBringsItBack() async throws {
        let now = MailFixtures.now
        let social = SocialModel(items: [article(1), article(2), article(3)], feeds: 3, now: { now })
        let b = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        social.favourites = FeedFavourites(["Northgate Weekly"])
        b.feeds = social
        b.repickFeeds()
        let c = try await wired(social, brief: b)
        let id = try #require(b.feedPicks.first?.item.id)
        b.give(.less, onFeed: try #require(social.items.first { $0.id == id }))
        #expect(!b.feedPicks.contains { $0.item.id == id }, "it left the Brief with the bar open")
        #expect(c.bar?.left == true && c.bar?.destination == .brief)
        #expect(social.items.contains { $0.id == id }, "Feeds keeps it (a Brief rule)")
        c.undo()
        #expect(b.feedPicks.contains { $0.item.id == id })
    }

    @Test func aTopicNoteOnTheBriefAppliesAtOnceToo() async throws {
        let now = MailFixtures.now
        let social = SocialModel(items: [article(1), article(2)], feeds: 2, now: { now })
        let b = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        social.favourites = FeedFavourites(["Northgate Weekly"])
        b.feeds = social
        b.repickFeeds()
        let royal = RuleTarget(.topic, key: "royal family", label: "royal family")
        let c = try await wired(social, brief: b, parser: NoteParser(result: .rule(RuleParse(effect: .less, targets: [], inferredTargets: [royal]))))
        let id = try #require(b.feedPicks.first?.item.id)
        b.give(.less, onFeed: try #require(social.items.first { $0.id == id }))
        c.setText("not interested in royal family that much")
        await c.submitText()
        #expect(c.rules.count == 1 && c.rules[0].destination == .brief && c.rules[0].targets == [royal])
        if case .understood = c.bar?.heard {} else { Issue.record("expected the sentence") }
        #expect(!b.feedPicks.contains { $0.item.id == id })
    }
}

@MainActor @Suite struct ThumbsDownInMailTests {
    /// Mail has no topics to match: a topic in the words is a chip there, never a dead rule said to be applied.
    @Test func aTopicNoteInMailIsAChipNotADeadRule() async throws {
        let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
        c.now = { MailFixtures.now }
        c.barSeconds = 600
        let royal = RuleTarget(.topic, key: "royal family", label: "royal family")
        c.parser = NoteParser(result: .rule(RuleParse(effect: .less, targets: [], inferredTargets: [royal])))
        try await Task.sleep(for: .milliseconds(20))
        let mail = try #require(MailFixtures.items.first)
        var moved: [TaughtMailMove] = []
        c.mailTaught = { moved += $0 }
        c.teach(.holdBack, on: c.subject(for: mail), anchor: "mailreader:\(mail.id)")
        #expect(!moved.isEmpty, "Hold back moves the mail at once, not when the bar closes")
        c.setText("not interested in royal family")
        await c.submitText()
        #expect(c.bar?.ask == nil && c.bar?.heard == .unsure && c.bar?.suggested == [royal])
        #expect(c.rules.count == 1 && !c.rules[0].targets.contains(royal))
    }
}
