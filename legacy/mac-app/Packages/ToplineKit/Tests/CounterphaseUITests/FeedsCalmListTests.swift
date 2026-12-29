// A calmer Feeds list (3 December 2026): one Ask answer at a time that closes with ✕ or Esc; below Favourites and For
// you, one collapsed row per group (by source, topic or type), remembered on this Mac; the two tiers capped with runs
// from one source folded; the reason chip only when it adds something; Quiet. Synthetic feeds only; no network.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, source: String = "Northwind Notes", by creator: String? = nil, hours: Double = 2, kind: FeedURL.Kind = .blog,
                  label: String = "", seen: Bool = false, image: String? = nil) -> SocialItem {
    var i = SocialItem(id: id, feedID: Int64(abs(source.hashValue % 1000)), creator: creator ?? source, title: "Story \(id)",
                       link: URL(string: "https://example.org/\(id)"), published: now.addingTimeInterval(-hours * 3600), text: "", kind: kind,
                       seen: seen)
    i.sourceTitle = source
    i.label = label
    i.image = image.flatMap(URL.init(string:))
    return i
}

/// An Ask service: records each turn and answers from a script (or holds the stream for the test to drive).
@MainActor final class AskScript {
    var turns: [FeedAskRequest] = []
    var pending: [AsyncThrowingStream<String, any Error>.Continuation] = []
    var holding = false
    /// The answer for a turn; by default it cites the first item the model was given.
    var reply: (FeedAskRequest) -> String = { t in "About that [\(t.items.first?.ref ?? 0)]." }

    func services() -> FeedInsightServices {
        FeedInsightServices(ask: { [weak self] turn in
            let (stream, c) = AsyncThrowingStream<String, any Error>.makeStream()
            MainActor.assumeIsolated {
                guard let self else { return }
                self.turns.append(turn)
                if self.holding { self.pending.append(c) } else { c.yield(self.reply(turn)); c.finish() }
            }
            return stream
        })
    }
}

@MainActor @Suite struct FeedsCalmListTests {
    // MARK: Ask: one conversation

    func chat(_ script: AskScript) -> FeedInsightsModel {
        let m = FeedInsightsModel(services: script.services(), now: { FI.now })
        m.debounce = .seconds(3600)
        m.itemsChanged(FI.social(FI.all))
        return m
    }

    @Test func followUpsCarryEarlierAnswersWithStableNumbers() async throws {
        let script = AskScript()
        let m = chat(script)
        // The first answer cites two items, second one first.
        script.reply = { t in "Heavy, say reviewers [\(t.items[1].ref)]. Bright screen [\(t.items[0].ref)]." }
        await m.ask("What are reviewers saying about the Orrery X2?")
        guard case .answered(let first) = m.exchanges.last?.state else { Issue.record("not answered"); return }
        let second = first.cited[1]                      // "the second one" as the reader saw it
        let ref = try #require(m.refs[second])

        script.reply = { _ in "It says the strap hurts after an hour [\(ref)]." }
        await m.ask("Tell me more about the second one")
        let turn = try #require(script.turns.last)
        #expect(turn.history.count == 1 && turn.history[0].question == "What are reviewers saying about the Orrery X2?")
        #expect(turn.history[0].answer.contains("[\(ref)]"), "the earlier answer goes back with its item numbers")
        #expect(turn.history[0].cited[1] == ref, "in the order the reader saw them")
        #expect(FeedAskPrompt.user(turn).contains("2 = [\(ref)]"))
        let back = try #require(turn.items.first { $0.item.id == second })
        #expect(back.ref == ref && back.why == .cited, "a cited item comes back with the same number and its text")
        guard case .answered(let next) = m.exchanges.last?.state else { Issue.record("not answered"); return }
        #expect(next.cited == [second], "the number resolves to the same item in a later turn")
        #expect(next.parts.contains(.cite(1, second)), "on screen, numbered per answer")
        #expect(m.exchanges.count == 2 && m.chatShowing)
    }

    @Test func newChatClearsTheConversationAndItsNumbers() async {
        let script = AskScript()
        let m = chat(script)
        await m.ask("What are reviewers saying about the Orrery X2?")
        #expect(!m.refs.isEmpty)
        m.newChat()
        #expect(m.exchanges.isEmpty && m.refs.isEmpty && m.attached.isEmpty && !m.chatShowing)
        await m.ask("And the Tidewater rail strike?")
        #expect(script.turns.last?.history.isEmpty == true, "nothing from before")
        #expect(script.turns.last?.items.first?.ref == 1, "numbering starts again")

        // New chat while the model writes: nothing appears later.
        script.holding = true
        let asking = Task { await m.ask("What about the Orrery X2 battery?") }
        for _ in 0..<200 where script.pending.isEmpty { await Task.yield() }
        #expect(m.asking)
        m.newChat()
        script.pending.first?.yield("Four hours [1].")
        script.pending.first?.finish()
        await asking.value
        #expect(m.exchanges.isEmpty && !m.asking)
    }

