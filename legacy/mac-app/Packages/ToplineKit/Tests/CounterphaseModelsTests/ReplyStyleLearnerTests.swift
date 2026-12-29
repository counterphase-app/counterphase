// Reply drafts that learn how the owner writes: the edit pair captured with the quote cut, only the owner's own Sent
// mail kept, a card written after five replies (and not before), the owner's edit never overwritten, Stop learning,
// the reply prompt carrying the card and at most two exemplars with written instructions last, and the migration.
// A fake model and an in-memory store; every name and address is invented. Nothing reaches the network.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseModels

private actor Requests {
    var all: [ModelRequest] = []
    func add(_ r: ModelRequest) -> Int { all.append(r); return all.count }
}

private struct StyleFake: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let log = Requests()
    let answer: @Sendable (ModelRequest) -> String

    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        _ = await log.add(request)
        return ModelResponse(text: answer(request), stopReason: .endTurn, usage: TokenUsage(inputTokens: 100, outputTokens: 40), model: "qwen-test")
    }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

private enum S {
    static let now: Timestamp = 1_796_083_200
    static let wren = "wren@example.test"
    static let me = "sol@example.test"
    static let card = #"{"card": "Short and warm. First names. Never 'Thank you for your email'.", "greeting": "Hey {first},", "closing": "Cheers,", "contacts": []}"#

    static func model(_ fake: StyleFake) throws -> ConfiguredModel {
        try ConfiguredModel(route: .llamaCpp(model: "qwen-test", port: 18086), provider: fake, consent: nil)
    }

    static func reply(_ n: Int, to: String = wren, proposed: String? = nil, text: String? = nil) -> SentReply {
        SentReply(session: "s\(n)", account: "icloud", to: [to], proposed: proposed,
                  text: text ?? "Hi Wren,\n\nFriday works for the seed swap, see you at the gate.\n\nCheers,\nSol", ts: now - 3_600 * n)
    }
}

@Suite struct ReplyStyleLearnerTests {
    @Test func aSentDraftKeepsTheProposalAndWhatWentWithoutTheQuote() throws {
        let store = try CounterphaseStore.inMemory()
        let learner = ReplyStyleLearner(store: store)
        let proposed = "Hi Wren,\n\nThank you for your email. Friday works, after [time].\n\nBest regards,"
        let sent = "Hi Wren,\n\nFriday works, after 6.\n\nCheers,\n\nOn Tue, 1 Dec 2026 at 09:00, Wren Hollis <wren@example.test> wrote:\n> Is Friday on? [time]"
        let lang = try learner.capture(S.reply(1, proposed: proposed, text: sent), now: S.now)
        #expect(lang == "en")
        let samples = try StyleStore(store.db).samples(language: "en")
        let s = try #require(samples.first)
        #expect(samples.count == 1 && s.kind == .edit && s.contact == S.wren && s.domain == "example.test")
        #expect(s.proposed == proposed)
        #expect(s.text == "Hi Wren,\n\nFriday works, after 6.\n\nCheers,", "the quoted original is not the owner's writing")
        #expect(ReplyStyleText.removedPhrases(proposed: s.proposed!, sent: s.text) == ["Thank you for your email.", "Best regards"])
        // The same send reported twice is one sample; a reply without a proposal is written from scratch.
        #expect(try learner.capture(S.reply(1, proposed: proposed, text: sent), now: S.now) == nil)
        try learner.capture(S.reply(2), now: S.now)
        #expect(try StyleStore(store.db).samples(language: "en").map(\.kind).sorted { $0.rawValue < $1.rawValue } == [.edit, .scratch])
    }

    @Test func stopLearningStopsCaptureAndDistillation() async throws {
        let store = try CounterphaseStore.inMemory()
        let learner = ReplyStyleLearner(store: store)
        for n in 1...5 { try learner.capture(S.reply(n), now: S.now) }
        try learner.save(ReplyStyleSettings(learning: false))
        #expect(try learner.capture(S.reply(9), now: S.now) == nil)
        #expect(try StyleStore(store.db).samples(language: "en").count == 5)
        #expect(try learner.due(now: S.now).isEmpty)
        let fake = StyleFake { _ in S.card }
        #expect(try await learner.distil(StyleDistilEngine(model: try S.model(fake), database: nil), now: S.now).isEmpty)
        #expect(await fake.log.all.isEmpty, "no model call while learning is stopped")
        #expect(!ReplyStyleSettings(learning: false).learnsFromSent(routeIsLocal: true))
    }

