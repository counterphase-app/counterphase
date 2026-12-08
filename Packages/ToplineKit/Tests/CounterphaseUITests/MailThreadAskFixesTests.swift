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
}
