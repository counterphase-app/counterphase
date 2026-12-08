// R2-A: tier naming, same-subject grouping, quick feedback (scope and undo), search operators, the compact row's
// height, and the reminder and shortcut built from a Brief event. Synthetic data only (example.org and friends).

import Testing
import Foundation
import SwiftUI
import AppKit
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

private let now = Timestamp(MailFixtures.now.timeIntervalSince1970)

private func mail(_ id: Int64, from: String = "Case Desk", addr: String = "desk@cases.example.org", subject: String = "Update on your file",
                  minutesAgo: Int, tier: Tier = .new, matters: Bool = true, why: String = "Written to you by a person",
                  category: MailCategory = .other, summary: String = "", snippet: String = "") -> MailItem {
    MailItem(id: id, from: from, addr: addr, subject: subject, ts: now - minutesAgo * 60, unread: tier == .new, category: category,
             matters: matters, why: why, summary: summary, summarised: !summary.isEmpty, snippet: snippet, tier: tier)
}

@Suite struct R2ATierNamingTests {
    @Test func sectionsUseTheNewNamesAndExplainers() {
        #expect(MailPresentation.tabSubtitle == "Sorted by what matters, not by time.")
        #expect(MailPresentation.sectionCopy(.new) == ("Matters now", "What Counterphase thinks deserves you first. Not everything new."))
        #expect(MailPresentation.sectionCopy(.recent) == ("Still relevant", "Seen, important, still in your inbox."))
        #expect(MailPresentation.sectionCopy(.held, count: 12) == ("Held back · 12", "Judged able to wait. Check any time."))
        #expect(MailPresentation.todoPeek.isEmpty && MailPresentation.groupHelp("todo") == "Open requests and pins.")
        #expect(MailPresentation.earlierPeek([]) == "")
        var a = mail(1, minutesAgo: 9 * 1440, tier: .earlier); a.todo = true
        var b = a; b.id = 2; b.subject = "Another"
        #expect(MailPresentation.earlierPeek([a, b]) == "2 open requests")
    }

    @Test func heldHeaderCarriesTheCount() {
        let rows = MailFeed.build(items: MailFixtures.items, expanded: [])
        let head = rows.first { $0.id == "h:rest" }
        let held = MailFixtures.items.filter { $0.later != nil || (!$0.matters && $0.later == nil) }.count
        #expect(head?.count == held && held > 0)
    }

    @Test func tierBadgesNameTheSections() {
        #expect(MailPresentation.tierBadge(mail(1, minutesAgo: 1, tier: .new)) == "Matters now")
        #expect(MailPresentation.tierBadge(mail(1, minutesAgo: 1, tier: .recent)) == "Still relevant")
        #expect(MailPresentation.tierBadge(mail(1, minutesAgo: 1, tier: .heldOld, matters: false)) == "Held back")
    }

    @Test func compactRowsShowTheGistElseTheWhy() {
        let withSummary = mail(1, minutesAgo: 5, summary: "Your completion date moved to Friday. Nothing to sign yet.")
        #expect(MailPresentation.gistLine(for: withSummary) == "Your completion date moved to Friday.")
        #expect(MailPresentation.rowLine(for: withSummary, showWhy: true) == ("Your completion date moved to Friday.", false))
        #expect(MailPresentation.rowLine(for: mail(2, minutesAgo: 5), showWhy: true) == ("Written to you by a person", true))
        #expect(MailPresentation.rowLine(for: mail(2, minutesAgo: 5), showWhy: false).text.isEmpty)
    }
}

@Suite struct R2AGroupingTests {
    @Test func subjectsNormalise() {
        #expect(MailThreads.normalisedSubject("RE: Fwd: [Case 12]  Update on  your file") == "update on your file")
        #expect(MailThreads.normalisedSubject("Update on your file") == "update on your file")
    }

    @Test func sameSenderSameSubjectWithinADayIsOneCard() {
        let items = [mail(2, minutesAgo: 10), mail(1, subject: "Re: Update on your file", minutesAgo: 11),
                     mail(3, from: "Someone Else", addr: "else@example.net", minutesAgo: 12)]
        let rows = MailFeed.build(items: items, expanded: [])
        let cards = rows.filter { if case .card = $0.kind { true } else { false } }
        #expect(cards.map(\.id) == ["i:2", "i:3"])
        #expect(cards.first?.related.map(\.id) == [1])
        let c = MailThreads.Cluster(lead: items[0], earlier: [items[1]])
        #expect(MailThreads.updatesLabel(c, clock: MailFixtures.clock) == "2 updates · 10:20")
    }

