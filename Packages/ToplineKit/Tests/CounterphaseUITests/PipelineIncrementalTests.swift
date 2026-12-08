// P2 tests (5 December 2026): mailbox changes within the refit window score new mail with stored weights instead of
// refitting twice, and write only changed decision rows rather than deleting and reinserting every decision.
// Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

@Suite struct PipelineIncrementalTests {
    static func mail(_ uid: Int64, sender: String, ts: Timestamp) -> FetchedMessage {
        FetchedMessage(header: MessageHeader(mid: "p2-\(uid)@example.test", account: "acct", ts: ts,
                                             fromName: "Sender \(uid)", fromAddr: sender,
                                             toAddrs: "owner@example.test", subject: "Hello \(uid)", snippet: "Body \(uid)"),
                       location: LocationKey(account: "acct", folder: "INBOX", uidvalidity: 1, uid: uid),
                       role: .inbox, flags: [])
    }

    @Test func reusesStoredWeightsWithinRefitWindowAndWritesOnlyChangedDecisions() throws {
        let store = try CounterphaseStore.inMemory()
        let base: Timestamp = 1_780_000_000
        try store.record([
            Self.mail(1, sender: "alpha@alpha.example.test", ts: base - 10_000),
            Self.mail(2, sender: "beta@beta.example.test", ts: base - 9_000),
            Self.mail(3, sender: "gamma@gamma.example.test", ts: base - 8_000),
        ], now: base)

        let runtime = RuntimeStore(store)
        // First run has no stored model -> refits and writes all 3 decisions.
        let first = try runtime.runPipeline(now: base)
        #expect(first.refitted)
        #expect(first.decisionsWritten == 3 && first.decisionsRemoved == 0)

        let id1 = try #require(try store.message(mid: "p2-1@example.test")?.id)
        let id2 = try #require(try store.message(mid: "p2-2@example.test")?.id)
        let updated1Before = try store.db.read { try Int.fetchOne($0, sql: "SELECT updated FROM decision WHERE msg_id = ?", arguments: [id1]) }
        #expect(updated1Before == base)

        // New mail from a fresh sender arrives 2 minutes later -> reuses stored weights, writes only the new decision.
        let t2 = base + 120
        try store.record([Self.mail(4, sender: "delta@delta.example.test", ts: t2 - 10)], now: t2)
        let second = try runtime.runPipeline(now: t2)
        #expect(!second.refitted, "within refitInterval, must reuse stored weights without refitting")
        #expect(second.decisionsWritten == 1, "only the new message's decision should be written")
        #expect(second.decisionsRemoved == 0)

        // Unchanged rows keep their original `updated` timestamp (never deleted and reinserted).
        let updated1After = try store.db.read { try Int.fetchOne($0, sql: "SELECT updated FROM decision WHERE msg_id = ?", arguments: [id1]) }
        let updated2After = try store.db.read { try Int.fetchOne($0, sql: "SELECT updated FROM decision WHERE msg_id = ?", arguments: [id2]) }
        #expect(updated1After == base && updated2After == base)

        // Once the refit window has passed, the next pipeline run refits again.
        let t3 = base + RuntimeStore.refitInterval + 60
        try store.record([Self.mail(5, sender: "epsilon@epsilon.example.test", ts: t3 - 10)], now: t3)
        let third = try runtime.runPipeline(now: t3)
        #expect(third.refitted, "after refitInterval, model should refit")
        #expect(third.decisionsWritten >= 1)
    }
}
