import CounterphaseCore
import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

/// Store API on an in-memory database. Synthetic data only.
@Suite struct StoreTests {
    static func fetched(_ uid: Int64, mid: String, account: String = "icloud", folder: String = "INBOX", role: FolderRole = .inbox,
                        validity: Int64 = 7, flags: [String] = [], ts: Timestamp = 1_000, snippet: String = "") -> FetchedMessage {
        FetchedMessage(header: MessageHeader(mid: mid, account: account, ts: ts, fromName: "Sender \(uid)",
                                             fromAddr: "sender\(uid)@example.test", subject: "Subject \(uid)", snippet: snippet),
                       location: LocationKey(account: account, folder: folder, uidvalidity: validity, uid: uid), role: role, flags: flags)
    }

    @Test func migrationsApplyAndAreAdditive() throws {
        let store = try CounterphaseStore.inMemory()
        let applied = try store.db.read { try CounterphaseSchema.migrator.appliedIdentifiers($0) }
        #expect(applied.contains("v1") && applied.contains("v2-sync"))
        let columns = try store.db.read { try $0.columns(in: "location").map(\.name) }
        for c in ["labels", "ts", "first_seen", "last_seen", "gone_at", "role", "flags"] { #expect(columns.contains(c)) }
        #expect(try store.db.read { try $0.tableExists("sync_run") })
    }

    @Test func onDiskStoreIsOwnerOnly() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "counterphase-store-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appending(path: "Counterphase/counterphase.sqlite")
        let store = try CounterphaseStore(url: url)
        try store.setSetting("k", "v")
        let attrs = try FileManager.default.attributesOfItem(atPath: url.deletingLastPathComponent().path)
        #expect((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o700)
        #expect(try CounterphaseStore(url: url).setting("k") == "v")
    }

