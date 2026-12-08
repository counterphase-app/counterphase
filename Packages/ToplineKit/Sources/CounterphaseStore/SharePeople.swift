// Share (3 December 2026): favourite people (migration "share-1") and the people the owner has corresponded with.
// Local only; nothing here leaves this Mac.

import CounterphaseCore
import Foundation
import GRDB

public struct FavouritePeopleStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    public enum Failure: Error, Equatable, Sendable {
        /// No name, or not a real-looking address.
        case invalid
        /// Another favourite already has this address.
        case duplicateAddress
    }

    /// All favourites, by name.
    public func all() throws -> [FavouritePerson] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM favourite_person ORDER BY name COLLATE NOCASE, id").map(Self.person)
        }
    }

    /// Adds (id 0) or updates a favourite. Returns it as stored, with its id.
    @discardableResult
    public func save(_ person: FavouritePerson, now: Timestamp) throws -> FavouritePerson {
        var p = person.cleaned
        guard p.isValid else { throw Failure.invalid }
        let aliases = String(decoding: try JSONEncoder().encode(p.aliases), as: UTF8.self)
        return try db.write { db in
            if !p.address.isEmpty,
               let other = try Int64.fetchOne(db, sql: "SELECT id FROM favourite_person WHERE address = ?", arguments: [p.address]),
               other != p.id { throw Failure.duplicateAddress }
            let prio = p.prioritise ? 1 : 0
            if p.id == 0 {
                try db.execute(sql: """
                    INSERT INTO favourite_person(name, aliases, address, note, prioritise, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, arguments: [p.name, aliases, p.address, p.note, prio, now, now])
                p.id = db.lastInsertedRowID
            } else {
                try db.execute(sql: "UPDATE favourite_person SET name = ?, aliases = ?, address = ?, note = ?, prioritise = ?, updated = ? WHERE id = ?",
                               arguments: [p.name, aliases, p.address, p.note, prio, now, p.id])
                guard db.changesCount == 1 else { throw Failure.invalid }
            }
            return p
        }
    }

    public func delete(id: Int64) throws {
        try db.write { try $0.execute(sql: "DELETE FROM favourite_person WHERE id = ?", arguments: [id]) }
    }

    /// Whether an address is already a favourite.
    public func contains(address: String) throws -> Bool {
        let a = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !a.isEmpty else { return false }
        return try db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM favourite_person WHERE address = ?", arguments: [a]) ?? 0 > 0 }
    }

    /// Prioritised favourite people as `Creator` entries for Mail sorting (address when set, else name/aliases).
    public func priorityCreators() throws -> [Creator] {
        var out: [Creator] = []
        var seen = Set<String>()
        for p in try all() where p.prioritise {
            if !p.address.isEmpty, seen.insert(p.address.lowercased()).inserted {
                out.append(Creator(match: p.address.lowercased(), name: p.name, source: "manual", on: true))
            }
            if !p.name.isEmpty, seen.insert(p.name.lowercased()).inserted {
                out.append(Creator(match: p.name, name: p.name, source: "manual", on: true))
            }
            for alias in p.aliases where !alias.isEmpty && seen.insert(alias.lowercased()).inserted {
                out.append(Creator(match: alias, name: p.name, source: "manual", on: true))
            }
        }
        return out
    }

    /// Prioritised favourite people's names, aliases and addresses for Feeds' Favourites matching.
    public func priorityFeedMatches() throws -> [String] {
        try all().filter(\.prioritise).flatMap { p in
            [p.name] + p.aliases + (p.address.isEmpty ? [] : [p.address])
        }.filter { !$0.isEmpty }
    }

    static func person(_ r: Row) -> FavouritePerson {
        let aliases = (try? JSONDecoder().decode([String].self, from: Data((r["aliases"] as String? ?? "[]").utf8))) ?? []
        let prio: Int = r["prioritise"] ?? 1
        return FavouritePerson(id: r["id"], name: r["name"], aliases: aliases, address: r["address"], note: r["note"], prioritise: prio != 0)
    }
}

/// People the owner has written to or heard from. Senders of personal mail (never lists, bulk senders or no-reply
/// addresses) and recipients of mail in Sent; most frequent first.
public struct CorrespondentStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    public struct Person: Sendable, Hashable {
        public var name: String
        public var address: String
        public var count: Int
    }

    /// Up to `limit` people whose name or address contains `query` (case-insensitive). The caller applies the exact
    /// name rule (`NameMatch`).
    public func people(matching query: String, limit: Int = 40) throws -> [Person] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else { return [] }
        let like = "%" + q.replacingOccurrences(of: "%", with: "").replacingOccurrences(of: "_", with: "") + "%"
        return try db.read { db in
            var people: [String: Person] = [:]
            // Personal senders.
            for r in try Row.fetchAll(db, sql: """
                SELECT lower(from_addr) AS addr, MAX(from_name) AS name, COUNT(*) AS n FROM message
                WHERE (from_name LIKE ? OR from_addr LIKE ?) AND from_addr LIKE '%@%'
                  AND list_unsub = 0 AND esp = 0 AND (list_id IS NULL OR list_id = '') AND (precedence IS NULL OR precedence = '')
                GROUP BY lower(from_addr) ORDER BY n DESC LIMIT 200
                """, arguments: [like, like]) {
                let a: String = r["addr"]
                guard !Self.noReply(a) else { continue }
                people[a] = Person(name: r["name"] ?? "", address: a, count: r["n"])
            }
            // Recipients of mail in Sent (addresses only: the store keeps no names for them).
            for r in try Row.fetchAll(db, sql: """
                SELECT m.to_addrs AS to_addrs, m.cc_addrs AS cc_addrs FROM message m JOIN location l ON l.msg_id = m.id
                WHERE l.role = 'sent' AND (m.to_addrs LIKE ? OR m.cc_addrs LIKE ?) LIMIT 500
                """, arguments: [like, like]) {
                let all = ((r["to_addrs"] as String? ?? "") + " " + (r["cc_addrs"] as String? ?? ""))
                for raw in all.split(whereSeparator: { $0 == " " || $0 == "," || $0 == ";" }) {
                    let a = raw.trimmingCharacters(in: CharacterSet(charactersIn: "<>\"'")).lowercased()
                    guard a.contains("@"), a.localizedCaseInsensitiveContains(q), !Self.noReply(a) else { continue }
                    var p = people[a] ?? Person(name: "", address: a, count: 0)
                    p.count += 1
                    people[a] = p
                }
            }
            return Array(people.values.sorted { $0.count != $1.count ? $0.count > $1.count : $0.address < $1.address }.prefix(limit))
        }
    }

    static func noReply(_ a: String) -> Bool {
        let local = a.split(separator: "@").first.map(String.init) ?? a
        return local.contains("noreply") || local.contains("no-reply") || local.contains("donotreply") || local.contains("do-not-reply")
            || local.hasPrefix("notifications") || local.hasPrefix("mailer-daemon")
    }
}
