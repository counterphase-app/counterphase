// Ask learns, in the app (8 December 2026): "remember that…" goes to the knowledge store Settings → Learning & You
// lists, a remembered alias resolves the recipient and the person asked about, a pick among several addresses wins next
// time, every request counts on the Learning card, and "reply to <person>" lists their emails Matters now first and
// opens Reply on the one picked. Every name and address here is invented; nothing is sent.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
import GRDB
@testable import CounterphaseUI

/// What a draft call was given, readable from any thread.
private final class DraftBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: (prompt: String, name: String?, language: String?)?
    func set(_ v: (prompt: String, name: String?, language: String?)) { lock.lock(); value = v; lock.unlock() }
    var get: (prompt: String, name: String?, language: String?)? { lock.lock(); defer { lock.unlock() }; return value }
}

private enum Lx {
    // Tuesday 8 December 2026, 10:00 UTC.
    static let now = Date(timeIntervalSince1970: 1_796_724_000)
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(secondsFromGMT: 0)!
        c.locale = Locale(identifier: "en_GB")
        return c
    }()
    static func ago(_ days: Double) -> Timestamp { Timestamp(now.addingTimeInterval(-days * 86_400).timeIntervalSince1970) }

    static let dinner = MailItem(id: 21, from: "Priya Shah", addr: "priya@example.test", subject: "Dinner Sunday", ts: ago(5),
                                 matters: true, summary: "Priya asks whether Sunday dinner at seven still works.")
    static let trip = MailItem(id: 22, from: "Priya Shah", addr: "priya@example.test", subject: "Trip dates", ts: ago(1),
                               summary: "Priya suggests the trip dates for March.")
    static let photos = MailItem(id: 23, from: "Priya Shah", addr: "priya@example.test", subject: "Photos", ts: ago(9))
    static let samWork = MailItem(id: 31, from: "Sam Lee", addr: "sam@work.example", subject: "Quarterly figures", ts: ago(2))
    static let samHome = MailItem(id: 32, from: "Sam Lee", addr: "sam.lee@home.example", subject: "Bike ride", ts: ago(3))
    static let alex = MailItem(id: 41, from: "Alex Moss", addr: "alex@example.test", subject: "Garden", ts: ago(4))

    @MainActor static func shell(_ items: [MailItem]) -> ShellModel {
        let mail = MailViewModel(items: items, actions: PreviewMailActions(), clock: MailClock(now: now, calendar: calendar))
        mail.replyAutosave = MemoryReplyAutosave()
        mail.replyContext = { item in
            ReplyContext(reply: ([item.addr], []), replyAll: ([item.addr], []), subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail)
        shell.taught.now = { now }
        for ask in [shell.mail.ask, shell.brief.ask, shell.upcoming.ask] {
            ask.now = { now }
            ask.calendar = calendar
            ask.services.ask = { request in
                AsyncThrowingStream { out in out.yield("From \(request.items.first?.source ?? "nobody") [1]."); out.finish() }
            }
        }
        return shell
    }
}

@MainActor @Suite struct AskLearningTests {
    @Test func rememberThatSavesToTheKnowledgeStoreSettingsListsWithUndo() async {
        let shell = Lx.shell([Lx.dinner, Lx.trip])
        let ask = shell.brief.ask
        await ask.ask("remember that mum is priya@example.test")

        #expect(ask.state == .remembered("Remembered: Mum is priya@example.test"))
        #expect(ask.rememberedNow?.says == "Mum is priya@example.test")
        // Saved where Settings → Learning & You reads, as an ordinary fact record.
        #expect(shell.taught.remembered.map(\.says) == ["Mum is priya@example.test"])
        let stored = try? shell.taught.store.records(states: [.active]).filter(AskMemory.isRemembered)
        #expect(stored?.count == 1 && stored?.first?.kind == .fact)
        #expect(ask.lastRequest == nil, "nothing went to a model")

        await ask.undoRemember()
        #expect(shell.taught.remembered.isEmpty && ask.state == .idle)
    }

