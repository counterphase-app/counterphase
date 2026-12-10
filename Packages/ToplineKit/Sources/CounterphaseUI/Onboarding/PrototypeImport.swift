// Optional import from the prototype's data folder (tools/nc, `~/Library/Application Support/Topline-NC`): favourite
// writers (favourites.json), the reader's context (context.json: about, names, interests) and the teaching events in
// nc.sqlite3's `feedback` table (`teach_*`, `note`, `refine`). Never mail content: from the prototype's `messages`
// table only the Message-ID is read, to find the same mail in the new store.
//
// The app is sandboxed, so the folder comes from an open panel the user confirms. The database is copied into a
// temporary folder first and read there; the prototype's files are never written.
//
// Teaching events keep their sender key (`skey`, the same derivation in both). An event about a mail the new store
// does not have yet (the first pull has not reached it) is stored without a message id and the Message-ID in its
// payload; `resolvePending` attaches it when the mail arrives, and the pipeline then keys it on the current sender.

import Foundation
import GRDB
import SwiftUI
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

public struct PrototypeEvent: Sendable, Hashable {
    public var ts: Timestamp
    public var kind: String
    /// The prototype's Message-ID for the mail, when the event is about one.
    public var mid: String?
    public var sender: String?
    /// The prototype's payload (a JSON object).
    public var payload: String
}

public struct PrototypeData: Sendable, Hashable {
    public var favourites: Favourites?
    public var context: ReaderContext?
    public var events: [PrototypeEvent]

    public var isEmpty: Bool { favourites == nil && context == nil && events.isEmpty }
}

public struct PrototypeImportSummary: Sendable, Hashable {
    public var writers = 0
    public var contextLines = 0
    public var events = 0
    /// Events whose mail is already in the store; the rest attach when the first pull finds them.
    public var matched = 0
    public var alreadyImported = false

    public var sentence: String {
        if alreadyImported && writers == 0 && contextLines == 0 { return "This folder was imported before; nothing new to add." }
        var parts: [String] = []
        parts.append(writers == 1 ? "1 favourite writer" : "\(writers) favourite writers")
        parts.append(contextLines == 1 ? "1 line about you" : "\(contextLines) lines about you")
        parts.append(events == 1 ? "1 teaching event" : "\(events) teaching events")
        return "Imported " + parts.joined(separator: ", ") + ". No mail content was read."
    }
}

public enum PrototypeImport {
    public static let eventKinds = ["teach_imp", "teach_not", "teach_undo", "note", "refine"]
    static let marker = "prototype"

    /// `~/Library/Application Support/Topline-NC` in the real home folder (not the app's container).
    public static var defaultFolder: URL {
        let home = getpwuid(getuid()).flatMap { $0.pointee.pw_dir.map { String(cString: $0) } } ?? NSHomeDirectory()
        return URL(fileURLWithPath: home).appending(path: "Library/Application Support/Topline-NC", directoryHint: .isDirectory)
    }

    /// Whether the prototype's folder seems to be there. In the sandbox this may say false for a folder that exists;
    /// Settings → You always offers the import.
    public static func folderExists(_ folder: URL = defaultFolder) -> Bool {
        var dir: ObjCBool = false
        return FileManager.default.fileExists(atPath: folder.path, isDirectory: &dir) && dir.boolValue
    }

    // MARK: Read

