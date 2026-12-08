// Grok research in Out there (docs/grok-research.md): each topic is a row in the `feed` table with the address
// `grok-research:<id>`, so its summaries are ordinary Out there items (mutes, fade, budgets, the Brief) with the
// `grokResearch` provenance. A run sends the topic to xAI's Responses API with the reader's key, only after their
// explicit OK naming xAI, within the daily run budget and any Retry-After xAI asked for. One item per run: Grok's
// headline, summary, key points and notable posts as one-line gists linking to x.com, never copies of posts. A new
// run replaces the topic's unseen older summary.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

// MARK: - Feed rows

public enum GrokResearchFeeds {
    public static let scheme = "grok-research"

    public static func url(topicID: String) -> URL { URL(string: "\(scheme):\(topicID)")! }

    public static func isTopicURL(_ url: URL) -> Bool { url.scheme == scheme }

    public static func topicID(_ url: URL) -> String? {
        guard isTopicURL(url) else { return nil }
        let id = String(url.absoluteString.dropFirst(scheme.count + 1))
        return id.isEmpty ? nil : id
    }

    /// One feed row per topic (added or renamed); rows of topics that are gone are removed with their items.
    /// Returns topic id → feed id.
    @discardableResult
    public static func sync(_ store: CounterphaseStore, topics: [GrokTopicSpec], now: Date) throws -> [String: Int64] {
        try store.db.write { db in
            var rows: [String: Int64] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, url FROM feed WHERE url LIKE ?", arguments: ["\(scheme):%"]) {
                if let u = URL(string: r["url"]), let id = topicID(u) { rows[id] = r["id"] }
            }
            var out: [String: Int64] = [:]
            for t in topics {
                if let feedID = rows[t.id] {
                    try db.execute(sql: "UPDATE feed SET title = ? WHERE id = ?", arguments: [t.title, feedID])
                    out[t.id] = feedID
                } else {
                    try db.execute(sql: "INSERT INTO feed(url, title, kind, added) VALUES (?, ?, 'topic', ?)",
                                   arguments: [url(topicID: t.id).absoluteString, t.title, Int64(now.timeIntervalSince1970)])
                    out[t.id] = db.lastInsertedRowID
                }
            }
            // The favourite people's row is kept by GrokFavouritesFeed, not the topic list.
            for (id, feedID) in rows where out[id] == nil && id != GrokFavourites.topicID {
                try db.execute(sql: "DELETE FROM feed WHERE id = ?", arguments: [feedID])
            }
            return out
        }
    }
}

// MARK: - Run state

public struct GrokTopicState: Codable, Sendable, Hashable {
    public var lastRunAt: Date?
    public var lastSuccessAt: Date?
    /// Local backoff after failures: no automatic run before this.
    public var nextAt: Date?
    public var failures = 0
    /// The last outcome in words ("Ran: …", or what went wrong).
    public var status: String?
    public var lastUsage: GrokUsage?
    public init() {}
}

/// Kept in the `setting` table as `grok.state`: per-topic outcomes, xAI's Retry-After and the usage tally.
public struct GrokRunState: Codable, Sendable, Hashable {
    public static let key = "grok.state"
    public var topics: [String: GrokTopicState] = [:]
    /// No request to api.x.ai before this (xAI's Retry-After). Kept across launches; never shortened.
    public var retryAt: Date?
    public var tally = GrokTally()
    /// Favourite people on X (absent in state written before 6 December 2026).
    public var favourites: GrokFavouritesState?
    public init() {}
}

/// Read-modify-write of the settings and state under one lock, so a run started from Settings and one from the
/// cycle cannot both pass the budget or lose each other's changes.
enum GrokStateBox {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var running: Set<String> = []

    static func settings(_ store: CounterphaseStore) -> GrokResearchSettings {
        (try? store.setting(GrokResearchSettings.key, as: GrokResearchSettings.self)) ?? GrokResearchSettings()
    }

