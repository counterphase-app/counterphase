// R3-B anti-noise for Out there: not another reader. Pure and deterministic, so the tab, the Brief and the tests use
// the same rules:
// 1. disabled feeds and mutes (creator, domain, keyword, a feed's own words) hide items;
// 2. unread, unsaved items fade after 14 days and stop counting; saves persist;
// 3. ranking from your interests and favourite writers, with the classifier's advert flag against;
// 4. the same story from several sources (canonical link, else a near-identical title) is shown once, "also in N";
// 5. "already covered" when the link came in a newsletter, or you already read or saved it from another source;
// 6. each feed's weekly budget keeps its best N of the last seven days in front of you;
// 7. at most one Brief pick per creator per day.

import Foundation
import CounterphaseCore
import CounterphaseConfig

public enum OutThereFilter {
    static let day: TimeInterval = 86_400

    public static func apply(_ items: [SocialItem], feeds: [FeedSource], mutes: FeedMutes, interests: [String], writers: [String],
                             newsletterLinks: Set<String>, now: Date) -> [SocialItem] {
        let byID = Dictionary(uniqueKeysWithValues: feeds.map { ($0.id, $0) })
        let creators = Set(mutes.creators.map { $0.lowercased() })
        let keywords = mutes.keywords.map { $0.lowercased() }
        let interestWords = interests.map { $0.lowercased() }.filter { !$0.isEmpty }
        let writerWords = writers.map { $0.lowercased() }.filter { !$0.isEmpty }
        let fade = TimeInterval(FeedDefaults.fadeDays) * day

        // 1–3
        var kept: [SocialItem] = []
        for var i in items {
            guard let feed = byID[i.feedID], feed.enabled, !feed.muted else { continue }
            if creators.contains(i.creator.lowercased()) || creators.contains(feed.displayTitle.lowercased()) { continue }
            if isMutedDomain(i, feed: feed, domains: mutes.domains) { continue }
            let hay = (i.title + " " + i.text.prefix(1500)).lowercased()
            if (keywords + feed.muteWords.map { $0.lowercased() }).contains(where: { contains(hay, word: $0) }) { continue }
            if !i.seen && !i.saved && !i.keptAway && !i.backCatalogue && now.timeIntervalSince(i.published) > fade { continue }
            i.digest = feed.mode == .digest
            i.label = feed.label
            i.score = score(i, hay: hay, interests: interestWords, writers: writerWords, now: now)
            kept.append(i)
        }

        // 4–5: best first, so each cluster's representative is its highest-ranked member.
        kept.sort { (rankScore($0), $0.published, $0.id) > (rankScore($1), $1.published, $1.id) }
        // Clusters: an item joins every cluster it matches (same canonical link, or a near-identical title within
        // three days of any member); clusters it bridges are merged. The representative is the best-ranked member.
        var clusters: [[SocialItem]] = []
        var clusterTokens: [[Set<String>]] = []
        var alive: [Bool] = []
        var linkIndex: [String: Int] = [:]
        for i in kept {
            let link = i.link.map { FeedAddress.identity($0.absoluteString) }
            let words = titleTokens(i.title)
            var hits = Set<Int>()
            if let link, let n = linkIndex[link] { hits.insert(n) }
            if words.count >= 4 {
                for n in clusters.indices where alive[n] && !hits.contains(n) {
                    let near = zip(clusters[n], clusterTokens[n]).contains { m, t in
                        t.count >= 4 && abs(m.published.timeIntervalSince(i.published)) < 3 * day && jaccard(t, words) >= 0.7
                    }
                    if near { hits.insert(n) }
                }
            }
            let target: Int
            if let first = hits.min() {
                target = first
                for n in hits.sorted() where n != first {
                    clusters[first] += clusters[n]; clusterTokens[first] += clusterTokens[n]
                    clusters[n] = []; clusterTokens[n] = []; alive[n] = false
                    for (k, v) in linkIndex where v == n { linkIndex[k] = first }
                }
                clusters[target].append(i); clusterTokens[target].append(words)
            } else {
                target = clusters.count
                clusters.append([i]); clusterTokens.append([words]); alive.append(true)
            }
            if let link { linkIndex[link] = target }
        }
        let members = clusters.indices.filter { alive[$0] }.map { n in
            clusters[n].sorted { (rankScore($0), $0.published, $0.id) > (rankScore($1), $1.published, $1.id) }
        }
        var shown = members.map { $0[0] }
        for n in shown.indices {
            let group = members[n]
            let feedsIn = Set(group.map(\.feedID))
            shown[n].alsoIn = feedsIn.count - 1
            if let link = shown[n].link.map({ FeedAddress.identity($0.absoluteString) }), newsletterLinks.contains(link) {
                shown[n].covered = "Already covered: the link came in a newsletter"
            } else if group.dropFirst().contains(where: { $0.seen || $0.saved }) {
                shown[n].covered = "Already covered: you read it from another source"
            }
        }

        shown.sort { (rankScore($0), $0.published, $0.id) > (rankScore($1), $1.published, $1.id) }

        // 6: per feed, the last seven days, best first; saved items never count against it.
        var used: [Int64: Int] = [:]
        for n in shown.indices where now.timeIntervalSince(shown[n].published) < 7 * day && !shown[n].saved && !shown[n].commercial {
            let budget = byID[shown[n].feedID]?.budget ?? FeedDefaults.budgetPerWeek
            used[shown[n].feedID, default: 0] += 1
            if used[shown[n].feedID]! > budget { shown[n].overBudget = true }
        }
        return shown
    }

