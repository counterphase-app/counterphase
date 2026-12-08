// The one bar at the top of a page (8 December 2026): what Return does, what reads as a request, and the requests
// Ask about this item reads about the open mail or article. Every name and address here is invented.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct OmnibarTests {
    @Test func returnOpensWhatWasSteppedToAndOtherwiseAsks() {
        #expect(Omnibar.enter(text: "", picked: false, results: 0) == .nothing)
        #expect(Omnibar.enter(text: "invoice", picked: true, results: 4) == .openPicked, "↑ ↓ stepped to a result")
        #expect(Omnibar.enter(text: "invoice", picked: false, results: 4) == .ask, "nothing stepped to: Ask")
        #expect(Omnibar.enter(text: "what did Sam say about Tuesday?", picked: false, results: 0) == .ask)
        #expect(Omnibar.enter(text: "invoice", picked: true, results: 0) == .ask, "a step with nothing under it is not a pick")
        #expect(Omnibar.enter(text: "", picked: true, results: 3) == .openPicked, "the empty search's list can be stepped through")
    }

    @Test func aSearchWithOperatorsIsNeverAQuestion() {
        #expect(Omnibar.isOperatorSearch("from:sam is:held"))
        #expect(Omnibar.isOperatorSearch("invoice in:archive"))
        #expect(!Omnibar.isOperatorSearch("what is in the invoice"))
        #expect(Omnibar.enter(text: "from:sam invoice", picked: false, results: 2) == .openFirst)
        #expect(Omnibar.enter(text: "from:sam invoice", picked: false, results: 0) == .nothing)
        #expect(!Omnibar.looksLikeAsk("from:sam invoice") && !Omnibar.isRequest("from:sam remind me"))
    }

    @Test func anAnswerAskIsWaitingForIsNeverASearch() {
        #expect(Omnibar.enter(text: "1", picked: false, results: 9, awaiting: true) == .ask)
        #expect(Omnibar.enter(text: "sam@home.example", picked: true, results: 2, awaiting: true) == .ask)
        #expect(Omnibar.enter(text: " ", picked: false, results: 0, awaiting: true) == .nothing)
    }

    @Test func requestsAreReadByAsksOwnReaders() {
        for text in ["remind me to call the plumber on Friday", "add an event for lunch on Tuesday at 1pm",
                     "write an email to Sam about the invoice", "reply to Priya", "forward this to Sam",
                     "remember that mum is priya@example.test"] {
            #expect(Omnibar.isRequest(text), "\(text)")
            #expect(Omnibar.looksLikeAsk(text), "\(text)")
        }
        for text in ["invoice", "plumber tuesday", "Northwind"] {
            #expect(!Omnibar.isRequest(text) && !Omnibar.looksLikeAsk(text), "\(text)")
        }
        #expect(Omnibar.looksLikeAsk("what did the plumber say"))
        #expect(Omnibar.looksLikeAsk("invoice due?"))
    }

    @Test func theLiveFilterNeedsEveryWord() {
        #expect(Omnibar.matches("dentist thu", in: "Dentist check-up · Thursday 10:00"))
        #expect(Omnibar.matches("café", in: "Lunch at the Cafe Rosa"))
        #expect(!Omnibar.matches("dentist friday", in: "Dentist check-up · Thursday 10:00"))
        #expect(!Omnibar.matches("  ", in: "anything"))
    }
}

@Suite struct ItemAskIntentTests {
    @Test func emailThisToSomeoneIsTheOpenItemToThatPerson() {
        #expect(ItemAskIntent.share("email this to Sam") == AskForward.Request(source: .current, recipient: "Sam"))
        #expect(ItemAskIntent.share("send this to Alex") == AskForward.Request(source: .current, recipient: "Alex"))
        #expect(ItemAskIntent.share("please share this article with sam@example.test")?.recipient == "sam@example.test")
        let noted = ItemAskIntent.share("send it to Alex saying worth a read")
        #expect(noted?.recipient == "Alex" && noted?.note == "Worth a read")
        #expect(ItemAskIntent.share("email this") == AskForward.Request(source: .current, recipient: nil), "Ask then asks who")
        #expect(ItemAskIntent.share("send this to him") == nil, "a pronoun names nobody")
        #expect(ItemAskIntent.share("what does this say to investors?") == nil)
        #expect(ItemAskIntent.share("email Sam about the rota") == nil, "a new email, not this item")
    }