    @Test func aRememberedAliasResolvesTheRecipientAndThePersonAskedAbout() async {
        let shell = Lx.shell([Lx.dinner, Lx.trip, Lx.alex])
        _ = shell.taught.rememberFromAsk("Mum is priya@example.test")
        _ = shell.taught.rememberFromAsk("Write to mum in French")

        // "write an email to mum": the alias wins before Contacts and history, and the note sets the language.
        let box = DraftBox()
        shell.brief.ask.services.draftNewEmail = { prompt, name, language in
            box.set((prompt, name, language))
            return AskEmailDraft(subject: "Sunday", body: "Bonjour")
        }
        await shell.brief.ask.ask("write an email to mum about Sunday lunch")
        let drafted = box.get
        #expect(shell.mail.newCompose?.to == ["priya@example.test"])
        #expect(drafted?.name == "Priya Shah" && drafted?.language == "French")
        #expect(drafted?.prompt.contains("- Write to mum in French") == true, "the note goes with the draft")

        // "what did mum say?": her mail is found, and the remembered fact goes with the question.
        await shell.mail.ask.ask("what did mum say?")
        let request = shell.mail.ask.lastRequest
        #expect(request?.items.first?.source == "Priya Shah")
        #expect(request?.items.contains { $0.source == "Alex Moss" } == false)
        #expect(request?.memory.contains("Mum is priya@example.test") == true)
        #expect(request?.question == "what did mum say?", "the reader's words are sent as written")
    }

    @Test func pickingOneRecipientMakesItWinNextTime() async {
        let shell = Lx.shell([Lx.samWork, Lx.samHome])
        let ask = shell.brief.ask
        await ask.ask("write an email to Sam about the bike ride")
        #expect(ask.pendingEmail?.candidates.count == 2)
        #expect(ask.answered.map { AskModel.shownText($0) }?.hasPrefix("Which recipient did you mean") == true)
        let first = ask.pendingEmail!.candidates[0].address

        await ask.ask("1")
        #expect(shell.mail.newCompose?.to == [first])
        #expect(shell.taught.remembered.map(\.says) == ["Use \(first) for Sam"], "the pick is kept, and Settings shows it")
        #expect(AskMemory.preferenceName(shell.taught.remembered[0]) == "sam")

        // Next time: no question, the picked address at once.
        shell.mail.newCompose = nil
        await ask.ask("write an email to Sam about Saturday")
        #expect(ask.pendingEmail == nil)
        #expect(shell.mail.newCompose?.to == [first])

        // Picking the other one later replaces the preference rather than adding a second.
        _ = shell.taught.rememberFromAsk(AskMemory.preferenceSentence(name: "Sam", address: "sam.lee@home.example"), preferenceFor: "Sam")
        #expect(shell.taught.remembered.map(\.says) == ["Use sam.lee@home.example for Sam"])
    }

    @Test func rememberOnTheCardOpensAFieldSavesAndUndoes() async {
        let shell = Lx.shell([Lx.alex])
        let ask = shell.mail.ask
        await ask.ask("what did the plumber say?")
        #expect(ask.state == .notFound && ask.offersTeach, "offered under a not-found line too")

        ask.beginTeach(notQuite: true)
        #expect(ask.isTeaching)
        ask.teachText = "the plumber is Ruth Ade"
        await ask.saveTeach()
        #expect(ask.rememberedNow?.line == "Remembered: The plumber is Ruth Ade")
        #expect(shell.taught.remembered.map(\.says) == ["The plumber is Ruth Ade"])
        #expect(shell.taught.askLearning().counts[.notQuite] == 1)

        await ask.undoRemember()
        #expect(shell.taught.remembered.isEmpty && ask.teach == .closed)

        ask.beginTeach()
        ask.teachText = "something"
        ask.cancelTeach()
        #expect(ask.teach == .closed && shell.taught.remembered.isEmpty, "Cancel saves nothing")
    }
}

