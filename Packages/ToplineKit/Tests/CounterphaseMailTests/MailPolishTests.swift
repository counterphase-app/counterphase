// Mail polish: quote stripping across client formats, attachments and their sizes, invitations, reply-all recipients
// and the composer's draft. Every message here is invented.

import Testing
import Foundation
import CounterphaseStore
@testable import CounterphaseMail

@Suite struct QuoteStripperTests {
    @Test func appleAndGmailAttributionLine() {
        let s = QuoteStripper.split("""
            Thursday works for me.

            On Mon, 1 Dec 2026 at 09:00, Patricia Example <patricia@example.test> wrote:
            > Could we meet on Thursday?
            > Patricia
            """)
        #expect(s.body == "Thursday works for me.")
        #expect(s.quote.hasPrefix("On Mon, 1 Dec 2026") && s.quote.contains("> Could we meet"))
    }

    @Test func attributionWrappedOverTwoLines() {
        let s = QuoteStripper.split("Yes, fine.\n\nOn Mon, 1 Dec 2026 at 09:00, Patricia Example\n<patricia@example.test> wrote:\n> Hello")
        #expect(s.body == "Yes, fine." && s.quote.hasPrefix("On Mon"))
    }

    @Test func otherLanguages() {
        #expect(QuoteStripper.split("Ja.\n\nAm 1. Dez. 2026 um 09:00 schrieb Patricia <p@example.test>:\n> Hallo").body == "Ja.")
        #expect(QuoteStripper.split("Oui.\n\nLe 1 déc. 2026 à 09:00, Patricia a écrit :\n> Bonjour").body == "Oui.")
        #expect(QuoteStripper.split("Sí.\n\nEl 1 dic 2026, Patricia escribió:\n> Hola").body == "Sí.")
    }

    @Test func outlookHeaderBlock() {
        let s = QuoteStripper.split("""
            Please see attached.

            From: Sam Example <sam@example.test>
            Sent: 01 December 2026 09:00
            To: Reader <reader@example.test>
            Subject: Figures
            Here are the figures.
            """)
        #expect(s.body == "Please see attached.")
        #expect(s.quote.hasPrefix("From: Sam Example"))
    }

    @Test func originalMessageRuleAndTrailingAngleBlock() {
        #expect(QuoteStripper.split("Agreed.\n-----Original Message-----\nFrom: x").body == "Agreed.")
        let interleaved = QuoteStripper.split("> Can you come?\nYes.\n> And bring the forms?\nI will.")
        #expect(interleaved.quote.isEmpty, "interleaved replies keep their quotes in place")
        let trailing = QuoteStripper.split("Noted, thanks.\n\n> earlier text\n> more")
        #expect(trailing.body == "Noted, thanks." && trailing.quote == "> earlier text\n> more")
    }

    @Test func signaturesFoldSeparately() {
        let s = QuoteStripper.split("See you then.\n-- \nSam Example\nExample Ltd")
        #expect(s.body == "See you then." && s.signature.hasPrefix("--") && s.quote.isEmpty)
        let phone = QuoteStripper.split("On my way.\n\nSent from my iPhone")
        #expect(phone.body == "On my way." && phone.signature == "Sent from my iPhone")
    }

    @Test func noQuoteLeavesTextAlone() {
        let s = QuoteStripper.split("Just a note.\nNothing quoted here.")
        #expect(s.body == "Just a note.\nNothing quoted here." && !s.hasFolded)
        #expect(QuoteStripper.split("On Monday we start.").body == "On Monday we start.", "a sentence starting with On is not an attribution")
    }

    @Test func htmlFoldsGmailAppleAndOutlookQuotes() {
        let gmail = #"<div>Thanks!</div><div class="gmail_quote"><div class="gmail_attr">On Mon, Pat wrote:</div><blockquote>Old</blockquote></div>"#
        let folded = QuoteStripper.foldHTML(gmail)
        #expect(folded.hasPrefix("<div>Thanks!</div><details class=\"ap-quote\">") && folded.hasSuffix("</details>"))

        let apple = #"<div>Fine.</div><div>On 1 Dec 2026, at 09:00, Pat &lt;p@example.test&gt; wrote:</div><blockquote type="cite"><div>Old</div></blockquote>"#
        let a = QuoteStripper.foldHTML(apple)
        #expect(a.hasPrefix("<div>Fine.</div><details"), "the attribution line folds with the quote")

        let outlook = #"<p>OK</p><div id="divRplyFwdMsg"><b>From:</b> Sam</div><div>Old</div>"#
        #expect(QuoteStripper.foldHTML(outlook).hasPrefix("<p>OK</p><details"))

        let newsletter = "<p>Intro</p><blockquote>A pull quote</blockquote><p>More</p>"
        #expect(QuoteStripper.foldHTML(newsletter) == newsletter, "a plain blockquote is content, not a reply")
    }