    static func state(_ store: CounterphaseStore) -> GrokRunState {
        (try? store.setting(GrokRunState.key, as: GrokRunState.self)) ?? GrokRunState()
    }

    static func update<T>(_ store: CounterphaseStore, _ body: (inout GrokRunState) -> T) -> T {
        lock.lock(); defer { lock.unlock() }
        var s = state(store)
        let out = body(&s)
        try? store.setSetting(GrokRunState.key, json: s)
        return out
    }

    static func updateSettings(_ store: CounterphaseStore, _ body: (inout GrokResearchSettings) -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        var s = settings(store)
        body(&s)
        try store.setSetting(GrokResearchSettings.key, json: s)
    }

    static func claim(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return running.insert(id).inserted
    }

    static func release(_ id: String) {
        lock.lock(); defer { lock.unlock() }
        running.remove(id)
    }
}

// MARK: - HTTP

/// One POST to xAI. The app's goes through `ModelSessions` (ephemeral, no cookies or cache, no redirect off
/// api.x.ai); tests pass a fake.
public protocol GrokHTTP: Sendable {
    func post(_ url: URL, headers: [String: String], body: Data) async throws -> ConnectionHTTPResponse
}

public struct LiveGrokHTTP: GrokHTTP {
    public static let maxBytes = 1024 * 1024
    public init() {}

    public func post(_ url: URL, headers: [String: String], body: Data) async throws -> ConnectionHTTPResponse {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = body
        // Agentic search runs several tool calls; xAI suggests long client timeouts.
        request.timeoutInterval = 240
        for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
        let (data, response) = try await ModelSessions.session(for: url).data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ConnectionError.unreadable("no answer") }
        guard data.count <= Self.maxBytes else { throw ConnectionError.tooLarge }
        var fields: [String: String] = [:]
        for (k, v) in http.allHeaderFields { if let k = k as? String, let v = v as? String { fields[k] = v } }
        return ConnectionHTTPResponse(status: http.statusCode, data: data, retryAfter: nil, headers: fields)
    }
}

// MARK: - Outcomes

public enum GrokRunOutcome: Sendable, Equatable {
    case done(headline: String)
    case needsConsent
    case needsKey
    case unknownTopic
    case invalid(String)
    case paused
    case notDue
    case running
    /// Local backoff after failures (automatic runs only).
    case backingOff(until: Date)
    /// xAI's Retry-After: nothing is sent before it, not even Run now.
    case xaiWaiting(until: Date)
    case overBudget(dailyRuns: Int)
    case failed(String)

    public var ran: Bool { if case .done = self { true } else { false } }

    public var message: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "HH:mm"
        switch self {
        case .done(let h): return "Done: \(h)"
        case .needsConsent: return "Tick the box to allow sending topics to xAI first."
        case .needsKey: return "Add your xAI API key first."
        case .unknownTopic: return "That topic is no longer listed."
        case .invalid(let why): return why
        case .paused: return "This topic is paused."
        case .notDue: return "Not due yet."
        case .running: return "Already running."
        case .backingOff(let d): return "Waiting after a failure; next try after \(f.string(from: d))."
        case .xaiWaiting(let d): return "xAI asked Counterphase to wait until \(f.string(from: d))."
        case .overBudget(let n): return "Today's \(n) runs are used up. Raise the daily runs or wait until tomorrow."
        case .failed(let why): return why
        }
    }
}

// MARK: - Runner

public struct GrokResearchRunner: Sendable {
    public var store: CounterphaseStore
    public var http: any GrokHTTP
    public var secrets: any SecretReading
    /// `[grok]` in counterphase.toml, when the file has one.
    public var file: GrokFileValues?
    public var calendar: Calendar = .current

    public init(store: CounterphaseStore, http: any GrokHTTP = LiveGrokHTTP(), secrets: any SecretReading, file: GrokFileValues?) {
        self.store = store; self.http = http; self.secrets = secrets; self.file = file
    }

