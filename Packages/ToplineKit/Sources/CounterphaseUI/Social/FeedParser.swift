// R2-D Out there: RSS 2.0 and Atom feeds in pure Swift (Foundation's XMLParser). Blogs, YouTube channel feeds
// (Atom with media:group), Mastodon profile RSS and Bluesky profile RSS all come through here. No network; the
// fetcher hands bytes in. HTML in descriptions is reduced to plain text.

import Foundation
import CounterphaseCore
import CounterphaseMail

public struct ParsedFeed: Sendable, Hashable {
    public var title: String
    public var link: String?
    public var entries: [FeedEntry]
    /// R3-B: an RSS feed with audio enclosures or iTunes tags. Only episode metadata is kept; audio is never fetched.
    public var isPodcast = false
    /// `<itunes:type>serial</itunes:type>`: a show meant to be heard from episode 1 (show page: oldest first).
    public var serial = false
    /// The show's own artwork (`itunes:image` on the channel).
    public var image: String? = nil

    public init(title: String, link: String?, entries: [FeedEntry], isPodcast: Bool = false, serial: Bool = false, image: String? = nil) {
        self.title = title; self.link = link; self.entries = entries; self.isPodcast = isPodcast; self.serial = serial; self.image = image
    }
}

public struct FeedEntry: Sendable, Hashable {
    /// guid / id, else the link, else the title.
    public var guid: String
    public var title: String
    public var link: String?
    public var author: String?
    public var published: Date?
    /// Plain text from the description, content or media description.
    public var text: String
    /// Hacker News points.
    public var points: Int? = nil
    /// The picture the feed names for the item (media:thumbnail, media:content, an image enclosure, the first <img>).
    public var image: String? = nil
    /// A YouTube video's id: `yt:videoId`, a youtube.com/v/… media:content, or the "yt:video:" entry id.
    public var videoID: String? = nil
    /// Seconds, when the feed says (media:content duration, yt:duration, itunes:duration).
    public var duration: Int? = nil
    /// The item's own markup (content:encoded, Atom content, a description with tags, JSON Feed content_html), for the
    /// reader's typeset text. Never shown as HTML: ArticleExtract reads it into blocks.
    public var html: String? = nil
    /// Structured data Counterphase wrote itself (X via Grok's `XFeedPayload` JSON); never from a fetched feed.
    public var payload: String? = nil
    /// A podcast episode's audio enclosure, chapters and transcript links (podcast player, slice 1).
    public var episode: EpisodeMedia? = nil
    /// A link-blog post's own page on the feed's site, when `link` is the article it points to elsewhere (Atom
    /// rel=related or via, RSS guid or comments, a trailing ★ or "permalink" anchor, JSON Feed `url` beside
    /// `external_url`); nil otherwise.
    public var permalink: String? = nil
    /// `itunes:season` and `itunes:episode`, when the feed numbers its episodes (show page).
    public var season: Int? = nil
    public var number: Int? = nil

    public init(guid: String, title: String, link: String?, author: String?, published: Date?, text: String, points: Int? = nil,
                image: String? = nil, videoID: String? = nil, duration: Int? = nil, html: String? = nil, payload: String? = nil,
                episode: EpisodeMedia? = nil) {
        self.guid = guid; self.title = title; self.link = link; self.author = author; self.published = published; self.text = text
        self.points = points; self.image = image; self.videoID = videoID; self.duration = duration; self.html = html
        self.payload = payload; self.episode = episode
    }
}

public enum FeedParseError: Error, Equatable { case notAFeed, malformed(String) }

