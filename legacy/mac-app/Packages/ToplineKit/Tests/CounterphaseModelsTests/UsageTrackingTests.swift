// Settings → Usage (2 December 2026): every model call path writes exactly one usage row, the report adds them up by
// period, model and purpose, and costs follow the price table. Fake providers and made-up models only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseModels

// MARK: Fakes

private actor Calls {
    var count = 0
    func add() { count += 1 }
}

/// Answers every request with `text`, reporting `usage`, and counts the calls.
private struct CountingProvider: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities: ProviderCapabilities
    let calls = Calls()
    let text: String
    let usage: TokenUsage
    let model: String

    init(local: Bool = true, text: String, usage: TokenUsage = TokenUsage(inputTokens: 400, outputTokens: 40), model: String = "") {
        capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: local)
        self.text = text; self.usage = usage; self.model = model
    }

    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        await calls.add()
        return ModelResponse(text: text, stopReason: .endTurn, usage: usage, model: model)
    }

    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }

    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

private let summaryJSON = #"{"who":"a friend","sender_type":"person","gist":"Dinner on Saturday.","topic":"","ask":"reply","ask_text":"Answer","content_location":"in_mail","link_index":-1,"deadline":"","relevance":"family","topics":["dinner"],"commercial":false}"#

private func database() throws -> DatabaseQueue {
    let db = try CounterphaseSchema.open()
    try db.write { db in
        for id in 1...5 { try db.execute(sql: "INSERT INTO message(id, mid, account, ts) VALUES (?, ?, 'test', 0)", arguments: [id, "m\(id)"]) }
    }
    return db
}

private func local(_ p: CountingProvider) throws -> ConfiguredModel {
    try ConfiguredModel(route: .llamaCpp(model: "local-test", port: 18085), provider: p, consent: nil)
}

private func rows(_ db: DatabaseQueue) throws -> [UsageRow] { try UsageLedger(db).rows() }

// MARK: Every path records once

@Suite struct UsageRecordingTests {
    @Test func summariesRecordOneRowPerCall() async throws {
        let db = try database(), p = CountingProvider(text: summaryJSON)
        let engine = CounterphaseModels.SummaryEngine(model: try local(p), database: db)
        _ = try await engine.summarise(SummaryInput(messageID: 1, fromName: "Sam", fromAddr: "sam@example.test", subject: "Dinner",
                                                    ts: 1_796_117_400, text: "Dinner on Saturday?"), priority: .opened)
        let calls = await p.calls.count
        #expect(calls >= 1)
        #expect(try rows(db).map(\.purpose) == Array(repeating: "summary", count: calls))
    }

