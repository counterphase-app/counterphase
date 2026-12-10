// Settings → Storage (Retention, 3 December 2026): what Counterphase keeps on this Mac, by kind, with its size and a
// Clear for each. Sizes are measured off the main thread. Caches clear after a confirmation; the Reading list and
// knowledge have their own, separately worded buttons and are never part of "Clear caches". Nothing here touches a
// mailbox or a server.

import SwiftUI
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseSpeech
import CounterphaseStore

public enum StorageKind: String, CaseIterable, Identifiable, Sendable {
    case mail, feeds, transcripts, images, articles, builtInModel, gliner, speechModel, logs, readingList, knowledge
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .mail: "Mail copies"
        case .feeds: "Feed items"
        case .transcripts: "Podcast transcripts"
        case .images: "Feed pictures and icons"
        case .articles: "Article caches"
        case .builtInModel: "Built-in model"
        case .gliner: "Sorting model (GLiNER)"
        case .speechModel: "Speech model (Parakeet)"
        case .logs: "Logs"
        case .readingList: "Reading list"
        case .knowledge: "Knowledge and summaries"
        }
    }

    /// What it is, and what Clear does.
    public var detail: String {
        switch self {
        case .mail: "Mail kept for reading here. Clear removes copies of mail that left your inbox and of read mail outside Counterphase's lists. Your mailbox keeps everything."
        case .feeds: "Items from the feeds you follow. Clear removes them; saved items and your Reading list stay, and feeds fill again on the next refresh."
        case .transcripts: "Podcast transcripts fetched from feeds or created on this Mac. Clear removes them and any temporary audio files; you can transcribe an episode again any time."
        case .images: "Pictures and site icons shown in Feeds. They download again when needed."
        case .articles: "Pictures the reader kept for articles and mail. They download again when needed."
        case .builtInModel: "The assistant model that runs on this Mac. After Clear, download it again in Settings → AI & Usage to use it."
        case .gliner: "The sorting model that runs on this Mac. After Clear, download it again in Settings → AI & Usage to use it."
        case .speechModel: "Parakeet for voice dictation, as Counterphase downloaded it. Copies other apps keep are not counted or touched. After Remove, download it again in Settings → AI & Usage → Voice dictation."
        case .logs: "The sync history and the content-free record of changes made to your mailbox."
        case .readingList: "What you saved to read, watch or listen to later, with its text."
        case .knowledge: "What Counterphase learnt about the people, writers and topics you care about, and the summaries it wrote."
        }
    }

    /// Your own things: never in "Clear caches", and their button says what goes.
    public var isYours: Bool { self == .readingList || self == .knowledge }

    /// The Clear button's title.
    public var clearTitle: String {
        switch self {
        case .readingList: "Empty Reading list…"
        case .knowledge: "Forget knowledge…"
        case .builtInModel, .gliner, .speechModel: "Remove"
        default: "Clear"
        }
    }

    /// The confirmation question.
    public var question: String {
        switch self {
        case .readingList: "Delete everything in your Reading list from this Mac?"
        case .knowledge: "Forget everything Counterphase learnt, and its summaries?"
        case .builtInModel, .gliner, .speechModel: "Remove \(title.lowercased()) from this Mac?"
        default: "Clear \(title.lowercased())?"
        }
    }
}

/// The folders measured and cleared. The app passes `.live`; tests pass temporary folders; `.none` measures only the
/// store.
public struct StorageLocations: Sendable {
    public var feedImages: [URL]
    public var articles: [URL]
    public var builtInModel: URL?
    public var gliner: URL?
    /// Counterphase's own Parakeet download (never another app's copy).
    public var speechModel: URL?
    public var tempAudioDirectory: URL?

    public init(feedImages: [URL] = [], articles: [URL] = [], builtInModel: URL? = nil, gliner: URL? = nil, speechModel: URL? = nil,
                tempAudioDirectory: URL? = nil) {
        self.feedImages = feedImages; self.articles = articles; self.builtInModel = builtInModel; self.gliner = gliner
        self.speechModel = speechModel; self.tempAudioDirectory = tempAudioDirectory
    }

    public static let none = StorageLocations()

    public static var live: StorageLocations {
        StorageLocations(feedImages: [FeedImageStore.defaultFolder, FeedIconStore.defaultFolder].compactMap { $0 },
                         articles: [FocusImageStore.defaultFolder].compactMap { $0 },
                         builtInModel: try? BuiltInModel.downloader().directory,
                         gliner: try? GLiNERModelStore.applicationSupport().directory,
                         speechModel: ParakeetModel.isSupported ? (try? ParakeetInstaller.applicationSupport().directory) : nil,
                         tempAudioDirectory: FileManager.default.temporaryDirectory)
    }

