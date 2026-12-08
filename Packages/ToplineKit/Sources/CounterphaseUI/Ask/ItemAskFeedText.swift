// Ask about this item, for feed items (8 December 2026, Marc's screenshot: asked "what is <person> saying here?" on an
// X via Grok card, the model answered that the item showed the person only as "the source collection", with posts
// quoted from someone else). The item went as the card's flat stored text: "From: <name> · Favourite people on X" and
// lines such as "• Repost: @other" whose handle is the quoted author, so nothing said whose posts they were.
//
// Every feed item now goes labelled: what kind of item it is, the feed and the link as details, a label for its text
// ("Article text", "Video description (no transcript)", "Post text"…) and, where the kind needs it, one rule for the
// model written here (never taken from the item). X via Grok items are rebuilt from the stored digest
// (`feed_item.payload`): "Posts by <name> (@handle) on X, as reported by Grok", one line per post with its time,
// Grok's text, whether it replies to or quotes someone (that author named as someone else) and its x.com link. Rows
// written before the payload keep their stored text under the same heading. A source the reader keeps from AI (the
// Grok and Telegram switches in Settings → Out there) never reaches a model: Ask says so in one line.

import Foundation
import CounterphaseCore
import CounterphaseModels

/// What Ask needs to know about a feed item to label it. From the item in memory (the shell) or the store (runtime).
public struct ItemAskFeedFacts: Sendable, Hashable {
    public var kind: FeedURL.Kind
    public var source: SourceProvenance
    /// The feed's name ("The Verge", "Favourite people on X", a research topic's title).
    public var feedTitle: String
    public var link: URL?
    /// X via Grok: one person's digest, one post, or a research topic's notable posts.
    public var x: XFeedPayload?
    /// Favourite people on X, also in older rows without a payload.
    public var isGrokFavourites: Bool
    /// A video, or an article built around one.
    public var video: Bool
    /// Why AI may not use it (the reader's source policy), or nil.
    public var aiBlocked: String?
    /// The article a link-only item points to (7 December 2026); its text is then the listing and that article.
    public var linked: LinkedArticle.Pointer?
    /// A podcast episode's transcript (feed or transcribed on this Mac), when available.
    public var transcript: EpisodeTranscript?
    /// A podcast episode's chapters, when available.
    public var chapters: [EpisodeChapter]

    public init(kind: FeedURL.Kind, source: SourceProvenance = .standard, feedTitle: String = "", link: URL? = nil,
                x: XFeedPayload? = nil, isGrokFavourites: Bool = false, video: Bool = false, aiBlocked: String? = nil,
                linked: LinkedArticle.Pointer? = nil, transcript: EpisodeTranscript? = nil, chapters: [EpisodeChapter] = []) {
        self.kind = kind; self.source = source; self.feedTitle = feedTitle; self.link = link; self.x = x
        self.isGrokFavourites = isGrokFavourites; self.video = video; self.aiBlocked = aiBlocked; self.linked = linked
        self.transcript = transcript; self.chapters = chapters
    }

    public init(_ i: SocialItem, transcript: EpisodeTranscript? = nil, chapters: [EpisodeChapter] = []) {
        self.init(kind: i.kind, source: i.source, feedTitle: i.sourceTitle, link: i.link, x: i.x,
                  isGrokFavourites: SocialModel.isGrokFavourites(i),
                  video: i.kind == .video || i.videoID != nil || i.articleVideo != nil, aiBlocked: i.aiBlocked, linked: i.linked,
                  transcript: transcript, chapters: chapters)
    }
}

public enum ItemAskFeedText {
    /// Labels `source` for the model: replaces the text of an X via Grok item with its labelled posts, adds the kind,
    /// feed and link as details, and the text's label and rule. A blocked source keeps nothing and says why.
    public static func apply(_ f: ItemAskFeedFacts, to source: inout ItemAskSource, author: String, calendar: Calendar = .current) {
        if let reason = f.aiBlocked {
            source = ItemAskSource(blocked: ItemAskCenter.blockedLine(reason))
            return
        }
        var details: [ItemAskField] = [ItemAskField("Kind of item", kindLabel(f))]
        if !f.feedTitle.isEmpty, f.feedTitle != author { details.append(ItemAskField("Feed", f.feedTitle)) }
        if let link = f.link, link.scheme == "https" || link.scheme == "http" { details.append(ItemAskField("Link", link.absoluteString)) }
        let taken = Set(details.map(\.label))
        source.details = details + source.details.filter { !taken.contains($0.label) && $0.label != "Source" }

        if f.source == .grokResearch {
            applyGrok(f, to: &source, author: author, calendar: calendar)
            return
        }
        if let linked = f.linked {
            if let discussion = linked.discussion, !taken.contains("Discussion") {
                source.details.append(ItemAskField("Discussion", discussion.absoluteString))
            }
            if linked.commentary != nil {
                source.textLabel = "The post (\(linked.commentator.isEmpty ? "the author" : linked.commentator)'s commentary), then the article it links to from \(linked.host)"
                source.guidance = linkBlogRule
            } else {
                source.textLabel = "The listing, then the linked article from \(linked.host)"
                source.guidance = linkedRule
            }
            return
        }
        switch f.kind {
        case .video:
            source.textLabel = "Video description, written by the channel (no transcript)"
            source.guidance = videoRule
        case .podcast:
            if let transcript = f.transcript, !transcript.isEmpty {
                source.text = PodcastTranscriptPrompt.askText(transcript: transcript, notes: source.text, chapters: f.chapters)
            } else if !f.chapters.isEmpty {
                source.text = PodcastTranscriptPrompt.askText(transcript: nil, notes: source.text, chapters: f.chapters)
            }
            source.textLabel = PodcastTranscriptPrompt.askTextLabel(for: f.transcript)
            source.guidance = PodcastTranscriptPrompt.askGuidance(for: f.transcript)
        case .post:
            source.textLabel = "Post text"
            source.guidance = "This item is one social post, written by the account named in From."
        case .newsletter:
            source.textLabel = "Newsletter text"
        case .hackernews:
            source.textLabel = "Text from Hacker News"
        case .topic:
            source.textLabel = "Alert text"
        case .blog:
            source.textLabel = f.video ? "Article text (the article is built around a video; no transcript)" : "Article text"
            if f.video { source.guidance = videoRule }
        }
    }

