// Who is writing, invented days and questions answered with questions (2 December 2026). Every mail here is invented.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct SignOffTests {
    @Test(arguments: [
        ("Could we have a quick call tomorrow about the move? What time works for you?\nChris", "Chris"),
        ("Could we have a quick call tomorrow about the move? What time works for you? — Chris", "Chris"),
        ("Could we have a quick call tomorrow?\n\n— Chris", "Chris"),
        ("Could we have a quick call tomorrow?\n-Chris", "Chris"),
        ("Are you free for dinner on Saturday?\n\nThanks, Chris", "Chris"),
        ("Are you free for dinner on Saturday?\n\nBest, Sam Lee", "Sam Lee"),
        ("Are you free for dinner on Saturday?\n\nCheers Sam", "Sam"),
        ("Are you free for dinner on Saturday?\n\nBest,\nSam", "Sam"),
        ("Are you free for dinner on Saturday?\n\nKind regards,\n\nDr Sam Lee\nHead of Operations\nRiverside Example Ltd\n+44 20 0000 0000", "Sam Lee"),
        ("Are you free for dinner on Saturday?\n\nThanks,\nChris\n-- \nChris Example\nExample Removals", "Chris"),
        ("Are you free on Saturday?\n-- \nSam Lee\nExample Removals", "Sam Lee"),
        ("Are you free on Saturday?\n\nLove, Ana x\n\nSent from my iPhone", "Ana"),
    ])
    func signOffVariants(_ text: String, _ name: String) {
        #expect(WriterName.signOff(in: text) == name)
    }

    @Test func theQuoteBelowIsNotTheSignOff() {
        let text = """
            Thursday works for me.
            Sam

            On Tue, 1 Dec 2026 at 09:00, Chris Example <chris@example.test> wrote:
            > Could we meet this week?
            > Thanks, Chris
            """
        #expect(WriterName.signOff(in: text) == "Sam")
        let unsigned = "Thursday works for me.\n\nOn Tue, 1 Dec 2026 at 09:00, Chris <chris@example.test> wrote:\n> Thanks, Chris"
        #expect(WriterName.signOff(in: unsigned) == nil, "a sign-off inside the quote is the earlier writer's")
        let outlook = "Fine by me.\n\nFrom: Chris Example\nSent: 1 December 2026 09:00\nTo: Sam\nSubject: Move\n\nThanks, Chris"
        #expect(WriterName.signOff(in: outlook) == nil)
    }

    @Test func sentencesWeekdaysAndFirmsAreNotNames() {
        #expect(WriterName.signOff(in: "Shall we meet?\nThursday") == nil)
        #expect(WriterName.signOff(in: "Thanks for the update.\nSee you soon") == nil)
        #expect(WriterName.signOff(in: "Your parcel is on its way.\n\nThe Example Team") == nil)
        #expect(WriterName.signOff(in: "Thanks!") == nil)
        #expect(WriterName.signOff(in: "We moved the call - tomorrow works better") == nil)
        #expect(WriterName.signOff(in: "Regards,\nACME") == nil)
    }

    @Test func displayNamesAndAddresses() {
        #expect(WriterName.displayName("Marc Example (test sender)") == "Marc Example")
        #expect(WriterName.displayName("Lee, Sam") == "Sam Lee")
        #expect(WriterName.displayName("Sam Lee via Example Docs") == "Sam Lee")
        #expect(WriterName.displayName("Example Removals Support") == nil)
        #expect(WriterName.displayName("info@example.test") == nil)
        #expect(WriterName.fromAddress("sam.lee@example.test") == "Sam Lee")
        #expect(WriterName.fromAddress("chris@example.test") == "Chris")
        #expect(WriterName.fromAddress("info@example.test") == nil)
        #expect(WriterName.fromAddress("jsmith@example.test") == nil, "initials and surname do not look like a name")
        #expect(WriterName.fromAddress("sam2026@example.test") == nil)
    }

    @Test func theModelsWriterMustBeInTheMessageOrTheFromHeader() {
        let text = "Could we talk tomorrow? — Chris\n\nOn Mon, Sam <sam@example.test> wrote:\n> Hello"
        #expect(WriterName.validated("Chris", text: text, displayName: "Shared Inbox", address: "team@example.test") == "Chris")
        #expect(WriterName.validated("Sam", text: text, displayName: "Shared Inbox", address: "team@example.test") == nil,
                "a name only in the quote is not the latest writer")
        #expect(WriterName.validated("Robin", text: text, displayName: "Shared Inbox", address: "team@example.test") == nil)
        #expect(WriterName.validated("Alex Moreau", text: "Hi", displayName: "", address: "alex.moreau@example.test") == "Alex Moreau")
        #expect(WriterName.validated("the sender", text: text, displayName: "", address: "") == nil)
    }
}

@Suite struct ReplyWriterTests {
    let owner = OwnerIdentity(names: ["Marc Example"], addresses: ["marc@example.test"])

    @Test func theSignOffWinsOverTheFromName() {
        let w = ReplyWriter.resolve(text: "Are you free for dinner on Friday?\n\nSam", displayName: "Marc Example (test sender)",
                                    address: "marc@example.test", owner: owner)
        #expect(w == ReplyWriter(name: "Sam", source: .signed))
        #expect(w?.greetingName == "Sam" && w?.promptLine == "Sam (signed)")
    }

