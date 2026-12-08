// Focus-reading highlights (R2-C), table `highlight` from migration "r2c-highlights". Local only: highlights never
// leave the Mac except in a Markdown file the user exports to a folder they picked.

import CounterphaseCore
import Foundation
import GRDB

public struct Highlight: Sendable, Hashable, Identifiable {
    public var id: Int64
    /// The account-scoped mail, feed or Reading list key.
    public var mid: String
    /// UTF-16 offset and length in the extracted reader text.
    public var start: Int
    public var length: Int
    public var text: String
    public var created: Timestamp
    public init(id: Int64, mid: String, start: Int, length: Int, text: String, created: Timestamp) {
        self.id = id; self.mid = mid; self.start = start; self.length = length; self.text = text; self.created = created
    }
    public var range: NSRange { NSRange(location: start, length: length) }
}

extension CounterphaseStore {
    /// Saves a highlight and returns it with its id.
    @discardableResult
    public func addHighlight(mid: String, start: Int, length: Int, text: String, now: Timestamp) throws -> Highlight {
        try db.write { db in
            try db.execute(sql: "INSERT INTO highlight(mid, start, length, text, created) VALUES (?, ?, ?, ?, ?)",
                           arguments: [mid, start, length, text, now])
            return Highlight(id: db.lastInsertedRowID, mid: mid, start: start, length: length, text: text, created: now)
        }
    }

    /// A message's highlights in reading order.
    public func highlights(mid: String) throws -> [Highlight] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM highlight WHERE mid = ? ORDER BY start, id", arguments: [mid]).map {
                Highlight(id: $0["id"], mid: $0["mid"], start: $0["start"], length: $0["length"], text: $0["text"], created: $0["created"])
            }
        }
    }

    public func removeHighlight(id: Int64) throws {
        try db.write { try $0.execute(sql: "DELETE FROM highlight WHERE id = ?", arguments: [id]) }
    }
}

// MARK: - Organised highlights (3 December 2026)

/// What a highlighted item was: kept with its highlights (table `highlight_item`), so the Highlights list and the
/// note's folder do not depend on the mail or feed item still being there.
public struct HighlightItemRecord: Sendable, Hashable {
    /// The highlights' key: "mail:<id>", "feed:<feed>:<item>", or a Reading list ref.
    public var key: String
    public var title: String
    /// What the item is filed under: the publication, feed or sender.
    public var source: String
    /// `HighlightKind` raw value ("newsletter", "feed article", "mail"…); empty when not known.
    public var kind: String
    /// The writer or sender, when it is not the source.
    public var author: String
    public var address: String
    public var url: String?
    /// The item's own date.
    public var date: Timestamp
    public var mailID: Int64?

    public init(key: String, title: String, source: String, kind: String, author: String = "", address: String = "",
                url: String? = nil, date: Timestamp, mailID: Int64? = nil) {
        self.key = key; self.title = title; self.source = source; self.kind = kind; self.author = author
        self.address = address; self.url = url; self.date = date; self.mailID = mailID
    }

    /// A feed's kind (`feed.kind`) as a highlights kind.
    public static func kind(feedKind: String) -> String {
        switch feedKind {
        case "video", "youtube": "video"
        case "podcast": "podcast"
        case "post", "hackernews", "mastodon", "bluesky": "post"
        case "newsletter": "newsletter"
        default: "feed article"
        }
    }

    /// A Reading list row's kind (`saved_item.kind`) as a highlights kind.
    public static func kind(savedKind: String) -> String {
        switch savedKind {
        case "article": "feed article"
        case "video", "podcast", "post", "newsletter", "mail": savedKind
        default: "feed article"
        }
    }
}

