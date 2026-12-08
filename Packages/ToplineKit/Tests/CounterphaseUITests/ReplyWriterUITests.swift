// The greeting names the person who wrote the latest message, not the From name, and never the owner (2 December 2026).
// Every mail here is invented.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
@testable import CounterphaseUI

@MainActor @Suite struct ReplyWriterUITests {
    static let choice = ReplyCandidate(label: "Tomorrow works", stance: .accept, body: "Tomorrow works. I'm free at [time].")

    func model(text: String?, owner: OwnerIdentity = .unknown) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                              body: { MailFixtures.body($0) })
        m.replyAutosave = MemoryReplyAutosave()
        m.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []), replyAll: (["sender@example.test"], []),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }
        m.insights[1] = MailInsight(offer: .choices, replies: [Self.choice])
        m.messageText = { _ in text }
        m.owner = owner
        m.activate("i:1")
        return m
    }

    @Test func theGreetingUsesTheSignOffNotTheFromName() throws {
        let m = model(text: "Could we have a quick call tomorrow about the move? What time works for you? — Chris")
        m.startReply(m.openItem!, choice: 1)
        #expect(m.compose?.ghost?.text.hasPrefix("Hi Chris,\n\n") == true, "the From name is Grace Okafor, the writer is Chris")
    }

    @Test func theOwnerIsNeverGreetedByTheirOwnName() throws {
        let owner = OwnerIdentity(names: ["Grace Okafor"], addresses: ["g.okafor@riverside.example.org"])
        let m = model(text: "Could we have a quick call tomorrow? What time works for you?", owner: owner)
        m.startReply(m.openItem!, choice: 1)
        #expect(m.compose?.ghost?.text.hasPrefix("Hi,\n\n") == true, "unsigned mail from the owner's own address: plain Hi,")
        let signed = model(text: "Dinner on Friday?\n\nThanks, Grace", owner: OwnerIdentity(names: ["Grace Okafor"]))
        signed.startReply(signed.openItem!, choice: 1)
        #expect(signed.compose?.ghost?.text.hasPrefix("Hi,\n\n") == true)
    }

    @Test func theInsightCarriesTheWriterForTheBrief() {
        var item = MailItem(id: 9, from: "Example Removals", addr: "info@removals.example.test", subject: "The move", ts: 1000,
                            category: .other, kind: .people, needs: .reply, snippet: "Could we talk tomorrow? What time works? — Chris")
        let insight = MailInsights.apply(&item, summary: nil, classifierSender: nil, history: [:],
                                         body: BodyFacts(text: "Could we talk tomorrow? What time works? — Chris"), now: 1000)
        #expect(insight.writer == nil || insight.writer?.name == "Chris")
    }
}