    @Test func closingFoldsTheCardButKeepsTheConversation() async {
        let script = AskScript()
        let social = SocialModel(items: FI.social(FI.all), feeds: 3, now: { FI.now })
        let m = social.insights
        m.services = script.services()
        m.debounce = .seconds(3600)
        m.itemsChanged(social.items)
        await m.ask("What are reviewers saying about the Orrery X2?")
        #expect(m.chatShowing)
        m.setExpanded(true)
        #expect(m.chatExpanded)
        social.setSearch("Orrery")
        #expect(social.handle(.escape))
        #expect(!m.chatShowing && !m.chatExpanded && social.isSearching, "Esc closes the chat before it clears the search")
        #expect(m.exchanges.count == 1, "kept for the session")
        m.openChat()
        #expect(m.chatShowing && m.exchanges.count == 1)
        await m.ask("And the battery?")
        #expect(script.turns.last?.history.count == 1, "reopened, it carries on")
    }

    @Test func askAboutThisItemAddsItsTextToTheConversation() async throws {
        let script = AskScript()
        var items = FI.social(FI.all)
        items[items.firstIndex { $0.id == 32 }!].text = "The canal was dug in 1793 and never held water."
        let social = SocialModel(items: items, feeds: 3, now: { FI.now })
        let m = social.insights
        m.services = script.services()
        m.debounce = .seconds(3600)
        m.itemsChanged(social.items)
        #expect(m.canAttach(32))
        m.attach(32)
        #expect(m.attached == [32] && m.chatShowing && !m.canAttach(32))
        await m.ask("When was it dug?")
        let turn = try #require(script.turns.last)
        let first = try #require(turn.items.first)
        #expect(first.item.id == 32 && first.why == .attached && first.text.contains("1793"))
        #expect(FeedAskPrompt.user(turn).contains("the reader is asking about this item"))
        m.detach(32)
        #expect(m.attached.isEmpty)
    }

    @Test func eachTurnsContextIsCapped() {
        let found = (1...30).map { FeedDigestItem(id: Int64($0), source: "S\($0)", title: "Story \($0)", published: FI.now) }
        let byID = Dictionary(uniqueKeysWithValues: found.map { ($0.id, $0) })
        var next = 0
        let context = FeedAskContext.build(attached: [30, 29, 28, 27, 26], cited: Array(20...25).map(Int64.init), found: found, byID: byID,
                                           text: { "Text of \($0)" }, ref: { _ in next += 1; return next })
        #expect(context.count == FeedAskContext.cap)
        #expect(context.prefix(3).map(\.item.id) == [30, 29, 28] && context.prefix(3).allSatisfy { $0.why == .attached })
        #expect(context[3..<9].map(\.item.id) == [20, 21, 22, 23, 24, 25] && context[3].why == .cited && context[3].text == "Text of 20")
        #expect(context.last?.why == .found && context.last?.text == "", "found items send no extra text")
        #expect(Set(context.map(\.item.id)).count == context.count, "no item twice")
        #expect(FeedAskRetrieval.candidates("Orrery", items: FI.all, now: FI.now).count <= FeedAskRetrieval.cap)
    }

    // MARK: Groups

    func groups(_ rows: [FeedRow]) -> [FeedGroup] { rows.compactMap(\.group) }

    @Test func everythingBelowTheTiersIsOneCollapsedRowPerGroup() {
        let list = [item(1, source: "Tech Desk", hours: 1, image: "https://img.example.org/1.jpg"), item(2, source: "Tech Desk", hours: 5),
                    item(3, source: "Tech Desk", hours: 9, seen: true), item(4, source: "River Diary", hours: 3), item(5, source: "River Diary", hours: 4),
                    item(6, source: "Odd One", hours: 2)]
        let rows = FeedRanking.build(list, favourites: FeedFavourites(), now: now, options: FeedListOptions(grouping: .source))
        #expect(rows.compactMap(\.item).isEmpty, "closed by default")
        let g = groups(rows)
        #expect(g.map(\.key) == ["source:tech desk", "source:river diary", "source:*other"])
        #expect(g.map(\.label) == ["Tech Desk", "River Diary", "Other sources"])
        #expect(g[0].newCount == 2 && g[0].newest == "Story 1" && g[0].ids == [1, 2, 3])
        #expect(g[0].thumbs == [.picture(URL(string: "https://img.example.org/1.jpg")!)])
        #expect(g[0].icon == .source(host: nil, name: "Tech Desk"))

        let open = FeedRanking.build(list, favourites: FeedFavourites(), now: now, options: FeedListOptions(grouping: .source, expanded: ["source:river diary"]))
        #expect(open.compactMap(\.item?.id) == [4, 5], "a click opens it in place")
        let at = open.firstIndex { $0.id == "g:source:river diary" }!
        #expect(open[at + 1].item?.id == 4)
    }