public enum FeedParser {
    public static func parse(_ data: Data) throws -> ParsedFeed {
        if data.prefix(64).first(where: { !($0 == 0x20 || $0 == 0x0A || $0 == 0x0D || $0 == 0x09 || $0 == 0xEF || $0 == 0xBB || $0 == 0xBF) }) == UInt8(ascii: "{") {
            return try jsonFeed(data)
        }
        let delegate = Delegate()
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = false
        parser.shouldResolveExternalEntities = false
        parser.delegate = delegate
        let ok = parser.parse()
        guard delegate.kind != nil else {
            throw ok ? FeedParseError.notAFeed : FeedParseError.malformed(parser.parserError.map { "\($0.localizedDescription)" } ?? "unreadable")
        }
        let entries = delegate.entries.compactMap { $0.entry(feedLink: delegate.feedLink) }
        // Only treat a feed as a podcast show when most of its entries actually carry playable audio (Substack
        // newsletters include `<itunes:author>` with no audio, and blogs occasionally embed one stray episode).
        let audioCount = entries.filter { $0.episode != nil }.count
        let isPodcast = entries.isEmpty ? delegate.podcast : (audioCount > 0 && audioCount * 2 >= entries.count)
        return ParsedFeed(title: delegate.feedTitle.trimmed, link: delegate.feedLink, entries: entries, isPodcast: isPodcast,
                          serial: delegate.serial, image: delegate.channelImage)
    }

