// Favourite people on X (6 December 2026): when X via Grok is set up (the reader's xAI key and their OK) and
// Settings → You → Favourite people has @handles, one "Favourite people on X" feed (`grok-research:favourites`) keeps
// their recent posts without any setup. Each refresh sends the handles to xAI in batches of its per-call limit
// (`allowed_x_handles`, 20; at most five batches) and asks for the per-person schema (`XPeopleAPI`, 7 December 2026).
// Only posts xAI cited are kept. The feed shows one card per person (a person's new card replaces their unseen older
// one) or, in Posts mode, one card per post (`x:<id>`). Automatic refreshes follow Settings → Feeds → X (via Grok) → Favourite people (every 6 hours by default since
// 7 December 2026) and do not use the topics' daily runs; they are counted in the tally and Settings → Usage. Refresh
// now runs it at once.
// Fewer posts read (7 December 2026; xAI bills $5 per 1,000 posts read, $10 per 1,000 profiles, plus tokens): each
// account is asked about only since it was last checked (`GrokPersonCheck`); an account quiet in two refreshes in a row
// is asked about less often (never less than daily); automatic refreshes wait while the reader has not been at the Mac
// since the last one (at most a day). Refresh now asks about everyone.
// This is search, not a timeline: Grok picks what it finds, so a quiet or very busy account can be missed.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

public struct GrokFavouritesState: Codable, Sendable, Hashable {
    public var lastRunAt: Date?
    public var lastSuccessAt: Date?
    /// Local backoff after a failed refresh: no automatic refresh before this.
    public var nextAt: Date?
    public var failures = 0
    /// The last outcome in words.
    public var status: String?
    /// The last refresh's usage, all batches together.
    public var lastUsage: GrokUsage?
    /// Each batch's latest item, by batch number.
    public var guids: [String] = []
    /// Per account (lower-cased handle): when it was last asked about and whether it posted (7 December 2026).
    public var people: [String: GrokPersonCheck]?
    /// The latest refreshes' costs in dollars, newest last (for the monthly estimate in Settings).
    public var costs: [Double]?
    public init() {}

    /// The average cost of the recent refreshes xAI priced, or nil.
    public var costPerRun: Double? {
        guard let c = costs, !c.isEmpty else { return nil }
        return c.reduce(0, +) / Double(c.count)
    }
}

/// Favourite people on X at a glance, for the Refresh X bar and the never-seen line in Feeds (9 December 2026).
public struct XFavouritesStatus: Sendable, Hashable {
    public struct Hint: Sendable, Hashable, Identifiable {
        public var handle: String
        public var name: String
        public var id: String { handle.lowercased() }
    }
    /// On, with the reader's OK and at least one handle.
    public var active: Bool
    public var costPerRun: Double?
    public var lastSuccessAt: Date?
    /// Favourite handles never seen posting after three checks, that the reader has not called just quiet.
    public var neverSeen: [Hint]
    /// Per lower-cased handle.
    public var checks: [String: GrokPersonCheck]

    public init(active: Bool, costPerRun: Double? = nil, lastSuccessAt: Date? = nil, neverSeen: [Hint] = [], checks: [String: GrokPersonCheck] = [:]) {
        self.active = active; self.costPerRun = costPerRun; self.lastSuccessAt = lastSuccessAt; self.neverSeen = neverSeen; self.checks = checks
    }

    /// "Refresh X (~$0.02 via xAI)" once a refresh has been priced, else "Refresh X (uses xAI credits)".
    public var refreshTitle: String { Self.refreshTitle(costPerRun: costPerRun) }

    public static func refreshTitle(costPerRun: Double?) -> String {
        guard let c = costPerRun, c > 0 else { return "Refresh X (uses xAI credits)" }
        return "Refresh X (~" + (c < 0.01 ? "<$0.01" : String(format: "$%.2f", c)) + " via xAI)"
    }

    /// "Last refreshed 2 h ago", or "Not refreshed yet".
    public func lastLine(now: Date) -> String {
        guard let at = lastSuccessAt else { return "Not refreshed yet" }
        switch AgeText.short(at, now: now) {
        case "now": return "Last refreshed just now"
        case "yesterday": return "Last refreshed yesterday"
        case let a: return "Last refreshed \(a) ago"
        }
    }