    @Test func groupingByTopicUsesLabelsThenTrendingThenOther() {
        let list = [item(1, source: "Tech Desk", label: "Technology"), item(2, source: "Gadget Bench", label: "technology"),
                    item(3, source: "Coastal Times", hours: 3), item(4, source: "Harbour Radio", hours: 4), item(5, source: "Slow Kitchen", hours: 6)]
        let rows = FeedRanking.build(list, favourites: FeedFavourites(), now: now,
                                     options: FeedListOptions(grouping: .topic, topics: [3: "Tidewater rail strike", 4: "Tidewater rail strike"]))
        let g = groups(rows)
        #expect(g.map(\.label) == ["Technology", "Tidewater rail strike", "Other"])
        #expect(g[0].ids == [2, 1] && g[1].ids == [3, 4] && g[2].ids == [5])
        #expect(g[2].thumbs == [.source(host: nil, name: "Slow Kitchen", hue: FeedTheme.hue(for: "Slow Kitchen"))], "logos stand in for pictures")
    }

    @Test func groupingByType() {
        let list = [item(1, hours: 1, kind: .video), item(2, hours: 2, kind: .podcast), item(3, hours: 3, kind: .blog),
                    item(4, hours: 4, kind: .hackernews), item(5, hours: 5, kind: .post), item(6, hours: 6, kind: .video)]
        let g = groups(FeedRanking.build(list, favourites: FeedFavourites(), now: now, options: FeedListOptions(grouping: .type)))
        #expect(g.map(\.label) == ["To watch", "To listen", "To read", "Posts"], "what you do with it, as on the Brief")
        #expect(g.first { $0.label == "To read" }?.ids == [3, 4], "Hacker News links are to read")
        #expect(g[0].icon == .symbol("play.rectangle"))
    }

    @Test func choicesAreRememberedOnThisMac() throws {
        let name = "feeds-calm-\(UUID().uuidString)"
        let store = try #require(UserDefaults(suiteName: name))
        defer { store.removePersistentDomain(forName: name) }
        let list = [item(1, source: "Tech Desk"), item(2, source: "Tech Desk", hours: 3), item(3, source: "River Diary"), item(4, source: "River Diary", hours: 4)]
        let a = SocialModel(items: list, feeds: 2, now: { now })
        a.listStore = store
        a.activate("g:source:tech desk")
        #expect(a.rows.contains { $0.item?.id == 1 })
        a.setGrouping(.type)
        a.setGrouping(.source)
        a.toggle("tier:favourites")         // session only

        let b = SocialModel(items: list, feeds: 2, now: { now })
        b.listStore = store
        #expect(b.expanded == ["source:tech desk"], "open groups come back; a tier's Show more does not")
        #expect(b.rows.compactMap(\.item?.id) == [1, 2])
        b.setGrouping(.type)
        b.toggleQuiet()
        let c = SocialModel(items: list, feeds: 2, now: { now })
        c.listStore = store
        #expect(c.grouping == .type && c.quiet)
    }

    @Test func revealOpensTheClosedGroupThatHoldsTheItem() {
        let m = SocialModel(items: [item(1, source: "Tech Desk"), item(2, source: "Tech Desk", hours: 3)], feeds: 1, now: { now })
        #expect(!m.rows.contains { $0.item?.id == 2 })
        m.reveal(2)
        #expect(m.selectedID == "i:2" && m.rows.contains { $0.id == "i:2" })
    }

    // MARK: Tiers

