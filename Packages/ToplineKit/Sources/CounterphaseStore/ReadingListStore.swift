// The Reading list's rows, table `saved_item` from migration "reading-list-1". Local only.
// Saving the same item twice finds its row by `ref`: still saved → "Already saved"; done or dismissed → saved again.

import CounterphaseCore
import Foundation
import GRDB

/// One saved item, as the store keeps it.
public struct SavedItem: Sendable, Hashable, Identifiable {
    public var id: Int64
    /// The item's knowledge key: the mail's Message-ID (or "mail:<id>"), "feed:<feed>:<item>".
    public var ref: String
    public var kind: SavedKind
    public var title: String
    /// Who sent or published it ("The Verge", "Ada Fernwood").
    public var source: String
    public var url: URL?
    public var mailID: Int64?
    public var feedID: Int64?
    public var feedItemID: Int64?
    public var image: URL?
    /// Plain text kept with the row, so it still reads once the feed drops the item or the mail leaves the inbox.
    public var text: String
    public var published: Date?
    public var saved: Date
    public var opened: Date?
    public var gist: String
    public var minutes: Int?
    public var priority: Double
    public var favourite: Bool
    public var lift: Int
    public var tier: SavedTier?
    public var tierWhy: String
    /// The tidy's suggestion to let it go, with the reason; never acted on without the reader.
    public var letGo: String?
    public var status: SavedStatus
    public var statusAt: Date?
    /// A podcast episode's audio and companions, copied from the feed item on save (podcast player, slice 1).
    public var episode: EpisodeMedia?
    /// Play next: when it was put at the top of Listen later (the queue); nil in the usual order.
    public var playNext: Date?
    /// The Readwise Reader document this row is linked to: pulled from Reader, or sent there on save.
    public var readwiseID: String?

    public init(id: Int64 = 0, ref: String, kind: SavedKind, title: String, source: String = "", url: URL? = nil, mailID: Int64? = nil,
                feedID: Int64? = nil, feedItemID: Int64? = nil, image: URL? = nil, text: String = "", published: Date? = nil,
                saved: Date, opened: Date? = nil, gist: String = "", minutes: Int? = nil, priority: Double = 0, favourite: Bool = false,
                lift: Int = 0, tier: SavedTier? = nil, tierWhy: String = "", letGo: String? = nil, status: SavedStatus = .saved,
                statusAt: Date? = nil, episode: EpisodeMedia? = nil, playNext: Date? = nil, readwiseID: String? = nil) {
        self.id = id; self.ref = ref; self.kind = kind; self.title = title; self.source = source; self.url = url; self.mailID = mailID
        self.feedID = feedID; self.feedItemID = feedItemID; self.image = image; self.text = text; self.published = published
        self.saved = saved; self.opened = opened; self.gist = gist; self.minutes = minutes; self.priority = priority
        self.favourite = favourite; self.lift = lift; self.tier = tier; self.tierWhy = tierWhy; self.letGo = letGo
        self.status = status; self.statusAt = statusAt; self.episode = episode
        self.playNext = playNext
        self.readwiseID = readwiseID
    }

    public var facts: SavedFacts {
        SavedFacts(kind: kind, saved: saved, opened: opened, minutes: minutes, favouriteSource: favourite, lift: lift)
    }

    /// Not opened yet: counted on the sidebar badge.
    public var isUnread: Bool { status == .saved && opened == nil }
}

/// What a save did.
public enum SaveOutcome: Sendable, Hashable {
    /// A new row.
    case saved(SavedItem)
    /// It was on the list already; nothing changed.
    case already(SavedItem)
    /// It had been done or removed: back on the list, as newly saved.
    case restored(SavedItem, previous: SavedStatus)

    public var item: SavedItem {
        switch self {
        case .saved(let i), .already(let i), .restored(let i, _): i
        }
    }
}

extension CounterphaseStore {
    /// The message row represents the account and Message-ID pair and survives UID changes.
    public static func mailReadingKey(_ id: Int64) -> String { "mail:\(id)" }

