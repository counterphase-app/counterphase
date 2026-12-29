// One Message-ID in two connected accounts (security review, 5 December 2026). Each account keeps its own message row,
// header, body and reply route; pre-migration rows that still hold locations from two accounts stay guarded via
// `replySource`. Nothing here opens a socket or sends mail. Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseMail

@Suite struct SharedMessageIDTests {
    static let zed = MailAccount.iCloud(username: "zed@example.test", id: "zed")
    static let amy = MailAccount.iCloud(username: "amy@example.test", id: "amy")
    static let mid = "shared@example.test"

    static func copy(_ account: MailAccount, to: String, snippet: String, uid: Int64, folder: String = "INBOX",
                     role: FolderRole = .inbox) -> FetchedMessage {
        FetchedMessage(header: MessageHeader(mid: mid, account: account.id, ts: 1_000, fromName: "Sam", fromAddr: "sam@example.test",
                                             toAddrs: to, subject: "Plans", snippet: snippet),
                       location: LocationKey(account: account.id, folder: folder, uidvalidity: 1, uid: uid), role: role, flags: [])
    }

    struct Offline: Error {}

    @Test func separateAccountsKeepIndependentHeadersBodiesAndReplyRoutes() async throws {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([Self.zed, Self.amy], to: store)
        try store.record([Self.copy(Self.zed, to: "zed@example.test, lee@example.test", snippet: "Zed copy snippet", uid: 1)], now: 1)
        try store.record([Self.copy(Self.amy, to: "amy@example.test, pat@example.test", snippet: "Amy copy snippet", uid: 7)], now: 2)

        let zedRow = try #require(try store.message(mid: Self.mid, account: Self.zed.id))
        let amyRow = try #require(try store.message(mid: Self.mid, account: Self.amy.id))
        #expect(zedRow.id != amyRow.id, "separate accounts get independent message rows for the same Message-ID")
        #expect(zedRow.header.toAddrs == "zed@example.test, lee@example.test")
        #expect(amyRow.header.toAddrs == "amy@example.test, pat@example.test")

        try store.saveBody(StoredBody(msgID: zedRow.id, raw: Data(), text: "Full text of zed's copy", kind: "plain", rich: false,
                                      fetched: 3, account: Self.zed.id))
        try store.saveBody(StoredBody(msgID: amyRow.id, raw: Data(), text: "Full text of amy's copy", kind: "plain", rich: false,
                                      fetched: 4, account: Self.amy.id))

        let submitter = StubSubmitter()
        let writer = MailboxWriter(store: store, credentials: FakeCredentials(passwords: ["zed": "synthetic", "amy": "synthetic"]),
                                   clock: { SendTests.now }, timeZone: TimeZone(secondsFromGMT: 0)!, pause: { _ in },
                                   submitter: submitter) { _ in throw Offline() }

        let zedReceipt = try await writer.sendReply(msgID: zedRow.id, request: ReplyRequest(text: "From Zed.", to: ["sam@example.test"]),
                                                    session: "shared-zed")
        #expect(zedReceipt.account == Self.zed.id && zedReceipt.from == "zed@example.test")
        let amyReceipt = try await writer.sendReply(msgID: amyRow.id, request: ReplyRequest(text: "From Amy.", to: ["sam@example.test"]),
                                                    session: "shared-amy")
        #expect(amyReceipt.account == Self.amy.id && amyReceipt.from == "amy@example.test")

        let envelopes = await submitter.envelopes
        #expect(envelopes.count == 2)
        let zedWire = String(decoding: envelopes[0].data, as: UTF8.self)
        let amyWire = String(decoding: envelopes[1].data, as: UTF8.self)
        #expect(envelopes[0].from == "zed@example.test" && zedWire.contains("Full text of zed's copy") && !zedWire.contains("amy's copy"))
        #expect(envelopes[1].from == "amy@example.test" && amyWire.contains("Full text of amy's copy") && !amyWire.contains("zed's copy"))

        // Archiving zed's copy leaves amy's copy intact and replyable from amy.
        try store.markGone(account: Self.zed.id, folder: "INBOX", uidvalidity: 1, uids: [1], now: 5)
        let amySource = try #require(try store.replySource(msgID: amyRow.id))
        #expect(amySource.account == Self.amy.id && amySource.location?.account == Self.amy.id)
        #expect(amySource.quoteText == "Full text of amy's copy")
    }

