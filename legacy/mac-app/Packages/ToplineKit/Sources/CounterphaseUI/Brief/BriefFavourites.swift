// From your favourites on the Brief (8 December 2026; Marc approved the mock-up): what favourite people and starred
// sources are saying or asking, one row per person, below the urgent mail group and agents, above From your feeds.
//
// - Candidates come from Mail's and Feeds' items in memory (no store read, no fetch): unread inbox or Worth reading
//   mail, and new feed items that are not held back. Telegram never qualifies. X comes from the Grok digests Feeds
//   already holds, so no xAI call is ever made here.
// - CounterphaseCore.FavouriteBriefGrouping groups them; anything the urgent mail group shows is left out first.
// - Each person's overview and points come from one model call (FavouriteBriefEngine, wired by the runtime), cached
//   per person by an item hash so only people with new items are asked again. Calls wait two seconds after the last
//   change, two at a time (one for a model on this Mac, and only when MLXGate allows background work).
// - Without a model the rows show stored gists; a person with no gist at all is left out. Empty: no section.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseModels

/// What the runtime supplies. Nil `route` means no assistant model is chosen or allowed: stored gists show.
public struct BriefFavouritesServices {
    public struct Route: Sendable {
        public var isLocal: Bool
        /// Who answers, for the cache's record.
        public var label: String
        public var summarise: @Sendable (FavouriteBriefGroup) async -> FavouriteBriefSummary?
        public init(isLocal: Bool, label: String = "", summarise: @escaping @Sendable (FavouriteBriefGroup) async -> FavouriteBriefSummary?) {
            self.isLocal = isLocal; self.label = label; self.summarise = summarise
        }
    }

    public var route: (@MainActor () -> Route?)?
    /// Favourite people (Settings → You); read at most once a minute.
    public var people: @MainActor () -> [FavouritePerson] = { [] }
    public var loadCache: @MainActor () -> FavouriteBriefCache = { FavouriteBriefCache() }
    public var saveCache: @MainActor (FavouriteBriefCache) -> Void = { _ in }
    /// A model on this Mac runs only when nothing interactive needs it (MLXGate).
    public var allowsLocalWork: @MainActor () -> Bool = { true }
    public init() {}
}

@MainActor @Observable
public final class BriefFavouritesModel {
    public static let title = "From your favourites"
    public static let help = "What your favourite people and sources are saying or asking, across mail, feeds, YouTube and X. Only what's new since you last looked"
    public static let gistsHelp = "Showing short gists. Choose an assistant model in Settings → AI & Usage for a line per person"

    /// Every group with new items, best first (at most eight).
    public private(set) var groups: [FavouriteBriefGroup] = []
    /// What each row says, by group id: the model's answer, else stored gists.
    public private(set) var summaries: [String: FavouriteBriefSummary] = [:]
    /// Groups a call is writing now.
    public private(set) var working: Set<String> = []
    /// People opened in place.
    public var expanded: Set<String> = []
    /// "Show N more" was clicked.
    public var showingMore = false
    public var folded = false { didSet { if folded != oldValue { defaults?.set(folded, forKey: Self.foldedKey) } } }

    @ObservationIgnored public var services = BriefFavouritesServices()
    @ObservationIgnored public var debounce: Duration = .seconds(2)
    @ObservationIgnored public var now: @MainActor () -> Date = { Date() }
    @ObservationIgnored public weak var defaults: UserDefaults? {
        didSet { folded = defaults?.bool(forKey: Self.foldedKey) ?? false }
    }
    /// A summary arrived: the Brief re-picks From your feeds (what this section covers leaves it).
    @ObservationIgnored public var changed: @MainActor () -> Void = {}
    /// Model calls started (tests).
    @ObservationIgnored public private(set) var calls = 0

    @ObservationIgnored private var cache: FavouriteBriefCache?
    @ObservationIgnored private var attempted: Set<String> = []
    @ObservationIgnored private var runner: Task<Void, Never>?
    @ObservationIgnored private var peopleRead: (at: Date, list: [FavouritePerson])?
    @ObservationIgnored private var routeRead: (at: Date, route: BriefFavouritesServices.Route?)?

    static let foldedKey = "counterphase.brief.favourites.folded"
    static let promptVersion = FavouriteBriefPrompt.version

    public init() {}

    // MARK: Reading

    /// The rows to show: groups with something to say, best first.
    public var shown: [(group: FavouriteBriefGroup, summary: FavouriteBriefSummary)] {
        groups.compactMap { g in summaries[g.id].map { (g, $0) } }
    }

