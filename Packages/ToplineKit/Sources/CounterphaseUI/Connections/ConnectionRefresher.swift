// R3-C: fetches the built-in connections that are due, at their own pace (Telegram hourly),
// with backoff when the service refuses (403/429/5xx, honouring Retry-After). Backoff state lives in the
// `connection_state` table (migration "r3c-connections"). Items go into `feed_item` through `FeedStore.record`, then
// the same classifier floor as every feed runs on them.

import Foundation
import GRDB
import CounterphaseStore

public struct ConnectionState: Sendable, Equatable {
    public var nextAt: Date
    public var failures: Int
    public var status: String?
}

public struct ConnectionStore: Sendable {
    public let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    public func state(_ feedID: Int64) throws -> ConnectionState {
        try db.read { db in
            let r = try Row.fetchOne(db, sql: "SELECT * FROM connection_state WHERE feed_id = ?", arguments: [feedID])
            return ConnectionState(nextAt: Date(timeIntervalSince1970: TimeInterval((r?["next_at"] as Int64?) ?? 0)),
                                   failures: r?["failures"] ?? 0, status: r?["status"])
        }
    }

    public func setState(_ feedID: Int64, _ s: ConnectionState) throws {
        try db.write { db in
            try db.execute(sql: """
                INSERT INTO connection_state(feed_id, next_at, failures, status) VALUES (?, ?, ?, ?)
                ON CONFLICT(feed_id) DO UPDATE SET next_at = excluded.next_at, failures = excluded.failures, status = excluded.status
                """, arguments: [feedID, Int64(s.nextAt.timeIntervalSince1970), s.failures, s.status])
        }
    }

    /// Drops unseen entries missing from the latest result set. Seen entries stay until retention prunes them.
    public func keepOnly(_ guids: [String], feedID: Int64) throws {
        try db.write { db in
            let marks = guids.map { _ in "?" }.joined(separator: ",")
            let sql = guids.isEmpty
                ? "DELETE FROM feed_item WHERE feed_id = ? AND seen = 0"
                : "DELETE FROM feed_item WHERE feed_id = ? AND seen = 0 AND guid NOT IN (\(marks))"
            try db.execute(sql: sql, arguments: StatementArguments([feedID] as [any DatabaseValueConvertible] + guids))
        }
    }
}

public struct ConnectionRefresher: Sendable {
    public var store: CounterphaseStore
    public var http: any ConnectionHTTP
    public var sources: [BuiltInConnection: any ConnectionSource]
    /// Backoff never waits longer than this.
    public static let maxBackoff: TimeInterval = 24 * 60 * 60

    public init(store: CounterphaseStore, http: any ConnectionHTTP = URLSessionConnectionHTTP()) {
        self.store = store
        self.http = http
        self.sources = [.telegramChannel: TelegramChannelSource()]
    }

    /// The feeds that would be fetched now.
    public func due(now: Date) -> [(feed: FeedSource, kind: BuiltInConnection, name: String)] {
        let hosts = Set(FeedStore.allowedHosts(store))
        let states = ConnectionStore(store.db)
        let list = (try? FeedStore(store.db).feeds()) ?? []
        return list.compactMap { f in
            guard !f.muted, let c = ConnectionAddress.connection(of: f.url), hosts.contains(c.kind.host) else { return nil }
            let s = (try? states.state(f.id)) ?? ConnectionState(nextAt: .distantPast, failures: 0)
            guard now >= s.nextAt else { return nil }
            if let at = f.fetched, now.timeIntervalSince(at) < c.kind.minimumInterval, s.failures == 0 { return nil }
            return (f, c.kind, c.name)
        }
    }

    /// Fetches what is due, one request at a time. A host that refuses stops its other feeds for this round and
    /// pushes them back too. Returns how many feeds were fetched.
    @discardableResult
    public func refresh(now: Date) async -> Int {
        let feeds = FeedStore(store.db)
        let states = ConnectionStore(store.db)
        var refused: [String: Date] = [:]
        var fetched = 0
        for (f, kind, name) in due(now: now) {
            let old = (try? states.state(f.id)) ?? ConnectionState(nextAt: .distantPast, failures: 0)
            if let until = refused[kind.host] {
                try? states.setState(f.id, ConnectionState(nextAt: until, failures: old.failures, status: Self.notResponding))
                continue
            }
            guard let source = sources[kind] else { continue }
            do {
                let parsed = try await source.fetch(f.url, name: name, http: http)
                try feeds.record(parsed, feedID: f.id, now: now)
                try states.setState(f.id, ConnectionState(nextAt: now, failures: 0, status: nil))
                fetched += 1
            } catch {
                let (next, message) = Self.backoff(error, kind: kind, failures: old.failures + 1, now: now)
                if case ConnectionError.notResponding = error { refused[kind.host] = next }
                try? states.setState(f.id, ConnectionState(nextAt: next, failures: old.failures + 1, status: message))
                try? feeds.recordFailure(f.id, message, now: now)
            }
        }
        if fetched > 0 { await FeedRefresher(store: store).floor() }
        return fetched
    }

    /// When to try again and what Settings says. Refusals double the wait from the connection's own interval,
    /// honour Retry-After, and stop at a day; a missing channel is retried daily.
    static func backoff(_ error: any Error, kind: BuiltInConnection, failures: Int, now: Date) -> (Date, String) {
        switch error {
        case ConnectionError.notResponding(_, let retryAfter):
            let doubled = kind.minimumInterval * pow(2, Double(max(0, failures - 1)))
            let wait = min(max(doubled, retryAfter ?? 0, kind.minimumInterval), maxBackoff)
            return (now.addingTimeInterval(wait), notResponding)
        case ConnectionError.notFound:
            return (now.addingTimeInterval(maxBackoff), "This channel has no public preview (it may be private or renamed)")
        case ConnectionError.tooLarge:
            return (now.addingTimeInterval(maxBackoff), "The page was larger than 3 MB, so it was not read")
        default:
            return (now.addingTimeInterval(kind.minimumInterval), "Could not read it this time; Counterphase will try again later")
        }
    }

    static let notResponding = "Telegram isn't responding; Counterphase will try again later"
}