    @Test func aDayApartOrAnotherSubjectStaysApart() {
        let items = [mail(2, minutesAgo: 10), mail(1, minutesAgo: 10 + 25 * 60, tier: .recent),
                     mail(4, subject: "Different matter", minutesAgo: 20)]
        let clusters = MailThreads.clusters(items)
        #expect(clusters.count == 3)
        #expect(clusters.allSatisfy { $0.earlier.isEmpty })
    }

    @Test func expandingShowsTheEarlierUpdates() {
        let items = [mail(2, minutesAgo: 10), mail(1, minutesAgo: 70, tier: .recent)]
        let shut = MailFeed.build(items: items, expanded: [])
        #expect(!shut.contains { $0.id.hasPrefix("i:x2:") })
        #expect(!shut.contains { $0.id == "i:1" }, "the earlier mail sits in the card, not again in Still relevant")
        let open = MailFeed.build(items: items, expanded: [MailFeed.threadKey(2)])
        #expect(open.map(\.id).contains("i:x2:1"))
    }

    @MainActor @Test func compactRowKeepsItsHeightWhenSelectedWhileReading() {
        // The bug: selecting a Still relevant row while the reader was open squeezed the text into a tall column.
        for (selected, narrow) in [(false, false), (true, false), (true, true)] {
            // No summary and no why: one line. Two-line rows are covered in MailPeekTests.
            let row = CompactRowView(item: mail(1, from: "A sender with a rather long name", minutesAgo: 5, tier: .recent),
                                     showWhy: false, shape: .solo, selected: selected, narrow: narrow, clock: MailFixtures.clock,
                                     act: { _ in }, later: {})
                .counterphaseTheme()
                .frame(width: 330)
            let host = NSHostingView(rootView: row)
            #expect(host.fittingSize.height == CompactRowView.height(.solo), "selected \(selected), narrow \(narrow)")
        }
    }
}