    /// The rows currently visible on screen (empty when folded; capped inline unless "Show more" is open).
    public var visibleShown: [(group: FavouriteBriefGroup, summary: FavouriteBriefSummary)] {
        guard !folded else { return [] }
        let all = shown
        let inline = FavouriteBriefGrouping.inlineCount(all.count)
        return showingMore ? all : Array(all.prefix(inline))
    }

    /// Groups still waiting for their first line.
    public var pending: [FavouriteBriefGroup] { groups.filter { summaries[$0.id] == nil && hasModel && !$0.modelItems.isEmpty } }
    public var isWorking: Bool { !working.isEmpty }
    /// An assistant model is chosen and allowed (as of the last pick).
    public private(set) var hasModel = false
    /// The section shows: rows, or the one "Reading…" line while the first calls run.
    public var shows: Bool { !shown.isEmpty || !pending.isEmpty }
    /// Every row came from stored gists (no model).
    public var gistsOnly: Bool { !shown.isEmpty && shown.allSatisfy { !$0.summary.fromModel } && !hasModel }

    /// Feed items this section speaks for, so From your feeds leaves them out.
    public var coveredFeedIDs: Set<Int64> {
        Set(groups.filter { summaries[$0.id] != nil || hasModel && !$0.modelItems.isEmpty }.flatMap(\.items).compactMap(\.feedID))
    }

    public func people() -> [FavouritePerson] {
        let at = now()
        if let read = peopleRead, abs(at.timeIntervalSince(read.at)) < 60 { return read.list }
        let list = services.people()
        peopleRead = (at, list)
        return list
    }

    /// Settings changed a favourite or the model: read them again at the next pick.
    public func forgetSettings() { peopleRead = nil; routeRead = nil }

    /// The assistant model as Settings has it, read at most every 30 seconds (building it reads settings and the
    /// Keychain, too much for every pick).
    func route() -> BriefFavouritesServices.Route? {
        let at = now()
        if let read = routeRead, abs(at.timeIntervalSince(read.at)) < 30 { return read.route }
        let route = services.route?()
        routeRead = (at, route)
        return route
    }

    // MARK: Updating

    /// New groups from the Brief's pick. Cached answers show at once; the rest wait for the debounced pass.
    public func update(_ next: [FavouriteBriefGroup]) {
        if next != groups { groups = next }
        let ids = Set(next.map(\.id))
        if summaries.keys.contains(where: { !ids.contains($0) }) { summaries = summaries.filter { ids.contains($0.key) } }
        expanded = expanded.intersection(ids)
        if cache == nil { cache = services.loadCache() }
        let route = route()
        if hasModel != (route != nil) { hasModel = route != nil }
        var needsCall = false
        for g in next {
            if let s = cache?.summary(for: g, promptVersion: Self.promptVersion) {
                if summaries[g.id] != s { summaries[g.id] = s }
            } else if route == nil || g.modelItems.isEmpty || attempted.contains(g.cacheKey(promptVersion: Self.promptVersion)) {
                // No model, or its call failed: the stored gists, unless a line is already showing.
                if summaries[g.id] == nil || !(summaries[g.id]!.fromModel) {
                    let gists = FavouriteBriefSummary.gists(g)
                    if summaries[g.id] != gists { summaries[g.id] = gists }
                }
            } else {
                needsCall = true
            }
        }
        if needsCall { schedule() }
    }

    private func schedule() {
        guard runner == nil else { return }
        let delay = debounce
        runner = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            await self?.drain()
            self?.runner = nil
        }
    }

    /// Calls for every group whose items changed, a few at a time, until none is left.
    private func drain() async {
        while !Task.isCancelled {
            guard let route = route() else { return }
            if route.isLocal && !services.allowsLocalWork() { return }
            let todo = groups.filter { g in
                !g.modelItems.isEmpty && cache?.summary(for: g, promptVersion: Self.promptVersion) == nil
                    && !attempted.contains(g.cacheKey(promptVersion: Self.promptVersion))
            }
            let batch = Array(todo.prefix(route.isLocal ? 1 : 2))
            guard !batch.isEmpty else { return }
            for g in batch {
                attempted.insert(g.cacheKey(promptVersion: Self.promptVersion))
                working.insert(g.id)
                calls += 1
            }
            let summarise = route.summarise
            let results = await withTaskGroup(of: (FavouriteBriefGroup, FavouriteBriefSummary?).self) { tg in
                for g in batch { tg.addTask { (g, await summarise(g)) } }
                var out: [(FavouriteBriefGroup, FavouriteBriefSummary?)] = []
                for await r in tg { out.append(r) }
                return out
            }
            for (g, s) in results { finish(g, s, route: route.label) }
            changed()
        }
    }

    private func finish(_ g: FavouriteBriefGroup, _ s: FavouriteBriefSummary?, route: String) {
        working.remove(g.id)
        let current = groups.first { $0.id == g.id }
        if let s {
            var c = cache ?? FavouriteBriefCache()
            c.store(s, for: g, promptVersion: Self.promptVersion, at: now(), route: route)
            c.prune(now: now())
            cache = c
            services.saveCache(c)
            if current != nil { summaries[g.id] = s }
        } else if let current, summaries[g.id] == nil {
            summaries[g.id] = FavouriteBriefSummary.gists(current)     // the call failed: stored gists
        }
    }

    /// Waits for the running pass (tests).
    func settled() async {
        while let r = runner { await r.value }
    }

    // MARK: Rows

    public func toggle(_ id: String) {
        if expanded.contains(id) { expanded.remove(id) } else { expanded.insert(id) }
    }
}