    /// The one calm line: "No posts found yet for @name" or "3 accounts have shown no posts".
    public var neverSeenLine: String? {
        switch neverSeen.count {
        case 0: return nil
        case 1: return "No posts found yet for @\(neverSeen[0].handle) (\(neverSeen[0].name))."
        default: return "\(neverSeen.count) accounts have shown no posts yet: " + neverSeen.map { "@" + $0.handle }.joined(separator: ", ") + "."
        }
    }
}

public enum GrokFavouritesOutcome: Sendable, Equatable {
    case done(posts: Int, batches: Int)
    case off
    case noHandles
    case needsConsent
    case needsKey
    case notDue
    case running
    /// Refresh now again within two minutes.
    case recent
    case backingOff(until: Date)
    case xaiWaiting(until: Date)
    /// Automatic only: the reader has not been at the Mac since the last refresh.
    case waitingForReader
    /// Automatic only: every account is quiet and not due a check yet.
    case nobodyDue
    case failed(String)

    public var ran: Bool { if case .done = self { true } else { false } }

    public var message: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "HH:mm"
        switch self {
        case .done(let n, _): return "Refreshed: \(n) \(n == 1 ? "post" : "posts")."
        case .off: return "Favourite people on X is off."
        case .noHandles: return "Add an X handle to a favourite person in Settings → Favourites first."
        case .needsConsent: return "Tick the box to allow sending to xAI first."
        case .needsKey: return "Add your xAI API key first."
        case .notDue: return "Not due yet."
        case .running: return "Already refreshing."
        case .recent: return "Refreshed a moment ago."
        case .backingOff(let d): return "Waiting after a failure; next try after \(f.string(from: d))."
        case .xaiWaiting(let d): return "xAI asked Counterphase to wait until \(f.string(from: d))."
        case .waitingForReader: return "Waiting until you're back: the last refresh is still unread."
        case .nobodyDue: return "Everyone was quiet lately; they are checked less often."
        case .failed(let why): return why
        }
    }
}

public enum GrokFavouritesFeed {
    public static var url: URL { GrokResearchFeeds.url(topicID: GrokFavourites.topicID) }
    /// The label of the topic Settings used to add by hand ("Follow on X"); the automatic feed replaces it.
    static let legacyLabel = GrokFavourites.title

    /// Prioritised favourite people with their X handles (aliases written as @handle, or a pasted x.com link).
    public static func people(_ store: CounterphaseStore) -> [(name: String, handles: [String])] {
        let people = (try? FavouritePeopleStore(store.db).all()) ?? []
        return people.filter(\.prioritise).compactMap { p in
            let handles = handles(aliases: p.aliases)
            return handles.isEmpty ? nil : (p.name, handles)
        }
    }

