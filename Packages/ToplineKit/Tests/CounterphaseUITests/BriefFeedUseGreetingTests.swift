// The Brief's higher bar for feeds, picks grouped by what you do with them (To watch, To read, To listen, Posts,
// Messages), the same words in Feeds, and the varied greeting (3 December 2026). Synthetic data only: invented
// sources on example.org and example.com, fixed dates in London; no network, no windows.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = MailFixtures.now

private func item(_ id: Int64, source: String = "Quiet Paths", kind: FeedURL.Kind = .blog, relevance: Int? = nil,
                  why: String = "", lift: String? = nil, interest: String? = nil, provenance: SourceProvenance = .standard,
                  link: String? = nil, duration: Int? = nil, text: String = "", hoursAgo: Double = 1) -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: source, title: "Item \(id)", link: URL(string: link ?? "https://example.org/\(id)"),
                       published: now.addingTimeInterval(-hoursAgo * 3600), text: text, kind: kind)
    i.sourceTitle = source
    i.source = provenance
    i.relevance = relevance
    i.relevanceWhy = why
    if let lift { i.lift = FeedLift(text: lift, name: lift, score: 3) }
    i.interest = interest
    i.duration = duration
    return i
}

// MARK: - The bar

@Suite struct BriefFeedBarTests {
    let favs = FeedFavourites(["Fernwood Notes"])

    @Test func onlyThreesAndTwosWithSomethingMoreReachTheBrief() {
        let items = [
            item(1, source: "S1", relevance: 3, why: "A new heat pump study"),             // a 3: in
            item(2, source: "S2", relevance: 2, why: "Close to your interests"),           // a plain 2: out
            item(3, source: "Fernwood Notes", relevance: 2, why: "From a writer you star"),  // a favourite's 2: in
            item(4, source: "S4", relevance: 2, why: "Names Rowan Vale", lift: "Mentions Rowan Vale"),   // a 2 with a lift: in
            item(5, source: "S5", relevance: 2, why: "Your usual read"),                    // a 2 from a source you read: in
            item(6, source: "Fernwood Notes", relevance: 1, hoursAgo: 2),                  // a favourite's 1: out
            item(7, source: "S7", relevance: 3, why: "Big news"),                           // a 3 from a source you skip: out
            item(8, source: "S8", interest: "gardening"),                                  // unscored interest only: out
            item(9, source: "S9", lift: "Mentions Rowan Vale"),                            // unscored lift: in
        ]
        let learning = FeedLearning(sources: ["s5": 0.6, "s7": -0.8])
        let picks = BriefFeedPicks.pick(items, favourites: favs, now: now, cap: 9, learning: learning)
        #expect(Set(picks.map(\.id)) == [1, 3, 4, 5, 9])
        #expect(picks.first { $0.id == 1 }?.reason == "A new heat pump study", "the model's reason is the chip")
        #expect(picks.first { $0.id == 3 }?.why == .favourite)
        #expect(picks.first { $0.id == 9 }?.reason == "Mentions Rowan Vale")
    }

    @Test func aQuietDayShowsNothing() {
        let items = (1...12).map { item(Int64($0), source: "S\($0)", relevance: $0 % 3, why: "Something", interest: "gardening") }
        #expect(BriefFeedPicks.pick(items, favourites: favs, now: now).isEmpty, "ones, twos and plain interests stay in Feeds")
    }

    @Test func aFavouritesTwoRanksWithAThree() {
        let items = [item(1, source: "S1", relevance: 3, why: "A", hoursAgo: 3), item(2, source: "Fernwood Notes", relevance: 2, why: "B", hoursAgo: 1),
                     item(3, source: "S3", relevance: 2, why: "C", lift: "Mentions Rowan Vale")]
        let picks = BriefFeedPicks.pick(items, favourites: favs, now: now)
        #expect(picks.map(\.id) == [2, 1, 3], "favourite 2 + 1 and lift ≥ the 3; equal ranks go by lift then newest")
    }

