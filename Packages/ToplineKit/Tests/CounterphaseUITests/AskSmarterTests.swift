// Ask, smarter (7 December 2026, build 1106). Marc asked the Brief about "the Swiss consulate" email; the mail was about
// the Swiss embassy and Ask found it only once he typed the address's domain. His follow-up "can we draft a follow up?"
// got "I can draft it, but I don't have the embassy's email address or the original message details here. NOT_FOUND".
// Three fixes: the NOT_FOUND marker never shows; related words are searched every time for a mail question; a
// follow-up keeps the previous answer's items, with their text, addresses and date. Synthetic fixtures only.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

private let now = MailFixtures.now
private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

private func seed(_ db: Database, _ id: Int64, subject: String, daysAgo: Int, role: String = "archive",
                  folder: String = "Archive", from: String = "Reader", addr: String = "reader@example.test",
                  to: String = "me@example.test", cc: String = "", snippet: String = "") throws {
    try db.execute(sql: """
        INSERT INTO message(id, mid, account, ts, from_name, from_addr, to_addrs, cc_addrs, subject, snippet)
        VALUES (?, ?, 'acct', ?, ?, ?, ?, ?, ?, ?)
        """, arguments: [id, "s\(id)@example.org", stamp - daysAgo * 86_400, from, addr, to, cc, subject, snippet])
    try db.execute(sql: """
        INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid, flags, labels) VALUES (?, 'acct', ?, ?, 1, ?, '\\Seen', '')
        """, arguments: [id, folder, role, id])
}

private final class Calls: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [String] = []
    func add(_ q: String) { lock.withLock { list.append(q) } }
    var all: [String] { lock.withLock { list } }
}

// MARK: - 1. The NOT_FOUND marker

@Suite struct AskMarkerTests {
    let marked = "I can draft it, but I don't have the embassy's email address or the original message details here. NOT_FOUND"

    @Test func notFoundOnlyWhenTheMarkerIsTheWholeReply() {
        for whole in ["NOT_FOUND", "NOT_FOUND.", "`NOT_FOUND`", "**NOT_FOUND**", "\"NOT_FOUND\"", " NOT FOUND \n", "not_found"] {
            #expect(AskPrompt.isNotFound(whole), "\(whole)")
            #expect(AskPrompt.stripNotFound(whole).isEmpty)
        }
        #expect(!AskPrompt.isNotFound(marked))
        #expect(!AskPrompt.isNotFound("NOT_FOUND. But the plumber comes on Tuesday [1]."))
        #expect(!AskPrompt.isNotFound("The plumber comes on Tuesday [1]."))
    }

