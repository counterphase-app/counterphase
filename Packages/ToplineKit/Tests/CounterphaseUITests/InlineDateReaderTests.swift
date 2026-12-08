// Inline clickable dates in the readers (8 December 2026): a rendered mail gets its dates ahead as quiet links (plain
// and HTML, existing links and code left alone, the style added to the head), a click on one routes to the date
// popover and nothing else, the popover's choices open Agenda's quick-add card prefilled (never added without Add),
// and a feed article's text links its dates but not inside its links or code. Synthetic mail and articles only.

import Testing
import Foundation
import SwiftUI
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

private let cal = Calendar.current
private let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 8, hour: 10))!

@Suite struct InlineDateMailRenderTests {
    @Test func plainMailDatesBecomeLinks() {
        let doc = MessageRender.plainDocument("Bonjour,\n\nVotre rendez-vous : Mardi, 23.02.2027 à 14:00.\n\nCordialement")
        let out = MessageRender.linkingDates(doc, now: now, sent: nil)
        #expect(MessageRender.isRendered(out))
        #expect(out.contains("<a class=\"cp-date\" href=\"counterphase-date://date?"))
        #expect(out.contains(">Mardi, 23.02.2027 à 14:00</a>"))
        #expect(out.contains(InlineDateHTML.css))
        // The style sits in the head, before any message text.
        #expect(out.range(of: InlineDateHTML.css)!.lowerBound < out.range(of: "<body>")!.lowerBound)
    }

    @Test func htmlMailKeepsItsLinksAndCodeBlocks() {
        let html = """
            <p>Doors open Friday, March 5, 2027 at 8:00 PM.</p>
            <p><a href="https://tickets.example.com/show">Tickets for 12 March 2027</a></p>
            <pre>backup 18.02.2027</pre>
            """
        let parts = MailParts(html: html)
        let doc = MessageRender.document(parts).html
        let out = MessageRender.linkingDates(doc, now: now, sent: nil)
        #expect(out.components(separatedBy: "class=\"cp-date\"").count == 2)     // one date linked
        #expect(out.contains("Tickets for 12 March 2027</a>"))
        #expect(!out.contains("backup <a"))
    }

    @Test func documentsThisProcessDidNotRenderAreLeftAlone() {
        let foreign = "<html><head></head><body>Meet on 12 March 2027</body></html>"
        #expect(MessageRender.linkingDates(foreign, now: now, sent: nil) == foreign)
    }

    @Test func aMailWithoutDatesIsUnchanged() {
        let doc = MessageRender.plainDocument("Thanks, see you soon.")
        #expect(MessageRender.linkingDates(doc, now: now, sent: nil) == doc)
    }

    @Test func injectedMarkupInTheBodyStaysText() {
        let doc = MessageRender.plainDocument("<img src=x onerror=alert(1)> on 12 March 2027 \"><script>x</script>")
        let out = MessageRender.linkingDates(doc, now: now, sent: nil)
        #expect(out.contains("class=\"cp-date\""))
        #expect(!out.contains("<img"))
        #expect(!out.contains("<script>"))
    }
}

@Suite struct InlineDateRoutingTests {
    private let date = InlineDateLink(start: Date(timeIntervalSince1970: 1_803_016_800), allDay: false, text: "23.02.2027 à 14:00")

    @Test func aClickOnADateOpensThePopover() {
        #expect(MessageBodyPolicy.navigation(url: date.url, isMainFrame: true, linkActivated: true, command: false, menuChoice: nil)
                    == .date(date))
        #expect(MessageBodyPolicy.navigation(url: date.url, isMainFrame: true, linkActivated: false, command: false, menuChoice: .here)
                    == .date(date))
    }

    @Test func nothingButAClickDoes() {
        #expect(MessageBodyPolicy.navigation(url: date.url, isMainFrame: true, linkActivated: false, command: false, menuChoice: nil)
                    == .cancel)
        #expect(MessageBodyPolicy.navigation(url: date.url, isMainFrame: true, linkActivated: false, command: false, menuChoice: .copy)
                    == .cancel)
        #expect(MessageBodyPolicy.navigation(url: URL(string: "counterphase-date://date?start=nope")!, isMainFrame: true,
                                             linkActivated: true, command: false, menuChoice: nil) == .cancel)
    }

    @Test func ordinaryLinksAreUnaffected() {
        let u = URL(string: "https://example.com/event")!
        #expect(MessageBodyPolicy.navigation(url: u, isMainFrame: true, linkActivated: true, command: false, menuChoice: nil)
                    == .link(u, .click(command: false)))
    }
}

