// The `usage` table: one row per model call, read by Settings → Usage. A row holds when, which provider and model,
// what the call was for, token counts and an estimated cost. It never holds prompt or response text, a subject or
// an address. Writing a row is one small insert handed to the database's writer queue; the caller never waits for it.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import ToplineCore

/// What a model call was for. Raw values are what the table stores, so the older ones keep their spelling.
public enum UsagePurpose: String, Sendable, Codable, CaseIterable, Identifiable {
    case summary
    /// The deep summary of an article or newsletter (one row per model call, map and reduce alike).
    case deepSummary = "deep_summary"
    /// Sorting mail: the classifier that answers who wrote it, what it needs and what kind it is.
    case triage
    /// A reply written from a few words. Stored as "draft", as it always was.
    case reply = "draft"
    /// "Write it out": a spoken or typed gist turned into a full message.
    case writeOut = "write_out"
    /// Grok research for Out there.
    case research
    /// A to-do proposed for Todoist or Things (TaskProposalEngine).
    case task
    /// Tracking cards: the referee that decides whether a delivery moved, and the item name (TrackerNameEngine).
    case tracker
    /// The Brief's From your favourites: one call per person with new items (FavouriteBriefEngine).
    case favouritesBrief = "favourites_brief"
    /// The Brief's overview: the PA's two or three sentences under Ask (BriefOverviewEngine).
    case briefOverview = "brief_overview"
    case other

    public var id: String { rawValue }

    /// A stored purpose; anything this build does not know counts as other.
    public init(stored: String) { self = UsagePurpose(rawValue: stored) ?? .other }

    /// How the pane names it.
    public var title: String {
        switch self {
        case .summary: "Summaries"
        case .deepSummary: "Deep summaries"
        case .triage: "Sorting"
        case .reply: "Replies"
        case .writeOut: "Write it out"
        case .research: "Research"
        case .task: "Tasks"
        case .tracker: "Trackers"
        case .favouritesBrief: "Favourites brief"
        case .briefOverview: "Brief overview"
        case .other: "Other"
        }
    }
}

/// One row of `usage`. Cost is in millionths of a US dollar; nil when the model's price is unknown.
public struct UsageRow: Sendable, Hashable {
    public var ts: Int
    public var provider: String
    public var model: String
    public var purpose: String
    /// Every input token billed, cached or not.
    public var inputTokens: Int
    public var outputTokens: Int
    public var costMicros: Int?
    /// Cache reads, part of `inputTokens`.
    public var cachedTokens: Int
    /// Cache writes, part of `inputTokens`.
    public var cacheWriteTokens: Int
    /// The call never left this Mac.
    public var isLocal: Bool
    /// The model reported no counts, so they were worked out from the length of the text.
    public var estimated: Bool

    public init(ts: Int, provider: String, model: String, purpose: String, inputTokens: Int, outputTokens: Int,
                costMicros: Int?, cachedTokens: Int = 0, cacheWriteTokens: Int = 0, isLocal: Bool = false, estimated: Bool = false) {
        self.ts = ts; self.provider = provider; self.model = model; self.purpose = purpose
        self.inputTokens = inputTokens; self.outputTokens = outputTokens; self.costMicros = costMicros
        self.cachedTokens = cachedTokens; self.cacheWriteTokens = cacheWriteTokens; self.isLocal = isLocal; self.estimated = estimated
    }

    public var tokens: UsageTokens {
        UsageTokens(input: inputTokens, output: outputTokens, cached: cachedTokens, cacheWrite: cacheWriteTokens)
    }
}

/// One call to record, from any path: counts only.
public struct UsageCall: Sendable, Hashable {
    /// The stored provider name: a route kind ("anthropic"), a decision API ("openAIDecisions"), "gliner", "xai".
    public var provider: String
    public var model: String
    public var purpose: UsagePurpose
    public var tokens: UsageTokens
    public var isLocal: Bool
    public var estimated: Bool
    /// What the provider itself said the call cost, in millionths of a US dollar. Wins over the price table.
    public var reportedCostMicros: Int?

    public init(provider: String, model: String, purpose: UsagePurpose, tokens: UsageTokens, isLocal: Bool,
                estimated: Bool = false, reportedCostMicros: Int? = nil) {
        self.provider = provider; self.model = model; self.purpose = purpose; self.tokens = tokens
        self.isLocal = isLocal; self.estimated = estimated; self.reportedCostMicros = reportedCostMicros
    }
}

/// Token counts worked out from text length, for models that report none (Apple's on-device model, GLiNER, some
/// local servers). About four characters to a token is the usual rule of thumb for English; rows made this way are
/// flagged `estimated` and the pane says so.
public enum UsageEstimate {
    public static let charactersPerToken = 4

    public static func tokens(forCharacters count: Int) -> Int {
        count <= 0 ? 0 : (count + charactersPerToken - 1) / charactersPerToken
    }

    public static func tokens(for text: String) -> Int { tokens(forCharacters: text.count) }

