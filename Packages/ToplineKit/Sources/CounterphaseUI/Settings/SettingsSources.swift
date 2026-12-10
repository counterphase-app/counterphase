// R3-D Settings → Out there as "Sources": a card per kind of source, each opening its own section. This file is the
// model: drafts and lookups per section, the shared import preview (OPML, who you follow, exported CSVs) with its
// batch consent for new sites, and the cards' counts and status. Every new host is agreed before its first request;
// following-list lookups disclose the API host and are asked once, not remembered. Signing in to Mastodon and the
// Bluesky handle go through `SocialSignIn`, which onboarding shares.

import Foundation
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore

/// A preview of feeds to add from a file or a following list. Nothing is stored or fetched until confirmed.
public struct SourceImport: Sendable, Hashable {
    public enum Origin: Sendable, Hashable { case opml, following, file }

    public var origin: Origin
    public var section: OutThereSection
    /// "From feeds.opml", "Who @ada@social.example follows".
    public var heading: String
    public var candidates: [SourceCandidate]
    /// Titles already followed (or listed twice).
    public var already: [String]
    /// The accounts of a following list already followed in Counterphase, shown ticked and greyed in the picker.
    public var followed: [SourceCandidate] = []
    public var invalid: [OPMLPreview.Invalid]
    public var upgraded: Int
    public var selected: Set<String>
    /// New sites the reader ticked in the batch consent.
    public var hostsTicked: Set<String> = []
    /// The signed-in Mastodon account this list was read with, so adding from it counts towards "follows imported".
    public var account: String?
    /// Whose follows these are ("@ada@social.example"), for a following list.
    public var source = ""

    public init(origin: Origin, section: OutThereSection, heading: String, candidates: [SourceCandidate], already: [String] = [],
                invalid: [OPMLPreview.Invalid] = [], upgraded: Int = 0, selectAll: Bool) {
        self.origin = origin; self.section = section; self.heading = heading; self.candidates = candidates
        self.already = already; self.invalid = invalid; self.upgraded = upgraded
        selected = selectAll ? Set(candidates.filter { $0.url != nil }.map(\.id)) : []
    }

    /// From an OPML preview: every addition, chosen; folders kept as groups.
    public init(opml: OPMLPreview, heading: String = "From your OPML file") {
        let c = opml.additions.map { SourceCandidate(url: $0.url, kind: $0.kind, title: $0.title.isEmpty ? $0.host : $0.title, detail: $0.host, label: $0.label) }
        var names: [String] = []
        for d in opml.duplicates where !names.contains(d) { names.append(d) }
        self.init(origin: .opml, section: .feeds, heading: heading, candidates: c, already: names, invalid: opml.invalid,
                  upgraded: opml.upgraded, selectAll: true)
    }

    /// Candidates split from the ones already followed.
    public static func following(_ list: [SourceCandidate], existing: [FeedSource], section: OutThereSection, heading: String,
                                 origin: Origin = .following) -> SourceImport {
        let known = Set(existing.map(\.identity))
        var fresh: [SourceCandidate] = [], already: [String] = [], followed: [SourceCandidate] = []
        for c in list where RetiredFeed.matching(c.host) == nil {
            if known.contains(c.id) {
                if !already.contains(c.title) { already.append(c.title) }
                if !followed.contains(where: { $0.id == c.id }) { followed.append(c) }
            } else {
                fresh.append(c)
            }
        }
        var i = SourceImport(origin: origin, section: section, heading: heading, candidates: fresh, already: already, selectAll: origin != .following)
        i.followed = followed
        return i
    }

    /// A Mastodon or Bluesky following list: chosen in the "Choose who to follow" sheet.
    public var isSocialFollowing: Bool { origin != .opml && (section == .mastodon || section == .bluesky) }