    @Test func onlyTheOwnersOwnSentMailCounts() throws {
        let store = try CounterphaseStore.inMemory()
        func sent(_ uid: Int64, from: String) -> FetchedMessage {
            FetchedMessage(header: MessageHeader(mid: "out\(uid)@example.test", account: "icloud", ts: S.now - Int(uid) * 60, fromName: "Someone",
                                                 fromAddr: from, toAddrs: S.wren),
                           location: LocationKey(account: "icloud", folder: "Sent", uidvalidity: 3, uid: uid), role: .sent, flags: [])
        }
        try store.record([sent(1, from: S.me), sent(2, from: "assistant@office.example"), sent(3, from: "SOL@example.test")], now: S.now)
        let styles = StyleStore(store.db)
        let candidates = try styles.sentCandidates(account: "icloud", folder: "Sent", uidvalidity: 3, limit: 10)
        #expect(candidates.map(\.uid) == [1, 2, 3], "newest first")
        for c in candidates {
            try styles.stage(mid: c.mid, account: "icloud", text: "Hi Wren,\n\nThe gate code is the same as last year.\n\nSol\n\n> quoted", ts: c.ts, now: S.now)
        }
        let owner = OwnerIdentity(addresses: [S.me])
        let kept = try ReplyStyleLearner(store: store).processStaged(isMe: { owner.isMe($0) }, now: S.now)
        #expect(kept == 2)
        let samples = try styles.samples(language: "en")
        #expect(samples.count == 2 && samples.allSatisfy { $0.kind == .sent && $0.contact == S.wren && !$0.text.contains(">") })
        #expect(try styles.sentCandidates(account: "icloud", folder: "Sent", uidvalidity: 3, limit: 10).isEmpty,
                "a message from someone else is never fetched again")
    }

    @Test func aCardIsWrittenAfterFiveRepliesAndNotBefore() async throws {
        let store = try CounterphaseStore.inMemory()
        let learner = ReplyStyleLearner(store: store)
        let fake = StyleFake { _ in S.card }
        let engine = StyleDistilEngine(model: try S.model(fake), database: store.db)
        for n in 1...4 { try learner.capture(S.reply(n), now: S.now) }
        #expect(try await learner.distil(engine, now: S.now).isEmpty)
        #expect(await fake.log.all.isEmpty)
        try learner.capture(S.reply(5), now: S.now)
        #expect(try await learner.distil(engine, now: S.now) == ["en"])
        let requests = await fake.log.all
        #expect(requests.count == 1)
        let prompt = try #require(requests.first?.messages.first?.text)
        #expect(prompt.contains("contact A") && !prompt.contains(S.wren), "addresses stay on this Mac")
        #expect(requests.first?.system?.contains(PlainStyle.rules) == true)
        let card = try #require(try StyleStore(store.db).card("en"))
        #expect(card.learned.hasPrefix("Short and warm.") && card.greeting == "Hey {first}," && card.closing == "Cheers," && card.learnedFrom == 5)
        // Nothing new: not due again.
        #expect(try await learner.distil(engine, now: S.now + 60).isEmpty)
        // A learned card is not the owner's last change on the knowledge page.
        #expect(try KnowledgeStore(store.db).lastUndoableBatch() == nil)
    }

    @Test func theOwnersEditIsNeverOverwritten() async throws {
        let store = try CounterphaseStore.inMemory()
        let learner = ReplyStyleLearner(store: store)
        let fake = StyleFake { request in
            request.messages.first?.text.contains("wrote this card themselves") == true
                ? #"{"card": "Often ends with a question.", "greeting": "Yo {first},", "closing": "Ciao,", "contacts": []}"#
                : S.card
        }
        let engine = StyleDistilEngine(model: try S.model(fake), database: store.db)
        for n in 1...5 { try learner.capture(S.reply(n), now: S.now) }
        try await learner.distil(engine, now: S.now)
        try learner.edit(language: "en", text: "I keep it brief. No exclamation marks.", now: S.now + 10)
        for n in 6...10 { try learner.capture(S.reply(n), now: S.now + 20) }
        #expect(try await learner.distil(engine, now: S.now + 30) == ["en"])
        let card = try #require(try StyleStore(store.db).card("en"))
        #expect(card.userText == "I keep it brief. No exclamation marks.")
        #expect(card.text == "I keep it brief. No exclamation marks.\nAlso noticed: Often ends with a question.")
        #expect(card.greeting == "Hey {first}," && card.closing == "Cheers,", "learning no longer changes the owner's card")
        #expect(try StyleStore(store.db).cardRecord("en")?.origin == .told)
        // Undo of the owner's edit is still on the page.
        #expect(try KnowledgeStore(store.db).lastUndoableBatch() != nil)
    }

    @Test func theReplyPromptCarriesTheCardAndAtMostTwoExemplarsWithInstructionsLast() async throws {
        let store = try CounterphaseStore.inMemory()
        let learner = ReplyStyleLearner(store: store)
        for n in 1...5 { try learner.capture(S.reply(n, text: "Hi Wren,\n\nReply number \(n), all good.\n\nCheers,\nSol"), now: S.now) }
        try await learner.distil(StyleDistilEngine(model: try S.model(StyleFake { _ in S.card }), database: nil), now: S.now)
        let hint = try #require(learner.hint(language: "en", contact: S.wren, names: ["Wren"]))
        #expect(hint.exemplars.count == 2 && hint.exemplars[0].hasPrefix("Hi [name],") && hint.exemplars[0].contains("Reply number 1,"))
        #expect(learner.hint(language: "en", contact: "nobody@example.test")?.exemplars.isEmpty == true, "the card alone")
        #expect(learner.hint(language: "de", contact: S.wren) == nil, "nothing learned in German")

        let fake = StyleFake { _ in #"{"reply": "Friday works."}"# }
        let drafts = DraftEngine(model: try S.model(fake), database: store.db)
        let input = DraftInput(fromName: "Wren Hollis", fromAddr: S.wren, subject: "Seed swap", text: "Is Friday still on?",
                               style: hint, instructions: "Never offer a call.")
        #expect(try await drafts.suggestReply(to: input) == "Friday works.")
        let request = try #require(await fake.log.all.first)
        let user = try #require(request.messages.first?.text)
        #expect(user.contains("How the reader writes") && user.contains("Short and warm."))
        #expect(user.components(separatedBy: "Reply number").count - 1 == 2, "at most two exemplars")
        #expect(user.range(of: "How the reader writes")!.lowerBound < user.range(of: "Is Friday still on?")!.lowerBound)
        let system = try #require(request.system)
        #expect(system.contains("their written instructions always come first"))
        #expect(system.hasSuffix(UserInstructions.closeTag) && system.contains("Never offer a call."),
                "written instructions come last, after every rule about the learned style")
        // No style and no instructions: the prompt is as before.
        let plain = DraftInput(fromName: "Wren Hollis", fromAddr: S.wren, subject: "Seed swap", text: "Is Friday still on?")
        _ = try await drafts.suggestReply(to: plain)
        let second = await fake.log.all[1]
        #expect(!(second.messages.first?.text.contains("How the reader writes") ?? true) && !UserInstructions.isApplied(in: second.system))
    }

    @Test func resetForgetsTheCardAndItsSamplesWithUndoForTheCard() async throws {
        let store = try CounterphaseStore.inMemory()
        let learner = ReplyStyleLearner(store: store)
        for n in 1...5 { try learner.capture(S.reply(n), now: S.now) }
        try await learner.distil(StyleDistilEngine(model: try S.model(StyleFake { _ in S.card }), database: nil), now: S.now)
        let batch = try #require(try learner.reset(language: "en", now: S.now + 5))
        #expect(try StyleStore(store.db).card("en") == nil && StyleStore(store.db).samples(language: "en").isEmpty)
        try KnowledgeStore(store.db).undo(batch: batch, now: S.now + 6)
        #expect(try StyleStore(store.db).card("en")?.learned.hasPrefix("Short and warm.") == true)
    }
}

