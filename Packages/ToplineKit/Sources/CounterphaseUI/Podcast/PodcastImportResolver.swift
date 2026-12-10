// Import podcasts: shows that arrive without a feed (Spotify's export, pasted names and links) are matched to their
// public RSS feed in Apple's podcast directory (the iTunes Search API, no key), one request at a time with a pause
// between them so a long Spotify library stays well inside the directory's limits. A pasted Spotify link is named
// first through Spotify's public oEmbed (no key, no sign-in). A show the directory does not list keeps a plain
// reason: most often a Spotify exclusive, which has no public feed.

import CounterphaseCore
import Foundation

public struct PodcastImportResolver: Sendable {
    public static let spotifyOEmbedHost = "open.spotify.com"
    /// The pause between directory requests (Apple asks for about 20 a minute).
    public static let defaultSpacing: Duration = .seconds(3)
    /// How long to wait once when the directory says it is busy, if it gives no Retry-After.
    public static let busyWait: Duration = .seconds(20)

    public static let spotifyOnly = "No public feed: likely a Spotify exclusive"
    public static let noMatch = "Not found in Apple's podcast directory"
    public static let busy = "Apple's directory is busy; try again in a minute"
    public static let unreadable = "That link could not be read"
    public static let unreachable = "Apple's directory did not answer; try again later"

    let http: any ConnectionHTTP
    let spacing: Duration
    let sleep: @Sendable (Duration) async throws -> Void

    public init(http: any ConnectionHTTP, spacing: Duration = PodcastImportResolver.defaultSpacing,
                sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.http = http; self.spacing = spacing; self.sleep = sleep
    }

    /// How many shows need the network (those without a feed).
    public static func pending(_ shows: [PodcastImportShow]) -> Int { shows.filter { $0.feedURL == nil }.count }

    /// Every show, in order; those without a feed get one from the directory, or a `problem`. `fromSpotify`: the list
    /// came from Spotify, so a show the directory lacks is called a likely Spotify exclusive.
    public func resolve(_ shows: [PodcastImportShow], fromSpotify: Bool = false, progress: @escaping @Sendable (Int, Int) async -> Void = { _, _ in }) async -> [PodcastImportShow] {
        let total = Self.pending(shows)
        var done = 0
        var requests = 0
        var out: [PodcastImportShow] = []
        for var show in shows {
            if show.feedURL != nil { out.append(show); continue }
            if Task.isCancelled { show.problem = "Not looked up"; out.append(show); continue }
            await resolveOne(&show, spotify: fromSpotify, requests: &requests)
            out.append(show)
            done += 1
            await progress(done, total)
        }
        return out
    }

    // MARK: One show

    private func resolveOne(_ show: inout PodcastImportShow, spotify: Bool, requests: inout Int) async {
        let fromSpotify = spotify || show.link.map { $0.host?.lowercased() == Self.spotifyOEmbedHost } ?? false
        if let link = show.link, link.host?.lowercased() != Self.spotifyOEmbedHost {
            await resolveAppLink(link, &show, requests: &requests)
            return
        }
        if show.title.isEmpty, let link = show.link {
            switch await get(Self.oEmbedURL(link), requests: &requests, json: true) {
            case .ok(let data): show.title = Self.oEmbedTitle(data) ?? ""
            case .busy: show.problem = Self.busy; return
            case .failed: break
            }
            guard !show.title.isEmpty else { show.problem = Self.unreadable; return }
        }
        guard let url = PodcastDirectory.searchURL(show.title) else { show.problem = Self.noMatch; return }
        switch await get(url, requests: &requests, json: true) {
        case .ok(let data):
            let found = (try? PodcastDirectory.shows(fromJSON: data)) ?? []
            if let best = Self.best(found, title: show.title, publisher: show.publisher) {
                show.feedURL = best.feedURL
                if show.publisher.isEmpty { show.publisher = best.publisher }
            } else {
                show.problem = fromSpotify ? Self.spotifyOnly : Self.noMatch
            }
        case .busy: show.problem = Self.busy
        case .failed: show.problem = Self.unreachable
        }
    }