    /// Whether `c` matches the picker's search (name or handle, ignoring case and accents); everything for an empty one.
    public static func matches(_ c: SourceCandidate, _ query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespaces).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        guard !q.isEmpty else { return true }
        let words = q.split(separator: " ").map(String.init)
        let hay = (c.title + " " + c.detail).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        return words.allSatisfy { hay.contains($0.hasPrefix("@") && $0.count > 1 ? String($0.dropFirst()) : $0) }
    }

    /// Candidates the search shows, in list order.
    public func visible(matching query: String) -> [SourceCandidate] { candidates.filter { Self.matches($0, query) } }

    /// Already-followed accounts the search shows.
    public func visibleFollowed(matching query: String) -> [SourceCandidate] { followed.filter { Self.matches($0, query) } }

    /// Select all / Deselect all, for what the search shows only; choices hidden by the search are kept.
    public mutating func setAll(_ on: Bool, matching query: String) {
        for c in visible(matching: query) where c.url != nil { if on { selected.insert(c.id) } else { selected.remove(c.id) } }
    }

    public var pickable: [SourceCandidate] { candidates.filter { $0.url != nil } }
    public var chosen: [SourceCandidate] { pickable.filter { selected.contains($0.id) } }

    /// Sites among the chosen feeds that still need the reader's OK.
    public func newHosts(allowed: [String]) -> [String] {
        Array(Set(chosen.map(\.host)).subtracting(allowed)).filter { !$0.isEmpty }.sorted()
    }

    /// Folder (or empty) → candidates, in file order.
    public var groups: [(label: String, items: [SourceCandidate])] {
        var out: [(label: String, items: [SourceCandidate])] = []
        var index: [String: Int] = [:]
        for c in candidates {
            if let i = index[c.label] { out[i].items.append(c) } else { index[c.label] = out.count; out.append((c.label, [c])) }
        }
        return out
    }

    public mutating func setAll(_ on: Bool) { selected = on ? Set(pickable.map(\.id)) : [] }

    public mutating func toggle(_ id: String) { if selected.contains(id) { selected.remove(id) } else { selected.insert(id) } }

    public mutating func setGroup(_ label: String, _ on: Bool) {
        for c in candidates where c.label == label && c.url != nil { if on { selected.insert(c.id) } else { selected.remove(c.id) } }
    }

    public var summary: String {
        var parts = ["\(chosen.count) of \(pickable.count) chosen"]
        if !already.isEmpty { parts.append("\(already.count) already followed") }
        let unusable = invalid.count + candidates.count - pickable.count
        if unusable > 0 { parts.append("\(unusable) not usable") }
        if upgraded > 0 { parts.append("\(upgraded) moved to https") }
        return parts.joined(separator: " · ")
    }
}

/// The Feeds section's lookup of a website address.
public enum SiteLookup: Sendable, Equatable {
    case idle, checking
    /// The page lists several feeds (or one on a site not yet agreed): the reader picks.
    case choose([DiscoveredFeed])
    /// The page could not be read or lists no feed; "Add anyway" adds the address as given.
    case failed(String)
}

public struct SourceCardStatus: Sendable, Hashable {
    public enum Tone: Sendable, Hashable { case off, ok, waiting, problem }
    public var count: Int
    public var text: String
    public var tone: Tone

    /// Mastodon's and Bluesky's cards (9 December 2026): profile feeds are public, so without a sign-in the card says
    /// "1 public feed" rather than suggesting an account is connected; with one, "Signed in · 3 feeds".
    public static func social(feeds n: Int, signedIn: Bool, waiting: Int, failing: Int) -> SourceCardStatus {
        let feeds = "\(n) \(signedIn ? "" : "public ")\(n == 1 ? "feed" : "feeds")"
        if n == 0 { return signedIn ? .init(count: 0, text: "Signed in", tone: .ok) : .init(count: 0, text: "Not set up", tone: .off) }
        if waiting > 0 { return .init(count: n, text: "Waiting for your OK", tone: .waiting) }
        if failing > 0 { return .init(count: n, text: failing == 1 ? "1 not reading" : "\(failing) not reading", tone: .problem) }
        return .init(count: n, text: signedIn ? "Signed in · \(feeds)" : feeds, tone: .ok)
    }
}

