// One Message-ID in two connected accounts (security review, 5 December 2026): each account keeps its own copy, and the
// composer's recipients and quote come from the same copy the writer sends from (`CounterphaseStore.replySource`).
// Synthetic data only (example.test).

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

@Suite struct SharedMessageIDReplyTests {
    @Test func theComposerUsesEachAccountsOwnCopyAndMatchesTheWriter() throws {
        let store = try CounterphaseStore.inMemory()
        let zed = MailAccount.iCloud(username: "zed@example.test", id: "zed")
        let amy = MailAccount.iCloud(username: "amy@example.test", id: "amy")
        try MailAccounts.save([zed, amy], to: store)
        func copy(_ account: MailAccount, to: String, snippet: String, uid: Int64) -> FetchedMessage {
            FetchedMessage(header: MessageHeader(mid: "shared@example.test", account: account.id, ts: 1_000, fromName: "Sam",
                                                 fromAddr: "sam@example.test", toAddrs: to, subject: "Plans", snippet: snippet),
                           location: LocationKey(account: account.id, folder: "INBOX", uidvalidity: 1, uid: uid), role: .inbox, flags: [])
        }
        try store.record([copy(zed, to: "zed@example.test, lee@example.test", snippet: "Zed copy snippet", uid: 1)], now: 1)
        try store.record([copy(amy, to: "amy@example.test, pat@example.test", snippet: "Amy copy snippet", uid: 7)], now: 2)
        let zedID = try #require(try store.message(mid: "shared@example.test", account: zed.id)).id
        let amyID = try #require(try store.message(mid: "shared@example.test", account: amy.id)).id
        #expect(zedID != amyID)
        try store.saveBody(StoredBody(msgID: zedID, raw: Data(), text: "Zed full body", kind: "plain", rich: false,
                                      fetched: 2, account: zed.id))
        try store.saveBody(StoredBody(msgID: amyID, raw: Data(), text: "Amy full body", kind: "plain", rich: false,
                                      fetched: 2, account: amy.id))

        let runtime = RuntimeStore(store)
        let zedContext = try #require(try runtime.replyContext(zedID, timeZone: TimeZone(secondsFromGMT: 0)!))
        #expect(zedContext.reply.to == ["sam@example.test"])
        #expect(zedContext.replyAll.to == ["sam@example.test", "lee@example.test"] && zedContext.replyAll.cc.isEmpty)
        #expect(zedContext.quote.contains("Zed full body") && !zedContext.quote.contains("Amy"))
        #expect(try store.replySource(msgID: zedID)?.account == "zed")

        let amyContext = try #require(try runtime.replyContext(amyID, timeZone: TimeZone(secondsFromGMT: 0)!))
        #expect(amyContext.reply.to == ["sam@example.test"])
        #expect(amyContext.replyAll.to == ["sam@example.test", "pat@example.test"] && amyContext.replyAll.cc.isEmpty)
        #expect(amyContext.quote.contains("Amy full body") && !amyContext.quote.contains("Zed"))
        #expect(try store.replySource(msgID: amyID)?.account == "amy")
    }
}
