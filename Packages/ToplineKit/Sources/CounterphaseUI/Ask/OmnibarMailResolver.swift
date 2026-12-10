// Resolves a dump's mail filter on this Mac (slice 2, 9 December 2026; CounterphaseCore/Ask/OmnibarActionCatalog.swift).
// The model said which mail it meant in words ("from: plumber", "category: newsletter, received: today"); this finds
// that mail in the live inbox, deterministically, with no model and no network. Only inbox mail is ever a candidate:
// never archived, sent, snoozed or the reader's own mail. At most `OmnibarActionCatalog.mailCap` (100), newest first.

import Foundation
import CounterphaseCore

/// What one filter found. The ids are fixed when the card appears, so mail that arrives later is never included.
public struct OmnibarMailMatch: Sendable, Hashable {
    /// Newest first, at most the cap.
    public var mails: [MailItem]
    /// How many matched before the cap.
    public var total: Int

    public var capped: Bool { total > mails.count }
    public var isEmpty: Bool { mails.isEmpty }
}

public enum OmnibarMailResolver {
    /// Words that say nothing about which mail ("the plumber email" is "plumber").
    static let fillers: Set<String> = ["the", "a", "an", "my", "our", "from", "by", "of", "to", "about", "re", "email", "emails",
                                       "e-mail", "e-mails", "mail", "mails", "message", "messages", "one", "that", "this", "those",
                                       "these", "all", "any", "and", "or", "in", "on", "for", "with"]

    /// The inbox mail `filter` means, newest first, capped. When `filter.this` is true, resolves directly to
    /// `openItem` (supplied by Swift, never by the model) if it is an eligible inbox candidate.
    public static func resolve(_ filter: OmnibarMailFilter, in items: [MailItem], now: Date, calendar: Calendar,
                               openItem: MailItem? = nil, cap: Int = OmnibarActionCatalog.mailCap) -> OmnibarMailMatch {
        guard !filter.isEmpty else { return OmnibarMailMatch(mails: [], total: 0) }
        if filter.this {
            guard let open = openItem, isCandidate(open) else { return OmnibarMailMatch(mails: [], total: 0) }
            return OmnibarMailMatch(mails: [open], total: 1)
        }
        if let n = filter.newest, !filter.hasSpecificCriterion, n > OmnibarActionCatalog.maxBareNewest {
            return OmnibarMailMatch(mails: [], total: 0)
        }
        let arrival = filter.arrival(now: now, calendar: calendar)
        let from = filter.from.map(terms) ?? []
        let about = filter.about.map(terms) ?? []
        var seen = Set<Int64>()
        var found = items.filter { item in
            guard isCandidate(item), seen.insert(item.id).inserted else { return false }
            return matches(item, filter: filter, arrival: arrival, from: from, about: about)
        }.sorted { ($0.ts, $0.id) > ($1.ts, $1.id) }
        // If the user named a specific sender/domain AND a category ("Ben Thompson newsletter"), and strict category
        // matching found nothing (e.g. classified as .other/.personal), fall back to matching without the category tag.
        if found.isEmpty, filter.category != nil, (filter.from != nil || filter.domain != nil) {
            var relaxed = filter
            relaxed.category = nil
            var seenRelaxed = Set<Int64>()
            found = items.filter { item in
                guard isCandidate(item), seenRelaxed.insert(item.id).inserted else { return false }
                return matches(item, filter: relaxed, arrival: arrival, from: from, about: about)
            }.sorted { ($0.ts, $0.id) > ($1.ts, $1.id) }
        }
        let hardCap = max(0, min(cap, OmnibarActionCatalog.mailCap))
        if let n = filter.newest {
            let requested = max(0, min(n, OmnibarActionCatalog.mailCap))
            let taken = Array(found.prefix(min(requested, hardCap)))
            return OmnibarMailMatch(mails: taken, total: min(found.count, requested))
        }
        return OmnibarMailMatch(mails: Array(found.prefix(hardCap)), total: found.count)
    }

    /// In the inbox, real (a stored id), not the reader's own, not snoozed.
    static func isCandidate(_ m: MailItem) -> Bool {
        m.inbox && m.id > 0 && !m.mine && m.later == nil
    }

    static func matches(_ m: MailItem, filter f: OmnibarMailFilter, arrival: Range<Timestamp>, from: [String], about: [String]) -> Bool {
        if let c = f.category, m.category != c { return false }
        if !arrival.contains(m.ts) { return false }
        if f.unreadOnly, !m.unread { return false }
        if f.heldOnly, m.lane != .held { return false }
        if let d = f.domain {
            let host = m.addr.split(separator: "@").last.map { String($0).lowercased() } ?? ""
            guard host == d || host.hasSuffix("." + d) else { return false }
        }
        if f.from != nil {
            guard !from.isEmpty, contains(all: from, in: tokens(m.from + " " + m.addr)) else { return false }
        }
        if f.about != nil {
            guard !about.isEmpty, contains(all: about, in: tokens(m.subject + " " + m.snippet + " " + m.summary)) else { return false }
        }
        return true
    }

    /// The meaningful words of a phrase, folded.
    static func terms(_ phrase: String) -> [String] {
        tokens(phrase).filter { !fillers.contains($0) }
    }

    /// Lower-cased, accents folded, split on anything that is not a letter or a digit (so an address is its parts).
    static func tokens(_ s: String) -> [String] {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_GB"))
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
            .filter { !$0.isEmpty }
    }

    /// Every term is a word of `hay`, the start of one ("news" in "newsletter"), or shares its stem with one
    /// ("plumber" and "Plumbing").
    static func contains(all terms: [String], in hay: [String]) -> Bool {
        terms.allSatisfy { t in hay.contains { w in same(t, w) } }
    }

    static func same(_ term: String, _ word: String) -> Bool {
        if term == word { return true }
        if term.count >= 3, word.hasPrefix(term) { return true }
        if term.count >= 5 {
            let stem = String(term.prefix(term.count - 2))
            return word.hasPrefix(stem)
        }
        return false
    }
}