public struct OutThereSourcesState: Sendable {
    public var section: OutThereSection?
    public var profileDraft = "" { didSet { if profileDraft != oldValue { profileTicked = false } } }
    public var profileTicked = false
    public var topicDraft = ""
    public var topicProvider = TopicProvider.googleNews { didSet { if topicProvider != oldValue { topicTicked = false } } }
    public var topicTicked = false
    public var alertDraft = "" { didSet { if alertDraft != oldValue { alertTicked = false } } }
    public var alertTicked = false
    public var lookup = SiteLookup.idle
    public var discoveredPick: DiscoveredFeed?
    public var discoveredTicked = false
    public var pendingImport: SourceImport?
    public var busy = false
    /// A problem in the open section, in plain words.
    public var problem: String?
    /// Batch consent on "Waiting for your OK".
    public var waitingTicked: Set<String> = []
    public init() {}
}

extension SettingsModel {
    // MARK: Sections

    public func openSection(_ s: OutThereSection?) {
        let keepImport = outThere.pendingImport.flatMap { $0.section == s ? $0 : nil }
        let waiting = outThere.waitingTicked
        outThere = OutThereSourcesState()
        outThere.section = s
        outThere.pendingImport = keepImport
        outThere.waitingTicked = waiting
        if keepImport == nil { opmlPreview = nil; opmlProblem = nil }
        notice = nil
    }

    public func feeds(in s: OutThereSection) -> [FeedSource] { feeds.filter { OutThereSection.of($0) == s } }

    public func cardStatus(_ s: OutThereSection) -> SourceCardStatus {
        switch s {
        case .telegramMessages:
            guard let t = services.telegram else { return .init(count: 0, text: "Not available yet", tone: .off) }
            return .init(count: 0, text: t.auth.isReady ? "Connected" : "Not signed in", tone: t.auth.isReady ? .ok : .off)
        case .grok:
            let e = GrokEffective(GrokStateBox.settings(store), file: services.config().grok)
            let n = e.topics.count
            if n == 0 { return .init(count: 0, text: "Not set up", tone: .off) }
            if !e.hasConsent { return .init(count: n, text: "Waiting for your OK", tone: .waiting) }
            let failing = e.topics.filter { (GrokStateBox.state(store).topics[$0.id]?.failures ?? 0) > 0 }.count
            if failing > 0 { return .init(count: n, text: failing == 1 ? "1 not running" : "\(failing) not running", tone: .problem) }
            return .init(count: n, text: "Ready", tone: .ok)
        case .newsletters:
            let n = feeds(in: s).count
            if n == 0 { return .init(count: 0, text: newsletterSenders.isEmpty ? "None in your mail" : "\(newsletterSenders.count) in your mail", tone: .off) }
            return .init(count: n, text: "Read on this Mac", tone: .ok)
        case .mastodon, .bluesky:
            let list = feeds(in: s).filter(\.enabled)
            let signedIn = s == .mastodon ? social.connection != nil : social.blueskyConnection != nil
            return SourceCardStatus.social(feeds: list.count, signedIn: signedIn,
                                           waiting: FeedStore.pendingHosts(list, allowed: allowedHosts).count,
                                           failing: list.filter { $0.error != nil }.count)
        default:
            let list = feeds(in: s).filter(\.enabled)
            if list.isEmpty { return .init(count: 0, text: "Not set up", tone: .off) }
            let waiting = FeedStore.pendingHosts(list, allowed: allowedHosts).count
            if waiting > 0 { return .init(count: list.count, text: "Waiting for your OK", tone: .waiting) }
            let failing = list.filter { $0.error != nil }.count
            if failing > 0 { return .init(count: list.count, text: failing == 1 ? "1 not reading" : "\(failing) not reading", tone: .problem) }
            return .init(count: list.count, text: "All reading", tone: .ok)
        }
    }

    /// A feed was added (or sites allowed): the sources signal, with its name for the Brief's "Adding …" line.
    private func added(_ text: String, name: String?) {
        reloadOutThere()
        services.sourcesChanged(.feeds(adding: name))
        notice = text
    }

    /// Adds one feed after its host is allowed (or the reader just ticked its disclosure).
    private func addOne(_ url: URL, kind: FeedURL.Kind, title: String, ticked: Bool) -> Bool {
        let host = url.host(percentEncoded: false)?.lowercased() ?? ""
        if let retired = RetiredFeed.matching(host) { outThere.problem = retired.localizedDescription; return false }
        guard allowedHosts.contains(host) || ticked else { outThere.problem = "Tick the box to allow \(host) first."; return false }
        do {
            if !allowedHosts.contains(host) { try FeedStore.allow(host, in: store) }
            try FeedStore(store.db).add(url, kind: kind, title: title, now: services.now())
            outThere.problem = nil
            return true
        } catch {
            outThere.problem = "That could not be added."
            return false
        }
    }

