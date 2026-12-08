// What Ask remembers, read by code (8 December 2026): "remember that…" in Ask, aliases and preferred addresses, the
// notes that go with a question or a draft, the Learning card's Ask row, and the "reply to <person>" picker. Every
// name and address here is invented.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct AskMemoryTests {
    static let now: Timestamp = 1_796_119_200

    // MARK: Teaching typed into Ask

    @Test func directTeachingIsReadAsOnePlainFact() {
        #expect(AskMemory.teaching("remember that mum is priya@example.test") == "Mum is priya@example.test")
        #expect(AskMemory.teaching("Remember I prefer Sam's work email.") == "I prefer Sam's work email")
        #expect(AskMemory.teaching("remember to write to Sam in French") == "Write to Sam in French")
        #expect(AskMemory.teaching("always use priya@example.test for mum") == "Always use priya@example.test for mum")
        #expect(AskMemory.teaching("please remember: Alex signs as Lex") == "Alex signs as Lex")
        #expect(AskMemory.teaching("From now on write to Sam in French") == "From now on write to Sam in French")
    }

    @Test func questionsRemindersAndEmptyTeachingAreNotFacts() {
        #expect(AskMemory.teaching("what did mum say about Sunday?") == nil)
        #expect(AskMemory.teaching("remind me to call Sam") == nil)
        #expect(AskMemory.teaching("remember to call Sam tomorrow at 5pm") == nil, "a time makes it a reminder")
        #expect(AskMemory.teaching("remember this") == nil)
        #expect(AskMemory.teaching("do you remember the plumber's quote?") == nil)
    }

    @Test func aRememberedFactIsAnOrdinaryFactRecordMarkedAsFromAsk() {
        let r = AskMemory.make("mum is priya@example.test.", now: Self.now)
        #expect(r.kind == .fact && r.state == .active && r.origin == .told)
        #expect(r.says == "Mum is priya@example.test")
        #expect(r.id.hasPrefix(AskMemory.idPrefix))
        #expect(AskMemory.isRemembered(r) && !FeedbackNote.isNote(r), "never one of the notes that could not be used")
        let pref = AskMemory.make(AskMemory.preferenceSentence(name: "Sam", address: "Sam@Work.example"), now: Self.now,
                                  preferenceFor: "Sam")
        #expect(pref.says == "Use sam@work.example for Sam")
        #expect(AskMemory.preferenceName(pref) == "sam" && AskMemory.preferenceName(r) == nil)
        #expect(pref.origin == .behaviour)
    }

    // MARK: Aliases

    @Test func aliasesAreReadFromTheSentenceAsItIsNow() {
        #expect(AskMemory.alias("Mum is priya@example.test") == .init(name: "Mum", address: "priya@example.test"))
        #expect(AskMemory.alias("My mum's email is Priya@Example.test") == .init(name: "mum", address: "priya@example.test"))
        #expect(AskMemory.alias("Always use priya@example.test for mum") == .init(name: "mum", address: "priya@example.test"))
        #expect(AskMemory.alias("Use sam@work.example for Sam") == .init(name: "Sam", address: "sam@work.example"))
        #expect(AskMemory.alias("Email Sam Lee at sam@home.example") == .init(name: "Sam Lee", address: "sam@home.example"))
        #expect(AskMemory.alias("priya@example.test is mum") == .init(name: "mum", address: "priya@example.test"))
        #expect(AskMemory.alias("Write to Sam in French") == nil)
        #expect(AskMemory.alias("I prefer Sam's work email") == nil)
    }

    @Test func aRememberedAddressIsFoundByTheNameAsWrittenNewestFirst() {
        let older = AskMemory.make("Use sam@home.example for Sam", now: Self.now - 100, preferenceFor: "Sam")
        let newer = AskMemory.make("Sam is sam@work.example", now: Self.now)
        var forgotten = AskMemory.make("Sam is sam@old.example", now: Self.now + 5)
        forgotten.state = .retired
        let mum = AskMemory.make("mum is priya@example.test", now: Self.now)
        let facts = [older, newer, forgotten, mum]
        #expect(AskMemory.addresses(for: "Sam", in: facts) == ["sam@work.example", "sam@home.example"])
        #expect(AskMemory.addresses(for: "my Mum", in: facts) == ["priya@example.test"])
        #expect(AskMemory.addresses(for: "Alex", in: facts).isEmpty)
        #expect(AskMemory.named(in: "what did mum say about Sunday?", records: facts).map(\.address) == ["priya@example.test"])
        #expect(AskMemory.named(in: "what did mummy say?", records: facts).isEmpty, "whole words only")
    }

    // MARK: Notes for a prompt

    @Test func onlyTheNotesAboutThePersonOrTheQuestionGoWithIt() {
        let facts = [AskMemory.make("Write to Sam in French", now: Self.now),
                     AskMemory.make("Mum is priya@example.test", now: Self.now - 1),
                     AskMemory.make("The plumber is Ruth Ade", now: Self.now - 2)]
        #expect(AskMemory.notes(question: "dinner on Sunday", names: ["Sam"], in: facts) == ["Write to Sam in French"])
        #expect(AskMemory.notes(question: "what did the plumber quote?", in: facts) == ["The plumber is Ruth Ade"])
        #expect(AskMemory.notes(question: "anything new?", in: facts).isEmpty)
        #expect(AskMemory.language(for: ["Sam"], in: facts) == "French")
        #expect(AskMemory.language(for: ["Priya"], in: facts) == nil)
        let many = (0..<10).map { AskMemory.make("Sam note \($0)", now: Self.now + Timestamp($0)) }
        #expect(AskMemory.notes(question: "", names: ["Sam"], in: many).count == AskMemory.promptCap, "bounded")
    }

    @Test func theNotesGoOutsideTheFenceAsTheReadersOwnWords() {
        let item = AskItem(id: "mail:1", area: .mail, source: "Sam Lee", title: "Trip dates", published: Date(timeIntervalSince1970: 1_796_000_000))
        let request = AskRequest(question: "what did Sam say?", items: [item], scope: .mail,
                                 now: Date(timeIntervalSince1970: TimeInterval(Self.now)), memory: ["Write to Sam in French"])
        let user = AskPrompt.user(request)
        #expect(user.contains("The reader asked Counterphase to remember:\n- Write to Sam in French"))
        #expect(user.range(of: "Write to Sam in French")!.lowerBound < user.range(of: "Title: Trip dates")!.lowerBound,
                "before the fenced items")
        #expect(!AskPrompt.user(AskRequest(question: "x", items: [item], scope: .mail, now: .now)).contains("remember"))
        #expect(AskMemory.withNotes("Write an email to Sam: dinner", notes: ["Write to Sam in French"])
            == "Write an email to Sam: dinner\nThings the user asked Counterphase to remember (follow them):\n- Write to Sam in French")
    }

    // MARK: The Learning card's Ask row

    @Test func theAskRowSaysWhatItRemembersAndWhatItWasAsked() {
        var c = LearningCounts()
        #expect(LearningCopy.line(.ask, c).state == .notStarted)
        c.ask = AskLearning(counts: [.mailLookup: 5, .emailDraft: 2, .notQuite: 1])
        let listening = LearningCopy.line(.ask, c)
        #expect(listening.state == .listening && listening.text == "Listening · 7 questions this month")
        #expect(listening.detail == ["Mostly mail lookups and emails drafted"])
        c.ask.remembered = 3
        c.ask.preferences = 1
        let inUse = LearningCopy.line(.ask, c)
        #expect(inUse.state == .inUse)
        #expect(inUse.text == "Remembers 2 things you told it; knows 1 address you picked")
        #expect(inUse.detail == ["From 7 questions this month · mostly mail lookups and emails drafted"])
        #expect(LearningCopy.lines(c).map(\.area) == [.mail, .feeds, .brief, .ask, .agents, .writing])
        #expect(LearningArea.ask.destination == nil)
    }

    @Test func requestKindsAreReadFromTheWordsAndTheScope() {
        #expect(AskSignal.kind("what did the plumber say?", scope: .mail, person: false) == .mailLookup)
        #expect(AskSignal.kind("what did Priya say?", scope: .brief, person: true) == .personLookup)
        #expect(AskSignal.kind("what does the episode say about sleep?", scope: .brief, person: false) == .podcast)
        #expect(AskSignal.kind("any meetings tomorrow?", scope: .brief, person: false) == .agendaLookup)
        #expect(AskSignal.kind("which videos are new?", scope: .brief, person: false) == .feedLookup)
        #expect(AskSignal.kind("free on Friday?", scope: .agenda, person: false) == .agendaLookup)
    }
}

