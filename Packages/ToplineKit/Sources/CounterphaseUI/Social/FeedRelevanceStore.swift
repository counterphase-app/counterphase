// Model-ranked feeds on the store (3 December 2026): the model's score per item (cached, so an item is asked about
// once), the reader's signals, the learned weights read back, "skipped" worked out from what For you showed, and the
// background pass that scores new items after a fetch. The pure parts (prompt, weights) are in CounterphaseCore
// (FeedRelevance.swift); the call is FeedRelevanceEngine.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

extension FeedStore {
    // MARK: Scores

    public func setRelevance(_ scores: [Int64: FeedRelevanceScore], model: String, now: Date) throws {
        guard !scores.isEmpty else { return }
        let ts = Int(now.timeIntervalSince1970)
        try db.write { db in
            for (id, s) in scores {
                try db.execute(sql: """
                    UPDATE feed_item SET relevance = ?, relevance_why = ?, relevance_topic = ?, relevance_model = ?, relevance_at = ?
                    WHERE id = ?
                    """, arguments: [s.score, s.why, s.topic, model, ts, id])
            }
        }
    }

    /// Every score forgotten, so the next refreshes ask again (after a reset of what was learned).
    public func clearRelevance() throws {
        try db.write { try $0.execute(sql: """
            UPDATE feed_item SET relevance = NULL, relevance_why = NULL, relevance_topic = NULL, relevance_model = NULL, relevance_at = NULL
            WHERE relevance IS NOT NULL
            """) }
    }

    // MARK: Signals

    public func record(_ signals: [FeedSignal]) throws {
        guard !signals.isEmpty else { return }
        try db.write { db in
            for s in signals {
                let topics = String(decoding: (try? JSONEncoder().encode(s.topics)) ?? Data("[]".utf8), as: UTF8.self)
                try db.execute(sql: "INSERT INTO feed_signal(ts, item_id, source, topics, kind, origin, title) VALUES (?, ?, ?, ?, ?, ?, ?)",
                               arguments: [s.ts, s.fromMail ? 0 : s.itemID, s.source, topics, s.kind.rawValue, s.fromMail ? "mail" : "feed",
                                           s.title])
            }
        }
    }

    /// Signals of the last 180 days, oldest first.
    public func signals(now: Date) throws -> [FeedSignal] {
        let since = Int(now.timeIntervalSince1970 - FeedLearning.keep)
        return try db.read { db in
            try Row.fetchAll(db, sql: "SELECT ts, item_id, source, topics, kind, origin, title FROM feed_signal WHERE ts >= ? ORDER BY id",
                             arguments: [since]).compactMap { r in
                guard let kind = FeedSignalKind(rawValue: r["kind"]) else { return nil }
                let topics = (try? JSONDecoder().decode([String].self, from: Data((r["topics"] as String).utf8))) ?? []
                return FeedSignal(ts: r["ts"], itemID: r["item_id"], source: r["source"], topics: topics, kind: kind,
                                  fromMail: (r["origin"] as String?) == "mail", title: r["title"] ?? "")
            }
        }
    }

    /// The weights from the signals (one read, then pure).
    public func learning(now: Date) -> FeedLearning {
        FeedLearning.aggregate((try? signals(now: now)) ?? [], now: now)
    }

    /// Items For you showed more than a day ago that were never opened, saved or acted on: one "skipped" each. Old
    /// signals are dropped at the same time. Returns how many were skipped.
    @discardableResult
    public func markSkipped(now: Date, after: TimeInterval = 86_400) throws -> Int {
        let t = Int(now.timeIntervalSince1970)
        return try db.write { db in
            try db.execute(sql: "DELETE FROM feed_signal WHERE ts < ?", arguments: [t - Int(FeedLearning.keep)])
            try db.execute(sql: """
                INSERT INTO feed_signal(ts, item_id, source, topics, kind)
                SELECT ?, s.item_id, s.source, s.topics, 'skipped' FROM feed_signal s JOIN feed_item i ON i.id = s.item_id
                WHERE s.kind = 'shown' AND s.origin = 'feed' AND s.ts < ? AND i.seen = 0 AND i.saved = 0
                  AND NOT EXISTS (SELECT 1 FROM feed_signal o WHERE o.item_id = s.item_id AND o.kind <> 'shown')
                GROUP BY s.item_id
                """, arguments: [t, t - Int(after)])
            return db.changesCount
        }
    }

    /// Settings → Feeds → "Reset what Counterphase has learnt": every signal and every score go.
    public func resetLearning() throws {
        try db.write { try $0.execute(sql: "DELETE FROM feed_signal") }
        try clearRelevance()
        try clearWithin()
    }
}