    /// The disclosure to tick before `host`'s first request, or nil once it is agreed.
    public func disclosure(for host: String?) -> String? {
        guard let host, !host.isEmpty, !allowedHosts.contains(host) else { return nil }
        return FeedStore.disclosure(host: host)
    }

    // MARK: Feeds: a feed or any website

    /// Adds the pasted address. A YouTube, Mastodon, Bluesky, Hacker News or topic address is added as it is; any
    /// other site is looked at first (after its host is agreed): a feed is added with its title, a page has its
    /// advertised feeds read from its <link rel="alternate"> tags.
    public func findFeed() async {
        guard let c = feedCandidate else { outThere.problem = feedMissing; return }
        guard c.kind == .blog else { addFeed(); return }
        guard feedMissing == nil else { outThere.problem = feedMissing; return }
        let host = c.url.host(percentEncoded: false)?.lowercased() ?? ""
        do { if !allowedHosts.contains(host) { try FeedStore.allow(host, in: store); reloadOutThere() } } catch {
            outThere.problem = "That could not be saved."; return
        }
        outThere.lookup = .checking
        outThere.problem = nil
        let page = SourceAddress.upgraded(c.url)
        do {
            let r = try await services.sourcesHTTP.get(page, headers: ["Accept": "application/rss+xml, application/atom+xml, application/feed+json, text/html;q=0.9, */*;q=0.5"])
            guard (200..<300).contains(r.status) else {
                outThere.lookup = .failed("\(host) answered HTTP \(r.status), so Counterphase could not check it.")
                return
            }
            if let parsed = try? FeedParser.parse(r.data) {
                outThere.lookup = .idle
                if addOne(page, kind: parsed.isPodcast ? .podcast : .blog, title: parsed.title, ticked: true) {
                    feedDraft = ""
                    added("Added \(parsed.title.isEmpty ? host : parsed.title). It is fetched now and then about every half hour.",
                          name: parsed.title.isEmpty ? host : parsed.title)
                }
                return
            }
            let html = String(decoding: r.data.prefix(600_000), as: UTF8.self)
            let found = FeedDiscovery.feeds(inHTML: html, page: page)
            if found.isEmpty {
                outThere.lookup = .failed("That page names no feed. Look for an RSS link on the site, or add the address anyway.")
            } else if found.count == 1, allowedHosts.contains(found[0].host) {
                outThere.lookup = .idle
                if addOne(found[0].url, kind: .blog, title: found[0].title, ticked: true) {
                    feedDraft = ""
                    added("Found and added \(found[0].title.isEmpty ? found[0].host : found[0].title).",
                          name: found[0].title.isEmpty ? found[0].host : found[0].title)
                }
            } else {
                outThere.lookup = .choose(found)
                outThere.discoveredPick = found.count == 1 ? found[0] : nil
            }
        } catch {
            outThere.lookup = .failed("Could not reach \(host). Check the address, or add it anyway.")
        }
    }

    public func pickDiscovered(_ f: DiscoveredFeed) {
        outThere.discoveredPick = f
        outThere.discoveredTicked = false
        if allowedHosts.contains(f.host) { addDiscovered() }
    }

    public func addDiscovered() {
        guard let f = outThere.discoveredPick else { return }
        guard addOne(f.url, kind: .blog, title: f.title, ticked: outThere.discoveredTicked) else { return }
        feedDraft = ""
        outThere.lookup = .idle
        outThere.discoveredPick = nil
        added("Added \(f.title.isEmpty ? f.host : f.title).", name: f.title.isEmpty ? f.host : f.title)
    }

