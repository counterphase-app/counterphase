// F1: choosing which account/address a reply is sent from. Verifies receiving-account default, per-reply override,
// Settings per-account defaultReplyAccountID, Sent-copy filing on the chosen account, \Answered on the receiving
// account, duplicate-send journal guard, and rejection of unowned From addresses. Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

private actor RecordingSubmitter: MailSubmitting {
    struct Call: Sendable {
        var envelope: SMTPEnvelope
        var accountID: String
        var login: MailLogin
    }

    private(set) var calls: [Call] = []

    func submit(_ envelope: SMTPEnvelope, account: MailAccount, login: MailLogin) async throws {
        calls.append(Call(envelope: envelope, accountID: account.id, login: login))
    }
}

@Suite struct ReplyFromAccountTests {
    static let now = Date(timeIntervalSince1970: 1_796_083_200)

    private func makeRig(defaultReplyAccountID: String? = nil) async throws -> (
        store: CounterphaseStore,
        personalServer: FakeIMAPServer,
        workServer: FakeIMAPServer,
        submitter: RecordingSubmitter,
        writer: MailboxWriter,
        msgID: Int64
    ) {
        let store = try CounterphaseStore.inMemory()
        var personal = MailAccount.iCloud(username: "personal@example.test", id: "personal")
        personal.defaultReplyAccountID = defaultReplyAccountID
        let work = MailAccount.iCloud(username: "work@example.test", id: "work")
        try MailAccounts.save([personal, work], to: store)

        let personalServer = FakeIMAPServer(username: "personal@example.test", password: "pass-personal")
        await personalServer.addFolder("INBOX", validity: 10)
        await personalServer.addFolder("Sent Messages", validity: 11)
        await personalServer.addFolder("Drafts", validity: 12)
        let incomingUID = await personalServer.add(
            FakeMail(messageID: "msg-1@example.test", fromName: "Sam", from: "sam@example.test",
                     to: "personal@example.test", subject: "Lunch", date: Self.now, plain: "Thursday?"),
            to: "INBOX"
        )

        let workServer = FakeIMAPServer(username: "work@example.test", password: "pass-work")
        await workServer.addFolder("INBOX", validity: 20)
        await workServer.addFolder("Sent Messages", validity: 21)
        await workServer.addFolder("Drafts", validity: 22)

        let incoming = FetchedMessage(
            header: MessageHeader(mid: "msg-1@example.test", account: personal.id, ts: 1_000, fromName: "Sam",
                                  fromAddr: "sam@example.test", toAddrs: "personal@example.test", subject: "Lunch",
                                  snippet: "Thursday?"),
            location: LocationKey(account: personal.id, folder: "INBOX", uidvalidity: 10, uid: Int64(incomingUID)),
            role: .inbox, flags: []
        )
        try store.record([incoming], now: 1)
        let msgID = try #require(try store.message(mid: "msg-1@example.test", account: personal.id)).id

        // Also seed a prior Sent message on `work` from an alias so alias selection can be tested.
        let sentAlias = FetchedMessage(
            header: MessageHeader(mid: "prior-sent@example.test", account: work.id, ts: 900, fromName: "Reader",
                                  fromAddr: "alias@example.test", toAddrs: "sam@example.test", subject: "Earlier", snippet: "Hi"),
            location: LocationKey(account: work.id, folder: "Sent Messages", uidvalidity: 21, uid: 1),
            role: .sent, flags: ["\\Seen"]
        )
        try store.record([sentAlias], now: 1)

        let submitter = RecordingSubmitter()
        let creds = FakeCredentials(passwords: ["personal": "pass-personal", "work": "pass-work"])
        let writer = MailboxWriter(store: store, credentials: creds, clock: { Self.now },
                                   timeZone: TimeZone(secondsFromGMT: 0)!, pause: { _ in },
                                   submitter: submitter) { account in
            account.id == "work" ? await workServer.connection() : await personalServer.connection()
        }
        return (store, personalServer, workServer, submitter, writer, msgID)
    }

    @Test func defaultsToReceivingAccount() async throws {
        let rig = try await makeRig()
        let receipt = try await rig.writer.sendReply(msgID: rig.msgID, request: ReplyRequest(text: "Works for me."), session: "s-default")
        #expect(receipt.account == "personal")
        #expect(receipt.from == "personal@example.test")
        #expect(receipt.sentCopy == .appended)
        #expect(receipt.answered)
        let calls = await rig.submitter.calls
        #expect(calls.count == 1)
        #expect(calls[0].accountID == "personal")
        #expect(calls[0].login == .password("pass-personal"))
        #expect(calls[0].envelope.from == "personal@example.test")
    }

    @Test func perReplyPickerRoutesThroughChosenAccountAndMarksOriginalAnsweredAndPreservesJournalGuard() async throws {
        let rig = try await makeRig()
        let req = ReplyRequest(text: "Replying from work.", fromAccountID: "work", fromAddress: "work@example.test")
        let receipt = try await rig.writer.sendReply(msgID: rig.msgID, request: req, session: "s-override")
        #expect(receipt.account == "work")
        #expect(receipt.from == "work@example.test")
        #expect(receipt.sentCopy == .appended)
        #expect(receipt.answered)

        let calls = await rig.submitter.calls
        #expect(calls.count == 1)
        #expect(calls[0].accountID == "work")
        #expect(calls[0].login == .password("pass-work"))
        #expect(calls[0].envelope.from == "work@example.test")
        #expect(String(decoding: calls[0].envelope.data, as: UTF8.self).contains("From: work@example.test\r\n"))

        // Sent copy landed on workServer, not personalServer.
        #expect(await rig.workServer.messages("Sent Messages").count == 1)
        #expect(await rig.personalServer.messages("Sent Messages").isEmpty)

        // Original on personalServer received \Answered.
        let original = await rig.personalServer.messages("INBOX").values.first { $0.mail.messageID == "msg-1@example.test" }
        #expect(original?.flags.contains("\\Answered") == true)

        // Duplicate-send journal guard still blocks a second send for the same session.
        await #expect(throws: MailWriteError.alreadySent) {
            try await rig.writer.sendReply(msgID: rig.msgID, request: req, session: "s-override")
        }
        #expect(await rig.submitter.calls.count == 1)
    }

    @Test func settingsDefaultReplyAccountRoutesRepliesUnlessOverriddenPerReply() async throws {
        let rig = try await makeRig(defaultReplyAccountID: "work")

        // No per-reply override -> uses Settings default (`work`).
        let r1 = try await rig.writer.sendReply(msgID: rig.msgID, request: ReplyRequest(text: "Default from work."), session: "s-1")
        #expect(r1.account == "work")
        #expect(r1.from == "alias@example.test")

        // Explicit per-reply override back to receiving account (`personal`).
        let r2 = try await rig.writer.sendReply(
            msgID: rig.msgID,
            request: ReplyRequest(text: "Actually personal.", fromAccountID: "personal", fromAddress: "personal@example.test"),
            session: "s-2"
        )
        #expect(r2.account == "personal")
        #expect(r2.from == "personal@example.test")
    }

    @Test func rejectsUnownedFromAddress() async throws {
        let rig = try await makeRig()
        let bad = ReplyRequest(text: "Hello", fromAccountID: "work", fromAddress: "stranger@example.test")
        await #expect(throws: MailWriteError.noSendingAddress) {
            try await rig.writer.sendReply(msgID: rig.msgID, request: bad, session: "s-bad")
        }
        #expect(await rig.submitter.calls.isEmpty)
    }
}
