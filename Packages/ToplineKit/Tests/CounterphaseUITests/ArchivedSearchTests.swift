// Search beyond the list (4 December 2026): stored mail in Archive, Sent and older inbox mail matches, with a quiet badge
// in place of the tier; the list's copy wins; digits and prefixes; the cap and its heading; operators. Synthetic data
// only (example.org and friends). No windows.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Timestamp(MailFixtures.now.timeIntervalSince1970)

private func listed(_ id: Int64, subject: String, minutesAgo: Int, from: String = "Case Desk",
                    addr: String = "desk@cases.example.org") -> MailItem {
    MailItem(id: id, from: from, addr: addr, subject: subject, ts: now - minutesAgo * 60, matters: true,
             why: "Written to you by a person", tier: .new)
}

/// One stored message and, unless `folder` is nil, its live copy there.
private func put(_ db: Database, _ id: Int64, subject: String, daysAgo: Int, folder: String?, role: String = "archive",
                 from: String = "Order Desk", addr: String = "orders@shop.example.com", snippet: String = "",
                 flags: String = "\\Seen", labels: String = "", body: String? = nil, gone: Bool = false) throws {
    try db.execute(sql: """
        INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, snippet) VALUES (?, ?, 'acct', ?, ?, ?, ?, ?)
        """, arguments: [id, "m\(id)@example.org", now - daysAgo * 86_400, from, addr, subject, snippet])
    if let folder {
        try db.execute(sql: """
            INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels, gone_at) VALUES (?, 'acct', ?, ?, 1, ?, ?, ?, ?)
            """, arguments: [id, folder, role, id, flags, labels, gone ? now : nil])
    }
    if let body { try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (?, ?, 1)", arguments: [id, body]) }
}

@Suite struct ArchivedSearchTests {
    func store() async throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try put(db, 1, subject: "Update on your file", daysAgo: 0, folder: "INBOX", role: "inbox", from: "Case Desk",
                    addr: "desk@cases.example.org")                                                  // also in the list
            try put(db, 10, subject: "Your invoice for order A-4521", daysAgo: 40, folder: "Archive",
                    snippet: "Total paid £120.00 by card", body: "Thanks for your remortgage enquiry")
            try put(db, 11, subject: "Re: lunch on Friday", daysAgo: 60, folder: "Sent Messages", role: "sent",
                    from: "Sam Example", addr: "sam@example.org")
            try put(db, 12, subject: "Programme for 2026", daysAgo: 400, folder: "Archive/2025", from: "Hall Office",
                    addr: "office@hall.example.net", snippet: "See https://hall.example.net/2026")
            try put(db, 13, subject: "Parking permit renewal", daysAgo: 30, folder: "INBOX", role: "inbox", from: "Council",
                    addr: "permits@example.org")                                             // old inbox mail
            try put(db, 14, subject: "Old invoice copy", daysAgo: 90, folder: "Archive", gone: true)  // no live copy left
            try put(db, 15, subject: "Receipt 77812", daysAgo: 5, folder: "Receipts", role: "filed")
        }
        return store
    }

    let list = [listed(1, subject: "Update on your file", minutesAgo: 10), listed(2, subject: "Invoice reminder", minutesAgo: 20)]

    func search(_ text: String, _ store: CounterphaseStore, cap: Int = MailSearch.cap) async -> MailSearchOutcome {
        await MailSearch.run(text, items: list, index: StoreMailSearchIndex(store: store), cap: cap)
    }

    @Test func archivedMatchesCarryWhereTheyLive() async throws {
        let s = try await store()
        let out = await search("invoice", s)
        #expect(out.items.map(\.id) == [2, 10], "newest first: the list's mail, then stored mail; deleted mail is left out")
        #expect(out.places == [10: "Archived"] && !out.capped)
        let archived = try #require(out.items.first { $0.id == 10 })
        #expect(!archived.inbox && archived.from == "Order Desk" && archived.snippet.contains("£120"))
        #expect(await search("lunch", s).places == [11: "Sent"])
        #expect(await search("permit", s).places == [13: "Inbox"], "old inbox mail is labelled Inbox")
        #expect(await search("programme", s).places == [12: "Archived"], "Archive/2025 counts as archived")
        #expect(await search("77812", s).places == [15: "Receipts"], "a filed folder shows its name")
    }

    @Test func listItemsWinWhenBothMatch() async throws {
        let out = await search("update", try await store())
        #expect(out.items.map(\.id) == [1] && out.places.isEmpty)
        #expect(out.items.first?.why == "Written to you by a person", "the list's copy, with its lane")
    }

    @Test func digitsAndPrefixes() async throws {
        let s = try await store()
        #expect(await search("4521", s).items.map(\.id) == [10], "an order number inside a word")
        #expect(await search("£120", s).items.map(\.id) == [10], "a price with its symbol")
        #expect(await search("120", s).items.map(\.id) == [10])
        #expect(await search("2026", s).items.map(\.id) == [12], "a year")
        #expect(await search("invo", s).items.map(\.id) == [2, 10], "a word prefix")
        #expect(await search("remortg", s).items.map(\.id) == [10], "the synced body, by prefix")
        #expect(await search("100%", s).items.isEmpty, "LIKE wildcards are literal")
    }

    @Test func operatorsStillWork() async throws {
        let s = try await store()
        #expect(await search("from:council", s).items.map(\.id) == [13])
        #expect(await search("from:sam@example.org", s).items.map(\.id) == [11])
        #expect(await search("is:held", s).places.isEmpty, "Held back is a list section: stored mail stays out")
        #expect(await search("has:link", s).items.map(\.id) == [12])
        let archive = await search("in:archive", s)
        // Since 6 December 2026 (Sent scope, 60b9a064) your own Sent mail is in:sent, not in:archive.
        #expect(archive.items.map(\.id) == [15, 10, 12], "in:archive: only received mail out of the inbox, newest first")
        let sent = await search("in:sent", s)
        #expect(sent.items.map(\.id) == [11] && sent.items.allSatisfy(\.mine), "in:sent: only your Sent copies")
        #expect(await search("in:archive invoice", s).items.map(\.id) == [10], "the list's inbox mail is left out")
        #expect(await search("", s).items.map(\.id) == [1, 2], "an empty query lists the list only")
        #expect(MailSearchQuery.parse("IN:ARCHIVE x").archived && !MailSearchQuery.parse("x").archived)
    }

    /// Lifecycle (5 December 2026): search finds mail, not what is left of it. Deleted, trashed, junk and hidden mail is
    /// never a result, and nothing without a live copy is called "Archived".
    @Test func deletedTrashedJunkAndHiddenMailIsNeverAResult() async throws {
        let s = try await store()
        try await s.db.write { db in
            try put(db, 20, subject: "Voucher 5512 binned", daysAgo: 3, folder: "Deleted Messages", role: "trash")
            try put(db, 21, subject: "Voucher 5512 prize", daysAgo: 4, folder: "Junk", role: "junk")
            try put(db, 22, subject: "Voucher 5512 hidden", daysAgo: 5, folder: "Archive")
            try db.execute(sql: "INSERT INTO handled(msg_id, how, at) VALUES (22, 'hidden', ?)", arguments: [now])
            try put(db, 23, subject: "Voucher 5512 gone", daysAgo: 6, folder: "Archive", gone: true)
            try put(db, 24, subject: "Voucher 5512 never filed", daysAgo: 7, folder: nil)
            try put(db, 25, subject: "Voucher 5512 kept", daysAgo: 8, folder: "Archive")
            try put(db, 26, subject: "Voucher 5512 replied", daysAgo: 9, folder: "Archive")
            try db.execute(sql: "INSERT INTO handled(msg_id, how, at) VALUES (26, 'replied', ?)", arguments: [now])
            // A copy in the bin and a copy kept: still mail, labelled by the kept copy.
            try put(db, 27, subject: "Voucher 5512 copied", daysAgo: 10, folder: "Deleted Messages", role: "trash")
            try db.execute(sql: """
                INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels) VALUES (27, 'acct', 'Receipts', 'filed', 1, 270, '', '')
                """)
        }
        let out = await search("5512", s)
        #expect(out.items.map(\.id) == [25, 26, 27])
        #expect(out.places == [25: "Archived", 26: "Archived", 27: "Receipts"])
        #expect(await search("in:archive voucher", s).items.map(\.id) == [25, 26, 27])
        // Opened by id (a tracker card, an old citation), deleted mail is not called Archived.
        let gone = try #require(try s.storedHit(id: 23)), binned = try #require(try s.storedHit(id: 20))
        #expect(MailSearch.place(gone) == "Deleted" && MailSearch.place(binned) == "Trash")
        #expect(MailSearch.place(try #require(try s.storedHit(id: 25))) == "Archived")
    }

    @Test func capAndItsHeading() async throws {
        let s = try CounterphaseStore.inMemory()
        try await s.db.write { db in
            for i in 0..<210 { try put(db, Int64(100 + i), subject: "Weekly statement \(i)", daysAgo: 10 + i, folder: "Archive") }
        }
        let out = await search("statement", s)
        #expect(out.items.count == 200 && out.capped && out.items.first?.id == 100 && out.items.last?.id == 299)
        #expect(MailSearch.cappedHeading(out.items.count) == "Showing the newest 200")
        let few = await search("statement", s, cap: 300)
        #expect(few.items.count == 210 && !few.capped)
    }

    @Test func coverageSaysWhatIsSearched() {
        #expect(MailSearch.coverage == "Searching all mail on this Mac; full text for recent mail")
        #expect(MailSearch.coverageHelp.contains("Archive") && MailSearch.operators.contains("in:archive"))
    }

    @MainActor @Test func archivedMailNotOpenedFromSearchHasNoReply() {
        let m = MailViewModel(items: list, actions: PreviewMailActions(), clock: MailFixtures.clock)
        var stray = listed(99, subject: "Somewhere else", minutesAgo: 30)
        stray.inbox = false
        #expect(!m.canReply(stray))
        let bar = MailReaderActions.bar(stray, model: m, palette: .light, focus: nil, knowledge: nil, taskApps: nil).items.map(\.title)
        #expect(!bar.contains("Reply"))
    }

    @MainActor @Test func anArchivedResultOpensInTheReader() async throws {
        let s = try await store()
        let m = MailViewModel(items: list, actions: PreviewMailActions(), clock: MailFixtures.clock)
        m.searchIndex = StoreMailSearchIndex(store: s)
        m.searchDebounce = .zero
        m.setSearch("4521")
        await m.pending?.value
        #expect(m.searchHeading == "1 result, newest first")
        let hit = try #require(m.searchResults.first)
        #expect(m.searchPlace(hit) == "Archived" && m.searchPlace(list[0]) == nil)
        m.openResult(hit)
        #expect(m.openID == 10 && m.openItem?.id == 10 && m.openItem?.inbox == false)
        // The reader offers Reply for it too, without the inbox's Archive, Pin or Later.
        let bar = MailReaderActions.bar(hit, model: m, palette: .light, focus: nil, knowledge: nil, taskApps: nil).items.map(\.title)
        #expect(bar.first == "Reply" && m.canReply(hit))
        #expect(!bar.contains("Archive") && !bar.contains("Pin") && !bar.contains("Later"))
        m.startReply(hit)
        #expect(m.compose?.itemID == 10, "archived mail can be answered (R)")
        m.setSearch("4521 ")
        await m.pending?.value
        #expect(m.openItem?.id == 10, "a new search pass keeps the reader on it")
        m.closeReader()
        #expect(m.openItem == nil)
        m.endSearch()
        #expect(m.searchPlaces.isEmpty && !m.searchCapped)
    }
}