    @Test func aReplyToTheOpenMailCarriesWhatToSay() {
        #expect(ItemAskIntent.reply("reply saying Tuesday works") == "Tuesday works")
        #expect(ItemAskIntent.reply("reply") == "")
        #expect(ItemAskIntent.reply("please reply to this email that I'll be ten minutes late") == "I'll be ten minutes late")
        #expect(ItemAskIntent.reply("answer him saying yes") == "yes")
        #expect(ItemAskIntent.reply("reply to Priya saying yes") == nil, "someone else: Ask's reply picker")
        #expect(ItemAskIntent.reply("what should I reply?") == nil)
    }

    @Test func remindersAndEventsFromTheItem() {
        for text in ["add a reminder for 18 Feb", "add to calendar on 23 Feb at 14:00", "remind me to read this Friday",
                     "add this to my calendar", "make this a reminder", "put it in my diary for Monday"] {
            #expect(ItemAskIntent.quickAdd(text), "\(text)")
            #expect(ItemAskIntent.isAction(text, mail: false), "\(text)")
        }
        #expect(!ItemAskIntent.quickAdd("when is the reminder due?"))
        #expect(!ItemAskIntent.isAction("what are the key points?", mail: true))
        #expect(ItemAskIntent.isAction("reply saying Tuesday works", mail: true))
        #expect(ItemAskIntent.isAction("remember that Sam prefers mornings", mail: false))
        #expect(ItemAskIntent.isAction("write an email to Sam about the rota", mail: true))
    }

    @Test func theItemTitlesTheCardAndStandsInForThis() {
        let item = QuickAddItemContext(title: "Class trip on Friday", source: "Rowan Vale", link: "")
        #expect(item.title(for: "") == "Class trip on Friday")
        #expect(item.title(for: "Reminder") == "Class trip on Friday")
        #expect(item.title(for: "add a reminder for") == "Class trip on Friday")
        #expect(item.title(for: "Read this") == "Read: Class trip on Friday")
        #expect(item.title(for: "remind me to read this") == "Read: Class trip on Friday")
        #expect(item.title(for: "Reply to this email") == "Reply: Class trip on Friday")
        #expect(item.title(for: "Call the school") == "Call the school", "a title of its own stays")
        #expect(item.notes == "From \u{201C}Class trip on Friday\u{201D}, Rowan Vale")

        let article = QuickAddItemContext(title: "Typography on small screens", source: "Signal & Craft",
                                          link: "https://signalcraft.example.org/type")
        #expect(article.notes == "From \u{201C}Typography on small screens\u{201D}, Signal & Craft\nhttps://signalcraft.example.org/type")
        let applied = article.apply(QuickAddIntent(kind: .reminder, title: "Read this"))
        #expect(applied.title == "Read: Typography on small screens" && applied.kind == .reminder)
    }

    @Test func anArticleAsAnEmailHasItsTitleGistAndLink() {
        let item = AskShareItem(title: "Typography on small screens", gist: "Why line length matters more than size.",
                                link: "https://signalcraft.example.org/type", source: "Signal & Craft")
        #expect(item.subject == "Typography on small screens")
        #expect(item.body(note: "Worth a read") == """
            Worth a read

            Typography on small screens
            Signal & Craft

            Why line length matters more than size.

            https://signalcraft.example.org/type
            """)
        let bare = AskShareItem(title: "A post", link: "javascript:alert(1)")
        #expect(bare.body() == "A post", "only a web link is written")
        #expect(AskShareItem.short(String(repeating: "word ", count: 200)).count <= 361)
    }
}
