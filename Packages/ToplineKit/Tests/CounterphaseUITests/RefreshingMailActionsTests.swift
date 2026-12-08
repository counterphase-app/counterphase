import Foundation
import Testing
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

/// The runtime's wrapper must forward every send. A missing forwarder falls back to the protocol's default
/// ("Sending is not available here."), which broke New Message and messages to email agents (7 December 2026).
@Suite struct RefreshingMailActionsTests {
    actor Spy: MailActions {
        var newMessages = 0
        var newDrafts = 0
        func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome { throw MailActionError("unused") }
        func undo() async throws -> MailActionOutcome { throw MailActionError("unused") }
        func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome { throw MailActionError("unused") }
        func sendNewMessage(_ request: NewMessageRequest, accountID: String, session: String) async throws -> MailSendOutcome {
            newMessages += 1
            return MailSendOutcome(message: "Sent", openInMail: nil)
        }
        func saveNewMessageDraft(_ request: NewMessageRequest, accountID: String) async throws -> DraftOutcome {
            newDrafts += 1
            throw MailActionError("saved")
        }
    }

    final class Count: @unchecked Sendable { var n = 0 }

    @Test func newMessagesAndTheirDraftsReachTheRealActions() async throws {
        let spy = Spy()
        let changes = Count()
        let actions = RefreshingMailActions(spy, changed: { changes.n += 1 })
        let request = NewMessageRequest(to: ["agent@example.test"], subject: "[Counterphase] Hello", plain: "Hello")
        let out = try await actions.sendNewMessage(request, accountID: "acct", session: "s1")
        #expect(out.message == "Sent")
        #expect(await spy.newMessages == 1)
        #expect(changes.n == 1)
        await #expect(throws: MailActionError.self) { try await actions.saveNewMessageDraft(request, accountID: "acct") }
        #expect(await spy.newDrafts == 1)
    }
}
