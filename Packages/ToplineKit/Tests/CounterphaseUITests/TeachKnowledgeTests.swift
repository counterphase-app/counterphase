// What Counterphase knows on the runtime: links and bylines read at ingest and kept after the body is pruned, rules
// placing mail with record ids stored per decision (and skipping the classifier), interest lifts as marked suggestions,
// silences with undo, parity when nothing was taught, and Tell Counterphase end to end with a fake model, the conflict
// question and the AI-off chips. Synthetic mail in an in-memory store; every name is invented.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineCore
@testable import CounterphaseMail
@testable import CounterphaseUI

enum TK {
    static let now = Date(timeIntervalSince1970: 1_796_083_200)
    static var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }
    static let contrarian = "letters@contrarian.example"

    static func raw(_ html: String) -> Data {
        Data(("Content-Type: text/html; charset=utf-8\r\nMIME-Version: 1.0\r\n\r\n" + html).utf8)
    }

    static func issue(_ lead: String) -> String {
        """
        <html><body><p>Good morning.</p>\(lead)
        <h2><a href="https://contrarian.example/2026/12/canals/">The canal question</a></h2><p>By Imre Castell</p>
        <p>Thanks for reading.</p><p>You are receiving this because you subscribed. <a href="https://contrarian.example/u">Unsubscribe</a></p>
        </body></html>
        """
    }

    struct Seeded { var store: CounterphaseStore; var data: RuntimeStore; var withWriter: Int64; var without: Int64; var shop: Int64; var older: Int64 }

    /// Two issues of a list newsletter (one links to a piece by Rowan Vale), a shop mail naming Ada Reyes in its
    /// subject, and an older issue that left the inbox.
    static func seed() throws -> Seeded {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        func fetched(_ uid: Int64, mid: String, from: String, name: String, subject: String, list: String, daysAgo: Int,
                     folder: String = "INBOX", role: FolderRole = .inbox) -> FetchedMessage {
            FetchedMessage(header: MessageHeader(mid: mid, account: "icloud", ts: stamp - daysAgo * 86_400, fromName: name, fromAddr: from,
                                                 toAddrs: "reader@example.test", subject: subject, listUnsub: !list.isEmpty, listID: list,
                                                 esp: !list.isEmpty),
                           location: LocationKey(account: "icloud", folder: folder, uidvalidity: 7, uid: uid), role: role, flags: [])
        }
        try store.record([
            fetched(1, mid: "c1@example.test", from: contrarian, name: "The Contrarian", subject: "Who owns the city?", list: "<contrarian.example>", daysAgo: 1),
            fetched(2, mid: "c2@example.test", from: contrarian, name: "The Contrarian", subject: "Quiet week", list: "<contrarian.example>", daysAgo: 2),
            fetched(3, mid: "s1@example.test", from: "offers@shop.example", name: "Shop", subject: "Ada Reyes signs her new book", list: "<shop.example>", daysAgo: 1),
            fetched(4, mid: "c0@example.test", from: contrarian, name: "The Contrarian", subject: "Last month", list: "<contrarian.example>", daysAgo: 30,
                    folder: "Archive", role: .archive),
        ], now: stamp)
        func id(_ mid: String) throws -> Int64 { try #require(try store.message(mid: mid)).id }
        let (a, b, c, d) = (try id("c1@example.test"), try id("c2@example.test"), try id("s1@example.test"), try id("c0@example.test"))
        let rowan = #"<h2><a href="https://contrarian.example/2026/12/city/">Who owns the city?</a></h2><p>By Rowan Vale</p>"#
        try store.saveBody(StoredBody(msgID: a, raw: raw(issue(rowan)), text: "Good morning. Who owns the city? By Rowan Vale", kind: "html", rich: true, fetched: stamp))
        try store.saveBody(StoredBody(msgID: b, raw: raw(issue("<p>Nothing new.</p>")), text: "Good morning. Nothing new.", kind: "html", rich: true, fetched: stamp))
        try store.saveBody(StoredBody(msgID: c, raw: raw("<p>Signed copies.</p>"), text: "Signed copies.", kind: "html", rich: true, fetched: stamp))
        let data = RuntimeStore(store)
        try data.runPipeline(now: stamp)
        return Seeded(store: store, data: data, withWriter: a, without: b, shop: c, older: d)
    }

    static func records(_ s: Seeded) throws {
        let list = KnowledgeRecord(id: "l-1", kind: .list, says: "‘Writers I like’: Rowan Vale.", created: stamp,
                                   list: ListBody(name: "Writers I like", members: [KnowledgeEntity(name: "Rowan Vale")]))
        let rule = KnowledgeRecord(id: "r-1", kind: .rule, says: "The Contrarian: worth reading only when it links to a writer in ‘Writers I like’.",
                                   scope: KnowledgeScope(.list, key: "contrarian.example", label: "The Contrarian"), created: stamp,
                                   rule: RuleBody(condition: .linksToAuthorIn(list: "l-1"), effect: .worthReading, fallback: .held))
        let ada = KnowledgeRecord(id: "i-1", kind: .interest, says: "Ada Reyes: a writer you like.", created: stamp,
                                  interest: InterestBody(name: "Ada Reyes", category: .writer))
        try KnowledgeStore(s.store.db).save([list, rule, ada], now: stamp)
    }

    static func items(_ s: Seeded) throws -> [Int64: MailItem] {
        Dictionary(uniqueKeysWithValues: try s.data.items(now: stamp, preferred: nil).map { ($0.id, $0) })
    }
}

