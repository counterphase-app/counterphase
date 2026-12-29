// Podcast player (docs/proposals/2026-12-07-podcast-player-fable.md §5): positions per episode, speed per show and the
// chapters fetched for an episode. Tables from migration "podcast-1". Local only; nothing here leaves the Mac.

import CounterphaseCore
import Foundation
import GRDB

/// Where one episode stands. Enough to bring the mini-player back after a relaunch without the feed item.
public struct EpisodeProgress: Sendable, Hashable {
    /// The episode's knowledge key ("feed:<feed>:<item>").
    public var ref: String
    /// Seconds from the start.
    public var position: Double
    /// Seconds, once known (the feed's, then AVPlayer's).
    public var duration: Double?
    /// When the finished rule was met; a finished episode starts from the top if played again.
    public var finished: Date?
    /// Last played (paused, stopped, saved while playing).
    public var played: Date
    public var feedID: Int64?
    public var title: String
    public var show: String
    public var image: URL?
    public var episode: EpisodeMedia?

    public init(ref: String, position: Double, duration: Double? = nil, finished: Date? = nil, played: Date, feedID: Int64? = nil,
                title: String = "", show: String = "", image: URL? = nil, episode: EpisodeMedia? = nil) {
        self.ref = ref; self.position = position; self.duration = duration; self.finished = finished; self.played = played
        self.feedID = feedID; self.title = title; self.show = show; self.image = image; self.episode = episode
    }

    /// Seconds left, when the length is known and it is not finished.
    public var remaining: Double? {
        guard finished == nil, let duration, duration > 0 else { return nil }
        return max(0, duration - position)
    }

    /// Started and not finished: rows show "32 min left" and a progress line.
    public var isStarted: Bool { finished == nil && position >= 1 }

    /// 0…1 for progress lines.
    public var fraction: Double {
        guard let duration, duration > 0 else { return 0 }
        return finished != nil ? 1 : min(1, max(0, position / duration))
    }
}

/// Chapters and transcript fetched or transcribed for one episode, with their sources.
public struct EpisodeText: Sendable, Hashable {
    public var chapters: [EpisodeChapter]
    public var source: ChapterSource?
    public var transcript: EpisodeTranscript?
    public var fetched: Date
    public init(chapters: [EpisodeChapter], source: ChapterSource?, transcript: EpisodeTranscript? = nil, fetched: Date) {
        self.chapters = chapters; self.source = source; self.transcript = transcript; self.fetched = fetched
    }
}

public enum PodcastStoreLimits {
    /// Positions are kept this long after the last play, unless the episode is saved.
    public static let progressDays = 90
    /// The most `episode_text` keeps per episode (chapters, transcript and summary together).
    public static let textBytes = 2 * 1024 * 1024
}

extension CounterphaseStore {
    // MARK: Positions

    public func episodeProgress(ref: String) throws -> EpisodeProgress? {
        try db.read { try Row.fetchOne($0, sql: "SELECT * FROM episode_progress WHERE ref = ?", arguments: [ref]).map(Self.progress) }
    }

    /// Positions for many episodes at once (rows in a list).
    public func episodeProgress(refs: [String]) throws -> [String: EpisodeProgress] {
        guard !refs.isEmpty else { return [:] }
        return try db.read { db in
            var out: [String: EpisodeProgress] = [:]
            for chunk in stride(from: 0, to: refs.count, by: 400).map({ Array(refs[$0..<min($0 + 400, refs.count)]) }) {
                let marks = Array(repeating: "?", count: chunk.count).joined(separator: ",")
                for r in try Row.fetchAll(db, sql: "SELECT * FROM episode_progress WHERE ref IN (\(marks))", arguments: StatementArguments(chunk)) {
                    let p = Self.progress(r)
                    out[p.ref] = p
                }
            }
            return out
        }
    }

    /// Every stored position, newest play first (for lists that show progress on many rows).
    public func allEpisodeProgress() throws -> [String: EpisodeProgress] {
        try db.read { db in
            Dictionary(try Row.fetchAll(db, sql: "SELECT * FROM episode_progress ORDER BY played DESC LIMIT 2000").map(Self.progress).map { ($0.ref, $0) },
                       uniquingKeysWith: { a, _ in a })
        }
    }