    @Test func copiesWithinOneAccountStillMergeAndFillSnippet() throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.copy(Self.zed, to: "zed@example.test", snippet: "", uid: 1, folder: "INBOX", role: .inbox)], now: 1)
        try store.record([Self.copy(Self.zed, to: "zed@example.test", snippet: "Zed copy snippet", uid: 9, folder: "Archive", role: .archive)], now: 2)
        let row = try #require(try store.message(mid: Self.mid, account: Self.zed.id))
        #expect(row.header.snippet == "Zed copy snippet")
        #expect(try store.messageCount() == 1)
    }

    @Test func migratesLegacyUniqueMidDatabaseInPlaceWithoutDataLoss() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-s1-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("legacy.sqlite")

        var config = Configuration()
        config.foreignKeysEnabled = true
        do {
            let db = try DatabaseQueue(path: url.path, configuration: config)
            // Run every migration up to, and excluding, message-account-mid-1.
            try CounterphaseSchema.migrator.migrate(db, upTo: "body-account-1")

            // Seed realistic legacy rows across message + child tables, including a legacy row with locations in two accounts.
            try db.write { db in
                try db.execute(sql: """
                    INSERT INTO message(id, mid, account, ts, from_name, from_addr, to_addrs, subject, snippet)
                    VALUES (42, 'legacy@example.test', 'zed', 1000, 'Sam', 'sam@example.test', 'zed@example.test, lee@example.test',
                            'Legacy plans', 'Zed legacy snippet')
                    """)
                try db.execute(sql: """
                    INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, ts, first_seen, last_seen, gone_at)
                    VALUES (42, 'zed', 'INBOX', 'inbox', 1, 10, '', '', 1000, 1, 1, NULL),
                           (42, 'amy', 'INBOX', 'inbox', 1, 20, '', '', 1000, 2, 2, NULL)
                    """)
                try db.execute(sql: """
                    INSERT INTO body(msg_id, raw, text, kind, rich, attachments, truncated, fetched, account)
                    VALUES (42, X'6162', 'Body read from amy', 'plain', 0, '[]', 0, 2, 'amy')
                    """)
                try db.execute(sql: """
                    INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                    VALUES (42, 'personal', 0.9, 'important', '{}', 1, 'test', 3)
                    """)
                try db.execute(sql: """
                    INSERT INTO summary(msg_id, version, data, model, ms, created)
                    VALUES (42, 'v3', '{}', 'test-model', 10, 4)
                    """)
                try db.execute(sql: """
                    INSERT INTO feedback(id, ts, kind, msg_id, sender, payload)
                    VALUES (7, 5, 'open', 42, 'sam@example.test', '{}')
                    """)
            }
        }

        // Open the legacy database through CounterphaseStore, running the in-place migration.
        let store = try CounterphaseStore(url: url)

        // All legacy rows and child foreign keys survived intact with the original id.
        let legacy = try #require(try store.message(mid: "legacy@example.test", account: "zed"))
        #expect(legacy.id == 42 && legacy.header.subject == "Legacy plans" && legacy.header.snippet == "Zed legacy snippet")
        #expect(try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM location WHERE msg_id = 42") } == 2)
        #expect(try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM decision WHERE msg_id = 42") } == 1)
        #expect(try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM summary WHERE msg_id = 42") } == 1)
        #expect(try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM feedback WHERE msg_id = 42") } == 1)

        // Legacy row with two-account locations stays safe: replySource refuses the other account's body.
        let source = try #require(try store.replySource(msgID: 42))
        #expect(source.account == "zed" && source.location?.account == "zed")
        #expect(source.quoteText == "Zed legacy snippet")

        // After migration, another account can store the same Message-ID independently, and FTS triggers stay active.
        try store.record([
            FetchedMessage(header: MessageHeader(mid: "legacy@example.test", account: "amy", ts: 2000, fromName: "Sam",
                                                 fromAddr: "sam@example.test", toAddrs: "amy@example.test",
                                                 subject: "Amy independent copy", snippet: "Amy snippet"),
                           location: LocationKey(account: "amy", folder: "INBOX", uidvalidity: 1, uid: 21), role: .inbox, flags: [])
        ], now: 6)
        let amyCopy = try #require(try store.message(mid: "legacy@example.test", account: "amy"))
        #expect(amyCopy.id != 42 && amyCopy.header.subject == "Amy independent copy")
        // Unqualified message(mid:) returns the newest copy.
        #expect(try store.message(mid: "legacy@example.test")?.id == amyCopy.id)
        let ftsHits = try store.db.read { try Int64.fetchAll($0, sql: "SELECT rowid FROM search_fts WHERE search_fts MATCH 'independent'") }
        #expect(ftsHits == [amyCopy.id])
    }
}