    /// The characters a request sends: instructions and messages.
    public static func characters(in request: ModelRequest) -> Int {
        (request.system?.count ?? 0) + request.messages.reduce(0) { $0 + $1.text.count }
    }
}

public struct UsageLedger: Sendable {
    let db: any DatabaseWriter
    public let pricing: PriceBook
    let now: @Sendable () -> Date

    public init(_ db: any DatabaseWriter, pricing: PriceBook = .bundled, now: @escaping @Sendable () -> Date = { Date() }) {
        self.db = db
        self.pricing = pricing
        self.now = now
    }

    /// The row a call becomes: priced by the provider's own figure, else the table; free on this Mac; nil when unknown.
    public func row(for call: UsageCall) -> UsageRow {
        let cost = call.isLocal ? 0 : call.reportedCostMicros ?? pricing.micros(call.tokens, model: call.model, isLocal: false)
        return UsageRow(ts: Int(now().timeIntervalSince1970), provider: call.provider, model: call.model, purpose: call.purpose.rawValue,
                        inputTokens: call.tokens.input, outputTokens: call.tokens.output, costMicros: cost,
                        cachedTokens: min(call.tokens.cached, call.tokens.input),
                        cacheWriteTokens: min(call.tokens.cacheWrite, call.tokens.input),
                        isLocal: call.isLocal, estimated: call.estimated)
    }

    /// Records one call. Returns at once: the insert runs on the database's writer queue, in the order calls were
    /// recorded, and a failed insert is dropped rather than failing the model call it describes.
    public func record(_ call: UsageCall) {
        let row = row(for: call)
        db.asyncWriteWithoutTransaction { db in try? Self.insert(row, db) }
    }

    /// Records one generative answer. A model that reported no tokens (Apple's on-device model, some local servers)
    /// gets counts estimated from the length of the request and the answer.
    func record(route: ModelRoute, request: ModelRequest, response: ModelResponse, purpose: UsagePurpose) {
        let u = response.usage
        var tokens = UsageTokens(input: u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens, output: u.outputTokens,
                                 cached: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens)
        var estimated = false
        if tokens.isEmpty {
            tokens = UsageTokens(input: UsageEstimate.tokens(forCharacters: UsageEstimate.characters(in: request)),
                                 output: UsageEstimate.tokens(for: response.text))
            estimated = !tokens.isEmpty
        }
        record(UsageCall(provider: route.kind.rawValue, model: response.model.isEmpty ? route.model : response.model,
                         purpose: purpose, tokens: tokens, isLocal: route.isLocal, estimated: estimated))
    }

    static func insert(_ row: UsageRow, _ db: Database) throws {
        try db.execute(sql: """
            INSERT INTO usage(ts, provider, model, purpose, input_tokens, output_tokens, cost_micros, cached_tokens,
                              cache_write_tokens, local, estimated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, arguments: [row.ts, row.provider, row.model, row.purpose, row.inputTokens, row.outputTokens, row.costMicros,
                             row.cachedTokens, row.cacheWriteTokens, row.isLocal, row.estimated])
    }

    static func row(_ r: Row) -> UsageRow {
        UsageRow(ts: r["ts"], provider: r["provider"], model: r["model"], purpose: r["purpose"],
                 inputTokens: r["input_tokens"], outputTokens: r["output_tokens"], costMicros: r["cost_micros"],
                 cachedTokens: r["cached_tokens"], cacheWriteTokens: r["cache_write_tokens"], isLocal: r["local"],
                 estimated: r["estimated"])
    }

    /// Waits for every insert recorded so far. Readers call it so a call that just finished is counted.
    public func flush() throws { try db.writeWithoutTransaction { _ in } }

    public func rows() throws -> [UsageRow] {
        try flush()
        return try db.read { db in try Row.fetchAll(db, sql: "SELECT * FROM usage ORDER BY id").map(Self.row) }
    }

    /// Copies rows written to another database (the scratch database Out there summarises in) into this one, as they
    /// were recorded.
    public func append(_ rows: [UsageRow]) throws {
        guard !rows.isEmpty else { return }
        try db.write { db in for row in rows { try Self.insert(row, db) } }
    }

    /// "Reset usage history": every row goes. Returns how many did.
    @discardableResult
    public func reset() throws -> Int {
        try db.write { db in
            try db.execute(sql: "DELETE FROM usage")
            return db.changesCount
        }
    }
}

extension ConfiguredModel {
    /// One call, its usage recorded whatever the answer (a refusal or unreadable answer is still billed). A call that
    /// throws reported no tokens and writes no row. With backups, the row names the model that answered: a backup's
    /// provider, or this Mac (free).
    func complete(_ request: ModelRequest, purpose: UsagePurpose, ledger: UsageLedger?) async throws -> ModelResponse {
        let (response, answering) = try await AnsweringRoute.capture { try await provider.complete(request) }
        ledger?.record(route: answering ?? route, request: request, response: response, purpose: purpose)
        return response
    }
}