    /// Saves an item for later. `item.id` is ignored; the result carries the row's id.
    @discardableResult
    public func saveForLater(_ item: SavedItem, now: Date) throws -> SaveOutcome {
        try db.write { db in
            if let row = try Row.fetchOne(db, sql: "SELECT * FROM saved_item WHERE ref = ?", arguments: [item.ref]) {
                let existing = Self.savedItem(row)
                if existing.status == .saved { return .already(existing) }
                let useNewText = !item.text.isEmpty && (item.mailID == nil || item.text.count >= existing.text.count)
                try db.execute(sql: """
                    UPDATE saved_item SET status = 'saved', status_at = ?, saved = ?, opened = NULL, let_go = NULL,
                      text = ?, minutes = ?, gist = CASE WHEN ? <> '' THEN ? ELSE gist END, episode = COALESCE(?, episode)
                    WHERE id = ?
                    """, arguments: [Self.ts(now), Self.ts(now), useNewText ? item.text : existing.text,
                                     useNewText ? item.minutes : existing.minutes, item.gist, item.gist, item.episode?.json, existing.id])
                let back = try Row.fetchOne(db, sql: "SELECT * FROM saved_item WHERE id = ?", arguments: [existing.id]).map(Self.savedItem)
                return .restored(back ?? existing, previous: existing.status)
            }
            try db.execute(sql: """
                INSERT INTO saved_item(ref, kind, title, source, url, mail_id, feed_id, feed_item_id, image, text, published, saved,
                  gist, minutes, priority, favourite, lift, status, episode)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'saved', ?)
                """, arguments: [item.ref, item.kind.rawValue, item.title, item.source, item.url?.absoluteString, item.mailID, item.feedID,
                                 item.feedItemID, item.image?.absoluteString, item.text, item.published.map(Self.ts), Self.ts(now),
                                 item.gist, item.minutes, item.priority, item.favourite, item.lift, item.episode?.json])
            var saved = item
            saved.id = db.lastInsertedRowID
            saved.saved = Date(timeIntervalSince1970: TimeInterval(Self.ts(now)))
            saved.status = .saved
            return .saved(saved)
        }
    }

