// Find a podcast by name: the state behind the finder in Settings → Feeds and Feeds → Podcasts. Typing waits a moment
// (debounce) before the directory is asked; a newer text cancels an older search. Add follows the show through the
// feed-add path (FeedStore, kind podcast), so it lands in Feeds → Podcasts with its episodes ready to Play.

import AppKit
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Observation

@MainActor @Observable
public final class PodcastFinder {
    public enum State: Equatable, Sendable {
        case idle
        case searching
        case shows([PodcastShow])
        /// The directory knows no show by that name.
        case nothing
        /// The directory could not be reached: paste the feed address instead.
        case failed
        /// A podcast app's link that names no show Counterphase can find.
        case unreadableLink
    }

    public private(set) var state: State = .idle
    /// The text last asked about (trimmed).
    public private(set) var query: PodcastQuery = .none
    /// Feeds followed from here or already followed: their rows say Added.
    public private(set) var added: Set<String> = []
    /// Small artwork, read once per show through the same ephemeral client.
    public private(set) var artwork: [URL: NSImage] = [:]
    /// Episodes matching the words (Feeds → Podcasts only: `searchesEpisodes`).
    public private(set) var episodes: [PodcastListing] = []
    /// Episodes saved to Listen later from here.
    public private(set) var savedEpisodes: Set<String> = []
    public private(set) var notice: String?

    /// Also ask for episodes by the words (Feeds → Podcasts; Settings finds shows only).
    @ObservationIgnored public var searchesEpisodes = false
    /// Plays one episode without following its show.
    @ObservationIgnored public var playEpisode: ((PodcastEpisodeRef) -> Void)?
    /// Saves one episode to Listen later; returns the notice.
    @ObservationIgnored public var saveEpisode: ((SavedItem) -> String)?
    /// Opens a show's page (its whole list of episodes).
    @ObservationIgnored public var openShow: ((PodcastShowInfo) -> Void)?
    @ObservationIgnored public var now: () -> Date = Date.init

    @ObservationIgnored var client: PodcastDirectoryClient
    @ObservationIgnored public var debounce: Duration = .milliseconds(450)
    /// Follows a show; returns false when it could not be added (the caller says why).
    @ObservationIgnored public var add: ((PodcastShow) -> Bool)?
    /// Whether a feed is already followed (by normalised address).
    @ObservationIgnored public var isFollowing: ((URL) -> Bool)?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var artworkTasks: Set<URL> = []

    public init(http: any ConnectionHTTP = URLSessionConnectionHTTP()) {
        client = PodcastDirectoryClient(http: http)
    }

    public func use(_ http: any ConnectionHTTP) { client = PodcastDirectoryClient(http: http) }

    /// Whether the finder has something to show for `text` (a name or a podcast app's link).
    public static func handles(_ text: String) -> Bool { PodcastDirectory.query(text) != .none }

    /// The text changed: ask again after a pause, cancelling the last ask.
    public func update(_ text: String) {
        let q = PodcastDirectory.query(text)
        guard q != query || state == .failed else { return }
        task?.cancel()
        query = q
        guard q != .none else { state = .idle; return }
        state = .searching
        let wait = debounce
        task = Task { [weak self] in
            if wait > .zero { try? await Task.sleep(for: wait) }
            guard !Task.isCancelled else { return }
            await self?.run(q)
        }
    }

    /// Asks now (the field's Return, and tests).
    public func run(_ q: PodcastQuery) async {
        query = q
        state = .searching
        let result: State
        do {
            var shows: [PodcastShow] = []
            var found: [PodcastListing] = []
            switch q {
            case .none: state = .idle; return
            case .name(let words):
                if searchesEpisodes {
                    // Both at once; either may fail alone.
                    let client = client
                    async let s = try? client.search(words)
                    async let e = try? client.searchEpisodes(words)
                    let (gotShows, gotEpisodes) = await (s, e)
                    if gotShows == nil && gotEpisodes == nil { throw PodcastDirectoryClient.Failure.unreachable }
                    shows = gotShows ?? []
                    found = (gotEpisodes ?? []).filter(\.hasAudio)
                } else {
                    shows = try await client.search(words)
                }
            case .appleID(let id): shows = try await client.lookup(id)
            case .page(let url): shows = try await client.resolve(page: url)
            }
            guard !Task.isCancelled, q == query else { return }
            episodes = found
            if shows.isEmpty && found.isEmpty {
                if case .name = q { result = .nothing } else { result = .unreadableLink }
            } else {
                result = .shows(shows)
            }
        } catch PodcastDirectoryClient.Failure.unreadableLink {
            result = .unreadableLink
        } catch {
            if case .name = q { result = .failed } else { result = .unreadableLink }
        }
        guard !Task.isCancelled, q == query else { return }
        state = result
        if case .shows(let shows) = result {
            for s in shows where isFollowing?(s.feedURL) == true { added.insert(s.id) }
            loadArtwork(shows)
        }
    }