    /// An Apple Podcasts or Overcast link carries the show's id; a Pocket Casts or Overcast share page is read once.
    private func resolveAppLink(_ link: URL, _ show: inout PodcastImportShow, requests: inout Int) async {
        let url: URL
        switch PodcastDirectory.link(link.absoluteString) {
        case .appleID(let id)?: url = PodcastDirectory.lookupURL(id)
        case .page(let page)?:
            switch await get(page, requests: &requests, json: false) {
            case .ok(let data):
                let html = String(decoding: data.prefix(600_000), as: UTF8.self)
                let clues = PodcastDirectory.clues(inHTML: html, page: page)
                if let id = clues.itunesID { url = PodcastDirectory.lookupURL(id); break }
                if let feed = clues.feed {
                    show.feedURL = feed
                    if show.title.isEmpty { show.title = FeedDiscovery.feeds(inHTML: html, page: page).first?.title ?? "" }
                    return
                }
                show.problem = Self.unreadable; return
            case .busy: show.problem = Self.busy; return
            case .failed: show.problem = Self.unreadable; return
            }
        default: show.problem = Self.unreadable; return
        }
        switch await get(url, requests: &requests, json: true) {
        case .ok(let data):
            guard let first = ((try? PodcastDirectory.shows(fromJSON: data)) ?? []).first else { show.problem = Self.noMatch; return }
            show.feedURL = first.feedURL
            if show.title.isEmpty { show.title = first.name }
            if show.publisher.isEmpty { show.publisher = first.publisher }
        case .busy: show.problem = Self.busy
        case .failed: show.problem = Self.unreachable
        }
    }

    // MARK: Requests

    enum Answer { case ok(Data), busy, failed }

    /// One GET, after the pause; a 403 or 429 waits once (Retry-After, else `busyWait`) and tries again.
    func get(_ url: URL, requests: inout Int, json: Bool) async -> Answer {
        let headers = ["Accept": json ? "application/json" : "text/html"]
        for attempt in 0..<2 {
            if requests > 0 { try? await sleep(spacing) }
            requests += 1
            guard let r = try? await http.get(url, headers: headers) else { return .failed }
            if (200..<300).contains(r.status) { return .ok(r.data) }
            guard [403, 429, 503].contains(r.status) else { return .failed }
            if attempt == 0 { try? await sleep(r.retryAfter.map { .seconds(min($0, 120)) } ?? Self.busyWait) }
        }
        return .busy
    }

    /// `https://open.spotify.com/oembed?url=https://open.spotify.com/show/<id>`.
    public static func oEmbedURL(_ show: URL) -> URL {
        var c = URLComponents()
        c.scheme = "https"; c.host = spotifyOEmbedHost; c.path = "/oembed"
        c.queryItems = [URLQueryItem(name: "url", value: show.absoluteString)]
        return c.url!
    }

    static func oEmbedTitle(_ data: Data) -> String? {
        struct O: Decodable { var title: String? }
        return (try? JSONDecoder().decode(O.self, from: data))?.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
    }

    // MARK: Matching

    /// The directory result that is the same show: the same name (ignoring case, accents, punctuation and a leading
    /// "The"), preferring the same publisher; or the same publisher with one name containing the other.
    public static func best(_ found: [PodcastShow], title: String, publisher: String) -> PodcastShow? {
        let t = normalise(title), pub = normalise(publisher)
        guard !t.isEmpty else { return nil }
        let same = found.filter { normalise($0.name) == t }
        if !pub.isEmpty, let both = same.first(where: { normalise($0.publisher) == pub }) { return both }
        if let first = same.first { return first }
        guard !pub.isEmpty else { return nil }
        return found.first { s in
            let n = normalise(s.name)
            return normalise(s.publisher) == pub && !n.isEmpty && (n.contains(t) || t.contains(n))
        }
    }

    static func normalise(_ s: String) -> String {
        let folded = s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        let kept = folded.map { $0.isLetter || $0.isNumber ? $0 : " " }
        var words = String(kept).split(separator: " ").map(String.init)
        if words.first == "the", words.count > 1 { words.removeFirst() }
        return words.joined(separator: " ")
    }
}
