// R2-B: the presentation-layer extras (why line, service chip, stale codes, trust line) and the smart-action runner's
// privacy rules. Invented mail only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

@MainActor
@Suite struct MailInsightsTests {
    let now = 1_796_117_400

    func item(_ id: Int64 = 1, from: String = "Harbourline Cases", addr: String = "no-reply@harbourline.example.org",
              subject: String = "Case update", why: String = "Written to you by a person", ts: Int? = nil) -> MailItem {
        var it = MailItem(id: id, from: from, addr: addr, subject: subject, ts: ts ?? now - 600, kind: .people, matters: true, why: why)
        (it.tier, it.todo) = Freshness.mail(it, now: now)
        return it
    }

    @Test func aNoteToYourselfOffersNoReplyAndSaysWhatItIs() {
        var note = item(from: "Me", addr: "me@example.org", subject: "Idea for the garden")
        note.noteToSelf = true
        #expect(MailPresentation.categoryLabel(note) == "note to self")
        #expect(MailInsights.replyOffer(note, summary: nil, body: nil).0 == .none)
        let mine = item(from: "Me", addr: "Me@Example.org", subject: "Reading list")
        let owner = OwnerIdentity(names: ["Me"], addresses: ["me@example.org"])
        #expect(MailInsights.replyOffer(mine, summary: nil, body: nil, owner: owner).1.isEmpty, "from one of your own addresses")
    }

    @Test func firmMailIsAServiceNotAPerson() {
        var it = item()
        #expect(MailPresentation.categoryLabel(it) == "person")
        let insight = MailInsights.apply(&it, summary: nil, classifierSender: "person", history: [:], body: nil, now: now)
        #expect(insight.chip == "service")
        #expect(it.why.isEmpty, "no 'Written to you by a person' line")
        var friend = item(from: "Sam Taylor", addr: "sam.taylor@example.net")
        #expect(MailInsights.apply(&friend, summary: nil, classifierSender: "person", history: [:], body: nil, now: now).chip == nil)
        var said = item(from: "Sam Taylor", addr: "updates@example.net")
        let person = MailSummary(summary: "g", senderType: "person", schema: 3)
        #expect(MailInsights.apply(&said, summary: person, classifierSender: nil, history: [:], body: nil, now: now).chip == nil)
    }

    @Test func theGistBecomesTheShownSummaryAndTheWhyIsComposed() {
        var it = item(why: "Asks you to act")
        let s = MailSummary(summary: "Your remortgage case has a new update.", senderType: "service", schema: 3,
                            gist: "Your remortgage case has a new update.", topic: "your remortgage", ask: "check", askText: "check the case")
        let insight = MailInsights.apply(&it, summary: s, classifierSender: nil, history: [:], body: nil, now: now)
        #expect(it.why == "About your remortgage · check the case")
        #expect(it.summary == "Your remortgage case has a new update.")
        #expect(insight.chip == "to do", "the rules' chip survives the why rewrite")
        it.summarised = true
        #expect(MailPresentation.gistLine(for: it) == "Your remortgage case has a new update.")
    }

    @Test func aStaleCodeDropsToHeldBackAndAFreshOneOffersCopy() {
        let body = BodyFacts(text: "Your sign-in code is 482913, valid for 10 minutes.")
        var fresh = item(subject: "Your code", why: "Looks like mail you act on", ts: now - 60)
        let f = MailInsights.apply(&fresh, summary: nil, classifierSender: nil, history: [:], body: body, now: now)
        #expect(fresh.matters && fresh.why == "Sign-in you started 1 min ago")
        #expect(f.actions.primary?.title == "Copy 482913")
        var stale = item(subject: "Your code", why: "Looks like mail you act on", ts: now - 3600)
        let s = MailInsights.apply(&stale, summary: nil, classifierSender: nil, history: [:], body: body, now: now)
        #expect(!stale.matters && stale.tier != .new && s.actions.primary == nil)
    }

