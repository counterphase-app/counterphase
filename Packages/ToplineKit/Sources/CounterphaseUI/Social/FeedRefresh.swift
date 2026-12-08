// Refreshing Feeds by hand (3 December 2026). ⌘R or the ↻ beside search fetches every feed now, without the
// 30-minute age rule, but never a site that asked Counterphase to wait: a 429 or 503 puts its host on a backoff that
// doubles from 15 minutes to a day, or follows the site's Retry-After when that is longer (up to a week). The backoff
// is kept in the store (`feeds.hostBackoff`), so a relaunch does not knock again. Telegram channels keep their own pace and backoff (ConnectionRefresher.swift).
//
// What a refresh brings in shows as "N new" over the top of the list while the reader is scrolled down, so nothing
// moves under them; clicking the pill shows them and scrolls up (as Mail's arrivals, Mail/MailArrivals.swift).

import Foundation
import CounterphaseStore

/// A site refused a feed request and may have said for how long.
public enum FeedHTTPError: Error, Sendable, Equatable {
    case refused(status: Int, retryAfter: TimeInterval?)

    /// Retry-After as seconds or an HTTP date; nil when absent or unreadable.
    public static func retryAfter(_ value: String?, now: Date) -> TimeInterval? {
        guard let v = value?.trimmingCharacters(in: .whitespaces), !v.isEmpty else { return nil }
        if let s = TimeInterval(v) { return max(0, s) }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return f.date(from: v).map { max(0, $0.timeIntervalSince(now)) }
    }

    /// The statuses that mean "slow down" for the whole host.
    public static func isRefusal(_ status: Int) -> Bool { status == 429 || status == 503 }
}

/// Hosts that asked Counterphase to wait, kept in the store.
public struct FeedHostBackoff: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable {
        public var until: Date
        public var failures: Int
    }

    public static let key = "feeds.hostBackoff"
    /// The first wait after a refusal; each refusal in a row doubles it.
    public static let base: TimeInterval = 15 * 60
    /// Doubling stops here.
    public static let longest: TimeInterval = 24 * 60 * 60
    /// A Retry-After longer than this is read as this.
    public static let longestRetryAfter: TimeInterval = 7 * 24 * 60 * 60

    public var hosts: [String: Entry] = [:]

    public init(hosts: [String: Entry] = [:]) { self.hosts = hosts }

    /// Until when the host waits, if it does now.
    public func waiting(_ host: String, now: Date) -> Date? {
        guard let e = hosts[host], e.until > now else { return nil }
        return e.until
    }

    /// A refusal: the wait doubles from `base`, at least the site's Retry-After. Returns when the host may be asked again.
    @discardableResult
    public mutating func refused(_ host: String, retryAfter: TimeInterval?, now: Date) -> Date {
        let failures = (hosts[host]?.failures ?? 0) + 1
        let doubled = min(Self.base * pow(2, Double(failures - 1)), Self.longest)
        let wait = max(doubled, min(retryAfter ?? 0, Self.longestRetryAfter))
        let until = now.addingTimeInterval(wait)
        hosts[host] = Entry(until: until, failures: failures)
        return until
    }

    /// An answer: the host is trusted again.
    public mutating func answered(_ host: String) { hosts[host] = nil }

    public static func load(_ store: CounterphaseStore) -> FeedHostBackoff {
        ((try? store.setting(key, as: FeedHostBackoff.self)) ?? nil) ?? FeedHostBackoff()
    }

    public func save(_ store: CounterphaseStore) { try? store.setSetting(Self.key, json: self) }
}

/// What one pass did: how many feeds were read, and which hosts are waiting (and until when).
public struct FeedRefreshReport: Sendable, Equatable {
    public var fetched = 0
    public var waiting: [String: Date] = [:]

    public init(fetched: Int = 0, waiting: [String: Date] = [:]) { self.fetched = fetched; self.waiting = waiting }

    /// The quiet line after a refresh by hand.
    public func notice(timeZone: TimeZone = .current) -> String {
        guard let until = waiting.values.max() else { return "Feeds are up to date." }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = timeZone
        f.dateFormat = "HH:mm"
        let n = waiting.count
        let sites = n == 1 ? "\(waiting.keys.first!) asked" : "\(n) sites asked"
        return "Feeds are up to date; \(sites) Counterphase to wait, so they are tried again after \(f.string(from: until))."
    }
}

/// Items a refresh brought in while the reader was scrolled down: kept off the list behind "N new" until clicked.
public struct FeedArrivals: Sendable, Equatable {
    /// Ids the list has shown (or accepted) at least once. Only grows.
    private(set) var known: Set<Int64> = []
    private(set) var primed = false
    /// New ids behind the pill, in arrival order.
    public private(set) var buffered: [Int64] = []

    public init() {}

    /// The pill's count.
    public var count: Int { buffered.count }
    public var hidden: Set<Int64> { Set(buffered) }

    /// A load from the store. The first only learns what is there. Later ones: ids never shown wait behind the pill
    /// unless `inPlace` (the list is at its top) and nothing waits already (once a pill shows, later ones join it).
    public mutating func receive(_ ids: [Int64], inPlace: Bool) {
        let present = Set(ids)
        buffered.removeAll { !present.contains($0) }
        guard primed else { known = present; primed = true; return }
        let fresh = ids.filter { !known.contains($0) && !buffered.contains($0) }
        if inPlace && buffered.isEmpty { known.formUnion(fresh) } else { buffered += fresh }
        known.formUnion(present.subtracting(buffered))
    }

    /// The pill was clicked (or an item behind it was asked for): everything shows.
    public mutating func merge() {
        known.formUnion(buffered)
        buffered = []
    }
}
