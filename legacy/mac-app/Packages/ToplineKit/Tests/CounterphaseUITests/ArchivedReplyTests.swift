// Replying to mail beyond the list (5 December 2026): a mail opened from Search or a tracker, or archived elsewhere
// while open, shows the reply box, and every button in it must find that mail: Reply all, the draft, Save to Drafts,
// Send, Undo and Show. Every mail here is invented; nothing is sent.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
@testable import CounterphaseUI

@MainActor @Suite struct ArchivedReplyTests {
    let actions = PreviewMailActions()

    var archived: MailItem {
        var item = MailItem(id: 900, from: "Order Desk", addr: "orders@shop.example.com", subject: "Your order 4521",
                            ts: Timestamp(MailFixtures.now.timeIntervalSince1970) - 9 * 86_400, matters: false,
                            why: "", tier: .new)
        item.inbox = false
        return item
    }

    func model(pause: @escaping @Sendable (Double) async throws -> Void = { _ in }) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        m.replyAutosave = MemoryReplyAutosave()
        m.undoPause = pause
        m.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []),
                         replyAll: (["sender@example.test", "other@example.test"], ["cc@example.test"]),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }
        m.draftVersion = "v3/test"
        m.draftReply = { _, _ in .proposal("Thank you, that works.") }
        return m
    }

    @Test func aMailBeyondTheListCanBeAnsweredInFull() async throws {
        let m = model()
        m.openFromElsewhere(archived)
        m.startReply(archived)
        #expect(m.compose?.itemID == 900 && m.composeItem(900)?.id == 900)

        m.setReplyMode(.replyAll)
        #expect(m.compose?.mode == .replyAll && m.compose?.to == ["sender@example.test", "other@example.test"], "Reply all finds it")

        m.updateText("thanks, fine")
        m.writeItOut()
        await m.pending?.value
        #expect(m.compose?.ghost?.text.contains("Thank you, that works.") == true, "the draft is written for it")
        m.dismissGhost()

        m.saveReply()
        await m.pending?.value
        #expect(await actions.requests.map(\.1) == [900], "Save to Drafts reaches the mailbox")

        m.closeReader()
        m.openFromElsewhere(archived)
        m.startReply(archived)
        m.updateText("Thank you.")
        m.send()
        await m.pending?.value
        #expect(await actions.sends.map(\.2) == [900] && m.compose?.isSent == true, "Send reaches the mailbox")
    }

    @Test func undoAndShowFindItAfterTheReaderClosed() async throws {
        let m = model(pause: { _ in try await Task.sleep(for: .seconds(60)) })
        m.openFromElsewhere(archived)
        m.startReply(archived)
        m.updateText("Thank you.")
        let before = try #require(m.compose)
        m.send()
        m.closeReader()
        #expect(m.openItem == nil && m.pendingSend?.phase == .waiting)
        m.undoSend()
        #expect(m.openItem?.id == 900 && m.compose == before, "Undo reopens the archived mail with the box as it was")
        #expect(await actions.sends.isEmpty)

        await actions.failNextSend(MailActionError("The server refused it."))
        m.undoPause = { _ in }
        m.send()
        await m.pending?.value
        m.closeReader()
        m.showSendResult()
        #expect(m.openItem?.id == 900 && m.compose?.phase == .failed("The server refused it."), "Show reopens it with the outcome")
    }

    @Test func aMailArchivedElsewhereWhileOpenCanStillBeAnswered() async throws {
        let m = model()
        let item = try #require(m.items.first(where: { $0.id == 1 }))
        m.open(item)
        m.startReply(item)
        m.updateText("Yes, I can help.")
        m.update(items: MailFixtures.items.filter { $0.id != 1 })       // another device archived it
        #expect(m.departedNote != nil && m.openItem?.id == 1 && m.compose?.itemID == 1)

        m.setReplyMode(.replyAll)
        #expect(m.compose?.mode == .replyAll)
        m.saveReply()
        await m.pending?.value
        #expect(await actions.requests.map(\.1) == [1])
        // Saved: a second box on the same mail sends.
        m.discardReply()
        m.startReply(try #require(m.openItem))
        m.updateText("Yes, I can help.")
        m.send()
        await m.pending?.value
        #expect(await actions.sends.map(\.2) == [1])
    }
}
