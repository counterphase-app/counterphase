// Questions about a person in the Brief's Ask (7 December 2026, Marc's screenshot: asked about someone whose X posts
// were in Favourite people on X, the answer credited them with an unrelated newsletter). Synthetic fixtures only: a
// favourite person's X card (author "Alex Example", handle @alexex, text naming only the handle) and an unrelated
// newsletter mail. No personal data, no live calls.

import Testing
import Foundation
import Synchronization
import CounterphaseCore
@testable import CounterphaseUI

/// What a fake service saw, from any thread.
final class AskPeopleLog: Sendable {
    let questions = Mutex<[String]>([])
    let items = Mutex<[AskItem]>([])
    let asked = Mutex(false)
}

@MainActor @Suite struct AskPeopleTests {
    static let now = Date(timeIntervalSince1970: 1_796_119_200)

    static var xCard: SocialItem {
        let post = XPost(id: "1", url: URL(string: "https://x.com/alexex/status/1")!, handle: "alexex",
                         time: now.addingTimeInterval(-3 * 3600), text: "Two days on one charge with the new folding phone.")
        let reply = XPost(id: "2", url: URL(string: "https://x.com/alexex/status/2")!, handle: "alexex",
                          time: now.addingTimeInterval(-4 * 3600), kind: .reply, text: "No, the hinge is fine.",
                          context: XPostRef(handle: "dee_example", text: "Does the hinge creak?"))
        var i = SocialItem(id: 201, feedID: 9, creator: "Alex Example", title: "Folding phone review replies", link: nil,
                           published: now.addingTimeInterval(-3 * 3600),
                           text: "• @alexex: Two days on one charge.\n• Reply to @dee_example: No, the hinge is fine.", kind: .topic)
        i.source = .grokResearch
        i.sourceTitle = GrokFavourites.title
        i.x = XFeedPayload(person: XPersonDigest(handle: "alexex", name: "Alex Example", headline: "Folding phone review replies",
                                                 summary: "Battery life and the hinge.", posts: [post, reply]))
        return i
    }

    static var newsletter: MailItem {
        MailItem(id: 301, from: "Chip Chronicle", addr: "email@chipchronicle.example",
                 subject: "Sodium batteries are here. Now what?", ts: Timestamp(now.timeIntervalSince1970 - 20 * 3600),
                 unread: true, category: .newsletter, kind: .content, matters: false,
                 summary: "Sodium-ion cells now ship in products but hold less charge than lithium-ion.", bulk: true)
    }

    static func candidates(_ q: String, feeds: [SocialItem] = [xCard], people: [AskPerson] = []) -> [AskItem] {
        BriefAsk.candidates(q, mail: [newsletter], agenda: [], feeds: feeds, agents: [], trackers: [], now: now, people: people)
    }

    // MARK: Retrieval

    @Test func aPersonsXCardIsFoundByNameAndHandleAndLeads() {
        for q in ["what is Alex Example saying?", "what is @alexex saying?", "what is alexex saying about the phone?"] {
            let found = Self.candidates(q)
            #expect(found.first?.id == "feed:201", "\(q)")
            #expect(found.first?.author == "Alex Example" && found.first?.handles == ["alexex"])
        }
        // The card's text is the labelled posts: whose they are, with the replied-to author named as someone else.
        let card = try! #require(Self.candidates("what is Alex Example saying?").first)
        #expect(card.content.contains("Posts by Alex Example (@alexex) on X"))
        #expect(card.content.contains("[reply to @dee_example"))
        // A one-word lower-case word is never taken for a person; a topical question still finds the newsletter.
        #expect(Self.candidates("anything about sodium batteries?").first?.id == "mail:301")
    }