    func folders(_ kind: StorageKind) -> [URL] {
        switch kind {
        case .images: feedImages
        case .articles: articles
        case .builtInModel: builtInModel.map { [$0] } ?? []
        case .gliner: gliner.map { [$0] } ?? []
        case .speechModel: speechModel.map { [$0] } ?? []
        default: []
        }
    }
}

public struct StorageEntry: Identifiable, Sendable, Hashable {
    public var kind: StorageKind
    public var bytes: Int64
    public var id: String { kind.rawValue }
}

public struct StorageSnapshot: Sendable, Hashable {
    public var entries: [StorageEntry]
    /// The rest of the database: the search index, settings and free pages.
    public var other: Int64
    public var total: Int64 { entries.reduce(other) { $0 + $1.bytes } }
    public func bytes(_ kind: StorageKind) -> Int64 { entries.first { $0.kind == kind }?.bytes ?? 0 }
}

public enum StorageReport {
    /// Tables per kind; their content (every column, as stored) counts.
    static func tables(_ kind: StorageKind) -> [String] {
        switch kind {
        case .mail: ["body"]
        case .feeds: ["feed_item"]
        case .transcripts: ["episode_text"]
        case .readingList: ["saved_item"]
        case .knowledge: ["know_record", "know_revision", "item_mention", "know_decision", "know_judgement", "knowledge_save",
                          "summary", "summary_r2b", "deep_summary"]
        case .logs: ["write_log", "sync_run"]
        case .images, .articles, .builtInModel, .gliner, .speechModel: []
        }
    }

    /// Measures everything. Reads the store and walks the folders: call it off the main thread.
    public static func measure(_ store: CounterphaseStore, locations: StorageLocations) -> StorageSnapshot {
        var entries: [StorageEntry] = []
        var inStore: Int64 = 0
        let file: Int64 = (try? store.db.read { databaseFileBytes($0) }) ?? 0
        for kind in StorageKind.allCases {
            var bytes: Int64 = 0
            let tables = tables(kind)
            if !tables.isEmpty {
                bytes = (try? store.db.read { db in try tables.reduce(Int64(0)) { $0 + (try tableBytes(db, $1)) } }) ?? 0
                inStore += bytes
            }
            for folder in locations.folders(kind) { bytes += folderBytes(folder) }
            if kind == .transcripts, let tmp = locations.tempAudioDirectory {
                bytes += tempAudioBytes(in: tmp)
            }
            if kind == .builtInModel && locations.builtInModel == nil { continue }
            if kind == .gliner && locations.gliner == nil { continue }
            if kind == .speechModel && locations.speechModel == nil { continue }
            entries.append(StorageEntry(kind: kind, bytes: bytes))
        }
        return StorageSnapshot(entries: entries, other: max(0, file - inStore))
    }

    /// The content of one table: every column's stored bytes. Zero when the table does not exist.
    static func tableBytes(_ db: Database, _ table: String) throws -> Int64 {
        let columns = try String.fetchAll(db, sql: "SELECT name FROM pragma_table_info(?)", arguments: [table])
        guard !columns.isEmpty else { return 0 }
        let sum = columns.map { "COALESCE(length(CAST(\"\($0)\" AS BLOB)), 0)" }.joined(separator: " + ")
        return try Int64.fetchOne(db, sql: "SELECT COALESCE(SUM(\(sum)), 0) FROM \"\(table)\"") ?? 0
    }

    /// The database file with its write-ahead log; zero in memory.
    static func databaseFileBytes(_ db: Database) -> Int64 {
        guard let path = try? String.fetchOne(db, sql: "SELECT file FROM pragma_database_list WHERE name = 'main'"), !path.isEmpty else {
            let pages = (try? Int64.fetchOne(db, sql: "PRAGMA page_count")) ?? 0
            let size = (try? Int64.fetchOne(db, sql: "PRAGMA page_size")) ?? 0
            return pages * size
        }
        return [path, path + "-wal", path + "-shm"].reduce(Int64(0)) { $0 + fileBytes(URL(fileURLWithPath: $1)) }
    }

    static func fileBytes(_ url: URL) -> Int64 {
        Int64((try? url.resourceValues(forKeys: [.totalFileAllocatedSizeKey, .fileSizeKey])).flatMap { $0.totalFileAllocatedSize ?? $0.fileSize } ?? 0)
    }

    /// Everything under a folder (allocated size); zero when it is missing.
    public static func folderBytes(_ url: URL) -> Int64 {
        let keys: [URLResourceKey] = [.isRegularFileKey, .totalFileAllocatedSizeKey, .fileSizeKey]
        guard let e = FileManager.default.enumerator(at: url, includingPropertiesForKeys: keys) else { return 0 }
        var total: Int64 = 0
        for case let f as URL in e {
            guard let v = try? f.resourceValues(forKeys: Set(keys)), v.isRegularFile == true else { continue }
            total += Int64(v.totalFileAllocatedSize ?? v.fileSize ?? 0)
        }
        return total
    }