@Suite struct ReplyStyleMigrationTests {
    @Test func theMigrationAddsTheSampleTableAndStyleNeverMovesTheSortingRevision() throws {
        let db = try CounterphaseSchema.open()
        let columns = try db.read { try Row.fetchAll($0, sql: "PRAGMA table_info(style_sample)").map { $0["name"] as String } }
        #expect(Set(columns) == ["id", "kind", "ref", "account", "language", "contact", "domain", "proposed", "text", "ts", "created", "state"])
        let applied = try db.read { try String.fetchAll($0, sql: "SELECT identifier FROM grdb_migrations") }
        #expect(applied.contains("reply-style-1"))
        let knowledge = KnowledgeStore(db)
        try StyleStore(db).saveCard(StyleBody(language: "en", learned: "Short."), origin: .behaviour, action: "learn", now: 10)
        #expect(try knowledge.revision() == 0, "a style card does not re-index mail")
        try knowledge.save([KnowledgeRecord(id: "i-1", kind: .interest, says: "Rowan Vale", created: 11,
                                            interest: InterestBody(name: "Rowan Vale", category: .writer))], now: 11)
        #expect(try knowledge.revision() == 2)
        #expect(try knowledge.record("style:en")?.style?.learned == "Short.", "the card round-trips through the record body")
    }
}
