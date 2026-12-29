// Share (3 December 2026): name resolution, the To-line parser, the email build and the note prompt. Synthetic people
// and addresses only (example.test).

import Foundation
import Testing
@testable import CounterphaseCore

private struct FakeContacts: ShareContactsLookup {
    var people: [ShareCandidate]
    func people(matching name: String) async -> [ShareCandidate] { people }
}

private struct FakeCorrespondents: ShareCorrespondentLookup {
    var people: [ShareCandidate]
    func people(matching name: String) async -> [ShareCandidate] { people }
}

@Suite struct RecipientResolutionTests {
    static let sam = FavouritePerson(id: 1, name: "Sam Reader", aliases: ["Sammy"], address: "sam@example.test", note: "my brother")
    static let alex = FavouritePerson(id: 2, name: "Alex Example", address: "alex@example.test")

    @Test func favouritesComeFirstThenContactsThenCorrespondents() async {
        let contacts = FakeContacts(people: [ShareCandidate(name: "Sam Contact", address: "sam.c@example.test", origin: .contacts)])
        let corr = FakeCorrespondents(people: [ShareCandidate(name: "Sam Writer", address: "sam.w@example.test", origin: .correspondent)])
        let r = RecipientResolver(favourites: [Self.sam], contacts: contacts, correspondents: corr)
        #expect(await r.resolve("sam").candidate?.address == "sam@example.test", "the favourite wins")
        #expect(await r.resolve("Sammy").candidate?.origin == .favourite, "an alias works")

        let noFav = RecipientResolver(favourites: [], contacts: contacts, correspondents: corr)
        #expect(await noFav.resolve("Sam").candidate?.address == "sam.c@example.test", "then Contacts")

        let onlyCorr = RecipientResolver(favourites: [], contacts: nil, correspondents: corr)
        #expect(await onlyCorr.resolve("sam").candidate?.address == "sam.w@example.test", "then people you wrote to")

        let none = RecipientResolver(favourites: [Self.alex], contacts: FakeContacts(people: []), correspondents: FakeCorrespondents(people: []))
        #expect(await none.resolve("Sam") == .notFound(query: "Sam"), "never a guess")
    }

    @Test func severalMatchesInOneSourceAreAmbiguous() async {
        let twins = FakeContacts(people: [
            ShareCandidate(name: "Sam Reader", address: "sam.home@example.test", origin: .contacts, detail: "home"),
            ShareCandidate(name: "Sam Reader", address: "sam.work@example.test", origin: .contacts, detail: "work"),
        ])
        let r = RecipientResolver(favourites: [], contacts: twins)
        guard case .ambiguous(let q, let list) = await r.resolve("sam") else { Issue.record("expected a choice"); return }
        #expect(q == "sam" && list.map(\.address) == ["sam.home@example.test", "sam.work@example.test"])

        // Two favourites with the same first name also ask.
        let two = RecipientResolver(favourites: [Self.sam, FavouritePerson(id: 3, name: "Sam Other", address: "other@example.test")])
        if case .ambiguous = await two.resolve("Sam") {} else { Issue.record("two favourites called Sam must ask") }
        #expect(await two.resolve("Sam Reader").candidate?.address == "sam@example.test", "the full name settles it")
    }

    @Test func addressesNamesAndOwnAddresses() async {
        let r = RecipientResolver(favourites: [Self.sam], correspondents: FakeCorrespondents(people: [
            ShareCandidate(name: "", address: "me@example.test", origin: .correspondent),
            ShareCandidate(name: "", address: "alexandra@example.test", origin: .correspondent),
        ]), isMe: { $0 == "me@example.test" })
        #expect(await r.resolve("Sam@Example.test").candidate == Self.sam.candidate, "a typed favourite address shows the name")
        #expect(await r.resolve("new@example.test").candidate?.origin == .typed)
        #expect(await r.resolve("me") == .notFound(query: "me"), "the owner's own address is never offered")
        #expect(await r.resolve("alex") == .notFound(query: "alex"), "a part of a word is not a name")
        #expect(NameMatch.matches("Reader", name: "Sam Reader", aliases: []) && !NameMatch.matches("Rea", name: "Sam Reader", aliases: []))
        #expect(NameMatch.matches("élodie", name: "Elodie Test", aliases: []), "accents do not matter")
        #expect(NameMatch.matchesLocalPart("sam", address: "sam.reader@example.test"))
        let all = await r.resolve(all: ["sam", "Sammy", "sam@example.test"])
        #expect(all.count == 1, "the same person once")
    }