    public func clear() {
        task?.cancel()
        query = .none
        state = .idle
        episodes = []
        notice = nil
    }

    // MARK: Episodes

    public func play(_ l: PodcastListing) {
        guard let ep = l.playable(feedID: nil, stored: nil) else { return }
        playEpisode?(ep)
    }

    public func listenLater(_ l: PodcastListing) {
        guard let draft = l.savedDraft(feedID: nil, stored: nil, now: now()), let save = saveEpisode else { return }
        notice = save(draft)
        savedEpisodes.insert(l.id)
    }

    /// The show an episode belongs to, as a directory result (to follow it or open its page).
    public func show(of l: PodcastListing) -> PodcastShow? {
        guard let feed = l.feedURL else { return nil }
        return PodcastShow(name: l.show, publisher: "", feedURL: feed, artwork: l.image, itunesID: l.collectionID)
    }

    public func isFollowing(_ l: PodcastListing) -> Bool {
        guard let s = show(of: l) else { return false }
        return added.contains(s.id) || isFollowing?(s.feedURL) == true
    }

    /// Follows the show; the row then says Added.
    @discardableResult
    public func follow(_ show: PodcastShow) -> Bool {
        guard !added.contains(show.id), let add else { return false }
        guard add(show) else { return false }
        added.insert(show.id)
        return true
    }

    public func isAdded(_ show: PodcastShow) -> Bool { added.contains(show.id) }

    private func loadArtwork(_ shows: [PodcastShow]) {
        let http = client.http
        for url in shows.compactMap(\.artwork) where artwork[url] == nil && !artworkTasks.contains(url) {
            artworkTasks.insert(url)
            Task { [weak self] in
                guard let r = try? await http.get(url, headers: ["Accept": "image/*"]), (200..<300).contains(r.status),
                      let image = NSImage(data: r.data) else { return }
                self?.artwork[url] = image
            }
        }
    }

    // MARK: What the finder says

    /// One plain line for the state, or nil when the results speak for themselves.
    public var line: String? {
        switch state {
        case .idle: return nil
        case .shows: return notice
        case .searching:
            if case .name = query { return "Searching…" }
            return "Reading the link…"
        case .nothing: return "No show by that name. Try other words, or paste the feed address."
        case .failed: return "Apple's podcast directory did not answer. Paste the feed address instead."
        case .unreadableLink: return "Counterphase can't read that link. Paste the show's feed address instead."
        }
    }
}

extension FeedStore {
    /// Follows a podcast found by name or link: allows its feed's host (Add is the agreement, stated on hover) and
    /// adds the feed as a podcast. Returns the show's name for the notice.
    @discardableResult
    public static func addPodcast(feedURL: URL, name: String, in store: CounterphaseStore, now: Date) throws -> Int64 {
        let host = feedURL.host(percentEncoded: false)?.lowercased() ?? ""
        if let retired = RetiredFeed.matching(host) { throw retired }
        if !host.isEmpty, !allowedHosts(store).contains(host) { try allow(host, in: store) }
        return try FeedStore(store.db).add(feedURL, kind: .podcast, title: name, now: now)
    }

    @discardableResult
    public static func addPodcast(_ show: PodcastShow, in store: CounterphaseStore, now: Date) throws -> Int64 {
        try addPodcast(feedURL: show.feedURL, name: show.name, in: store, now: now)
    }

    /// Feeds' item ids by guid for one feed (a show page matches its episodes to them).
    public func itemIDs(feedID: Int64) -> [String: Int64] {
        let rows = (try? db.read { try Row.fetchAll($0, sql: "SELECT guid, id FROM feed_item WHERE feed_id = ?", arguments: [feedID]) }) ?? []
        return Dictionary(rows.map { ($0["guid"] as String, $0["id"] as Int64) }, uniquingKeysWith: { a, _ in a })
    }

    /// A followed feed as a show page opens it.
    public func showInfo(feedID: Int64) -> PodcastShowInfo? {
        guard let f = ((try? feeds()) ?? []).first(where: { $0.id == feedID }) else { return nil }
        return PodcastShowInfo(name: f.displayTitle, feedURL: f.url, feedID: f.id)
    }

    /// Whether `url` is already followed (by normalised address).
    public func follows(_ url: URL) -> Bool {
        let identity = FeedAddress.identity(url.absoluteString)
        return ((try? feeds()) ?? []).contains { FeedAddress.identity($0.url.absoluteString) == identity }
    }
}