@Suite struct InlineDateQuickAddTests {
    private let start = cal.date(from: DateComponents(year: 2027, month: 2, day: 23, hour: 14))!

    @Test func mailSourceCleansTheSubject() {
        let source = InlineDateSource.mail(subject: "Re: Fwd: [EXTERNAL] Consultation", from: "Cabinet Example", sent: now)
        #expect(source.title == "Consultation")
        #expect(source.notes == "From the email “Consultation” from Cabinet Example")
        #expect(source.sent == now)
    }

    @Test func articleSourceKeepsWhereItCameFrom() {
        let source = InlineDateSource.article(title: "Spring screenings", source: "Example Cinema",
                                              link: URL(string: "https://cinema.example.com/spring"), published: now)
        #expect(source.title == "Spring screenings")
        #expect(source.notes.contains("Example Cinema"))
        #expect(source.notes.contains("https://cinema.example.com/spring"))
    }

    @Test func draftsForAnEventAndAReminder() {
        let source = InlineDateSource.mail(subject: "Consultation", from: "", sent: nil)
        let link = InlineDateLink(start: start, end: start.addingTimeInterval(5400), allDay: false, text: "")
        let event = InlineDateDraft.make(link, kind: .event, source: source)
        #expect(event.kind == .event && event.title == "Consultation" && event.hasDate && event.hasTime)
        #expect(event.start == start && event.minutes == 90)
        let allDay = InlineDateLink(start: cal.startOfDay(for: start), allDay: true, text: "")
        let reminder = InlineDateDraft.make(allDay, kind: .reminder, source: source)
        #expect(reminder.kind == .reminder && reminder.hasDate && !reminder.hasTime)
        #expect(reminder.isValid)
    }

    @MainActor @Test func choosingOpensTheCardAndAddsNothing() {
        let quick = QuickAddModel(interpreter: NoQuickAddInterpreter(), writer: nil, settings: MemoryQuickAddSettings(), now: { now })
        let source = InlineDateSource.mail(subject: "Re: Consultation", from: "Cabinet Example", sent: now)
        quick.present(InlineDateDraft.make(InlineDateLink(start: start, allDay: false, text: ""), kind: .event, source: source))
        #expect(quick.phase == .confirming)
        #expect(quick.draft?.title == "Consultation")
        #expect(quick.draft?.start == start)
        quick.cancel()
        #expect(quick.phase == .idle)
    }

    @Test func calendarFallbackIsOneEvent() {
        let source = InlineDateSource.mail(subject: "Concert; tickets, row 4", from: "", sent: nil)
        let ics = InlineDateDraft.ics(InlineDateLink(start: start, allDay: false, text: ""), source: source, stamp: now)
        #expect(ics.components(separatedBy: "BEGIN:VEVENT").count == 2)
        #expect(ics.contains("SUMMARY:Concert\\; tickets\\, row 4"))
        #expect(ics.contains("DTEND:"))
    }
}

@Suite struct InlineDateArticleTests {
    @MainActor @Test func articleTextLinksDatesButNotLinksOrCode() {
        let runs = [ArticleRun("The screening is on 12 March 2027. "),
                    ArticleRun("Book for 14 March 2027", link: URL(string: "https://cinema.example.com")),
                    ArticleRun(" or run "), ArticleRun("cron 18.02.2027", code: true)]
        var out = AttributedString(runs.map(\.text).joined())
        ArticleText.linkDates(&out, runs: runs, sent: nil, tint: .purple, now: now)
        let dateLinks = out.runs.compactMap { $0.link }.filter(InlineDateLink.isDateLink)
        #expect(dateLinks.count == 1)
        let linked = out.runs.first { $0.link.map(InlineDateLink.isDateLink) == true }.map { String(out[$0.range].characters) }
        #expect(linked == "12 March 2027")
    }

    @MainActor @Test func textWithoutDatesIsUntouched() {
        let runs = [ArticleRun("Nothing scheduled here.")]
        var out = AttributedString("Nothing scheduled here.")
        ArticleText.linkDates(&out, runs: runs, sent: nil, tint: .purple, now: now)
        #expect(out.runs.allSatisfy { $0.link == nil })
    }
}
