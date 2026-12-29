// S4 tests (5 December 2026): the duplicate-send guard distinguishes a missing journal from an unreadable/corrupt one,
// refuses to submit on read failure, and claims each compose session under its own setting key. Synthetic data only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail

@Suite struct SendJournalGuardTests {
    struct Offline: Error {}

    static func seeded() throws -> (CounterphaseStore, Int64, StubSubmitter, MailboxWriter) {
        let store = try CounterphaseStore.inMemory()
        let acct = MailAccount.iCloud(username: "ada@example.test", id: "ada")
        try MailAccounts.save([acct], to: store)
        try store.record([
            FetchedMessage(header: MessageHeader(mid: "m1@example.test", account: acct.id, ts: 1_000, fromName: "Sam",
                                                 fromAddr: "sam@example.test", toAddrs: "ada@example.test",
                                                 subject: "Hello", snippet: "Snippet"),
                           location: LocationKey(account: acct.id, folder: "INBOX", uidvalidity: 1, uid: 1), role: .inbox, flags: [])
        ], now: 1)
        let id = try #require(try store.message(mid: "m1@example.test")?.id)
        let submitter = StubSubmitter()
        let writer = MailboxWriter(store: store, credentials: FakeCredentials(passwords: ["ada": "synthetic"]),
                                   clock: { SendTests.now }, timeZone: TimeZone(secondsFromGMT: 0)!, pause: { _ in },
                                   submitter: submitter) { _ in throw Offline() }
        return (store, id, submitter, writer)
    }

    @Test func corruptSessionJournalRefusesToSubmit() async throws {
        let (store, id, submitter, writer) = try Self.seeded()
        // Corrupt this session's own key.
        try store.setSetting(MailboxWriter.sessionJournalKey("sess-corrupt"), "{not valid json")
        await #expect(throws: MailWriteError.journalUnreadable) {
            _ = try await writer.sendReply(msgID: id, request: ReplyRequest(text: "Hi", to: ["sam@example.test"]),
                                           session: "sess-corrupt")
        }
        #expect(await submitter.envelopes.isEmpty, "must never submit when journal cannot be read")
        #expect(await writer.sendState(session: "sess-corrupt") == .uncertain)

        // Corrupt legacy journal key also fails closed for any session.
        try store.setSetting(MailboxWriter.journalKey, "corrupted-legacy-blob")
        await #expect(throws: MailWriteError.journalUnreadable) {
            _ = try await writer.sendReply(msgID: id, request: ReplyRequest(text: "Hi", to: ["sam@example.test"]),
                                           session: "sess-fresh")
        }
        #expect(await submitter.envelopes.isEmpty)
    }

    @Test func eachComposeSessionClaimsItsOwnKeyIndependently() async throws {
        let (store, id, submitter, writer) = try Self.seeded()
        let r1 = try await writer.sendReply(msgID: id, request: ReplyRequest(text: "First", to: ["sam@example.test"]),
                                            session: "sess-one")
        let r2 = try await writer.sendReply(msgID: id, request: ReplyRequest(text: "Second", to: ["sam@example.test"]),
                                            session: "sess-two")
        #expect(r1.from == "ada@example.test" && r2.from == "ada@example.test")
        #expect(await submitter.envelopes.count == 2)
        #expect(try store.setting(MailboxWriter.sessionJournalKey("sess-one")) != nil)
        #expect(try store.setting(MailboxWriter.sessionJournalKey("sess-two")) != nil)
        #expect(try store.setting(MailboxWriter.journalKey) == nil, "new claims use per-session keys, not the shared blob")

        // Re-sending an already-sent session is refused.
        await #expect(throws: MailWriteError.alreadySent) {
            _ = try await writer.sendReply(msgID: id, request: ReplyRequest(text: "Dup", to: ["sam@example.test"]),
                                           session: "sess-one")
        }
        #expect(await submitter.envelopes.count == 2)
    }
}