    public func saveEpisodeProgress(_ p: EpisodeProgress) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO episode_progress(ref, position, duration, finished, played, feed_id, title, show, image, episode)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(ref) DO UPDATE SET position = excluded.position, duration = COALESCE(excluded.duration, duration),
                  finished = excluded.finished, played = excluded.played, feed_id = COALESCE(excluded.feed_id, feed_id),
                  title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END,
                  show = CASE WHEN excluded.show <> '' THEN excluded.show ELSE show END,
                  image = COALESCE(excluded.image, image), episode = COALESCE(excluded.episode, episode)
                """, arguments: [p.ref, p.position.isFinite ? max(0, p.position) : 0, p.duration.flatMap { $0.isFinite && $0 > 0 ? $0 : nil },
                                 p.finished.map(Self.seconds), Self.seconds(p.played), p.feedID, p.title, p.show,
                                 p.image?.absoluteString, p.episode?.json])
        }
    }

    /// The unfinished episode played most recently within `days`: the mini-player comes back paused with it.
    public func lastUnfinishedEpisode(within days: Int = 7, now: Date) throws -> EpisodeProgress? {
        let from = Self.seconds(now) - Int64(days) * 86_400
        return try db.read {
            try Row.fetchOne($0, sql: """
                SELECT * FROM episode_progress WHERE finished IS NULL AND played >= ? AND episode IS NOT NULL
                ORDER BY played DESC LIMIT 1
                """, arguments: [from]).map(Self.progress)
        }
    }

    /// Drops positions not played for `progressDays`, unless the episode is still in the Reading list.
    @discardableResult
    public func pruneEpisodeProgress(now: Date) throws -> Int {
        let cutoff = Self.seconds(now) - Int64(PodcastStoreLimits.progressDays) * 86_400
        return try db.write { db in
            try db.execute(sql: """
                DELETE FROM episode_progress WHERE played < ?
                  AND ref NOT IN (SELECT ref FROM saved_item WHERE status = 'saved')
                """, arguments: [cutoff])
            try db.execute(sql: """
                DELETE FROM episode_text WHERE fetched < ?
                  AND ref NOT IN (SELECT ref FROM saved_item WHERE status = 'saved')
                  AND ref NOT IN (SELECT ref FROM episode_progress)
                """, arguments: [cutoff])
            return db.changesCount
        }
    }

    // MARK: Speed per show

    public func showSpeed(feedID: Int64) throws -> Double? {
        try db.read { try Double.fetchOne($0, sql: "SELECT speed FROM feed WHERE id = ?", arguments: [feedID]) }
    }

    public func setShowSpeed(feedID: Int64, _ speed: Double?) throws {
        try db.write { try $0.execute(sql: "UPDATE feed SET speed = ? WHERE id = ?", arguments: [speed, feedID]) }
    }

    // MARK: Chapters & transcripts

    public func episodeText(ref: String) throws -> EpisodeText? {
        try db.read { db in
            guard let r = try Row.fetchOne(db, sql: "SELECT chapters, chapters_source, transcript, transcript_source, fetched FROM episode_text WHERE ref = ?", arguments: [ref])
            else { return nil }
            let chapters = (r["chapters"] as String?).flatMap { try? JSONDecoder().decode([EpisodeChapter].self, from: Data($0.utf8)) } ?? []
            var transcript = EpisodeTranscript.decode(r["transcript"])
            if var t = transcript, let src = (r["transcript_source"] as String?).flatMap(EpisodeTranscriptSource.init(rawValue:)) {
                t.source = src
                transcript = t
            }
            return EpisodeText(chapters: chapters, source: (r["chapters_source"] as String?).flatMap(ChapterSource.init(rawValue:)),
                               transcript: transcript,
                               fetched: Date(timeIntervalSince1970: TimeInterval(r["fetched"] as Int64)))
        }
    }

    public func episodeTranscript(ref: String) throws -> EpisodeTranscript? {
        try episodeText(ref: ref)?.transcript
    }

    /// Stores a transcript for an episode (feed or local), capped to `PodcastStoreLimits.textBytes`.
    public func setEpisodeTranscript(ref: String, _ transcript: EpisodeTranscript, now: Date) throws {
        var trimmed = transcript
        var json = trimmed.json
        while json.utf8.count > PodcastStoreLimits.textBytes, !trimmed.segments.isEmpty {
            trimmed.segments.removeLast(max(1, trimmed.segments.count / 4))
            json = trimmed.json
        }
        try db.write {
            try $0.execute(sql: """
                INSERT INTO episode_text(ref, transcript, transcript_source, fetched) VALUES (?, ?, ?, ?)
                ON CONFLICT(ref) DO UPDATE SET transcript = excluded.transcript, transcript_source = excluded.transcript_source,
                  fetched = excluded.fetched
                """, arguments: [ref, json, trimmed.source.rawValue, Self.seconds(now)])
        }
    }

    public func deleteEpisodeTranscript(ref: String) throws {
        try db.write {
            try $0.execute(sql: "UPDATE episode_text SET transcript = NULL, transcript_source = NULL WHERE ref = ?", arguments: [ref])
        }
    }

    /// Stores the chapters chosen for an episode (empty with no source: "looked, none"). Over the cap, chapters are
    /// dropped from the end until it fits.
    public func setEpisodeChapters(ref: String, _ chapters: [EpisodeChapter], source: ChapterSource?, now: Date) throws {
        var list = chapters
        var json = Self.json(list)
        while json.utf8.count > PodcastStoreLimits.textBytes, !list.isEmpty {
            list.removeLast(max(1, list.count / 4))
            json = Self.json(list)
        }
        try db.write {
            try $0.execute(sql: """
                INSERT INTO episode_text(ref, chapters, chapters_source, fetched) VALUES (?, ?, ?, ?)
                ON CONFLICT(ref) DO UPDATE SET chapters = excluded.chapters, chapters_source = excluded.chapters_source,
                  fetched = excluded.fetched
                """, arguments: [ref, json, source?.rawValue, Self.seconds(now)])
        }
    }

    // MARK: Helpers

    private static func json(_ chapters: [EpisodeChapter]) -> String {
        (try? JSONEncoder().encode(chapters)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
    }

    private static func seconds(_ d: Date) -> Int64 { Int64(d.timeIntervalSince1970) }

    static func progress(_ r: Row) -> EpisodeProgress {
        func date(_ v: Int64?) -> Date? { v.map { Date(timeIntervalSince1970: TimeInterval($0)) } }
        return EpisodeProgress(ref: r["ref"], position: r["position"] ?? 0, duration: r["duration"], finished: date(r["finished"]),
                               played: date(r["played"]) ?? Date(timeIntervalSince1970: 0), feedID: r["feed_id"], title: r["title"] ?? "",
                               show: r["show"] ?? "", image: (r["image"] as String?).flatMap(URL.init(string:)),
                               episode: EpisodeMedia.decode(r["episode"]))
    }
}