    /// Any orphaned temporary podcast audio files left behind by an interrupted transcription.
    /// Strictly regular files only (never symlinks or directories).
    static func tempAudioFiles(in folder: URL) -> [URL] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey]
        guard let items = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys)) else { return [] }
        return items.filter { url in
            guard url.lastPathComponent.hasPrefix("counterphase-podcast-") else { return false }
            guard let vals = try? url.resourceValues(forKeys: keys) else { return false }
            return vals.isRegularFile == true && vals.isSymbolicLink != true
        }
    }

    static func tempAudioBytes(in folder: URL) -> Int64 {
        tempAudioFiles(in: folder).reduce(Int64(0)) { $0 + fileBytes($1) }
    }

    /// "1.2 GB", "340 MB", "Empty".
    public static func format(_ bytes: Int64) -> String {
        bytes <= 0 ? "Empty" : ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

public enum StorageCleaner {
    /// The kinds "Clear caches" clears (never the Reading list, knowledge or the models).
    public static let caches: [StorageKind] = [.mail, .feeds, .transcripts, .images, .articles, .logs]

    /// Clears one kind. Off the main thread. Mail copies keep pinned and unread mail, mail in the Reading list and
    /// mail inside Counterphase's lists; feed items keep saved, Reading list and kept items.
    public static func clear(_ kind: StorageKind, store: CounterphaseStore, locations: StorageLocations, now: Date, vacuum: Bool = true) throws {
        switch kind {
        case .mail:
            _ = try store.pruneBodies()
            let cutoff = Int64(now.timeIntervalSince1970) - Int64(MailRetention.days(store) * 86_400)
            try store.db.write { db in
                try db.execute(sql: """
                    DELETE FROM body WHERE msg_id IN (SELECT id FROM message WHERE ts < ?)
                      AND msg_id NOT IN (SELECT mail_id FROM saved_item WHERE status = 'saved' AND mail_id IS NOT NULL)
                      AND msg_id NOT IN (SELECT msg_id FROM location WHERE flags LIKE '%\\Flagged%' OR flags NOT LIKE '%\\Seen%')
                    """, arguments: [cutoff])
            }
        case .feeds:
            try store.db.write { db in
                try db.execute(sql: "DELETE FROM feed_item AS i WHERE NOT \(FeedRetention.keptSQL)", arguments: [Int64(now.timeIntervalSince1970)])
                // Fetched again in full on the next refresh (no "not modified" answer from what was cleared).
                try db.execute(sql: "UPDATE feed SET etag = NULL, last_modified = NULL, fetched = NULL")
            }
        case .transcripts:
            try store.db.write { db in
                if try db.tableExists("episode_text") {
                    try db.execute(sql: "UPDATE episode_text SET transcript = NULL, transcript_source = NULL")
                    try db.execute(sql: "DELETE FROM episode_text WHERE chapters IS NULL AND transcript IS NULL AND summary IS NULL")
                }
            }
            if let tmp = locations.tempAudioDirectory {
                for file in StorageReport.tempAudioFiles(in: tmp) {
                    try? FileManager.default.removeItem(at: file)
                }
            }
        case .readingList:
            try store.db.write { try $0.execute(sql: "DELETE FROM saved_item") }
            _ = try store.pruneBodies()
        case .knowledge, .logs:
            try store.db.write { db in
                for t in StorageReport.tables(kind) where try db.tableExists(t) { try db.execute(sql: "DELETE FROM \"\(t)\"") }
            }
        case .images, .articles, .builtInModel, .gliner, .speechModel:
            for folder in locations.folders(kind) where FileManager.default.fileExists(atPath: folder.path) {
                if kind == .builtInModel || kind == .gliner || kind == .speechModel {
                    try FileManager.default.removeItem(at: folder)
                } else {
                    for f in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] {
                        try? FileManager.default.removeItem(at: f)
                    }
                }
            }
        }
        if vacuum, !StorageReport.tables(kind).isEmpty { try? store.db.vacuum() }
    }
}

// MARK: - The pane

@MainActor @Observable
final class StorageModel {
    var snapshot: StorageSnapshot?
    var measuring = false
    var clearing: StorageKind?
    var confirming: StorageKind?
    var confirmingCaches = false

    func measure(_ store: CounterphaseStore, _ locations: StorageLocations) async {
        measuring = true
        snapshot = await Task.detached(priority: .utility) { StorageReport.measure(store, locations: locations) }.value
        measuring = false
    }