    static let linkedRule = "This item is a link to an article on another site. Its text is the listing (points, comment counts) and then the article itself, read from its page by Counterphase. You don't have the discussion's comments: when asked what commenters think, say so. If the text says only the link was available, say the article could not be read and answer from the title and listing alone."

    static let linkBlogRule = "This item is a link-blog post: first the author's own commentary, then the article it links to, written by someone else and read from its page by Counterphase. Keep the two apart: say what the author says about the article, and what the article itself says, naming each. If the text says the article could not be read, answer from the commentary and say so."

    static let videoRule = "This item is a video. You have only its title and the text published with it, not what is said in the video. When asked about more than that text says, answer that the description doesn't say."

    static func kindLabel(_ f: ItemAskFeedFacts) -> String {
        if f.source == .grokResearch {
            if f.isGrokFavourites || f.x?.person != nil || f.x?.post != nil { return "Posts on X, as reported by Grok (xAI)" }
            return "Grok research topic: a summary by Grok (xAI) of public X posts and web pages"
        }
        if f.source.isTelegram { return "Telegram message" }
        switch f.kind {
        case .blog: return f.video ? "Article with a video" : "Article"
        case .video: return isYouTube(f.link) ? "YouTube video" : "Video"
        case .post: return f.link?.host()?.hasSuffix("bsky.app") == true ? "Bluesky post" : "Mastodon post"
        case .podcast: return "Podcast episode"
        case .hackernews: return "Hacker News story"
        case .newsletter: return "Newsletter"
        case .topic: return "Topic alert"
        }
    }

    static func isYouTube(_ url: URL?) -> Bool {
        guard let h = url?.host()?.lowercased() else { return true }
        return h.hasSuffix("youtube.com") || h == "youtu.be"
    }

    // MARK: X via Grok

    static let xRule = """
        This item is Grok's (xAI) report of public posts on X, not the posts themselves. The item's first line says \
        whose posts these are. A post they reply to, quote or repost was written by someone else: name that author and \
        never say the person wrote it. When you say what was posted, use Grok's words from the item in quotation marks \
        and, for this item, do give that post's x.com link after it. Say once that the wording is Grok's and may not be exact.
        """

    static let topicRule = """
        This item is a summary written by Grok (xAI) from public X posts and web pages, not the posts themselves. Each \
        notable post names its author; never attribute a post to anyone else. When you say what was posted, use \
        Grok's words from the item in quotation marks and, for this item, do give that post's x.com link after it. Say \
        once that the wording is Grok's and may not be exact.
        """

    static func applyGrok(_ f: ItemAskFeedFacts, to source: inout ItemAskSource, author: String, calendar: Calendar) {
        if let d = f.x?.person {
            source.text = personText(d, calendar: calendar)
            source.from = who(d.displayName, d.handle) + ", on X"
            source.textLabel = "Posts"
            source.guidance = xRule
        } else if let p = f.x?.post {
            source.text = postText(p, personName: f.x?.personName, calendar: calendar)
            source.from = p.kind == .repost ? who(f.x?.personName ?? "", p.repostedBy ?? p.handle) + ", on X"
                : who(f.x?.personName ?? p.name ?? "", p.handle) + ", on X"
            source.textLabel = "Post"
            source.guidance = xRule
        } else if f.isGrokFavourites {
            // Written before the payload (7 December 2026): the stored text, under the same heading.
            let name = author.trimmingCharacters(in: .whitespaces)
            source.text = "Posts on X" + (name.isEmpty ? "" : " from " + name) + ", as reported by Grok (xAI). "
                + "This older item has no per-post details: each post line names its own author, who may be someone "
                + "other than " + (name.isEmpty ? "the person" : name) + ".\n\n" + stripFooter(source.text)
            source.textLabel = "Posts"
            source.guidance = xRule
        } else {
            source.text = topicText(f, stored: source.text, calendar: calendar)
            source.textLabel = "Grok's summary"
            source.guidance = topicRule
        }
    }

