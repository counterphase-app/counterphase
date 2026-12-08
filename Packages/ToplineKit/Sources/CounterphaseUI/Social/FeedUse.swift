// What you do with a feed item (owner, 3 December 2026: "distinguish by what you do with it"): watch it, read it,
// listen to it, skim posts, or answer messages. One vocabulary for the Brief's "From your feeds" headings and Feeds'
// Type grouping, matching the Reading list's Read / Watch / Listen and the Read later / Watch later / Listen later
// pills. Decided from the feed's kind and where it came from, never by a model.

import Foundation
import CounterphaseCore

public enum FeedUse: String, CaseIterable, Sendable, Hashable {
    case watch, read, listen, posts, messages

    /// The heading on the Brief and in Feeds: verb-led where there is something to do with it.
    public var heading: String {
        switch self {
        case .watch: "To watch"
        case .read: "To read"
        case .listen: "To listen"
        case .posts: "Posts"
        case .messages: "Messages"
        }
    }

    /// Hover text for the heading.
    public var help: String {
        switch self {
        case .watch: "Videos, from YouTube and other channels you follow"
        case .read: "Articles, blogs, news and newsletters"
        case .listen: "Podcast episodes"
        case .posts: "Posts from Mastodon, Bluesky and X via Grok"
        case .messages: "Messages from Telegram"
        }
    }

    public var symbol: String {
        switch self {
        case .watch: "play.rectangle"
        case .read: "doc.text"
        case .listen: "headphones"
        case .posts: "text.bubble"
        case .messages: "bubble.left.and.bubble.right"
        }
    }

    /// From the item's source and kind. A video-led article goes with the videos.
    public static func of(_ i: SocialItem) -> FeedUse {
        switch i.source {
        case .telegramChannel, .telegramMessages: return .messages
        case .grokResearch: return SocialModel.isGrokFavourites(i) ? .posts : .read
        case .standard: break
        }
        switch SavedDraft.kind(i) {
        case .video: return .watch
        case .podcast: return .listen
        case .post: return .posts
        case .article: return i.articleVideo == nil ? .read : .watch
        case .newsletter, .mail: return .read
        }
    }

    /// A video-led item representing a single YouTube video, for matching Brief picks across feeds.
    static func youtubeID(_ item: SocialItem) -> String? {
        guard item.source == .standard else { return nil }
        switch item.kind {
        case .video: return FeedVideo.of(item)?.id
        case .blog, .hackernews, .topic:
            if case .youtube(let id) = item.articleVideo { return id }
            return item.link.flatMap(FeedVideo.parse)?.id
        case .post, .podcast, .newsletter: return nil
        }
    }

    /// How long it takes, where known: "12 min", "1 h 5 min" for a video or an episode the feed timed; "4 min read"
    /// for an article whose text is long enough to say (two minutes or more). Nil otherwise.
    public static func length(_ i: SocialItem) -> String? {
        switch of(i) {
        case .watch, .listen:
            guard let s = i.duration, s > 0 else { return nil }
            return minutesText(Int((Double(s) / 60).rounded()))
        case .read:
            guard let m = ReadingListCopy.readingMinutes(i.text), m >= 2 else { return nil }
            return "\(m) min read"
        case .posts, .messages:
            return nil
        }
    }

    /// "1 min", "45 min", "1 h", "1 h 5 min".
    static func minutesText(_ minutes: Int) -> String {
        let m = max(1, minutes)
        if m < 60 { return "\(m) min" }
        return m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min"
    }
}