// MARK: - Candidates from Mail and Feeds

enum BriefFavouriteCandidates {
    /// Unread mail in the inbox or Worth reading, not snoozed, not yours. Bulk mail only from a favourite's address.
    static func mail(_ items: [MailItem], favouriteAddresses: Set<String>) -> [FavouriteBriefCandidate] {
        items.compactMap { m in
            guard m.unread, !m.mine, m.later == nil, m.inbox || m.isWorthReading else { return nil }
            let addr = m.addr.lowercased()
            if m.bulk && !favouriteAddresses.contains(addr) { return nil }
            let gist = m.summarised ? m.summary : ""
            return FavouriteBriefCandidate(ref: .mail(m.id), source: .mail, author: m.from, address: addr, title: m.subject,
                                           date: Date(timeIntervalSince1970: TimeInterval(m.ts)), text: m.snippet, gist: gist,
                                           needs: m.needs, files: m.files)
        }
    }

    /// New feed items that are not held back, never Telegram or anything AI may not use. Grok research topics count
    /// only as Favourite people on X (one person's digest or one post).
    static func feeds(_ items: [SocialItem]) -> [FavouriteBriefCandidate] {
        items.compactMap { i in
            guard !i.seen, i.covered == nil, !i.commercial, !i.overBudget, !i.backCatalogue else { return nil }
            switch i.source {
            case .telegramChannel, .telegramMessages: return nil
            case .standard: if i.aiBlocked != nil { return nil }
            case .grokResearch: break
            }
            // Grok's text reaches the model only when "Allow AI summaries" is on for X via Grok; otherwise the row
            // shows the digest Counterphase already holds.
            // Summaries switched off for its kind, source or account: the row shows, but nothing goes to the model.
            let allowed = i.automaticAIAllowed
            let date = i.published
            if let x = i.x {
                if let d = x.person {
                    var text = d.summary
                    if !d.keyPoints.isEmpty { text += "\nKey points: " + d.keyPoints.joined(separator: "; ") }
                    for p in d.posts.prefix(6) {
                        text += "\n" + (p.kind == .reply ? "Reply" : p.kind == .quote ? "Quote" : "Post") + ": " + p.text
                        if let c = p.context { text += " (in reply to: " + c.text + ")" }
                    }
                    let n = d.posts.count
                    let title = n > 0 ? "\(n) \(n == 1 ? "post" : "posts") from @\(d.handle)" : (d.headline.isEmpty ? "Posts from @\(d.handle)" : d.headline)
                    return FavouriteBriefCandidate(ref: .feed(i.id), source: .x, author: d.displayName, handle: d.handle,
                                                   favouriteName: d.favouriteName ?? "", title: title, date: d.newest ?? date,
                                                   text: text, gist: d.summary, modelAllowed: allowed)
                }
                if let p = x.post {
                    return FavouriteBriefCandidate(ref: .feed(i.id), source: .x, author: x.personName ?? p.name ?? "@" + p.handle,
                                                   handle: p.repostedBy ?? p.handle, favouriteName: x.personName ?? "",
                                                   title: "Post from @" + p.handle, date: p.time ?? date, text: p.text,
                                                   gist: i.gist.isEmpty ? p.text : i.gist, modelAllowed: allowed)
                }
                return nil
            }
            let source: FavouriteBriefSource
            if FeedVideo.of(i) != nil { source = .youtube } else {
                switch i.kind {
                case .video: source = .youtube
                case .podcast: source = .podcast
                case .newsletter: source = .newsletter
                case .post: source = .post
                case .blog, .hackernews: source = .blog
                case .topic: return nil
                }
            }
            return FavouriteBriefCandidate(ref: .feed(i.id), source: source, author: i.creator, publication: i.sourceTitle,
                                           title: i.title, date: date, text: i.text, gist: i.gist, modelAllowed: allowed)
        }
    }
}