    /// "Name (@handle)", or "@handle" when the name is only the handle.
    static func who(_ name: String, _ handle: String) -> String {
        let n = name.trimmingCharacters(in: .whitespaces)
        let h = "@" + handle
        return n.isEmpty || n == h || n.lowercased() == handle.lowercased() ? h : "\(n) (\(h))"
    }

    public static func personText(_ d: XPersonDigest, calendar: Calendar = .current) -> String {
        let person = who(d.displayName, d.handle)
        var out = ["Posts by \(person) on X, as reported by Grok (xAI). Every post below is by \(person) unless its line says it is someone else's. Grok's wording may not be exact."]
        if !d.summary.isEmpty { out.append("Grok's summary of these posts: " + d.summary) }
        if !d.shownKeyPoints.isEmpty { out.append("Grok's key points:\n" + d.shownKeyPoints.map { "- " + $0 }.joined(separator: "\n")) }
        if d.posts.isEmpty {
            out.append("No posts were kept in this refresh.")
        } else {
            out.append("Posts by \(person), newest first:\n" + d.posts.map { line($0, owner: d.handle, calendar: calendar) }.joined(separator: "\n"))
        }
        return out.joined(separator: "\n\n")
    }

    public static func postText(_ p: XPost, personName: String?, calendar: Calendar = .current) -> String {
        let owner = p.kind == .repost ? (p.repostedBy ?? p.handle) : p.handle
        let person = who(personName ?? (p.kind == .repost ? "" : p.name ?? ""), owner)
        let what = p.kind == .repost ? "A repost by \(person)" : "A post by \(person)"
        return what + " on X, as reported by Grok (xAI). Grok's wording may not be exact.\n\n" + line(p, owner: owner, calendar: calendar)
    }

    /// "- 7 Dec 2026, 14:02 — <text> [reply to @x: "<their text>"] — https://x.com/…". A repost names the original
    /// author before the text; a post by anyone but `owner` names its author.
    public static func line(_ p: XPost, owner: String?, calendar: Calendar = .current) -> String {
        var parts: [String] = []
        if let t = p.time { parts.append(stamp(t, calendar)) }
        var body: String
        if p.kind == .repost {
            body = "reposted a post by " + who(p.name ?? "", p.handle) + ": " + flat(p.text)
        } else if let owner, owner.lowercased() == p.handle.lowercased() {
            body = flat(p.text)
        } else {
            body = "by " + who(p.name ?? "", p.handle) + ": " + flat(p.text)
        }
        if let c = p.context {
            let other = c.handle.map { "@" + $0 } ?? "another account"
            let said = c.text.isEmpty ? "" : ": \"" + flat(c.text) + "\""
            switch p.kind {
            case .reply: body += " [reply to \(other)" + said + "]"
            case .quote: body += " [quoting \(other)" + said + "]"
            case .repost, .post: break
            }
        }
        if !p.images.isEmpty { body += " [pictures: " + p.images.map(flat).joined(separator: "; ") + "]" }
        parts.append(body)
        parts.append(p.url.absoluteString)
        return "- " + parts.joined(separator: " — ")
    }

    /// A research topic: a heading, the stored summary without its plain "Notable posts" list, then the posts with
    /// their authors and context from the payload (the stored list, unchanged, when there is no payload).
    static func topicText(_ f: ItemAskFeedFacts, stored: String, calendar: Calendar) -> String {
        let topic = f.feedTitle.isEmpty ? "" : " on “\(f.feedTitle)”"
        var head = "Grok research\(topic): a summary written by Grok (xAI) from public X posts and web pages. The summary and the post texts are Grok's words, not the posts themselves."
        var body = stripFooter(stored)
        if let posts = f.x?.posts, !posts.isEmpty {
            body = body.components(separatedBy: "\n\n").filter { !$0.hasPrefix("Notable posts\n") }.joined(separator: "\n\n")
            body += "\n\nNotable posts on X, each with its author:\n" + posts.map { line($0, owner: nil, calendar: calendar) }.joined(separator: "\n")
        } else {
            head += " Each notable post line starts with its author's @handle."
        }
        return head + "\n\n" + body
    }

    static func stripFooter(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        for footer in [GrokFavouritesFeed.footer, GrokResearchItem.footer] where t.hasSuffix(footer) {
            t = String(t.dropLast(footer.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return t
    }

    static func flat(_ s: String) -> String {
        s.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
    }

    static func stamp(_ d: Date, _ calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "EEE d MMM yyyy, HH:mm"
        return f.string(from: d)
    }
}