    func clear(_ kinds: [StorageKind], settings: SettingsModel) async {
        let store = settings.store, locations = settings.services.storage, now = settings.services.now()
        confirming = nil; confirmingCaches = false
        clearing = kinds.first
        let failed = await Task.detached(priority: .utility) { () -> [StorageKind] in
            let failed = kinds.filter { k in (try? StorageCleaner.clear(k, store: store, locations: locations, now: now, vacuum: false)) == nil }
            if kinds.contains(where: { !StorageReport.tables($0).isEmpty && !failed.contains($0) }) {
                try? store.db.vacuum()
            }
            return failed
        }.value
        clearing = nil
        settings.notice = failed.isEmpty ? (kinds.count == 1 ? "\(kinds[0].title) cleared." : "Caches cleared.")
            : "Could not clear \(failed.map { $0.title.lowercased() }.joined(separator: ", "))."
        if kinds.contains(where: { $0 == .builtInModel || $0 == .gliner }) { settings.services.modelsChanged() }
        if kinds.contains(.speechModel) {
            await ParakeetRuntime.shared.unload()
            await SpeechModelManager.shared.refresh()
        }
        // What was cleared also lives in memory and on the screens (5 December 2026): the runtime drops its copies and
        // reads the affected screens again. Without a runtime (tests, previews) the old signal stands.
        if let cleared = settings.services.storageCleared {
            cleared(kinds)
        } else if kinds.contains(where: { [.feeds, .readingList, .knowledge, .mail].contains($0) }) {
            settings.services.preferencesChanged()
        }
        await measure(store, locations)
    }
}

struct StoragePane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    var embedded = false
    @State private var storage = StorageModel()

    var body: some View {
        if !embedded {
            GuidedTitle(symbol: "internaldrive", title: "Storage",
                        subtitle: "What Counterphase keeps on this Mac. Clearing never touches your mailbox or your feeds' sites.", tint: tint)
        }
        GuidedCard {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("On this Mac").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                Spacer(minLength: 8)
                Text(storage.snapshot.map { StorageReport.format($0.total) } ?? "Measuring…")
                    .font(.system(size: 14, weight: .semibold).monospacedDigit()).foregroundStyle(p.ink)
            }
            HStack(spacing: 8) {
                if storage.confirmingCaches {
                    Text("Clear mail copies, feed items, podcast transcripts, pictures, article caches and logs?").font(.system(size: 13, weight: .medium))
                        .foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
                    PillButton("Clear", primary: p.overdue) { Task { await storage.clear(StorageCleaner.caches, settings: model) } }
                    PillButton("Cancel") { storage.confirmingCaches = false }
                } else {
                    PillButton("Clear caches…") { storage.confirming = nil; storage.confirmingCaches = true }
                        .help("Mail copies, feed items, podcast transcripts, pictures, article caches and logs. Keeps your Reading list, everything Counterphase learnt, and models.")
                    GuidedNote("Keeps your Reading list, everything Counterphase learnt, and models.")
                }
                Spacer(minLength: 0)
            }
        }
        .settingAnchor("privacy.clearCaches")
        GuidedCard {
            ForEach(rows(yours: false)) { entry in row(entry) }
        }
        GuidedCard {
            InfoHeading("Yours", info: "Things you chose to keep. They are never part of Clear caches.", tint: tint)
            ForEach(rows(yours: true)) { entry in row(entry) }
        }
        .task { await storage.measure(model.store, model.services.storage) }
    }

    private func rows(yours: Bool) -> [StorageEntry] {
        let list = storage.snapshot?.entries
            ?? StorageKind.allCases.filter { k in
                (k != .builtInModel || model.services.storage.builtInModel != nil) && (k != .gliner || model.services.storage.gliner != nil)
                    && (k != .speechModel || model.services.storage.speechModel != nil)
            }.map { StorageEntry(kind: $0, bytes: -1) }
        return list.filter { $0.kind.isYours == yours }
    }

    @ViewBuilder private func row(_ entry: StorageEntry) -> some View {
        let k = entry.kind
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(k.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                Spacer(minLength: 8)
                Text(entry.bytes < 0 ? "…" : StorageReport.format(entry.bytes))
                    .font(.system(size: 13).monospacedDigit()).foregroundStyle(p.dim).lineLimit(1).fixedSize()
                if storage.clearing == k {
                    ProgressView().controlSize(.small)
                } else if storage.confirming != k {
                    PillButton(k.clearTitle, compact: true) { storage.confirmingCaches = false; storage.confirming = k }
                        .disabled(entry.bytes == 0)
                }
            }
            Text(k.detail).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            if storage.confirming == k {
                HStack(spacing: 8) {
                    Text(k.question).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
                    PillButton(k.isYours ? "Delete" : k.clearTitle == "Remove" ? "Remove" : "Clear", primary: p.overdue) {
                        Task { await storage.clear([k], settings: model) }
                    }
                    PillButton("Cancel") { storage.confirming = nil }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.vertical, 2)
    }
}
