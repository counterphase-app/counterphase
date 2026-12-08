// Three Mail fixes (7 December 2026), with synthetic fixtures only:
// 1. Ask "This mail": an answer about one mail is forgotten when another mail opens, so it never shows under the new
//    mail's chip.
// 2. Conversation turns with no stored text (your replies in Sent, older archived mail) read it from the mailbox on
//    demand, one at a time, with a loading state and a one-line reason when it cannot be read.
// 3. The thread box is as tall as its turns (capped), not the full cap with a blank band.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct MailThreadAskFixesTests {

    // MARK: 1. Ask scoped to the open mail

    private func askItem(_ n: Int, _ title: String) -> AskItem {
        AskItem(id: "mail:\(n)", area: .mail, source: "Example Sender", title: title, detail: "",
                content: "The \(title.lowercased()) is on Friday.", published: Date(timeIntervalSince1970: 1_796_119_200))
    }

    private func focusedModel(open: @escaping @MainActor () -> AskItem?) -> AskModel {
        let m = AskModel(scope: .mail)
        m.services = AskServices(
            openItem: open,
            ask: { _ in
                AsyncThrowingStream { c in
                    c.yield("It is on Friday [1].")
                    c.finish()
                }
            })
        m.focusOpenItem = true
        return m
    }

    @Test func anAnswerAboutOneMailIsForgottenWhenAnotherMailOpens() async {
        var open: AskItem? = askItem(1, "Garden party")
        let m = focusedModel { open }
        await m.ask("When is it?")
        #expect(m.answered != nil)
        #expect(m.previousTurn != nil)
        #expect(m.resultOpenItemID == "mail:1")

        // The same mail again (a re-render) keeps the answer.
        m.openItemChanged(to: "mail:1")
        #expect(m.answered != nil)

        // Another mail opens: the old answer, its follow-up memory and its sources go; the focus stays.
        open = askItem(2, "School trip")
        m.question = "half-typed"
        m.openItemChanged(to: "mail:2")
        #expect(m.state == .idle)
        #expect(m.previousTurn == nil)
        #expect(m.items.isEmpty)
        #expect(m.resultOpenItemID == nil)
        #expect(m.focusOpenItem)
        #expect(m.question == "half-typed")
        #expect(m.fieldTitle == "Ask about this mail…")

        // A new question is about the new mail only.
        await m.ask("When is it?")
        #expect(m.lastRequest?.items.map(\.id) == ["mail:2"])
        #expect(m.lastRequest?.previous == nil)
    }

    @Test func closingTheReaderKeepsTheAnswer() async {
        let m = focusedModel { AskItem?.some(AskItem(id: "mail:1", area: .mail, source: "S", title: "T", detail: "",
                                                      content: "Friday.", published: Date(timeIntervalSince1970: 0))) }
        await m.ask("When?")
        m.openItemChanged(to: nil)
        #expect(m.answered != nil)
    }

    @Test func aGeneralAnswerIsNotTiedToTheOpenMail() async {
        var open: AskItem? = askItem(1, "Garden party")
        let m = focusedModel { open }
        m.focusOpenItem = false
        let books = askItem(3, "Library books")
        m.services.retrieve = { _ in [books] }
        await m.ask("When are the library books due?")
        #expect(m.answered != nil)
        #expect(m.resultOpenItemID == nil)
        open = askItem(2, "School trip")
        m.openItemChanged(to: "mail:2")
        #expect(m.answered != nil)
    }

    // MARK: 2. Conversation turns read on demand

    private func sentTurn(id: Int64 = 3019, snippet: String = "") -> MailItem {
        var item = MailFixtures.items[0]
        item.id = id
        item.mine = true
        item.inbox = false
        item.snippet = snippet
        item.summary = ""
        return item
    }

    private func model(stored: String? = nil) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                              body: { _ in nil })
        m.messageText = { _ in stored }
        return m
    }

    @Test func aSentReplyWithNoStoredTextIsReadWhenExpanded() async {
        let m = model()
        let item = sentTurn()
        var asked: [Int64] = []
        m.fetchConversationText = { it in
            asked.append(it.id)
            return .text("Thanks, Friday works for me.\n\nOn Sat, Kim wrote:\n> Does Friday suit?")
        }
        #expect(m.conversationTextState(for: item) == .loading)
        await m.loadConversationTextIfNeeded(item)
        #expect(asked == [3019])
        #expect(m.conversationTextState(for: item) == nil)
        #expect(m.conversationMessageText(for: item)?.hasPrefix("Thanks, Friday works") == true)

        // Read once per session.
        await m.loadConversationTextIfNeeded(item)
        #expect(asked == [3019])
    }

    @Test func storedTextIsNeverFetchedAgain() async {
        let m = model(stored: "Already here.")
        var calls = 0
        m.fetchConversationText = { _ in calls += 1; return .text("x") }
        await m.loadConversationTextIfNeeded(sentTurn())
        #expect(calls == 0)
        #expect(m.conversationTextState(for: sentTurn()) == nil)
    }

    @Test func aFailedReadSaysWhyInOneLineAndCanBeRetried() async {
        let m = model()
        let item = sentTurn()
        var answer: MailViewModel.ConversationTextState = .unavailable("Could not reach the mail server to read this message.")
        m.fetchConversationText = { _ in answer }
        await m.loadConversationTextIfNeeded(item)
        #expect(m.conversationTextState(for: item) == .unavailable("Could not reach the mail server to read this message."))
        answer = .text("Second time lucky.")
        await m.loadConversationTextIfNeeded(item)
        #expect(m.conversationMessageText(for: item) == "Second time lucky.")
    }

    @Test func anEmptyMessageAndNoMailboxEachSayWhy() async {
        let m = model()
        let item = sentTurn()
        #expect(m.conversationTextState(for: item) == .unavailable(MailViewModel.conversationTextNotKept))
        m.fetchConversationText = { _ in .text("  \n ") }
        await m.loadConversationTextIfNeeded(item)
        #expect(m.conversationTextState(for: item) == .unavailable("This message has no text to show."))
    }

    @Test func expandAllReadsOneTurnAtATime() async {
        let m = model()
        var running = 0
        var most = 0
        m.fetchConversationText = { it in
            running += 1
            most = max(most, running)
            try? await Task.sleep(for: .milliseconds(5))
            running -= 1
            return .text("Turn \(it.id)")
        }
        let turns = (1...4).map { sentTurn(id: Int64(4000 + $0)) }
        await withTaskGroup(of: Void.self) { group in
            for t in turns { group.addTask { await m.loadConversationTextIfNeeded(t) } }
        }
        #expect(most == 1)
        #expect(turns.allSatisfy { m.conversationMessageText(for: $0) == "Turn \($0.id)" })
    }

    @Test func plainTextComesFromThePlainPartElseTheHTML() {
        let plain = Data("""
            From: owner@example.test\r
            To: kim@example.test\r
            Subject: Re: Friday\r
            MIME-Version: 1.0\r
            Content-Type: text/plain; charset=utf-8\r
            \r
            Thanks, Friday works.\r
            """.utf8)
        #expect(MessageRender.plainText(raw: plain) == "Thanks, Friday works.")

        let html = Data("""
            From: owner@example.test\r
            To: kim@example.test\r
            Subject: Re: Friday\r
            MIME-Version: 1.0\r
            Content-Type: text/html; charset=utf-8\r
            \r
            <html><body><p>See you <b>Friday</b>.</p></body></html>\r
            """.utf8)
        let text = MessageRender.plainText(raw: html)
        #expect(text.contains("See you"))
        #expect(text.contains("Friday"))
        #expect(!text.contains("<"))
    }

    // MARK: 3. The thread box sizes to its turns

    @Test func theThreadBoxIsAsTallAsItsTurnsUpToTheCap() {
        #expect(ConversationList.scrolledHeight(rows: 112) == 112)
        #expect(ConversationList.scrolledHeight(rows: 112.4) == 113)
        #expect(ConversationList.scrolledHeight(rows: 900) == ConversationList.maxScrolledHeight)
        #expect(ConversationList.scrolledHeight(rows: 0) == ConversationList.maxScrolledHeight)
    }

    // MARK: 4. Unified chronological order & no auto-summarising while composing

    private func makeTurn(id: Int64, ts: Timestamp, mine: Bool) -> MailItem {
        var item = MailFixtures.items[0]
        item.id = id
        item.ts = ts
        item.mine = mine
        item.inbox = !mine
        return item
    }

    @Test func conversationOrdersCurrentChronologicallyAmongTurns() {
        let first = makeTurn(id: 1, ts: 100, mine: true)
        let current = makeTurn(id: 2, ts: 200, mine: false)
        let later = makeTurn(id: 3, ts: 300, mine: true)
        let ordered = ConversationList.orderedTurns(current: current, others: [later, first])
        #expect(ordered.map(\.id) == [1, 2, 3])
    }

    @Test func autoSummariseSkipsComposingAndSentMail() {
        var incoming = makeTurn(id: 10, ts: 100, mine: false)
        incoming.summary = ""
        incoming.summarised = false
        let sent = makeTurn(id: 11, ts: 200, mine: true)
        var alreadySummarised = incoming
        alreadySummarised.id = 12
        alreadySummarised.summary = "Already has a crisp summary."
        var alreadyAttempted = incoming
        alreadyAttempted.id = 13
        alreadyAttempted.summarised = true

        #expect(MailViewModel.shouldAutoSummariseOnOpen(item: incoming, composingItemID: nil, hasNewCompose: false) == true)
        #expect(MailViewModel.shouldAutoSummariseOnOpen(item: incoming, composingItemID: incoming.id, hasNewCompose: false) == false)
        #expect(MailViewModel.shouldAutoSummariseOnOpen(item: incoming, composingItemID: nil, hasNewCompose: true) == false)
        #expect(MailViewModel.shouldAutoSummariseOnOpen(item: sent, composingItemID: nil, hasNewCompose: false) == false)
        #expect(MailViewModel.shouldAutoSummariseOnOpen(item: alreadySummarised, composingItemID: nil, hasNewCompose: false) == false)
        #expect(MailViewModel.shouldAutoSummariseOnOpen(item: alreadyAttempted, composingItemID: nil, hasNewCompose: false) == false)
    }

    @Test func startReplySetsComposeBeforeOnOpenFires() {
        let incoming = makeTurn(id: 42, ts: 100, mine: false)
        let m = MailViewModel(items: [incoming], actions: PreviewMailActions(), clock: MailFixtures.clock)
        var composeIDDuringOnOpen: Int64?
        m.onOpen = { _ in
            composeIDDuringOnOpen = m.compose?.itemID
        }
        m.startReply(incoming)
        #expect(composeIDDuringOnOpen == incoming.id)
        #expect(m.compose?.itemID == incoming.id)
    }

    // MARK: 5. Grouped search threads & location suggestion formatting

    @Test func searchThreadsGroupDuplicateSubjectMessagesIntoOneRow() {
        var m1 = makeTurn(id: 101, ts: 300, mine: true); m1.subject = "Re: Mac App?"
        var m2 = makeTurn(id: 102, ts: 250, mine: false); m2.subject = "Re: Mac App?"
        var m3 = makeTurn(id: 103, ts: 200, mine: true); m3.subject = "Re: Mac App?"
        var other = makeTurn(id: 104, ts: 280, mine: false); other.subject = "Dinner tonight"
        let threads = MailSearchThreads.group([m1, other, m2, m3])
        #expect(threads.count == 2)
        #expect(threads[0].lead.id == 101)
        #expect(threads[0].count == 3)
        #expect(threads[1].lead.id == 104)
        #expect(threads[1].count == 1)
    }

    @Test func locationSuggestionFormatsWithoutDuplication() {
        let a = LocationSuggestion(title: "16–18 Montagu Place", subtitle: "London, W1H 2BQ, United Kingdom")
        #expect(a.formattedAddress == "16–18 Montagu Place, London, W1H 2BQ, United Kingdom")
        let b = LocationSuggestion(title: "London", subtitle: "London, United Kingdom")
        #expect(b.formattedAddress == "London, United Kingdom")
        let c = LocationSuggestion(title: "Deptford Better Leisure Centre", subtitle: "")
        #expect(c.formattedAddress == "Deptford Better Leisure Centre")
    }

    @Test func localDraftsPersistNewMessagesAndRepliesAcrossReopen() {
        let replyStore = MemoryReplyAutosave()
        let newStore = MemoryNewMailDraftStore()
        let incoming = makeTurn(id: 501, ts: 100, mine: false)
        let m = MailViewModel(items: [incoming], actions: PreviewMailActions(), clock: MailFixtures.clock)
        m.replyAutosave = replyStore
        m.newMailDrafts = newStore

        // Composing a new message autosaves immediately.
        m.openNewMail(to: ["sam@example.test"], subject: "Weekend plan")
        m.newCompose?.text = "Are you free on Saturday?"
        #expect(m.localDrafts.count == 1)
        #expect(m.localDrafts.first?.subject == "Weekend plan")

        // Simulate app restart with the same stores: draft is still there and reopens cleanly.
        let m2 = MailViewModel(items: [incoming], actions: PreviewMailActions(), clock: MailFixtures.clock)
        m2.replyAutosave = replyStore
        m2.newMailDrafts = newStore
        #expect(m2.localDrafts.count == 1)
        m2.openLocalDraft(m2.localDrafts[0])
        #expect(m2.newCompose?.text == "Are you free on Saturday?")
        #expect(m2.newCompose?.to == ["sam@example.test"])

        // Discarding removes it from Drafts.
        m2.discardNewMail()
        #expect(m2.localDrafts.isEmpty)
    }
}