    /// The same Keychain item as xAI in Settings → Models: one key, bound to https://api.x.ai.
    public static var keychainAccount: String { ModelRoute(kind: .xai, model: "").keychainAccount }

    public func effective() -> GrokEffective { GrokEffective(GrokStateBox.settings(store), file: file) }

    public func hasKey() -> Bool { ((try? secrets.get(Self.keychainAccount)) ?? nil).map { !$0.isEmpty } ?? false }

    /// Why `topic` may not run now, or nil when it may. Manual runs skip the cadence and the local backoff, never
    /// consent, the key, the daily budget or xAI's Retry-After.
    static func gate(_ topic: GrokTopicSpec, effective e: GrokEffective, state: GrokRunState, hasKey: Bool, manual: Bool, now: Date,
                     calendar: Calendar) -> GrokRunOutcome? {
        guard e.hasConsent else { return .needsConsent }
        guard hasKey else { return .needsKey }
        if let why = topic.problem { return .invalid(why) }
        if !manual && !topic.enabled { return .paused }
        if let until = state.retryAt, until > now { return .xaiWaiting(until: until) }
        let t = state.topics[topic.id] ?? GrokTopicState()
        if !manual {
            if let until = t.nextAt, until > now { return .backingOff(until: until) }
            if !topic.isDue(lastRun: t.lastRunAt, now: now) { return .notDue }
        }
        if state.tally.runsLeft(e.dailyRuns, now: now, calendar: calendar) <= 0 { return .overBudget(dailyRuns: e.dailyRuns) }
        return nil
    }

    /// Runs every topic that is due, one request at a time, then Favourite people on X when due; stops when xAI asks
    /// to wait or the budget runs out. Returns how many produced a summary.
    @discardableResult
    public func runDue(now: Date) async -> Int {
        let e = effective()
        let topicsDue = e.topics.contains(where: { $0.enabled && $0.cadence != .manual })
        let favourites = favouritesActive()
        if !favourites && GrokFavouritesFeed.hasRow(store) {
            // Turned off, the OK withdrawn or no handles left: the feed goes.
            GrokFavouritesFeed.removeRow(store)
        }
        // Consent and something to run first, so the cycle reads the Keychain only when something could run.
        guard e.hasConsent, topicsDue || favourites, hasKey() else { return 0 }
        var done = 0
        if topicsDue {
            _ = try? GrokResearchFeeds.sync(store, topics: e.topics, now: now)
            topics: for topic in e.topics where topic.enabled && topic.cadence != .manual {
                switch await run(topic.id, now: now, manual: false) {
                case .done: done += 1
                case .xaiWaiting, .needsKey, .needsConsent: return done
                // The favourite people's refresh has its own schedule, not the topics' daily runs.
                case .overBudget: break topics
                default: continue
                }
            }
        }
        if favourites, await refreshFavourites(now: now, manual: false).ran { done += 1 }
        return done
    }

    /// One topic now. `manual`: Run now in Settings.
    public func run(_ topicID: String, now: Date, manual: Bool) async -> GrokRunOutcome {
        let e = effective()
        guard let topic = e.topics.first(where: { $0.id == topicID }) else { return .unknownTopic }
        let keyPresent = hasKey()
        guard GrokStateBox.claim(topicID) else { return .running }
        defer { GrokStateBox.release(topicID) }
        // The gate and the budget count happen together, under the lock.
        let blocked: GrokRunOutcome? = GrokStateBox.update(store) { s in
            if let why = Self.gate(topic, effective: e, state: s, hasKey: keyPresent, manual: manual, now: now, calendar: calendar) { return why }
            s.tally.startRun(now: now, calendar: calendar)
            var t = s.topics[topicID] ?? GrokTopicState()
            t.lastRunAt = now
            s.topics[topicID] = t
            return nil
        }
        if let blocked { return blocked }

        let outcome = await send(topic, e, now: now)
        if case .done = outcome {} else { recordFailure(topicID, outcome, now: now) }
        return outcome
    }