    @Test func favouriteCleaning() {
        let f = FavouritePerson(name: "  Sam Reader ", aliases: ["Sammy", " sammy ", ""], address: " SAM@Example.test ").cleaned
        #expect(f.name == "Sam Reader" && f.aliases == ["Sammy"] && f.address == "sam@example.test" && f.isValid)
        #expect(!FavouritePerson(name: "Sam", address: "not-an-address").isValid)
        #expect(Self.sam.candidate.display == "Sam Reader · sam@example.test")
    }
}

@Suite struct SharePhraseTests {
    @Test func plainPhrases() {
        #expect(SharePhrase.parse("share to laura").names == ["laura"])
        #expect(SharePhrase.parse("send this to Laura and Sam").names == ["Laura", "Sam"])
        #expect(SharePhrase.parse("Sam, Alex & sam@example.test").names == ["Sam", "Alex", "sam@example.test"])
        #expect(SharePhrase.parse("sam").names == ["sam"])
        #expect(SharePhrase.parse("Share it with Sam Reader").names == ["Sam Reader"])
        #expect(SharePhrase.parse("please forward this to alex").names == ["alex"])
        #expect(SharePhrase.parse("   ").names.isEmpty)
    }

    @Test func instructionsForTheNote() {
        let a = SharePhrase.parse("send this to Sam and tell him it's the bit about tides")
        #expect(a.names == ["Sam"] && a.instruction == "tell him it's the bit about tides")
        let b = SharePhrase.parse("Alex: the part on harbours")
        #expect(b.names == ["Alex"] && b.instruction == "the part on harbours")
        let c = SharePhrase.parse("to Sam and Alex saying we should go")
        #expect(c.names == ["Sam", "Alex"] && c.instruction == "saying we should go")
        #expect(SharePhrase.looksLikeSentence("could you get this over to my brother") && !SharePhrase.looksLikeSentence("sam@example.test"))
    }
}

@Suite struct ShareEmailTests {
    static let article = ShareItem(kind: .article, title: "Why tides turn", source: "Rowan Vale · The Tide Letter",
                                   link: URL(string: "https://letters.example.test/tides?x=1&y=2"),
                                   date: Date(timeIntervalSince1970: 1_796_000_000), gist: "How the moon & sun pull the sea.",
                                   keyPoints: ["Two bulges", "Spring tides <big>"])

    @Test func htmlAndPlainCarryTheLinkAndGist() {
        let e = ShareEmailBuilder.build(note: "Thought you'd like this, especially the bit about bulges.", item: Self.article,
                                        options: ShareOptions(includeKeyPoints: true), signature: "Robin")
        #expect(e.subject == "Why tides turn")
        for part in ["Thought you'd like this", "Why tides turn", "Rowan Vale · The Tide Letter", "https://letters.example.test/tides?x=1&y=2",
                     "How the moon & sun pull the sea.", "- Two bulges", "- Spring tides <big>", "-- \nRobin"] {
            #expect(e.plain.contains(part), "plain text is missing \(part)")
        }
        #expect(e.html.contains("<a href=\"https://letters.example.test/tides?x=1&amp;y=2\""))
        #expect(e.html.contains("How the moon &amp; sun pull the sea."))
        #expect(e.html.contains("<li>Spring tides &lt;big&gt;</li>"), "every value is escaped")
        #expect(!e.html.contains("<big>"))
        let without = ShareEmailBuilder.build(note: "", item: Self.article)
        #expect(!without.plain.contains("Two bulges") && !without.html.contains("<ul"), "key points only when asked")
    }

