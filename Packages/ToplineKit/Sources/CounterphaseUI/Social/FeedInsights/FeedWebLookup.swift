// "More context" on a trending topic and "Search the web" after an Ask answer: one Grok research request (xAI's
// Responses API with x_search and web_search), only on a click, through the same rules as Settings → Feeds → Grok
// research: the reader's xAI key and their OK naming xAI, the daily run budget (a lookup counts as a run) and xAI's
// Retry-After. Nothing is stored in the feed: the note is shown under the topic or answer and kept for the session.
// What Grok returns is third-party text: shown, never sent to another model.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

public struct FeedWebLink: Sendable, Hashable, Identifiable {
    public var title: String
    public var url: URL
    public var id: String { url.absoluteString }
    public init(title: String, url: URL) { self.title = title; self.url = url }
}

/// A short background note with links.
public struct FeedWebNote: Sendable, Hashable {
    public var summary: String
    public var points: [String]
    public var links: [FeedWebLink]
    public init(summary: String, points: [String] = [], links: [FeedWebLink] = []) { self.summary = summary; self.points = points; self.links = links }

    public init(_ r: GrokResearchResult) {
        summary = r.summary
        points = Array(r.keyPoints.prefix(3))
        var links: [FeedWebLink] = r.sources.prefix(4).map { FeedWebLink(title: $0.host(percentEncoded: false)?.replacingOccurrences(of: "www.", with: "") ?? $0.absoluteString, url: $0) }
        for p in r.posts.prefix(3) where !links.contains(where: { $0.url == p.url }) {
            links.append(FeedWebLink(title: (p.handle.isEmpty ? "" : "@\(p.handle): ") + p.gist, url: p.url))
        }
        self.links = links
    }
}

public enum FeedWebResult: Sendable, Hashable {
    case note(FeedWebNote)
    /// Web search is not set up (no xAI key or no OK): the words say where to turn it on.
    case unavailable(String)
    case failed(String)
}

/// Why a one-off request to xAI did not produce an answer.
enum GrokCallFailure: Error, Sendable {
    /// No key or no OK.
    case unavailable
    case failed(String)
    case http(status: Int, message: String)
}

extension GrokResearchRunner {
    public static let lookupUnavailable = "Web search uses Grok research. Add your xAI key and allow it in Settings → Feeds & Podcasts."
    /// x_search looks back a week for background, not two days.
    static let lookupHours = 7 * 24

    /// One lookup now, outside the topic list.
    public func lookup(_ query: String, now: Date) async -> FeedWebResult {
        let q = String(query.split(whereSeparator: \.isNewline).joined(separator: " ").prefix(GrokLimits.maxQueryLength))
        let topic = GrokTopicSpec(query: q, web: true, cadence: .manual, maxResults: 3)
        switch await call(topic, lookbackHours: Self.lookupHours, purpose: .topic, maxPosts: 3, budget: true, now: now) {
        case .success(let r): return r.summary.isEmpty ? .failed("xAI's answer could not be read.") : .note(FeedWebNote(r))
        case .failure(.unavailable): return .unavailable(Self.lookupUnavailable)
        case .failure(.failed(let why)), .failure(.http(_, let why)): return .failed(why)
        }
    }

    /// One request outside the topic list. Ask's lookups gate on the daily runs and Retry-After. Favourite people
    /// refreshes use their own schedule and count only the batches sent to xAI.
    func call(_ topic: GrokTopicSpec, lookbackHours: Int, purpose: GrokResearchAPI.Purpose, maxPosts: Int, budget: Bool,
              now: Date) async -> Result<GrokResearchResult, GrokCallFailure> {
        switch await request(topic, lookbackHours: lookbackHours, purpose: purpose, maxPosts: maxPosts, budget: budget, now: now) {
        case .failure(let f): return .failure(f)
        case .success(let data):
            do {
                return .success(try GrokResearchParser.parse(data, maxPosts: maxPosts))
            } catch GrokResearchError.failed(let why) {
                return .failure(.failed("xAI could not finish: \(why)"))
            } catch {
                return .failure(.failed("xAI's answer could not be read."))
            }
        }
    }

