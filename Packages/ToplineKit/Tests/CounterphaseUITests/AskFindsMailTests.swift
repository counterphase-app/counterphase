// Ask finds the mail by meaning (8 December 2026). Marc asked the Brief about "the Swiss consulate email" and got
// "Nothing here answers that" with only "Search X via Grok": the Sent mail was older than three weeks, its subject was
// in French, one message matched only by the recipient's domain, and drafts were never read. Now Ask reaches all stored
// mail with the question's words plus a few terms one small model call gives for its meaning (stubbed here), and
// offers X only for questions about public posts. Synthetic fixtures only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

private let now = MailFixtures.now
private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

/// One stored message with a copy in `folder` (`role`), sent or received.
private func seed(_ db: Database, _ id: Int64, subject: String, daysAgo: Int, role: String, folder: String,
                  from: String = "Reader", addr: String = "reader@example.test", to: String = "", snippet: String = "") throws {
    try db.execute(sql: """
        INSERT INTO message(id, mid, account, ts, from_name, from_addr, to_addrs, subject, snippet) VALUES (?, ?, 'acct', ?, ?, ?, ?, ?, ?)
        """, arguments: [id, "f\(id)@example.org", stamp - daysAgo * 86_400, from, addr, to, subject, snippet])
    try db.execute(sql: """
        INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels) VALUES (?, 'acct', ?, ?, 1, ?, '\\Seen', '')
        """, arguments: [id, folder, role, id])
}

private final class Asked: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [String] = []
    func add(_ q: String) { lock.withLock { list.append(q) } }
    var questions: [String] { lock.withLock { list } }
}

@MainActor @Suite struct AskFindsMailTests {
    nonisolated static let question = "What did the Swiss consulate email say?"
    /// What the model gives for the question (synonyms, French and German, the consulate's domain).
    nonisolated static let expanded = ["consulat", "konsulat", "consular.example.ch", "ambassade", "embassy"]