extension SocialItem {
    /// The topics a signal about this item counts towards: the model's topic, the feed's label, what the knowledge
    /// index found, the interest it touches.
    public var signalTopics: [String] {
        var seen = Set<String>()
        return [relevanceTopic, label, lift?.name ?? "", interest ?? ""]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && $0 != "you" && seen.insert($0.lowercased()).inserted }
    }

    public func signal(_ kind: FeedSignalKind, at now: Date) -> FeedSignal {
        FeedSignal(ts: Int(now.timeIntervalSince1970), itemID: id, source: sourceName, topics: signalTopics, kind: kind,
                   title: FeedRelevancePrompt.clean(title, 160))
    }

    /// The item for the relevance prompt: the gist, else the start of its text.
    var relevanceInput: FeedRelevanceInput {
        let noun: String = switch kind {
        case .blog, .hackernews, .topic: "article"
        case .video: "video"
        case .post: "post"
        case .podcast: "podcast episode"
        case .newsletter: "newsletter"
        }
        let author = FeedFavourites.fold(creator) == FeedFavourites.fold(sourceName) ? "" : creator
        return FeedRelevanceInput(id: id, kind: noun, title: title, source: sourceName, author: author,
                                  summary: gist.isEmpty ? String(aiExcerpt.prefix(400)) : gist)
    }
}

/// The background pass after a fetch: which items to ask about, what the prompt says about the reader, and the calls.
public enum FeedRelevanceRun {
    /// Items worth a score: from the last week, not adverts or over budget, AI allowed and summaries on, not yet scored; unread
    /// non-favourites first (they are what For you is chosen from), newest first, at most `limit`.
    public static func candidates(_ items: [SocialItem], favourites: FeedFavourites, now: Date,
                                  limit: Int = FeedRelevancePrompt.perRefresh) -> [SocialItem] {
        let pool = items.filter { i in
            i.relevance == nil && i.automaticAIAllowed && !i.commercial && !i.overBudget && i.source != .grokResearch && !i.backCatalogue
                && now.timeIntervalSince(i.published) < FeedRanking.earlierWindow
        }
        func band(_ i: SocialItem) -> Int { (FeedRanking.isNew(i, now: now) ? 0 : 2) + (favourites.contains(i) ? 1 : 0) }
        return Array(pool.sorted { a, b in
            band(a) != band(b) ? band(a) < band(b) : FeedRanking.newestFirst(a, b)
        }.prefix(limit))
    }

    /// The reader as the prompt sees them: Settings → You interests, interests and writers in the knowledge index (not
    /// projects, not the owner's own record), and the learned profile. Never "About you", family names or mail.
    public static func profile(interests: [String], knowledge: KnowledgeContext?, learning: FeedLearning) -> FeedRelevanceProfile {
        var people: [String] = [], topics: [String] = [], more = interests
        for r in knowledge?.records ?? [] where r.isActive && r.id != KnowledgeRecord.ownerID {
            if let i = r.interest {
                switch i.category {
                case .topic: topics.append(i.name)
                case .person, .writer: people.append(i.name)
                case .project: break
                }
            } else if r.kind == .list, let l = r.list, l.category == .writer || l.category == .person {
                people += l.members.prefix(6).map(\.name)
            } else if r.kind == .interest {
                more.append(r.name)
            }
        }
        let learned = learning.profile()
        return FeedRelevanceProfile(interests: more, people: people, topics: topics, often: learned.often, skips: learned.skips)
    }

    /// Scores the items in batches of eight, newest first, writing each batch as it comes. Stops when cancelled (the
    /// app quitting) or when the model fails. Returns how many were scored.
    @discardableResult
    public static func score(_ items: [SocialItem], store: CounterphaseStore, model: ConfiguredModel, profile: FeedRelevanceProfile,
                             now: @escaping @Sendable () -> Date, reader: LinkedArticleReader = .shared) async -> Int {
        let engine = FeedRelevanceEngine(model: model, database: store.db, now: now)
        let feeds = FeedStore(store.db)
        var n = 0
        var batch = 0
        var pages = LinkedArticleReader.backgroundBudget
        while batch < items.count {
            if Task.isCancelled { break }
            var part = items[batch..<min(batch + FeedRelevancePrompt.batch, items.count)].map(\.relevanceInput)
            // A link-only item without a gist: the start of its article, read now within the pass's page budget (the
            // gist pass after it reuses the page), else its listing.
            for (n, i) in items[batch..<min(batch + FeedRelevancePrompt.batch, items.count)].enumerated() where i.gist.isEmpty {
                guard let pointer = i.linked, i.automaticAIAllowed else { continue }
                var article = await reader.cached(pointer.url)
                if article == nil, pages > 0, !(await reader.isSettled(pointer.url)) {
                    pages -= 1
                    article = await reader.article(pointer.url)
                }
                if let article { part[n].summary = String(article.prefix(400)) }
            }
            batch += FeedRelevancePrompt.batch
            guard let scores = await engine.score(part, profile: profile) else { break }
            try? feeds.setRelevance(scores, model: model.route.model, now: now())
            n += scores.count
        }
        return n
    }
}
