// Reply style, the pure parts: the authored part of a reply (quote and signature cut), phrases deleted from a draft
// (filled gaps are not style), anonymised and capped exemplars, the contradiction rule (an explicit greeting or closing
// wins), the cache key moving with the style, when a card is due, and the distillation answer's checks. Invented text.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct ReplyStyleTextTests {
    @Test func theAuthoredPartLeavesOutTheQuoteAndTheSignature() {
        let sent = """
            Hi Wren,

            Friday is fine. Bring the maps.

            Cheers,
            Sol
            --\u{20}
            Sol Ferrer · Allotment society
            On Tue, 1 Dec 2026 at 09:00, Wren Hollis <wren@example.test> wrote:
            > Is Friday still on? [time] please
            """
        let t = ReplyStyleText.authored(sent)
        #expect(t == "Hi Wren,\n\nFriday is fine. Bring the maps.\n\nCheers,\nSol")
        #expect(!t.contains("wrote") && !t.contains(">") && !t.contains("Allotment"))
        #expect(ReplyStyleText.authored("Thanks!\n\nSent from my iPhone") == "Thanks!")
    }

    @Test func deletedPhrasesSkipFilledGapsAndRewrites() {
        let proposed = "Hi Wren,\n\nThank you for your email. Friday works, after [time]. I hope this helps.\n\nBest regards,"
        let sent = "Hi Wren,\n\nFriday works, after 6.\n\nCheers,"
        let removed = ReplyStyleText.removedPhrases(proposed: proposed, sent: sent)
        #expect(removed.contains("Thank you for your email."))
        #expect(removed.contains("I hope this helps."))
        #expect(removed.contains("Best regards"))
        #expect(!removed.contains { $0.contains("[time]") }, "filling a gap is not a style change")
        let rewrite = ReplyStyleText.removedPhrases(proposed: "one two three four five six seven eight nine ten", sent: "Completely different.")
        #expect(rewrite.isEmpty, "a whole rewrite is not a phrase")
    }

    @Test func exemplarsAreAnonymisedAndCapped() {
        let long = "Hi Wren, call me on +1 202-555-0104 or write to sol@example.test, see https://plots.example/map. "
            + String(repeating: "We can split the seed order again this spring. ", count: 12)
        let e = ReplyStyleText.exemplar(long, names: ["Wren"])
        #expect(e.count <= 282 && e.hasSuffix("…"))
        #expect(e.hasPrefix("Hi [name], call me on [number] or write to [address], see [link]."))
    }

    @Test func atMostTwoExemplarsNewestFirstForThatContactAndLanguage() {
        let s = (1...4).map { StyleSample(kind: .scratch, ref: "r\($0)", language: "en", contact: "wren@example.test", text: "Reply \($0).", ts: $0) }
            + [StyleSample(kind: .scratch, ref: "fr", language: "fr", contact: "wren@example.test", text: "Réponse.", ts: 9),
               StyleSample(kind: .scratch, ref: "x", language: "en", contact: "other@example.test", text: "Other.", ts: 10)]
        #expect(ReplyStyle.exemplars(s, contact: "Wren@example.test", language: "en") == ["Reply 4.", "Reply 3."])
        let hint = ReplyStyleHint(language: "en", card: "Short.", exemplars: ["a", "b", "c"])
        #expect(hint.exemplars.count == 2)
    }
}

@Suite struct ReplyStyleRuleTests {
    let learned = ReplyStyleHint(language: "en", card: "Short and warm.", greeting: "Hey {first},", closing: "Cheers,")

    @Test func learnedGreetingAndClosingFillTheDefaults() {
        let f = ReplyStyle.frame(explicit: ReplyFrame(), hint: learned)
        #expect(f.greeting == "Hey {first}," && f.closing == "Cheers,")
        #expect(f.apply(body: "Friday works.", firstName: "Wren") == "Hey Wren,\n\nFriday works.\n\nCheers,")
    }

    @Test func anExplicitGreetingOrClosingAlwaysWins() {
        let mine = ReplyFrame(greeting: "Dear {first},", closing: ReplyFrame.defaultClosing)
        let f = ReplyStyle.frame(explicit: mine, hint: learned)
        #expect(f.greeting == "Dear {first},", "set by the owner")
        #expect(f.closing == "Cheers,", "left at the default, so the learned one applies")
        let both = ReplyFrame(greeting: "Hello {first},", closing: "Yours,")
        #expect(ReplyStyle.frame(explicit: both, hint: learned) == both)
    }

    @Test func withNothingLearnedTheDefaultSpeaksTheMailsLanguage() {
        let f = ReplyStyle.frame(explicit: ReplyFrame(), hint: ReplyStyleHint(language: "fr", card: "Court."))
        #expect(f.greeting == "Bonjour {first}," && f.closing == "Meilleures salutations,")
        #expect(ReplyStyle.frame(explicit: ReplyFrame(), hint: nil) == ReplyFrame())
    }

