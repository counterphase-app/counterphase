// Readwise Reader on the Reading list's rows (9 December 2026). A Reader document finds its row by the linked Reader
// id first, then by the page's address (ReadwiseURLKey) among rows not linked yet, and only then becomes a new row
// keyed "readwise:<id>". A row the reader marked done or removed here stays that way: a pull never brings it back.

import CounterphaseCore
import Foundation
import GRDB

/// What one pulled document did to the list.
public enum ReadwiseMerge: Sendable, Hashable {
    /// A new row.
    case added(Int64)
    /// An existing row for the same page, now linked to the Reader document.
    case linked(Int64)
    /// Already linked; its title or summary refreshed where Reader's changed.
    case updated(Int64)
    case unchanged(Int64)

    public var id: Int64 {
        switch self {
        case .added(let i), .linked(let i), .updated(let i), .unchanged(let i): i
        }
    }
}

extension CounterphaseStore {
    /// The row a Reader document becomes, before it is merged.
    public static func readwiseItem(_ doc: ReadwiseDocument, now: Date) -> SavedItem? {
        guard doc.isTopLevel, let url = doc.pageURL else { return nil }
        let title = (doc.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let source = [doc.siteName, doc.author].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty } ?? ""
        let note = (doc.notes ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let summary = (doc.summary ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let progress = doc.readingProgress ?? 0
        return SavedItem(ref: ReadwiseCopy.ref(doc.id), kind: doc.kind, title: title.isEmpty ? (url.host() ?? url.absoluteString) : title,
                         source: source, url: url, image: doc.imageURL.flatMap { URL(string: $0) }.flatMap { $0.scheme == "https" ? $0 : nil },
                         text: note.isEmpty ? "" : "Your note in Readwise: " + note, published: doc.published, saved: doc.saved ?? now,
                         opened: progress > 0 ? (ReadwiseDates.parse(doc.updatedAt) ?? now) : nil,
                         gist: String(summary.prefix(400)), minutes: doc.minutes, readwiseID: doc.id)
    }

    /// Adds or links one Reader document. `item` comes from `readwiseItem`.
    @discardableResult
    public func mergeReadwise(_ item: SavedItem, now: Date) throws -> ReadwiseMerge? {
        guard let rid = item.readwiseID, !rid.isEmpty else { return nil }
        return try mergeReadwise([item], now: now).first
    }

    /// Adds or links a page of Reader documents in one transaction. The linked rows and the unlinked rows' page
    /// addresses are read once into dictionaries, so a page costs O(documents + rows), not O(documents × rows).
    /// Items without a Reader id are skipped; the rest give one merge each, in order.
    @discardableResult
    public func mergeReadwise(_ items: [SavedItem], now: Date) throws -> [ReadwiseMerge] {
        let items = items.filter { !($0.readwiseID ?? "").isEmpty }
        guard !items.isEmpty else { return [] }
        return try db.write { db in
            var linked: [String: (id: Int64, title: String, gist: String)] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, title, gist, readwise_id FROM saved_item WHERE readwise_id IS NOT NULL") {
                linked[r["readwise_id"]] = (r["id"], r["title"], r["gist"])
            }
            var byAddress: [String: Int64] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, url FROM saved_item WHERE readwise_id IS NULL AND url IS NOT NULL ORDER BY id") {
                if let key = ReadwiseURLKey.key(r["url"] as String?), byAddress[key] == nil { byAddress[key] = r["id"] }
            }
            func ts(_ d: Date) -> Int { Int(d.timeIntervalSince1970) }
            var taken = Set<Int64>()       // rows linked during this page: no longer "not linked yet"
            func link(_ id: Int64, _ rid: String, title: String, gist: String) throws {
                try db.execute(sql: "UPDATE saved_item SET readwise_id = ? WHERE id = ?", arguments: [rid, id])
                taken.insert(id)
                linked[rid] = (id, title, gist)
            }
            var out: [ReadwiseMerge] = []
            for item in items {
                let rid = item.readwiseID ?? ""
                if let existing = linked[rid] {
                    let title = item.title.isEmpty ? existing.title : item.title
                    let gist = item.gist.isEmpty ? existing.gist : item.gist
                    guard title != existing.title || gist != existing.gist else { out.append(.unchanged(existing.id)); continue }
                    try db.execute(sql: "UPDATE saved_item SET title = ?, gist = ? WHERE id = ?", arguments: [title, gist, existing.id])
                    linked[rid] = (existing.id, title, gist)
                    out.append(.updated(existing.id))
                    continue
                }
                if let key = ReadwiseURLKey.key(item.url), let id = byAddress[key], !taken.contains(id) {
                    let row = try Row.fetchOne(db, sql: "SELECT title, gist FROM saved_item WHERE id = ?", arguments: [id])
                    try link(id, rid, title: row?["title"] ?? "", gist: row?["gist"] ?? "")
                    out.append(.linked(id))
                    continue
                }
                // A row with this ref without the link (an old pull, before the column) is linked, never duplicated.
                if let row = try Row.fetchOne(db, sql: "SELECT id, title, gist FROM saved_item WHERE ref = ?", arguments: [item.ref]) {
                    let id: Int64 = row["id"]
                    try link(id, rid, title: row["title"], gist: row["gist"])
                    out.append(.linked(id))
                    continue
                }
                try db.execute(sql: """
                    INSERT INTO saved_item(ref, kind, title, source, url, image, text, published, saved, opened, gist, minutes,
                      priority, favourite, lift, status, readwise_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'saved', ?)
                    """, arguments: [item.ref, item.kind.rawValue, item.title, item.source, item.url?.absoluteString,
                                     item.image?.absoluteString, item.text, item.published.map(ts), ts(min(item.saved, now)),
                                     item.opened.map(ts), item.gist, item.minutes, rid])
                let id = db.lastInsertedRowID
                linked[rid] = (id, item.title, item.gist)
                out.append(.added(id))
            }
            return out
        }
    }

    /// Links a row to the Reader document a save created (or found).
    public func setReadwiseID(_ id: Int64, readwiseID: String) throws {
        try db.write { try $0.execute(sql: "UPDATE saved_item SET readwise_id = ? WHERE id = ?", arguments: [readwiseID, id]) }
    }

    public func savedItems(ids: [Int64]) throws -> [SavedItem] {
        guard !ids.isEmpty else { return [] }
        return try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM saved_item WHERE id IN (\(ids.map { _ in "?" }.joined(separator: ",")))",
                             arguments: StatementArguments(ids)).map(Self.savedItem)
        }
    }
}
