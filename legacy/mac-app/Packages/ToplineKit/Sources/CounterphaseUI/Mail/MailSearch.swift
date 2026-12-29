// R2-A search: local only. Sender, subject, synced bodies, the gist and the why, every tier including Held back.
// Results newest first with a tier badge. Operators: from:, is:held, has:link, in:archive. An empty query lists
// everything in the list, newest first: the chronological escape hatch. Nothing leaves the Mac.
// 4 December 2026 (Marc: "Can we search archived emails too?"): beyond the list, every stored message matches on
// sender, address, subject and preview (body where synced), badged "Archived", "Sent", its folder, or "Inbox" when it
// is only older than the list keeps. The list's own copy wins when both match. At most `cap` results.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore

public struct MailSearchQuery: Equatable, Sendable {
    /// Free words; each must match somewhere.
    public var terms: [String] = []
    /// `from:` values; each must match the sender's name or address.
    public var from: [String] = []
    /// `to:` values; each must match a recipient address.
    public var to: [String] = []
    /// `is:held`.
    public var held = false
    /// `has:link`.
    public var hasLink = false
    /// `in:archive`: only mail no longer in the inbox.
    public var archived = false
    /// `in:sent`: only mail in Sent.
    public var sent = false
    /// Only stored mail dated at or after this. No operator sets it: Ask does, to reach a few weeks back and no further.
    public var since: Timestamp?
    /// `in:<folder>` (`in:receipts`, `in:"tax 2026"`): mail in that folder or Gmail label, any case.
    public var folder: String?
    /// No agent's mail (Ask): never set by an operator.
    public var ownerOnly = false
    /// At least one of these must match (Ask's search by meaning): never set by an operator.
    public var anyTerms: [String] = []

    public init(terms: [String] = [], from: [String] = [], to: [String] = [], held: Bool = false, hasLink: Bool = false,
                archived: Bool = false, sent: Bool = false, since: Timestamp? = nil) {
        self.terms = terms; self.from = from; self.to = to; self.held = held; self.hasLink = hasLink
        self.archived = archived; self.sent = sent; self.since = since
    }

    public var isEmpty: Bool { terms.isEmpty && from.isEmpty && to.isEmpty && !held && !hasLink && !archived && !sent && folder == nil }

    /// A list mail's folder matches `in:<folder>`: its own name, or the last part of a nested one.
    static func folderMatches(_ folder: String?, inbox: Bool, wanted: String) -> Bool {
        guard let folder else { return inbox && wanted == "inbox" }
        let f = folder.lowercased()
        return f == wanted || f.hasSuffix("/" + wanted) || f.hasSuffix("." + wanted)
    }

    /// Splits on spaces, keeping "quoted phrases" together; operators are case-insensitive.
    public static func parse(_ text: String) -> MailSearchQuery {
        var q = MailSearchQuery()
        for token in tokens(text) {
            let lower = token.lowercased()
            if lower.hasPrefix("from:") {
                let v = String(token.dropFirst(5)).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
                if !v.isEmpty { q.from.append(v.lowercased()) }
            } else if lower.hasPrefix("to:") {
                let v = String(token.dropFirst(3)).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
                if !v.isEmpty { q.to.append(v.lowercased()) }
            } else if lower == "is:held" {
                q.held = true
            } else if lower == "has:link" {
                q.hasLink = true
            } else if lower == "in:archive" || lower == "in:archived" {
                q.archived = true
            } else if lower == "in:sent" {
                q.sent = true
            } else if lower.hasPrefix("in:"), lower.count > 3 {
                q.folder = String(lower.dropFirst(3))
            } else {
                q.terms.append(lower)
            }
        }
        return q
    }