    /// Import podcasts…: the guided sheet. The ticked shows are followed as podcasts (allowing each feed's site).
    public func openPodcastImport() {
        let store = store, now = services.now
        podcastImport = PodcastImportModel(
            resolver: PodcastImportResolver(http: services.sourcesHTTP),
            followed: { PodcastImportRow.followed(in: store) },
            add: { [weak self] rows in
                let n = await PodcastImportRow.followInBackground(rows, in: store, now: now())
                if n > 0 { self?.added("Following \(n) imported \(n == 1 ? "show" : "shows").", name: n == 1 ? rows.first?.title : nil) }
                return n
            })
    }

    /// A show from the podcast finder: its feed is followed as a podcast (Add agrees to its host, stated on hover).
    public func addPodcast(_ show: PodcastShow) -> Bool {
        if let retired = RetiredFeed.matching(show.host) { outThere.problem = retired.localizedDescription; return false }
        do {
            try FeedStore.addPodcast(show, in: store, now: services.now())
            outThere.problem = nil
            added("Added \(show.name). Its latest episodes are in Feeds → Podcasts.", name: show.name)
            return true
        } catch {
            notice = "That show could not be added."
            return false
        }
    }

    /// After a failed check: the address as typed, the old way.
    public func addFeedAnyway() {
        outThere.lookup = .idle
        feedConsentTicked = true
        addFeed()
    }

    // MARK: Mastodon, Bluesky and YouTube profiles

    /// The feed a profile draft would add in `section`, or a hint.
    public func profileTarget(_ s: OutThereSection) -> (url: URL, title: String)? {
        let d = outThere.profileDraft
        guard RetiredFeed.at(d) == nil else { return nil }
        switch s {
        case .mastodon:
            guard let account = MastodonAddress.parse(d), RetiredFeed.matching(account.instance) == nil else { return nil }
            return (account.feed, account.handle)
        case .bluesky: return BlueskyAddress.parse(d).map { (BlueskyAddress.feed($0), "@" + $0) }
        case .youtube:
            if case .feed(let u)? = YouTubeAddress.target(d) { return (u, "") }
            return nil
        default: return nil
        }
    }

    /// The host the profile draft needs agreed (YouTube handles need the page first, on the same host).
    public func profileHost(_ s: OutThereSection) -> String? {
        if s == .youtube, case .page? = YouTubeAddress.target(outThere.profileDraft) { return YouTubeAddress.host }
        return profileTarget(s)?.url.host(percentEncoded: false)?.lowercased()
    }

    public func profileHint(_ s: OutThereSection) -> String? {
        let d = outThere.profileDraft.trimmingCharacters(in: .whitespaces)
        guard !d.isEmpty else { return nil }
        if let retired = RetiredFeed.at(d) { return retired.localizedDescription }
        if s == .youtube, case .page(_, let handle)? = YouTubeAddress.target(d) {
            return "Counterphase reads \(handle)'s channel page once to find its feed."
        }
        if let t = profileTarget(s) { return "Will read \(t.url.absoluteString)" }
        switch s {
        case .mastodon: return "Use @name@server, or the profile's address."
        case .bluesky: return "Use a handle such as @name.bsky.social, or the profile's address."
        default: return "Use @handle, a channel address or a channel id (UC…)."
        }
    }

    public func addProfile(_ s: OutThereSection) async {
        let ticked = outThere.profileTicked
        if s == .youtube, case .page(let page, let handle)? = YouTubeAddress.target(outThere.profileDraft) {
            guard allowedHosts.contains(YouTubeAddress.host) || ticked else { outThere.problem = "Tick the box to allow www.youtube.com first."; return }
            do { if !allowedHosts.contains(YouTubeAddress.host) { try FeedStore.allow(YouTubeAddress.host, in: store); reloadOutThere() } } catch { return }
            outThere.busy = true
            defer { outThere.busy = false }
            do {
                // SOCS=CAI answers YouTube's cookie question with "reject all", so the page itself comes back.
                let r = try await services.sourcesHTTP.get(page, headers: ["Accept": "text/html", "Cookie": "SOCS=CAI", "Accept-Language": "en-GB,en;q=0.8"])
                let html = String(decoding: r.data, as: UTF8.self)
                guard (200..<300).contains(r.status), let id = YouTubeAddress.channelID(inHTML: html) else {
                    outThere.problem = r.status == 404 ? "\(handle) was not found on YouTube." : "YouTube's page for \(handle) did not say which channel it is. Paste the channel's address instead."
                    return
                }
                let title = YouTubeAddress.channelTitle(inHTML: html)
                if addOne(YouTubeAddress.feed(channelID: id), kind: .video, title: title.isEmpty ? handle : title, ticked: true) {
                    outThere.profileDraft = ""
                    added("Added \(title.isEmpty ? handle : title).", name: title.isEmpty ? handle : title)
                }
            } catch {
                outThere.problem = "Could not reach YouTube. Try again in a moment."
            }
            return
        }
        guard let t = profileTarget(s) else { outThere.problem = profileHint(s); return }
        let kind: FeedURL.Kind = s == .youtube ? .video : .post
        if addOne(t.url, kind: kind, title: t.title, ticked: ticked) {
            outThere.profileDraft = ""
            added("Added \(t.title.isEmpty ? "the channel" : t.title). It is fetched now and then about every half hour.",
                  name: t.title.isEmpty ? t.url.host(percentEncoded: false) : t.title)
        }
    }