    /// Reads the three sources that exist in `folder`. Missing files are skipped; an unreadable one throws.
    public static func read(folder: URL) throws -> PrototypeData {
        let scoped = folder.startAccessingSecurityScopedResource()
        defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
        let fm = FileManager.default

        var favourites: Favourites?
        let favURL = folder.appending(path: "favourites.json")
        if fm.fileExists(atPath: favURL.path), let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: favURL)) as? [String: Any] {
            let creators = (obj["creators"] as? [[String: Any]] ?? []).compactMap { c -> Creator? in
                guard let match = c["match"] as? String, !match.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
                return Creator(match: match, name: c["name"] as? String, source: c["source"] as? String, on: c["on"] as? Bool)
            }
            favourites = Favourites(creators: creators, interests: (obj["interests"] as? [Any] ?? []).map { "\($0)" })
        }

        var context: ReaderContext?
        let ctxURL = folder.appending(path: "context.json")
        if fm.fileExists(atPath: ctxURL.path), let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: ctxURL)) as? [String: Any] {
            func list(_ k: String) -> [String] { (obj[k] as? [Any] ?? []).map { "\($0)" } }
            context = ReaderContext(about: list("about"), names: list("names"), interests: list("interests"))
        }

        var events: [PrototypeEvent] = []
        let dbURL = folder.appending(path: "nc.sqlite3")
        if fm.fileExists(atPath: dbURL.path) { events = try readEvents(dbURL) }
        return PrototypeData(favourites: favourites, context: context, events: events)
    }

    /// Copies the database (and its WAL, if any) to a temporary folder, then reads teaching events and Message-IDs.
    static func readEvents(_ dbURL: URL) throws -> [PrototypeEvent] {
        let fm = FileManager.default
        let tmp = fm.temporaryDirectory.appending(path: "counterphase-import-\(UUID().uuidString)", directoryHint: .isDirectory)
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmp) }
        let copy = tmp.appending(path: "nc.sqlite3")
        try fm.copyItem(at: dbURL, to: copy)
        for suffix in ["-wal", "-shm"] {
            let side = URL(fileURLWithPath: dbURL.path + suffix)
            if fm.fileExists(atPath: side.path) { try? fm.copyItem(at: side, to: URL(fileURLWithPath: copy.path + suffix)) }
        }
        let queue = try DatabaseQueue(path: copy.path)
        defer { try? queue.close() }
        return try queue.read { db in
            guard try db.tableExists("feedback") else { return [] }
            let hasMessages = try db.tableExists("messages")
            let kinds = eventKinds.map { "'\($0)'" }.joined(separator: ",")
            let sql = hasMessages
                ? "SELECT f.ts, f.kind, f.sender, f.payload, m.mid FROM feedback f LEFT JOIN messages m ON m.id = f.msg_id WHERE f.kind IN (\(kinds)) ORDER BY f.id"
                : "SELECT f.ts, f.kind, f.sender, f.payload, NULL AS mid FROM feedback f WHERE f.kind IN (\(kinds)) ORDER BY f.id"
            return try Row.fetchAll(db, sql: sql).map { r in
                PrototypeEvent(ts: (r["ts"] as Int?) ?? 0, kind: r["kind"], mid: r["mid"], sender: r["sender"],
                               payload: (r["payload"] as String?) ?? "{}")
            }
        }
    }

    // MARK: Apply

    /// Merges what was read into the store. Writers and context lines are added to what is there (nothing removed);
    /// teaching events are added once (a second import of the same folder adds none).
    @discardableResult
    public static func apply(_ data: PrototypeData, to store: CounterphaseStore) throws -> PrototypeImportSummary {
        var summary = PrototypeImportSummary()

        if let fav = data.favourites {
            var current = FavouritePreferences.load(from: store)
            let known = Set(current.creators.map { $0.match.lowercased().trimmingCharacters(in: .whitespaces) })
            for c in fav.creators where !known.contains(c.match.lowercased().trimmingCharacters(in: .whitespaces)) {
                // Kept as the reader's own choice, so the next refresh does not drop it; one switched off stays off.
                current.creators.append(Creator(match: c.match, name: c.name, source: c.on == false ? (c.source ?? "manual") : "manual", on: c.on))
                summary.writers += 1
            }
            current.interests += fav.interests
            try FavouritePreferences.save(current, to: store)
        }

        if let ctx = data.context {
            let old = ProfilePreferences.load(from: store)
            let merged = ReaderContext(about: ProfilePreferences.clean(old.about + ctx.about),
                                       names: ProfilePreferences.clean(old.names + ctx.names),
                                       interests: ProfilePreferences.clean(old.interests + ctx.interests), sites: old.sites)
            summary.contextLines = (merged.about.count - old.about.count) + (merged.names.count - old.names.count)
                + (merged.interests.count - old.interests.count)
            try ProfilePreferences.save(merged, to: store)
        }

        let imported = try store.db.read { db in
            try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM feedback WHERE json_extract(payload, '$.import') = ?", arguments: [marker]) ?? 0
        }
        if imported > 0 {
            summary.alreadyImported = true
        } else {
            for e in data.events where eventKinds.contains(e.kind) {
                var payload = (try? JSONSerialization.jsonObject(with: Data(e.payload.utf8))) as? [String: Any] ?? [:]
                payload["import"] = marker
                if let mid = e.mid { payload["import_mid"] = mid }
                let json = String(decoding: try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]), as: UTF8.self)
                let msgID = try e.mid.flatMap { try store.message(mid: $0)?.id }
                try store.appendFeedback(kind: e.kind, msgID: msgID, sender: e.sender, json: json, now: e.ts)
                summary.events += 1
                if msgID != nil { summary.matched += 1 }
            }
        }
        return summary
    }

    /// Attaches imported events to mail that has arrived since. Returns how many were attached.
    @discardableResult
    public static func resolvePending(_ store: CounterphaseStore) throws -> Int {
        try store.db.write { db in
            try db.execute(sql: """
                UPDATE feedback SET msg_id = (SELECT id FROM message WHERE mid = json_extract(feedback.payload, '$.import_mid') ORDER BY ts DESC, id DESC LIMIT 1)
                WHERE msg_id IS NULL AND json_extract(payload, '$.import') = ?
                  AND EXISTS (SELECT 1 FROM message WHERE mid = json_extract(feedback.payload, '$.import_mid'))
                """, arguments: [marker])
            return db.changesCount
        }
    }
}

/// Help → Bring Your Teaching… (3 December 2026; it left first run): shown only when the prototype's folder is on
/// this Mac, and opens Settings → You, where its import lives.
public struct BringYourTeachingCommand: View {
    var enabled: Bool
    var open: () -> Void

    public init(enabled: Bool, open: @escaping () -> Void) { self.enabled = enabled; self.open = open }

    public var body: some View {
        if PrototypeImport.folderExists() {
            Button("Bring Your Teaching…", action: open).disabled(!enabled)
        }
    }
}