@MainActor @Suite struct R2AFeedbackTests {
    func model(_ items: [MailItem]) -> (MailViewModel, PreviewMailFeedback) {
        let m = MailViewModel(items: items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let sink = PreviewMailFeedback()
        m.feedbackSink = sink
        return (m, sink)
    }

    @Test func plusAppliesAtOnceForJustThisThenWidens() async {
        let item = mail(1, minutesAgo: 5)
        let (m, sink) = model([item])
        // The chips close after 4 s of wall clock; under a loaded full run this test can take longer than that.
        m.feedbackChipSeconds = 600
        m.giveFeedback(.up, on: item)
        #expect(m.feedbackPrompt?.scope == .item)
        #expect(m.status == "Noted: should be higher · just this · ⌘Z to undo")
        await m.pending?.value
        #expect(await sink.applied.map(\.scope) == [.item])

        #expect(m.handle(.char("2")), "2 picks this sender while the chips show")
        await m.pending?.value
        #expect(m.feedbackPrompt == nil)
        #expect(await sink.undone.map(\.scope) == [.item])
        #expect(await sink.applied.map(\.scope) == [.item, .sender])
        #expect(await sink.applied.last?.sender == "desk@cases.example.org")
    }

    @Test func commandZUndoesTheLastFeedback() async {
        let item = mail(1, minutesAgo: 5, category: .newsletter)
        let (m, sink) = model([item])
        m.giveFeedback(.down, on: item)
        m.chooseFeedbackScope(.kind)
        await m.pending?.value
        #expect(await sink.applied.last?.kind == "newsletter")
        m.undoFeedback()
        await m.pending?.value
        #expect(await sink.undone.last?.scope == .kind)
        #expect(m.status == "Feedback taken back")
        m.undoFeedback()
        await m.pending?.value
        #expect(m.status == "Feedback taken back" || m.status == "No feedback to undo")
    }

    @Test func chipsDefaultToJustThisAfterAWhile() async throws {
        let item = mail(1, minutesAgo: 5)
        let (m, sink) = model([item])
        m.feedbackChipSeconds = 0.05
        m.giveFeedback(.up, on: item)
        for _ in 0..<100 where m.feedbackPrompt != nil { try await Task.sleep(for: .milliseconds(50)) }
        #expect(m.feedbackPrompt == nil)
        #expect(await sink.applied.map(\.scope) == [.item])
        #expect(m.handle(.char("2")) == false, "after the chips go, 2 is the shell's again")
    }

    @Test func heldBackPlusReadsShouldHaveShown() {
        let held = mail(1, minutesAgo: 5, tier: .held, matters: false, why: "")
        #expect(FeedbackCopy.title(.up, held: FeedbackCopy.isHeld(held)) == "Should have shown")
        #expect(FeedbackCopy.title(.up, held: false) == "Should be higher")
        #expect(FeedbackCopy.title(.down, held: true) == "Should not be here")
    }

    @Test func storeFeedbackKeepsScopeAndKindWeights() async throws {
        let store = try CounterphaseStore.inMemory()
        let sink = StoreMailFeedback(store: store, clock: { MailFixtures.now })
        let item = mail(7, minutesAgo: 5, category: .newsletter)

        let justThis = try await sink.apply(.up, scope: .item, to: item)
        let events = try store.feedback()
        #expect(events.last?.kind == "teach_imp" && events.last?.sender == nil && StoreMailFeedback.isItemScoped(events.last!))
        let teaching = try RuntimeStore(store).teachingEvents()
        #expect(teaching.last?.sender == nil, "just this never nudges the sender")
        try await sink.undo(justThis)
        #expect(try store.feedback().last?.kind == "teach_undo")

        let kind = try await sink.apply(.up, scope: .kind, to: item)
        #expect(KindWeights.weights(try store.feedback()) == ["newsletter": 1])
        try await sink.undo(kind)
        #expect(KindWeights.weights(try store.feedback()).isEmpty)

        let sender = try await sink.apply(.down, scope: .sender, to: item)
        #expect(sender.sender == "desk@cases.example.org")
        #expect(try store.feedback().last?.sender == "desk@cases.example.org")
    }

    @Test func kindWeightMovesMailBetweenTiers() {
        var held = mail(1, minutesAgo: 30, tier: .held, matters: false, why: "", category: .newsletter)
        held.unread = true
        let up = KindWeights.apply(1, to: held, now: now)
        #expect(up.matters && up.tier == .new && up.why == KindWeights.upWhy)
        let shown = mail(2, minutesAgo: 30, tier: .new, category: .notification)
        let down = KindWeights.apply(-1, to: shown, now: now)
        #expect(!down.matters && down.tier == .held)
        var pinned = shown; pinned.why = "Pinned"
        #expect(KindWeights.apply(-2, to: pinned, now: now) == pinned, "explicit choices stand")
    }

    @Test func whyHereGivesAtMostThreePlainSignals() {
        var item = mail(1, minutesAgo: 5, why: "Waiting for your reply · send the form")
        item.needs = .reply
        let s = WhySignals.signals(for: item, reasons: ["You replied to 4 of the last 5 from this sender",
                                                        "The subject asks for action or names a deadline", "Addressed to you alone"])
        #expect(s == ["asks for your reply", "you replied to 4 of the last 5 from this sender", "mentions a deadline or asks for action"])
        let m = MailViewModel(items: [item], actions: PreviewMailActions(), clock: MailFixtures.clock)
        m.select("i:1")
        #expect(m.handle(.char("i")))
        #expect(m.whyItemID == 1 && !m.whySignals.isEmpty)
        #expect(m.handle(.escape) && m.whyItemID == nil)
    }
}

@Suite struct R2ASearchTests {
    let items = [
        mail(1, from: "Grace Okafor", addr: "grace@riverside.example.org", subject: "Parents' evening", minutesAgo: 30,
             why: "Asks you to act", snippet: "Book a slot at https://school.example.org/slots"),
        mail(2, from: "Field Notes", addr: "news@fieldnotes.example.net", subject: "Small parks", minutesAgo: 90, tier: .held,
             matters: false, why: "", category: .newsletter),
        mail(3, from: "Case Desk", subject: "Update on your file", minutesAgo: 10, summary: "Your completion date moved to Friday."),
    ]

    @Test func operatorsParse() {
        let q = MailSearchQuery.parse("from:Grace is:held HAS:LINK \"parents evening\" slot")
        #expect(q.from == ["grace"] && q.held && q.hasLink && q.terms == ["parents evening", "slot"])
        #expect(MailSearchQuery.parse("   ").isEmpty)
    }

    @Test func emptyQueryIsEverythingNewestFirst() {
        #expect(MailSearch.results(items, query: .parse("")).map(\.id) == [3, 1, 2])
    }

    @Test func operatorsFilter() {
        #expect(MailSearch.results(items, query: .parse("from:okafor")).map(\.id) == [1])
        #expect(MailSearch.results(items, query: .parse("is:held")).map(\.id) == [2])
        #expect(MailSearch.results(items, query: .parse("has:link")).map(\.id) == [1])
        #expect(MailSearch.results(items, query: .parse("friday")).map(\.id) == [3], "the gist is searched")
        #expect(MailSearch.results(items, query: .parse("asks")).map(\.id) == [1], "the why is searched")
        #expect(MailSearch.results(items, query: .parse("mortgage"), bodyMatches: ["mortgage": [2]]).map(\.id) == [2],
                "body matches come from the index")
    }

