// Inline clickable dates, pure parts: dates ahead found in English and French text (the dotted European form with its
// weekday and time), past dates, pure times, addresses and quoted header lines left alone, relative words only in
// fresh text, the link's round trip, the title cleaner, and the HTML linker (existing links, code blocks and escaping
// kept intact; nothing a sender wrote becomes markup). Synthetic text only.
//
// NSDataDetector resolves dates in the Mac's own time zone, so the expectations use `Calendar.current`.

import Foundation
import Testing
@testable import CounterphaseCore

private let cal = Calendar.current
/// Tuesday 8 December 2026, 10:00 on this Mac.
private let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 8, hour: 10))!

private func parts(_ d: Date) -> DateComponents { cal.dateComponents([.year, .month, .day, .hour, .minute], from: d) }

@Suite struct InlineDateDetectorTests {
    @Test func frenchDottedDateWithItsWeekday() throws {
        let found = InlineDateDetector.detect(in: "Votre rendez-vous : Jeudi, 18.02.2027. Merci.", now: now)
        let d = try #require(found.first)
        #expect(found.count == 1)
        #expect(d.text == "Jeudi, 18.02.2027")
        #expect(d.allDay)
        let p = parts(d.start)
        #expect(p.year == 2027 && p.month == 2 && p.day == 18 && p.hour == 0)
    }

    @Test func frenchDottedDateWithATime() throws {
        let text = "Consultation : Mardi, 23.02.2027 à 14:00 au cabinet."
        let d = try #require(InlineDateDetector.detect(in: text, now: now).first)
        #expect(d.text == "Mardi, 23.02.2027 à 14:00")
        #expect(!d.allDay)
        let p = parts(d.start)
        #expect(p.year == 2027 && p.month == 2 && p.day == 23 && p.hour == 14 && p.minute == 0)
        #expect((text as NSString).substring(with: d.range) == d.text)
    }

    @Test func germanAndShortYearDottedForms() throws {
        let d = try #require(InlineDateDetector.detect(in: "Termin am 18.02.27 um 9h30", now: now).first)
        let p = parts(d.start)
        #expect(p.year == 2027 && p.month == 2 && p.day == 18 && p.hour == 9 && p.minute == 30)
        #expect(!d.allDay)
    }

    @Test func aWordBeforeTheDateThatIsNotAWeekdayStaysOut() throws {
        let d = try #require(InlineDateDetector.detect(in: "Invoice 18.02.2027", now: now).first)
        #expect(d.text == "18.02.2027")
    }

    @Test func impossibleDottedDatesAndVersionNumbersAreIgnored() {
        #expect(InlineDateDetector.detect(in: "Due 31.02.2027", now: now).isEmpty)
        #expect(InlineDateDetector.detect(in: "Version 1.2.3 and build 12.13.2027", now: now).isEmpty)
        #expect(InlineDateDetector.detect(in: "Order 12.03.2027-4455", now: now).isEmpty)
    }

    @Test func englishDatesWithAndWithoutTimes() throws {
        let text = "The film opens on 12 March 2027. Concert: Friday, March 5, 2027 at 8:00 PM."
        let found = InlineDateDetector.detect(in: text, now: now)
        #expect(found.count == 2)
        let film = try #require(found.first)
        #expect(film.allDay)
        #expect(parts(film.start).month == 3 && parts(film.start).day == 12)
        let concert = try #require(found.last)
        #expect(!concert.allDay)
        #expect(parts(concert.start).hour == 20)
    }

    @Test func frenchWrittenOutDate() throws {
        let d = try #require(InlineDateDetector.detect(in: "Rendez-vous le jeudi 18 février 2027 à 14h30.", now: now).first)
        #expect(!d.allDay)
        let p = parts(d.start)
        #expect(p.month == 2 && p.day == 18 && p.hour == 14 && p.minute == 30)
    }

    @Test func pastDatesAreIgnoredButYesterdayStillCounts() {
        #expect(InlineDateDetector.detect(in: "We met on 3 March 2025 and on 01.06.2026.", now: now).isEmpty)
        // An all-day date yesterday is still within a day.
        #expect(InlineDateDetector.detect(in: "Posted 07.12.2026", now: now).count == 1)
        #expect(InlineDateDetector.detect(in: "Posted 05.12.2026", now: now).isEmpty)
    }