    /// Sends one request and returns xAI's answer (usage already recorded), for the caller's parser.
    func request(_ topic: GrokTopicSpec, lookbackHours: Int, purpose: GrokResearchAPI.Purpose, maxPosts: Int, budget: Bool,
                 leaveOutReplies: Bool = false, personSince: [String: Date] = [:], now: Date) async -> Result<Data, GrokCallFailure> {
        let e = effective()
        if budget {
            let keyPresent = hasKey()
            let blocked: GrokRunOutcome? = GrokStateBox.update(store) { s in
                if let why = Self.gate(topic, effective: e, state: s, hasKey: keyPresent, manual: true, now: now, calendar: calendar) { return why }
                s.tally.startRun(now: now, calendar: calendar)
                return nil
            }
            switch blocked {
            case .needsKey?, .needsConsent?: return .failure(.unavailable)
            case let b?: return .failure(.failed(b.message))
            case nil: break
            }
        }
        guard e.hasConsent, let key = (try? secrets.get(Self.keychainAccount)) ?? nil, !key.isEmpty else {
            return .failure(.unavailable)
        }
        guard let body = try? GrokResearchAPI.body(topic, model: e.model, maxOutputTokens: e.maxOutputTokens, maxTurns: e.maxTurns, now: now,
                                                   lookbackHours: lookbackHours, purpose: purpose, maxPosts: maxPosts,
                                                   leaveOutReplies: leaveOutReplies, personSince: personSince) else {
            return .failure(.failed("The request could not be built."))
        }
        let headers = ["Authorization": "Bearer \(key)", "Content-Type": "application/json", "Accept": "application/json",
                       "User-Agent": ConnectionAgent.userAgent]
        if !budget { GrokStateBox.update(store) { $0.tally.countExtraRun(now: now, calendar: calendar) } }
        let r: ConnectionHTTPResponse
        do { r = try await http.post(GrokResearchAPI.endpoint, headers: headers, body: body) } catch {
            return .failure(.failed("Could not reach xAI. Try again in a moment."))
        }
        if r.status == 429 || r.status >= 500 {
            if let until = RetryAfter.parse(r.header("retry-after"), now: now) {
                GrokStateBox.update(store) { s in s.retryAt = max(s.retryAt ?? .distantPast, until) }
            }
            return .failure(.failed(r.status == 429 ? "xAI asked to slow down. Try again later." : "xAI isn't responding (HTTP \(r.status))."))
        }
        guard (200..<300).contains(r.status) else {
            return .failure(.http(status: r.status, message: "xAI could not search (HTTP \(r.status))" + Self.errorDetail(r.data)))
        }
        recordUsage(r.data, model: e.model, now: now)
        return .success(r.data)
    }

    /// Adds the response's usage to the tally and to Settings → Usage (xAI's own cost figure, search included).
    @discardableResult
    func recordUsage(_ data: Data, model: String, now: Date) -> GrokUsage? {
        guard let usage = GrokResearchParser.usage(data) else { return nil }
        GrokStateBox.update(store) { s in s.tally.add(usage, now: now, calendar: calendar) }
        let billedOutput = max(usage.outputTokens, usage.totalTokens - usage.inputTokens)
        let cached = UsageJSON.tokens(in: data)?.cached ?? 0
        UsageLedger(store.db, now: { now }).record(UsageCall(
            provider: ModelRoute.Kind.xai.rawValue, model: model, purpose: .research,
            tokens: UsageTokens(input: usage.inputTokens, output: billedOutput, cached: min(cached, usage.inputTokens)),
            isLocal: false, reportedCostMicros: usage.costUSD.map { Int(($0 * 1_000_000).rounded()) }))
        return usage
    }
}
