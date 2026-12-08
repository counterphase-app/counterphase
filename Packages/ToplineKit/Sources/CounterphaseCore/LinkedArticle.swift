// Link-only feed items (7 December 2026, Marc's bug): a Hacker News Front Page item ("Local models are good enough
// now") whose feed body is only "Article URL: …, Comments URL: …, Points: …, # Comments: …". Every AI surface (the
// one-line summary, the fit line, Summarise, Ask) ran on that stub alone. This file decides, in code and without a
// network, when an item's own content is only a pointer to an article elsewhere, and how the article read from that
// page is put in front of a model. The fetch itself is in CounterphaseUI (Social/LinkedArticleReader.swift).
//
// The rule: an article-like item (blog, link aggregator, news alert; never a video, podcast, social post or
// newsletter) whose own words, after the aggregator's boilerplate and bare addresses are taken out, are fewer than
// `maxOwnWords`, and which points at a web page that
//   - is named on an "Article URL:" line (hnrss.org and similar), else
//   - is the item's own link, else
//   - is the one "[link]" or single outbound address in its markup (Reddit link posts, link blogs whose item link is
//     their own permalink),
// and is not on the feed's own site, not a discussion page (Hacker News, Lobsters, Reddit, Slashdot…), not a video,
// social or image host and not a file a reader cannot extract (images, video, audio, PDF, archives).
//
// Every name and address in the tests is invented.

import Foundation

public enum LinkedArticle {
    /// More of its own words than this and the item is read as having real text of its own.
    public static let maxOwnWords = 45
    /// Characters of article text kept for any model (summaries chunk long ones; Ask and gists cut further).
    public static let maxArticleCharacters = 60_000
    /// Characters of a link-blog post's own text kept beside the article.
    public static let maxCommentaryCharacters = 6_000
    /// What a model and the reader are told when the page could not be read.
    public static let onlyLinkLine = "Only the link was available."

    /// What the detector found: the article's address and, when the listing names one, its discussion.
    public struct Pointer: Sendable, Hashable {
        public var url: URL
        /// The discussion page (Hacker News item, Lobsters story, Reddit thread), when the item names one.
        public var discussion: URL?
        /// The Hacker News story id, when known.
        public var hackerNewsID: Int?
        /// What the listing says besides the link (points, comment counts, a line of commentary), cleaned of addresses.
        public var context: String
        /// A link-blog post with real words of its own: the post's text (the author's take), kept apart from the
        /// article it links to. Nil for a link-only item.
        public var commentary: String?
        /// Who wrote the commentary (the item's author, else the feed's name).
        public var commentator: String
        /// The post's own page (a link-blog permalink), when the feed names it.
        public var post: URL?

        public init(url: URL, discussion: URL? = nil, hackerNewsID: Int? = nil, context: String = "", commentary: String? = nil,
                    commentator: String = "", post: URL? = nil) {
            self.url = url; self.discussion = discussion; self.hackerNewsID = hackerNewsID; self.context = context
            self.commentary = commentary; self.commentator = commentator; self.post = post
        }

        /// Only a pointer: no words of its own worth reading as the author's take.
        public var isLinkOnly: Bool { commentary == nil }

        /// The article's site without `www.`.
        public var host: String { LinkedArticle.bareHost(url) ?? url.absoluteString }
    }

    // MARK: Hosts

    /// Discussion and aggregator pages: an item linking only here has no article elsewhere.
    static let discussionHosts: Set<String> = [
        "news.ycombinator.com", "lobste.rs", "reddit.com", "old.reddit.com", "np.reddit.com", "new.reddit.com",
        "slashdot.org", "tildes.net", "lemmy.world", "hnrss.org", "hn.algolia.com", "hacker-news.firebaseio.com",
    ]
    /// Pages a reader cannot extract an article from: video, audio, social posts, pictures.
    static let unreadableHosts: Set<String> = [
        "youtube.com", "youtu.be", "m.youtube.com", "vimeo.com", "twitch.tv", "tiktok.com", "x.com", "twitter.com",
        "mobile.twitter.com", "instagram.com", "facebook.com", "bsky.app", "threads.net", "i.redd.it", "v.redd.it",
        "imgur.com", "i.imgur.com", "giphy.com", "open.spotify.com", "podcasts.apple.com", "soundcloud.com",
    ]
    static let unreadableExtensions: Set<String> = [
        "jpg", "jpeg", "png", "gif", "webp", "svg", "heic", "avif", "mp4", "mov", "webm", "m4v", "mp3", "m4a", "wav", "ogg",
        "pdf", "zip", "gz", "tgz", "dmg", "pkg", "exe",
    ]

