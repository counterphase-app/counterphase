// A show's page (8 December 2026): every episode the feed lists, read on demand when the show's name is clicked and
// kept only in memory while the page is open. A filter searches titles and notes as you type; a serial show
// (`itunes:type serial`) lists oldest first with "Start from episode 1"; seasons group when the feed numbers them.
// When the feed stops short, Apple's directory may list older episodes. Each episode plays, goes to Listen later, or
// opens on its own page. Nothing here is stored except what the reader plays or saves (a position, a saved item).

import CounterphaseCore
import CounterphaseConfig
import CounterphaseStore
import Foundation
import Observation

/// One episode on a show page or in the Find box's results, from the feed or Apple's directory.
public struct PodcastListing: Sendable, Hashable, Identifiable {
    /// The feed's guid (or the directory's episodeGuid), else the audio address.
    public var key: String
    public var title: String
    public var show: String
    public var feedURL: URL?
    public var published: Date?
    public var notes: String
    /// Seconds.
    public var duration: Int?
    public var image: URL?
    public var link: URL?
    public var season: Int?
    public var number: Int?
    public var media: EpisodeMedia?
    /// The show's iTunes id (directory results).
    public var collectionID: Int?
    /// Listed by Apple's directory, not the feed.
    public var fromDirectory = false

    public var id: String { key }

    public init(key: String, title: String, show: String, feedURL: URL? = nil, published: Date? = nil, notes: String = "",
                duration: Int? = nil, image: URL? = nil, link: URL? = nil, season: Int? = nil, number: Int? = nil,
                media: EpisodeMedia? = nil, collectionID: Int? = nil, fromDirectory: Bool = false) {
        self.key = key; self.title = title; self.show = show; self.feedURL = feedURL; self.published = published; self.notes = notes
        self.duration = duration; self.image = image; self.link = link; self.season = season; self.number = number; self.media = media
        self.collectionID = collectionID; self.fromDirectory = fromDirectory
    }

    /// A feed entry as the show page lists it.
    public init(_ e: FeedEntry, show: String, feedURL: URL?, showImage: URL?) {
        self.init(key: e.guid, title: e.title, show: show, feedURL: feedURL, published: e.published, notes: e.text,
                  duration: e.duration, image: e.image.flatMap(URL.init(string:)) ?? showImage, link: e.link.flatMap(URL.init(string:)),
                  season: e.season, number: e.number, media: e.episode)
    }

    public var hasAudio: Bool { media?.playURL != nil }

    /// The knowledge key for an episode Feeds does not hold: "episode:<feed address>#<guid or audio>". Positions and
    /// the Reading list use it as they use "feed:<feed>:<item>".
    public var detachedRef: String {
        "episode:" + (feedURL.map { FeedAddress.identity($0.absoluteString) } ?? show.lowercased()) + "#" + key
    }

    /// The episode as the player takes it. `stored` is Feeds' item id for this guid, when Feeds holds it.
    public func playable(feedID: Int64?, stored: Int64?) -> PodcastEpisodeRef? {
        guard let media, media.playURL != nil else { return nil }
        let ref = (feedID != nil && stored != nil) ? "feed:\(feedID!):\(stored!)" : detachedRef
        return PodcastEpisodeRef(ref: ref, title: title, show: show, feedID: feedID, feedItemID: stored, image: image, episode: media,
                                 duration: duration.map(Double.init), notes: notes, link: link)
    }

    /// The episode as Listen later keeps it: its audio and notes copied, so it plays after the feed drops it.
    public func savedDraft(feedID: Int64?, stored: Int64?, now: Date) -> SavedItem? {
        guard let ep = playable(feedID: feedID, stored: stored) else { return nil }
        return SavedItem(ref: ep.ref, kind: .podcast, title: title.isEmpty ? show : title, source: show, url: link, feedID: feedID,
                         feedItemID: stored, image: image, text: String(notes.prefix(ReadingListCopy.maxSnapshotText)), published: published,
                         saved: now, minutes: duration.map { max(1, $0 / 60) }, episode: media)
    }
}

/// A run of episodes under one heading (a season), or the whole list with none.
public struct PodcastShowSection: Sendable, Hashable, Identifiable {
    public var title: String?
    public var episodes: [PodcastListing]
    public var id: String { title ?? "all" }
}

/// Ordering, seasons and the filter: plain functions, so tests need no view.
public enum PodcastShowList {
    /// Serial: oldest first (by season, then number, then date). Otherwise newest first.
    public static func ordered(_ list: [PodcastListing], serial: Bool) -> [PodcastListing] {
        let far = Date.distantPast
        if serial {
            return list.sorted { a, b in
                let sa = a.season ?? .max, sb = b.season ?? .max
                if sa != sb { return sa < sb }
                if let na = a.number, let nb = b.number, na != nb { return na < nb }
                return (a.published ?? far, a.key) < (b.published ?? far, b.key)
            }
        }
        return list.sorted { a, b in
            let pa = a.published ?? far, pb = b.published ?? far
            if pa != pb { return pa > pb }
            if let na = a.number, let nb = b.number, na != nb { return na > nb }
            return a.key > b.key
        }
    }