@Suite struct AskReplyPickerTests {
    typealias C = AskReplyPicker.Candidate

    @Test func replyToAPersonNamesThemNeverAPronoun() {
        #expect(AskReplyPicker.intent("reply to Priya") == "Priya")
        #expect(AskReplyPicker.intent("Reply to mum's email") == "mum")
        #expect(AskReplyPicker.intent("reply to the email from Alex Moss") == "Alex Moss")
        #expect(AskReplyPicker.intent("respond to Sam about dinner") == "Sam")
        #expect(AskReplyPicker.intent("answer priya@example.test") == "priya@example.test")
        #expect(AskReplyPicker.intent("reply to her") == nil)
        #expect(AskReplyPicker.intent("reply to this") == nil)
        #expect(AskReplyPicker.intent("what did Priya reply?") == nil)
    }

    @Test func mattersNowComesFirstThenTheInboxThenArchivedNewestFirstInEach() {
        let archivedNew = C(id: 1, subject: "Old plans", from: "Priya", address: "p@example.test", ts: 900, archived: true)
        let inboxNew = C(id: 2, subject: "Trip dates", from: "Priya", address: "p@example.test", ts: 800)
        let mattersOld = C(id: 3, subject: "Dinner Sunday", from: "Priya", address: "p@example.test", ts: 100, matters: true)
        let inboxOld = C(id: 4, subject: "Photos", from: "Priya", address: "p@example.test", ts: 50)
        #expect(AskReplyPicker.ordered([archivedNew, inboxOld, inboxNew, mattersOld, inboxNew]).map(\.id) == [3, 2, 4, 1])
    }