    // MARK: Import who you follow

    /// Signs in to Mastodon in the browser sheet and previews who the account follows (private lists included).
    public func signInMastodon() async {
        outThere.problem = nil
        if let i = await social.signInMastodon(existing: feeds) { outThere.pendingImport = i }
    }

    /// Reads the signed-in account's follows again.
    public func readMastodonAgain() async {
        outThere.problem = nil
        if let i = await social.readMastodon(existing: feeds) { outThere.pendingImport = i }
    }

    /// The public list only, without signing in.
    public func publicMastodon() async {
        outThere.problem = nil
        if let i = await social.publicMastodon(existing: feeds) { outThere.pendingImport = i }
    }

    public func signOutMastodon() async {
        await social.signOutMastodon()
        notice = "Signed out of Mastodon. The sign-in was removed from this Mac."
    }

    /// Bluesky by handle: follows are public, so a handle is enough to read them.
    public func lookUpBluesky() async {
        outThere.problem = nil
        if let i = await social.lookUpBluesky(existing: feeds) { outThere.pendingImport = i }
    }

    /// Bluesky with an app password, for replying; then who the account follows.
    public func signInBluesky() async {
        outThere.problem = nil
        if let i = await social.signInBluesky(existing: feeds) { outThere.pendingImport = i }
    }

    public func readBlueskyAgain() async {
        outThere.problem = nil
        if let i = await social.readBluesky(existing: feeds) { outThere.pendingImport = i }
    }

    public func signOutBluesky() async {
        await social.signOutBluesky()
        notice = "Signed out of Bluesky. The session was removed from this Mac."
    }

    /// Mastodon's "Allow replying": a second sign-in that adds the reply permission.
    public func allowMastodonReplies() async {
        await social.allowMastodonReplies()
        if social.connection?.canReply == true { notice = "Replying is allowed. Counterphase posts only when you press Send." }
    }

    /// A dropped or chosen CSV: Mastodon's following export or Google Takeout's YouTube subscriptions.
    public func previewCSV(_ data: Data, name: String = "") {
        let text = String(decoding: data, as: UTF8.self)
        switch ExportedFollows.format(text) {
        case .mastodon?:
            let list = ExportedFollows.mastodon(text)
            guard !list.isEmpty else { outThere.problem = "That file lists no accounts."; return }
            outThere.section = .mastodon
            outThere.pendingImport = .following(list, existing: feeds, section: .mastodon, heading: name.isEmpty ? "From your following list" : "From \(name)", origin: .file)
        case .youtubeTakeout?:
            let list = ExportedFollows.youtubeTakeout(text)
            guard !list.isEmpty else { outThere.problem = "That file lists no channels."; return }
            outThere.section = .youtube
            outThere.pendingImport = .following(list, existing: feeds, section: .youtube, heading: name.isEmpty ? "From your YouTube subscriptions" : "From \(name)", origin: .file)
        case nil:
            outThere.problem = "That file is neither a Mastodon following list nor YouTube's subscriptions.csv."
        }
    }

