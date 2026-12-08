// Reply drafting and Send with Undo in the composer's model: the grey proposal is never the reader's until accepted,
// typing always wins, late model answers are dropped, ⌘↩ never sends unseen text, gaps block Send, Undo stops a send
// before anything leaves, and an uncertain send is never sent again. Every mail here is invented; nothing is sent.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
@testable import CounterphaseUI

@MainActor final class DraftCalls {
    var asks: [ReplyDraftAsk] = []
    var answer: DraftResult = .proposal("Thursday works, after [time].")
}

@MainActor @Suite struct ReplyDraftingUITests {
    let actions = PreviewMailActions()
    static let choices = [ReplyCandidate(label: "I can help", stance: .accept, body: "Yes, I can walk with the group on Friday."),
                          ReplyCandidate(label: "Can't make it", stance: .decline, body: "Sorry, I can't make Friday.")]

    func model(autosave: MemoryReplyAutosave = MemoryReplyAutosave(), calls: DraftCalls? = nil,
               pause: @escaping @Sendable (Double) async throws -> Void = { _ in }) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        m.replyAutosave = autosave
        m.signature = "Robin"
        m.undoPause = pause
        m.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []),
                         replyAll: (["sender@example.test", "other@example.test"], ["cc@example.test"]),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "On 1 December, Sender wrote:\n> Can you [help]?")
        }
        m.insights[1] = MailInsight(offer: .choices, replies: Self.choices, question: "Can you walk with the group on Friday?")
        if let calls {
            m.draftVersion = "v3/test"
            m.draftReply = { _, ask in calls.asks.append(ask); return calls.answer }
        }
        m.activate("i:1")
        return m
    }

    var greeted: String { "Hi Grace,\n\nYes, I can walk with the group on Friday.\n\nBest regards," }

    // MARK: The grey proposal

    @Test func aChoiceShowsGreyTextThatIsNeverSavedOrSent() async throws {
        let store = MemoryReplyAutosave()
        let m = model(autosave: store)
        m.startReply(m.openItem!, choice: 1)
        let c = try #require(m.compose)
        #expect(c.text.isEmpty && c.ghost?.text == greeted && c.chosen == 0)
        #expect(c.choices.map(\.label) == ["I can help", "Can't make it"] && c.question.hasPrefix("Can you walk"))
        #expect(store.entries.isEmpty, "the proposal is not autosaved")
        m.saveReply()
        m.send()
        await m.pending?.value
        #expect(await actions.requests.isEmpty)
        #expect(await actions.sends.isEmpty)
        #expect(m.compose?.notice == "Use the reply first (Tab), then Send")
        #expect(m.pendingSend == nil)
    }

    @Test func theFirstTypedKeyReplacesTheProposal() throws {
        let m = model()
        m.startReply(m.openItem!, choice: 2)
        m.updateText("N")
        let c = try #require(m.compose)
        #expect(c.text == "N" && c.ghost == nil && c.chosen == nil && !c.draftedByCounterphase)
    }

    @Test func plainReplyWritesByHandFromTheFirstKey() throws {
        let m = model()
        m.startReply(m.openItem!)
        #expect(m.compose?.ghost == nil && m.compose?.choices.count == 2, "plain Reply: choices shown, nothing written")
        m.updateText("Happy to help.")
        #expect(m.compose?.text == "Happy to help.")
    }

    @Test func digitsPickChoicesOnlyOnAnEmptyBody() throws {
        let m = model()
        m.startReply(m.openItem!)
        #expect(m.composeKey(.digit(2)))
        #expect(m.compose?.ghost?.label == "Can't make it")
        m.updateText("Meet at ")
        #expect(!m.composeKey(.digit(1)), "with text, 1 goes to the editor as the character 1")
        m.updateText("Meet at 1")
        #expect(m.compose?.text == "Meet at 1" && m.compose?.ghost == nil)
        #expect(!m.composeKey(.digit(3)), "no third choice")
    }

    @Test func tabAcceptsWithTheDraftedMarginUntilTheFirstEdit() throws {
        let m = model()
        m.startReply(m.openItem!, choice: 1)
        #expect(m.composeKey(.tab))
        let c = try #require(m.compose)
        #expect(c.text == greeted && c.ghost == nil && c.draftedByCounterphase && c.caret == greeted.utf16.count)
        m.updateText(greeted + " See you then.")
        #expect(m.compose?.draftedByCounterphase == false)
    }

    @Test func aClickOnAWordAcceptsWithTheCaretThere() {
        let m = model()
        m.startReply(m.openItem!, choice: 1)
        m.acceptGhost(caretOffset: 10)
        #expect(m.compose?.text == greeted && m.compose?.caret == 10)
    }

    @Test func escapeDismissesTheProposalAndKeepsTheBox() {
        let m = model()
        m.startReply(m.openItem!, choice: 1)
        #expect(m.composeKey(.escape))
        #expect(m.compose != nil && m.compose?.ghost == nil)
    }

    // MARK: ⌘↩

    @Test func commandReturnOnAProposalOnlyAcceptsAndNeverWhenUnseen() async throws {
        let m = model(pause: { _ in try await Task.sleep(for: .seconds(60)) })
        m.startReply(m.openItem!, choice: 1)
        m.setGhostFullyVisible(false)
        #expect(m.composeKey(.commandReturn))
        #expect(m.compose?.ghost != nil && m.compose?.text.isEmpty == true)
        #expect(m.compose?.notice == "Read the whole reply first, then Tab to use it")
        m.setGhostFullyVisible(true)
        #expect(m.composeKey(.commandReturn))
        #expect(m.compose?.text == greeted && m.pendingSend == nil, "the first ⌘↩ accepts; nothing is sent")
        #expect(m.composeKey(.commandReturn))
        #expect(m.pendingSend?.phase == .waiting, "the second ⌘↩ sends, after the undo pause")
        m.undoSend()
        await m.pending?.value
        #expect(await actions.sends.isEmpty)
    }

    @Test func commandReturnSavesWhenTheAccountCannotSend() async throws {
        let drafts = PreviewMailActions(canSend: false)
        let m = MailViewModel(items: MailFixtures.items, actions: drafts, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        m.activate("i:1")
        m.startReply(m.openItem!)
        #expect(m.compose?.canSend == false)
        m.updateText("Yes, I can help.")
        #expect(m.composeKey(.commandReturn))
        await m.pending?.value
        #expect(await drafts.requests.count == 1)
        #expect(await drafts.sends.isEmpty)
    }

    // MARK: Gaps

    @Test func aGapBlocksSendButNotSave() async throws {
        let m = model()
        m.startReply(m.openItem!)
        m.updateText("Yes, from [time].")
        m.send()
        #expect(m.pendingSend == nil && m.compose?.notice == "Fill [time] first")
        #expect(m.composeKey(.tab))
        #expect(m.compose?.selection == NSRange(location: 10, length: 6) && m.compose?.notice == "Fill time")
        m.saveReply()
        await m.pending?.value
        #expect(await actions.requests.count == 1, "Save to Drafts is allowed with gaps")
        #expect(await actions.sends.isEmpty)
    }

    @Test func bracketsInTheQuoteDoNotCount() {
        let m = model()
        m.startReply(m.openItem!)
        m.updateText("Yes.")
        #expect(m.compose?.quote.contains("[help]") == true && m.compose?.sendBlocker == nil)
    }

    // MARK: Send with Undo

    @Test func undoStopsTheSendBeforeAnythingLeavesAndRestoresTheBoxExactly() async throws {
        let m = model(pause: { _ in try await Task.sleep(for: .seconds(60)) })
        m.startReply(m.openItem!, all: true)
        m.compose?.bcc = ["me@example.test"]
        m.compose?.subject = "Re: Friday"
        m.updateText("Yes, I can help.")
        let before = try #require(m.compose)
        m.send()
        guard case .pendingSend = m.compose?.phase else { Issue.record("not waiting"); return }
        #expect(m.pendingSend?.phase == .waiting)
        m.undoSend()
        await m.pending?.value
        #expect(await actions.sends.isEmpty, "nothing was transmitted")
        #expect(m.compose == before, "the box is back exactly as it was")
        #expect(m.pendingSend == nil)
    }

    @Test func zUndoesWhileTheToastShows() async {
        let m = model(pause: { _ in try await Task.sleep(for: .seconds(60)) })
        m.startReply(m.openItem!)
        m.updateText("Yes.")
        m.send()
        m.editorFocused = false
        #expect(m.handle(.char("z")))
        await m.pending?.value
        #expect(await actions.sends.isEmpty)
        #expect(m.compose?.phase == .writing)
    }

    @Test func afterThePauseItSendsOnceWithTheSignature() async throws {
        let store = MemoryReplyAutosave()
        let m = model(autosave: store)
        m.undoSendSeconds = 20
        m.startReply(m.openItem!)
        m.updateText("Yes, I can help.")
        #expect(store.entries[1] != nil)
        m.send()
        await m.pending?.value
        let sends = await actions.sends
        #expect(sends.count == 1)
        let sent = try #require(sends.first)
        #expect(sent.0.text == "Yes, I can help." && sent.0.signature == "Robin" && sent.1 == m.compose?.session && sent.2 == 1)
        #expect(m.compose?.isSent == true && m.pendingSend?.phase == .sent)
        #expect(store.entries.isEmpty, "a sent reply is no longer kept")
        m.send()
        await m.pending?.value
        #expect(await actions.sends.count == 1, "a sent box cannot send again")
    }

    @Test func sendImmediatelySkipsThePause() async throws {
        let m = model()
        m.undoSendSeconds = 0
        m.startReply(m.openItem!)
        m.updateText("On my way.")
        m.send()
        #expect(m.status == "Sending…")
        await m.pending?.value
        #expect(await actions.sends.count == 1 && m.compose?.isSent == true)
    }

    @Test func anUncertainSendIsNeverSentAgain() async throws {
        let m = model()
        m.startReply(m.openItem!)
        m.updateText("Yes, I can help.")
        await actions.failNextSend(MailActionError(MailWriteError.sendUncertain.description))
        m.send()
        await m.pending?.value
        #expect(m.compose?.phase == .uncertain && m.pendingSend?.phase == .uncertain)
        m.send()
        #expect(!m.composeKey(.commandReturn))
        await m.pending?.value
        #expect(await actions.sends.isEmpty, "no retry, automatic or by key")
        m.checkSent()
        await m.pending?.value
        #expect(m.compose?.phase == .uncertain, "Check Sent only looks; the preview finds nothing")
    }

    @Test func aRefusedSendComesBackToEdit() async throws {
        let m = model()
        m.startReply(m.openItem!)
        m.updateText("Yes, I can help.")
        await actions.failNextSend(MailActionError("The server refused it, so nothing was sent"))
        m.send()
        await m.pending?.value
        #expect(m.compose?.phase == .failed("The server refused it, so nothing was sent") && m.compose?.isEditable == true)
    }

    // MARK: Model calls

    @Test func otherAsksInTheReadersWordsAndShowsTheAnswerInGrey() async throws {
        let calls = DraftCalls()
        let m = model(calls: calls)
        m.startReply(m.openItem!)
        m.openInstruction()
        m.compose?.instruction = "yes but only until 11"
        m.submitInstruction()
        #expect(m.compose?.working == .instruction)
        await m.pending?.value
        #expect(calls.asks.first?.instruction == "yes but only until 11" && calls.asks.first?.question?.hasPrefix("Can you walk") == true)
        #expect(m.compose?.ghost?.text == "Hi Grace,\n\nThursday works, after [time].\n\nBest regards," && m.compose?.working == nil)
        #expect(m.compose?.text.isEmpty == true && m.compose?.instructionOpen == false)
    }

    @Test func aLateAnswerNeverLandsOnTextTheReaderTyped() async throws {
        let calls = DraftCalls()
        let m = model(calls: calls)
        m.startReply(m.openItem!)
        m.openInstruction()
        m.compose?.instruction = "say yes"
        m.submitInstruction()
        m.updateText("I'll write it myself")
        await m.pending?.value
        #expect(m.compose?.text == "I'll write it myself" && m.compose?.ghost == nil && m.compose?.working == nil)
    }

    @Test func writeItOutShowsTheReplyBelowTheNotesAndCanPutThemBack() async throws {
        let calls = DraftCalls()
        let m = model(calls: calls)
        m.startReply(m.openItem!)
        m.updateText("thu ok after 6")
        #expect(m.composeKey(.commandJ))
        await m.pending?.value
        #expect(calls.asks.first?.gist == "thu ok after 6")
        let g = try #require(m.compose?.ghost)
        #expect(g.below && m.compose?.text == "thu ok after 6", "the notes stay; the reply is grey below them")
        m.acceptGhost()
        #expect(m.compose?.text == g.text && m.compose?.notesBefore == "thu ok after 6")
        m.restoreNotes()
        #expect(m.compose?.text == "thu ok after 6" && m.compose?.notesBefore == nil)
    }

    @Test func theSameAskIsACacheHitAndOtherRecipientsAreNot() async throws {
        let calls = DraftCalls()
        let m = model(calls: calls)
        m.startReply(m.openItem!)
        m.updateText("thu ok")
        m.writeItOut()
        await m.pending?.value
        m.dismissGhost()
        m.writeItOut()
        await m.pending?.value
        #expect(calls.asks.count == 1 && m.compose?.ghost != nil, "same notes, same recipients: no second call")
        m.dismissGhost()
        m.setReplyMode(.replyAll)
        m.writeItOut()
        await m.pending?.value
        #expect(calls.asks.count == 2, "Reply all is a new proposal")
    }

    @Test func unavailableRefusedAndFailedSayDifferentThings() async throws {
        let calls = DraftCalls()
        let m = model(calls: calls)
        m.startReply(m.openItem!)
        var notices: [String?] = []
        for (i, answer) in [DraftResult.unavailable, .refused, .failed("The model could not be reached")].enumerated() {
            calls.answer = answer
            m.updateText("note \(i)")
            m.writeItOut()
            await m.pending?.value
            notices.append(m.compose?.notice)
        }
        #expect(notices == ["No model is set up for drafts; choose one in Settings → AI & Usage",
                            "The model would not draft this one; write it yourself", "The model could not be reached"])
        #expect(m.compose?.ghost == nil)
    }

    // MARK: Restored replies and the Brief

    @Test func aKeptReplyComesBackExactlyAndIsNeverRegeneratedOver() throws {
        let store = MemoryReplyAutosave()
        store.save(ReplyAutosaveEntry(text: "My own words", to: ["sender@example.test"], cc: [], bcc: [], subject: "Re: Friday",
                                      mode: .reply, session: "kept-session"), for: 1)
        let m = model(autosave: store)
        m.startReply(m.openItem!, choice: 1)
        let c = try #require(m.compose)
        #expect(c.text == "My own words" && c.ghost == nil && c.session == "kept-session" && c.subject == "Re: Friday")
    }

    @Test func briefReplyOpensTheSameBox() throws {
        let shell = ShellModel.fixtures()
        let item = try #require(shell.mail.items.first { $0.id == 1 })
        shell.mail.insights[1] = MailInsight(offer: .choices, replies: Self.choices)
        shell.go(.reply(item, choice: 1))
        #expect(shell.tab == .mail && shell.mail.openID == 1)
        #expect(shell.mail.compose?.ghost?.label == "I can help")
    }
}
