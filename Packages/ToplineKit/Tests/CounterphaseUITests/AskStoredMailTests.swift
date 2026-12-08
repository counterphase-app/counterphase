// Ask reaches archived mail (5 December 2026): Mail's Ask and the Brief's Ask retrieved only from the list in memory,
// so a mail stopped being answerable the moment it was archived. Stored mail with a live copy joins the candidates,
// bounded by Ask's cap; Trash, Junk, hidden and deleted mail never does. Synthetic fixtures only; no model is called.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

private let now = MailFixtures.now

@MainActor @Suite struct AskStoredMailTests {
    let question = "When do the Kestrel hinges arrive?"

    func store() async throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try seedStoredMail(db, 9101, subject: "Your Kestrel hinges have shipped", daysAgo: 2, from: "Brass Works",
                               addr: "orders@brass.example.com", snippet: "Arriving Thursday by courier.")
            try seedStoredMail(db, 9102, subject: "Kestrel hinges: receipt", daysAgo: 4, folder: "Receipts", role: "filed")
            try seedStoredMail(db, 9103, subject: "Kestrel hinges offer binned", daysAgo: 1, folder: "Deleted Messages", role: "trash")
            try seedStoredMail(db, 9104, subject: "Kestrel hinges prize", daysAgo: 1, folder: "Junk", role: "junk")
            try seedStoredMail(db, 9105, subject: "Kestrel hinges deleted", daysAgo: 1, gone: true)
            try seedStoredMail(db, 9106, subject: "Kestrel hinges hidden", daysAgo: 1)
            try db.execute(sql: "INSERT INTO handled(msg_id, how, at) VALUES (9106, 'hidden', 0)")
            try seedStoredMail(db, 9107, subject: "Kestrel hinges from last spring", daysAgo: 200)
            try seedStoredMail(db, 9108, subject: "Allotment rota", daysAgo: 2)
        }
        return store
    }

    @Test func storedCandidatesAreLiveArchivedMailWithinTheWindow() async throws {
        let index = StoreMailSearchIndex(store: try await store())
        let stored = await MailAsk.storedItems(question, index: index, excluding: [], now: now)
        #expect(Set(stored.map(\.id)) == [MailAsk.itemID(9101), MailAsk.itemID(9102)])
        let shipped = try #require(stored.first { $0.id == MailAsk.itemID(9101) })
        #expect(shipped.area == .mail && shipped.source == "Brass Works" && shipped.detail.hasPrefix("archived"))
        #expect(stored.first { $0.id == MailAsk.itemID(9102) }?.detail.hasPrefix("receipts") == true)
        // Mail the list already offers is not read twice, and a question with no content word reads nothing.
        #expect(await MailAsk.storedItems(question, index: index, excluding: [9101], now: now).map(\.id) == [MailAsk.itemID(9102)])
        #expect(await MailAsk.storedItems("What did I miss today?", index: index, excluding: [], now: now).isEmpty)
    }

    @Test func mergedCandidatesAreRankedTogetherAndCapped() async throws {
        let s = try await store()
        try await s.db.write { db in
            for i in 0..<30 { try seedStoredMail(db, Int64(9200 + i), subject: "Kestrel hinges update \(i)", daysAgo: 5 + i % 10) }
        }
        let stored = await MailAsk.storedItems(question, index: StoreMailSearchIndex(store: s), excluding: [], now: now)
        #expect(stored.count <= AskRetrieval.cap * MailAsk.storedTerms, "each word's search is bounded")
        let listed = AskItem(id: MailAsk.itemID(1), area: .mail, source: "Case Desk", title: "Update on your file",
                             detail: "", published: now)
        let merged = MailAsk.merged(question, found: [listed], stored: stored, now: now)
        #expect(merged.count == AskRetrieval.cap, "never more than Ask sends")
        #expect(merged.first?.id == MailAsk.itemID(9101), "the newest match leads")
        // Nothing stored matches: what was found in memory stands.
        #expect(MailAsk.merged("Who won the chess tournament?", found: [listed], stored: stored, now: now) == [listed])
        // A mail found both ways appears once.
        let twice = MailAsk.merged(question, found: Array(stored.prefix(1)), stored: stored, now: now)
        #expect(Set(twice.map(\.id)).count == twice.count)
    }

    @Test func mailAskAndBriefAskSeeArchivedMailAndOpenIt() async throws {
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let shell = ShellModel(tab: .mail, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: PreviewMailActions()))
        mail.searchIndex = StoreMailSearchIndex(store: try await store())
        #expect(!mail.items.contains { $0.id == 9101 })

        await mail.ask.ask(question)
        let seen = Set(mail.ask.items.map(\.id))
        #expect(seen.contains(MailAsk.itemID(9101)) && seen.contains(MailAsk.itemID(9102)), "Mail's Ask reads archived mail")
        #expect(seen.isDisjoint(with: [9103, 9104, 9105, 9106].map(MailAsk.itemID)))
        // Since 7 December 2026 a mail question also reaches older stored mail; it ranks after the recent matches.
        let order = mail.ask.items.map(\.id)
        if let old = order.firstIndex(of: MailAsk.itemID(9107)), let recent = order.firstIndex(of: MailAsk.itemID(9101)) {
            #expect(recent < old, "recent mail leads")
        }
        #expect(mail.ask.items.count <= AskRetrieval.cap && mail.ask.lastRequest?.items == mail.ask.items)

        await shell.brief.ask.ask(question)
        #expect(shell.brief.ask.items.contains { $0.id == MailAsk.itemID(9101) }, "the Brief's Ask does too")
        #expect(shell.brief.ask.items.count <= AskRetrieval.cap)

        // Its citation opens the archived mail in Mail's reader.
        let cited = try #require(mail.ask.items.first { $0.id == MailAsk.itemID(9101) })
        shell.select(.brief)
        mail.ask.services.open?(cited)
        await shell.openMailTask?.value
        #expect(shell.tab == .mail && mail.openItem?.id == 9101 && mail.openItem?.inbox == false)

        // Without a store index (fixtures) Ask is as before.
        mail.searchIndex = nil
        await mail.ask.ask(question)
        #expect(!mail.ask.items.contains { $0.id == MailAsk.itemID(9101) })
    }
}