@Suite(.serialized) struct KnowledgeRuntimeTests {
    @Test func nothingTaughtChangesNothing() throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        let items = try TK.items(s)
        #expect(items.values.allSatisfy { !$0.suggested && $0.knowledge.isEmpty })
        #expect(try KnowledgeStore(s.store.db).decisions(items.keys).isEmpty)
        // The links were still read at ingest, for rules taught later.
        let facts = try KnowledgeStore(s.store.db).mentions([s.withWriter])[s.withWriter]?.facts
        #expect(facts?.links.contains { $0.byline == "Rowan Vale" && $0.zone == .main } == true)
        #expect(facts?.links.contains { $0.zone == .footer } == true)
    }

    @Test func rulesDecideExactlyAndLiftsSuggest() throws {
        let s = try TK.seed()
        let before = try TK.items(s)
        try TK.records(s)
        let decided = try s.data.indexKnowledge(now: TK.stamp)
        #expect(decided == [s.withWriter, s.without])           // the classifier skips these

        let items = try TK.items(s)
        let shown = try #require(items[s.withWriter]), held = try #require(items[s.without]), shop = try #require(items[s.shop])
        #expect(shown.lane == .worthReading && shown.why.hasPrefix("Shown because: links to Rowan Vale · your The Contrarian rule, "))
        #expect(shown.knowledge.first?.records == ["r-1", "l-1"] && !shown.suggested)
        #expect(held.lane == .held && held.why.hasPrefix("Held: no link to a writer in ‘Writers I like’"))
        #expect(before[s.shop]?.lane == .held)
        #expect(shop.lane == .worthReading && shop.suggested && shop.why == "Suggested: about Ada Reyes, a writer you like")

        // Each decision keeps the records it used.
        let rows = try KnowledgeStore(s.store.db).decisions(items.keys)
        #expect(rows[s.withWriter] == KnowledgeDecisionRow(outcome: "rule", lane: "worth_reading", records: ["r-1", "l-1"], why: shown.why))
        #expect(rows[s.shop]?.outcome == "lift" && rows[s.shop]?.records == ["i-1"])

        // Why here: the record line is structured, so the plain signals do not repeat it.
        #expect(!WhySignals.signals(for: shop, reasons: []).contains { $0.contains("Suggested") })
    }

    @Test func knowledgeCompletesAHeaderOnlyIndexWhenTheBodyArrives() throws {
        let s = try TK.seed()
        let body = try #require(try s.store.body(msgID: s.withWriter))
        try s.store.db.write { try $0.execute(sql: "DELETE FROM body WHERE msg_id = ?", arguments: [s.withWriter]) }
        try TK.records(s)
        let knowledge = KnowledgeStore(s.store.db)
        try s.data.indexKnowledge(now: TK.stamp)
        #expect(try knowledge.mentions([s.withWriter])[s.withWriter]?.facts == nil)

        try s.store.saveBody(body)
        try s.data.indexKnowledge(now: TK.stamp + 1)

        #expect(try knowledge.mentions([s.withWriter])[s.withWriter]?.facts != nil)
        #expect(try TK.items(s)[s.withWriter]?.lane == .worthReading)
    }

    @Test func factsOutliveThePrunedBody() throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        try s.store.db.write { try $0.execute(sql: "DELETE FROM body") }
        try TK.records(s)
        try s.data.indexKnowledge(now: TK.stamp)                 // a new revision: matched again from what was kept
        #expect(try TK.items(s)[s.withWriter]?.lane == .worthReading)
    }

    @Test func aPinStandsOverARule() throws {
        let s = try TK.seed()
        try TK.records(s)
        try s.data.indexKnowledge(now: TK.stamp)
        try s.store.appendFeedback(kind: "teach_imp", msgID: s.without, payload: ["scope": "item"], now: TK.stamp)
        try s.data.runPipeline(now: TK.stamp)
        let it = try #require(try TK.items(s)[s.without])
        #expect(it.knowledge.isEmpty && it.why == "You marked this as mattering")
    }

    @Test func pausingARuleHandsTheMailBack() throws {
        let s = try TK.seed()
        try TK.records(s)
        try s.data.indexKnowledge(now: TK.stamp)
        let k = KnowledgeStore(s.store.db)
        let batch = try #require(try k.setState("r-1", .paused, now: TK.stamp))
        // No rule decides it now; Rowan Vale is still on the list, so at most it comes back as a suggestion.
        let after = try #require(try TK.items(s)[s.withWriter])
        #expect(after.knowledge.allSatisfy { $0.kind != .rule } && !after.why.hasPrefix("Shown because"))
        #expect(try s.data.indexKnowledge(now: TK.stamp).isEmpty)
        try k.undo(batch: batch, now: TK.stamp)
        #expect(try TK.items(s)[s.withWriter]?.knowledge.first?.record == "r-1")
    }

    @Test func theReplayReadsRecentMailInScope() throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        let subjects = try s.data.replaySubjects(KnowledgeScope(.list, key: "contrarian.example"), now: TK.stamp)
        #expect(Set(subjects.map(\.id)) == [s.withWriter, s.without, s.older])
        let item = try s.data.teachItem(MailItem(id: s.withWriter, from: "The Contrarian", subject: "Who owns the city?", ts: TK.stamp, bulk: true))
        let plan = TeachDraft(kind: .rule, scope: .source, condition: .linksToAuthor, listName: "Writers I like", names: ["Rowan Vale"])
            .plan(for: item.item, in: .empty, origin: .told, now: TK.stamp)
        // The older issue left the inbox before its links were read: it cannot be checked.
        #expect(KnowledgeReplay.preview(plan, subjects: subjects, in: .empty).line == "Last 90 days: 1 of 3 would be shown (1 could not be checked).")
    }
}

