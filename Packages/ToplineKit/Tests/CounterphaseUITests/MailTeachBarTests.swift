// Mail's Show and Hold back (4 December 2026): one click applies to the chip the table picks, the bar says what happens
// in Mail's own place names, the place is one word to change (Reading list included), a whole kind asks first, the
// reader's bar stays while a row's bar times out, and Undo (or Z) takes it back. In-memory stores; no windows.

import Testing
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore

private let now = Date(timeIntervalSince1970: 1_800_000_000)

@MainActor
private func center(barSeconds: Double = 600) throws -> FeedbackCenter {
    let c = FeedbackCenter(store: KnowledgeStore(try CounterphaseStore.inMemory().db))
    c.now = { now }
    c.barSeconds = barSeconds
    return c
}

private func person() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 1, itemKey: "p1", sender: "ada@reyes.example.org", senderName: "Ada Reyes", subject: "Lunch?"))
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

@MainActor @Suite struct MailTeachBarTests {
    @Test func showOnAListPicksTheListAndWorthReading() throws {
        let c = try center()
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.teach(.show, on: list(), anchor: "mailreader:2")
        let bar = try #require(c.bar)
        #expect(bar.mailVerb == .show && bar.place == .worthReading)
        #expect(bar.selected.count == 1 && bar.selected[0].kind != .item, "the list chip, not just this one")
        #expect(bar.sentence == "Field Notes will show in Worth reading.")
        #expect(c.rules.count == 1 && c.rules[0].effect == .more && c.rules[0].rule?.place == .worthReading)
        #expect(notices.last?.contains("Worth reading") == true)
        for line in [bar.sentence] + notices {
            #expect(!line.contains("Never") && !line.contains("More of") && !line.contains("hidden"))
        }
    }

    @Test func showOnAPersonNamesMattersNow() throws {
        let c = try center()
        c.teach(.show, on: person(), anchor: "mailreader:1")
        #expect(c.bar?.place == .mattersNow)
        #expect(c.bar?.sentence == "Mail from Ada Reyes will show in Matters now.")
    }

    @Test func holdBackOnAPersonIsJustThisOne() throws {
        let c = try center()
        c.teach(.holdBack, on: person(), anchor: "mailreader:1")
        let bar = try #require(c.bar)
        #expect(bar.selected.map(\.kind) == [.item] && bar.place == nil)
        #expect(bar.sentence == "This mail is held back.")
        #expect(c.rules.count == 1 && c.rules[0].effect == .never)
    }

    @Test func thePlaceWordRevisesTheSameRule() throws {
        let c = try center()
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.teach(.show, on: list(), anchor: "mailreader:2")
        let id = try #require(c.bar?.recordID)
        c.setPlace(.readingList)
        #expect(c.bar?.recordID == id && c.rules.count == 1, "one rule, revised")
        #expect(c.rules[0].rule?.place == .readingList)
        #expect(c.bar?.sentence == "Field Notes will go to your Reading list, summarised.")
        #expect(notices.last?.contains("Reading list") == true)
        #expect(MailTeach.row(c.rules[0]) == "Reading list · From Field Notes")
        c.setPlace(.mattersNow)
        #expect(c.rules.count == 1 && c.rules[0].rule?.place == .mattersNow && c.rules[0].rule?.effect == .needsYou)
    }

    @Test func holdingBackAWholeKindAsksFirst() throws {
        let c = try center()
        let s = automated()
        let kind = try #require(s.targets.first { $0.kind == .area || $0.kind == .kind })
        c.teach(.holdBack, on: s, anchor: "mailreader:3", targets: [kind])
        guard case .broadNever(let line) = c.bar?.ask else { Issue.record("expected a question"); return }
        #expect(line.hasPrefix("Hold back all") && line.hasSuffix("?"))
        #expect(c.rules.isEmpty, "nothing applies before the answer")
        c.confirm()
        #expect(c.rules.count == 1 && c.rules[0].effect == .never && c.bar?.ask == nil)
    }

    @Test func theOtherVerbChangesTheRuleAndTheSameSaysAlreadySet() throws {
        let c = try center()
        var notices: [String] = []
        c.notice = { _, line in notices.append(line) }
        c.teach(.show, on: list(), anchor: "mailreader:2")
        c.teach(.show, on: list(), anchor: "mailreader:2")
        #expect(notices.last == "Already set.")
        c.teach(.holdBack, on: list(), anchor: "mailreader:2")
        #expect(c.rules.count == 1 && c.rules[0].effect == .never && c.bar?.place == nil)
    }