@MainActor @Suite struct LearningCardTests {
    @Test func askRequestsAndRememberedFactsReachWhatCounterphaseLearnt() async throws {
        let shell = Lx.shell([Lx.dinner, Lx.trip, Lx.samWork])
        await shell.mail.ask.ask("what did Priya Shah say about dinner?")
        await shell.mail.ask.ask("anything about the quarterly figures?")
        shell.mail.ask.clear()
        await shell.brief.ask.ask("write an email to Sam Lee about the figures")
        await shell.brief.ask.ask("remember that Sam prefers short emails")

        let learnt = shell.taught.askLearning()
        #expect(learnt.counts[.personLookup] == 1 && learnt.counts[.mailLookup] == 1 && learnt.counts[.emailDraft] == 1)
        #expect(learnt.counts[.remembered] == 1)
        #expect(learnt.remembered == 1 && learnt.asked == 3)

        var counts = LearningCounts()
        counts.ask = learnt
        let line = LearningCopy.line(.ask, counts)
        #expect(line.state == .inUse && line.text == "Remembers 1 thing you told it")
        #expect(line.detail.first?.hasPrefix("From 3 questions this month · mostly") == true)

        // Only the kind of request is kept, never the words.
        let raw = try await shell.taught.store.db.read { db in
            try String.fetchOne(db, sql: "SELECT value FROM meta WHERE key = ?", arguments: [AskLearningStore.key])
        }
        #expect(raw?.contains("Priya") == false && raw?.contains("figures") == false)

        // Reset forgets the counts and learnt picks; what you told it stays until you forget it.
        _ = shell.taught.rememberFromAsk("Use sam@work.example for Sam Lee", preferenceFor: "Sam Lee")
        shell.taught.resetAskLearning()
        #expect(shell.taught.askLearning().asked == 0)
        #expect(shell.taught.remembered.map(\.says) == ["Sam prefers short emails"])
        // Forget in Settings, with Undo.
        let batch = shell.taught.forgetRemembered(shell.taught.remembered[0].id)
        #expect(shell.taught.remembered.isEmpty)
        shell.taught.undo(batch: batch!)
        #expect(shell.taught.remembered.count == 1)
        // Edit in Settings: Ask reads the new words.
        shell.taught.editRemembered(shell.taught.remembered[0].id, says: "Sam is sam@work.example")
        #expect(AskMemory.addresses(for: "Sam", in: shell.taught.askFacts()) == ["sam@work.example"])
    }

    @Test func rememberingDoesNotMoveTheKnowledgeRevision() throws {
        let shell = Lx.shell([])
        let before = try shell.taught.store.revision()
        _ = shell.taught.rememberFromAsk("Mum is priya@example.test")
        #expect(try shell.taught.store.revision() == before, "a remembered fact sorts no mail, so nothing re-indexes")
    }
}

@MainActor @Suite struct AskMattersFirstTests {
    @Test func mattersNowRanksAheadOfTheInboxAndArchivedMailWhichStaysAnswerable() {
        let inbox = [Lx.trip, Lx.dinner]   // trip: held back, newer; dinner: Matters now
        let archived = AskItem(id: MailAsk.itemID(99), area: .mail, source: "Priya Shah", title: "Old plans",
                               published: Lx.now)
        let agenda = AskItem(id: "agenda:e1", area: .agenda, source: "Home", title: "Dinner")
        let items = [archived, MailAsk.item(Lx.trip), agenda, MailAsk.item(Lx.dinner)]
        let ordered = MailAsk.mattersFirst(items, inbox: inbox)
        #expect(ordered.map(\.id) == ["mail:21", "mail:22", "agenda:e1", "mail:99"])
        #expect(ordered.count == items.count, "archived mail is still there to answer from")
    }

    @Test func replyToAPersonWithSeveralEmailsAsksWhichMattersFirstAndOpensReplyOnThePick() async {
        let shell = Lx.shell([Lx.trip, Lx.dinner, Lx.photos, Lx.alex])
        let ask = shell.brief.ask
        await ask.ask("reply to Priya")

        #expect(ask.pendingReply?.candidates.map(\.id) == [21, 22, 23], "Matters now first, then newest first")
        let shown = ask.answered.map { AskModel.shownText($0) } ?? ""
        #expect(shown == "Which email from Priya do you want to reply to? 1. ‘Dinner Sunday’ (3 Dec) · 2. ‘Trip dates’ (7 Dec) · 3. ‘Photos’ (29 Nov)")
        #expect(ask.lastRequest == nil, "no model call")

        await ask.ask("trip")
        #expect(ask.pendingReply == nil)
        #expect(shell.tab == .mail && shell.mail.openItem?.id == 22)
        #expect(shell.mail.compose?.itemID == 22 && shell.mail.compose?.to == ["priya@example.test"])
        #expect(shell.taught.askLearning().counts[.reply] == 1)
    }

    @Test func replyToAnAliasWithOneEmailOpensReplyAtOnce() async {
        let shell = Lx.shell([Lx.dinner, Lx.alex])
        _ = shell.taught.rememberFromAsk("Mum is priya@example.test")
        await shell.brief.ask.ask("reply to mum")
        #expect(shell.brief.ask.pendingReply == nil && shell.mail.compose?.itemID == 21)
    }

    @Test func replyToSomeoneWithNoMailAnswersAsUsual() async {
        let shell = Lx.shell([Lx.alex])
        await shell.mail.ask.ask("reply to Jordan")
        #expect(shell.mail.ask.pendingReply == nil && shell.mail.compose == nil)
        #expect(shell.mail.ask.state == .notFound || shell.mail.ask.answered != nil)
    }
}