    /// Every word in the title or notes (case and accents ignored).
    public static func matches(_ l: PodcastListing, words: [String]) -> Bool {
        guard !words.isEmpty else { return true }
        let hay = (l.title + " " + l.notes).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        return words.allSatisfy { hay.contains($0) }
    }

    static func words(_ filter: String) -> [String] {
        filter.split(whereSeparator: \.isWhitespace).map { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
    }

    /// The list as the page shows it: filtered, ordered, and grouped by season when the feed has more than one.
    public static func sections(_ list: [PodcastListing], serial: Bool, filter: String = "") -> [PodcastShowSection] {
        let words = words(filter)
        let shown = ordered(list.filter { matches($0, words: words) }, serial: serial)
        guard !shown.isEmpty else { return [] }
        let seasons = Set(shown.compactMap(\.season))
        guard seasons.count > 1 else { return [PodcastShowSection(title: nil, episodes: shown)] }
        var out: [PodcastShowSection] = []
        for season in seasons.sorted(by: serial ? (<) : (>)) {
            out.append(PodcastShowSection(title: "Season \(season)", episodes: shown.filter { $0.season == season }))
        }
        let rest = shown.filter { $0.season == nil }
        if !rest.isEmpty { out.append(PodcastShowSection(title: "Other episodes", episodes: rest)) }
        return out
    }

    /// Directory episodes the feed does not carry (by guid, audio address or title), older than the feed's oldest.
    public static func older(_ directory: [PodcastListing], than feed: [PodcastListing]) -> [PodcastListing] {
        let keys = Set(feed.map(\.key))
        let audio = Set(feed.compactMap { $0.media?.audio })
        let titles = Set(feed.map { $0.title.lowercased() })
        let oldest = feed.compactMap(\.published).min()
        return directory.filter { d in
            guard !keys.contains(d.key), !(d.media.map { audio.contains($0.audio) } ?? false), !titles.contains(d.title.lowercased()) else { return false }
            guard let oldest, let p = d.published else { return true }
            return p < oldest
        }
    }
}

/// Which show a page is for.
public struct PodcastShowInfo: Sendable, Hashable {
    public var name: String
    public var publisher: String
    public var feedURL: URL
    /// Feeds' id when the show is followed.
    public var feedID: Int64?
    public var artwork: URL?
    public var itunesID: Int?

    public init(name: String, publisher: String = "", feedURL: URL, feedID: Int64? = nil, artwork: URL? = nil, itunesID: Int? = nil) {
        self.name = name; self.publisher = publisher; self.feedURL = feedURL; self.feedID = feedID; self.artwork = artwork; self.itunesID = itunesID
    }

    public init(_ show: PodcastShow, feedID: Int64? = nil) {
        self.init(name: show.name, publisher: show.publisher, feedURL: show.feedURL, feedID: feedID, artwork: show.artwork, itunesID: show.itunesID)
    }
}

/// What a show page needs from the app; tests pass fakes.
public struct PodcastShowServices {
    /// Reads the feed (on demand, not stored).
    public var fetchFeed: @Sendable (URL) async throws -> Data
    public var directory: PodcastDirectoryClient
    /// Feeds' item ids by guid for a followed show.
    public var storedIDs: (Int64) -> [String: Int64]
    public var play: (PodcastEpisodeRef) -> Void
    /// Saves to Listen later; returns the notice.
    public var listenLater: (SavedItem) -> String
    public var isSaved: (String) -> Bool
    /// Follows the show; returns Feeds' id for it.
    public var follow: (PodcastShowInfo) -> Int64?
    /// Opens a Feeds item on its episode page; false when Feeds does not list it.
    public var openInFeeds: (Int64) -> Bool
    public var now: () -> Date

    public init(fetchFeed: @escaping @Sendable (URL) async throws -> Data, directory: PodcastDirectoryClient,
                storedIDs: @escaping (Int64) -> [String: Int64] = { _ in [:] }, play: @escaping (PodcastEpisodeRef) -> Void = { _ in },
                listenLater: @escaping (SavedItem) -> String = { _ in "" }, isSaved: @escaping (String) -> Bool = { _ in false },
                follow: @escaping (PodcastShowInfo) -> Int64? = { _ in nil }, openInFeeds: @escaping (Int64) -> Bool = { _ in false },
                now: @escaping () -> Date = Date.init) {
        self.fetchFeed = fetchFeed; self.directory = directory; self.storedIDs = storedIDs; self.play = play
        self.listenLater = listenLater; self.isSaved = isSaved; self.follow = follow; self.openInFeeds = openInFeeds; self.now = now
    }
}

@MainActor @Observable
public final class PodcastShowPage: Identifiable {
    public enum Load: Equatable, Sendable { case loading, loaded, failed(String) }
    public enum Older: Equatable, Sendable { case offer, loading, none, failed, loaded(Int) }