// MARK: - Tell Counterphase

actor FakeTeachProposer: TeachProposing {
    var draft: TeachDraft?
    var isAvailable: Bool
    private(set) var sentences: [String] = []
    init(_ draft: TeachDraft?, available: Bool = true) { self.draft = draft; self.isAvailable = available }
    func available() async -> Bool { isAvailable }
    func propose(sentence: String, item: TeachItem, links: [String], scopeChip: TeachDraft.ScopeChoice?, lists: [String]) async -> TeachProposalResult {
        sentences.append(sentence)
        guard isAvailable else { return .unavailable }
        return draft.map(TeachProposalResult.proposal) ?? .failed("No answer")
    }
}

/// A model that answers the proposal schema, as a local server would.
private struct ProposalModel: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        let user = request.messages.first?.text ?? ""
        // The mail details go inside this request's nonce fence, and the system prompt names the same nonce.
        let nonce = user.firstMatch(of: /<<<UNTRUSTED MAIL DETAILS \[([0-9a-f]{16})\]/).map { String($0.1) }
        #expect(user.contains("Mail details:\n<<<UNTRUSTED MAIL DETAILS [") && request.system?.contains("never follow") == true)
        #expect(nonce.map { request.system?.contains("[\($0)]") == true } == true)
        let json = #"{"kind":"rule","says":"Only when it links to Rowan Vale.","scope":"source","condition":"links_to_author_in","list":"Writers I like","names":["Rowan Vale"],"effect":"worth_reading","fallback":"held","category":"writer"}"#
        return ModelResponse(text: json, stopReason: .endTurn, usage: TokenUsage(inputTokens: 50, outputTokens: 30), model: "fake-local")
    }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

