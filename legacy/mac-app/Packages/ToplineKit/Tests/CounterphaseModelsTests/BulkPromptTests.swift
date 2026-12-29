// Rules revision 2: the classifier and summary prompts carry the header facts, so a first-person newsletter is not
// read as a person waiting for an answer. Synthetic mail only.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseModels

@Suite struct BulkPromptTests {
    static let line = Categoriser.bulkVerdict(CategoriserInput(listUnsub: 1, listId: "<ada.writer.example.org>", listUnsubPost: 1)).promptLine

    @Test func theClassifierSeesTheBulkFacts() {
        let input = ClassifierInput(id: 1, from: "Ada Writer <ada@writer.example.org>", subject: "Essay 5",
                                    text: "Reply and tell me what you think.", headerFacts: Self.line)
        let message = ClassifierPrompt.message(input)
        #expect(message.contains("Subject: Essay 5\nBulk: yes (mailing list)"))
        #expect(message.hasSuffix("\n\nReply and tell me what you think."))
        let person = ClassifierInput(id: 2, from: "Jo <jo@example.com>", subject: "Dinner?", text: "Saturday?", headerFacts: "")
        #expect(ClassifierPrompt.message(person) == "From: Jo <jo@example.com>\nSubject: Dinner?\n\nSaturday?", "unchanged without facts")
    }

    @Test func theSummarySeesTheBulkFacts() {
        let input = SummaryInput(messageID: 1, fromName: "Ada Writer", fromAddr: "ada@writer.example.org", subject: "Essay 5", ts: 0,
                                 text: "Reply and tell me what you think.", headerFacts: Self.line)
        let user = SummaryPrompt.user(input, timeZone: .gmt)
        #expect(user.contains("Subject: Essay 5\nBulk: yes (mailing list) · Sent to a mailing list (List-Id ada.writer.example.org)"))
        let plain = SummaryInput(messageID: 2, fromName: "Jo", fromAddr: "jo@example.com", subject: "Dinner?", ts: 0, text: "Saturday?")
        #expect(!SummaryPrompt.user(plain, timeZone: .gmt).contains("Bulk:"))
    }
}