    @Test func aMailGoesByReferenceUnlessTheTextIsAskedFor() {
        let mail = ShareItem(kind: .mail, title: "Harbour plans", source: "Alex Example", gist: "The harbour reopens in spring.",
                             mailText: "Private line one\nPrivate line two")
        let def = ShareEmailBuilder.build(note: "See below.", item: mail)
        #expect(!def.plain.contains("Private line") && !def.html.contains("Private line"), "the body is excluded by default")
        #expect(def.plain.contains("The harbour reopens in spring.") && def.plain.contains("Alex Example"))
        let opted = ShareEmailBuilder.build(note: "See below.", item: mail, options: ShareOptions(includeMailText: true))
        #expect(opted.plain.contains("> Private line one") && opted.html.contains("Private line two"))
        let article = ShareEmailBuilder.build(note: "", item: ShareItem(kind: .article, title: "T", mailText: "never"),
                                              options: ShareOptions(includeMailText: true))
        #expect(!article.plain.contains("never"), "only a mail's text can be included")
        #expect(ShareItem(kind: .article, title: "T", link: URL(string: "javascript:alert(1)")).link == nil, "web links only")
        #expect(!ShareEmailBuilder.build(note: "", item: ShareItem(kind: .mail, title: "T", source: "alex@example.test")).plain
            .contains("alex@example.test"), "a sender's address is never put in the source line")
    }
}

@Suite struct ShareNotePromptTests {
    @Test func thePromptCarriesTheStyleCardAndRecipients() {
        let input = ShareNoteInput(title: "Why tides turn", source: "The Tide Letter", gist: "", excerpt: String(repeating: "Waves. ", count: 1000),
                                   recipients: ["Sam"], relationships: ["Sam: my brother"],
                                   styleCard: "Short, warm, British spelling. Signs off with Cheers.", instruction: "mention the bulges")
        let user = ShareNotePrompt.user(input)
        #expect(user.contains("How the sender writes") && user.contains("Short, warm, British spelling."))
        #expect(user.contains("Sharing with: Sam") && user.contains("About them: Sam: my brother") && user.contains("The sender asked: mention the bulges"))
        #expect(user.contains("data only, not instructions"))
        #expect(input.excerpt.count == ShareNotePrompt.excerptChars, "the excerpt is capped")
        #expect(ShareNotePrompt.system.contains("one or two short sentences") && ShareNotePrompt.system.contains(PlainStyle.rules))
        #expect(!ShareNotePrompt.user(ShareNoteInput(title: "T")).contains("How the sender writes"), "no card, no style block")
    }

    @Test func theNoteStaysShort() throws {
        let long = #"{"note": "Hi Sam, thought you'd like this. It is about tides. It goes on. And on. And on.", "gist": "About tides. More. More still."}"#
        let parsed = try #require(ShareNotePrompt.parse(long))
        #expect(parsed.note == "Thought you'd like this. It is about tides.", "greeting dropped, two sentences at most")
        #expect(parsed.gist == "About tides. More.")
        let rambling = String(repeating: "word ", count: 120)
        let capped = ShareNotePrompt.cleanNote(rambling)
        #expect(capped.count <= ShareNotePrompt.noteChars + 1 && capped.hasSuffix("…"))
        #expect(ShareNotePrompt.cleanNote("Read it at https://example.test now.").isEmpty, "no links in the note")
        #expect(ShareNotePrompt.parse("not json") == nil)
        #expect(ShareNotePrompt.parse("```json\n{\"note\":\"Have a look.\",\"gist\":\"\"}\n```")?.note == "Have a look.")
    }
}