    @Test func aMarkerAfterOrInsideAnAnswerIsTakenOut() {
        #expect(AskPrompt.stripNotFound(marked)
                == "I can draft it, but I don't have the embassy's email address or the original message details here.")
        #expect(AskPrompt.stripNotFound("The plumber comes on Tuesday [1]. `NOT_FOUND`.") == "The plumber comes on Tuesday [1].")
        #expect(AskPrompt.stripNotFound("NOT_FOUND\n\nThe plumber comes on Tuesday [1].") == "The plumber comes on Tuesday [1].")
        #expect(AskPrompt.stripNotFound("Tuesday NOT_FOUND morning.") == "Tuesday morning.")
        // Ordinary prose is left alone: a lowercase "not found", words that only start like the marker.
        #expect(AskPrompt.stripNotFound("The parcel was not found at the depot.") == "The parcel was not found at the depot.")
        #expect(AskPrompt.stripNotFound("NOTE: NOT_FOUNDATION is a word.") == "NOTE: NOT_FOUNDATION is a word.")
        // Feed Ask's marker the same way.
        #expect(AskNotFound.strip("Three posts mention it [1]. NOT_IN_FEED", marker: FeedAskPrompt.notInFeed)
                == "Three posts mention it [1].")
        #expect(AskNotFound.isMatch("NOT_IN_FEED.", marker: FeedAskPrompt.notInFeed))
    }

    /// Every prefix of a streamed answer, as it arrives in pieces: the marker never shows, whole or in part, and the
    /// answer itself does.
    @Test func whileStreamingNoPieceOfTheMarkerShows() {
        for full in [marked, marked + ".", "`NOT_FOUND`", "NOT FOUND", "Tuesday [1]. NOT_FOUND\nThanks."] {
            for n in 0...full.count {
                let shown = AskPrompt.visibleAnswer(String(full.prefix(n)))
                #expect(!shown.contains("NOT_"), "\(n): \(shown)")
                #expect(!shown.hasSuffix("NOT") && !shown.hasSuffix("NOT F") && !shown.hasSuffix("NOT_F"), "\(n): \(shown)")
            }
        }
        #expect(AskPrompt.visibleAnswer("I can draft it. NOT_FO") == "I can draft it.")
        #expect(AskPrompt.visibleAnswer("NOT_FO").isEmpty)
        #expect(AskPrompt.mayBecomeNotFound("NOT_FO") && AskPrompt.mayBecomeNotFound(""))
        #expect(!AskPrompt.mayBecomeNotFound("The plumber"))
        // A word that only starts like the marker shows once it cannot become it.
        #expect(AskPrompt.visibleAnswer("NOTE") == "NOTE")
        #expect(AskPrompt.visibleAnswer("I can not") == "I can not")
    }

    @MainActor @Test func theAnswerKeepsItsTextAndLosesTheMarker() async throws {
        let fake = FeedFakeModel(streaming: true) { _ in "The plumber comes on Tuesday [1]. NOT_FOUND" }
        let engine = AskEngine(model: try fake.configured(), database: nil)
        let m = AskModel(scope: .mail)
        m.now = { now }
        let item = AskItem(id: MailAsk.itemID(1), area: .mail, source: "Plumber", title: "Tuesday visit", published: now)
        m.services = AskServices(retrieve: { _ in [item] }, ask: { engine.answer($0) })
        await m.ask("When does the plumber come?")
        let answer = try #require(m.answered)
        #expect(answer.plain.hasPrefix("The plumber comes on Tuesday"))
        #expect(!answer.plain.contains("NOT_FOUND"))
        #expect(answer.cited == [item.id])
        #expect(m.previousTurn != nil, "an answer with a marker after it is still an answer")

        // The whole reply being the marker is still "not found".
        let bare = FeedFakeModel(streaming: true) { _ in "NOT_FOUND." }
        let bareEngine = AskEngine(model: try bare.configured(), database: nil)
        m.services.ask = { bareEngine.answer($0) }
        await m.ask("When does the plumber come?")
        #expect(m.state == .notFound)
    }
}

// MARK: - 2. Related words, every time

@MainActor @Suite struct AskRelatedWordsTests {
    nonisolated static let question = "What did the Swiss consulate email say?"