    @Test func aFavouritesNameFindsTheirHandleEvenWhenTheCardHasNoName() {
        var card = Self.xCard
        card.creator = GrokFavourites.title       // an older row: the feed's name stood in for the author
        card.x?.person?.name = nil
        let people = [AskPerson(name: "Sam Sample", handles: ["@alexex"])]
        let found = Self.candidates("what is Sam Sample posting?", feeds: [card], people: people)
        #expect(found.first?.id == "feed:201")
        #expect(BriefAsk.feedsItems([card], now: Self.now).first?.author != GrokFavourites.title,
                "the feed's name is never credited as a person")
    }

    // MARK: Prompt

    @Test func thePromptNamesEachItemsAuthorAndWhichItemsAreThePersons() throws {
        let items = [Self.candidates("what is Alex Example saying?")[0], MailAsk.item(Self.newsletter)]
        let person = try #require(AskPersonQuery.resolve("what is Alex Example saying?", items: items))
        let fence = UntrustedFence(name: AskScope.brief.fenceName)
        let prompt = AskPrompt.user("what is Alex Example saying?", items: items, now: Self.now, scope: .brief, fence: fence,
                                    person: person)
        #expect(prompt.contains("By: Alex Example (@alexex)"))
        #expect(prompt.contains("From: Chip Chronicle"))
        #expect(prompt.contains("Items by Alex Example: [1]."))
        let fenceStart = try #require(prompt.range(of: fence.start))
        #expect(prompt.range(of: "Items by Alex Example")!.lowerBound < fenceStart.lowerBound, "Counterphase's line is outside the fence")
        #expect(AskScope.brief.system.contains(AskPrompt.attributionRule))
        #expect(AskPrompt.version == "shared-ask-v2")

        let nobody = AskPrompt.user("what is @nobody_here saying?", items: [items[1]], now: Self.now, scope: .brief,
                                    person: AskPersonQuery.resolve("what is @nobody_here saying?", items: [items[1]]))
        #expect(nobody.contains("None of the items below is by @nobody_here"))
    }

    // MARK: Grounding

    @Test func aSentenceCreditingThePersonWithSomeoneElsesItemIsDropped() throws {
        let items = [MailAsk.item(Self.newsletter), Self.candidates("what is Alex Example saying?")[0]]
        let person = try #require(AskPersonQuery.resolve("what is Alex Example saying?", items: items))
        // Marc's answer: the person credited with an unrelated newsletter, and nothing else.
        #expect(AskAttribution.check("In your mail, Alex Example's email discusses sodium-ion batteries. [1]",
                                     items: items, person: person) == nil)
        // A grounded sentence stays; the misattributed one goes, with its citation.
        let mixed = "On X, Alex Example says the phone lasts two days [2]. Alex Example also says sodium cells are here [1]. Separately, a newsletter covers batteries [1]."
        let checked = try #require(AskAttribution.check(mixed, items: items, person: person))
        #expect(checked == "On X, Alex Example says the phone lasts two days [2]. Separately, a newsletter covers batteries [1].")
        // Mixed citations keep the good one.
        #expect(AskAttribution.check("Alex Example says it lasts two days [1, 2].", items: items, person: person)
                == "Alex Example says it lasts two days [2].")
        // An item that quotes the person may be cited about them.
        var quoting = MailAsk.item(Self.newsletter)
        quoting.content = "As Alex Example put it, sodium is coming."
        #expect(AskAttribution.check("Alex Example says sodium is coming [1].", items: [quoting], person: person)
                == "Alex Example says sodium is coming [1].")
    }

    @Test func askNeverShowsAMisattributedAnswerAndSaysNothingFromThePerson() async {
        let m = AskModel(scope: .brief)
        m.now = { Self.now }
        let mail = MailAsk.item(Self.newsletter)
        m.services = AskServices(retrieve: { _ in [mail] }, ask: { _ in
            AsyncThrowingStream { c in c.yield("In your mail, Alex Example's email discusses sodium-ion batteries. [1]"); c.finish() }
        })
        m.services.people = { [AskPerson(name: "Alex Example", handles: ["alexex"])] }
        m.canSearchX = true
        await m.ask("what is Alex Example saying?")
        #expect(m.state == .notFound)
        #expect(m.notFoundText == "Nothing from Alex Example here.")
        #expect(m.lastRequest?.person?.display == "Alex Example")
        // Nothing retrieved at all: the same line, and Search X via Grok is offered.
        m.services.retrieve = { _ in [] }
        await m.ask("what is Alex Example saying?")
        #expect(m.state == .notFound && m.notFoundText == "Nothing from Alex Example here." && m.canSearchX)
        m.clear()
        #expect(m.notFoundText == AskScope.brief.notFoundText)
    }

    @Test func aHandleQuestionAnswersFromTheLocalCardInsteadOfSearchingX() async {
        let m = AskModel(scope: .brief)
        m.now = { Self.now }
        let card = Self.candidates("what is @alexex saying?")
        let log = AskPeopleLog()
        m.services = AskServices(retrieve: { _ in card }, ask: { _ in
            AsyncThrowingStream { c in c.yield("On X, Alex Example says the phone lasts two days [1]."); c.finish() }
        })
        m.services.xSearch = { _ in .unavailable("not in this test") }
        m.canSearchX = true
        await m.ask("what is @alexex saying?")
        guard case .answered(let a) = m.state else { Issue.record("expected an answer, got \(m.state)"); return }
        #expect(a.cited == ["feed:201"] && m.x == nil && log.questions.withLock { $0.isEmpty })
        // Nobody local: still a live X search.
        m.services.retrieve = { _ in [] }
        m.services.xSearch = { q in log.questions.withLock { $0.append(q) }; return .unavailable("not in this test") }
        await m.ask("latest tweets from @jo_example")
        #expect(m.state == .idle && m.x != nil)
    }

    // MARK: Blocked by settings

    @Test func aPersonsBlockedItemsAreNamedInsteadOfAnsweringFromOthers() async {
        var card = Self.xCard
        card.aiBlocked = SourcePolicy.grokBlockedText
        let readable = MailAsk.items([Self.newsletter]) + BriefAsk.feedsItems([card], now: Self.now)
        let line = BriefAsk.blockedPersonLine("what is Alex Example saying?", feeds: [card], readable: readable, now: Self.now)
        #expect(line == "Alex Example's X posts are here, but Ask can't read them while \u{201C}Allow AI summaries and hand-over\u{201D} is off in Settings → Feeds & Podcasts → X (via Grok).")
        #expect(BriefAsk.blockedPersonLine("what is @alexex saying?", feeds: [card], readable: readable, now: Self.now) != nil)
        #expect(BriefAsk.blockedPersonLine("anything about sodium?", feeds: [card], readable: readable, now: Self.now) == nil)
        #expect(BriefAsk.blockedPersonLine("what is Alex Example saying?", feeds: [Self.xCard],
                                           readable: BriefAsk.feedsItems([Self.xCard], now: Self.now), now: Self.now) == nil,
                "readable posts answer as usual")
        #expect(Self.candidates("what is Alex Example saying?", feeds: [card]).allSatisfy { $0.id != "feed:201" })

        let m = AskModel(scope: .brief)
        let log = AskPeopleLog()
        m.services = AskServices(retrieve: { _ in readable }, ask: { _ in log.asked.withLock { $0 = true }; return nil })
        m.services.blockedPerson = { q in BriefAsk.blockedPersonLine(q, feeds: [card], readable: readable, now: Self.now) }
        await m.ask("what is Alex Example saying?")
        #expect(m.state == .blocked(line!) && !log.asked.withLock { $0 } && m.items.isEmpty, "never answered from the newsletter")
    }

    @Test func anItemTurnedOffSinceTheListLoadedNeverReachesTheModel() async {
        let m = AskModel(scope: .brief)
        m.now = { Self.now }
        let card = Self.candidates("what is Alex Example saying?")
        let log = AskPeopleLog()
        m.services = AskServices(retrieve: { _ in card }, loadContent: { items, _ in
            Dictionary(uniqueKeysWithValues: items.map { ($0.id, AskItem.blockedContent) })
        }, ask: { r in log.items.withLock { $0 = r.items }; return nil })
        await m.ask("what is Alex Example saying?")
        #expect(m.state == .notFound && log.items.withLock { $0.isEmpty } && m.notFoundText == "Nothing from Alex Example here.")
    }
}