    @Test func pureTimesAreNotDates() {
        #expect(InlineDateDetector.detect(in: "Doors at 14:00, food at 7pm.", now: Date(), sent: Date()).isEmpty)
    }

    @Test func datesInsideAddressesAreLeftAlone() {
        #expect(InlineDateDetector.detect(in: "See https://example.com/2027/03/05/event and www.example.org/18.02.2027", now: now).isEmpty)
    }

    @Test func quotedHeaderLinesAreLeftAlone() {
        let text = """
            Sounds good.

            Sent: Monday, 15 March 2027 10:00
            Date: 16.03.2027
            On Tue, 16 Mar 2027 at 09:12, Sam Example wrote:
            Le mar. 16 mars 2027 à 09:12, Sam Example a écrit :
            """
        #expect(InlineDateDetector.detect(in: text, now: now).isEmpty)
    }

    @Test func relativeWordsCountOnlyInFreshText() {
        let real = Date()
        #expect(InlineDateDetector.detect(in: "Shall we meet tomorrow at 10?", now: real, sent: real.addingTimeInterval(-3600)).count == 1)
        #expect(InlineDateDetector.detect(in: "Shall we meet tomorrow at 10?", now: real, sent: real.addingTimeInterval(-5 * 86_400)).isEmpty)
        #expect(InlineDateDetector.detect(in: "Shall we meet tomorrow at 10?", now: real, sent: nil).isEmpty)
    }

    @Test func aTimeRangeKeepsItsEnd() throws {
        let d = try #require(InlineDateDetector.detect(in: "Workshop on 12 March 2027 2pm-4pm", now: now).first)
        #expect(!d.allDay)
        let end = try #require(d.end)
        #expect(end.timeIntervalSince(d.start) == 7200)
        #expect(d.link.minutes == 120)
    }

    @Test func capsTheNumberOfDates() {
        let text = (1...28).map { "Item \($0): \(String(format: "%02d", $0)).02.2027" }.joined(separator: "\n")
        #expect(InlineDateDetector.detect(in: text, now: now, limit: 5).count == 5)
    }

    @Test func emptyAndPunctuationOnlyText() {
        #expect(InlineDateDetector.detect(in: "", now: now).isEmpty)
        #expect(InlineDateDetector.detect(in: " — … ", now: now).isEmpty)
    }
}

@Suite struct InlineDateLinkTests {
    @Test func roundTripsThroughItsURL() throws {
        let start = cal.date(from: DateComponents(year: 2027, month: 2, day: 23, hour: 14))!
        let link = InlineDateLink(start: start, end: start.addingTimeInterval(5400), allDay: false, text: "Mardi, 23.02.2027 à 14:00")
        #expect(link.url.scheme == "counterphase-date")
        let back = try #require(InlineDateLink(url: link.url))
        #expect(back == link)
        #expect(back.minutes == 90)
    }

    @Test func refusesOtherSchemesAndBadValues() {
        #expect(InlineDateLink(url: URL(string: "https://example.com/?start=1800000000")!) == nil)
        #expect(InlineDateLink(url: URL(string: "counterphase-date://date?start=abc")!) == nil)
        #expect(InlineDateLink(url: URL(string: "counterphase-date://date")!) == nil)
        #expect(InlineDateLink(url: URL(string: "counterphase-date://date?start=-5")!) == nil)
        // An end before the start is dropped, not trusted.
        let link = InlineDateLink(url: URL(string: "counterphase-date://date?start=1800000000&end=1700000000&all=0")!)
        #expect(link?.end == nil)
    }

    @Test func readsAsABritishLine() {
        var london = Calendar(identifier: .gregorian)
        london.timeZone = TimeZone(identifier: "Europe/London")!
        let start = london.date(from: DateComponents(year: 2027, month: 2, day: 23, hour: 14))!
        #expect(InlineDateLink(start: start, allDay: false, text: "").line(calendar: london) == "Tue 23 Feb 2027 · 14:00")
        #expect(InlineDateLink(start: start, end: start.addingTimeInterval(7200), allDay: false, text: "").line(calendar: london)
                    == "Tue 23 Feb 2027 · 14:00–16:00")
        let day = london.startOfDay(for: start)
        #expect(InlineDateLink(start: day, allDay: true, text: "").line(calendar: london) == "Tue 23 Feb 2027 · all day")
    }
}