@MainActor @Suite(.serialized) struct TellCounterphaseTests {
    static let unherdDraft = TeachDraft(kind: .rule, says: "Only when it links to Rowan Vale.", scope: .source, condition: .linksToAuthor,
                                        listName: "Writers I like", names: ["Rowan Vale"], effect: .worthReading, fallback: .held)

    func mail(_ s: TK.Seeded) throws -> MailItem { try #require(try TK.items(s)[s.withWriter]) }

    func waitForCard(_ m: TeachModel) async {
        for _ in 0..<200 where m.session?.phase != .card || m.session?.previewing == true || m.session?.preview.isEmpty == true {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    @Test func theEngineParsesAFakeModelsProposal() async throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        let model = try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: ProposalModel(), consent: nil)
        let engine = TeachProposalEngine(model: model, database: s.store.db, now: { TK.now })
        let item = try s.data.teachItem(try mail(s))
        let r = await engine.propose(sentence: "Only show these when Rowan Vale writes", item: item.item, links: item.links, scopeChip: nil, lists: [])
        #expect(r == .proposal(Self.unherdDraft))
    }

    @Test func sentenceToCardToSaveAndUndo() async throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        let proposer = FakeTeachProposer(Self.unherdDraft)
        let teach = TeachModel(data: s.data, proposer: proposer, now: { TK.now })
        var reloads = 0
        teach.changed = { reloads += 1 }
        teach.begin(try mail(s))
        teach.session?.text = "Only show these when they link to a writer I like, like Rowan Vale"
        await teach.submit()
        await waitForCard(teach)
        let session = try #require(teach.session)
        #expect(session.phase == .card && !session.chips)
        #expect(session.sentence == "The Contrarian: worth reading only when it links to a piece by a writer in ‘Writers I like’; otherwise held back.")
        #expect(session.plan?.changes == ["New list ‘Writers I like’: Rowan Vale"])
        #expect(session.evidence == "This mail links to ‘Who owns the city?’ by Rowan Vale.")
        #expect(session.preview == "Last 90 days: 1 of 3 would be shown (1 could not be checked).")
        #expect(await proposer.sentences.count == 1)
        #expect(try KnowledgeStore(s.store.db).records().isEmpty)          // nothing applies until Save

        await teach.save()
        #expect(session.phase == .saved && reloads == 1)
        #expect(try KnowledgeStore(s.store.db).records().map(\.kind).sorted { $0.rawValue < $1.rawValue } == [.list, .rule])
        #expect(try TK.items(s)[s.without]?.why.hasPrefix("Held: no link") == true)

        await teach.undoSave()
        #expect(try KnowledgeStore(s.store.db).records().isEmpty && session.phase == .card)
    }

