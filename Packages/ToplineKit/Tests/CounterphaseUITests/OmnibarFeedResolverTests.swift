// Tests for OmnibarFeedResolver (Omnibar v3, 9 December 2026): local deterministic matching of feed items by
// source/author, domain, media kind, timeframe, subject/title words, unread, newest, cap, and open item (`this`).
// Synthetic names only (North News, Ada, Acme, Sam, Priya).

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

@Suite struct OmnibarFeedResolverTests {
    static var calendar: Calendar { MailFixtures.clock.calendar }
    /// Tuesday 1 December 2026, 10:30 in London (MailFixtures.now).
    static let now = MailFixtures.now

    static func item(_ id: Int64, source: String, creator: String? = nil, title: String, kind: FeedURL.Kind = .blog,
                     agoHours: Double = 1, seen: Bool = false, link: String? = nil, iconHost: String? = nil,
                     videoID: String? = nil, gist: String = "", label: String = "") -> SocialItem {
        var i = SocialItem(
            id: id,
            feedID: id,
            creator: creator ?? source,
            title: title,
            link: link.flatMap(URL.init(string:)),
            published: now.addingTimeInterval(-agoHours * 3600),
            text: "",
            kind: kind,
            seen: seen,
            gist: gist
        )
        i.sourceTitle = source
        i.iconHost = iconHost
        i.videoID = videoID
        i.label = label
        return i
    }

    static var sample: [SocialItem] {
        [
            item(1, source: "North News", creator: "Sam Reporter", title: "Council budget update", kind: .blog, agoHours: 1,
                 link: "https://northnews.example.org/budget", iconHost: "northnews.example.org", gist: "Local budget passes."),
            item(2, source: "North News", creator: "Priya Analyst", title: "Morning briefing", kind: .post, agoHours: 2,
                 seen: true, link: "https://northnews.example.org/briefing", iconHost: "northnews.example.org"),
            item(3, source: "Ada Channel", creator: "Ada", title: "Build a quiet desk", kind: .video, agoHours: 3,
                 link: "https://video.example.org/watch/desk", videoID: "vid123"),
            item(4, source: "Ada Blog", creator: "Ada", title: "Embedded clip walkthrough", kind: .blog, agoHours: 4,
                 videoID: "vid456"),
            item(5, source: "Acme Cast", creator: "Acme", title: "Episode 12: Winter shipping", kind: .podcast, agoHours: 5,
                 label: "Industry"),
            item(6, source: "Weekly Digest", creator: "Priya", title: "Sunday edition", kind: .newsletter, agoHours: 30),
            item(7, source: "North News", creator: "Sam Reporter", title: "Yesterday evening recap", kind: .blog, agoHours: 28),
        ]
    }

    @Test func fromMatchesSourceTitleCreatorAndLabel() {
        let bySource = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "North News"), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(bySource.items.map(\.id) == [1, 2, 7])

        let byCreator = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "Priya"), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(byCreator.items.map(\.id) == [2, 6])

        let byLabel = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "Industry"), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(byLabel.items.map(\.id) == [5])
    }

    @Test func domainAboutAndTimeframeWorkLocally() {
        let byDomain = OmnibarFeedResolver.resolve(OmnibarMailFilter(domain: "northnews.example.org"), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(byDomain.items.map(\.id) == [1, 2])

        let byTitle = OmnibarFeedResolver.resolve(OmnibarMailFilter(about: "budget"), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(byTitle.items.map(\.id) == [1])

        let byGist = OmnibarFeedResolver.resolve(OmnibarMailFilter(about: "passes"), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(byGist.items.map(\.id) == [1])

        let todayNorth = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "North News", received: .today), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(todayNorth.items.map(\.id) == [1, 2], "yesterday's item 7 is excluded")
    }

    @Test func eachMediaValueMatchesItsKind() {
        let videos = OmnibarFeedResolver.resolve(OmnibarMailFilter(media: .video), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(videos.items.map(\.id) == [3, 4], "matches both kind == .video and videoID != nil")

        let podcasts = OmnibarFeedResolver.resolve(OmnibarMailFilter(media: .podcast), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(podcasts.items.map(\.id) == [5])

        let posts = OmnibarFeedResolver.resolve(OmnibarMailFilter(media: .post), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(posts.items.map(\.id) == [2])

        let articles = OmnibarFeedResolver.resolve(OmnibarMailFilter(media: .article), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(articles.items.map(\.id) == [1, 7, 6], "everything that is not video, podcast or post, newest first")
    }

    @Test func unreadNewestCapAndThisBehaveLikeMailResolver() {
        let unreadNorth = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "North News", unreadOnly: true), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(unreadNorth.items.map(\.id) == [1, 7], "seen item 2 excluded")

        let newestOne = OmnibarFeedResolver.resolve(OmnibarMailFilter(newest: 1), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(newestOne.items.map(\.id) == [1])
        #expect(newestOne.total == 1)

        let newestAdaVideo = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "Ada", media: .video, newest: 1), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(newestAdaVideo.items.map(\.id) == [3])

        // Mail-only filters return nothing in Feeds
        #expect(OmnibarFeedResolver.resolve(OmnibarMailFilter(category: .receipt), in: Self.sample, now: Self.now, calendar: Self.calendar).isEmpty)
        #expect(OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "North News", heldOnly: true), in: Self.sample, now: Self.now, calendar: Self.calendar).isEmpty)

        // Newsletter category matches newsletter feed items
        let newsletters = OmnibarFeedResolver.resolve(OmnibarMailFilter(category: .newsletter), in: Self.sample, now: Self.now, calendar: Self.calendar)
        #expect(newsletters.items.map(\.id) == [6])

        // Cap at 100
        let many = (1...140).map { n in Self.item(Int64(1000 + n), source: "North News", title: "Post \(n)", agoHours: Double(n) * 0.01) }
        let capped = OmnibarFeedResolver.resolve(OmnibarMailFilter(from: "North News"), in: many, now: Self.now, calendar: Self.calendar)
        #expect(capped.items.count == 100)
        #expect(capped.total == 140)
        #expect(capped.capped)
        #expect(capped.items.first?.id == 1001)

        // this: true returns open item if still live, else empty
        let open = Self.sample[2]
        let thisHit = OmnibarFeedResolver.resolve(OmnibarMailFilter(this: true), in: Self.sample, now: Self.now, calendar: Self.calendar, openItem: open)
        #expect(thisHit.items.map(\.id) == [3])
        #expect(OmnibarFeedResolver.resolve(OmnibarMailFilter(this: true), in: Self.sample, now: Self.now, calendar: Self.calendar, openItem: nil).isEmpty)
        let detached = Self.item(999, source: "Old Feed", title: "Already archived")
        #expect(OmnibarFeedResolver.resolve(OmnibarMailFilter(this: true), in: Self.sample, now: Self.now, calendar: Self.calendar, openItem: detached).isEmpty)
    }
}
