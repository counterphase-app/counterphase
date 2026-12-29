// R4 deep summary engine: one article through the configured summary route (local server, Apple on-device, or a
// hosted model the user consented to: `ConfiguredModel` cannot exist otherwise). Short articles go in one request;
// long ones are read part by part (map) and the overview is written from the notes (reduce), so small local context
// windows work. Every text field passes the fact check sentence by sentence. Cached per (item, version, model).

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

public struct DeepSummaryProgress: Sendable, Hashable {
    /// Requests finished and planned.
    public var done: Int
    public var total: Int
    public var label: String

    public var fraction: Double { total == 0 ? 0 : Double(done) / Double(total) }

    public init(done: Int, total: Int, label: String) { self.done = done; self.total = total; self.label = label }
}

public struct DeepSummaryResult: Sendable, Hashable {
    public var summary: DeepSummary
    /// The model that wrote it.
    public var model: String
    public var cached: Bool
    /// One plain line about the text it was made from ("Only the link was available."), or nil.
    public var note: String?

    public init(summary: DeepSummary, model: String, cached: Bool, note: String? = nil) {
        self.summary = summary; self.model = model; self.cached = cached; self.note = note
    }
}

public struct DeepSummaryEngine: Sendable {
    public let model: ConfiguredModel
    let store: DeepSummaryStore
    let ledger: UsageLedger
    let factCheck: any FactChecking
    let timeZone: TimeZone
    let now: @Sendable () -> Date
    /// Characters of article text per request.
    public let budget: Int
    /// Your own guidance for how summaries are written (Settings → Knowledge → Summaries); nil or empty for the default.
    public let guidance: String?

    public init(model: ConfiguredModel, database: any DatabaseWriter, factCheck: any FactChecking = CoreFactCheck(),
                budget: Int? = nil, pricing: PriceBook = .bundled, timeZone: TimeZone = .current, guidance: String? = nil,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.store = DeepSummaryStore(database)
        self.ledger = UsageLedger(database, pricing: pricing, now: now)
        self.factCheck = factCheck
        self.budget = budget ?? DeepSummaryChunker.budget(for: model.route)
        self.timeZone = timeZone
        self.guidance = guidance
        self.now = now
    }

    public var cacheKey: String { model.route.model }

    /// The prompt revision the cache is keyed by: "deep-v1", or "deep-v1+u…" with your own guidance.
    public var version: String { DeepSummaryPrompt.version(guidance: guidance) }

    /// The cached summary of this model, else another model's.
    public func cached(_ item: String) throws -> DeepSummaryResult? {
        try store.best(item: item, model: cacheKey, version: version).map { DeepSummaryResult(summary: $0.summary, model: $0.model, cached: true) }
    }

    /// The deep summary of `input`: this model's cached row unless `force`, else made now. Nil when there is no text.
    public func summarise(_ input: DeepSummaryInput, force: Bool = false,
                          progress: @escaping @Sendable (DeepSummaryProgress) -> Void = { _ in }) async throws -> DeepSummaryResult? {
        let version = DeepSummaryPrompt.version(guidance: guidance, variant: input.variant)
        if !force, let row = try store.row(item: input.item, model: cacheKey, version: version) {
            return DeepSummaryResult(summary: row.summary, model: row.model, cached: true, note: input.note)
        }
        let text = input.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let clock = ContinuousClock(), start = clock.now
        let (summary, name) = try await make(input, text: text, progress: progress)
        try store.save(summary, item: input.item, model: cacheKey, ms: Elapsed.ms(clock.now - start), now: Int(now().timeIntervalSince1970),
                       version: version)
        return DeepSummaryResult(summary: summary, model: name, cached: false, note: input.note)
    }

    // MARK: Requests

    var maxTokens: Int { model.route.isLocal ? 1400 : 4000 }

    func request(system: String, user: String, schema: String) -> ModelRequest {
        ModelRequest(tier: .fast, model: model.route.model, system: system, messages: [ChatMessage(.user, user)], maxTokens: maxTokens,
                     format: .jsonSchema(Data(schema.utf8)))
    }

    /// One call; nil on a refusal.
    private func ask(_ request: ModelRequest) async throws -> (String, String)? {
        let response: ModelResponse
        do { response = try await model.complete(request, purpose: .deepSummary, ledger: ledger) }
        catch ModelError.refused { return nil }
        if response.stopReason == .refusal { return nil }
        return (response.text, response.model.isEmpty ? model.route.model : response.model)
    }