    /// JSON Feed 1.0/1.1 (jsonfeed.org).
    static func jsonFeed(_ data: Data) throws -> ParsedFeed {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw FeedParseError.malformed("not valid JSON") }
        guard (root["version"] as? String)?.contains("jsonfeed.org") == true, let items = root["items"] as? [[String: Any]] else {
            throw FeedParseError.notAFeed
        }
        func author(_ o: [String: Any]) -> String? {
            if let a = o["author"] as? [String: Any], let n = a["name"] as? String { return n }
            if let list = o["authors"] as? [[String: Any]], let n = list.first?["name"] as? String { return n }
            return nil
        }
        let feedAuthor = author(root)
        let entries: [FeedEntry] = items.compactMap { i in
            // A link post names both: the article (`external_url`) is the link, the post itself (`url`) its permalink.
            let own = i["url"] as? String, external = i["external_url"] as? String
            let link = external != nil && own != nil && external != own ? external : own ?? external
            let permalink = link == external && own != external ? own : nil
            let rawTitle = plain(i["title"] as? String ?? "")
            let body = plain((i["content_html"] as? String) ?? (i["content_text"] as? String) ?? (i["summary"] as? String) ?? "")
            let id = (i["id"] as? String) ?? (i["id"] as? NSNumber)?.stringValue ?? link ?? rawTitle
            guard !id.isEmpty, !(rawTitle.isEmpty && body.isEmpty) else { return nil }
            let title = rawTitle.isEmpty ? String(body.prefix(90)) + (body.count > 90 ? "\u{2026}" : "") : rawTitle
            let when = (i["date_published"] as? String).flatMap { FeedParser.date($0) } ?? (i["date_modified"] as? String).flatMap { FeedParser.date($0) }
            let image = FeedParser.imageURL((i["image"] as? String) ?? (i["banner_image"] as? String))
                ?? FeedParser.firstImage(in: (i["content_html"] as? String) ?? "")
            let audio = (i["attachments"] as? [[String: Any]])?.first { a in
                (a["url"] as? String).map { EpisodeMedia.isAudio(url: $0, type: a["mime_type"] as? String) } == true
            }
            let episode = audio.flatMap { a -> EpisodeMedia? in
                guard let url = a["url"] as? String, EpisodeMedia.webURL(url) != nil else { return nil }
                let size = (a["size_in_bytes"] as? NSNumber)?.int64Value
                return EpisodeMedia(audio: url, type: a["mime_type"] as? String, length: size.flatMap { $0 > 0 ? $0 : nil })
            }
            let seconds = (audio?["duration_in_seconds"] as? NSNumber).map { Int($0.doubleValue) }
            var entry = FeedEntry(guid: id, title: title, link: link, author: author(i) ?? feedAuthor, published: when, text: String(body.prefix(6000)),
                                  image: image, duration: seconds.flatMap { $0 > 0 ? $0 : nil },
                                  html: FeedParser.articleHTML(i["content_html"] as? String, nil), episode: episode)
            entry.permalink = permalink
            return entry
        }
        let audioCount = entries.filter { $0.episode != nil }.count
        let audio = !entries.isEmpty && audioCount > 0 && audioCount * 2 >= entries.count
        return ParsedFeed(title: (root["title"] as? String ?? "").trimmed, link: root["home_page_url"] as? String, entries: entries, isPodcast: audio)
    }

    // MARK: Dates

    static let rfc822: [DateFormatter] = [
        "EEE, dd MMM yyyy HH:mm:ss zzz", "EEE, dd MMM yyyy HH:mm:ss Z", "dd MMM yyyy HH:mm:ss Z", "EEE, dd MMM yyyy HH:mm zzz",
        "EEE, d MMM yyyy HH:mm:ss zzz", "EEE, d MMM yyyy HH:mm:ss Z",
    ].map { f in
        let d = DateFormatter()
        d.locale = Locale(identifier: "en_US_POSIX")
        d.timeZone = TimeZone(identifier: "UTC")
        d.dateFormat = f
        return d
    }
    static let dateLock = NSLock()

    public static func date(_ text: String) -> Date? {
        let s = text.trimmed
        guard !s.isEmpty else { return nil }
        if let d = AgentDates.parse(s) { return d }
        return dateLock.withLock { rfc822.lazy.compactMap { $0.date(from: s) }.first }
    }

    // MARK: Article markup

    /// The markup the reader typesets: the full content when there is some, else a description that has tags. Capped.
    static func articleHTML(_ content: String?, _ description: String?) -> String? {
        for c in [content, description] {
            guard let c = c?.trimmed, !c.isEmpty, ArticleExtract.looksLikeHTML(c) else { continue }
            return String(c.prefix(ArticleExtract.maxBytes))
        }
        return nil
    }

    // MARK: Images

    /// An absolute http(s) address for a picture, or nil. Shown over https only; http is upgraded when loaded.
    static func imageURL(_ s: String?) -> String? {
        guard let s = s?.trimmed, !s.isEmpty, s.count <= 2048, let u = URL(string: decodeEntities(s)),
              ["http", "https"].contains(u.scheme?.lowercased() ?? ""), u.host() != nil else { return nil }
        return u.absoluteString
    }

    /// The first <img src> in an HTML fragment that is not a tracking pixel (width or height of 1).
    static func firstImage(in html: String) -> String? {
        guard html.contains("<img") || html.contains("<IMG"),
              let re = try? NSRegularExpression(pattern: "<img\\b[^>]*>", options: .caseInsensitive) else { return nil }
        let ns = html as NSString
        for m in re.matches(in: html, range: NSRange(location: 0, length: min(ns.length, 200_000))) {
            let tag = ns.substring(with: m.range)
            if tag.range(of: "(width|height)\\s*=\\s*[\"']?1[\"'\\s/>]", options: [.regularExpression, .caseInsensitive]) != nil { continue }
            guard let src = attribute("src", in: tag), let url = imageURL(src) else { continue }
            return url
        }
        return nil
    }

    static func attribute(_ name: String, in tag: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: "\\b\(name)\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", options: .caseInsensitive),
              let m = re.firstMatch(in: tag, range: NSRange(location: 0, length: (tag as NSString).length)) else { return nil }
        let ns = tag as NSString
        for i in 2...4 where m.range(at: i).location != NSNotFound { return ns.substring(with: m.range(at: i)) }
        return nil
    }

    // MARK: Text

    /// HTML to plain text: tags dropped, block ends as spaces, entities decoded, whitespace collapsed.
    public static func plain(_ html: String) -> String {
        var s = html
        for pattern in ["<script[\\s\\S]*?</script>", "<style[\\s\\S]*?</style>"] {
            s = s.replacingOccurrences(of: pattern, with: " ", options: [.regularExpression, .caseInsensitive])
        }
        // Block boundaries become spaces; inline tags (<b>, <a>, <em>) vanish so punctuation stays attached.
        s = s.replacingOccurrences(of: "</?(p|br|div|li|ul|ol|h[1-6]|tr|td|th|blockquote|section|article|figure|figcaption|hr|img)\\b[^>]*>",
                                   with: " ", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        s = decodeEntities(s)
        return s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    static func decodeEntities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        var out = s
        let named = ["&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&apos;": "'",
                     "&rsquo;": "\u{2019}", "&lsquo;": "\u{2018}", "&ldquo;": "\u{201C}", "&rdquo;": "\u{201D}", "&hellip;": "\u{2026}",
                     "&mdash;": "\u{2014}", "&ndash;": "\u{2013}"]
        for (k, v) in named where k != "&amp;" { out = out.replacingOccurrences(of: k, with: v) }
        if let re = try? NSRegularExpression(pattern: "&#(x?)([0-9a-fA-F]+);") {
            let ns = out as NSString
            var result = ""
            var last = 0
            for m in re.matches(in: out, range: NSRange(location: 0, length: ns.length)) {
                result += ns.substring(with: NSRange(location: last, length: m.range.location - last))
                let hex = ns.substring(with: m.range(at: 1)) == "x"
                let digits = ns.substring(with: m.range(at: 2))
                if let v = UInt32(digits, radix: hex ? 16 : 10), let u = Unicode.Scalar(v) { result += String(Character(u)) }
                last = m.range.location + m.range.length
            }
            result += ns.substring(from: last)
            out = result
        }
        return out.replacingOccurrences(of: "&amp;", with: "&")
    }

    // MARK: Delegate

    final class Draft {
        var guid = "", title = "", link: String?, author = "", published = "", updated = "", text = "", html = "", media = ""
        var image: String?
        var videoID: String?
        var duration: Int?
        // Podcast player, slice 1: the audio enclosure and its companions.
        var enclosure: (url: String, type: String?, length: Int64?)?
        var enclosureFromTag = false
        var chapters: String?
        var transcripts: [EpisodeTranscriptLink] = []
        var psc: [EpisodeChapter] = []
        var season: Int?
        var number: Int?
        var episode: EpisodeMedia? {
            guard let e = enclosure else { return nil }
            return EpisodeMedia(audio: e.url, type: e.type, length: e.length, chapters: chapters, transcripts: transcripts,
                                psc: PodcastChapters.tidy(psc))
        }

        /// Atom rel=related and rel=via links, RSS <comments>, and the guid when it is a permalink: where the post's
        /// own page may be.
        var related: [String] = []
        var guidIsPermaLink = true

        /// The post's own page on the feed's site when the main link goes elsewhere.
        func permalink(feedLink: String?) -> String? {
            guard let site = feedLink.flatMap(URL.init(string:)).flatMap(LinkedArticle.bareHost),
                  let main = link?.trimmed, let mainURL = URL(string: main), let mainHost = LinkedArticle.bareHost(mainURL),
                  !LinkedArticle.sameSite(mainHost, site) else { return nil }
            var candidates = related
            if guidIsPermaLink { candidates.append(guid.trimmed) }
            candidates += [html, text].compactMap { LinkedArticle.permalinkAnchor(in: $0, site: site)?.absoluteString }
            return candidates.first { c in
                guard let u = URL(string: c.trimmed), ["http", "https"].contains(u.scheme?.lowercased() ?? ""),
                      let h = LinkedArticle.bareHost(u) else { return false }
                return LinkedArticle.sameSite(h, site) && c.trimmed != main
            }?.trimmed
        }

        func entry(feedLink: String? = nil) -> FeedEntry? {
            let t = FeedParser.plain(title)
            let body = [html, text, media].map { FeedParser.plain($0) }.first { !$0.isEmpty } ?? ""
            let id = guid.trimmed.isEmpty ? (link ?? t) : guid.trimmed
            guard !id.isEmpty, !(t.isEmpty && body.isEmpty) else { return nil }
            // A post with no title (Mastodon, Bluesky) is named by its first words.
            let title = t.isEmpty ? String(body.prefix(90)) + (body.count > 90 ? "\u{2026}" : "") : t
            let picture = image ?? FeedParser.firstImage(in: html) ?? FeedParser.firstImage(in: text)
            var entry = FeedEntry(guid: id, title: title, link: link?.trimmed, author: author.trimmed.isEmpty ? nil : author.trimmed,
                                  published: FeedParser.date(published) ?? FeedParser.date(updated), text: String(body.prefix(6000)),
                                  image: picture, videoID: videoID ?? FeedVideo.id(guid: guid), duration: duration,
                                  html: FeedParser.articleHTML(html, text), episode: episode)
            entry.permalink = permalink(feedLink: feedLink)
            entry.season = season
            entry.number = number
            return entry
        }
    }

    final class Delegate: NSObject, XMLParserDelegate {
        enum Kind { case rss, atom }
        var kind: Kind?
        var podcast = false
        var serial = false
        var channelImage: String?
        var feedTitle = ""
        var feedLink: String?
        var entries: [Draft] = []
        private var current: Draft?
        private var stack: [String] = []
        private var buffer = ""
        /// An item's <title>, collected across any child elements (Atom `type="xhtml"` wraps it in a <div>; inline
        /// <em> or <span> happen too). The shared buffer restarts at every element, so such a title used to come out
        /// empty and the item was named by its body's first words (9 December 2026, a personal blog's posts).
        private var titleDepth: Int?
        private var titleText = ""

        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
                    attributes: [String: String] = [:]) {
            let n = name.lowercased()
            if stack.isEmpty {
                if n == "rss" || n == "rdf:rdf" { kind = .rss }
                if n == "feed" { kind = .atom }
            }
            stack.append(n)
            buffer = ""
            if n == "title", current != nil, titleDepth == nil, stack.count >= 2, ["item", "entry"].contains(stack[stack.count - 2]) {
                titleDepth = stack.count
                titleText = ""
            }
            if n.hasPrefix("itunes:") { podcast = true }
            if n == "enclosure", (attributes["type"] ?? "").hasPrefix("audio/") { podcast = true }
            if n == "item" || n == "entry" { current = Draft() }
            if n == "guid", let c = current, attributes["isPermaLink"]?.lowercased() == "false" { c.guidIsPermaLink = false }
            if current == nil, n == "itunes:image", channelImage == nil { channelImage = FeedParser.imageURL(attributes["href"]) }
            if let c = current, c.image == nil {
                let type = (attributes["type"] ?? "").lowercased()
                switch n {
                case "media:thumbnail": c.image = FeedParser.imageURL(attributes["url"])
                case "media:content" where attributes["medium"] == "image" || type.hasPrefix("image/"):
                    c.image = FeedParser.imageURL(attributes["url"])
                case "enclosure" where type.hasPrefix("image/"): c.image = FeedParser.imageURL(attributes["url"])
                case "itunes:image": c.image = FeedParser.imageURL(attributes["href"])
                default: break
                }
            }
            if let c = current { Self.podcastTags(n, attributes, into: c) }
            if let c = current {
                // YouTube: the media:group's player address names the video; durations from whichever tag gives one.
                if n == "media:content", c.videoID == nil, let u = attributes["url"].flatMap(URL.init(string:)) {
                    c.videoID = FeedVideo.parse(u)?.id
                }
                if c.duration == nil, n == "media:content" { c.duration = FeedVideo.seconds(attributes["duration"]) }
                if c.duration == nil, n == "yt:duration" { c.duration = FeedVideo.seconds(attributes["seconds"]) }
            }
            if n == "link", kind == .atom, let href = attributes["href"] {
                let rel = attributes["rel"] ?? "alternate"
                if rel == "alternate" {
                    if let c = current { if c.link == nil { c.link = href } } else if feedLink == nil { feedLink = href }
                } else if rel == "related" || rel == "via", let c = current {
                    c.related.append(href)
                }
            }
        }

        /// Podcast player, slice 1: an audio `enclosure` (or an audio `media:content` when there is none),
        /// `podcast:chapters`, `podcast:transcript` and Podlove's `psc:chapter`.
        static func podcastTags(_ n: String, _ a: [String: String], into c: Draft) {
            func web(_ s: String?) -> String? {
                guard let s = s.map(FeedParser.decodeEntities)?.trimmed, s.count <= 4096 else { return nil }
                return EpisodeMedia.webURL(s)?.absoluteString
            }
            switch n {
            case "enclosure", "media:content":
                guard let url = web(a["url"]), EpisodeMedia.isAudio(url: url, type: a["type"]) else { return }
                if n == "media:content", c.enclosure != nil { return }
                if n == "enclosure", let e = c.enclosure, EpisodeMedia.isAudio(url: e.url, type: e.type), c.enclosureFromTag { return }
                let length = (a["length"] ?? a["fileSize"] ?? a["filesize"]).flatMap { Int64($0.trimmed) }.flatMap { $0 > 0 ? $0 : nil }
                c.enclosure = (url, a["type"]?.trimmed.lowercased().nilIfEmpty, length)
                c.enclosureFromTag = n == "enclosure"
                if c.duration == nil, n == "media:content" { c.duration = FeedVideo.seconds(a["duration"]) }
            case "podcast:chapters":
                if c.chapters == nil { c.chapters = web(a["url"]) }
            case "podcast:transcript":
                guard let url = web(a["url"]), let type = a["type"]?.trimmed.lowercased(), !type.isEmpty, c.transcripts.count < 8 else { return }
                c.transcripts.append(EpisodeTranscriptLink(url: url, type: type, language: a["language"], rel: a["rel"]))
            case "psc:chapter":
                guard c.psc.count < PodcastChapters.maxCount, let start = PodcastChapters.pscTime(a["start"]) else { return }
                let title = FeedParser.plain(a["title"] ?? "")
                guard !title.isEmpty else { return }
                c.psc.append(EpisodeChapter(start: start, title: String(title.prefix(200)), image: web(a["image"]), url: web(a["href"])))
            default: break
            }
        }

        func parser(_ parser: XMLParser, foundCharacters string: String) {
            buffer += string
            if titleDepth != nil { titleText += string }
        }

        func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
            let s = String(decoding: CDATABlock, as: UTF8.self)
            buffer += s
            if titleDepth != nil { titleText += s }
        }

        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            let n = name.lowercased()
            let value = buffer
            defer {
                if !stack.isEmpty { stack.removeLast() }
                buffer = ""
            }
            if n == "item" || n == "entry" {
                if let c = current { entries.append(c) }
                current = nil
                return
            }
            let parent = stack.count >= 2 ? stack[stack.count - 2] : ""
            guard let c = current else {
                if n == "title", feedTitle.isEmpty, ["channel", "feed"].contains(parent) { feedTitle = value }
                if n == "link", kind == .rss, parent == "channel", feedLink == nil, !value.trimmed.isEmpty { feedLink = value.trimmed }
                if n == "itunes:type", value.trimmed.lowercased() == "serial" { serial = true }
                return
            }
            switch n {
            case "title":
                if titleDepth == stack.count {
                    c.title = titleText
                    titleDepth = nil
                }
            case "guid", "id": if parent == "item" || parent == "entry" { c.guid = value }
            case "link": if kind == .rss, !value.trimmed.isEmpty { c.link = value.trimmed }
            case "comments": if parent == "item", !value.trimmed.isEmpty { c.related.append(value.trimmed) }
            case "pubdate", "published", "dc:date": c.published = value
            case "updated": c.updated = value
            case "author", "dc:creator": if !value.trimmed.isEmpty { c.author = value }
            case "name": if parent == "author", c.author.trimmed.isEmpty { c.author = value }
            case "description", "summary": c.text = value
            case "content:encoded", "content": c.html = value
            case "media:description": c.media = value
            case "yt:videoid": c.videoID = FeedVideo.validID(value) ?? c.videoID
            case "itunes:duration": if c.duration == nil { c.duration = FeedVideo.seconds(value) }
            case "itunes:season": c.season = Int(value.trimmed).flatMap { $0 > 0 ? $0 : nil }
            case "itunes:episode": c.number = Int(value.trimmed).flatMap { $0 > 0 ? $0 : nil }
            default: break
            }
        }
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// Feed addresses as people paste them: a YouTube channel page, a Mastodon or Bluesky profile, or a feed itself.
public enum FeedURL {
    public enum Kind: String, Codable, Sendable, CaseIterable { case blog, video, post, podcast, hackernews, newsletter, topic }