    /// The host without `www.` (and `m.`), lowercased.
    public static func bareHost(_ url: URL) -> String? {
        guard var h = url.host(percentEncoded: false)?.lowercased(), !h.isEmpty else { return nil }
        for prefix in ["www.", "m."] where h.hasPrefix(prefix) { h.removeFirst(prefix.count) }
        return h
    }

    /// The registrable part, roughly: the last two labels, or three under a two-letter country's second level
    /// ("example.co.uk").
    static func site(_ host: String) -> String {
        let labels = host.split(separator: ".")
        guard labels.count > 2 else { return host }
        let last = labels[labels.count - 1], second = labels[labels.count - 2]
        let keep = last.count == 2 && ["co", "com", "org", "net", "ac", "gov", "edu"].contains(String(second)) ? 3 : 2
        return labels.suffix(keep).joined(separator: ".")
    }

    /// Two hosts on the same site ("blog.example.com" and "example.com").
    public static func sameSite(_ a: String, _ b: String) -> Bool { site(a) == site(b) }

    /// A link-blog post's own permalink in its markup: an anchor on the feed's site whose text is "★", "∞", "#",
    /// "¶" or "permalink" (Daring Fireball closes each linked-list post with a ★ to the post).
    public static func permalinkAnchor(in html: String, site: String) -> URL? {
        guard html.contains("<a") || html.contains("<A") else { return nil }
        let marks: Set<String> = ["★", "☆", "∞", "#", "¶", "permalink", "link", "§"]
        return anchors(html).last { a in
            marks.contains(a.text.lowercased()) && bareHost(a.url).map { sameSite($0, site) } == true
        }?.url
    }

    /// A discussion or aggregator host (Hacker News, Lobsters, Reddit…).
    public static func isDiscussion(_ host: String) -> Bool {
        discussionHosts.contains(host) || host.hasSuffix(".reddit.com")
    }

