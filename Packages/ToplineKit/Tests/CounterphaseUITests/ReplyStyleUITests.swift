// Reply style in the composer: an accepted proposal is kept through the reader's edits and handed over with what was
// sent; the learned greeting and closing frame the proposal unless the reader set their own; "Written in your style"
// carries the card; a new style makes a new proposal rather than reusing the cached one. Invented mail only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReplyStyleUITests {
    let actions = PreviewMailActions()

    func model(calls: DraftCalls, hint: @escaping @MainActor () -> ReplyStyleHint?) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        m.undoPause = { _ in }
        m.undoSendSeconds = 0
        m.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []), replyAll: (["sender@example.test"], []),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "On 1 December, Sender wrote:\n> Can you help?")
        }
        m.draftVersion = "v5/test"
        m.draftReply = { _, ask in calls.asks.append(ask); return calls.answer }
        m.replyStyle = { _ in hint() }
        m.activate("i:1")
        return m
    }

    static let learned = ReplyStyleHint(language: "en", card: "Short and warm. First names.", greeting: "Hey {first},", closing: "Cheers,")

    @Test func theAcceptedProposalAndWhatWentReachTheLearner() async throws {
        let calls = DraftCalls()
        calls.answer = .proposal("Friday works, after [time].")
        let m = model(calls: calls) { Self.learned }
        var sent: [ReplyCompose] = []
        m.onReplySent = { _, c in sent.append(c) }
        m.startReply(m.openItem!)
        m.updateText("fri ok after 6")
        m.writeItOut()
        await m.pending?.value
        let ghost = try #require(m.compose?.ghost)
        #expect(ghost.text == "Hey Grace,\n\nFriday works, after [time].\n\nCheers,", "the learned greeting and closing")
        #expect(m.compose?.styleCard == "Short and warm. First names.", "Written in your style, with the card on hover")
        m.acceptGhost()
        m.updateText("Hey Grace,\n\nFriday works, after 6.\n\nSol")
        #expect(m.compose?.proposed == ghost.text, "kept through the reader's edits")
        m.send()
        await m.pending?.value
        #expect(m.compose?.isSent == true)
        let c = try #require(sent.first)
        #expect(sent.count == 1 && c.proposed == ghost.text && c.text == "Hey Grace,\n\nFriday works, after 6.\n\nSol" && c.to == ["sender@example.test"])
    }

    @Test func aReplyWrittenByHandHasNoProposal() async throws {
        let m = model(calls: DraftCalls()) { nil }
        var sent: [ReplyCompose] = []
        m.onReplySent = { _, c in sent.append(c) }
        m.startReply(m.openItem!)
        m.updateText("Yes, count me in.")
        m.send()
        await m.pending?.value
        #expect(sent.count == 1 && sent[0].proposed == nil)
    }

    @Test func theReadersOwnFrameWinsOverTheLearnedOne() async throws {
        let calls = DraftCalls()
        calls.answer = .proposal("Friday works.")
        let m = model(calls: calls) { Self.learned }
        m.frame = ReplyFrame(greeting: "Dear {first},", closing: ReplyFrame.defaultClosing)
        m.startReply(m.openItem!)
        m.updateText("fri ok")
        m.writeItOut()
        await m.pending?.value
        #expect(m.compose?.ghost?.text == "Dear Grace,\n\nFriday works.\n\nCheers,")
    }

    @Test func aNewStyleOrNewInstructionsMakeANewProposal() async throws {
        let calls = DraftCalls()
        var hint = Self.learned
        let m = model(calls: calls) { hint }
        m.startReply(m.openItem!)
        m.updateText("thu ok")
        m.writeItOut()
        await m.pending?.value
        m.dismissGhost()
        m.writeItOut()
        await m.pending?.value
        #expect(calls.asks.count == 1, "same style: the cached proposal")
        m.dismissGhost()
        hint.card = "Very short. No greeting small talk."
        m.writeItOut()
        await m.pending?.value
        #expect(calls.asks.count == 2, "a new card refreshes the proposal")
        m.dismissGhost()
        m.replyInstructions = "Never offer a call."
        m.writeItOut()
        await m.pending?.value
        #expect(calls.asks.count == 3, "new written instructions too")
    }

    @Test func settingsDefaultSentMailToTheLocalModelOnly() throws {
        let store = try CounterphaseStore.inMemory()
        RuntimeStore.updateSentStylePolicy(store)
        #expect(try store.meta(StyleStore.sentWantedKey, as: Bool.self) == false, "no assistant model on this Mac: off")
        try ReplyStyleLearner(store: store).save(ReplyStyleSettings(learning: true, fromSent: true))
        RuntimeStore.updateSentStylePolicy(store)
        #expect(try store.meta(StyleStore.sentWantedKey, as: Bool.self) == true, "the owner turned it on")
        try ReplyStyleLearner(store: store).save(ReplyStyleSettings(learning: false, fromSent: true))
        RuntimeStore.updateSentStylePolicy(store)
        #expect(try store.meta(StyleStore.sentWantedKey, as: Bool.self) == false, "Stop learning stops Sent mail too")
    }
}