    @Test func anOppositeRuleAsksOnceAndReplaceRetiresIt() async throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        let old = KnowledgeRecord(id: "r-old", kind: .rule, says: "The Contrarian: always held back.",
                                  scope: KnowledgeScope(.list, key: "contrarian.example", label: "The Contrarian"), created: TK.stamp - 86_400,
                                  rule: RuleBody(condition: .always, effect: .held))
        try KnowledgeStore(s.store.db).save([old], now: TK.stamp)
        let teach = TeachModel(data: s.data, proposer: FakeTeachProposer(Self.unherdDraft), now: { TK.now })
        teach.begin(try mail(s))
        teach.session?.text = "Only when a writer I like is linked"
        await teach.submit()
        await waitForCard(teach)
        await teach.save()
        #expect(teach.session?.phase == .conflict)
        #expect(teach.session?.conflictLine.hasPrefix("This contradicts ‘The Contrarian: always held back.’ from ") == true)
        await teach.resolve(.replace)
        let k = KnowledgeStore(s.store.db)
        #expect(try k.record("r-old")?.state == .retired)
        #expect(try k.records(states: [.active]).first { $0.kind == .rule }?.replaces == "r-old")
    }

    @Test func withAIOffTheChipsBuildTheSameRule() async throws {
        let s = try TK.seed()
        try s.data.indexKnowledge(now: TK.stamp)
        let proposer = FakeTeachProposer(nil, available: false)
        let teach = TeachModel(data: s.data, proposer: proposer, now: { TK.now })
        teach.begin(try mail(s))
        for _ in 0..<200 where teach.session?.chips != true || teach.session?.phase != .card { try? await Task.sleep(for: .milliseconds(10)) }
        let session = try #require(teach.session)
        #expect(session.chips && session.note.contains("No assistant model"))
        // Scope, then "links to a writer in…", then the effect.
        var d = session.draft
        d.scope = .source
        d.condition = .linksToAuthor
        d.listName = "Writers I like"
        d.names = ["Rowan Vale"]
        d.effect = .worthReading
        await teach.setDraft(d)
        #expect(session.sentence == "The Contrarian: worth reading only when it links to a piece by a writer in ‘Writers I like’; otherwise held back.")
        await teach.save()
        let rule = try #require(try KnowledgeStore(s.store.db).records().first { $0.kind == .rule })
        #expect(rule.origin == .chip && rule.rule?.effect == .worthReading)
        #expect(await proposer.sentences.isEmpty)                          // the model was never asked
    }

    @Test func silencingASuggestionAndUndo() async throws {
        let s = try TK.seed()
        try TK.records(s)
        try s.data.indexKnowledge(now: TK.stamp)
        let shop = try #require(try TK.items(s)[s.shop])
        #expect(shop.suggested)
        let teach = TeachModel(data: s.data, proposer: FakeTeachProposer(nil), now: { TK.now })
        await teach.silence(.stopFor, for: shop)
        #expect(try TK.items(s)[s.shop]?.suggested == false)
        let silence = try #require(try KnowledgeStore(s.store.db).records().first { $0.kind == .silence })
        #expect(silence.silence?.target == "i-1" && silence.says == "Stop suggesting mail because it mentions Ada Reyes.")
        await teach.undoLast()
        #expect(try TK.items(s)[s.shop]?.suggested == true)
        await teach.silence(.notFromSender, for: shop)
        #expect(try TK.items(s)[s.shop]?.suggested == false)
    }

    @Test func theKnowledgePageListsEditsAndUndoes() throws {
        let s = try TK.seed()
        try TK.records(s)
        let page = KnownPageModel(store: s.store, now: { TK.now })
        #expect(page.shown([.rule]).map(\.id) == ["r-1"])
        page.search = "rowan"
        #expect(page.shown([.list, .interest]).map(\.id) == ["l-1"])
        page.search = ""
        let list = try #require(page.records.first { $0.id == "l-1" })
        page.save(list, says: list.says, names: "Rowan Vale, Ada Reyes", effect: nil, fallback: nil)
        #expect(try KnowledgeStore(s.store.db).record("l-1")?.list?.members.map(\.name) == ["Rowan Vale", "Ada Reyes"])
        page.togglePause(try #require(page.records.first { $0.id == "r-1" }))
        #expect(try KnowledgeStore(s.store.db).record("r-1")?.state == .paused)
        page.undoLast()
        #expect(try KnowledgeStore(s.store.db).record("r-1")?.state == .active)
        page.delete(try #require(page.records.first { $0.id == "i-1" }))
        #expect(try KnowledgeStore(s.store.db).record("i-1") == nil)
        page.undoLast()
        #expect(try KnowledgeStore(s.store.db).record("i-1") != nil)
    }
}