    @Test func recordUpsertsByAccountAndMessageID() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(try store.record([Self.fetched(1, mid: "a@x"), Self.fetched(2, mid: "b@x")], now: 10) == 2)
        // Same account, another folder: adds a location to the existing message and fills an empty snippet.
        #expect(try store.record([Self.fetched(8, mid: "a@x", folder: "Archive", role: .archive, snippet: "hello")], now: 11) == 0)
        #expect(try store.messageCount() == 2)
        #expect(try store.message(mid: "a@x", account: "icloud")?.header.snippet == "hello")
        // Separate account with the same Message-ID keeps its own message row and header.
        #expect(try store.record([Self.fetched(9, mid: "a@x", account: "gmail", snippet: "gmail copy")], now: 11) == 1)
        #expect(try store.messageCount() == 3)
        #expect(try store.message(mid: "a@x", account: "gmail")?.header.snippet == "gmail copy")
        #expect(try store.message(mid: "a@x", account: "icloud")?.header.snippet == "hello")
        // Re-recording the same location updates flags and keeps first_seen.
        try store.record([Self.fetched(1, mid: "a@x", flags: ["\\Seen"])], now: 12)
        let key = LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: 1)
        #expect(try store.flags(at: key) == ["\\Seen"])
        let firstSeen = try store.db.read { try Int.fetchOne($0, sql: "SELECT first_seen FROM location WHERE uid = 1 AND account = 'icloud'") }
        #expect(firstSeen == 10)
    }

    @Test func inboxLocationsFlagsAndLeaving() throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.fetched(1, mid: "a@x", ts: 100), Self.fetched(2, mid: "b@x", flags: ["\\Seen", "\\Flagged"], ts: 200),
                          Self.fetched(3, mid: "c@x", folder: "Archive", role: .archive)], now: 1)
        var inbox = try store.inboxLocations()
        #expect(inbox.count == 2)
        let b = try #require(try store.message(mid: "b@x")?.id)
        #expect(inbox[b]?.unread == false && inbox[b]?.pinned == true)

        #expect(try store.updateFlags(account: "icloud", folder: "INBOX", uidvalidity: 7, [1: ["\\Seen"], 2: ["\\Seen", "\\Flagged"]], now: 2) == 1)
        #expect(try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [2], now: 3) == 1)
        inbox = try store.inboxLocations()
        #expect(inbox.count == 1 && inbox[b] == nil)
        #expect(try store.knownUIDs(account: "icloud", folder: "INBOX", uidvalidity: 7).keys.sorted() == [1])
        #expect(try store.retireOtherValidities(account: "icloud", folder: "INBOX", keeping: 8, now: 4) == 1)
        #expect(try store.inboxLocations().isEmpty)
    }

    @Test func gmailAllMailCountsAsInboxOnlyWithTheInboxLabel() throws {
        let store = try CounterphaseStore.inMemory()
        var labelled = Self.fetched(1, mid: "a@x", account: "gmail", folder: "[Gmail]/All Mail", role: .all)
        labelled.labels = ["\\Inbox", "Work"]
        try store.record([labelled, Self.fetched(2, mid: "b@x", account: "gmail", folder: "[Gmail]/All Mail", role: .all)], now: 1)
        #expect(try store.inboxLocations().count == 1)
    }

    @Test func bodiesArePrunedWhenAMessageLeavesTheInbox() throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.fetched(1, mid: "a@x"), Self.fetched(2, mid: "b@x")], now: 1)
        let ids = try store.inboxLocations().keys.sorted()
        for id in ids {
            try store.saveBody(StoredBody(msgID: id, raw: Data("raw".utf8), text: "text", kind: "plain", rich: false,
                                          attachments: ["a.pdf"], fetched: 1))
        }
        #expect(try store.body(msgID: ids[0])?.attachments == ["a.pdf"])
        #expect(try store.pruneBodies() == 0)
        try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [1], now: 2)
        #expect(try store.pruneBodies() == 1)
        #expect(try store.bodyIDs() == [ids[1]])
    }

    @Test func feedbackAppendsInOrder() throws {
        struct Payload: Encodable, Sendable { let verb: String }
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.fetched(1, mid: "a@x")], now: 1)
        let id = try #require(try store.message(mid: "a@x")?.id)
        try store.appendFeedback(kind: "open", msgID: id, sender: "sender1@example.test", now: 5)
        try store.appendFeedback(kind: "act_archive", msgID: id, payload: Payload(verb: "archive"), now: 6)
        try store.appendFeedback(kind: "note", json: "{\"text\":\"n\"}", now: 7)
        #expect(try store.feedback().map(\.kind) == ["open", "act_archive", "note"])
        #expect(try store.feedback(kind: "act_archive").first?.payload == "{\"verb\":\"archive\"}")
        #expect(try store.feedback(msgID: id).count == 2)
    }

    @Test func settingsGetSetAndRemove() throws {
        struct Caps: Codable, Equatable { let today: Int; let process: Int }
        let store = try CounterphaseStore.inMemory()
        #expect(try store.setting("mail.markReadOnOpen") == nil)
        try store.setSetting("mail.markReadOnOpen", "false")
        try store.setSetting("mail.markReadOnOpen", "true")
        #expect(try store.setting("mail.markReadOnOpen") == "true")
        try store.setSetting("brief.caps", json: Caps(today: 3, process: 2))
        #expect(try store.setting("brief.caps", as: Caps.self) == Caps(today: 3, process: 2))
        try store.setSetting("mail.markReadOnOpen", nil)
        #expect(try store.setting("mail.markReadOnOpen") == nil)
    }

    @Test func syncRunsAreRecordedNewestFirst() throws {
        let store = try CounterphaseStore.inMemory()
        try store.recordSyncRun(SyncRun(ts: 1, account: "icloud", folder: "INBOX", firstPull: true, newMessages: 3, unreadBefore: 2, unreadAfter: 2))
        try store.recordSyncRun(SyncRun(ts: 2, account: "icloud", folder: "INBOX", unreadBefore: 2, unreadAfter: 1, unreadLost: 1,
                                        fault: "unread set changed"))
        let runs = try store.syncRuns()
        #expect(runs.map(\.ts) == [2, 1])
        #expect(runs[0].fault != nil && runs[1].firstPull)
    }

    @Test func inboxObservationEmitsOnChange() async throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.fetched(1, mid: "a@x", ts: 100)], now: 1)
        var iterator = store.observeInbox().makeAsyncIterator()
        let first = try await iterator.next()
        #expect(first?.map(\.mid) == ["a@x"])
        try store.record([Self.fetched(2, mid: "b@x", ts: 200)], now: 2)
        let second = try await iterator.next()
        #expect(second?.map(\.mid) == ["b@x", "a@x"])
        try store.updateFlags(account: "icloud", folder: "INBOX", uidvalidity: 7, [2: ["\\Seen"]], now: 3)
        let third = try await iterator.next()
        #expect(third?.first?.unread == false)
        try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [1], now: 4)
        let fourth = try await iterator.next()
        #expect(fourth?.map(\.mid) == ["b@x"])
    }

    @Test func pruneBodiesKeepsRecentDeliveryAndReceiptBodies() throws {
        let store = try CounterphaseStore.inMemory()
        let now: Timestamp = 1_796_083_200
        let day = 86_400
        try store.record([
            Self.fetched(1, mid: "delivery-recent@example.test", ts: now - 5 * day),
            Self.fetched(2, mid: "receipt-recent@example.test", ts: now - 20 * day),
            Self.fetched(3, mid: "delivery-old@example.test", ts: now - 22 * day),
            Self.fetched(4, mid: "newsletter-recent@example.test", ts: now - 2 * day),
        ], now: now)
        let id1 = try #require(try store.message(mid: "delivery-recent@example.test")?.id)
        let id2 = try #require(try store.message(mid: "receipt-recent@example.test")?.id)
        let id3 = try #require(try store.message(mid: "delivery-old@example.test")?.id)
        let id4 = try #require(try store.message(mid: "newsletter-recent@example.test")?.id)
        for id in [id1, id2, id3, id4] {
            try store.saveBody(StoredBody(msgID: id, raw: Data("raw".utf8), text: "Order body", kind: "plain", rich: false,
                                          attachments: [], fetched: now))
        }
        try store.db.write { db in
            for (id, cat) in [(id1, "delivery"), (id2, "receipt"), (id3, "delivery"), (id4, "newsletter")] {
                try db.execute(sql: """
                    INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                    VALUES (?, ?, 0.5, 'quiet', '{}', 0, '', ?)
                    """, arguments: [id, cat, now])
            }
        }
        // Archive all four messages (move out of INBOX into Archive).
        for (uid, id) in [(Int64(1), id1), (Int64(2), id2), (Int64(3), id3), (Int64(4), id4)] {
            try store.relocate(msgID: id,
                               from: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: uid),
                               to: LocationKey(account: "icloud", folder: "Archive", uidvalidity: 9, uid: 100 + uid),
                               role: .archive, now: now)
        }
        #expect(try store.pruneBodies(now: now) == 2)
        #expect(try store.bodyIDs() == [id1, id2])

        // Stored lookup by id finds the archived delivery message with its archive place.
        let hit = try #require(try store.storedHit(id: id1))
        #expect(hit.id == id1 && !hit.inInbox && hit.role == .archive && hit.folder == "Archive")
    }
}
