// Fetches the top bar's networked chips, politely. Nothing is asked of a site before it has your OK. Each chip
// refreshes at its own pace (its kind's interval, or the source's next publication), waits a moment after an edit
// (settings save on every keystroke) and drops an answer for a chip that has since changed. Answers are kept in the
// store with their ETag, so the bar shows the last good value at launch and offline, with its age on hover.
// Backoff: a failed fetch waits 2, 4, 8… minutes up to six hours; a server's Retry-After (seconds or an HTTP date) is
// kept per host, survives relaunches and is never shortened, not even by Refresh now.

import Foundation
import CounterphaseCore
import CounterphaseStore

/// What the board keeps between launches.
public struct ChipCache: Codable, Sendable, Hashable {
    public static let key = "brief.chips.cache"
    public var readings: [String: ChipReading] = [:]
    /// host → no request before this (from the server's Retry-After).
    public var hostRetryAt: [String: Date] = [:]
    public init(readings: [String: ChipReading] = [:], hostRetryAt: [String: Date] = [:]) { self.readings = readings; self.hostRetryAt = hostRetryAt }
}

public enum RetryAfter {
    /// Retry-After as delta-seconds ("120") or an HTTP date ("Wed, 21 Oct 2026 07:28:00 GMT"; RFC 850 and asctime too).
    public static func parse(_ header: String?, now: Date) -> Date? {
        guard let h = header?.trimmingCharacters(in: .whitespaces), !h.isEmpty else { return nil }
        if let s = Double(h), s >= 0 { return now.addingTimeInterval(s) }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        for format in ["EEE, dd MMM yyyy HH:mm:ss zzz", "EEEE, dd-MMM-yy HH:mm:ss zzz", "EEE MMM d HH:mm:ss yyyy"] {
            f.dateFormat = format
            if let d = f.date(from: h) { return d }
        }
        return nil
    }

    /// The local backoff after `failures` failures: 2, 4, 8… minutes, at most six hours.
    public static func backoff(_ failures: Int) -> TimeInterval {
        min(6 * 3600, 120 * pow(2, Double(max(0, failures - 1))))
    }
}

@MainActor
public final class ChipBoard {
    public private(set) var cache: ChipCache
    public var readings: [String: ChipReading] { cache.readings }
    /// Called after every change to the readings; the runtime pushes them to the Brief.
    public var onChange: () -> Void = {}

    /// Nil: never fetch (tests, previews); cached values still show.
    let http: (any ConnectionHTTP)?
    let keys: any ChipKeyReading
    let now: @MainActor () -> Date
    let calendar: Calendar
    let save: (@MainActor (ChipCache) -> Void)?
    let debounce: Duration
    private var specs: [BriefChipSpec] = []
    private var consented: Set<String> = []
    private var inFlight: Set<String> = []
    private var tasks: [UUID: Task<Void, Never>] = [:]

    public init(http: (any ConnectionHTTP)?, keys: any ChipKeyReading = NoChipKeys(), calendar: Calendar = .current,
                now: @escaping @MainActor () -> Date = { Date() }, cache: ChipCache = ChipCache(),
                save: (@MainActor (ChipCache) -> Void)? = nil, debounce: Duration = .milliseconds(800)) {
        self.http = http; self.keys = keys; self.calendar = calendar; self.now = now; self.cache = cache; self.save = save
        self.debounce = debounce
    }

    /// The store-backed board: the last cache read at once, every change written back.
    public static func stored(in store: CounterphaseStore, http: (any ConnectionHTTP)?, keys: any ChipKeyReading, calendar: Calendar,
                              now: @escaping @MainActor () -> Date) -> ChipBoard {
        let cache = (try? store.setting(ChipCache.key, as: ChipCache.self)) ?? ChipCache()
        return ChipBoard(http: http, keys: keys, calendar: calendar, now: now, cache: cache) { c in
            try? store.setSetting(ChipCache.key, json: c)
        }
    }

    /// The chips in force and the hosts you allowed. Readings for chips no longer on the bar are dropped; new or edited
    /// chips are fetched after a short pause.
    public func update(specs: [BriefChipSpec], consented: Set<String>) {
        let changed = specs != self.specs || consented != self.consented
        self.specs = specs
        self.consented = consented
        let ids = Set(specs.map(\.id))
        let before = cache.readings.count
        cache.readings = cache.readings.filter { ids.contains($0.key) }
        if cache.readings.count != before { persist() }
        if changed { refresh(debounced: true) }
    }

    /// Fetches every chip that is due. `force` (Refresh now, Sync Now) skips the chip's own interval and local backoff,
    /// never a server's Retry-After.
    public func refresh(force: Set<String> = [], debounced: Bool = false) {
        for spec in specs where shouldFetch(spec, force: force.contains(spec.id)) {
            let id = spec.id
            inFlight.insert(id)
            track { [weak self] in
                guard let self else { return }
                if debounced { try? await Task.sleep(for: self.debounce) }
                defer { self.inFlight.remove(id) }
                guard self.specs.contains(where: { $0.id == id }), self.isAllowed(spec) else { return }
                await self.fetch(spec)
            }
        }
    }