extension CounterphaseStore {
    /// Records (or refreshes) what a highlighted item was.
    public func saveHighlightItem(_ r: HighlightItemRecord, now: Timestamp) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO highlight_item(key, title, source, kind, author, address, url, date, mail_id, updated)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET title = excluded.title, source = excluded.source, kind = excluded.kind,
                  author = excluded.author, address = excluded.address, url = excluded.url, date = excluded.date,
                  mail_id = excluded.mail_id, updated = excluded.updated
                """, arguments: [r.key, r.title, r.source, r.kind, r.author, r.address, r.url, r.date, r.mailID, now])
        }
    }

    /// Every highlight, newest first (the Highlights list reads them once when it opens).
    public func allHighlights() throws -> [Highlight] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT * FROM highlight ORDER BY created DESC, id DESC").map {
                Highlight(id: $0["id"], mid: $0["mid"], start: $0["start"], length: $0["length"], text: $0["text"], created: $0["created"])
            }
        }
    }

    /// What each key's item was: its own record, else (highlights from before the record existed) the mail by
    /// Message-ID or row id ("mail:<id>"), the Reading list's row, or the feed item and its feed. Keys found nowhere
    /// are left out.
    public func highlightItems(keys: Set<String>) throws -> [String: HighlightItemRecord] {
        guard !keys.isEmpty else { return [:] }
        return try db.read { db in
            var out: [String: HighlightItemRecord] = [:]
            for row in try Row.fetchAll(db, sql: "SELECT * FROM highlight_item") {
                let key: String = row["key"]
                guard keys.contains(key) else { continue }
                out[key] = HighlightItemRecord(key: key, title: row["title"], source: row["source"], kind: row["kind"], author: row["author"],
                                               address: row["address"], url: row["url"], date: row["date"], mailID: row["mail_id"])
            }
            for key in keys where out[key] == nil {
                if let r = try Self.fallbackHighlightItem(key, db) { out[key] = r }
            }
            return out
        }
    }

    /// What an item is from its own tables (feed and feed item, Reading list row, mail), ignoring the kept record:
    /// read when focus reading opens, so a feed's current name files the note.
    public func highlightItemFromSources(key: String) throws -> HighlightItemRecord? {
        try db.read { try Self.fallbackHighlightItem(key, $0) }
    }

    static func fallbackHighlightItem(_ key: String, _ db: Database) throws -> HighlightItemRecord? {
        let parts = key.split(separator: ":", omittingEmptySubsequences: false)
        if parts.count == 3, parts[0] == "feed", let feed = Int64(parts[1]), let item = Int64(parts[2]),
           let row = try Row.fetchOne(db, sql: """
               SELECT i.title, i.author, i.link, i.published, f.title AS f_title, f.kind AS f_kind
               FROM feed_item i JOIN feed f ON f.id = i.feed_id WHERE i.id = ? AND f.id = ?
               """, arguments: [item, feed]) {
            let author: String = row["author"] ?? "", feedTitle: String = row["f_title"] ?? ""
            let kind: String = row["f_kind"] ?? ""
            return HighlightItemRecord(key: key, title: row["title"], source: feedTitle.isEmpty ? author : feedTitle,
                                       kind: HighlightItemRecord.kind(feedKind: kind),
                                       author: author, url: row["link"], date: row["published"])
        }
        if let row = try Row.fetchOne(db, sql: "SELECT * FROM saved_item WHERE ref = ?", arguments: [key]) {
            let kind: String = row["kind"]
            return HighlightItemRecord(key: key, title: row["title"], source: row["source"],
                                       kind: HighlightItemRecord.kind(savedKind: kind), url: row["url"],
                                       date: row["published"] ?? row["saved"], mailID: row["mail_id"])
        }
        let mailRow: Row?
        if parts.count == 2, parts[0] == "mail", let id = Int64(parts[1]) {
            mailRow = try Row.fetchOne(db, sql: "SELECT id, from_name, from_addr, subject, ts, list_unsub, list_id FROM message WHERE id = ?", arguments: [id])
        } else {
            mailRow = try Row.fetchOne(db, sql: "SELECT id, from_name, from_addr, subject, ts, list_unsub, list_id FROM message WHERE mid = ? AND (SELECT count(*) FROM message WHERE mid = ?) = 1", arguments: [key, key])
        }
        guard let row = mailRow else { return nil }
        let name: String = row["from_name"] ?? "", addr: String = row["from_addr"] ?? ""
        let bulk = (row["list_unsub"] as Int? ?? 0) != 0 || !((row["list_id"] as String?) ?? "").isEmpty
        return HighlightItemRecord(key: key, title: row["subject"] ?? "", source: name.isEmpty ? addr : name, kind: bulk ? "newsletter" : "mail",
                                   address: addr, date: row["ts"], mailID: row["id"])
    }

    /// The plain text kept for a highlighted feed item or Reading list row, for focus reading from the Highlights list.
    public func highlightItemText(key: String) throws -> String? {
        try db.read { db in
            let parts = key.split(separator: ":", omittingEmptySubsequences: false)
            if parts.count == 3, parts[0] == "feed", let item = Int64(parts[2]),
               let text = try String.fetchOne(db, sql: "SELECT text FROM feed_item WHERE id = ?", arguments: [item]), !text.isEmpty {
                return text
            }
            let saved = try String.fetchOne(db, sql: "SELECT text FROM saved_item WHERE ref = ?", arguments: [key])
            return (saved ?? "").isEmpty ? nil : saved
        }
    }

    /// The automatic note of each item, as recorded ("Source/Title 2026-12-01.md", or a bare name from before
    /// organised folders), by highlights key.
    public func autoHighlightsFiles() throws -> [String: String] {
        try db.read { db in
            var out: [String: String] = [:]
            for row in try Row.fetchAll(db, sql: "SELECT item, file FROM knowledge_save WHERE auto = 1 AND item LIKE 'highlights:%' ORDER BY ts, id") {
                let item: String = row["item"]
                out[String(item.dropFirst("highlights:".count))] = row["file"]
            }
            return out
        }
    }
}