    static func tokens(_ text: String) -> [String] {
        var out: [String] = []
        var current = ""
        var quoted = false
        for c in text {
            if c == "\"" { quoted.toggle(); continue }
            if c.isWhitespace && !quoted {
                if !current.isEmpty { out.append(current); current = "" }
            } else {
                current.append(c)
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }
}

/// The store side of search: body text through the FTS index, and stored mail beyond the list. Fixtures and tests may
/// run without one.
public protocol MailSearchIndex: Sendable {
    /// Messages whose sender, subject or synced body matches the word (a prefix match).
    func ids(matching term: String) async throws -> Set<Int64>
    /// Messages whose synced body contains a link.
    func idsWithLinks() async throws -> Set<Int64>
    /// Stored messages beyond the list that match, newest first, at most `limit`, leaving out `excluding`.
    func stored(_ q: MailSearchQuery, excluding: Set<Int64>, limit: Int) async throws -> [StoredMailHit]
    /// One stored message by id, for opening archived or non-inbox mail (e.g. a tracker card) in the reader.
    func stored(id: Int64) async throws -> StoredMailHit?
    /// One stored message by its Message-ID (the newest when several accounts hold it).
    func stored(mid: String) async throws -> StoredMailHit?
    /// The sender's address, recipients and cc of stored messages, for Ask (7 December 2026).
    func addresses(ids: [Int64]) async throws -> [Int64: MailAddresses]
}

/// Who a stored message is from and to, as stored (comma-separated addresses).
public struct MailAddresses: Sendable, Hashable {
    public var from: String
    public var to: String
    public var cc: String
    public init(from: String, to: String, cc: String) { self.from = from; self.to = to; self.cc = cc }
}

extension MailSearchIndex {
    public func addresses(ids: [Int64]) async throws -> [Int64: MailAddresses] { [:] }
    public func stored(_ q: MailSearchQuery, excluding: Set<Int64>, limit: Int) async throws -> [StoredMailHit] { [] }
    public func stored(id: Int64) async throws -> StoredMailHit? { nil }
    public func stored(mid: String) async throws -> StoredMailHit? { nil }
}

/// What a search found: the results, newest first, and where each one beyond the list lives.
public struct MailSearchOutcome: Equatable, Sendable {
    public var items: [MailItem] = []
    /// id → "Archived", "Sent", a folder name, or "Inbox": the badge in place of the tier for mail beyond the list.
    public var places: [Int64: String] = [:]
    /// More matched than the cap: only the newest are shown.
    public var capped = false
    public init(items: [MailItem] = [], places: [Int64: String] = [:], capped: Bool = false) {
        self.items = items; self.places = places; self.capped = capped
    }
}

public enum MailSearch {
    public static let everything = "Everything, newest first"
    public static let coverage = "Searching all mail on this Mac; full text for recent mail"
    public static let coverageHelp = "Every folder this Mac has synced (Inbox, Archive, Sent and the rest): sender, subject "
        + "and preview for all of it, the full text for mail still in the inbox. Nothing leaves this Mac."
    public static let fixtureCoverage = "Searching the sample mail on this Mac"
    public static let operators = "from:  to:  in:sent  in:archive  in:<folder>  is:held  has:link"
    /// The most results a search shows.
    public static let cap = 200

    /// The heading when more matched than the cap.
    public static func cappedHeading(_ n: Int) -> String { "Showing the newest \(n)" }

    /// Filters and orders. `bodyMatches[term]` are the ids the index found for that term; `links` the ids with a link.
    public static func results(_ items: [MailItem], query q: MailSearchQuery, bodyMatches: [String: Set<Int64>] = [:],
                               links: Set<Int64> = []) -> [MailItem] {
        items.filter { it in
            if q.held, !FeedbackCopy.isHeld(it) { return false }
            if q.sent, !it.mine { return false }
            if q.archived, it.inbox { return false }
            if let folder = q.folder, !MailSearchQuery.folderMatches(it.folder, inbox: it.inbox, wanted: folder) { return false }
            if q.hasLink, !links.contains(it.id), !hasLink(it.snippet), !hasLink(it.summary) { return false }
            let sender = (it.from + " " + it.addr).lowercased()
            for f in q.from where !sender.contains(f) { return false }
            let to = it.toLine.lowercased()
            for t in q.to where !to.contains(t) { return false }
            if q.terms.isEmpty { return true }
            let text = [it.from, it.addr, it.subject, it.snippet, it.summary, MailPresentation.gistLine(for: it), it.why]
                .joined(separator: "\n").lowercased()
            return q.terms.allSatisfy { term in text.contains(term) || bodyMatches[term]?.contains(it.id) == true }
        }
        .sorted { $0.ts != $1.ts ? $0.ts > $1.ts : $0.id > $1.id }
    }

    static func hasLink(_ s: String) -> Bool { s.contains("http://") || s.contains("https://") || s.contains("www.") }

    /// Runs a query with the index when there is one: the list's matches, then stored mail beyond the list (not for an
    /// empty query, nor `is:held`, which is a list section). Newest first, at most `cap`.
    public static func run(_ text: String, items: [MailItem], index: (any MailSearchIndex)?, cap: Int = cap) async -> MailSearchOutcome {
        let q = MailSearchQuery.parse(text)
        var matches: [String: Set<Int64>] = [:]
        var links: Set<Int64> = []
        var hits: [StoredMailHit] = []
        if let index {
            for t in q.terms { matches[t] = (try? await index.ids(matching: t)) ?? [] }
            if q.hasLink { links = (try? await index.idsWithLinks()) ?? [] }
            if !q.isEmpty, !q.held, !Task.isCancelled {
                hits = (try? await index.stored(q, excluding: Set(items.map(\.id)), limit: cap + 1)) ?? []
            }
        }
        return merge(results(items, query: q, bodyMatches: matches, links: links), hits, cap: cap)
    }

    /// The list's matches and the stored ones, newest first; the list's copy wins. Capped at `cap`.
    public static func merge(_ listed: [MailItem], _ hits: [StoredMailHit], cap: Int = cap) -> MailSearchOutcome {
        let known = Set(listed.map(\.id))
        var places: [Int64: String] = [:]
        var all = listed
        for h in hits where !known.contains(h.id) && places[h.id] == nil {
            all.append(item(h))
            places[h.id] = place(h)
        }
        all.sort { $0.ts != $1.ts ? $0.ts > $1.ts : $0.id > $1.id }
        let capped = all.count > cap
        if capped { all = Array(all.prefix(cap)) }
        let shown = Set(all.map(\.id))
        return MailSearchOutcome(items: all, places: places.filter { shown.contains($0.key) }, capped: capped)
    }

    /// The badge for stored mail beyond the list: where its copy is now. Mail with no copy left on the server is
    /// "Deleted", never "Archived" (search leaves it out; an opener that still names it may show it).
    static func place(_ h: StoredMailHit) -> String {
        if h.inInbox {
            if let folder = h.folder, h.role != .inbox, h.role != .all { return AccountFolders.friendlyName(folder) }
            return "Inbox"
        }
        if h.isDraft { return "Draft" }
        switch h.role {
        case .sent: return "Sent"
        case .drafts: return "Draft"
        case .junk: return "Junk"
        case .trash: return "Trash"
        case .all: return (" " + h.labels + " ").contains(" \\Sent ") ? "Sent" : "Archived"
        case .filed, .newsletters, .important, .starred, .later:
            return h.folder.map(AccountFolders.friendlyName) ?? "Archived"
        case .archive, .inbox: return "Archived"
        case nil: return h.folder == nil ? "Deleted" : "Archived"
        }
    }

    /// A stored message as a search result. Not in the list, so it carries no lane or summary yet; mail still in the
    /// inbox keeps the inbox's actions, the rest opens without Archive.
    static func item(_ h: StoredMailHit) -> MailItem {
        var it = MailItem(id: h.id, mid: h.mid, account: h.account,
                          from: [h.fromName, h.fromAddr].first { !$0.isEmpty } ?? "Unknown sender", addr: h.fromAddr,
                          subject: h.subject.isEmpty ? "(no subject)" : h.subject, ts: h.ts, unread: h.unread, pinned: h.pinned,
                          replied: h.replied, inbox: h.inInbox, snippet: h.snippet, tier: .heldOld)
        if h.inInbox, let folder = h.folder, h.role != .inbox, h.role != .all { it.folder = folder }
        it.mine = h.outbound
        it.toLine = h.toAddrs
        return it
    }
}

/// The FTS5 index from the "r2a-search" migration, and the stored messages behind it.
public struct StoreMailSearchIndex: MailSearchIndex {
    let store: CounterphaseStore
    public init(store: CounterphaseStore) { self.store = store }

    /// A word as an FTS5 prefix query: quoted (so punctuation is literal) with a trailing `*`.
    static func ftsQuery(_ term: String) -> String? { CounterphaseStore.ftsPrefixQuery(term) }

    public func ids(matching term: String) async throws -> Set<Int64> {
        guard let q = Self.ftsQuery(term) else { return [] }
        return Set(try await store.db.read { db in
            try Int64.fetchAll(db, sql: "SELECT rowid FROM search_fts WHERE search_fts MATCH ?", arguments: [q])
        })
    }

    public func idsWithLinks() async throws -> Set<Int64> {
        Set(try await store.db.read { db in
            try Int64.fetchAll(db, sql: "SELECT msg_id FROM body WHERE text LIKE '%http://%' OR text LIKE '%https://%'")
        })
    }

    /// Off the main actor: the store's walk runs on a detached task.
    public func stored(_ q: MailSearchQuery, excluding: Set<Int64>, limit: Int) async throws -> [StoredMailHit] {
        let store = store
        var query = StoredMailQuery(terms: q.terms, from: q.from, to: q.to, hasLink: q.hasLink,
                                    notInInbox: q.archived, sentOnly: q.sent, since: q.since, folder: q.folder)
        query.ownerOnly = q.ownerOnly
        query.anyTerms = q.anyTerms
        return try await Task.detached(priority: .userInitiated) {
            try store.searchStored(query, excluding: excluding, limit: limit)
        }.value
    }

    public func stored(id: Int64) async throws -> StoredMailHit? {
        let store = store
        return try await Task.detached(priority: .userInitiated) {
            try store.storedHit(id: id)
        }.value
    }

    public func addresses(ids: [Int64]) async throws -> [Int64: MailAddresses] {
        let ids = Array(Set(ids).prefix(200))
        guard !ids.isEmpty else { return [:] }
        let marks = Array(repeating: "?", count: ids.count).joined(separator: ",")
        return try await store.db.read { db in
            var out: [Int64: MailAddresses] = [:]
            for row in try Row.fetchAll(db, sql: """
                SELECT id, from_addr, to_addrs, cc_addrs FROM message WHERE id IN (\(marks))
                """, arguments: StatementArguments(ids)) {
                out[row["id"]] = MailAddresses(from: row["from_addr"] ?? "", to: row["to_addrs"] ?? "", cc: row["cc_addrs"] ?? "")
            }
            return out
        }
    }

    public func stored(mid: String) async throws -> StoredMailHit? {
        let store = store
        return try await Task.detached(priority: .userInitiated) {
            try store.storedHit(mid: mid)
        }.value
    }
}