    private func send(_ topic: GrokTopicSpec, _ e: GrokEffective, now: Date) async -> GrokRunOutcome {
        guard let key = (try? secrets.get(Self.keychainAccount)) ?? nil, !key.isEmpty else { return .needsKey }
        let body: Data
        do {
            body = try GrokResearchAPI.body(topic, model: e.model, maxOutputTokens: e.maxOutputTokens, maxTurns: e.maxTurns, now: now)
        } catch {
            return .failed("The request could not be built.")
        }
        let headers = ["Authorization": "Bearer \(key)", "Content-Type": "application/json", "Accept": "application/json",
                       "User-Agent": ConnectionAgent.userAgent]
        let response: ConnectionHTTPResponse
        do {
            response = try await http.post(GrokResearchAPI.endpoint, headers: headers, body: body)
        } catch {
            return .failed("Could not reach xAI; Counterphase will try again later.")
        }
        return handle(response, topic: topic, e, now: now)
    }

    func handle(_ r: ConnectionHTTPResponse, topic: GrokTopicSpec, _ e: GrokEffective, now: Date) -> GrokRunOutcome {
        if r.status == 429 || r.status == 503 || r.status >= 500 {
            if let until = RetryAfter.parse(r.header("retry-after"), now: now) {
                GrokStateBox.update(store) { s in s.retryAt = max(s.retryAt ?? .distantPast, until) }
            }
            return .failed(r.status == 429 ? "xAI asked Counterphase to slow down; it will try again later."
                                           : "xAI isn't responding (HTTP \(r.status)); Counterphase will try again later.")
        }
        switch r.status {
        case 200..<300:
            // Settings → Usage and the tally: counts and xAI's own cost figure (search tools included).
            if let usage = recordUsage(r.data, model: e.model, now: now) {
                GrokStateBox.update(store) { s in
                    var t = s.topics[topic.id] ?? GrokTopicState()
                    t.lastUsage = usage
                    s.topics[topic.id] = t
                }
            }
            let result: GrokResearchResult
            do {
                result = try GrokResearchParser.parse(r.data, maxPosts: topic.maxResults)
            } catch GrokResearchError.failed(let why) {
                return .failed("xAI could not finish: \(why)")
            } catch GrokResearchError.unreadable(let why) {
                return .failed("xAI's answer could not be read (\(why)).")
            } catch {
                return .failed("xAI's answer could not be read.")
            }
            do {
                try record(result, topic: topic, topics: e.topics, now: now)
            } catch {
                return .failed("The summary could not be saved.")
            }
            GrokStateBox.update(store) { s in
                var t = s.topics[topic.id] ?? GrokTopicState()
                t.failures = 0; t.nextAt = nil; t.lastSuccessAt = now
                t.status = "\(result.posts.count) \(result.posts.count == 1 ? "post" : "posts")" + (result.incomplete ? " · cut short at the token cap" : "")
                s.topics[topic.id] = t
            }
            return .done(headline: result.headline)
        case 401, 403:
            return .failed("xAI refused the key or the request (HTTP \(r.status))" + Self.errorDetail(r.data))
        default:
            return .failed("xAI could not run this topic (HTTP \(r.status))" + Self.errorDetail(r.data))
        }
    }