    @Test func theStyleRevisionChangesTheCacheKey() {
        func key(_ hint: ReplyStyleHint?, instructions: String = "") -> ReplyCacheKey {
            let frame = ReplyStyle.frame(explicit: ReplyFrame(), hint: hint)
            return ReplyCacheKey(account: "a", latestMessage: "m1", recipients: ["wren@example.test"], intent: "gist:thu ok",
                                 language: hint?.language ?? "", promptVersion: "v5", model: "m",
                                 styleRevision: ReplyStyle.revision(frame: frame, hint: hint, instructions: instructions))
        }
        let before = key(learned)
        var changed = learned
        changed.card = "Short, warm, no exclamation marks."
        #expect(key(learned) == before, "same style, same key")
        #expect(key(changed) != before, "a new card is a new proposal")
        #expect(key(nil) != before)
        #expect(key(learned, instructions: "Never offer a call.") != before, "new written instructions too")
        var exemplar = learned
        exemplar.exemplars = ["Friday is fine."]
        #expect(key(exemplar) != before)
    }

    @Test func aCardIsDueAfterFiveRepliesOrDailyOnceOneExists() {
        #expect(!StyleDistil.isDue(newSamples: 4, card: nil, now: 100))
        #expect(StyleDistil.isDue(newSamples: 5, card: nil, now: 100))
        let card = StyleBody(language: "en", learned: "Short.", distilledAt: 1_000)
        #expect(!StyleDistil.isDue(newSamples: 1, card: card, now: 1_000 + 3_600))
        #expect(StyleDistil.isDue(newSamples: 1, card: card, now: 1_000 + 86_400))
        #expect(!StyleDistil.isDue(newSamples: 0, card: card, now: 1_000 + 86_400 * 3))
    }

    @Test func editsAndRecentRepliesWeighMore() {
        let now = 200 * 86_400
        let edit = StyleSample(kind: .edit, ref: "e", language: "en", contact: "a@example.test", proposed: "x", text: "y", ts: now - 86_400)
        let sent = StyleSample(kind: .sent, ref: "s", language: "en", contact: "a@example.test", text: "y", ts: now)
        let oldEdit = StyleSample(kind: .edit, ref: "o", language: "en", contact: "a@example.test", proposed: "x", text: "y", ts: now - 180 * 86_400)
        #expect(edit.weight(now: now) > sent.weight(now: now))
        #expect(edit.weight(now: now) > oldEdit.weight(now: now))
        #expect(StyleDistil.pick([sent, oldEdit, edit], now: now).map(\.ref) == ["e", "s", "o"])
    }
}

@Suite struct StyleDistilPromptTests {
    @Test func theAnswerIsCheckedBeforeItBecomesACard() {
        let letters = ["wren@example.test": "A", "pat@example.test": "B"]
        let raw = #"""
            {"card": "Short replies. First names. Signs off Cheers.", "greeting": "Hi Wren,", "closing": "Cheers,",
             "contacts": [{"contact": "A", "note": "very informal, jokes"}, {"contact": "B", "note": "formal"}, {"contact": "Z", "note": "?"}]}
            """#
        let r = StyleDistilPrompt.parse(raw, contacts: letters, evidence: ["wren@example.test": 3, "pat@example.test": 1], userOwned: false)
        #expect(r?.card == "Short replies. First names. Signs off Cheers.")
        #expect(r?.greeting == nil, "a greeting naming someone is not a habit")
        #expect(r?.closing == "Cheers,")
        #expect(r?.contacts == [StyleContactNote(address: "wren@example.test", note: "very informal, jokes")],
                "one reply to B is not clear evidence; Z is unknown")
        let long = #"{"card": "\#(String(repeating: "word ", count: 200))", "greeting": "Hi {first},", "closing": "", "contacts": []}"#
        let capped = StyleDistilPrompt.parse(long, contacts: [:], evidence: [:], userOwned: false)
        #expect(capped?.card.split(separator: " ").count == StyleDistilPrompt.cardWords && capped?.greeting == "Hi {first}," && capped?.closing == nil)
        #expect(StyleDistilPrompt.parse("not json", contacts: [:], evidence: [:], userOwned: false) == nil)
    }

    @Test func thePromptSendsLettersNotAddressesAndShowsDeletions() {
        let s = [StyleSample(kind: .edit, ref: "e", language: "en", contact: "wren@example.test",
                             proposed: "Thank you for your email. Friday works.", text: "Friday works.", ts: 0)]
        let letters = StyleDistilPrompt.contactLetters(s)
        let user = StyleDistilPrompt.user(language: "en", samples: s, current: nil, contacts: letters, now: 86_400 * 2)
        #expect(user.contains("contact A") && !user.contains("wren@example.test"))
        #expect(user.contains("Deleted from the draft: \"Thank you for your email.\""))
        #expect(StyleDistilPrompt.system.contains(PlainStyle.rules), "plain style in every prompt")
        let mine = StyleBody(language: "en", learned: "x", userText: "I keep it short.")
        let own = StyleDistilPrompt.user(language: "en", samples: s, current: mine, contacts: letters, now: 0)
        #expect(own.contains("wrote this card themselves") && own.contains("I keep it short."))
    }
}