// MARK: - On the Brief model

extension BriefModel {
    static let favouritesHideFor: Timestamp = 3 * 86_400

    /// The favourites again from memory, before From your feeds picks (it leaves out what this section covers).
    func regroupFavourites(feedItems: [SocialItem]) {
        let people = favourites.people()
        let starred = feeds?.favourites.matches ?? []
        guard !people.filter(\.prioritise).isEmpty || !starred.isEmpty else {
            if !favourites.groups.isEmpty { favourites.update([]) }
            return
        }
        let mail = overlay.isEmpty ? inputs.mail : overlay.apply(inputs.mail)
        let addresses = Set(people.filter(\.prioritise).map { $0.address.lowercased() }.filter { !$0.isEmpty })
        var candidates = BriefFavouriteCandidates.mail(mail, favouriteAddresses: addresses) + BriefFavouriteCandidates.feeds(feedItems)
        candidates.removeAll { hides("fav:" + $0.id) }
        let at = now()
        let window = FavouriteBriefGrouping.window(now: at, previousVisit: visit?.previous, calendar: calendar)
        let urgent = Set(content.mail.map { "m:\($0.id)" })
        favourites.update(FavouriteBriefGrouping.group(candidates, people: people, starred: starred, shownElsewhere: urgent,
                                                       now: at, window: window))
    }

    /// Opens the item: a mail in Mail's reader, a feed item in Feeds'.
    public func openFavourite(_ c: FavouriteBriefCandidate) {
        switch c.ref {
        case .mail(let id):
            if let m = inputs.mail.first(where: { $0.id == id }) { navigate(.mail(m)) } else { navigate(.mailID(id)) }
        case .feed(let id): navigate(.feed(id))
        }
    }

    /// Archives one favourite item through the real Mail or Feeds archive path, so learning signals and Undo behave
    /// identically whether archived from Mail, Feeds or the Brief.
    public func archiveFavourite(_ c: FavouriteBriefCandidate) {
        switch c.ref {
        case .mail(let id):
            guard let m = inputs.mail.first(where: { $0.id == id }) else { return }
            perform(.archive, on: m)
        case .feed(let id):
            guard let feeds, let item = feeds.items.first(where: { $0.id == id }) else { return }
            feeds.archive(item)
            lastUndoable = .feed
            status = "Archived in Feeds · Z to undo"
            apply(inputs)
        }
    }

    /// Archives every item in a favourite person's group through the real Mail and Feeds archive paths.
    public func archiveFavouriteGroup(_ g: FavouriteBriefGroup) {
        guard !g.items.isEmpty else { return }
        var archivedFeed = false
        for c in g.items {
            switch c.ref {
            case .mail(let id):
                if let m = inputs.mail.first(where: { $0.id == id }) { perform(.archive, on: m) }
            case .feed(let id):
                if let feeds, let item = feeds.items.first(where: { $0.id == id }) {
                    feeds.archive(item)
                    archivedFeed = true
                }
            }
        }
        if archivedFeed {
            lastUndoable = .feed
            status = g.items.count == 1 ? "Archived in Feeds · Z to undo" : "Archived \(g.items.count) items · Z to undo"
        }
        apply(inputs)
    }

    /// Opens the item with Ask about this item open and focused under its summary.
    public func askFavourite(_ c: FavouriteBriefCandidate) {
        switch c.ref {
        case .mail(let id): navigate(.askMail(id))
        case .feed(let id): navigate(.askFeed(id))
        }
    }

    public var canMarkFavouritesCaughtUp: Bool { !favourites.shown.isEmpty }

    /// Mark caught up: feed items are marked seen (they stay in Feeds); mail leaves the section for three days and stays
    /// unread in Mail. Z brings both back.
    public func markFavouritesCaughtUp() {
        let items = favourites.shown.flatMap(\.group.items)
        guard !items.isEmpty else { return }
        let feedIDs = items.compactMap(\.feedID)
        let mailKeys = items.filter { $0.mailID != nil }.map { "fav:" + $0.id }
        for id in feedIDs { feeds?.setSeen(id) }
        if !mailKeys.isEmpty {
            let until = nowStamp + Self.favouritesHideFor
            hiddenHere = hiddenHere.filter { $0.value > nowStamp }
            for k in mailKeys { hiddenHere[k] = until }
            saveHiddenHere?(hiddenHere)
        }
        lastClear = .favourites(feeds: feedIDs, mail: mailKeys)
        lastUndoable = .clear
        status = "Caught up. Feeds keeps the items; mail stays unread · Z to undo"
        favourites.showingMore = false
        apply(inputs)
    }
}