    /// An address a model could be given the article of: http(s), not a discussion, video, social or picture page,
    /// not a file, not on the feed's own site.
    static func readable(_ url: URL, feedHosts: [String]) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", let host = bareHost(url) else { return false }
        if isDiscussion(host) || unreadableHosts.contains(host) || host.hasSuffix(".youtube.com") { return false }
        if unreadableExtensions.contains(url.pathExtension.lowercased()) { return false }
        if feedHosts.contains(where: { sameSite($0, host) }) { return false }
        return true
    }

    // MARK: Detection

    /// The article an item only points to, or nil when the item has text of its own (or nothing readable to point at).
    /// - Parameters:
    ///   - text: the item's stored plain text.
    ///   - html: its stored markup, when short enough to have been loaded (for "[link]" anchors).
    ///   - link: the item's own link.
    ///   - guid: the item's id in its feed ("hn:123" for the built-in Hacker News feed).
    ///   - feedAddress: the feed's own address; `feedSite` the home page it declares.
    ///   - articleKind: blog, Hacker News or news alert. Videos, podcasts, posts and newsletters are never pointers.
    ///   - postLink: a link-blog post's own page, when the feed names it apart from `link` (the article). Such a post
    ///     with words of its own is a pointer with `commentary`: both are read, labelled apart.
    ///   - author: who wrote the item (for the commentary's label).
    public static func pointer(text: String, html: String? = nil, link: URL?, guid: String = "", feedAddress: URL?,
                               feedSite: URL? = nil, postLink: URL? = nil, author: String = "", articleKind: Bool) -> Pointer? {
        guard articleKind else { return nil }
        let feedHosts = [feedAddress, feedSite].compactMap { $0.flatMap(bareHost) }
        // A link-blog post with words of its own: the article is the item's link; the post's words are the author's
        // take. A post with few words of its own is read like any link-only item below, keeping its page.
        if let postLink, let link, readable(link, feedHosts: feedHosts), !same(postLink, link), ownWords(text).count > maxOwnWords {
            let words = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return Pointer(url: link, commentary: String(words.prefix(maxCommentaryCharacters)), commentator: author, post: postLink)
        }
        let anchors = html.map(Self.anchors) ?? []

        // 1. An explicit "Article URL:" line.
        var article: URL? = labelled("Article URL", in: text)
        if let a = article, !readable(a, feedHosts: feedHosts) { article = nil }
        // 2. The item's own link.
        if article == nil, let link, readable(link, feedHosts: feedHosts) { article = link }
        // 3. A "[link]" anchor (Reddit), else the one outbound address in the markup.
        if article == nil {
            if let tagged = anchors.first(where: { $0.text.lowercased() == "[link]" })?.url, readable(tagged, feedHosts: feedHosts) {
                article = tagged
            } else {
                var seen: [URL] = []
                for a in anchors where readable(a.url, feedHosts: feedHosts) && !seen.contains(where: { same($0, a.url) }) {
                    seen.append(a.url)
                }
                if seen.count == 1 { article = seen[0] }
            }
        }
        guard let article else { return nil }

        let own = ownWords(text)
        guard own.count <= maxOwnWords else { return nil }

        // The discussion: "Comments URL:", a Hacker News or Lobsters link, a Reddit thread, the built-in feed's id.
        var discussion: URL? = labelled("Comments URL", in: text)
        if discussion == nil, let postLink, let h = bareHost(postLink), isDiscussion(h) { discussion = postLink }
        if discussion == nil, let link, let h = bareHost(link), isDiscussion(h) { discussion = link }
        if discussion == nil {
            discussion = anchors.map(\.url).first { bareHost($0).map(isDiscussion) == true }
        }
        var hn: Int?
        if guid.hasPrefix("hn:") { hn = Int(guid.dropFirst(3)) }
        if hn == nil, let d = discussion, bareHost(d) == "news.ycombinator.com",
           let id = URLComponents(url: d, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "id" })?.value {
            hn = Int(id)
        }
        if discussion == nil, let hn { discussion = URL(string: "https://news.ycombinator.com/item?id=\(hn)") }
        return Pointer(url: article, discussion: discussion, hackerNewsID: hn, context: context(text), commentator: author,
                       post: postLink.flatMap { same($0, article) ? nil : $0 })
    }

    static func same(_ a: URL, _ b: URL) -> Bool {
        a.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == b.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    /// "Article URL: https://…" → the address.
    static func labelled(_ label: String, in text: String) -> URL? {
        let pattern = NSRegularExpression.escapedPattern(for: label) + "\\s*:\\s*(https?://\\S+)"
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let ns = text as NSString
        guard let m = re.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        let raw = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: CharacterSet(charactersIn: ".,;)>]\"'"))
        return URL(string: raw)
    }

    struct Anchor: Hashable { var url: URL; var text: String }

    /// `<a href="…">text</a>` pairs, absolute http(s) only.
    static func anchors(_ html: String) -> [Anchor] {
        guard let re = try? NSRegularExpression(pattern: "<a\\s[^>]*href\\s*=\\s*[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>",
                                                options: [.caseInsensitive]) else { return [] }
        let ns = html as NSString
        return re.matches(in: html, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            let href = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: "&amp;", with: "&")
            guard let url = URL(string: href), let s = url.scheme?.lowercased(), s == "http" || s == "https" else { return nil }
            let text = ns.substring(with: m.range(at: 2)).replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return Anchor(url: url, text: text)
        }
    }

    /// Aggregator boilerplate: labels, counts and link words that are not the item's own words.
    static let boilerplate: [String] = [
        "article url\\s*:", "comments url\\s*:", "points\\s*:\\s*\\d+", "#\\s*comments\\s*:\\s*\\d+",
        "\\d+\\s+points?\\s+and\\s+\\d+\\s+comments?\\s+on\\s+hacker\\s+news", "posted\\s+by\\s+\\S+",
        "submitted\\s+by\\s+/?u/\\S+", "\\[link\\]", "\\[comments\\]", "\\bcomments\\b", "\\bdiscuss\\b", "\\bvia\\b",
        "\\bpermalink\\b", "\\bread more\\b", "\\bcontinue reading\\b", "·",
    ]

    /// The item's text without addresses and aggregator boilerplate.
    static func stripped(_ text: String) -> String {
        var s = text.replacingOccurrences(of: "https?://\\S+", with: " ", options: [.regularExpression, .caseInsensitive])
        for p in boilerplate { s = s.replacingOccurrences(of: p, with: " ", options: [.regularExpression, .caseInsensitive]) }
        return s
    }

    /// Words of the item's own, after the boilerplate and addresses are gone.
    static func ownWords(_ text: String) -> [Substring] {
        stripped(text).split(whereSeparator: { $0.isWhitespace || $0.isPunctuation }).filter { w in w.contains(where: \.isLetter) }
    }

    /// The listing's own facts for the model: addresses and link labels out, counts kept ("Points: 512 # Comments: 230").
    static func context(_ text: String) -> String {
        var s = text.replacingOccurrences(of: "(article|comments)\\s+url\\s*:\\s*https?://\\S+", with: " ",
                                          options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: "https?://\\S+", with: " ", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: "\\[(link|comments)\\]", with: " ", options: [.regularExpression, .caseInsensitive])
        return s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    // MARK: What a model reads

    /// The text every AI path reads for a link-only item: the listing's facts, then the article read from its page,
    /// or the one plain line when it could not be read. Callers fence it as untrusted, as they do any item text.
    public static func compose(_ pointer: Pointer, article: String?) -> String {
        if let commentary = pointer.commentary {
            let who = pointer.commentator.isEmpty ? "the author" : pointer.commentator
            var parts = ["Commentary by \(who), the post itself" + (pointer.post.flatMap(bareHost).map { " on \($0)" } ?? "") + ":", commentary]
            if let article = article?.trimmingCharacters(in: .whitespacesAndNewlines), !article.isEmpty {
                parts.append("The article it links to, by someone else on \(pointer.host), read from its page:")
                parts.append(String(article.prefix(maxArticleCharacters)))
            } else {
                parts.append("It links to an article on \(pointer.host), which could not be read.")
            }
            return parts.joined(separator: "\n\n")
        }
        var parts: [String] = []
        if !pointer.context.isEmpty { parts.append("Listing: " + pointer.context) }
        if let article = article?.trimmingCharacters(in: .whitespacesAndNewlines), !article.isEmpty {
            parts.append("Linked article from \(pointer.host), read from its page:")
            parts.append(String(article.prefix(maxArticleCharacters)))
        } else {
            parts.append(onlyLinkLine + " The article on \(pointer.host) could not be read; this is the listing only.")
        }
        return parts.joined(separator: "\n\n")
    }

    /// The listing alone, before the article has been read (the fit line's scoring never fetches): its facts and
    /// where it links, never the raw "Article URL: …" boilerplate.
    public static func listing(_ pointer: Pointer) -> String {
        (pointer.context.isEmpty ? "" : "Listing: " + pointer.context + "\n\n") + "A link to an article on \(pointer.host)."
    }

    /// Whether a composed text carries the article (false: only the listing).
    public static func hasArticle(_ composed: String) -> Bool { !composed.contains(onlyLinkLine) && !composed.contains("which could not be read.") }

    /// The plain line the reader sees when the article could not be read.
    public static func unreadNote(_ pointer: Pointer) -> String {
        pointer.isLinkOnly ? onlyLinkLine : "The article it links to on \(pointer.host) could not be read; this is the post alone."
    }

    /// The listing's own facts, for showing (Focus).
    public static func context(_ pointer: Pointer) -> String { pointer.context }

    /// Text made safe to put in markup.
    public static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
    }

    /// Simple markup from reader text ("# " headings, blank-line paragraphs, "- " list items), for Focus.
    public static func html(fromText text: String) -> String {
        let esc = escape
        let blocks = text.components(separatedBy: "\n\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        return blocks.map { b -> String in
            if b.hasPrefix("#") {
                let level = min(b.prefix(while: { $0 == "#" }).count + 1, 6)
                return "<h\(level)>" + esc(String(b.drop(while: { $0 == "#" || $0 == " " }))) + "</h\(level)>"
            }
            if b.hasPrefix("> ") { return "<blockquote><p>" + esc(String(b.dropFirst(2))) + "</p></blockquote>" }
            if b.hasPrefix("- ") { return "<ul><li>" + esc(String(b.dropFirst(2))) + "</li></ul>" }
            return "<p>" + esc(b) + "</p>"
        }.joined(separator: "\n")
    }
}