    // MARK: Ranking

    /// Combined order key for cluster representatives, per-feed weekly budgets and Brief picks: when a cached AI
    /// `relevance` score (0–3) is present it dominates over keyword hits (so a `3` is never banished to `overBudget`
    /// while a `0` survives on a keyword match); unscored items sit between `0` and `2` and fall back to keyword `score`.
    static func rankScore(_ i: SocialItem) -> Double {
        if let r = i.relevance { return Double(r) * 20 + i.score }
        return 15 + i.score
    }

    static func score(_ i: SocialItem, hay: String, interests: [String], writers: [String], now: Date) -> Double {
        let ageDays = max(0, now.timeIntervalSince(i.published) / day)
        var s = max(0, 1 - ageDays / 7)
        s += 3 * Double(min(2, interests.filter { contains(hay, word: $0) }.count))
        let who = i.creator.lowercased() + " " + (i.link?.host(percentEncoded: false)?.lowercased() ?? "")
        if writers.contains(where: { who.contains($0) }) { s += 2 }
        if let p = i.points { s += min(1, Double(p) / 600) }
        if i.commercial { s -= 5 }
        return s
    }

    // MARK: Helpers

    static func isMutedDomain(_ i: SocialItem, feed: FeedSource, domains: [String]) -> Bool {
        guard !domains.isEmpty else { return false }
        let hosts = [i.link?.host(percentEncoded: false)?.lowercased(), feed.isLocal ? nil : feed.host].compactMap { $0 }
        return domains.contains { d in hosts.contains { $0 == d || $0.hasSuffix("." + d) } }
    }

    /// Whole-word (or phrase) match, case already folded. Guards against substring hits inside longer words (e.g.
    /// `"ai"` inside `"Ukraine"` or `"claims"`) and French elisions like `"j'ai"` / `"l'ai"`.
    static func contains(_ hay: String, word: String) -> Bool {
        guard !word.isEmpty else { return false }
        var start = hay.startIndex
        while let r = hay.range(of: word, range: start..<hay.endIndex) {
            let before = r.lowerBound == hay.startIndex ? nil : hay[hay.index(before: r.lowerBound)]
            let after = r.upperBound == hay.endIndex ? nil : hay[r.upperBound]
            let elided: Bool = {
                guard before == "'" || before == "’" else { return false }
                let idx = hay.index(before: r.lowerBound)
                guard idx > hay.startIndex else { return false }
                return hay[hay.index(before: idx)].isLetter
            }()
            if !elided && !(before?.isLetter ?? false) && !(before?.isNumber ?? false)
                && !(after?.isLetter ?? false) && !(after?.isNumber ?? false) {
                return true
            }
            start = r.upperBound
        }
        return false
    }

    static let stopwords: Set<String> = ["the", "and", "for", "with", "from", "that", "this", "are", "was", "has", "have", "its", "into",
                                         "how", "why", "what", "you", "your", "new", "after", "about", "over"]

    static func titleTokens(_ title: String) -> Set<String> {
        Set(title.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
            .filter { ($0.count >= 3 || $0.allSatisfy(\.isNumber)) && !stopwords.contains($0) })
    }

    static func jaccard(_ a: Set<String>, _ b: Set<String>) -> Double {
        guard !a.isEmpty || !b.isEmpty else { return 0 }
        return Double(a.intersection(b).count) / Double(a.union(b).count)
    }

    // MARK: Brief

    /// What the Brief may pick from Out there today: from the last day, unread, not covered, not held or beyond budget,
    /// best first, and at most one per creator (the Brief is built for one day).
    public static func briefPicks(_ items: [SocialItem], now: Date, limit: Int = 3) -> [SocialItem] {
        var creators = Set<String>()
        var out: [SocialItem] = []
        for i in items.sorted(by: { (rankScore($0), $0.published) > (rankScore($1), $1.published) })
        where !i.seen && i.covered == nil && !i.overBudget && !i.commercial && now.timeIntervalSince(i.published) < day {
            guard creators.insert(i.creator.lowercased()).inserted else { continue }
            out.append(i)
            if out.count == limit { break }
        }
        return out
    }
}
