// Reply drafts are laid out as an email, and the greeting fits the reader's time of day. Synthetic text only.

import Foundation
import Testing
@testable import CounterphaseModels
import CounterphaseCore

struct ReplyFormatterTests {
    @Test func oneLineReplyGetsGreetingBodyAndClosing() {
        let raw = "Good afternoon Sam, Thank you for checking with the agent this week. Let me know if you need anything from me. Kind regards,"
        #expect(ReplyFormatter.layout(raw) == """
            Good afternoon Sam,

            Thank you for checking with the agent this week. Let me know if you need anything from me.

            Kind regards,
            """)
    }

    @Test func longBodySplitsIntoParagraphs() {
        let raw = "Hi Alex, One. Two. Three. Four. Five. Six. Best wishes"
        #expect(ReplyFormatter.layout(raw) == "Hi Alex,\n\nOne. Two. Three.\n\nFour. Five. Six.\n\nBest wishes")
    }

    @Test func existingLineBreaksAreKeptAndTidied() {
        let raw = "Hello,\n\n\n\nThanks for this.\r\n\r\nCheers,"
        #expect(ReplyFormatter.layout(raw) == "Hello,\n\nThanks for this.\n\nCheers,")
    }

    @Test func escapedLineBreaksAreRestored() {
        #expect(ReplyFormatter.layout(#"Hi,\n\nSounds good.\n\nThanks,"#) == "Hi,\n\nSounds good.\n\nThanks,")
    }

    @Test func noGreetingOrClosingLeavesTheBody() {
        #expect(ReplyFormatter.layout("Sounds good, see you then.") == "Sounds good, see you then.")
    }

    @Test func promptAsksForTheBodyOnlyInPlainStyle() {
        #expect(ReplyPrompt.version == "v5")
        #expect(ReplyPrompt.system.contains("Write only the body: no greeting, no closing"))
        #expect(ReplyPrompt.system.contains(PlainStyle.rules))
        #expect(ReplyPrompt.system.contains("[time]"))
        let input = DraftInput(fromName: "Sam", fromAddr: "sam@example.com", subject: "Plans", text: "Good morning!")
        #expect(!ReplyPrompt.user(input).contains("local time"), "the time of day is the greeting's, applied on this Mac")
    }

    @Test func promptCarriesTheReadersIntentAndNotesAsLabelledLines() {
        let input = DraftInput(fromName: "Sam", fromAddr: "sam@example.com", subject: "Plans", text: "Which day suits?",
                               intent: "Thursday works", instruction: "say yes but late", gist: "thu ok, after 6",
                               question: "Which day suits?")
        let fence = UntrustedFence(name: ReplyPrompt.fenceName)
        let user = ReplyPrompt.user(input, fence: fence)
        #expect(user.contains("The reader's answer: Thursday works\n"))
        #expect(user.contains("What the reader wants to say: say yes but late\n"))
        #expect(user.contains("The reader's own notes, to write out in full: thu ok, after 6\n"))
        #expect(user.contains("The open question: Which day suits?\n"))
        #expect(user.hasSuffix("\n\nWhich day suits?\n" + fence.end))
        let open = user.range(of: fence.start)!.lowerBound
        #expect(user.range(of: "The reader's answer")!.upperBound < open, "reader lines come first outside the fence")
        #expect(user.range(of: "From: Sam")!.lowerBound > open, "From sits inside the fence")
        let bare = ReplyPrompt.user(DraftInput(fromName: "Sam", fromAddr: "sam@example.com", subject: "Plans", text: "Hi", intent: "  "))
        #expect(!bare.contains("The reader's answer"), "blank asks add no line")
    }
}