    /// The X handles among a person's aliases: "@name" and pasted x.com / twitter.com profile links (9 December
    /// 2026: a pasted link used to be taken for a nickname and never checked). Other aliases are nicknames.
    public static func handles(aliases: [String]) -> [String] {
        var out: [String] = []
        for a in aliases.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) where a.hasPrefix("@") || GrokHandles.isXLink(a) {
            guard let h = GrokHandles.normalise(a), !out.contains(where: { $0.caseInsensitiveCompare(h) == .orderedSame }) else { continue }
            out.append(h)
        }
        return out
    }

    /// Every favourite @handle, de-duplicated, in name order.
    public static func handles(_ store: CounterphaseStore) -> [String] {
        var out: [String] = []
        for h in people(store).flatMap(\.handles) where !out.contains(where: { $0.caseInsensitiveCompare(h) == .orderedSame }) { out.append(h) }
        return out
    }

    /// The feed row's id, adding it when missing.
    @discardableResult
    static func ensureRow(_ store: CounterphaseStore, now: Date) throws -> Int64 {
        try store.db.write { db in
            if let id = try Int64.fetchOne(db, sql: "SELECT id FROM feed WHERE url = ?", arguments: [url.absoluteString]) {
                try db.execute(sql: "UPDATE feed SET title = ? WHERE id = ?", arguments: [GrokFavourites.title, id])
                return id
            }
            try db.execute(sql: "INSERT INTO feed(url, title, kind, added) VALUES (?, ?, 'topic', ?)",
                           arguments: [url.absoluteString, GrokFavourites.title, Int64(now.timeIntervalSince1970)])
            return db.lastInsertedRowID
        }
    }

    /// Off, or no handles left: the row goes with its items.
    static func removeRow(_ store: CounterphaseStore) {
        _ = try? store.db.write { db in try db.execute(sql: "DELETE FROM feed WHERE url = ?", arguments: [url.absoluteString]) }
        GrokFavouritesDigests.clear(store)
    }

    /// The feed row exists?
    public static func hasRow(_ store: CounterphaseStore) -> Bool {
        ((try? store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM feed WHERE url = ?", arguments: [url.absoluteString]) }) ?? 0) > 0
    }
}

extension GrokResearchRunner {
    /// Favourite people on X can run: on, the reader's OK, and at least one @handle (the key is checked when it runs).
    public func favouritesActive() -> Bool {
        GrokStateBox.settings(store).favourites.enabled && effective().hasConsent && !GrokFavouritesFeed.handles(store).isEmpty
    }

    /// Refreshes Favourite people on X when due (`manual`: Refresh now, which skips the schedule and the backoff, never
    /// consent, the key or xAI's Retry-After).
    public func refreshFavourites(now: Date, manual: Bool) async -> GrokFavouritesOutcome {
        let settings = GrokStateBox.settings(store)
        guard settings.favourites.enabled else { GrokFavouritesFeed.removeRow(store); return .off }
        let handles = GrokFavouritesFeed.handles(store)
        guard !handles.isEmpty else { GrokFavouritesFeed.removeRow(store); return .noHandles }
        guard effective().hasConsent else { return .needsConsent }
        guard hasKey() else { return .needsKey }
        // One refresh at a time per store (the app has one; tests run several stores side by side).
        let claim = GrokFavourites.topicID + ":\(ObjectIdentifier(store).hashValue)"
        guard GrokStateBox.claim(claim) else { return .running }
        defer { GrokStateBox.release(claim) }
        let lastActive = (try? store.meta(FeedRetention.lastActiveKey, as: Double.self)).flatMap { $0 }.map { Date(timeIntervalSince1970: $0) }
        var lastSuccess: Date?
        var checks: [String: GrokPersonCheck] = [:]
        let blocked: GrokFavouritesOutcome? = GrokStateBox.update(store) { s in
            if let until = s.retryAt, until > now { return .xaiWaiting(until: until) }
            var f = s.favourites ?? GrokFavouritesState()
            if manual {
                if let last = f.lastRunAt, now.timeIntervalSince(last) < GrokFavourites.manualGap, now >= last { return .recent }
            } else {
                if let until = f.nextAt, until > now { return .backingOff(until: until) }
                if !GrokFavourites.isDue(settings.favourites, lastRun: f.lastRunAt, now: now) { return .notDue }
                // Not lastRunAt: the next cycle checks again, so the refresh runs soon after the reader is back.
                if GrokFavourites.waitsForReader(lastActive: lastActive, lastSuccess: f.lastSuccessAt, now: now) { return .waitingForReader }
            }
            lastSuccess = f.lastSuccessAt
            checks = f.people ?? [:]
            f.lastRunAt = now
            s.favourites = f
            return nil
        }
        if let blocked { return blocked }

        // Each account since it was last checked; quiet accounts less often (automatic refreshes only).
        let plan = GrokFavourites.plan(handles, checks: checks, lastSuccess: lastSuccess, intervalHours: settings.favourites.intervalHours,
                                       manual: manual, now: now)
        guard !plan.isEmpty else {
            GrokStateBox.update(store) { s in
                var f = s.favourites ?? GrokFavouritesState()
                f.status = GrokFavouritesOutcome.nobodyDue.message
                s.favourites = f
            }
            return .nobodyDue
        }
        let batches = GrokFavourites.batches(plan.map(\.handle))
        var personSince: [String: Date] = [:]
        for p in plan { personSince[p.handle] = p.since }

        // The hand-made "Favourite people on X" topic from before is replaced by this feed.
        if settings.topics.contains(where: { $0.label == GrokFavouritesFeed.legacyLabel }) {
            try? GrokStateBox.updateSettings(store) { s in s.topics.removeAll { $0.label == GrokFavouritesFeed.legacyLabel } }
            _ = try? GrokResearchFeeds.sync(store, topics: effective().topics, now: now)
        }

        let leaveOutReplies = settings.favourites.leaveOutReplies
        var results: [XPeopleResult] = []
        var asked: [String] = []
        var failure: String?
        batchesLoop: for batch in batches {
            let spec = GrokFavourites.spec(batch)
            let answer = await request(spec, lookbackHours: Int(GrokFavourites.firstLookback / 3600), purpose: .people,
                                       maxPosts: GrokFavourites.maxPosts(for: batch.count), budget: false,
                                       leaveOutReplies: leaveOutReplies, personSince: personSince, now: now)
            switch answer {
            case .success(let data):
                do {
                    results.append(try XPeopleParser.parse(data, batch: batch, leaveOutReplies: leaveOutReplies))
                    asked += batch
                } catch GrokResearchError.failed(let why) {
                    failure = "xAI could not finish: \(why)"
                } catch {
                    failure = "xAI's answer could not be read."
                }
            case .failure(.unavailable):
                failure = GrokFavouritesOutcome.needsKey.message
                break batchesLoop
            case .failure(.http(let status, let why)) where status == 401 || status == 403:
                failure = why
                break batchesLoop
            case .failure(.failed(let why)), .failure(.http(_, let why)): failure = why
            }
            if let until = GrokStateBox.state(store).retryAt, until > now { break }
        }

        guard !results.isEmpty else {
            let why = failure ?? "xAI's answer could not be read."
            GrokStateBox.update(store) { s in
                var f = s.favourites ?? GrokFavouritesState()
                f.failures += 1
                f.nextAt = now.addingTimeInterval(why.contains("HTTP 4") ? 6 * 3600 : RetryAfter.backoff(f.failures))
                f.status = why
                s.favourites = f
            }
            return .failed(why)
        }
        let guids: [String]
        do {
            guids = try record(results, handles: handles, layout: settings.favourites.showAs, now: now)
        } catch {
            return .failed("The posts could not be saved.")
        }
        let posts = results.reduce(0) { $0 + $1.postCount }
        let usage = results.map(\.usage).reduce(GrokUsage(), +)
        let dropped = results.reduce(0) { $0 + $1.dropped }
        var posted: [String: Date?] = [:]
        for r in results { for d in r.people where !d.posts.isEmpty { posted[d.handle.lowercased()] = d.newest } }
        GrokStateBox.update(store) { s in
            var f = s.favourites ?? GrokFavouritesState()
            f.failures = 0; f.nextAt = nil; f.lastSuccessAt = now
            f.lastUsage = usage
            f.people = GrokFavourites.checked(f.people ?? [:], asked: asked, posted: posted, now: now)
                .filter { k, _ in handles.contains { $0.lowercased() == k } }
            if let c = usage.costUSD { f.costs = Array(((f.costs ?? []) + [c]).suffix(GrokFavourites.costsKept)) }
            f.guids = guids
            f.status = "\(posts) \(posts == 1 ? "post" : "posts")"
                + (dropped > 0 ? " · \(dropped) left out (not cited by xAI)" : "")
                + (failure.map { " · one batch failed: \($0)" } ?? "")
            s.favourites = f
        }
        return .done(posts: posts, batches: results.count)
    }

    /// Keeps each person's latest digest (people who posted nothing keep their earlier one), then writes the feed's
    /// items in the chosen layout. Returns the guids of the items now current.
    func record(_ results: [XPeopleResult], handles: [String], layout: GrokFavouritesLayout, now: Date, updateQuiet: Bool = true) throws -> [String] {
        let names = GrokFavouritesFeed.names(store)
        var kept = GrokFavouritesDigests.load(store)
        let stamp = Int64(now.timeIntervalSince1970)
        for r in results {
            for var d in r.people {
                d.favouriteName = names[d.handle.lowercased()]
                let guid = "grok:\(GrokFavourites.topicID):p:\(d.handle.lowercased()):" + (r.responseID.isEmpty ? "\(stamp)" : r.responseID)
                kept.people[d.handle.lowercased()] = .init(digest: d, guid: guid, at: now, model: r.model)
            }
        }
        // People no longer among the favourites go, and digests older than the longest item window.
        let current = Set(handles.map { $0.lowercased() })
        let oldest = now.addingTimeInterval(-TimeInterval(FeedStore.keepDays) * 86_400)
        kept.people = kept.people.filter { current.contains($0.key) && $0.value.at >= oldest }
        // Everyone shown gets this refresh's quiet line.
        let quietNow = Array(Set(results.flatMap(\.quiet).map { $0.lowercased() })).sorted()
        let quietHandles = handles.filter { quietNow.contains($0.lowercased()) }
        if updateQuiet { for k in kept.people.keys { kept.people[k]?.digest.quiet = quietHandles.filter { $0.lowercased() != k } } }
        try kept.save(store)
        return try GrokFavouritesFeed.write(store, kept, layout: layout, now: now)
    }

    /// First check (9 December 2026): a handle just added to or changed on a favourite person is asked about once at
    /// once, a week back, so a typo or an empty account shows in a minute instead of days later. One small xAI call;
    /// only when Favourite people on X is on, with the reader's OK and the key. It is not a refresh: the schedule and
    /// the per-run cost estimate are left alone.
    public func firstCheck(_ handle: String, now: Date) async -> GrokFavouritesOutcome {
        let settings = GrokStateBox.settings(store)
        guard settings.favourites.enabled else { return .off }
        guard let h = GrokHandles.normalise(handle) else { return .noHandles }
        let handles = GrokFavouritesFeed.handles(store)
        guard handles.contains(where: { $0.caseInsensitiveCompare(h) == .orderedSame }) else { return .noHandles }
        guard effective().hasConsent else { return .needsConsent }
        guard hasKey() else { return .needsKey }
        if let until = GrokStateBox.state(store).retryAt, until > now { return .xaiWaiting(until: until) }
        let claim = GrokFavourites.topicID + ":\(ObjectIdentifier(store).hashValue)"
        guard GrokStateBox.claim(claim) else { return .running }
        defer { GrokStateBox.release(claim) }
        let leaveOutReplies = settings.favourites.leaveOutReplies
        let since = now.addingTimeInterval(-GrokFavourites.firstCheckLookback)
        let answer = await request(GrokFavourites.spec([h]), lookbackHours: Int(GrokFavourites.firstCheckLookback / 3600), purpose: .people,
                                   maxPosts: GrokFavourites.maxPosts(for: 1), budget: false, leaveOutReplies: leaveOutReplies,
                                   personSince: [h: since], now: now)
        let result: XPeopleResult
        switch answer {
        case .success(let data):
            do { result = try XPeopleParser.parse(data, batch: [h], leaveOutReplies: leaveOutReplies) } catch GrokResearchError.failed(let why) {
                return .failed("xAI could not finish: \(why)")
            } catch {
                return .failed("xAI's answer could not be read.")
            }
        case .failure(.unavailable): return .needsKey
        case .failure(.failed(let why)), .failure(.http(_, let why)): return .failed(why)
        }
        var posted: [String: Date?] = [:]
        for d in result.people where !d.posts.isEmpty { posted[d.handle.lowercased()] = d.newest }
        if !posted.isEmpty {
            _ = try? record([result], handles: handles, layout: settings.favourites.showAs, now: now, updateQuiet: false)
        }
        GrokStateBox.update(store) { s in
            var f = s.favourites ?? GrokFavouritesState()
            f.people = GrokFavourites.checked(f.people ?? [:], asked: [h], posted: posted, now: now)
            s.favourites = f
        }
        return .done(posts: result.postCount, batches: 1)
    }

    /// "It's just quiet": no more hint for this handle until it changes (a changed handle starts fresh).
    public func acknowledgeQuiet(_ handle: String) {
        GrokStateBox.update(store) { s in
            var f = s.favourites ?? GrokFavouritesState()
            var people = f.people ?? [:]
            var c = people[handle.lowercased()] ?? GrokPersonCheck()
            c.acknowledgedQuiet = true
            people[handle.lowercased()] = c
            f.people = people
            s.favourites = f
        }
    }

    /// What Feeds and Settings show about Favourite people on X, read from what is stored (no request).
    public func xStatus(now: Date) -> XFavouritesStatus {
        let settings = GrokStateBox.settings(store)
        let state = GrokStateBox.state(store).favourites ?? GrokFavouritesState()
        let people = GrokFavouritesFeed.people(store)
        var checks = state.people ?? [:]
        // Backfill lastPostAt from stored digests for 0.1.1 upgraders whose GrokPersonCheck predates lastPostAt.
        let digests = GrokFavouritesDigests.load(store)
        for (handle, entry) in digests.people {
            let key = handle.lowercased()
            if checks[key]?.lastPostAt == nil {
                var c = checks[key] ?? GrokPersonCheck()
                c.lastPostAt = entry.digest.posts.compactMap(\.time).max() ?? entry.at
                checks[key] = c
            }
        }
        let hinted = people.flatMap { p in XHandleHealth.hinted(p.handles, checks: checks, now: now).map { (handle: $0, name: p.name) } }
        return XFavouritesStatus(active: settings.favourites.enabled && effective().hasConsent && !people.isEmpty,
                                 costPerRun: state.costPerRun, lastSuccessAt: state.lastSuccessAt,
                                 neverSeen: hinted.map { XFavouritesStatus.Hint(handle: $0.handle, name: $0.name) },
                                 checks: checks)
    }

    /// The reader switched between one card per person and one card per post: the items are rewritten from the
    /// latest digests, with no new request to xAI.
    @discardableResult
    public func relayoutFavourites(_ layout: GrokFavouritesLayout, now: Date) -> Bool {
        let kept = GrokFavouritesDigests.load(store)
        guard !kept.people.isEmpty, GrokFavouritesFeed.hasRow(store) else { return false }
        guard let guids = try? GrokFavouritesFeed.write(store, kept, layout: layout, now: now) else { return false }
        GrokStateBox.update(store) { s in
            var f = s.favourites ?? GrokFavouritesState()
            f.guids = guids
            s.favourites = f
        }
        return true
    }
}

/// Each favourite's latest digest, kept in the `setting` table (`grok.favourites.digests`) so a layout switch needs
/// no new request. Grok's report only (cited posts), the same text the items hold; removed with the feed.
public struct GrokFavouritesDigests: Codable, Sendable, Hashable {
    public static let key = "grok.favourites.digests"
    public struct Entry: Codable, Sendable, Hashable {
        public var digest: XPersonDigest
        /// The person item's guid (`grok:favourites:p:<handle>:<response>`).
        public var guid: String
        public var at: Date
        public var model: String
    }
    /// By lower-cased handle.
    public var people: [String: Entry] = [:]
    public init() {}

    public static func load(_ store: CounterphaseStore) -> GrokFavouritesDigests {
        (try? store.setting(key, as: GrokFavouritesDigests.self)) ?? GrokFavouritesDigests()
    }

    func save(_ store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    static func clear(_ store: CounterphaseStore) {
        _ = try? store.db.write { try $0.execute(sql: "DELETE FROM setting WHERE key = ?", arguments: [key]) }
    }
}

extension GrokFavouritesFeed {
    public static let footer = "Written by Grok (xAI) from public X posts. Post text is Grok's words and can be wrong; Show the post here gives X's exact text."
    /// Posts mode items: `x:<status id>`, so a post found in two refreshes stays one item.
    static func postGUID(_ id: String) -> String { "x:\(id)" }

    /// Favourite people's names by lower-cased handle (shown on cards; never sent to xAI).
    static func names(_ store: CounterphaseStore) -> [String: String] {
        var out: [String: String] = [:]
        for p in people(store) { for h in p.handles where out[h.lowercased()] == nil { out[h.lowercased()] = p.name } }
        return out
    }

    /// Writes the items for `layout` and removes the unseen items of the other layout (and the old one-per-batch
    /// items). People mode: one item per person, replacing that person's unseen older card. Posts mode: one item per
    /// post; unseen posts from earlier refreshes stay, like a timeline.
    static func write(_ store: CounterphaseStore, _ kept: GrokFavouritesDigests, layout: GrokFavouritesLayout, now: Date) throws -> [String] {
        let feedID = try ensureRow(store, now: now)
        let entries = kept.people.values.sorted { ($0.digest.newest ?? $0.at) > ($1.digest.newest ?? $1.at) }
        var items: [(entry: FeedEntry, gist: String, model: String)] = []
        switch layout {
        case .people:
            for e in entries {
                let d = e.digest
                let published = min(d.newest ?? e.at, now)
                let title = d.headline.isEmpty ? GrokResearchParser.clip(d.posts.first?.text ?? d.displayName, 120) : d.headline
                let entry = FeedEntry(guid: e.guid, title: title, link: d.posts.first?.url.absoluteString, author: d.displayName,
                                      published: published, text: text(d), payload: XFeedPayload(person: d).encoded())
                items.append((entry, d.summary.count <= 280 ? d.summary : String(d.summary.prefix(279)) + "…", e.model))
            }
        case .posts:
            for e in entries {
                for post in e.digest.posts {
                    let name = e.digest.displayName
                    let entry = FeedEntry(guid: postGUID(post.id), title: GrokResearchParser.clip(post.text.split(whereSeparator: \.isNewline).joined(separator: " "), 140),
                                          link: post.url.absoluteString, author: name,
                                          published: min(post.time ?? e.at, now), text: XPostText.lines(post) + "\n\n" + footer,
                                          payload: XFeedPayload(post: post, personName: name).encoded())
                    items.append((entry, "", e.model))
                }
            }
        }
        try FeedStore(store.db).record(ParsedFeed(title: GrokFavourites.title, link: nil, entries: items.map(\.entry)), feedID: feedID, now: now)
        let guids = items.map(\.entry.guid)
        try store.db.write { db in
            switch layout {
            case .people:
                // Unseen cards that are not current go: older cards of the same person, posts mode's cards, old batches.
                let marks = guids.map { _ in "?" }.joined(separator: ",")
                let notCurrent = guids.isEmpty ? "" : " AND guid NOT IN (\(marks))"
                try db.execute(sql: "DELETE FROM feed_item WHERE feed_id = ? AND seen = 0 AND saved = 0\(notCurrent)",
                               arguments: StatementArguments([feedID] as [any DatabaseValueConvertible] + guids))
            case .posts:
                try db.execute(sql: "DELETE FROM feed_item WHERE feed_id = ? AND seen = 0 AND saved = 0 AND guid LIKE 'grok:%'", arguments: [feedID])
            }
            for i in items {
                // Written by Grok: the summary model never re-summarises it.
                try db.execute(sql: "UPDATE feed_item SET gist = ?, gist_model = ? WHERE feed_id = ? AND guid = ?",
                               arguments: [i.gist, "grok:" + (i.model.isEmpty ? "xai" : i.model), feedID, i.entry.guid])
            }
        }
        return guids
    }

    /// A person item's text (Focus, search, hand-over): the summary, key takeaways, posts with their context, the
    /// quiet line and the footer.
    static func text(_ d: XPersonDigest) -> String {
        var out = [d.summary]
        if !d.shownKeyPoints.isEmpty { out.append("Key points\n" + d.shownKeyPoints.map { "• " + $0 }.joined(separator: "\n")) }
        if !d.posts.isEmpty { out.append("Posts\n" + d.posts.map { XPostText.lines($0) }.joined(separator: "\n")) }
        if !d.quiet.isEmpty { out.append("Quiet in this refresh: " + d.quiet.map { "@" + $0 }.joined(separator: ", ")) }
        out.append(footer)
        return out.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
}