    func store() async throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            // Sent six weeks ago, subject in French: beyond the three-week window, no English word matches.
            try seed(db, 9301, subject: "Demande de rendez-vous au consulat suisse", daysAgo: 42, role: "sent",
                     folder: "Sent Messages", to: "rendezvous@consular.example.ch", snippet: "Bonjour, je voudrais…")
            // Sent last week: matched only by the recipient's domain; no preview, no text.
            try seed(db, 9302, subject: "Documents", daysAgo: 8, role: "sent", folder: "Sent Messages",
                     to: "desk@consular.example.ch")
            // A draft never sent.
            try seed(db, 9303, subject: "Question pour le consulat", daysAgo: 3, role: "drafts", folder: "Drafts",
                     to: "desk@consular.example.ch")
            // Unrelated mail, and one in the Trash that must never be read.
            try seed(db, 9304, subject: "Allotment rota", daysAgo: 2, role: "archive", folder: "Archive",
                     from: "Garden Club", addr: "rota@garden.example.com")
            try seed(db, 9305, subject: "Consulat: old note", daysAgo: 30, role: "trash", folder: "Deleted Messages")
        }
        return store
    }

    func shell(_ store: CounterphaseStore, terms: [String]?) -> ShellModel {
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: PreviewMailActions()))
        mail.searchIndex = StoreMailSearchIndex(store: store)
        shell.askSearchTerms = { _ in terms }
        return shell
    }

    @Test func theReachFindsOldFrenchSentMailRecipientsAndDrafts() async throws {
        let index = StoreMailSearchIndex(store: try await store())
        let terms = MailAsk.reachTerms(Self.question, expanded: Self.expanded)
        #expect(terms.contains("consulat") && terms.contains("consular.example.ch"))
        #expect(!terms.contains("email"), "generic mail words find too much")
        let found = await MailAsk.reachItems(terms: terms, index: index, excluding: [])
        let ids = Set(found.map(\.id))
        #expect(ids == [9301, 9302, 9303].map(MailAsk.itemID).reduce(into: Set<String>()) { $0.insert($1) })
        let sent = try #require(found.first { $0.id == MailAsk.itemID(9302) })
        #expect(sent.detail.hasPrefix("sent") && sent.detail.contains("to desk@consular.example.ch"))
        let draft = try #require(found.first { $0.id == MailAsk.itemID(9303) })
        #expect(draft.detail.hasPrefix("draft (not sent)"))
        // An agent's mail is left out.
        #expect(!(await MailAsk.reachItems(terms: terms, index: index, excluding: [9301])).contains { $0.id == MailAsk.itemID(9301) })
    }

    @Test func theBriefsAskReachesThemWithTheModelsTerms() async throws {
        let shell = shell(try await store(), terms: Self.expanded)
        let asked = Asked()
        shell.askSearchTerms = { q in asked.add(q); return Self.expanded }
        shell.brief.ask.canSearchX = true
        await shell.brief.ask.ask(Self.question)
        let seen = Set(shell.brief.ask.items.map(\.id))
        #expect(seen.isSuperset(of: [MailAsk.itemID(9301), MailAsk.itemID(9302), MailAsk.itemID(9303)]))
        #expect(!seen.contains(MailAsk.itemID(9305)), "never the Trash")
        #expect(shell.brief.ask.items.first?.area == .mail, "mail leads on a mail question")
        #expect(asked.questions == [Self.question], "one expansion per question")
        #expect(!shell.brief.ask.offersX, "a question about your own mail never offers X")

        // Mail's own Ask reaches the same way.
        await shell.mail.ask.ask(Self.question)
        #expect(Set(shell.mail.ask.items.map(\.id)).isSuperset(of: [MailAsk.itemID(9301), MailAsk.itemID(9302)]))
    }

    @Test func withoutTheModelTheQuestionsOwnWordsStandAndNotFoundSaysMail() async throws {
        let shell = shell(try await store(), terms: nil)
        shell.brief.ask.canSearchX = true
        // Without the model, the local related words still connect "consulate" with the French "consulat"
        // (7 December 2026); the Trash copy is never read.
        await shell.brief.ask.ask(Self.question)
        #expect(shell.brief.ask.items.contains { $0.id == MailAsk.itemID(9301) })
        #expect(!shell.brief.ask.items.contains { $0.id == MailAsk.itemID(9305) })

        // Nothing stored matches at all: the not-found line names mail, and X is not offered.
        await shell.brief.ask.ask("What did the zeppelin registry email say?")
        #expect(shell.brief.ask.state == .notFound)
        #expect(shell.brief.ask.notFoundText == "Nothing in your mail mentions that.")
        #expect(!shell.brief.ask.offersX)

        // A recipient's address is still found by the question's own words.
        await shell.brief.ask.ask("the email I sent to consular.example.ch")
        #expect(shell.brief.ask.items.contains { $0.id == MailAsk.itemID(9302) })
    }

    @Test func xIsOfferedOnlyForPublicPosts() async throws {
        let shell = shell(try await store(), terms: nil)
        let ask = shell.brief.ask
        ask.canSearchX = true
        await ask.ask("What are people saying about the zeppelin launch?")
        #expect(ask.offersX)
        await ask.ask("When is my parcel arriving?")
        #expect(!ask.offersX)
        await ask.ask("did the bank reply to my message?")
        #expect(!ask.offersX)
        #expect(AskMailIntent.isAboutPublicPosts("latest tweets from @example") && !AskMailIntent.isAboutOwnMail("latest tweets from @example"))
    }

    @Test func draftsNeverLeakIntoTheListTheBriefOrConversations() async throws {
        let store = try await store()
        #expect(try store.inboxLocations()[9303] == nil)
        #expect(!(try store.pipelineMessages()).contains { $0.id == 9303 }, "a draft never reaches the pipeline")
        #expect((try store.pipelineMessages()).contains { $0.id == 9302 }, "Sent mail still does")
        try await store.db.write { db in
            try db.execute(sql: "UPDATE message SET root = 'r1' WHERE id IN (9302, 9303)")
        }
        #expect(try store.conversation(root: "r1", account: "acct").map(\.id) == [9302])
        // Search finds it, badged as a draft.
        let hits = try store.searchStored(StoredMailQuery(terms: ["consulat"]), limit: 10)
        let draft = try #require(hits.first { $0.id == 9303 })
        #expect(draft.isDraft && MailSearch.place(draft) == "Draft")
    }
}