    /// A `kind` as counterphase.toml states it: the stored kinds, plus `youtube` (video) and `mastodon`/`bluesky` (post),
    /// which also place the feed in that section of Settings.
    public static func kind(config s: String?) -> Kind? {
        guard let s else { return nil }
        switch s {
        case "youtube": return .video
        case "mastodon", "bluesky": return .post
        default: return Kind(rawValue: s)
        }
    }

    public static func normalise(_ text: String) -> (url: URL, kind: Kind)? {
        var s = text.trimmed
        guard !s.isEmpty, RetiredFeed.at(s) == nil else { return nil }
        if !s.contains("/"), s.dropFirst().contains("@"), let m = MastodonAddress.parse(s) {
            return RetiredFeed.matching(m.instance) == nil ? (m.feed, .post) : nil
        }
        if !s.contains("://") { s = "https://" + s }
        guard var c = URLComponents(string: s), let host = c.host?.lowercased(), !host.isEmpty, ["http", "https"].contains(c.scheme?.lowercased() ?? "")
        else { return nil }
        let parts = c.path.split(separator: "/").map(String.init)
        if host == "news.ycombinator.com" || host == HackerNews.host { return (HackerNews.topStories, .hackernews) }
        if let alert = TopicFeed.googleAlert(s) { return (alert, .topic) }
        if let u = c.url, TopicFeed.isTopic(u) { return (u, .topic) }
        if host.hasSuffix("youtube.com") {
            if c.path.hasPrefix("/feeds/videos.xml") { return c.url.map { ($0, .video) } }
            if c.path.hasPrefix("/playlist"), let list = c.queryItems?.first(where: { $0.name == "list" })?.value, !list.isEmpty {
                return URL(string: "https://www.youtube.com/feeds/videos.xml?playlist_id=" + list).map { ($0, .video) }
            }
            if parts.count >= 2, parts[0] == "channel" {
                return URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=" + parts[1]).map { ($0, .video) }
            }
            return nil   // handles (@name) need the channel id, which only the page says
        }
        if host == "bsky.app", parts.count >= 2, parts[0] == "profile" {
            return URL(string: "https://bsky.app/profile/\(parts[1])/rss").map { ($0, .post) }
        }
        if parts.count == 1, parts[0].hasPrefix("@"), !c.path.hasSuffix(".rss") {
            c.path = "/" + parts[0] + ".rss"   // Mastodon: https://host/@user → https://host/@user.rss
            return c.url.map { ($0, .post) }
        }
        if c.path.hasSuffix(".rss"), parts.first?.hasPrefix("@") == true { return c.url.map { ($0, .post) } }
        return c.url.map { ($0, .blog) }
    }
}
