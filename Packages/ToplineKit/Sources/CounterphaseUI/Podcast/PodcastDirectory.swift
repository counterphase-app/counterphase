// Find a podcast by name (8 December 2026): nobody knows a show's RSS address, so the Add field in Settings → Feeds
// and Feeds → Podcasts take a show's name, or a link copied from a podcast app. Names go to Apple's public podcast
// directory (the iTunes Search API, no key); only the words typed are sent, through the ephemeral connection client
// (no cookies, no cache). Apple, Overcast and Pocket Casts links are read for the show's iTunes id or its feed.

import CounterphaseCore
import Foundation

/// One show from the directory: what a result row shows, and the feed that Add follows.
public struct PodcastShow: Sendable, Equatable, Identifiable, Hashable {
    public var name: String
    public var publisher: String
    public var feedURL: URL
    public var artwork: URL?
    public var itunesID: Int?

    public var id: String { feedURL.absoluteString }

    public init(name: String, publisher: String, feedURL: URL, artwork: URL? = nil, itunesID: Int? = nil) {
        self.name = name; self.publisher = publisher; self.feedURL = feedURL; self.artwork = artwork; self.itunesID = itunesID
    }

    /// The feed's host, which Add allows (stated in the row's hover).
    public var host: String { feedURL.host(percentEncoded: false)?.lowercased() ?? "" }
}

/// What the Add field's text asks for.
public enum PodcastQuery: Equatable, Sendable {
    /// Words: search the directory for them.
    case name(String)
    /// An Apple Podcasts (or Overcast itunes…) link: look the id up.
    case appleID(Int)
    /// A podcast app's share page (Overcast +…, Pocket Casts): read it once for the show's id or feed.
    case page(URL)
    /// Not for the finder: a feed or site address, or nothing.
    case none
}

public enum PodcastDirectory {
    public static let host = "itunes.apple.com"
    public static let limit = 8
    /// The privacy line on the finder's hover.
    public static let privacyLine = "Searching asks Apple's podcast directory for the name you type."
    /// A share link from Overcast or Pocket Casts is read once.
    public static let pageLine = "A link from Overcast or Pocket Casts is read once to find the show."

    // MARK: Requests

    /// `https://itunes.apple.com/search?media=podcast&term=…&limit=8`: the words only.
    public static func searchURL(_ term: String) -> URL? {
        let words = term.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !words.isEmpty else { return nil }
        var c = URLComponents()
        c.scheme = "https"; c.host = host; c.path = "/search"
        c.queryItems = [URLQueryItem(name: "media", value: "podcast"), URLQueryItem(name: "term", value: words),
                        URLQueryItem(name: "limit", value: String(limit))]
        return c.url
    }

    /// `https://itunes.apple.com/search?media=podcast&entity=podcastEpisode&term=…&limit=8`: episodes by the words.
    public static func episodeSearchURL(_ term: String) -> URL? {
        guard var c = searchURL(term).flatMap({ URLComponents(url: $0, resolvingAgainstBaseURL: false) }) else { return nil }
        c.queryItems?.insert(URLQueryItem(name: "entity", value: "podcastEpisode"), at: 1)
        return c.url
    }

    /// `https://itunes.apple.com/lookup?id=<digits>&entity=podcastEpisode&limit=200`: the show's episodes Apple knows.
    public static func episodesLookupURL(_ id: Int, limit: Int = 200) -> URL {
        URL(string: "https://\(host)/lookup?id=\(id)&entity=podcastEpisode&limit=\(limit)")!
    }

    /// `https://itunes.apple.com/lookup?id=<digits>&entity=podcast`.
    public static func lookupURL(_ id: Int) -> URL {
        URL(string: "https://\(host)/lookup?id=\(id)&entity=podcast")!
    }

    // MARK: Answers

    private struct Answer: Decodable {
        struct Result: Decodable {
            var kind: String?
            var wrapperType: String?
            var collectionId: Int?
            var trackId: Int?
            var collectionName: String?
            var trackName: String?
            var artistName: String?
            var feedUrl: String?
            var artworkUrl100: String?
            var artworkUrl60: String?
            var artworkUrl600: String?
            var artworkUrl160: String?
            // Episodes (entity=podcastEpisode)
            var episodeUrl: String?
            var episodeGuid: String?
            var episodeContentType: String?
            var releaseDate: String?
            var trackTimeMillis: Int?
            var description: String?
            var shortDescription: String?
            var trackViewUrl: String?
        }
        var results: [Result]
    }