    @Test func thenTheModelThenTheDisplayNameThenTheAddress() {
        #expect(ReplyWriter.resolve(text: "Hello there.", displayName: "Office", address: "office@example.test", modelWriter: "Chris")?
            .source == .model)
        #expect(ReplyWriter.resolve(text: "Hello there.", displayName: "Sam Lee", address: "x@example.test")
                == ReplyWriter(name: "Sam Lee", source: .displayName))
        #expect(ReplyWriter.resolve(text: "Hello there.", displayName: "", address: "sam.lee@example.test")
                == ReplyWriter(name: "Sam Lee", source: .address))
        #expect(ReplyWriter.resolve(text: "Hello there.", displayName: "Example Support", address: "info@example.test") == nil)
    }

    @Test func theOwnerIsNeverGreetedByName() {
        // Unsigned mail from the owner's own address under a test display name.
        let own = ReplyWriter.resolve(text: "Dinner on Friday?", displayName: "Marc Example (test sender)", address: "marc@example.test",
                                      owner: owner)
        #expect(own?.isOwner == true && own?.greetingName == nil)
        // Signed with the owner's own name, from elsewhere.
        let signed = ReplyWriter.resolve(text: "Dinner on Friday?\nMarc", displayName: "Shared Inbox", address: "home@example.test",
                                         owner: owner)
        #expect(signed?.greetingName == nil)
        // The display name alone is the owner's.
        #expect(ReplyWriter.resolve(text: "Dinner?", displayName: "Marc Example", address: "other@example.test", owner: owner)?
            .greetingName == nil)
        #expect(ReplyFrame().greetingLine(firstName: own?.greetingName) == "Hi,")
        #expect(ReplyFrame().localised(to: "fr").greetingLine(firstName: nil) == "Bonjour,")
    }
}

@Suite struct ReplyDayTests {
    /// Wednesday 2 December 2026, 10:00 UTC.
    let wednesday = Date(timeIntervalSince1970: 1_796_205_600)
    var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
    let email = "Could we have a quick call tomorrow about the move? What time works for you? — Chris"

    @Test func anInventedWeekdayIsCaught() {
        #expect(utc.component(.weekday, from: wednesday) == 4)
        #expect(ReplyDays.unsupported(in: "Friday works for me.", sources: [email], sent: wednesday, calendar: utc) == ["Friday"])
        #expect(ReplyDays.gapped("Friday works for me.", unsupported: ["Friday"]) == "[day] works for me.")
        #expect(ReplyGaps.kind(of: "Friday") == "[day]")
    }

    @Test func relativeDaysResolveAgainstTheSentDate() {
        #expect(ReplyDays.unsupported(in: "Thursday works.", sources: [email], sent: wednesday, calendar: utc).isEmpty,
                "tomorrow, sent on a Wednesday, is Thursday")
        #expect(ReplyDays.unsupported(in: "Tomorrow works.", sources: [email], sent: wednesday, calendar: utc).isEmpty)
        #expect(ReplyDays.unsupported(in: "Tomorrow works.", sources: ["Can we talk on Thursday?"], sent: wednesday, calendar: utc).isEmpty,
                "Thursday is tomorrow")
        #expect(ReplyDays.unsupported(in: "Tomorrow works.", sources: ["Can we talk on Monday?"], sent: wednesday, calendar: utc)
                == ["Tomorrow"])
        #expect(ReplyDays.unsupported(in: "Next week is better.", sources: [email], sent: wednesday, calendar: utc) == ["Next week"])
        #expect(ReplyDays.unsupported(in: "I sat down to check.", sources: [email], sent: nil).isEmpty, "a lower-case word is not Saturday")
        #expect(ReplyDays.resolved(sources: [email], sent: wednesday, calendar: utc) == ["thursday"])
    }

    @Test func whatTimeWorksGetsATimeGapNotAQuestionBack() {
        #expect(ReplyAnswering.asksForTime(email))
        #expect(!ReplyAnswering.asksForTime("Would 10:00 or 14:00 work for the call?"), "times to pick from")
        #expect(!ReplyAnswering.asksForTime("Thanks for the photos!"))
        let back = ReplyCandidate(label: "Ask the time", stance: .ask, body: "[day] works for me. What time suits your schedule?")
        let decline = ReplyCandidate(label: "Can't tomorrow", stance: .decline, body: "Sorry, I can't tomorrow.")
        let out = ReplyAnswering.preferringAnswers([back, decline], text: email)
        #expect(out.map(\.body) == ["Tomorrow works. I'm free at [time].", "Sorry, I can't tomorrow."])
        #expect(out.first?.label == "Tomorrow works")
        let timed = ReplyCandidate(label: "Tomorrow at 3pm", stance: .accept, body: "Tomorrow at 3pm works.")
        #expect(ReplyAnswering.preferringAnswers([timed], text: email) == [timed], "an answer that names a time stays")
        #expect(ReplyAnswering.preferringAnswers([back], text: "Can you send the forms?") == [back], "other mail is left alone")
    }
}