    @Test func renderedDocumentsFoldButThumbnailsDoNot() {
        let doc = MessageRender.plainDocument("Yes.\n\nOn Mon, 1 Dec 2026, Pat wrote:\n> Old")
        #expect(doc.contains("<details class=\"ap-quote\">"))
        #expect(!MessageRender.plainDocument("Yes.\n\nOn Mon, Pat wrote:\n> Old", thumbnail: true).contains("<details"))
    }
}

@Suite struct AttachmentTests {
    static let raw = """
        From: sam@example.test\r
        Subject: Files\r
        Content-Type: multipart/mixed; boundary="b1"\r
        \r
        --b1\r
        Content-Type: text/plain\r
        \r
        See attached.\r
        --b1\r
        Content-Type: application/pdf; name="Report 2026.pdf"\r
        Content-Disposition: attachment; filename="Report 2026.pdf"\r
        Content-Transfer-Encoding: base64\r
        \r
        SGVsbG8gd29ybGQ=\r
        --b1\r
        Content-Type: text/calendar; method=REQUEST\r
        \r
        BEGIN:VCALENDAR\r
        METHOD:REQUEST\r
        BEGIN:VEVENT\r
        SUMMARY:Planning\\, round two\r
        DTSTART:20261204T140000Z\r
        DTEND:20261204T150000Z\r
        LOCATION:Room 2\r
        END:VEVENT\r
        END:VCALENDAR\r
        --b1--\r

        """

    @Test func listsNamesTypesAndSizes() throws {
        let list = MailMIME.attachmentList(Data(Self.raw.utf8))
        #expect(list.map(\.name) == ["Report 2026.pdf", "invite.ics"])
        #expect(list[0].type == "application/pdf" && list[0].size == 11 && list[0].complete)
        #expect(list[1].isCalendar)
        #expect(MailMIME.attachmentData(Data(Self.raw.utf8), index: 0) == Data("Hello world".utf8))
        #expect(MailMIME.attachmentData(Data(Self.raw.utf8), index: 5) == nil)
        let cut = MailMIME.attachmentList(Data(Self.raw.utf8), truncated: true)
        #expect(cut.last?.complete == false && cut.first?.complete == true)
    }

    @Test func sizesReadLikeFinder() {
        #expect(AttachmentFormat.size(0) == "0 bytes")
        #expect(AttachmentFormat.size(1) == "1 byte")
        #expect(AttachmentFormat.size(820) == "820 bytes")
        #expect(AttachmentFormat.size(1_000) == "1 KB")
        #expect(AttachmentFormat.size(1_540) == "1.5 KB")
        #expect(AttachmentFormat.size(12_400) == "12 KB")
        #expect(AttachmentFormat.size(999_600) == "1 MB")
        #expect(AttachmentFormat.size(1_400_000) == "1.4 MB")
        #expect(AttachmentFormat.size(2_100_000_000) == "2.1 GB")
    }

    @Test func fileNamesAreSafeAndIconsMatchKinds() {
        #expect(AttachmentFormat.safeFileName("../../etc/passwd") == "_.._etc_passwd")
        #expect(AttachmentFormat.safeFileName("   ") == "attachment")
        #expect(AttachmentFormat.symbol(name: "a.pdf", type: "") == "doc.richtext")
        #expect(AttachmentFormat.symbol(name: "x", type: "image/png") == "photo")
        #expect(AttachmentFormat.symbol(name: "invite.ics", type: "") == "calendar")
    }

    @Test func invitationReadsTheFirstEvent() throws {
        let ics = try #require(MailMIME.calendarText(Data(Self.raw.utf8)))
        let invite = try #require(CalendarInvite.parse(ics, timeZone: TimeZone(identifier: "Europe/London")!))
        #expect(invite.title == "Planning, round two" && invite.location == "Room 2" && invite.method == "REQUEST" && !invite.allDay)
        #expect(invite.start == Date(timeIntervalSince1970: 1_796_392_800))
        #expect(invite.end == Date(timeIntervalSince1970: 1_796_396_400))
        let allDay = CalendarInvite.parse("BEGIN:VEVENT\nSUMMARY:Holiday\nDTSTART;VALUE=DATE:20261225\nEND:VEVENT", timeZone: .gmt)
        #expect(allDay?.allDay == true && allDay?.title == "Holiday")
        #expect(CalendarInvite.parse("BEGIN:VEVENT\nSUMMARY:No start\nEND:VEVENT") == nil)
    }
}