    func store() async throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            // Recent mail that says "Swiss" but is about something else: before, it stopped the search by meaning.
            try seed(db, 9501, subject: "Swiss rail pass offers", daysAgo: 2, from: "Rail Deals", addr: "offers@rail.example.com")
            // The mail Marc meant: about the Swiss embassy, five weeks ago, from an address with no matching word.
            try seed(db, 9502, subject: "Your appointment at the Swiss embassy", daysAgo: 35, from: "Embassy of Switzerland",
                     addr: "visa@embassy.example.ch", snippet: "Please bring your passport.")
            try seed(db, 9503, subject: "Allotment rota", daysAgo: 3, from: "Garden Club", addr: "rota@garden.example.com")
        }
        return store
    }

    func shell(_ store: CounterphaseStore) -> ShellModel {
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: PreviewMailActions()))
        mail.searchIndex = StoreMailSearchIndex(store: store)
        return shell
    }

    @Test func consulateFindsTheEmbassyWithoutTheModel() {
        let terms = MailAsk.localTerms(Self.question)
        #expect(terms.own.contains("consulate") && terms.own.contains("swiss"))
        #expect(terms.related.contains("embassy") && terms.related.contains("consular"))
        #expect(AskLocalTerms.related(["invoice"]).contains("bill"))
        #expect(AskLocalTerms.related(["flat"]).contains("apartment"))
        #expect(AskLocalTerms.stems("consulates") == ["consulate"])
        #expect(AskLocalTerms.stems("replies") == ["reply"] || AskLocalTerms.stems("replies").isEmpty)
    }

    @Test func rankingCountsTheMatchedWords() {
        let rail = AskItem(id: MailAsk.itemID(1), area: .mail, source: "Rail Deals", title: "Swiss rail pass offers", published: now)
        let embassy = AskItem(id: MailAsk.itemID(2), area: .mail, source: "Embassy of Switzerland",
                              title: "Your appointment at the Swiss embassy", published: now.addingTimeInterval(-35 * 86_400))
        let rota = AskItem(id: MailAsk.itemID(3), area: .mail, source: "Garden Club", title: "Allotment rota", published: now)
        let terms = MailAsk.Terms(own: ["swiss", "consulate"], related: ["embassy", "consular"])
        let ranked = MailAsk.ranked([rail, embassy, rota], terms: terms, now: now)
        #expect(ranked.map(\.id) == [embassy.id, rail.id], "two words beat one, however recent; no word, no place")
        // Meaning only nudges: it never adds mail that matched nothing.
        let nudged = MailAsk.ranked([rail, rota], terms: terms, closeness: [rota.id: 1], now: now)
        #expect(nudged.map(\.id) == [rail.id])
    }

    @Test func theModelIsAskedEvenWhenRecentMailMatchedAndTheEmbassyLeads() async throws {
        let shell = shell(try await store())
        let calls = Calls()
        shell.askSearchTerms = { q in calls.add(q); return ["embassy", "eda.admin.example", "ambassade"] }
        await shell.brief.ask.ask(Self.question)
        #expect(calls.all == [Self.question], "the search by meaning runs although a recent mail says Swiss")
        let ids = shell.brief.ask.items.map(\.id)
        let embassy = try #require(ids.firstIndex(of: MailAsk.itemID(9502)))
        if let rail = ids.firstIndex(of: MailAsk.itemID(9501)) { #expect(embassy < rail, "the embassy mail leads") }
        #expect(!ids.contains(MailAsk.itemID(9503)))
        #expect(shell.brief.ask.items.first?.id == MailAsk.itemID(9502))

        // Mail's own Ask the same way.
        await shell.mail.ask.ask(Self.question)
        #expect(shell.mail.ask.items.first?.id == MailAsk.itemID(9502))
    }

    @Test func withoutTheModelTheLocalWordsStillConnect() async throws {
        let shell = shell(try await store())
        shell.askSearchTerms = { _ in nil }
        await shell.brief.ask.ask(Self.question)
        #expect(shell.brief.ask.items.first?.id == MailAsk.itemID(9502))
    }

    @Test func broadQuestionsDoNotCallTheModel() async throws {
        let shell = shell(try await store())
        let calls = Calls()
        shell.askSearchTerms = { q in calls.add(q); return nil }
        #expect(!MailAsk.searchesByMeaning("What did I miss today?", scope: .mail))
        #expect(!MailAsk.searchesByMeaning("Which newsletters did I skip this week?", scope: .mail))
        #expect(!MailAsk.searchesByMeaning("What are people saying about AI?", scope: .brief), "public posts on the Brief")
        #expect(!MailAsk.searchesByMeaning("What meetings are on my calendar?", scope: .brief), "pure calendar on the Brief")
        #expect(MailAsk.searchesByMeaning("Swiss consulate", scope: .brief), "specific Brief query without saying 'email'")
        #expect(MailAsk.searchesByMeaning(Self.question, scope: .brief))
        await shell.mail.ask.ask("Which newsletters did I skip this week?")
        #expect(calls.all.isEmpty)
    }
}

// MARK: - 3. Follow-ups keep the item

@MainActor @Suite struct AskFollowUpTests {
    static let embassy = AskItem(
        id: MailAsk.itemID(9502), area: .mail, source: "Embassy of Switzerland",
        title: "Your appointment at the Swiss embassy", detail: "archived",
        content: "Dear reader, your appointment is on 12 January at 10:00. Please bring your passport. Regards, Visa desk",
        published: now.addingTimeInterval(-35 * 86_400), author: "Embassy of Switzerland",
        fromAddress: "visa@embassy.example.ch", to: "me@example.test", cc: "partner@example.test")