    @Test func trendingNeedsAScoredTwo() {
        let items = [
            item(1, source: "S1", relevance: 0, interest: "heat pumps", hoursAgo: 30),
            item(2, source: "S2", relevance: 1),
            item(3, source: "S3", relevance: 1),
        ]
        let topic = FeedTopic(id: "t", name: "Heat pumps", why: "", itemIDs: [1, 2, 3], sources: 3, hue: .teal, named: true)
        #expect(BriefFeedPicks.pick(items, favourites: FeedFavourites(), topics: [topic], now: now).isEmpty)
    }
}

// MARK: - What you do with it

@Suite struct FeedUseTests {
    @Test func labelsPerSource() {
        #expect(FeedUse.of(item(1, kind: .video)) == .watch)
        #expect(FeedUse.of(item(2, kind: .blog, link: "https://www.youtube.com/watch?v=abcdefghijk")) == .watch, "a video link")
        #expect(FeedUse.of(item(3, kind: .podcast)) == .listen)
        #expect(FeedUse.of(item(4, kind: .blog)) == .read)
        #expect(FeedUse.of(item(5, kind: .newsletter)) == .read)
        #expect(FeedUse.of(item(6, kind: .hackernews)) == .read)
        #expect(FeedUse.of(item(7, kind: .topic)) == .read)
        #expect(FeedUse.of(item(8, kind: .post)) == .posts, "Mastodon and Bluesky")
        #expect(FeedUse.of(item(10, kind: .post, provenance: .telegramChannel)) == .messages)
        #expect(FeedUse.of(item(11, kind: .post, provenance: .telegramMessages)) == .messages)
        #expect(FeedUse.of(item(12, kind: .blog, provenance: .grokResearch)) == .read)
        #expect(FeedUse.allCases.map(\.heading) == ["To watch", "To read", "To listen", "Posts", "Messages"])
    }

    @Test func feedsTypeGroupsUseTheSameWords() {
        for i in [item(1, kind: .video), item(2, kind: .podcast), item(3, kind: .newsletter), item(4, kind: .post)] {
            #expect(FeedRanking.typeName(i).label == FeedUse.of(i).heading)
        }
    }

    private static let youtubeID = "abcdefghijk"
    private static let youtubeEmbed = #"<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk"></iframe>"#

    /// Round-trip through RSS and storage: the embed URL isn't in the item's flattened text.
    private func storedArticle(_ body: String) throws -> SocialItem {
        let rss = """
            <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Field Notes</title>
            <item><guid>a</guid><title>A walk through the garden</title><link>https://example.org/garden</link>
            <content:encoded><![CDATA[\(body)]]></content:encoded></item></channel></rss>
            """
        let feeds = FeedStore(try CounterphaseStore.inMemory().db)
        let id = try feeds.add(URL(string: "https://example.org/feed")!, kind: .blog, now: now)
        try feeds.record(FeedParser.parse(Data(rss.utf8)), feedID: id, now: now)
        return try #require(feeds.items().first)
    }

    @Test(arguments: [
        youtubeEmbed,
        #"<iframe src="about:blank" data-src="https://www.youtube.com/embed/abcdefghijk"></iframe>"#,
        #"<iframe src="//player.vimeo.com/video/12345678"></iframe>"#,
        #"<p><a href="https://m.vimeo.com/12345678">Watch on Vimeo</a></p>"#,
        #"<p><a href="https://www.youtube.com/watch?feature=share&amp;v=abcdefghijk">Watch the tour</a></p>"#,
        "Watch the tour at https://youtu.be/abcdefghijk.",
    ])
    func aShortVideoArticleIsToWatch(_ body: String) throws {
        let article = try storedArticle(body)
        #expect(FeedUse.of(article) == .watch)
        #expect(FeedRanking.typeName(article).label == "To watch")
    }

    @Test func anEmbedInALongArticleStaysToRead() throws {
        let body = "<p>" + String(repeating: "garden ", count: 150) + "</p>" + Self.youtubeEmbed
        let article = try storedArticle(body)
        #expect(FeedUse.of(article) == .read)
        #expect(FeedUse.youtubeID(article) == nil)
    }

    @Test func aVideoURLInAnImageOrCommentStaysToRead() throws {
        let article = try storedArticle("""
            <p>A short garden note.</p>
            <!-- \(Self.youtubeEmbed) -->
            <img src="https://youtu.be/abcdefghijk">
            """)
        #expect(FeedUse.of(article) == .read)
    }