    /// Saved rows (and done ones when asked), newest first. Dismissed rows are never listed.
    public func savedItems(includeDone: Bool = true) throws -> [SavedItem] {
        try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT * FROM saved_item WHERE status = 'saved' \(includeDone ? "OR status = 'done'" : "") ORDER BY saved DESC, id DESC
                """).map(Self.savedItem)
        }
    }

    public func savedItem(ref: String) throws -> SavedItem? {
        try db.read { try Row.fetchOne($0, sql: "SELECT * FROM saved_item WHERE ref = ?", arguments: [ref]).map(Self.savedItem) }
    }

    /// The plain snapshot kept for an item, by its knowledge key; nil when it is not saved or has no text.
    public func savedText(ref: String) throws -> String? {
        let text = try db.read { try String.fetchOne($0, sql: "SELECT text FROM saved_item WHERE ref = ?", arguments: [ref]) }
        return (text ?? "").isEmpty ? nil : text
    }

    /// Sets the status of these rows; returns each row's status before, for Undo.
    @discardableResult
    public func setSavedStatus(_ ids: [Int64], to status: SavedStatus, now: Date) throws -> [Int64: SavedStatus] {
        guard !ids.isEmpty else { return [:] }
        return try db.write { db in
            var before: [Int64: SavedStatus] = [:]
            for id in ids {
                guard let raw = try String.fetchOne(db, sql: "SELECT status FROM saved_item WHERE id = ?", arguments: [id]),
                      let old = SavedStatus(rawValue: raw) else { continue }
                before[id] = old
                try db.execute(sql: "UPDATE saved_item SET status = ?, status_at = ? WHERE id = ?",
                               arguments: [status.rawValue, Self.ts(now), id])
            }
            return before
        }
    }

    /// Undo: each row back to the status it had.
    public func restoreSavedStatus(_ before: [Int64: SavedStatus], now: Date) throws {
        try db.write { db in
            for (id, status) in before {
                try db.execute(sql: "UPDATE saved_item SET status = ?, status_at = ? WHERE id = ?", arguments: [status.rawValue, Self.ts(now), id])
            }
        }
    }

    /// Play next: the episode goes to the top of Listen later; nil puts it back in the usual order.
    public func setPlayNext(_ id: Int64, at: Date?) throws {
        try db.write { try $0.execute(sql: "UPDATE saved_item SET play_next = ? WHERE id = ?", arguments: [at.map(Self.ts), id]) }
    }

    public func markSavedOpened(_ id: Int64, now: Date) throws {
        try db.write { try $0.execute(sql: "UPDATE saved_item SET opened = ? WHERE id = ?", arguments: [Self.ts(now), id]) }
    }

    public func setSavedPriorities(_ scores: [Int64: Double]) throws {
        try db.write { db in
            for (id, s) in scores { try db.execute(sql: "UPDATE saved_item SET priority = ? WHERE id = ?", arguments: [s, id]) }
        }
    }

    /// Writes the tidy pass: each tagged item's tier, reason and (when it had none) gist; let-go reasons replace the
    /// last pass's for the items it looked at.
    public func applySavedTidy(_ result: ReadingTidyResult, looked: [Int64]) throws {
        try db.write { db in
            for id in looked {
                try db.execute(sql: "UPDATE saved_item SET let_go = ? WHERE id = ?", arguments: [result.letGo[id], id])
            }
            for (id, tag) in result.tags {
                try db.execute(sql: "UPDATE saved_item SET tier = ?, tier_why = ? WHERE id = ?", arguments: [tag.tier.rawValue, tag.why, id])
                if let gist = tag.gist, !gist.isEmpty {
                    try db.execute(sql: "UPDATE saved_item SET gist = ? WHERE id = ? AND gist = ''", arguments: [gist, id])
                }
            }
        }
    }

    /// A summary written after the save (a mail a Reading list rule moved): its gist, when the row has none yet.
    public func setSavedGist(ref: String, gist: String) throws {
        guard !gist.isEmpty else { return }
        try db.write { try $0.execute(sql: "UPDATE saved_item SET gist = ? WHERE ref = ? AND gist = ''", arguments: [gist, ref]) }
    }

    /// Unread saved rows: the sidebar badge.
    public func unreadSavedCount() throws -> Int {
        try db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM saved_item WHERE status = 'saved' AND opened IS NULL") ?? 0 }
    }

    private static func ts(_ d: Date) -> Int { Int(d.timeIntervalSince1970) }

    static func savedItem(_ r: Row) -> SavedItem {
        func date(_ v: Int?) -> Date? { v.map { Date(timeIntervalSince1970: TimeInterval($0)) } }
        func url(_ s: String?) -> URL? { s.flatMap { $0.isEmpty ? nil : URL(string: $0) } }
        return SavedItem(id: r["id"], ref: r["ref"], kind: SavedKind(rawValue: r["kind"] ?? "") ?? .article, title: r["title"] ?? "",
                         source: r["source"] ?? "", url: url(r["url"]), mailID: r["mail_id"], feedID: r["feed_id"],
                         feedItemID: r["feed_item_id"], image: url(r["image"]), text: r["text"] ?? "", published: date(r["published"]),
                         saved: date(r["saved"]) ?? Date(timeIntervalSince1970: 0), opened: date(r["opened"]), gist: r["gist"] ?? "",
                         minutes: r["minutes"], priority: r["priority"] ?? 0, favourite: r["favourite"] ?? false, lift: r["lift"] ?? 0,
                         tier: (r["tier"] as String?).flatMap(SavedTier.init(rawValue:)), tierWhy: r["tier_why"] ?? "",
                         letGo: r["let_go"], status: SavedStatus(rawValue: r["status"] ?? "") ?? .saved, statusAt: date(r["status_at"]),
                         episode: EpisodeMedia.decode(r["episode"]), playNext: date(r["play_next"]),
                         readwiseID: r.hasColumn("readwise_id") ? r["readwise_id"] : nil)
    }
}
