// Sent text in the search index (8 December 2026): recent Sent mail with no stored body is read once into
// `search_fts` (no `body` row), found by search on words only its text has, read back for Ask, and taken out of the
// index after `sentBodyRetentionDays`. Synthetic data only.

import CounterphaseCore
import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct SentTextIndexTests {
    static let now = 1_800_000_000
    static let day = 86_400

    func store() throws -> CounterphaseStore {
        let s = try CounterphaseStore.inMemory()
        try s.db.write { db in
            for (id, daysAgo, folder, role) in [(1, 10, "Sent Messages", "sent"), (2, 120, "Sent Messages", "sent"),
                                                (3, 5, "Sent Messages", "sent"), (4, 2, "INBOX", "inbox")] as [(Int64, Int, String, String)] {
                try db.execute(sql: """
                    INSERT INTO message(id, mid, account, ts, from_name, from_addr, to_addrs, subject, snippet)
                    VALUES (?, ?, 'acct', ?, 'Reader', 'reader@example.test', 'desk@example.org', 'Documents', '')
                    """, arguments: [id, "s\(id)@example.org", Self.now - daysAgo * Self.day])
                try db.execute(sql: """
                    INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels) VALUES (?, 'acct', ?, ?, 7, ?, '\\Seen', '')
                    """, arguments: [id, folder, role, id + 100])
            }
            // Message 3 already has a stored body (the app sent it): its text stays the body's.
            try db.execute(sql: "INSERT INTO body(msg_id, raw, text, kind, fetched) VALUES (3, x'', 'Stored body text', 'plain', 0)")
        }
        return s
    }

    @Test func recentSentMailIsIndexedOnceFoundAndPruned() throws {
        let s = try store()
        let todo = try s.sentTextCandidates(account: "acct", folder: "Sent Messages", uidvalidity: 7, now: Self.now, limit: 10)
        #expect(todo.map(\.msgID) == [1], "recent, Sent, no body: the old one and the one with a body wait")
        try s.indexSentText([1: "Bonjour, voici les passeports pour le rendez-vous."], now: Self.now)
        #expect(try s.sentTextCandidates(account: "acct", folder: "Sent Messages", uidvalidity: 7, now: Self.now, limit: 10).isEmpty)
        #expect(try s.indexedText(msgID: 1)?.hasPrefix("Bonjour") == true)
        #expect(try s.indexedText(msgID: 3) == nil, "a stored body is read as a body, not as indexed text")
        #expect(try s.body(msgID: 1) == nil, "no body row and no raw copy")

        // Search finds it on a word only its text has (accent-insensitive).
        let hits = try s.searchStored(StoredMailQuery(terms: ["passeport"]), limit: 5)
        #expect(hits.map(\.id) == [1])

        // After the retention window its text leaves the index.
        #expect(try s.pruneSentText(now: Self.now + 85 * Self.day) == 1)
        #expect(try s.indexedText(msgID: 1) == nil)
        #expect(try s.searchStored(StoredMailQuery(terms: ["passeport"]), limit: 5).isEmpty)
    }

    @Test func recipientsAndCcMatchAWord() throws {
        let s = try store()
        try s.db.write { db in try db.execute(sql: "UPDATE message SET cc_addrs = 'consul@post.example.ch' WHERE id = 4") }
        #expect(try s.searchStored(StoredMailQuery(terms: ["post.example.ch"]), limit: 5).map(\.id) == [4])
        var q = StoredMailQuery()
        q.anyTerms = ["nothing-here", "desk@example"]
        #expect(Set(try s.searchStored(q, limit: 10).map(\.id)) == [1, 2, 3, 4])
    }
}