    @Test func moneyMailGetsATrustLine() {
        var it = item(addr: "alerts@bank.example.com", subject: "Your statement is ready", why: "Looks like mail you act on")
        let first = MailInsights.apply(&it, summary: nil, classifierSender: "money", history: [:],
                                       body: BodyFacts(text: "Your account statement is ready.", earlierFromDomain: 0), now: now)
        #expect(first.trust == "First mail from this domain: check before signing in")
        var again = item(addr: "alerts@bank.example.com", subject: "Your statement is ready", why: "Looks like mail you act on")
        let known = MailInsights.apply(&again, summary: nil, classifierSender: "money", history: [:],
                                       body: BodyFacts(text: "Your account statement is ready.", earlierFromDomain: 4), now: now)
        #expect(known.trust == "Sender matches earlier mail from example")
    }
}

@MainActor
@Suite struct SmartActionRunnerTests {
    func setup() throws -> (CounterphaseStore, MailViewModel, SmartActionRunner) {
        let store = try CounterphaseStore.inMemory()
        let mail = MailViewModel(items: [], actions: PreviewMailActions())
        let runner = SmartActionRunner(store: store, mail: mail, now: { Date(timeIntervalSince1970: 1_796_117_400) })
        return (store, mail, runner)
    }

    @Test func aDestinationAsksOnceAndTheLogIsContentFree() throws {
        let (store, _, runner) = try setup()
        var asked = 0
        runner.confirm = { _, _ in asked += 1; return false }
        let it = MailItem(id: 1, account: "acct", from: "Harbourline", subject: "Case update", ts: 0)
        let open = SmartAction(.copyLink(URL(string: "https://portal.example.co.uk/case/77?token=secret")!), title: "Copy link")
        runner.run(open, on: it)        // copying stays on this Mac: no question
        #expect(asked == 0)
        let calendar = SmartAction(.addToCalendar, title: "Add to Calendar", destination: "Calendar")
        runner.run(calendar, on: it)    // declined: nothing happens, nothing remembered
        #expect(asked == 1 && !runner.preferences.consented.contains("calendar"))
        runner.confirm = { _, _ in asked += 1; return true }
        #expect(runner.consented(to: calendar) && runner.consented(to: calendar))
        #expect(asked == 2 && runner.preferences.consented == ["calendar"])
        let log = try store.writeLog()
        #expect(log.map(\.action) == ["smart:copy-link"])
        #expect(log.allSatisfy { !$0.action.contains("portal") && !$0.result.contains("secret") && $0.folder.isEmpty && $0.uid == nil })
    }

    @Test func theDotKeyTogglesTheOverflowAndReadOpensTheReader() throws {
        let it = MailItem(id: 7, from: "Garden Letters", subject: "Soil", ts: 1_796_117_000, category: .newsletter, matters: true, tier: .new)
        let mail = MailViewModel(items: [it], actions: PreviewMailActions())
        mail.select(mail.rows.first { $0.item?.id == 7 }!.id)
        #expect(mail.handle(.char(".")) && mail.overflowID == 7)
        #expect(mail.handle(.char(".")) && mail.overflowID == nil)
        mail.openFocusReader(7)
        #expect(mail.openID == 7)
    }

    @Test func markdownHasFrontMatterAndASafeFileName() {
        let it = MailItem(id: 1, from: "Garden \"Letters\"", subject: "Soil: why it matters / part 2", ts: 1_796_117_400)
        let md = SmartActionRunner.markdown(it, text: "Soil matters.\n")
        #expect(md.hasPrefix("---\ntitle: \"Soil: why it matters / part 2\"\nfrom: \"Garden 'Letters'\"\ndate: 2026-12-01\nsource: email\n---"))
        #expect(md.contains("# Soil: why it matters / part 2\n\nSoil matters."))
        #expect(SmartActionRunner.fileName(it) == "2026-12-01 Soil why it matters part 2.md")
    }
}