    @Test func repliesAndWriteItOutAreApart() async throws {
        let db = try database(), p = CountingProvider(text: #"{"reply": "Saturday works."}"#)
        let engine = DraftEngine(model: try local(p), database: db)
        _ = try await engine.suggestReply(to: DraftInput(fromName: "Sam", fromAddr: "sam@example.test", subject: "Dinner", text: "Free?"))
        _ = try await engine.suggestReply(to: DraftInput(fromName: "Sam", fromAddr: "sam@example.test", subject: "Dinner", text: "Free?",
                                                         gist: "yes saturday"))
        #expect(await p.calls.count == 2)
        #expect(try rows(db).map(\.purpose) == ["draft", "write_out"])
    }

    @Test func deepSummariesRecordEveryCall() async throws {
        let db = try database()
        let p = CountingProvider(text: #"{"topics":["Gardens"],"keywords":[],"executive_summary":"Balcony gardens save water.","key_points":["Drip lines."],"sections":[]}"#)
        let engine = DeepSummaryEngine(model: try local(p), database: db)
        _ = try? await engine.summarise(DeepSummaryInput(item: "issue-1@example.org", title: "Gardens", author: "A Writer", ts: 1_799_000_000,
                                                         text: "Balcony gardens save water with drip lines."))
        let calls = await p.calls.count
        #expect(calls >= 1)
        #expect(try rows(db).map(\.purpose) == Array(repeating: "deep_summary", count: calls))
    }

    @Test func tasksAndTrackerNamesRecordOnce() async throws {
        let db = try database()
        let tasks = CountingProvider(text: #"{"title":"Book the service","due":"","note":""}"#)
        _ = await TaskProposalEngine(model: try local(tasks), database: db).propose(
            TaskSourceItem(kind: "mail", title: "Service", from: "Heating Co", date: Date(timeIntervalSince1970: 1_796_000_000), text: "Book a slot."),
            today: TaskDay(year: 2026, month: 12, day: 2)!)
        let names = CountingProvider(text: "Blue kettle")
        _ = await TrackerNameEngine(model: try local(names), database: db).propose(
            TrackerMail(id: 1, fromName: "Shop", fromAddr: "orders@shop.example", subject: "Your blue kettle is on its way", snippet: nil, ts: 0))
        let (t, n) = (await tasks.calls.count, await names.calls.count)
        #expect(t == 1 && n == 1)
        #expect(try rows(db).map(\.purpose) == ["task", "tracker"])
    }

    @Test func classifiersRecordOnceAsSortingOrTracking() async throws {
        let db = try database(), ledger = UsageLedger(db)
        let p = CountingProvider(text: #"{"needs":"reply"}"#, usage: TokenUsage(inputTokens: 120, outputTokens: 8), model: "local-test")
        let classifier = MeteredClassifier.wrap(try LLMClassifier(provider: p, model: "local-test"), ledger: ledger)
        // Wrapping twice must not count twice.
        let twice = MeteredClassifier.wrap(classifier, ledger: ledger)
        let input = ClassifierInput(id: 1, from: "sam@example.test", subject: "Dinner", text: "Free on Saturday?")
        _ = try await twice.classify(input, .v1)
        _ = try await twice.classify(Trackers.refereeInput(TrackerMail(id: 2, fromName: "Shop", fromAddr: nil, subject: "Shipped",
                                                                         snippet: "On its way", ts: 0)), Trackers.refereeQuestions)
        #expect(await p.calls.count == 2)
        let r = try rows(db)
        #expect(r.map(\.purpose) == ["triage", "tracker"])
        #expect(r.allSatisfy { $0.isLocal && $0.costMicros == 0 && $0.inputTokens == 120 && !$0.estimated })
    }

    @Test func theRulesClassifierIsNotAModel() {
        let rules: any Classifier = RulesClassifier()
        #expect(MeteredClassifier.wrap(rules, ledger: UsageLedger(try! CounterphaseSchema.open())) is RulesClassifier)
    }

    @Test func localModelsWithoutCountsAreEstimated() async throws {
        let db = try database()
        let p = CountingProvider(text: #"{"reply": "Saturday works for me."}"#, usage: TokenUsage())
        _ = try await DraftEngine(model: try local(p), database: db)
            .suggestReply(to: DraftInput(fromName: "Sam", fromAddr: "sam@example.test", subject: "Dinner", text: "Free?"))
        let r = try #require(try rows(db).first)
        #expect(r.estimated && r.inputTokens > 0 && r.outputTokens > 0 && r.isLocal && r.costMicros == 0)
    }

    @Test func aFailedCallWritesNothing() async throws {
        struct Failing: ModelProvider {
            let id: ProviderID = "fake"; let displayName = "Fake"
            let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
            func complete(_ request: ModelRequest) async throws -> ModelResponse { throw ModelError.unsupported("offline") }
            func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> { AsyncThrowingStream { $0.finish() } }
            func embed(_ texts: [String]) async throws -> [[Float]] { [] }
        }
        let db = try database()
        let model = try ConfiguredModel(route: .llamaCpp(model: "local-test"), provider: Failing(), consent: nil)
        _ = try? await DraftEngine(model: model, database: db).suggestReply(to: DraftInput(fromName: "S", fromAddr: "s@example.test", subject: "S", text: "T"))
        #expect(try rows(db).isEmpty)
    }
}

// MARK: Cost

@Suite struct UsageCostTests {
    @Test func publishedPricesPerMillionTokens() throws {
        let book = PriceBook.bundled
        // claude-haiku-5-5: $0.10 in, $0.50 out, $0.01 cache read, $0.125 cache write, per million.
        let tokens = UsageTokens(input: 1_000_000, output: 100_000, cached: 200_000, cacheWrite: 100_000)
        // 700k × 0.10 + 200k × 0.01 + 100k × 0.125 + 100k × 0.50 = 70,000 + 2,000 + 12,500 + 50,000 micros.
        #expect(book.micros(tokens, model: "claude-haiku-5-5", isLocal: false) == 134_500)
        // Dated ids and router prefixes find their family.
        #expect(book.price(for: "claude-haiku-5-5-20261101") == book.price(for: "claude-haiku-5-5"))
        #expect(book.price(for: "anthropic/claude-haiku-5-5") == book.price(for: "claude-haiku-5-5"))
        #expect(book.micros(tokens, model: "made-up-model", isLocal: false) == nil)
        #expect(book.micros(tokens, model: "made-up-model", isLocal: true) == 0)
        let own = book.with(overrides: ["made-up-model": TokenPrice(input: 1, output: 2)])
        #expect(own.micros(UsageTokens(input: 1_000, output: 500), model: "made-up-model", isLocal: false) == 2_000)
    }

    @Test func providerFiguresWinAndLocalIsFree() throws {
        let ledger = UsageLedger(try CounterphaseSchema.open())
        let tokens = UsageTokens(input: 1_000, output: 100)
        #expect(ledger.row(for: UsageCall(provider: "xai", model: "grok-4.7", purpose: .research, tokens: tokens, isLocal: false,
                                          reportedCostMicros: 9_999)).costMicros == 9_999)
        #expect(ledger.row(for: UsageCall(provider: "gliner", model: "gliner-test", purpose: .triage, tokens: tokens, isLocal: true)).costMicros == 0)
        #expect(ledger.row(for: UsageCall(provider: "openAI", model: "gpt-6-luna", purpose: .summary, tokens: tokens, isLocal: false)).costMicros == 150)
    }

    @Test func currencyAndNumbersRead() {
        #expect(UsageCurrency.usd.format(micros: 4_820_000) == "$4.82")
        #expect(UsageCurrency.usd.format(micros: 10) == "<$0.01")
        #expect(UsageCurrency.usd.format(micros: 0) == "$0.00")
        #expect(UsageNumbers.compact(950) == "950" && UsageNumbers.compact(9_500) == "9.5k" && UsageNumbers.compact(2_100_000) == "2.1M")
        #expect(UsageMaths.percentages(["a": 1, "b": 1, "c": 1]).values.reduce(0, +) == 100)
    }
}

// MARK: Aggregation

@Suite struct UsageReportTests {
    static var utc: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }
    /// 2 December 2026, 15:00 UTC.
    static let now = Date(timeIntervalSince1970: 1_796_223_600)

    /// Rows today, three days ago, twenty days ago and a hundred days ago.
    static func seeded() throws -> DatabaseQueue {
        let db = try CounterphaseSchema.open()
        func record(_ daysAgo: Double, _ call: UsageCall) {
            let at = now.addingTimeInterval(-daysAgo * 86_400)
            UsageLedger(db, now: { at }).record(call)
        }
        let cloud = UsageTokens(input: 1_000_000, output: 100_000)
        record(0, UsageCall(provider: "openAI", model: "gpt-6-luna", purpose: .summary, tokens: cloud, isLocal: false))
        record(0, UsageCall(provider: "openAICompatible", model: "local-test", purpose: .triage, tokens: UsageTokens(input: 500, output: 10), isLocal: true))
        record(3, UsageCall(provider: "openAI", model: "gpt-6-luna", purpose: .reply, tokens: cloud, isLocal: false))
        record(20, UsageCall(provider: "anthropic", model: "claude-haiku-5-5", purpose: .tracker, tokens: cloud, isLocal: false))
        record(20, UsageCall(provider: "openRouter", model: "someone/model-x", purpose: .research, tokens: cloud, isLocal: false))
        record(100, UsageCall(provider: "openAI", model: "gpt-6-luna", purpose: .task, tokens: cloud, isLocal: false))
        return db
    }

    func load(_ range: UsageRange, _ db: DatabaseQueue) throws -> UsageReport {
        try UsageReport.load(db, range: range, now: Self.now, calendar: Self.utc)
    }

    @Test func periodsCountTheRightCalls() throws {
        let db = try Self.seeded()
        #expect(try load(.today, db).totals.calls == 2)
        #expect(try load(.week, db).totals.calls == 3)
        #expect(try load(.month, db).totals.calls == 5)
        let all = try load(.all, db)
        #expect(all.totals.calls == 6 && all.allTimeCalls == 6)
        #expect(all.totals.localCalls == 1 && all.totals.unpricedCalls == 1)
        #expect(all.days.count == 30 && all.days.last?.calls == 2)
    }

    @Test func linesPerModelWithCost() throws {
        let r = try load(.all, try Self.seeded())
        let luna = try #require(r.lines.first { $0.model == "gpt-6-luna" })
        // gpt-6-luna: $0.10 in, $0.50 out per million → 100,000 + 50,000 micros a call, three calls.
        #expect(luna.calls == 3 && luna.micros == 450_000 && luna.providerTitle == "OpenAI")
        let local = try #require(r.lines.first { $0.isLocal })
        #expect(local.micros == 0 && local.providerTitle == "Local server" && local.tokens.input == 500)
        let unknown = try #require(r.lines.first { $0.model == "someone/model-x" })
        #expect(unknown.priceUnknown)
        // Largest cost first.
        #expect(r.lines.first?.model == "gpt-6-luna")
        #expect(r.totals.micros == 450_000 + 150_000)
    }

    @Test func sharesPerPurposeUsePlainNames() throws {
        let r = try load(.week, try Self.seeded())
        #expect(r.shareBasis == .cost)
        #expect(Set(r.purposes.map(\.purpose)) == [.summary, .triage, .reply])
        #expect(r.purposes.map(\.percent).reduce(0, +) == 100)
        #expect(r.purposeSentence.hasPrefix("Replies 50% · Summaries 50%") || r.purposeSentence.hasPrefix("Summaries 50% · Replies 50%"))
        #expect(UsagePurpose.allCases.map(\.title) == ["Summaries", "Deep summaries", "Sorting", "Replies", "Write it out", "Research",
                                                       "Tasks", "Trackers", "Favourites brief", "Brief overview", "Other"])
        #expect(UsagePurpose(stored: "something-new") == .other)
    }

    @Test func resetEmptiesTheTable() throws {
        let db = try Self.seeded()
        #expect(try UsageLedger(db).reset() == 6)
        #expect(try load(.all, db).isEmpty)
    }
}