    @MainActor @Test func searchModeHeadingAndKeys() async {
        let m = MailViewModel(items: items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        #expect(m.handle(.char("/")))
        #expect(m.isSearching && m.searchFocusRequest == 1)
        await m.pending?.value
        #expect(m.searchHeading == "Everything, newest first" && m.searchResults.count == 3)
        m.setSearch("from:case")
        await m.pending?.value
        #expect(m.searchHeading == "1 result, newest first")
        m.searchFocused = true
        #expect(m.handle(.char("j")) == false, "letters belong to the field")
        #expect(m.handle(.enter) && m.openID == 3)
        #expect(m.handle(.escape) && !m.isSearching)
    }

    @Test func storeIndexFindsBodiesAndLinks() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject) VALUES (1, 'a@example.org', 'acct', 1, 'Case Desk', 'desk@cases.example.org', 'Update')")
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject) VALUES (2, 'b@example.org', 'acct', 2, 'Field Notes', 'news@example.net', 'Parks')")
            try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (1, 'Your remortgage offer is ready: https://portal.example.org/x', 1)")
        }
        let index = StoreMailSearchIndex(store: store)
        #expect(try await index.ids(matching: "remortg") == [1])
        #expect(try await index.ids(matching: "field") == [2], "sender is indexed")
        #expect(try await index.idsWithLinks() == [1])
        try await store.db.write { try $0.execute(sql: "DELETE FROM body WHERE msg_id = 1") }
        #expect(try await index.ids(matching: "remortgage").isEmpty, "a pruned body leaves the index")
        #expect(try await index.ids(matching: "\"").isEmpty)
    }
}

@MainActor @Suite struct R2AEventHandoffTests {
    var london: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }
    var event: BriefEvent {
        BriefEvent(id: "e1:1", title: "Planning with the team", start: now + 23 * 3600, end: now + 24 * 3600, location: "Room 2",
                   calendar: "Work", url: "https://meet.example.org/abc")
    }

    @Test func reminderRequestFromAnEvent() {
        let r = EventReminderRequest.from(event, listID: "home", calendar: london)
        #expect(r.title == "Planning with the team")
        #expect(r.notes == "Work · Room 2 · starts 09:30")
        #expect(r.due == Date(timeIntervalSince1970: TimeInterval(event.start)))
        #expect(r.leadMinutes == 15 && r.alarm == r.due.addingTimeInterval(-900) && r.listID == "home")
        #expect(EventReminderRequest.from(event, leadMinutes: -5, calendar: london).leadMinutes == 0)
    }

    @Test func shortcutURLCarriesTitleAndStart() throws {
        let url = try #require(ShortcutHandoff.url(name: "Wake me", event: event, calendar: london))
        #expect(url.absoluteString == "shortcuts://run-shortcut?name=Wake%20me&input=text&text=Planning%20with%20the%20team%20%C2%B7%202026-12-02%2009:30")
        #expect(ShortcutHandoff.url(name: "  ", event: event, calendar: london) == nil)
    }

    @Test func headingSaysNextUpWithTheDayOnce() {
        let tomorrow = TileHeading.compute(events: [event], reminders: 0, now: now, calendar: london)
        #expect(tomorrow == TileHeading(title: "Next up", subtitle: "Nothing more today", day: "Tomorrow · Wednesday 2 December"))
        var today = event; today.start = now + 3600
        #expect(TileHeading.compute(events: [today, event], reminders: 0, now: now, calendar: london).title == "Today")
        #expect(TileHeading.compute(events: [event], reminders: 1, now: now, calendar: london).title == "Today")
        var later = event; later.start = now + 3 * 86400
        #expect(TileHeading.compute(events: [event, later], reminders: 0, now: now, calendar: london).day == nil)
    }

    @Test func briefRemindsAndRunsTheNamedShortcut() async {
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), calendar: london, now: { MailFixtures.now })
        let handoffs = PreviewEventHandoffs()
        brief.handoffs = handoffs
        brief.beginRemind(event)
        await brief.pending?.value
        #expect(brief.remindingEventID == event.id && brief.reminderLists.count == 2)
        brief.remind(event, leadMinutes: 10, listID: "work")
        await brief.pending?.value
        #expect(handoffs.reminders.first?.leadMinutes == 10 && handoffs.reminders.first?.listID == "work")
        #expect(brief.remindingEventID == nil)

        brief.runShortcut(event)
        #expect(brief.namingShortcutEventID == event.id, "the shortcut name is asked the first time")
        brief.saveShortcutName("Wake me", andRun: event)
        #expect(handoffs.shortcutName == "Wake me" && handoffs.opened.count == 1)
        brief.runShortcut(event)
        #expect(handoffs.opened.count == 2 && brief.namingShortcutEventID == nil)
    }
}
