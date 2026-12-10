// Learning within a busy source, on the store (7 December 2026): the judge's verdict cached per item (asked once), and
// the pass after a fetch that asks about the new posts of each source that posts a lot. The pure parts (the busy state,
// the examples, the prompt) are in CounterphaseCore (FeedRelevance.swift, FeedWithinSource.swift); the call is
// FeedWithinEngine. Nothing here runs until a source is busy and has enough examples, so a fresh install makes no call.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

extension FeedStore {
    public func setWithin(_ verdicts: [Int64: FeedWithinVerdict], model: String, now: Date) throws {
        guard !verdicts.isEmpty else { return }
        let ts = Int(now.timeIntervalSince1970)
        try db.write { db in
            for (id, v) in verdicts {
                try db.execute(sql: "UPDATE feed_item SET within_fit = ?, within_why = ?, within_model = ?, within_at = ? WHERE id = ?",
                               arguments: [v.fit.rawValue, v.why, model, ts, id])
            }
        }
    }

    /// Every verdict forgotten (a reset, or the signals of a source forgotten), so the next refreshes ask again.
    public func clearWithin() throws {
        try db.write { try $0.execute(sql: """
            UPDATE feed_item SET within_fit = NULL, within_why = NULL, within_model = NULL, within_at = NULL WHERE within_fit IS NOT NULL
            """) }
    }

    /// "Unsure" verdicts of an item's feed forgotten: a new thumb there is a better example, so those posts are asked
    /// about again.
    public func clearUnsureWithin(feedOf item: Int64) throws {
        try db.write { try $0.execute(sql: """
            UPDATE feed_item SET within_fit = NULL, within_why = NULL, within_model = NULL, within_at = NULL
            WHERE within_fit = 0 AND feed_id = (SELECT feed_id FROM feed_item WHERE id = ?)
            """, arguments: [item]) }
    }
}

extension SocialItem {
    /// The post for the within-source judge: its title and the start of its gist or text.
    var withinInput: FeedWithinInput {
        FeedWithinInput(id: id, title: title, summary: gist.isEmpty ? String(text.prefix(240)) : gist)
    }
}

/// The pass after a fetch: which posts to ask about, with which examples, and the calls.
public enum FeedWithinRun {
    /// One source's work: its name as shown, its examples and the posts to judge, newest first.
    public struct Job: Sendable, Hashable {
        public var source: String
        public var examples: FeedWithinExamples
        public var posts: [SocialItem]
    }

    /// Posts worth a verdict: new and unread, from a busy source, AI allowed and summaries on, not an advert or over budget, no rule
    /// taught on them, not yet judged; newest first, at most `perSource` a source. A source without enough examples
    /// (two read, three dismissed, with titles) gets no job: the topic cells carry it until then.
    public static func jobs(_ items: [SocialItem], signals: [FeedSignal], learning: FeedLearning, now: Date) -> [Job] {
        guard !learning.busy.isEmpty else { return [] }
        var by: [String: [SocialItem]] = [:]
        for i in items where i.within == nil && i.taught == nil && i.automaticAIAllowed && !i.commercial && !i.overBudget
            && i.source != .grokResearch && FeedRanking.isNew(i, now: now) && learning.isBusy(i.sourceName) {
            by[FeedLearning.fold(i.sourceName), default: []].append(i)
        }
        return by.keys.sorted().compactMap { key in
            let posts = (by[key] ?? []).sorted(by: FeedRanking.newestFirst)
            guard let first = posts.first else { return nil }
            let examples = FeedWithinExamples.from(signals, source: first.sourceName)
            guard examples.isEnough else { return nil }
            return Job(source: first.sourceName, examples: examples, posts: Array(posts.prefix(FeedWithinPrompt.perSource)))
        }
    }

    /// Asks in batches of eight per source, at most `maxCalls` calls, writing each answer as it comes through `write`.
    /// Stops when cancelled or when the judge fails (the posts are tried again at the next refresh). Returns how many
    /// were judged.
    @discardableResult
    public static func judge(_ jobs: [Job], judge: any FeedWithinJudging, maxCalls: Int = FeedWithinPrompt.maxCalls,
                             write: @Sendable ([Int64: FeedWithinVerdict]) -> Void) async -> Int {
        var n = 0, calls = 0
        for job in jobs {
            var at = 0
            while at < job.posts.count, calls < maxCalls {
                if Task.isCancelled { return n }
                let part = job.posts[at..<min(at + FeedWithinPrompt.batch, job.posts.count)].map(\.withinInput)
                at += FeedWithinPrompt.batch
                calls += 1
                guard let verdicts = await judge.judge(source: job.source, examples: job.examples, posts: part) else { return n }
                // Only posts that were asked about.
                let asked = Set(part.map(\.id))
                let kept = verdicts.filter { asked.contains($0.key) }
                write(kept)
                n += kept.count
            }
        }
        return n
    }
}
