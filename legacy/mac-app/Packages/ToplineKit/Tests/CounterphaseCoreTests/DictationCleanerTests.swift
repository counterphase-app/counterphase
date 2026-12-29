// DictationCleaner (8 December 2026): fillers, repeats, punctuation and the two finishes. Made-up sentences only.

import Testing
@testable import CounterphaseCore

struct DictationCleanerTests {
    private func compact(_ s: String, _ lang: String? = nil) -> String { DictationCleaner.clean(s, mode: .compact, language: lang) }
    private func prose(_ s: String, _ lang: String? = nil) -> String { DictationCleaner.clean(s, mode: .prose, language: lang) }

    // MARK: Fillers

    @Test func englishFillersGo() {
        #expect(prose("um I think we should uh meet on Friday") == "I think we should meet on Friday.")
        #expect(prose("So umm, the plan is, er, simple.") == "So the plan is, simple.")
        #expect(prose("Ehh I'm not sure erm about that") == "I'm not sure about that.")
        #expect(prose("hmm let me check ahh yes") == "Let me check yes.")
        #expect(prose("Ummmm we can uhhh go") == "We can go.")
        #expect(prose("the report mmm is ready") == "The report is ready.")
    }

    @Test func frenchAndEuropeanFillersGo() {
        #expect(prose("euh je pense que euh c'est bon", "fr-FR") == "Je pense que c'est bon.")
        #expect(prose("Euhhh, on se voit demain", "fr") == "On se voit demain.")
        #expect(prose("äh ich komme ähm später", "de-DE") == "Ich komme später.")
        #expect(prose("eh vale, nos vemos", "es") == "Vale, nos vemos.")
        #expect(prose("ehm allora ci vediamo", "it") == "Allora ci vediamo.")
    }

    @Test func realWordsAreNeverTouched() {
        let s = "Take the umbrella, the earth is wet ahead of her and the error is ours"
        #expect(prose(s) == s + ".")
        #expect(compact("umami ahoy erase hmmingbird uhura humble") == "Umami ahoy erase hmmingbird uhura humble")
        #expect(DictationCleaner.isFiller("umbrella") == false)
        #expect(DictationCleaner.isFiller("her") == false)
        #expect(DictationCleaner.isFiller("em") == false)
        #expect(DictationCleaner.isFiller("m") == false)
        #expect(DictationCleaner.isFiller("Umm") == true)
    }

    @Test func acronymsStay() {
        #expect(prose("We went to the ER on Sunday") == "We went to the ER on Sunday.")
        #expect(compact("flights to UM campus") == "Flights to UM campus")
    }

    @Test func fillersThatAreWordsInALanguageStay() {
        #expect(prose("er ist heute nicht da", "de") == "Er ist heute nicht da.")
        #expect(prose("er is geen tijd", "nl") == "Er is geen tijd.")
        #expect(prose("comprei um carro novo", "pt-BR") == "Comprei um carro novo.")
        #expect(prose("um I bought a car", "en-GB") == "I bought a car.")
    }

    // MARK: Repeats

    @Test func stuttersCollapse() {
        #expect(prose("I I want the the blue one") == "I want the blue one.")
        #expect(prose("je je veux partir", "fr") == "Je veux partir.")
        #expect(prose("I I I think so") == "I think so.")
        #expect(prose("I, um, I want to go") == "I want to go.")
        #expect(prose("th- the meeting is at noon") == "The meeting is at noon.")
        #expect(compact("The The") == "The")
    }

    @Test func deliberateRepeatsStay() {
        #expect(prose("I know that that is true") == "I know that that is true.")
        #expect(prose("she had had enough") == "She had had enough.")
        #expect(prose("nous nous sommes vus hier", "fr") == "Nous nous sommes vus hier.")
        #expect(prose("vous vous trompez", "fr") == "Vous vous trompez.")
        #expect(prose("it was very very good") == "It was very very good.")
        #expect(compact("room 10 10") == "Room 10 10")
    }

    // MARK: Punctuation and spaces