@Suite struct ReplyAllAndDraftTests {
    static let now = Date(timeIntervalSince1970: 1_796_083_200)
    static let header = MessageHeader(mid: "x1@example.test", account: "icloud", ts: 1_796_083_200, fromName: "Patricia",
                                      fromAddr: "patricia@example.test",
                                      toAddrs: "reader@example.test laura@example.test Patricia@Example.test",
                                      ccAddrs: "sam@example.test reader.alt@example.test laura@example.test",
                                      subject: "Payslips", inReplyTo: "r1@example.test", refs: "r0@example.test r1@example.test")
    static let mine = ["reader@example.test", "reader.alt@example.test"]

    @Test func replyGoesToTheSenderOnly() {
        let r = ReplyBuilder.recipients(header: Self.header, known: Self.mine, all: false)
        #expect(r.to == ["patricia@example.test"] && r.cc.isEmpty)
    }

    @Test func replyAllExcludesYouAndDedupes() {
        let r = ReplyBuilder.recipients(header: Self.header, known: Self.mine, all: true)
        #expect(r.to == ["patricia@example.test", "laura@example.test"])
        #expect(r.cc == ["sam@example.test"], "you and anyone already on To are left out of Cc")
        #expect(ReplyBuilder.canReplyAll(header: Self.header, known: Self.mine))
        var solo = Self.header
        solo.toAddrs = "reader@example.test"; solo.ccAddrs = ""
        #expect(!ReplyBuilder.canReplyAll(header: solo, known: Self.mine))
    }

    @Test func replyToAndYourOwnMail() {
        var h = Self.header
        h.replyTo = "office@example.test"
        #expect(ReplyBuilder.recipients(header: h, known: Self.mine, all: false).to == ["office@example.test"])
        var sent = Self.header
        sent.fromAddr = "reader@example.test"; sent.toAddrs = "patricia@example.test"; sent.ccAddrs = ""
        #expect(ReplyBuilder.recipients(header: sent, known: Self.mine, all: false).to == ["patricia@example.test"])
    }

    @Test func draftCarriesRecipientsSubjectThreadingAndQuote() throws {
        let request = ReplyRequest(text: "Attached.", to: ["patricia@example.test", "laura@example.test"],
                                   cc: ["sam@example.test", "Laura@example.test"], bcc: ["archive@example.test"], subject: "Re: Payslips (March)")
        let d = try ReplyBuilder.build(header: Self.header, quoteText: "Could you send them?", request: request, known: Self.mine,
                                       now: Self.now, timeZone: .gmt, makeID: { "fixed" })
        let raw = String(decoding: d.raw, as: UTF8.self)
        #expect(raw.contains("To: patricia@example.test, laura@example.test\r\n"))
        #expect(raw.contains("Cc: sam@example.test\r\n"), "an address already on To is not repeated in Cc")
        #expect(raw.contains("Bcc: archive@example.test\r\n"))
        #expect(raw.contains("Subject: Re: Payslips (March)\r\n"))
        #expect(raw.contains("In-Reply-To: <x1@example.test>"))
        #expect(raw.contains("References: <r0@example.test> <r1@example.test> <x1@example.test>"))
        #expect(raw.contains("Attached.\r\n\r\nOn 01 December 2026 at 00:00, Patricia wrote:\r\n> Could you send them?"))
        #expect(d.from == "reader@example.test" && d.to == "patricia@example.test, laura@example.test")
        #expect(ReplyBuilder.quoteBlock(header: Self.header, quoteText: "Hi", timeZone: .gmt) == "On 01 December 2026 at 00:00, Patricia wrote:\n> Hi")
    }

    @Test func draftDefaultsAndRefusals() throws {
        let d = try ReplyBuilder.build(header: Self.header, quoteText: "", request: ReplyRequest(text: "Yes"), known: Self.mine, now: Self.now)
        #expect(d.to == "patricia@example.test" && d.subject == "Re: Payslips")
        #expect(throws: MailWriteError.noReplyAddress) {
            try ReplyBuilder.build(header: Self.header, quoteText: "", request: ReplyRequest(text: "Yes", to: ["not an address"]),
                                   known: Self.mine, now: Self.now)
        }
        #expect(throws: MailWriteError.noReplyAddress) {
            try ReplyBuilder.build(header: Self.header, quoteText: "", request: ReplyRequest(text: "Yes", to: []), known: Self.mine, now: Self.now)
        }
        #expect(throws: MailWriteError.emptyReply) {
            try ReplyBuilder.build(header: Self.header, quoteText: "", request: ReplyRequest(text: "  "), known: Self.mine, now: Self.now)
        }
        let injected = try ReplyBuilder.build(header: Self.header, quoteText: "", request: ReplyRequest(text: "x", subject: "Hi\r\nBcc: evil@example.test"),
                                              known: Self.mine, now: Self.now)
        #expect(!String(decoding: injected.raw, as: UTF8.self).contains("\r\nBcc: evil"))
    }
}
