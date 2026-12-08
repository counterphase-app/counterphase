// Show and Hold back everywhere in Mail (slice 3, 4 December 2026): What you've taught filters Mail rules by Show, Hold
// back and Reading list (More, Less and Never stay for Feeds, the Brief and Agents), its editor keeps a rule's place,
// and ⇧−, ⇧I and ⇧U no longer teach. In-memory stores and synthetic names; no windows.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore

private let now = Date(timeIntervalSince1970: 1_800_000_000)

@MainActor
private func center() throws -> FeedbackCenter {
    let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
    c.now = { now }
    c.barSeconds = 600
    return c
}

private func list() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 2, itemKey: "l2", sender: "issue@fieldnotes.example.org", senderName: "Field Notes",
                               listId: "fieldnotes.example.org", bulk: true, category: .newsletter, subject: "Issue 12"),
                     sourceName: "Field Notes")
}

private func automated() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 3, itemKey: "a3", sender: "noreply@parcel.example.com", senderName: "Parcel Service",
                               category: .notification, subject: "Your parcel is on its way"))
}

@MainActor @Suite struct MailTeachEverywhereTests {
    @Test func theEffectFilterUsesMailsWordsForMail() throws {
        let c = try center()
        c.teach(.show, on: list(), anchor: "mail:2")
        c.closeBar()
        c.teach(.holdBack, on: automated(), anchor: "mail:3")
        c.closeBar()
        let feed = RuleTarget(.source, key: "feed:9", label: "Harbour Weekly")
        c.give(.more, on: RuleSubject(destination: .feeds, targets: [feed], aliases: [:], person: false, mail: nil, title: "Tides"),
               anchor: "feed:9", group: [feed])
        c.closeBar()
        let stamp = Timestamp(now.timeIntervalSince1970)
        let rows = { (f: TaughtFilter) in f.grouped(c.rules, now: stamp).flatMap(\.1).map(RuleCopy.row) }
        #expect(rows(TaughtFilter(effect: .show)) == ["Show · From Field Notes · in Worth reading"])
        #expect(rows(TaughtFilter(destination: .mail, effect: .holdBack)) == ["Hold back · From Parcel Service"])
        #expect(rows(TaughtFilter(effect: .readingList)).isEmpty)
        #expect(rows(TaughtFilter(effect: .more)) == ["More · Feed · Harbour Weekly"], "More no longer lists Mail's Show rules")
        for line in rows(TaughtFilter(destination: .mail)) {
            #expect(!line.contains("Never") && !line.contains("More") && !line.contains("Less"), "\(line)")
        }
        #expect(TaughtList.effectHelp(.mail) == "Only Show, Hold back or Reading list")
    }

    @Test func theEditorKeepsAndChangesTheRulesPlace() throws {
        let c = try center()
        c.teach(.show, on: list(), anchor: "mail:2")
        c.closeBar()
        let id = try #require(c.rules.first?.id)
        _ = c.edit(id, effect: .more, targets: c.rules[0].targets, destination: .mail, place: .readingList)
        #expect(c.rules.first?.rule?.place == .readingList)
        #expect(RuleCopy.row(c.rules[0]) == "Reading list · From Field Notes")
        _ = c.edit(id, effect: .more, targets: c.rules[0].targets, destination: .mail)
        #expect(c.rules.first?.rule?.place == .readingList, "no place given keeps the rule's own")
        _ = c.edit(id, effect: .never, targets: c.rules[0].targets, destination: .mail, place: .worthReading)
        #expect(c.rules.first?.rule?.place == nil && RuleCopy.row(c.rules[0]) == "Hold back · From Field Notes")
        _ = c.edit(id, effect: .more, targets: c.rules[0].targets, destination: .feeds, place: .mattersNow)
        #expect(c.rules.first?.rule?.place == nil, "places are Mail's alone")
    }

    @Test func shiftKeysNoLongerTeachInMail() throws {
        let c = try center()
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                                 body: { MailFixtures.body($0) })
        mail.taught = c
        mail.open(try #require(MailFixtures.items.first))
        for key in ["_", "I", "U"] {
            #expect(!mail.handle(.char(Character(key))), "⇧\(key) is not Mail's any more")
        }
        #expect(c.rules.isEmpty && c.bar == nil)
        #expect(mail.handle(.char("-")) && c.bar?.mailVerb == .holdBack, "− is the one Hold back key")
        // The thumbs say their keys on hover (+ and −); the footer keeps about five keys and never a ⇧ teaching key.
        #expect(ThumbsCopy.upKey == "+" && ThumbsCopy.downKey == "−")
        let hints = MailViewModel.keyHints.map { $0.0 + " " + $0.1 }
        #expect(!hints.contains { $0.contains("feedback") || $0.contains("⇧") })
        #expect(MailAction.teachMatters.key.isEmpty && MailAction.teachNotMatters.key.isEmpty)
    }
}