    @Test func theQuestionListsTheEmailsAndAPickFindsOne() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        let list = [C(id: 3, subject: "Dinner Sunday", from: "Priya", address: "p@example.test", ts: 1_796_259_600, matters: true),
                    C(id: 2, subject: "Trip dates", from: "Priya", address: "p@example.test", ts: 1_795_824_000),
                    C(id: 1, subject: "Old plans", from: "Priya", address: "p@example.test", ts: 1_795_000_000, archived: true)]
        #expect(AskReplyPicker.question(person: "Priya", list, calendar: cal)
            == "Which email from Priya do you want to reply to? 1. ‘Dinner Sunday’ (3 Dec) · 2. ‘Trip dates’ (28 Nov) · 3. ‘Old plans’ (18 Nov, archived)")
        #expect(AskReplyPicker.pick("1", among: list)?.id == 3)
        #expect(AskReplyPicker.pick("the second one", among: list)?.id == 2)
        #expect(AskReplyPicker.pick("trip", among: list)?.id == 2)
        #expect(AskReplyPicker.pick("the one about dinner", among: list)?.id == 3)
        #expect(AskReplyPicker.pick("latest", among: list)?.id == 3)
        #expect(AskReplyPicker.pick("banana", among: list) == nil)
    }

    @Test func aMailIsTheirsByNameAddressRememberedAliasOrSignedName() {
        #expect(AskReplyPicker.matches("Priya", name: "Priya Shah", address: "ps@example.test"))
        #expect(AskReplyPicker.matches("priya", name: "", address: "priya.shah@example.test"))
        #expect(AskReplyPicker.matches("mum", name: "Priya Shah", address: "ps@example.test", remembered: ["ps@example.test"]))
        #expect(!AskReplyPicker.matches("mum", name: "Priya Shah", address: "ps@example.test"))
        #expect(AskReplyPicker.matches("mum", name: "", address: "", snippet: "See you Sunday. Love, Mum"))
        #expect(!AskReplyPicker.matches("Sam", name: "Samantha Ray", address: "ray@example.test"), "whole names only")
    }
}