@Suite struct InlineDateTitleTests {
    @Test func stripsReplyForwardAndExternalTags() {
        #expect(InlineDateTitle.clean("Re: Fwd: [EXTERNAL] Dinner at the river") == "Dinner at the river")
        #expect(InlineDateTitle.clean("RE: RE: TR: Rendez-vous chez le dentiste") == "Rendez-vous chez le dentiste")
        #expect(InlineDateTitle.clean("FW:  [External]   Quarterly review") == "Quarterly review")
        #expect(InlineDateTitle.clean("AW: Termin") == "Termin")
        #expect(InlineDateTitle.clean("Re[2]: Tickets") == "Tickets")
    }

    @Test func keepsTitlesThatOnlyLookAlike() {
        #expect(InlineDateTitle.clean("Reading group") == "Reading group")
        #expect(InlineDateTitle.clean("Frenchtown fair") == "Frenchtown fair")
    }

    @Test func fallsBackAndShortens() {
        #expect(InlineDateTitle.clean("Re: ", fallback: "From your mail") == "From your mail")
        #expect(InlineDateTitle.clean(String(repeating: "word ", count: 60)).count <= 120)
    }
}

@Suite struct InlineDateHTMLTests {
    private func doc(_ body: String) -> String { "<html><head><style>p{}</style></head><body>\(body)</body></html>" }

    @Test func wrapsADateInAQuietLink() {
        let out = InlineDateHTML.link(doc("<p>Rendez-vous : Mardi, 23.02.2027 à 14:00.</p>"), now: now)
        #expect(out.count == 1)
        #expect(out.html.contains("<a class=\"cp-date\" href=\"counterphase-date://date?start="))
        #expect(out.html.contains(">Mardi, 23.02.2027 à 14:00</a>."))
        #expect(out.html.hasPrefix("<html><head><style>p{}</style></head><body><p>Rendez-vous : "))
    }

    @Test func leavesExistingLinksAndCodeAlone() {
        let html = doc("<p><a href=\"https://example.com\">Book for 12 March 2027</a></p><pre>run 18.02.2027</pre><code>18.02.2027</code>")
        let out = InlineDateHTML.link(html, now: now)
        #expect(out.count == 0)
        #expect(out.html == html)
    }

    @Test func plainMailInAPreIsLinked() {
        let html = doc("<pre>See you Jeudi, 18.02.2027\n&gt; quoted</pre>")
        let out = InlineDateHTML.link(html, now: now, linkPre: true)
        #expect(out.count == 1)
        #expect(out.html.contains(">Jeudi, 18.02.2027</a>\n&gt; quoted</pre>"))
    }

    @Test func textIsEscapedAgainSoNothingBecomesMarkup() {
        let html = doc("<p>&lt;script&gt;alert(1)&lt;/script&gt; on 12 March 2027 &amp; \"more\"</p>")
        let out = InlineDateHTML.link(html, now: now)
        #expect(out.count == 1)
        #expect(!out.html.contains("<script>"))
        #expect(out.html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"))
        #expect(out.html.contains("&amp; &quot;more&quot;"))
    }

    @Test func attributesAreNeverTouched() {
        let html = doc("<p title=\"12 March 2027\" data-x='a > b 18.02.2027'>Nothing here</p>")
        #expect(InlineDateHTML.link(html, now: now).html == html)
    }

    @Test func theQuoteFoldAndCommentsAreSkipped() {
        let html = doc("<details class=\"ap-quote\"><summary>12 March 2027</summary></details><!-- 18.02.2027 -->")
        #expect(InlineDateHTML.link(html, now: now).count == 0)
    }

    @Test func entitiesAroundADateSurvive() throws {
        let out = InlineDateHTML.link(doc("<p>Le&nbsp;concert&nbsp;: 12&nbsp;March&nbsp;2027</p>"), now: now)
        #expect(out.count == 1)
        let href = try #require(out.html.range(of: "href=\"")).upperBound
        let rest = out.html[href...]
        let url = try #require(URL(string: String(rest[..<rest.firstIndex(of: "\"")!]).replacingOccurrences(of: "&amp;", with: "&")))
        let link = try #require(InlineDateLink(url: url))
        #expect(parts(link.start).month == 3)
    }

    @Test func noDateMeansTheSameDocument() {
        let html = doc("<p>Thanks for your note.</p>")
        #expect(InlineDateHTML.link(html, now: now).html == html)
    }
}
