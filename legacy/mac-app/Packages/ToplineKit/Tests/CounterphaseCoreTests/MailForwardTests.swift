// Forward (8 December 2026): the forwarded subject and body, and "forward …" read from Ask. Every name and address is
// invented.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct MailForwardBuilderTests {
    static let utc = TimeZone(secondsFromGMT: 0)!
    // Monday 7 December 2026, 09:30 UTC.
    static let date = Date(timeIntervalSince1970: 1_796_635_800)

    @Test func subjectGainsFwdOnce() {
        #expect(MailForwardBuilder.subject(for: "Invoice 42") == "Fwd: Invoice 42")
        #expect(MailForwardBuilder.subject(for: "Fwd: Invoice 42") == "Fwd: Invoice 42")
        #expect(MailForwardBuilder.subject(for: "FWD:Invoice 42") == "FWD:Invoice 42")
        #expect(MailForwardBuilder.subject(for: "fw: Invoice 42") == "fw: Invoice 42")
        #expect(MailForwardBuilder.subject(for: "Re: Invoice 42") == "Fwd: Re: Invoice 42")
        #expect(MailForwardBuilder.subject(for: "Forwarding address") == "Fwd: Forwarding address", "a word starting with fw is not a prefix")
        #expect(MailForwardBuilder.subject(for: "Line\none") == "Fwd: Line one")
        #expect(MailForwardBuilder.subject(for: "") == "Fwd:")
    }

    @Test func bodyHasTheHeaderBlockAndTheOriginal() {
        let body = MailForwardBuilder.body(from: "Sam Example", address: "sam@example.test", date: Self.date,
                                           subject: "Invoice 42", to: "you@example.test",
                                           originalBody: "Hello,\r\nThe invoice is attached.\r\n\r\n", timeZone: Self.utc)
        #expect(body == """


        ---------- Forwarded message ----------
        From: Sam Example <sam@example.test>
        Date: Mon, 7 Dec 2026 at 09:30
        Subject: Invoice 42
        To: you@example.test

        Hello,
        The invoice is attached.
        """)
    }

    @Test func anIntroGoesAboveWithOneBlankLine() {
        let body = MailForwardBuilder.body(from: "", address: "sam@example.test", date: Self.date, subject: "Invoice 42", to: "",
                                           originalBody: "Text", intro: "  Please pay this one.  ", timeZone: Self.utc)
        #expect(body.hasPrefix("Please pay this one.\n\n---------- Forwarded message ----------\nFrom: sam@example.test\n"))
        #expect(!body.contains("To:"), "no To line when the recipients are unknown")
        #expect(body.hasSuffix("Subject: Invoice 42\n\nText"))
    }

    @Test func senderLineUsesWhatIsKnown() {
        #expect(MailForwardBuilder.sender(name: "Sam", address: "") == "Sam")
        #expect(MailForwardBuilder.sender(name: "sam@example.test", address: "sam@example.test") == "sam@example.test")
        #expect(MailForwardBuilder.sender(name: "\"Sam, Ltd\"", address: "a@example.test") == "Sam, Ltd <a@example.test>")
    }
}

@Suite struct AskForwardIntentTests {
    typealias R = AskForward.Request

    @Test func directForwardsOfTheCurrentEmail() {
        #expect(AskForward.intent("forward this to Sam") == R(source: .current, recipient: "Sam"))
        #expect(AskForward.intent("Forward to Sam") == R(source: .current, recipient: "Sam"))
        #expect(AskForward.intent("please forward it to sam@example.test.") == R(source: .current, recipient: "sam@example.test"))
        #expect(AskForward.intent("forward this email to Sam saying please review by Friday")
                == R(source: .current, recipient: "Sam", note: "Please review by Friday"))
        #expect(AskForward.intent("forward this on to Sam and tell them it's urgent")
                == R(source: .current, recipient: "Sam", note: "It's urgent"))
        #expect(AskForward.intent("fwd this to Sam: have a look") == R(source: .current, recipient: "Sam", note: "Have a look"))
        #expect(AskForward.intent("forward this") == R(source: .current, recipient: nil))
    }

    @Test func forwardsNamingTheEmail() {
        #expect(AskForward.intent("forward the invoice email to Priya saying please pay")
                == R(source: .about("invoice"), recipient: "Priya", note: "Please pay"))
        #expect(AskForward.intent("forward Sam's email to Alex") == R(source: .from("Sam"), recipient: "Alex"))
        #expect(AskForward.intent("forward Sam’s last message to Alex") == R(source: .from("Sam"), recipient: "Alex"))
        #expect(AskForward.intent("forward the email from Sam Lee to mum") == R(source: .from("Sam Lee"), recipient: "mum"))
        #expect(AskForward.intent("can you forward the email about the trip to Paris to Alex")
                == R(source: .about("the trip to Paris"), recipient: "Alex"))
        #expect(AskForward.intent("forward the latest invoice email") == R(source: .about("invoice"), recipient: nil))
    }

    @Test func otherQuestionsAreNotForwards() {
        #expect(AskForward.intent("what did Sam forward me?") == nil)
        #expect(AskForward.intent("forwarded emails from Sam") == nil)
        #expect(AskForward.intent("forward guidance on interest rates") == nil)
        #expect(AskForward.intent("reply to Sam") == nil)
        #expect(AskForward.intent("write an email to Sam") == nil)
        #expect(AskForward.intent("forward this to him") == nil, "a pronoun is not a person to resolve")
    }

    @Test func bracketsInsideForwardedBlockNeverBlockSend() {
        let body = """
        Please pick a date.

        \(MailForwardBuilder.separator)
        From: Office <office@example.test>
        Subject: RE: [EXTERNAL] Appointment options
        To: me

        Choose [option 1] or [option 2].
        """
        #expect(ReplyGaps.labels(in: body).isEmpty)
        #expect(SendReadiness.check(to: ["alex@example.test"], cc: [], bcc: [], body: body) == nil)

        let withIntroGap = "Please pick [date] before Friday.\n\n" + MailForwardBuilder.separator + "\nSubject: [EXTERNAL] Test"
        #expect(ReplyGaps.labels(in: withIntroGap) == ["[date]"])
    }
}
