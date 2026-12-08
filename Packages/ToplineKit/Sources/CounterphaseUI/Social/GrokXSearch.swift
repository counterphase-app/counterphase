// "Search X via Grok" in Ask (6 December 2026): Ask about your feed and the Brief's Ask anything offer one live
// x_search through the reader's xAI key when X via Grok is set up, and send questions that clearly ask about X or
// about someone's posts there directly (GrokXRouting). @handles in the question, or the handles of a favourite
// person it names, narrow the search to those accounts. Same rules as every Grok request: the reader's OK, the
// daily runs (an X search counts as a run) and xAI's Retry-After. Nothing is stored: the synthesis and post cards
// show inline and go with the answer. Grok's text is third-party text, shown and never sent to another model.

import Foundation
import CounterphaseCore

public enum GrokXResult: Sendable, Hashable {
    case found(GrokResearchResult)
    /// X via Grok is not set up: the words say where.
    case unavailable(String)
    case failed(String)
}

public enum GrokXState: Sendable, Hashable {
    case working
    case done(GrokXResult)
}

extension GrokResearchRunner {
    public static let xUnavailable = "Searching X uses X via Grok. Add your xAI key and allow it in Settings → Feeds & Podcasts."
    /// Questions look back two days; a week when they name accounts (the search is narrower, so it costs no more).
    static let xAskHours = 48
    static let xAskAccountHours = 7 * 24
    /// Posts asked for in an answer (8 before 7 December 2026): a short answer reads fewer posts.
    static let xAskPosts = 5

    /// X via Grok is set up: the reader's OK and a key.
    public func xConnected() -> Bool { effective().hasConsent && hasKey() }

    /// One live X search for a question typed in Ask.
    public func searchX(_ question: String, now: Date) async -> GrokXResult {
        let q = String(question.split(whereSeparator: \.isNewline).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces).prefix(GrokLimits.maxQueryLength))
        guard !q.isEmpty else { return .failed("Write what to look for on X.") }
        let handles = GrokXRouting.handles(for: q, people: GrokFavouritesFeed.people(store))
        let topic = GrokTopicSpec(query: q, include: handles, cadence: .manual, maxResults: Self.xAskPosts)
        switch await call(topic, lookbackHours: handles.isEmpty ? Self.xAskHours : Self.xAskAccountHours, purpose: .question,
                          maxPosts: Self.xAskPosts, budget: true, now: now) {
        case .success(let r): return .found(r)
        case .failure(.unavailable): return .unavailable(Self.xUnavailable)
        case .failure(.failed(let why)), .failure(.http(_, let why)): return .failed(why)
        }
    }
}