    @Test func aFollowUpKeepsThePreviousItemWithItsTextAndAddresses() async throws {
        let fake = FeedFakeModel(streaming: true) { request in
            let text = request.messages.first?.text ?? ""
            return text.contains("Previous question") ? "Here is a draft to visa@embassy.example.ch [1]."
                : "The embassy confirmed your appointment on 12 January [1]."
        }
        let engine = AskEngine(model: try fake.configured(), database: nil)
        let m = AskModel(scope: .brief)
        m.now = { now }
        // Fresh matches for any question: twelve unrelated mails, enough to fill every place.
        let noise = (0..<12).map {
            AskItem(id: MailAsk.itemID(Int64(7000 + $0)), area: .mail, source: "Shop \($0)", title: "Follow up on your order \($0)",
                    published: now)
        }
        var first = true
        let more = Calls()
        m.services = AskServices(retrieve: { _ in
            defer { first = false }
            return first ? [Self.embassy] : noise
        }, ask: { engine.answer($0) })
        m.services.retrieveMore = { q, found in more.add(q); return found }

        await m.ask("What did the Swiss consulate email say?")
        #expect(m.answered?.cited == [Self.embassy.id])

        await m.ask("can we draft a follow up?")
        let request = try #require(m.lastRequest)
        #expect(request.items.first?.id == Self.embassy.id, "the previous item leads a follow-up")
        #expect(request.items.count <= AskRetrieval.cap)
        #expect(request.items.first?.content.contains("12 January") == true, "with its text")
        #expect(more.all == ["What did the Swiss consulate email say?"], "a follow-up does not search the store again")

        let prompt = try #require(fake.requests.last?.messages.first?.text)
        #expect(prompt.contains("From: Embassy of Switzerland <visa@embassy.example.ch>"))
        #expect(prompt.contains("To: me@example.test"))
        #expect(prompt.contains("Cc: partner@example.test"))
        #expect(prompt.contains("Date: "))
        #expect(prompt.contains("12 January at 10:00"))
        #expect(m.answered?.plain.contains("visa@embassy.example.ch") == true)
    }

    @Test func aNewQuestionStillKeepsThePreviousSourcesInPlace() {
        let prior = AskPreviousTurn(question: "q", answer: "a", citedIDs: [Self.embassy.id], items: [Self.embassy])
        let fresh = (0..<12).map { AskItem(id: "mail:\(8000 + $0)", area: .mail, source: "S", title: "Kestrel hinges \($0)") }
        let merged = AskModel.mergeFollowUp(question: "When do the Kestrel hinges arrive?", found: fresh, prior: prior,
                                            cap: AskRetrieval.cap)
        #expect(merged.count == AskRetrieval.cap)
        #expect(merged.first?.id == fresh.first?.id, "a fresh question leads with what it found")
        #expect(merged.contains { $0.id == Self.embassy.id }, "but never pushes the previous item out")
        for q in ["can we draft a follow up?", "reply to it", "when was that?", "who did I send it to?"] {
            #expect(AskRetrieval.isFollowUp(q), "\(q)")
            #expect(AskModel.mergeFollowUp(question: q, found: fresh, prior: prior, cap: AskRetrieval.cap).first?.id == Self.embassy.id)
        }
        #expect(!AskRetrieval.isFollowUp("When do the Kestrel hinges arrive?"))
    }

    @Test func mailItemsCarryAddressesFromTheStore() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try seed(db, 9601, subject: "Documents", daysAgo: 8, role: "sent", folder: "Sent Messages",
                     from: "Me", addr: "me@example.test", to: "desk@embassy.example.ch", cc: "partner@example.test")
        }
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: PreviewMailActions()))
        mail.searchIndex = StoreMailSearchIndex(store: store)
        let bare = AskItem(id: MailAsk.itemID(9601), area: .mail, source: "Me", title: "Documents", author: "Me")
        let enriched = await shell.withMailAddresses([bare])
        #expect(enriched.first?.to == "desk@embassy.example.ch")
        #expect(enriched.first?.cc == "partner@example.test")
        #expect(enriched.first?.fromAddress == "me@example.test")

        // The prompt names them, so "who did I send it to?" has an answer.
        let prompt = AskPrompt.user("who did I send it to?", items: enriched, now: now, scope: .mail)
        #expect(prompt.contains("To: desk@embassy.example.ch"))
        #expect(prompt.contains("From: Me <me@example.test>"))
    }
}