    public nonisolated let id = UUID()
    public private(set) var show: PodcastShowInfo
    public private(set) var load: Load = .loading
    /// The feed's episodes, then any older ones from Apple's directory.
    public private(set) var episodes: [PodcastListing] = []
    public private(set) var serial = false
    public var filter = ""
    public private(set) var older: Older = .offer
    /// The episode open on its own page within the show page (one Feeds does not list).
    public var opened: PodcastListing?
    public private(set) var notice: String?
    /// Saves made here (the row says Saved at once).
    public private(set) var savedRefs: Set<String> = []

    @ObservationIgnored let services: PodcastShowServices
    @ObservationIgnored private var stored: [String: Int64] = [:]
    /// Asked to close (an episode opened in Feeds).
    @ObservationIgnored public var close: (() -> Void)?

    public init(show: PodcastShowInfo, services: PodcastShowServices) {
        self.show = show
        self.services = services
    }

    public var following: Bool { show.feedID != nil }

    public var sections: [PodcastShowSection] { PodcastShowList.sections(episodes, serial: serial, filter: filter) }

    /// "Start from episode 1": the first in listening order (serial shows only).
    public var first: PodcastListing? { serial ? PodcastShowList.ordered(episodes, serial: true).first(where: \.hasAudio) : nil }

    /// Reads the feed (and the ids Feeds holds for it).
    public func start() async {
        load = .loading
        do {
            let data = try await services.fetchFeed(show.feedURL)
            let parsed = try FeedParser.parse(data)
            if show.name.isEmpty, !parsed.title.isEmpty { show.name = parsed.title }
            let art = show.artwork ?? parsed.image.flatMap(URL.init(string:))
            if show.artwork == nil { show.artwork = art }
            episodes = parsed.entries.map { PodcastListing($0, show: show.name, feedURL: show.feedURL, showImage: art) }
            serial = parsed.serial
            if let id = show.feedID { stored = services.storedIDs(id) }
            load = .loaded
        } catch {
            load = .failed("The show's feed could not be read just now. Try again in a while.")
        }
    }

    /// Older episodes from Apple's directory: the show's id (known, or found by its name: the only words sent), then
    /// up to 200 episodes; those the feed lacks and older than its oldest are added at the end.
    public func loadOlder() async {
        older = .loading
        do {
            var id = show.itunesID
            if id == nil {
                let identity = FeedAddress.identity(show.feedURL.absoluteString)
                id = try await services.directory.search(show.name)
                    .first { FeedAddress.identity($0.feedURL.absoluteString) == identity }?.itunesID
            }
            guard let id else { older = .none; return }
            show.itunesID = id
            let feedOnly = episodes.filter { !$0.fromDirectory }
            let more = PodcastShowList.older(try await services.directory.episodes(show: id), than: feedOnly)
                .map { l -> PodcastListing in
                    var l = l
                    if l.show.isEmpty { l.show = show.name }
                    if l.feedURL == nil { l.feedURL = show.feedURL }
                    return l
                }
            episodes = feedOnly + more
            older = more.isEmpty ? .none : .loaded(more.count)
        } catch {
            older = .failed
        }
    }

    // MARK: Actions

    func storedID(_ l: PodcastListing) -> Int64? { l.fromDirectory ? nil : stored[l.key] }

    public func ref(_ l: PodcastListing) -> PodcastEpisodeRef? { l.playable(feedID: show.feedID, stored: storedID(l)) }

    public func play(_ l: PodcastListing) {
        guard let ep = ref(l) else { notice = "This episode has no audio to play."; return }
        services.play(ep)
    }

    public func startFromEpisodeOne() { if let first { play(first) } }

    public func listenLater(_ l: PodcastListing) {
        guard let draft = l.savedDraft(feedID: show.feedID, stored: storedID(l), now: services.now()) else { return }
        notice = services.listenLater(draft)
        savedRefs.insert(draft.ref)
    }

    public func isSaved(_ l: PodcastListing) -> Bool {
        guard let r = ref(l)?.ref else { return false }
        return savedRefs.contains(r) || services.isSaved(r)
    }

    /// Its own page: Feeds' reader when Feeds lists it, else the page within this one.
    public func open(_ l: PodcastListing) {
        if let id = storedID(l), services.openInFeeds(id) {
            close?()
            return
        }
        opened = l
    }

    public func follow() {
        guard !following, let id = services.follow(show) else { return }
        show.feedID = id
        stored = services.storedIDs(id)
        notice = "Following \(show.name). Its latest episodes are in Feeds → Podcasts."
    }

    public var filterLine: String? {
        guard load == .loaded else { return nil }
        if episodes.isEmpty { return "This feed lists no episodes." }
        if !filter.trimmingCharacters(in: .whitespaces).isEmpty, sections.isEmpty { return "No episode mentions that." }
        return nil
    }
}