    @Test func aRunFromOneSourceFoldsInsideATier() {
        // Six of the first eight favourites are from Novara Media.
        let sources = ["Novara Media", "Novara Media", "Harbour Weekly", "Novara Media", "Novara Media", "Quiet Press", "Novara Media", "Novara Media"]
        let list = sources.enumerated().map { n, s in item(Int64(n + 1), source: s, hours: Double(n + 1)) }
        let favs = FeedFavourites(["Novara Media", "Harbour Weekly", "Quiet Press"])
        let rows = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions())
        let shape = rows.compactMap { r -> String? in
            switch r.kind {
            case .item(let i, _): "\(i.id)"
            case .run(_, let source, let hidden): "+\(hidden) \(source)"
            case .more(let key, let hidden, _): "\(key) \(hidden)"
            default: nil
            }
        }
        #expect(shape == ["1", "3", "6", "2", "+4 Novara Media"], "each favourite source surfaces first, then two shown and 4 more from Novara Media")
        let open = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions(expanded: ["run:favourites:novara media"]))
        #expect(open.compactMap(\.item?.id) == [1, 3, 6, 2, 4, 5, 7, 8], "opened, the folded run opens in place")
        // Three from one source never fold for one.
        let three = FeedRanking.build(Array(list.prefix(4)), favourites: favs, now: now, options: FeedListOptions())
        #expect(!three.contains { if case .run = $0.kind { true } else { false } })
    }

    @Test func favouritesAreCappedAtFiveThenShowMore() {
        let list = (1...9).map { item(Int64($0), source: "Source \($0)", hours: Double($0)) }
        let favs = FeedFavourites(list.map(\.sourceTitle))
        let rows = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions())
        #expect(rows.compactMap(\.item?.id) == [1, 2, 3, 4, 5])
        #expect(rows.last?.kind == .more(key: "tier:favourites", hidden: 4, open: false))
        let open = FeedRanking.build(list, favourites: favs, now: now, options: FeedListOptions(expanded: ["tier:favourites"]))
        #expect(open.compactMap(\.item?.id).count == 9 && open.last?.kind == .more(key: "tier:favourites", hidden: 4, open: true))
        // One left over shows rather than hiding behind "Show 1 more".
        let six = FeedRanking.build(Array(list.prefix(6)), favourites: favs, now: now, options: FeedListOptions())
        #expect(six.compactMap(\.item?.id).count == 6)
        // The model: a click on "Show 4 more" opens it.
        let m = SocialModel(items: list, feeds: 9, now: { now })
        m.favourites = favs
        m.activate("m:tier:favourites")
        #expect(m.rows.compactMap(\.item).count == 9)
    }

    @Test func theReasonChipShowsOnlyWhenItAddsSomething() {
        let favs = FeedFavourites(["Harbour Weekly", "Ana Lopes"])
        let source = item(1, source: "Harbour Weekly")
        var lifted = item(2, source: "Harbour Weekly")
        lifted.lift = FeedLift(text: "Mentions Ben Thompson", name: "Ben Thompson", score: 20)
        let writer = item(3, source: "Quiet Press", by: "Ana Lopes")
        var interest = item(4, source: "Garden Post")
        interest.interest = "gardening"
        let plain = item(5, source: "Daily Gadget")
        let rows = FeedRanking.build([source, lifted, writer, interest, plain], favourites: favs, now: now,
                                     options: FeedListOptions(expanded: ["source:daily gadget", "source:*other"]))
        let reason = { (id: Int64) in rows.first { $0.item?.id == id }?.context?.reason }
        #expect(reason(1) == nil, "the header already says Favourites")
        #expect(reason(2) == "Mentions Ben Thompson")
        #expect(reason(3) == "Favourite writer", "nothing else on the row says why a non-starred source is here")
        #expect(reason(4) == "Touches on gardening")
        #expect(reason(5) == nil)
        #expect(FeedRanking.reason(source, favourites: favs) == "Favourite source", "the reader keeps the full reason")
    }

    // MARK: Quiet

    @Test func quietShowsTheTiersAndClosedGroupsOnly() {
        var ad = item(9, source: "Shop Talk")
        ad.commercial = true
        let list = [item(1, source: "Harbour Weekly"), item(2, source: "Tech Desk"), item(3, source: "Tech Desk", hours: 3), ad]
        let m = SocialModel(items: list, feeds: 3, now: { now })
        m.favourites = FeedFavourites(["Harbour Weekly"])
        m.toggle("source:tech desk")
        #expect(m.rows.contains { $0.id == "h:held" } && m.rows.contains { $0.item?.id == 2 })
        m.toggleQuiet()
        #expect(!m.rows.contains { $0.id == "h:held" }, "no Held back")
        #expect(m.rows.compactMap(\.item?.id) == [1], "only the tiers")
        #expect(m.rows.contains { $0.id == "h:more" } && !m.rows.contains { $0.id == "g:source:tech desk" }, "the rest folded away")
        m.toggleFold(.more)
        #expect(!m.quiet, "opening the rest leaves Quiet")
        #expect(m.expanded.contains("source:tech desk") && m.rows.contains { $0.id == "h:held" })
        #expect(m.rows.compactMap(\.item?.id).contains(2), "the group opened before Quiet is open again")
    }
}
