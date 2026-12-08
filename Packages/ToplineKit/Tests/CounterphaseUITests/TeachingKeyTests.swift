// Teaching keyed on the pipeline's sender key (`skey`), as the prototype's server writes it, and the matters rules'
// verdict kept on the decision row. Synthetic data in an in-memory store; nothing reaches a server.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@Suite struct TeachingKeyTests {
    static let now = Date(timeIntervalSince1970: 1_796_083_200)
    static var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }
    static let platform = "notifications@platform.example"
    static let person = "jane.person@example.test"

    /// Two mails a platform relayed from one person (Reply-To is the person), and one from someone else.
    static func seed() throws -> (CounterphaseStore, first: Int64, second: Int64, other: Int64) {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        func fetched(_ uid: Int64, mid: String, from: String, name: String, replyTo: String, daysAgo: Int) -> FetchedMessage {
            FetchedMessage(header: MessageHeader(mid: mid, account: "icloud", ts: stamp - daysAgo * 86_400, fromName: name, fromAddr: from,
                                                 toAddrs: "reader@example.test", replyTo: replyTo, subject: "Synthetic \(mid)"),
                           location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: uid), role: .inbox, flags: [])
        }
        try store.record([
            fetched(1, mid: "r1@example.test", from: platform, name: "Jane Person via Platform", replyTo: person, daysAgo: 2),
            fetched(2, mid: "r2@example.test", from: platform, name: "Jane Person via Platform", replyTo: person, daysAgo: 1),
            fetched(3, mid: "o1@example.test", from: "other@example.test", name: "Other Person", replyTo: "", daysAgo: 1),
        ], now: stamp)
        func id(_ mid: String) throws -> Int64 { try #require(try store.message(mid: mid)).id }
        return (store, try id("r1@example.test"), try id("r2@example.test"), try id("o1@example.test"))
    }

    static func reasons(_ store: CounterphaseStore, _ id: Int64) throws -> [String] {
        let json = try store.db.read { try String.fetchOne($0, sql: "SELECT detail FROM decision WHERE msg_id = ?", arguments: [id]) }
        struct Detail: Decodable { var reasons: [String] }
        return try JSONDecoder().decode(Detail.self, from: Data(try #require(json).utf8)).reasons
    }

    @Test func teachingFromMailIsKeyedOnTheRelayedPersonAndReachesTheirOtherMail() async throws {
        let (store, first, second, other) = try Self.seed()
        let data = RuntimeStore(store)
        try data.runPipeline(now: Self.stamp)
        #expect(try store.senderKey(msgID: first) == Self.person)        // the person, not the platform address
        #expect(try store.senderKey(msgID: other) == "other@example.test")

        // ⇧I in Mail (and "More like this" in the Brief, which goes through the same actions).
        let actions = LiveMailActions(writer: MailboxWriter(store: store, clock: { Self.now }), store: store, clock: { Self.now })
        let item = MailItem(id: first, mid: "r1@example.test", account: "icloud", from: "Jane Person via Platform", addr: Self.platform,
                            subject: "Synthetic", ts: Self.stamp)
        _ = try await actions.perform(.teachMatters, on: item)
        #expect(try store.feedback(kind: "teach_imp").map(\.sender) == [Self.person])

        // The nudge the pipeline reads is under the same key, so the person's other mail moves; the other sender's does not.
        #expect(try data.teachingEvents().map(\.sender) == [Self.person])
        try data.runPipeline(now: Self.stamp)
        #expect(try Self.reasons(store, second).contains("You said mail from this sender matters more"))
        #expect(try !Self.reasons(store, other).contains { $0.hasPrefix("You said mail from this sender") })
        #expect(try store.writeLog().isEmpty)   // teaching never touches a mailbox
    }

    @Test func eventsWrittenUnderTheBareAddressAreReadUnderTheSenderKey() throws {
        let (store, first, second, _) = try Self.seed()
        let data = RuntimeStore(store)
        try data.runPipeline(now: Self.stamp)
        // As the previous build wrote it: the From address of a relayed mail.
        try store.appendFeedback(kind: "teach_imp", msgID: first, sender: Self.platform, now: Self.stamp)
        #expect(try data.teachingEvents().map(\.sender) == [Self.person])
        try data.runPipeline(now: Self.stamp)
        #expect(try Self.reasons(store, second).contains("You said mail from this sender matters more"))
        // An event about a message without a decision keeps its stored sender.
        try store.appendFeedback(kind: "teach_not", msgID: 999, sender: "someone@example.test", now: Self.stamp)
        #expect(try data.teachingEvents().last?.sender == "someone@example.test")
    }

    @Test func openEventsCarryTheSenderKeyToo() throws {
        let (store, first, _, _) = try Self.seed()
        let data = RuntimeStore(store)
        try data.runPipeline(now: Self.stamp)
        try data.recordOpen(first, sender: Self.platform, now: Self.stamp)
        #expect(try store.feedback(kind: "open").map(\.sender) == [Self.person])
    }

    /// 3 December 2026: building the items no longer writes `decision.matters` and `decision.why` (nothing read them,
    /// and the per-mail UPDATE ran on every reload). The items still carry the rules' answers.
    @Test func buildingItemsWritesNoDecisionColumns() async throws {
        let (store, first, _, _) = try Self.seed()
        let data = RuntimeStore(store)
        try store.appendFeedback(kind: "teach_imp", msgID: first, sender: Self.person, now: Self.stamp)
        try data.runPipeline(now: Self.stamp)
        func rows() throws -> [Int64: (Bool, String)] {
            try store.db.read { db in
                Dictionary(try Row.fetchAll(db, sql: "SELECT msg_id, matters, why FROM decision").map { ($0["msg_id"], ($0["matters"], $0["why"])) },
                           uniquingKeysWith: { a, _ in a })
            }
        }
        let items = try data.items(now: Self.stamp, preferred: nil)
        #expect(items.count == 3)
        #expect(try rows().values.allSatisfy { !$0.0 && $0.1.isEmpty }, "the columns stay as the pipeline left them")
        #expect(items.contains { $0.matters && !$0.why.isEmpty })
        #expect(items.first { $0.id == first }?.matters == true)
    }
}