    @Test func theReadersBarStaysWhileARowsBarTimesOut() async throws {
        let c = try center(barSeconds: 0.05)
        c.teach(.show, on: list(), anchor: "mailreader:2")
        try await Task.sleep(for: .milliseconds(200))
        #expect(c.bar != nil, "the reader's bar stays until Esc or ✕; the rule is already made")
        #expect(c.rules.count == 1)
        let row = try center(barSeconds: 0.05)
        row.teach(.show, on: list(), anchor: "mail:2")
        for _ in 0..<100 where row.bar != nil { try await Task.sleep(for: .milliseconds(50)) }
        #expect(row.bar == nil && row.rules.count == 1, "a row's bar still closes by itself; the rule stays")
    }

    @Test func undoTakesTheRuleBackAndTellsTheRuntime() throws {
        let c = try center()
        var undone: [[String]] = []
        c.undone = { undone.append($0) }
        c.teach(.show, on: list(), anchor: "mailreader:2")
        c.setPlace(.readingList)
        let id = try #require(c.bar?.recordID)
        c.undo()
        #expect(c.rules.isEmpty && c.bar == nil)
        #expect(undone == [[id]], "the Reading list moves come back too")
    }

    @Test func undoAfterTheBarClosedStillTellsTheRuntime() throws {
        let c = try center()
        var undone: [[String]] = []
        c.undone = { undone.append($0) }
        c.teach(.show, on: list(), anchor: "mailreader:2")
        let id = try #require(c.bar?.recordID)
        c.closeBar()
        #expect(c.rules.count == 1, "Esc and ✕ keep the rule")
        c.undo()
        #expect(c.rules.isEmpty && undone == [[id]])
    }

    @Test func keysPickChipsAndZUndoes() throws {
        let c = try center()
        c.teach(.show, on: person(), anchor: "mailreader:1")
        let chips = try #require(c.bar?.chips)
        #expect(chips.first?.kind == .item)
        #expect(c.handle(.char("1")))
        #expect(c.bar?.selected == [chips[0]] && c.bar?.sentence == "This mail now shows in Matters now.")
        #expect(c.handle(.char("z")))
        #expect(c.rules.isEmpty && c.bar == nil)
    }

    @Test func returnIsDoneTheRuleStaysAndTheReaderMovesOn() throws {
        let c = try center()
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                                 body: { MailFixtures.body($0) })
        mail.taught = c
        c.finished = { mail.teachDone(anchor: $0) }
        let first = try #require(MailFixtures.items.first)
        mail.open(first)
        #expect(mail.handle(.char("-")))
        #expect(c.bar != nil && !c.rules.isEmpty)
        #expect(c.handle(.enter), "Return is Done")
        #expect(c.bar == nil, "the bar goes")
        #expect(!c.rules.isEmpty, "the rule stays")
        #expect(mail.openID == nil, "the reader closes on the mail it was taught on")
        #expect(!c.handle(.enter), "no bar, so Return is not taken")
    }

    @Test func returnWhileTheBarAsksConfirms() throws {
        let c = try center()
        c.teach(.holdBack, on: automated(), anchor: "mail:3", targets: nil)
        if c.bar?.ask != nil {
            #expect(c.handle(.enter))
            #expect(c.bar?.ask == nil)
        }
    }

    @Test func plusInTheReaderAnchorsTheBarThereAndInTheListUnderTheRow() throws {
        let c = try center()
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                                 body: { MailFixtures.body($0) })
        mail.taught = c
        let first = try #require(MailFixtures.items.first)
        mail.open(first)
        #expect(mail.handle(.char("+")))
        #expect(c.bar?.anchor == MailViewModel.barAnchor(first.id, reader: true))
        #expect(c.bar?.mailVerb == .show)
        c.closeBar()
        mail.closeReader()
        let second = try #require(MailFixtures.items.dropFirst().first)
        mail.teachMail(.holdBack, on: second)
        #expect(c.bar?.anchor == MailViewModel.barAnchor(second.id, reader: false))
        #expect(c.bar?.mailVerb == .holdBack)
    }

    @Test func thePillOffersShowOnlyOnHeldMail() {
        var held = MailFixtures.items[0]
        held.id = 901
        held.lane = .held
        held.tier = .held
        held.later = nil
        var reading = held
        reading.id = 902
        reading.lane = .worthReading
        reading.tier = .held
        let mail = MailViewModel(items: [held, reading], actions: PreviewMailActions(), clock: MailFixtures.clock)
        #expect(MailTeachControls.verb(held, in: mail) == .show)
        #expect(MailTeachControls.verb(reading, in: mail) == .holdBack)
        let menu = MailTeachControls.menu(reading, in: mail, act: { _ in }, tell: {}, taught: {}).map(\.title)
        #expect(menu.count == 3 && menu.first == "Always show…" && menu.last == "What Counterphase learnt")
        #expect(menu[1].hasPrefix("Tell"))
        #expect(!menu.contains { $0.contains("Never") || $0.contains("More of") })
    }
}