    func plan(_ text: String) -> [DeepSummaryChunker.Chunk] {
        text.count <= budget ? [DeepSummaryChunker.Chunk(text: text, headings: [])] : DeepSummaryChunker.chunks(text, maxChars: budget)
    }

    private func make(_ input: DeepSummaryInput, text: String,
                      progress: @escaping @Sendable (DeepSummaryProgress) -> Void) async throws -> (DeepSummary, String) {
        let parts = plan(text)
        var name = model.route.model
        var summary: DeepSummary
        if parts.count == 1 {
            progress(DeepSummaryProgress(done: 0, total: 1, label: "Reading"))
            let fence = UntrustedFence(name: "ARTICLE")
            guard let (raw, m) = try await ask(request(system: DeepSummaryPrompt.fullSystem(guidance, fence: fence),
                                                       user: DeepSummaryPrompt.full(input, text: text, timeZone: timeZone, fence: fence),
                                                       schema: DeepSummaryPrompt.fullSchemaJSON)) else { return (.refusal, name) }
            name = m
            summary = try DeepSummaryOutput.full(raw)
            progress(DeepSummaryProgress(done: 1, total: 1, label: "Checking"))
        } else {
            let total = parts.count + 1
            var notes: [DeepChunkNotes] = []
            for (n, part) in parts.enumerated() {
                try Task.checkCancellation()
                progress(DeepSummaryProgress(done: n, total: total, label: "Reading part \(n + 1) of \(parts.count)"))
                let fence = UntrustedFence(name: "ARTICLE")
                let r = request(system: DeepSummaryPrompt.chunkSystem(part: n + 1, of: parts.count, guidance: guidance, fence: fence),
                                user: DeepSummaryPrompt.chunk(input, text: part.text, timeZone: timeZone, fence: fence),
                                schema: DeepSummaryPrompt.chunkSchemaJSON)
                // A part the model declines or garbles is skipped; the rest still make a summary.
                guard let (raw, m) = try await ask(r), let note = try? DeepSummaryOutput.chunk(raw) else { continue }
                name = m
                notes.append(note)
            }
            guard !notes.isEmpty else { return (.refusal, name) }
            try Task.checkCancellation()
            progress(DeepSummaryProgress(done: parts.count, total: total, label: "Writing the overview"))
            let fence = UntrustedFence(name: "ARTICLE NOTES")
            let user = DeepSummaryPrompt.overview(input, notes: notes, budget: budget, timeZone: timeZone, fence: fence)
            guard let (raw, m) = try await ask(request(system: DeepSummaryPrompt.overviewSystem(guidance, fence: fence), user: user,
                                                       schema: DeepSummaryPrompt.overviewSchemaJSON)) else { return (.refusal, name) }
            name = m
            let o = try DeepSummaryOutput.overview(raw)
            summary = DeepSummary(topics: o.topics.isEmpty ? Array(Set(notes.flatMap(\.topics))).sorted().prefix(DeepSummaryLimits.topics).map { $0 } : o.topics,
                                  keywords: o.keywords, executive: o.executive, keyPoints: o.keyPoints,
                                  sections: Array(notes.flatMap(\.sections).prefix(DeepSummaryLimits.sections)), chunks: parts.count)
            progress(DeepSummaryProgress(done: total, total: total, label: "Checking"))
        }
        return (verified(summary, input: input), name)
    }

    /// Keeps only sentences whose details (names, numbers, dates, amounts) the article contains.
    func verified(_ s: DeepSummary, input: DeepSummaryInput) -> DeepSummary {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let source = FactSource(texts: [SignInCodes.redact(input.title), input.author, input.publication,
                                        SummaryPrompt.dateLine(input.ts, timeZone: timeZone), SignInCodes.redact(input.text)],
                                year: cal.component(.year, from: Date(timeIntervalSince1970: TimeInterval(input.ts))))
        var out = s, dropped = 0
        func keep(_ text: String) -> String {
            let (kept, bad) = factCheck.keepVerified(text, in: source, allowed: [])
            dropped += bad.count
            return kept.trimmingCharacters(in: .whitespaces)
        }
        out.executive = keep(s.executive)
        out.keyPoints = s.keyPoints.map(keep).filter { !$0.isEmpty }
        out.sections = s.sections.compactMap { sec in
            let text = keep(sec.summary)
            return text.isEmpty ? nil : DeepSummary.Section(heading: sec.heading, summary: text)
        }
        out.keywords = s.keywords.filter { factCheck.unverified($0, in: source, allowed: []).isEmpty }
        out.dropped = dropped
        return out
    }
}