    public func refreshNow(_ id: String) { refresh(force: [id]) }

    /// After "Wipe all data": nothing cached, no host deadlines.
    public func reset() {
        cache = ChipCache()
        onChange()
    }

    /// Waits for every fetch in flight. For tests.
    public func waitUntilIdle() async {
        while let t = tasks.values.first { await t.value }
    }

    // MARK: Rules

    func chip(_ spec: BriefChipSpec) -> (any NetworkBriefChip)? {
        BriefChipRegistry.make(spec, calendar: calendar, keys: keys) as? any NetworkBriefChip
    }

    /// Every host this chip needs has your OK.
    func isAllowed(_ spec: BriefChipSpec) -> Bool { !spec.hosts.isEmpty && spec.hosts.allSatisfy(consented.contains) }

    func shouldFetch(_ spec: BriefChipSpec, force: Bool) -> Bool {
        guard http != nil, spec.problem == nil, !inFlight.contains(spec.id), isAllowed(spec), let chip = chip(spec), chip.request(now: now()) != nil else { return false }
        let t = now()
        for h in spec.hosts { if let until = cache.hostRetryAt[h], until > t { return false } }
        if force { return true }
        let r = cache.readings[spec.id]
        if let until = r?.retryAt, until > t { return false }
        guard let r, let at = r.fetchedAt, r.value != nil else { return true }
        let due = r.value?.nextRefresh ?? at.addingTimeInterval(chip.refreshInterval ?? 3600)
        return t >= due
    }

    // MARK: Fetch

    func fetch(_ spec: BriefChipSpec) async {
        guard let http, let chip = chip(spec), let req = chip.request(now: now()) else { return }
        var headers = req.headers
        if let tag = cache.readings[spec.id]?.etag { headers["If-None-Match"] = tag }
        let host = spec.hosts.first ?? ""
        let result: Result<ConnectionHTTPResponse, any Error>
        do { result = .success(try await http.get(req.url, headers: headers)) } catch { result = .failure(error) }
        // The chip changed or left the bar while we waited: drop the answer.
        guard specs.contains(where: { $0.id == spec.id }) else { return }
        let t = now()
        var r = cache.readings[spec.id] ?? ChipReading()
        switch result {
        case .failure:
            fail(&r, "offline or the site did not answer", at: t)
        case .success(let resp):
            if let after = RetryAfter.parse(resp.header("retry-after"), now: t), [429, 503, 403].contains(resp.status) || resp.status >= 500 {
                cache.hostRetryAt[host] = max(cache.hostRetryAt[host] ?? .distantPast, after)
            }
            switch resp.status {
            case 304 where r.value != nil:
                r.fetchedAt = t; r.failures = 0; r.retryAt = nil; r.problem = nil
            case 200..<300:
                do {
                    guard resp.data.count <= 512 * 1024 else { throw ChipFetchError.unreadable("The answer was too large.") }
                    r.value = try chip.parse(resp.data, now: t)
                    r.fetchedAt = t; r.failures = 0; r.retryAt = nil; r.problem = nil
                    r.etag = resp.header("etag")
                } catch ChipFetchError.notFound(let why) {
                    r.value = nil; r.problem = why; r.failures += 1; r.retryAt = t.addingTimeInterval(6 * 3600)
                } catch {
                    fail(&r, (error as? ChipFetchError).map(Self.describe) ?? "the answer could not be read", at: t)
                }
            case 404, 410:
                r.value = nil; r.problem = chip.notFoundProblem; r.failures += 1; r.retryAt = t.addingTimeInterval(6 * 3600)
            case 401:
                fail(&r, "the site refused the key", at: t)
            case 429:
                fail(&r, "the site asked Counterphase to slow down", at: t)
            default:
                fail(&r, "the site answered \(resp.status)", at: t)
            }
        }
        cache.readings[spec.id] = r
        persist()
        onChange()
    }

    private func fail(_ r: inout ChipReading, _ why: String, at t: Date) {
        r.failures += 1
        r.problem = why
        r.retryAt = t.addingTimeInterval(RetryAfter.backoff(r.failures))
    }

    static func describe(_ e: ChipFetchError) -> String {
        switch e {
        case .notFound(let s), .unreadable(let s): s
        case .missingKey: "it needs your key"
        }
    }

    private func persist() { save?(cache) }

    private func track(_ body: @escaping @MainActor () async -> Void) {
        let id = UUID()
        tasks[id] = Task { [weak self] in
            await body()
            self?.tasks[id] = nil
        }
    }
}