    /// xAI's error message, sanitised and short: ": <message>", or "." when there is none.
    static func errorDetail(_ data: Data) -> String {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return "." }
        let raw = (o["error"] as? [String: Any])?["message"] as? String ?? o["error"] as? String ?? o["message"] as? String ?? ""
        let m = AgentPostSanitiser.text(raw)
        guard !m.isEmpty else { return "." }
        return ": " + (m.count > 160 ? String(m.prefix(159)) + "…" : m)
    }

    private func recordFailure(_ topicID: String, _ outcome: GrokRunOutcome, now: Date) {
        GrokStateBox.update(store) { s in
            var t = s.topics[topicID] ?? GrokTopicState()
            t.failures += 1
            t.nextAt = now.addingTimeInterval(Self.backoff(outcome, failures: t.failures))
            t.status = outcome.message
            s.topics[topicID] = t
        }
    }

    /// Refusals of the key or the request wait six hours (nothing will change until you edit something); other
    /// failures back off 2, 4, 8… minutes up to six hours.
    static func backoff(_ outcome: GrokRunOutcome, failures: Int) -> TimeInterval {
        if case .failed(let why) = outcome, why.contains("HTTP 4") { return 6 * 3600 }
        return RetryAfter.backoff(failures)
    }

    /// Stores the run as the topic's item and its headline as the item's gist line (written by Grok, so the summary
    /// model never re-summarises it); the topic's unseen older summaries go.
    func record(_ result: GrokResearchResult, topic: GrokTopicSpec, topics: [GrokTopicSpec], now: Date) throws {
        let ids = try GrokResearchFeeds.sync(store, topics: topics, now: now)
        guard let feedID = ids[topic.id] else { return }
        let entry = GrokResearchItem.entry(result, topic: topic, now: now)
        try FeedStore(store.db).record(ParsedFeed(title: topic.title, link: nil, entries: [entry]), feedID: feedID, now: now)
        try ConnectionStore(store.db).keepOnly([entry.guid], feedID: feedID)
        try store.db.write { db in
            try db.execute(sql: "UPDATE feed_item SET gist = ?, gist_model = ? WHERE feed_id = ? AND guid = ?",
                           arguments: [GrokResearchItem.gist(result), "grok:" + (result.model.isEmpty ? "xai" : result.model), feedID, entry.guid])
        }
    }
}

// MARK: - The item

public enum GrokResearchItem {
    public static let author = "Grok summary"
    public static let footer = "Summary written by Grok (xAI) from public X posts and web pages. It can be wrong: open the posts to check."

    public static func entry(_ r: GrokResearchResult, topic: GrokTopicSpec, now: Date) -> FeedEntry {
        let stamp = Int64(now.timeIntervalSince1970)
        let guid = "grok:\(topic.id):" + (r.responseID.isEmpty ? "\(stamp)" : r.responseID)
        let link = r.posts.first(where: { GrokLinks.xPost($0.url.absoluteString) != nil })?.url ?? GrokLinks.search(topic.query)
        let xPosts = r.posts.compactMap(\.xPost)
        return FeedEntry(guid: guid, title: r.headline, link: link?.absoluteString, author: author, published: now, text: text(r),
                         payload: xPosts.isEmpty ? nil : XFeedPayload(posts: xPosts).encoded())
    }

    /// The item's text: summary, key points, notable posts (gist, @handle, time, link), cited pages, the footer.
    public static func text(_ r: GrokResearchResult) -> String {
        var out = [r.summary]
        if !r.keyPoints.isEmpty { out.append("Key points\n" + r.keyPoints.map { "• " + $0 }.joined(separator: "\n")) }
        if !r.posts.isEmpty {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_GB")
            f.dateFormat = "d MMM HH:mm"
            out.append("Notable posts\n" + r.posts.map { p in
                var who = p.handle.isEmpty ? "" : "@\(p.handle)"
                if let t = p.time { who += (who.isEmpty ? "" : ", ") + f.string(from: t) }
                return "• " + (who.isEmpty ? "" : "\(who): ") + p.gist + " " + p.url.absoluteString
            }.joined(separator: "\n"))
        }
        if !r.sources.isEmpty { out.append("Sources\n" + r.sources.map { "• " + $0.absoluteString }.joined(separator: "\n")) }
        out.append(footer)
        return out.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// The line in the card's callout: Grok's summary, cut to two sentences' worth.
    static func gist(_ r: GrokResearchResult) -> String {
        r.summary.count <= 280 ? r.summary : String(r.summary.prefix(279)) + "…"
    }
}