    /// The shows in a search or lookup answer that carry a usable feed address, in the directory's order, once each.
    public static func shows(fromJSON data: Data) throws -> [PodcastShow] {
        let answer = try JSONDecoder().decode(Answer.self, from: data)
        var seen = Set<String>()
        var out: [PodcastShow] = []
        for r in answer.results {
            if let kind = r.kind, kind != "podcast" { continue }
            if r.wrapperType == "podcastEpisode" || r.episodeUrl != nil { continue }
            guard let raw = r.feedUrl?.trimmingCharacters(in: .whitespaces), let feed = URL(string: raw),
                  let scheme = feed.scheme?.lowercased(), ["http", "https"].contains(scheme), feed.host != nil else { continue }
            guard seen.insert(feed.absoluteString).inserted else { continue }
            let name = (r.collectionName ?? r.trackName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let art = (r.artworkUrl100 ?? r.artworkUrl600 ?? r.artworkUrl60).flatMap(URL.init(string:))
            out.append(PodcastShow(name: name.isEmpty ? (feed.host ?? "") : name,
                                   publisher: (r.artistName ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                                   feedURL: feed, artwork: art, itunesID: r.collectionId ?? r.trackId))
        }
        return out
    }

    /// The episodes in a search or lookup answer that carry an audio address, in the directory's order, once each.
    public static func episodes(fromJSON data: Data) throws -> [PodcastListing] {
        let answer = try JSONDecoder().decode(Answer.self, from: data)
        let iso = ISO8601DateFormatter()
        var seen = Set<String>()
        var out: [PodcastListing] = []
        for r in answer.results where r.wrapperType == "podcastEpisode" || r.kind == "podcast-episode" {
            guard let audio = r.episodeUrl.flatMap({ EpisodeMedia.webURL($0.trimmingCharacters(in: .whitespaces)) }) else { continue }
            let guid = r.episodeGuid?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            let key = guid ?? audio.absoluteString
            guard seen.insert(key).inserted else { continue }
            let feed = r.feedUrl.flatMap { URL(string: $0.trimmingCharacters(in: .whitespaces)) }
            let notes = FeedParser.plain(r.description ?? r.shortDescription ?? "")
            out.append(PodcastListing(key: key, title: (r.trackName ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                                      show: (r.collectionName ?? "").trimmingCharacters(in: .whitespacesAndNewlines), feedURL: feed,
                                      published: r.releaseDate.flatMap { iso.date(from: $0) },
                                      notes: String(notes.prefix(6000)),
                                      duration: r.trackTimeMillis.flatMap { $0 > 0 ? $0 / 1000 : nil },
                                      image: (r.artworkUrl160 ?? r.artworkUrl600 ?? r.artworkUrl60).flatMap(URL.init(string:)),
                                      link: r.trackViewUrl.flatMap(URL.init(string:)),
                                      media: EpisodeMedia(audio: audio.absoluteString, type: r.episodeContentType),
                                      collectionID: r.collectionId, fromDirectory: true))
        }
        return out
    }

    // MARK: What was typed

    /// A name rather than an address: words with a space, or one word without a dot, and no slashes or scheme.
    public static func looksLikeName(_ text: String) -> Bool {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.count >= 2, !s.contains("://"), !s.contains("/"), !s.hasPrefix("@") else { return false }
        if s.contains(where: \.isWhitespace) { return true }
        return !s.contains(".") && !s.contains("@")
    }

    /// Classifies the Add field's text.
    public static func query(_ text: String) -> PodcastQuery {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return .none }
        if let link = link(s) { return link }
        if looksLikeName(s) { return .name(s) }
        return .none
    }

    /// An Apple Podcasts, Overcast or Pocket Casts link, or nil for any other address.
    public static func link(_ text: String) -> PodcastQuery? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.contains("://") { s = "https://" + s }
        guard let c = URLComponents(string: s), let host = c.host?.lowercased(),
              ["http", "https", "itms-podcasts", "podcast", "pcast"].contains(c.scheme?.lowercased() ?? "") else { return nil }
        let bare = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        let path = c.path
        switch bare {
        case "podcasts.apple.com", "itunes.apple.com":
            // /gb/podcast/the-show/id1234567890 (?i= names an episode; the show is the same)
            if let id = appleID(inPath: path) { return .appleID(id) }
            return nil
        case "overcast.fm":
            // overcast.fm/itunes1234567890/the-show, or a +share page for a show or an episode
            if let first = path.split(separator: "/").first {
                if first.hasPrefix("itunes"), let id = Int(first.dropFirst(6)), id > 0 { return .appleID(id) }
                if first.hasPrefix("+"), let u = page(c) { return .page(u) }
            }
            return nil
        case "pca.st", "pocketcasts.com", "play.pocketcasts.com":
            guard !path.isEmpty, path != "/", let u = page(c) else { return nil }
            return .page(u)
        default:
            return nil
        }
    }

    /// The digits after the last "id" in an Apple Podcasts path.
    static func appleID(inPath path: String) -> Int? {
        for part in path.split(separator: "/").reversed() where part.hasPrefix("id") {
            if let id = Int(part.dropFirst(2)), id > 0 { return id }
        }
        return nil
    }

    private static func page(_ c: URLComponents) -> URL? {
        var c = c
        c.scheme = "https"
        c.query = nil; c.fragment = nil
        return c.url
    }

    /// What a podcast app's page says about its show: an iTunes id (from an Apple Podcasts or Overcast link) or the
    /// RSS feed it advertises. Either may be missing.
    public static func clues(inHTML html: String, page: URL) -> (itunesID: Int?, feed: URL?) {
        let feed = FeedDiscovery.feeds(inHTML: html, page: page).first?.url
        let patterns = [#"podcasts\.apple\.com/[^"'\s<>]*?/id(\d{4,})"#, #"itunes\.apple\.com/[^"'\s<>]*?/id(\d{4,})"#,
                        #"overcast\.fm/itunes(\d{4,})"#, #"["']itunes_?id["']\s*:\s*["']?(\d{4,})"#, #"\bid=(\d{6,})&(?:amp;)?entity=podcast"#]
        for p in patterns {
            guard let r = try? NSRegularExpression(pattern: p, options: [.caseInsensitive]),
                  let m = r.firstMatch(in: html, range: NSRange(html.startIndex..., in: html)),
                  let range = Range(m.range(at: 1), in: html), let id = Int(html[range]), id > 0 else { continue }
            return (id, feed)
        }
        return (nil, feed)
    }
}

/// Asks the directory, through a connection client (the live one is ephemeral: no cookies, no cache).
public struct PodcastDirectoryClient: Sendable {
    public enum Failure: Error, Equatable { case unreachable, unreadableLink }

    var http: any ConnectionHTTP

    public init(http: any ConnectionHTTP) { self.http = http }

    private static let json = ["Accept": "application/json"]

    public func search(_ term: String) async throws -> [PodcastShow] {
        guard let url = PodcastDirectory.searchURL(term) else { return [] }
        return try await shows(url)
    }

    public func lookup(_ id: Int) async throws -> [PodcastShow] {
        try await shows(PodcastDirectory.lookupURL(id))
    }

    /// Episodes whose title or notes match the words.
    public func searchEpisodes(_ term: String) async throws -> [PodcastListing] {
        guard let url = PodcastDirectory.episodeSearchURL(term) else { return [] }
        return try await episodes(url)
    }

    /// The episodes Apple's directory lists for a show (up to 200, newest first).
    public func episodes(show id: Int) async throws -> [PodcastListing] {
        try await episodes(PodcastDirectory.episodesLookupURL(id))
    }

    private func episodes(_ url: URL) async throws -> [PodcastListing] {
        let r: ConnectionHTTPResponse
        do { r = try await http.get(url, headers: Self.json) } catch { throw Failure.unreachable }
        guard (200..<300).contains(r.status), let list = try? PodcastDirectory.episodes(fromJSON: r.data) else { throw Failure.unreachable }
        return list
    }

    private func shows(_ url: URL) async throws -> [PodcastShow] {
        let r: ConnectionHTTPResponse
        do { r = try await http.get(url, headers: Self.json) } catch { throw Failure.unreachable }
        guard (200..<300).contains(r.status), let shows = try? PodcastDirectory.shows(fromJSON: r.data) else { throw Failure.unreachable }
        return shows
    }

    /// A podcast app's page: its iTunes id is looked up; else the feed it advertises is offered under the page's title.
    public func resolve(page: URL) async throws -> [PodcastShow] {
        let r: ConnectionHTTPResponse
        do { r = try await http.get(page, headers: ["Accept": "text/html"]) } catch { throw Failure.unreachable }
        guard (200..<300).contains(r.status) else { throw Failure.unreadableLink }
        let html = String(decoding: r.data.prefix(600_000), as: UTF8.self)
        let clues = PodcastDirectory.clues(inHTML: html, page: page)
        if let id = clues.itunesID, let found = try? await lookup(id), !found.isEmpty { return found }
        if let feed = clues.feed {
            let title = FeedDiscovery.feeds(inHTML: html, page: page).first?.title ?? ""
            return [PodcastShow(name: title.isEmpty ? (feed.host ?? "") : title, publisher: "", feedURL: feed)]
        }
        throw Failure.unreadableLink
    }
}