    @Test func theBriefKeepsTheYouTubeCardForTheSameVideo() throws {
        var article = try storedArticle(Self.youtubeEmbed)
        article.id = 1
        article.relevance = 3
        var video = item(2, source: "Garden Videos", kind: .video, relevance: 3, duration: 600, hoursAgo: 3)
        video.videoID = Self.youtubeID
        video.image = URL(string: "https://example.org/thumbnail.jpg")
        let other = item(3, source: "Other Feed", relevance: 3, hoursAgo: 2)
        let picks = BriefFeedPicks.pick([other, video, article], favourites: FeedFavourites(), now: now, cap: 2)
        #expect(picks.map(\.id) == [video.id, other.id])
        #expect(picks.first?.item.image == video.image)
        #expect(picks.first?.length == "10 min")
        #expect(BriefFeedPicks.pick([article], favourites: FeedFavourites(), now: now).first?.id == article.id)

        // Video ahead of the article: still only the YouTube card.
        var newerVideo = video
        newerVideo.published = now.addingTimeInterval(-600)
        let videoFirst = BriefFeedPicks.pick([article, newerVideo, other], favourites: FeedFavourites(), now: now, cap: 3)
        #expect(videoFirst.map(\.id) == [newerVideo.id, other.id])

        // Two short blog posts embedding the same video without a YouTube item: kept once.
        var secondArticle = article
        secondArticle.id = 4
        secondArticle.sourceTitle = "Second Notes"
        secondArticle.published = now.addingTimeInterval(-1800)
        let twoArticles = BriefFeedPicks.pick([article, secondArticle, other], favourites: FeedFavourites(), now: now, cap: 3)
        #expect(twoArticles.map(\.id) == [article.id, other.id])

        // A long article with the same embed stays a separate read alongside the YouTube card.
        var longArticle = try storedArticle("<p>" + String(repeating: "garden ", count: 150) + "</p>" + Self.youtubeEmbed)
        longArticle.id = 5
        longArticle.relevance = 3
        let withLong = BriefFeedPicks.pick([longArticle, video], favourites: FeedFavourites(), now: now, cap: 3)
        #expect(Set(withLong.map(\.id)) == [longArticle.id, video.id])
        #expect(BriefFeedPicks.grouped(withLong).map(\.use) == [.read, .watch])

        // Multiple distinct videos in one short post: To watch, not folded into one YouTube video.
        var roundup = try storedArticle(Self.youtubeEmbed + #"<iframe src="https://www.youtube-nocookie.com/embed/zyxwvutsrqp"></iframe>"#)
        roundup.id = 6
        roundup.relevance = 3
        #expect(FeedUse.of(roundup) == .watch)
        #expect(FeedUse.youtubeID(roundup) == nil)
        let withRoundup = BriefFeedPicks.pick([roundup, video], favourites: FeedFavourites(), now: now, cap: 3)
        #expect(Set(withRoundup.map(\.id)) == [roundup.id, video.id])
    }

    @Test func favouritePeopleOnXArePostsAndResearchTopicsStayToRead() throws {
        let feeds = FeedStore(try CounterphaseStore.inMemory().db)
        let favouritesID = try feeds.add(GrokFavouritesFeed.url, kind: .topic, title: GrokFavourites.title, now: now)
        let researchID = try feeds.add(GrokResearchFeeds.url(topicID: "g1234"), kind: .topic, title: GrokFavourites.title, now: now)
        let entry = FeedEntry(guid: "a", title: "Garden news", link: nil, author: nil, published: now, text: "Update from a test account.")
        var digestEntry = entry
        digestEntry.guid = "digest"
        digestEntry.payload = XFeedPayload(person: XPersonDigest(handle: "garden_fixture")).encoded()
        var postEntry = entry
        postEntry.guid = "post"
        postEntry.payload = XFeedPayload(
            post: XPost(id: "1001", url: URL(string: "https://x.com/garden_fixture/status/1001")!, handle: "garden_fixture",
                        text: "Spring pruning notes."),
            personName: "Ada Fernwood"
        ).encoded()
        let feed = ParsedFeed(title: GrokFavourites.title, link: nil, entries: [entry, digestEntry, postEntry])
        try feeds.record(feed, feedID: favouritesID, now: now)
        var researchEntry = entry
        researchEntry.payload = XFeedPayload(posts: []).encoded()
        try feeds.record(ParsedFeed(title: GrokFavourites.title, link: nil, entries: [researchEntry]), feedID: researchID, now: now)
        let items = try feeds.items()
        let digests = items.filter { $0.feedID == favouritesID }
        var research = try #require(items.first { $0.feedID == researchID })
        #expect(digests.count == 3 && digests.allSatisfy { FeedUse.of($0) == .posts })
        #expect(digests.contains { $0.x?.person != nil })
        #expect(digests.contains { $0.x?.post != nil })
        #expect(FeedUse.of(research) == .read)
        #expect(FeedUse.posts.help.contains("X via Grok"))

        // On the Brief, the X digest groups under Posts and the Grok research topic under To read.
        var digestPick = try #require(digests.first { $0.x?.person != nil })
        digestPick.relevance = 3
        research.relevance = 3
        research.published = now.addingTimeInterval(-3600)
        let groups = BriefFeedPicks.grouped(BriefFeedPicks.pick([digestPick, research], favourites: FeedFavourites(), now: now))
        #expect(groups.map(\.use) == [.posts, .read])
    }

    @Test func lengthsWhereKnown() {
        #expect(FeedUse.length(item(1, kind: .video, duration: 754)) == "13 min")
        #expect(FeedUse.length(item(2, kind: .podcast, duration: 3900)) == "1 h 5 min")
        #expect(FeedUse.length(item(3, kind: .podcast, duration: 7200)) == "2 h")
        #expect(FeedUse.length(item(4, kind: .video)) == nil, "no duration in the feed")
        let words = Array(repeating: "word", count: 1000).joined(separator: " ")
        #expect(FeedUse.length(item(5, kind: .blog, text: words)) == "5 min read")
        #expect(FeedUse.length(item(6, kind: .blog, text: "A short teaser.")) == nil, "too short to say")
        #expect(FeedUse.length(item(7, kind: .post, text: words)) == nil)
    }

    @Test func picksGroupUnderTheirHeadingsOnly() {
        let items = [
            item(1, source: "S1", kind: .video, relevance: 3, why: "A", duration: 600),
            item(2, source: "S2", kind: .blog, relevance: 3, why: "B", hoursAgo: 2),
            item(3, source: "S3", kind: .video, relevance: 3, why: "C", hoursAgo: 3),
            item(4, source: "S4", kind: .podcast, relevance: 3, why: "D", hoursAgo: 4),
        ]
        let picks = BriefFeedPicks.pick(items, favourites: FeedFavourites(), now: now)
        let groups = BriefFeedPicks.grouped(picks)
        #expect(groups.map(\.use) == [.watch, .read, .listen], "in the order of each heading's best pick; no Posts heading")
        #expect(groups[0].picks.map(\.id) == [1, 3])
        #expect(groups.map(\.use.heading) == ["To watch", "To read", "To listen"])
        #expect(picks.first?.length == "10 min")
    }
}

// MARK: - The greeting

@Suite struct BriefGreetingTests {
    var london: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }

    func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int, _ min: Int = 0) -> Date {
        london.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
    }

    func line(_ date: Date, name: String? = "Ada", visit: BriefVisit? = nil) -> String {
        BriefGreeting.line(BriefGreetingContext(now: date, calendar: london, name: name,
                                                visit: visit ?? BriefVisit(started: london.startOfDay(for: date))))
    }

    @Test func dayParts() {
        #expect(DayPart.of(hour: 0) == .lateNight && DayPart.of(hour: 4) == .lateNight)
        #expect(DayPart.of(hour: 5) == .morning && DayPart.of(hour: 11) == .morning)
        #expect(DayPart.of(hour: 12) == .afternoon && DayPart.of(hour: 16) == .afternoon)
        #expect(DayPart.of(hour: 17) == .evening && DayPart.of(hour: 21) == .evening)
        #expect(DayPart.of(hour: 22) == .night && DayPart.of(hour: 23) == .night)
    }

    @Test func steadyWithinADayPartAndAVisit() {
        let visit = BriefVisit(started: at(2026, 12, 2, 8, 10))
        let first = line(at(2026, 12, 2, 8, 10), visit: visit)
        for minutes in stride(from: 0, through: 3 * 60 + 49, by: 7) {      // 08:10 to 11:59, every redraw
            #expect(line(at(2026, 12, 2, 8, 10).addingTimeInterval(TimeInterval(minutes * 60)), visit: visit) == first)
        }
    }

    /// Now and then one emoji, steady with the line, fitting the moment; never late at night; the plain line stays plain.
    @Test func anOccasionalEmojiFitsTheMoment() {
        var withEmoji = 0, total = 0
        for day in 0..<60 {
            for hour in [2, 8, 14, 19, 22] {
                let date = at(2027, 2, 1, hour).addingTimeInterval(TimeInterval(day * 86_400))
                let c = BriefGreetingContext(now: date, calendar: london, name: "Ada", visit: BriefVisit(started: london.startOfDay(for: date)))
                total += 1
                let shown = BriefGreeting.display(c)
                #expect(shown.hasPrefix(BriefGreeting.line(c)))
                #expect(BriefGreeting.display(c) == shown, "steady")
                if let e = BriefGreeting.emoji(c) {
                    withEmoji += 1
                    #expect(c.part != .lateNight)
                    #expect(BriefGreeting.emojiPool(c).contains(e))
                    #expect(shown == BriefGreeting.line(c) + " " + e)
                }
            }
        }
        #expect(withEmoji > total / 6 && withEmoji < total / 2, "now and then: \(withEmoji) of \(total)")
        let morning = BriefGreetingContext(now: at(2027, 2, 3, 8), calendar: london, name: nil, visit: BriefVisit(started: at(2027, 2, 3, 0)))
        #expect(BriefGreeting.emojiPool(morning).contains("☕️"))
    }

    @Test func everyDayPartAndWeekdayHasCalmLines() {
        var seen: Set<DayPart> = []
        var distinct: Set<String> = []
        for day in 0..<21 {
            for hour in 0..<24 {
                let date = at(2027, 2, 1, hour).addingTimeInterval(TimeInterval(day * 86_400))
                for name in ["Ada", nil] as [String?] {
                    let c = BriefGreetingContext(now: date, calendar: london, name: name, visit: BriefVisit(started: london.startOfDay(for: date)))
                    #expect(!BriefGreeting.candidates(c).isEmpty)
                    let l = BriefGreeting.line(c)
                    seen.insert(c.part)
                    distinct.insert(l)
                    #expect(!l.isEmpty && l.count <= 34, "short enough for the title: \(l)")
                    #expect(!l.contains("!") && !l.contains("{") && !l.contains("  ") && !l.hasSuffix(","), "calm and clean: \(l)")
                    #expect(l.unicodeScalars.allSatisfy { $0.isASCII || $0 == "’" }, "no emoji: \(l)")
                    if name == nil { #expect(!l.contains("Ada")) }
                }
            }
        }
        #expect(seen == Set(DayPart.allCases))
        #expect(distinct.count >= 40, "varied: \(distinct.count) different lines over three weeks")
    }

    @Test func lateNightMondayFridayAndWeekendPools() {
        func pool(_ d: Date) -> [String] {
            BriefGreeting.candidates(BriefGreetingContext(now: d, calendar: london, name: nil, visit: BriefVisit(started: london.startOfDay(for: d))))
        }
        #expect(pool(at(2026, 12, 3, 2)).contains("Still up, {name}?"))
        #expect(pool(at(2026, 12, 7, 9)).contains("A fresh week, {name}"), "a Monday morning")
        #expect(pool(at(2026, 12, 4, 15)).contains("Happy Friday, {name}"), "a Friday afternoon")
        #expect(pool(at(2026, 12, 5, 9)).contains("Slow Saturday, {name}?"))
        #expect(pool(at(2026, 12, 6, 19)).contains("Ready for the week, {name}?"), "a Sunday evening")
        #expect(pool(at(2026, 12, 3, 9)).contains("A winter morning, {name}"))
        #expect(pool(at(2026, 12, 1, 9)).contains("Hello, December"), "the first of the month")
        #expect(!pool(at(2026, 12, 3, 9)).contains("A fresh week, {name}"), "not on a Thursday")
    }

    @Test func holidaysAndSeasonsBothWays() {
        #expect(line(at(2026, 12, 25, 10)).hasSuffix("Christmas, Ada"))
        #expect(line(at(2027, 1, 1, 14)) == "Happy New Year, Ada" || line(at(2027, 1, 1, 14)) == "A new year, Ada")
        #expect(["Happy Easter, Ada", "Easter Sunday, Ada"].contains(line(at(2027, 3, 28, 10))), "Easter 2027 is 28 March")
        #expect(BriefGreeting.candidates(BriefGreetingContext(now: at(2026, 12, 25, 2), calendar: london, name: nil,
                                                              visit: BriefVisit(started: at(2026, 12, 25, 0)))) == BriefGreeting.lateNight)
        let july = BriefGreetingContext(now: at(2026, 7, 9, 9), calendar: london, name: nil, visit: BriefVisit(started: at(2026, 7, 9, 0)), southern: true)
        #expect(BriefGreeting.candidates(july).contains("A winter morning, {name}"), "July is winter in the south")
    }

    @Test func comingBackAfterABreak() {
        let morning = BriefVisit.next(nil, lastSeen: nil, now: at(2026, 12, 2, 8))
        #expect(morning.previous == nil)
        let stillHere = BriefVisit.next(morning, lastSeen: at(2026, 12, 2, 9, 30), now: at(2026, 12, 2, 10))
        #expect(stillHere == morning, "half an hour away is the same visit")
        let back = BriefVisit.next(stillHere, lastSeen: at(2026, 12, 2, 10), now: at(2026, 12, 2, 14))
        #expect(back.started == at(2026, 12, 2, 14) && back.previous == at(2026, 12, 2, 10))
        let c = BriefGreetingContext(now: at(2026, 12, 2, 14, 5), calendar: london, name: "Ada", visit: back)
        #expect(c.returning)
        #expect(BriefGreeting.candidates(c).contains("Back at it, {name}"))
        #expect(!BriefGreetingContext(now: at(2026, 12, 2, 17, 5), calendar: london, name: "Ada", visit: back).returning,
                "the evening greets afresh")
        let nextDay = BriefVisit.next(back, lastSeen: at(2026, 12, 2, 18), now: at(2026, 12, 3, 8))
        #expect(!BriefGreetingContext(now: at(2026, 12, 3, 8), calendar: london, name: "Ada", visit: nextDay).returning,
                "the first look of a day is not a return")
    }

    @Test func theNameIsLeftOutCleanly() {
        #expect(BriefGreeting.fill("Back at it, {name}", name: "Ada") == "Back at it, Ada")
        #expect(BriefGreeting.fill("Back at it, {name}", name: nil) == "Back at it")
        #expect(BriefGreeting.fill("Still up, {name}?", name: "  ") == "Still up?")
        #expect(BriefGreeting.fill("Hello, night owl", name: "Ada") == "Hello, night owl")
        #expect(OwnerProfile(name: "Ada Fernwood").firstName == "Ada")
        #expect(OwnerProfile(name: "").firstName == nil)
    }

    @MainActor @Test func theBriefKeepsItsGreetingThroughRedraws() {
        var clock = at(2026, 12, 2, 9)
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), calendar: london, now: { clock })
        brief.ownerName = "Ada"
        brief.noteVisit()
        let first = brief.greeting(at: clock)
        clock = clock.addingTimeInterval(20 * 60)
        brief.noteVisit()
        #expect(brief.greeting(at: clock) == first, "same visit, same day-part")
        clock = at(2026, 12, 2, 14)          // away four hours
        brief.noteVisit()
        #expect(brief.visit?.previous == at(2026, 12, 2, 9, 20))
        let pool = BriefGreeting.candidates(BriefGreetingContext(now: clock, calendar: london, name: "Ada", visit: brief.visit!))
        #expect(pool.contains("Back at it, {name}"), "a return after a break")
        #expect(pool.map { BriefGreeting.fill($0, name: "Ada") }.contains(brief.greeting(at: clock)))
    }
}