    /// An OPML file read into the shared preview (and `opmlPreview`, which older callers read).
    public func previewOPML(_ data: Data, name: String, in section: OutThereSection = .feeds) {
        previewOPML(data)
        if !name.isEmpty { updateImport { $0.heading = "From \(name)" } }
        if section != .feeds, outThere.pendingImport != nil {
            updateImport { $0.section = section }
            outThere.section = section
        }
    }

    public func updateImport(_ change: (inout SourceImport) -> Void) {
        guard var i = outThere.pendingImport else { return }
        change(&i)
        outThere.pendingImport = i
    }

    public func cancelImport() {
        outThere.pendingImport = nil
        opmlPreview = nil
        opmlProblem = nil
    }

    /// Adds the chosen feeds (labels kept) in one transaction, allows the sites ticked in the batch consent; the rest
    /// wait under "Waiting for your OK" with nothing fetched.
    public func confirmImport() {
        guard let i = outThere.pendingImport else { return }
        let chosen = i.chosen
        let hosts = i.newHosts(allowed: allowedHosts).filter { i.hostsTicked.contains($0) }
        do {
            try FeedStore.allow(hosts: hosts, in: store)
            let n = try FeedStore(store.db).addMany(chosen.compactMap { c in c.url.map { ($0, c.kind, c.title, c.label) } }, now: services.now())
            social.recordImported(chosen.count, account: i.account)
            outThere.pendingImport = nil
            opmlPreview = nil
            reloadOutThere()
            services.sourcesChanged(.feeds(adding: SourceChange.feedsName(n, single: chosen.first?.title)))
            let waiting = FeedStore.pendingHosts(feeds, allowed: allowedHosts).count
            notice = "Added \(n) \(n == 1 ? "feed" : "feeds")." + (waiting > 0 ? " \(waiting) \(waiting == 1 ? "site waits" : "sites wait") for your OK before anything is fetched." : "")
        } catch {
            notice = "That could not be saved."
        }
    }

    // MARK: Waiting for your OK

    public func allowWaiting() {
        let hosts = pendingHosts.filter { outThere.waitingTicked.contains($0) }
        guard !hosts.isEmpty else { return }
        do {
            try FeedStore.allow(hosts: hosts, in: store)
            outThere.waitingTicked = []
            added("Allowed \(hosts.count) \(hosts.count == 1 ? "site" : "sites"). Their feeds are fetched now.",
                  name: hosts.count == 1 ? hosts[0] : "\(hosts.count) sites")
        } catch {
            notice = "That could not be saved."
        }
    }

    // MARK: Topics and alerts

    public var newsLocale: NewsLocale {
        NewsLocale.resolve(languages: favouriteLanguages.split(whereSeparator: { $0 == "," || $0 == " " }).map(String.init))
    }

    public var topicURL: URL? { TopicFeed.url(query: outThere.topicDraft, provider: outThere.topicProvider, locale: newsLocale) }

    public func followTopic() {
        guard let url = topicURL else { outThere.problem = "Type a few words to follow."; return }
        let q = TopicFeed.cleanQuery(outThere.topicDraft)
        if addOne(url, kind: .topic, title: q, ticked: outThere.topicTicked) {
            outThere.topicDraft = ""
            outThere.topicTicked = false
            added("Following “\(q)” through \(outThere.topicProvider.title), as a digest.", name: "“\(q)”")
        }
    }

    public func addAlert() {
        guard let url = TopicFeed.googleAlert(outThere.alertDraft) else {
            outThere.problem = "That is not a Google Alerts feed address (google.com/alerts/feeds/…)."; return
        }
        if addOne(url, kind: .topic, title: "Google Alert", ticked: outThere.alertTicked) {
            outThere.alertDraft = ""
            added("Added your Google Alert. Its title comes with the first fetch.", name: "your Google Alert")
        }
    }

    // MARK: Hacker News

    public var followsHackerNews: Bool { !feeds(in: .hackernews).isEmpty }

    public func followHackerNews() {
        guard !followsHackerNews else { return }
        if addOne(HackerNews.topStories, kind: .hackernews, title: "Hacker News", ticked: outThere.profileTicked) {
            outThere.profileTicked = false
            added("Following Hacker News stories with \(FeedDefaults.minPoints) points or more.", name: "Hacker News")
        }
    }
}