    @Test func orphanPunctuationIsTidied() {
        #expect(prose("Thanks , , see you soon") == "Thanks, see you soon.")
        #expect(prose("That works .") == "That works.")
        #expect(prose("I agree, um.") == "I agree.")
        #expect(prose(", um, hello there") == "Hello there.")
        #expect(prose("Wait , . what") == "Wait. What.")
        #expect(prose("Really?!") == "Really?!")
        #expect(prose("e.g., the blue one") == "E.g., the blue one.")
        #expect(prose("at 9 a.m. tomorrow") == "At 9 a.m. tomorrow.")
    }

    @Test func spacesCollapse() {
        #expect(prose("  lots   of    space   here  ") == "Lots of space here.")
        #expect(compact("\tfind\t mail  from Sam ") == "Find mail from Sam")
    }

    @Test func sentenceStartsAreCapitalised() {
        #expect(prose("first point. second point? third point") == "First point. Second point? Third point.")
        #expect(prose("i think i'm late") == "I think I'm late.")
        #expect(prose("my iPhone and eBay order") == "My iPhone and eBay order.")
        #expect(compact("sam@example.com") == "sam@example.com")
    }

    @Test func frenchSpacingBeforeMarksIsKept() {
        #expect(prose("Tu viens ce soir ?", "fr") == "Tu viens ce soir ?")
        #expect(prose("euh , bonjour !", "fr") == "Bonjour !")
    }

    @Test func paragraphsSurvive() {
        #expect(prose("hi Sam,\n\num thanks for the note") == "Hi Sam,\n\nThanks for the note.")
    }

    // MARK: Compact vs prose

    @Test func compactAddsNoFullStop() {
        #expect(compact("um emails from Alex last week") == "Emails from Alex last week")
        #expect(compact("emails from Alex last week.") == "Emails from Alex last week")
        #expect(compact("what did Alex say about the budget?") == "What did Alex say about the budget?")
        #expect(compact("Call Sam. Then book the room.") == "Call Sam. Then book the room.")
    }

    @Test func proseFinishesTheSentence() {
        #expect(prose("thanks for the update") == "Thanks for the update.")
        #expect(prose("Is Friday good for you?") == "Is Friday good for you?")
        #expect(prose("Thanks for the update.") == "Thanks for the update.")
    }

    @Test func onlyFillersLeaveNothing() {
        #expect(prose("um uh, er.") == "")
        #expect(compact("hmm") == "")
        #expect(prose("") == "")
    }

    // MARK: Joining

    @Test func joinAddsOneSpace() {
        #expect(DictationCleaner.join("", "Hello") == "Hello")
        #expect(DictationCleaner.join("Hello", "") == "Hello")
        #expect(DictationCleaner.join("Dear Sam,", "Thanks.") == "Dear Sam, Thanks.")
        #expect(DictationCleaner.join("Dear Sam, ", "Thanks.") == "Dear Sam, Thanks.")
        #expect(DictationCleaner.join("Dear Sam,\n", "Thanks.") == "Dear Sam,\nThanks.")
    }

    @Test func continuingASentenceAddsNoCapital() {
        #expect(DictationCleaner.clean("um mail from Sam", mode: .compact, continuing: true) == "mail from Sam")
        #expect(DictationCleaner.clean("i think so", mode: .prose, continuing: true) == "I think so.")
        #expect(DictationCleaner.continuesSentence("Find"))
        #expect(DictationCleaner.continuesSentence("Dear Sam, "))
        #expect(!DictationCleaner.continuesSentence("Done. "))
        #expect(!DictationCleaner.continuesSentence("Hi Sam,\n"))
        #expect(!DictationCleaner.continuesSentence(""))
        #expect(!DictationCleaner.continuesSentence("Really?"))
    }

    @Test func isQuickOnLongText() {
        let long = Array(repeating: "um so I I think, uh, we should , . meet", count: 2_000).joined(separator: " ")
        let start = ContinuousClock.now
        let out = DictationCleaner.clean(long, mode: .prose)
        #expect(ContinuousClock.now - start < .seconds(1))
        #expect(!out.contains(" um ") && !out.contains(" uh"))
    }
}
