// 0.1.2 intelligence fixes (9 December 2026): interests never matched in boilerplate ("Touches on AI" on two short
// posts), automatic summaries switched off per kind, source or account (Ask stays), the reader's own posts recognised,
// a blog title that fell back to the body, and the writer named in Why here. Every name and address is invented.

import Testing
import Foundation
import GRDB
import CounterphaseCore
@testable import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func xPost(_ text: String, id: String = "1", handle: String = "pieter_example", context: XPostRef? = nil, kind: XPostKind = .post) -> XPost {
    XPost(id: id, url: URL(string: "https://x.com/\(handle)/status/\(id)")!, handle: handle, time: now, kind: kind, text: text, context: context)
}

/// An X item as GrokFavouritesFeed writes it in Posts mode: Grok's lines plus the footer, with the payload.
private func xItem(_ post: XPost, payload: Bool = true, id: Int64 = 1) -> SocialItem {
    var i = SocialItem(id: id, feedID: 9, creator: "Pieter", title: post.text, link: post.url, published: now,
                       text: XPostText.lines(post) + "\n\n" + GrokFavouritesFeed.footer, kind: .post)
    i.source = .grokResearch
    i.isGrokFavourites = true
    i.feedURL = GrokFavouritesFeed.url.absoluteString
    i.sourceTitle = GrokFavourites.title
    if payload { i.x = XFeedPayload(post: post, personName: "Pieter") }
    return i
}

@Suite struct FeedInterestBoilerplateTests {
    let ai = ReaderContext(interests: ["AI"])

    @Test func shortXPostsWithGroksFooterNeverTouchOnAI() {
        for text in ["Insanely good", "Feels good to be a natty"] {
            for payload in [true, false] {
                let item = xItem(xPost(text), payload: payload)
                #expect(item.text.contains("xAI"), "the footer is in the stored text")
                #expect(FeedStore.interest(item, context: ai) == nil, "\(text), payload \(payload)")
                #expect(!FeedStore.why(item, feedTitle: "Favourite people on X", context: ai).hasPrefix("Touches on"))
            }
        }
        // The footer alone, as a plain item's text, is not an interest either.
        let plain = SocialItem(id: 2, feedID: 1, creator: "Pieter", title: "Insanely good", link: nil, published: now,
                               text: GrokFavouritesFeed.footer, kind: .post)
        #expect(FeedStore.interest(plain, context: ai) == nil)
    }

    @Test func matchTextLeavesOutLinksHandlesHeadersAndPictures() {
        let item = SocialItem(id: 3, feedID: 1, creator: "Writer", title: "Notes", link: nil, published: now,
                              text: "• Reply: @ai, 8 Dec 10:00\nFine.\n  Picture: an AI-generated poster\n  https://ai.example.org/x @ai_bot", kind: .post)
        let hay = FeedStore.matchText(item).lowercased()
        #expect(!hay.contains("ai"), "\(hay)")
        #expect(FeedStore.interest(item, context: ai) == nil)
    }

    @Test func aReplyToAPostAboutAIStillTouchesOnAI() {
        let parent = XPostRef(handle: "lab_example", name: "Lab", text: "Our new AI model is out today.")
        let item = xItem(xPost("Insanely good", context: parent, kind: .reply))
        #expect(FeedStore.interest(item, context: ai) == "AI", "the post it answers is what the reply is about")
        let real = SocialItem(id: 4, feedID: 1, creator: "Researcher", title: "New AI safety benchmark", link: nil, published: now,
                              text: "Comparing open models.", kind: .blog)
        #expect(FeedStore.interest(real, context: ai) == "AI")
    }

    @Test func storedReplyTextIsSearchableByTheParentsAuthor() {
        let parent = XPostRef(handle: "musk_example", name: "Elon Musk", url: URL(string: "https://x.com/musk_example/status/7"),
                              text: "Prices were never cut.")
        let item = xItem(xPost("Not what the filings say.", context: parent, kind: .reply))
        #expect(Omnibar.matches("elon musk", in: item.title + " " + item.text))
    }
}

@Suite struct SummaryExclusionTests {
    @Test func scopeKindsAuthorsAndMenuTitles() {
        let x = xItem(xPost("Insanely good"))
        #expect(SummaryScope.type(x) == .xPosts)
        #expect(SummaryScope.author(x)?.key == "@pieter_example")
        let toggles = SummaryScope.toggles(x, exclusions: SummaryExclusions())
        #expect(toggles.map(\.title) == ["Turn off summaries for X posts", "Turn off summaries for @pieter_example"],
                "no source switch for the one X feed")

        var blog = SocialItem(id: 5, feedID: 2, creator: "Ada Fernwood", title: "Tomatoes", link: nil, published: now, text: "Body.", kind: .blog)
        blog.feedURL = "https://fernwood.example.org/feed"
        blog.sourceTitle = "Fernwood Notes"
        #expect(SummaryScope.toggles(blog, exclusions: SummaryExclusions()).map(\.title)
                == ["Turn off summaries for articles", "Turn off summaries for Fernwood Notes", "Turn off summaries for Ada Fernwood"])
        var video = blog
        video.kind = .video
        video.creator = "Fernwood Notes"
        #expect(SummaryScope.type(video) == .videos && SummaryScope.author(video) == nil, "the channel is the source")
        var podcast = blog
        podcast.kind = .podcast
        #expect(SummaryScope.type(podcast) == .podcasts)
    }

    @Test func applyHidesTheGistAndStopsTheModelButNotAsk() {
        var e = SummaryExclusions()
        e.set(author: "@Pieter_Example", name: "@pieter_example", off: true)
        var x = xItem(xPost("Insanely good"))
        x.gist = "Grok's take."
        SummaryScope.apply(e, to: &x)
        #expect(x.summaryOff && x.gist.isEmpty && x.gistTried)
        // The other kinds are untouched.
        var blog = SocialItem(id: 5, feedID: 2, creator: "Ada", title: "T", link: nil, published: now, text: "B", kind: .blog, gist: "G")
        SummaryScope.apply(e, to: &blog)
        #expect(!blog.summaryOff && blog.gist == "G")
        // A toggle turns it back on.
        let on = SummaryScope.toggles(x, exclusions: e).first { $0.id == "author" }
        #expect(on?.off == true && on?.title == "Turn on summaries for @pieter_example")
        #expect(on.map { $0.applied(to: e).isEmpty } == true)
    }

    @MainActor @Test func modelToggleSavesAndHidesAtOnce() async throws {
        var item = SocialItem(id: 7, feedID: 3, creator: "Jo", title: "A video", link: nil, published: now, text: "B", kind: .video, gist: "A gist.")
        item.feedURL = "https://video.example.org/feed"
        let m = SocialModel(items: [item], now: { now })
        var saved: SummaryExclusions?
        m.saveSummaryExclusions = { saved = $0 }
        let t = try #require(m.summaryToggles(item).first { $0.id == "type" })
        m.toggleSummaries(t)
        #expect(saved?.types == [.videos])
        #expect(m.items.first?.summaryOff == true && m.items.first?.gist == "")
        #expect(m.summaryToggles(m.items[0]).first?.title == "Turn on summaries for videos")
    }

    @Test func storeAppliesExclusionsOnLoadAndKeepsTheStoredGist() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let url = URL(string: "https://fernwood.example.org/feed")!
        let id = try feeds.add(url, kind: .blog, title: "Fernwood Notes", now: now)
        try feeds.record(ParsedFeed(title: "Fernwood Notes", link: nil, entries: [
            FeedEntry(guid: "a", title: "Tomatoes", link: "https://fernwood.example.org/a", author: "Ada Fernwood", published: now, text: "Body."),
        ]), feedID: id, now: now)
        let itemID = try #require(try feeds.items().first?.id)
        try feeds.setGist(itemID, gist: "Irregular watering.", model: "fake")

        var e = SummaryExclusions()
        e.set(source: url.absoluteString, name: "Fernwood Notes", off: true)
        try SummaryExclusionsStore.save(e, to: store)
        #expect(SummaryExclusionsStore.load(from: store) == e)
        let off = try #require(try feeds.items().first)
        #expect(off.summaryOff && off.gist.isEmpty && off.gistTried, "no gist shown or asked for")

        try SummaryExclusionsStore.save(SummaryExclusions(), to: store)
        let on = try #require(try feeds.items().first)
        #expect(!on.summaryOff && on.gist == "Irregular watering.", "turning it back on brings the stored gist back")
    }
}

/// Summaries switched off reach no automatic model pass (Fable's review, 9 December 2026); Ask about this item is not
/// one of them.
@MainActor @Suite struct SummaryOffReachesNoModelTests {
    func blog(off: Bool) -> SocialItem {
        var i = SocialItem(id: 7, feedID: 3, creator: "Ada Fernwood", title: "Tomatoes", link: nil, published: now.addingTimeInterval(-600),
                           text: "Body about watering tomatoes.", kind: .blog)
        i.feedURL = "https://fernwood.example.org/feed"
        i.sourceTitle = "Fernwood Notes"
        var e = SummaryExclusions()
        e.set(type: .articles, off: true)
        if off { SummaryScope.apply(e, to: &i) }
        return i
    }

    @Test func offItemsAreLeftOutOfEveryAutomaticPass() {
        let on = blog(off: false), off = blog(off: true)
        #expect(on.automaticAIAllowed && !off.automaticAIAllowed)
        var blocked = on
        blocked.aiBlocked = "Not summarised: this source's terms"
        #expect(!blocked.automaticAIAllowed)

        // Favourites summaries: the row still shows, but nothing of it goes to the model.
        #expect(BriefFavouriteCandidates.feeds([on]).first?.modelAllowed == true)
        let offRow = BriefFavouriteCandidates.feeds([off])
        #expect(offRow.count == 1 && offRow[0].modelAllowed == false)
        // For you relevance scores and the away pass.
        #expect(FeedRelevanceRun.candidates([on], favourites: FeedFavourites(), now: now).map(\.id) == [on.id])
        #expect(FeedRelevanceRun.candidates([off], favourites: FeedFavourites(), now: now).isEmpty)
        // Topics.
        #expect(FeedInsightsModel.digest([on, off]).map(\.id) == [on.id])
        // Ask across feeds.
        #expect(BriefAsk.feedsItems([on], now: now).count == 1)
        #expect(BriefAsk.feedsItems([off], now: now).isEmpty)
    }

    @Test func askAboutThisItemStillReadsAnOffItem() {
        let off = blog(off: true)
        let asked = BriefAsk.feedItem(off)
        #expect(asked.title == "Tomatoes" && asked.content.contains("watering"))
        #expect(asked.detail.isEmpty, "no stored gist rides along")
    }
}

@Suite struct OwnContentFeedTests {
    @Test func theReadersOwnPostsAreWrittenAsTheirs() {
        var mine = SocialItem(id: 1, feedID: 1, creator: "Rowan Vale", title: "Building a calm app", link: nil, published: now,
                              text: "Notes.", kind: .blog)
        mine.sourceTitle = "Rowan Vale's notes"
        let input = SocialGists.input(mine, text: mine.text, owner: "Rowan Vale")
        #expect(input.writer?.isOwner == true)
        #expect(SummaryPrompt.user(input, timeZone: TimeZone(identifier: "UTC")!).contains("Writer: the reader themselves (Rowan Vale)"))
        // Someone else's post, or no owner name: no claim.
        var other = mine
        other.creator = "Rowan Smith"; other.sourceTitle = "Smith Daily"
        #expect(SocialGists.input(other, text: "x", owner: "Rowan Vale").writer == nil)
        #expect(SocialGists.input(mine, text: "x", owner: nil).writer == nil)
        #expect(SummaryPrompt.system(.empty).contains("never by their name in the third person"))
    }

    @Test func aPostOnYourSiteIsYoursEvenWithoutYourName() {
        var post = SocialItem(id: 2, feedID: 1, creator: "admin", title: "Shipping 0.1.2", link: URL(string: "https://www.rowanvale.example/2026/ship"),
                              published: now, text: "Notes.", kind: .blog)
        post.sourceTitle = "Notes"
        let input = SocialGists.input(post, text: post.text, owner: "Rowan Vale", sites: ["rowanvale.example"])
        #expect(input.writer?.isOwner == true && input.writer?.name == "Rowan Vale")
        #expect(SocialGists.input(post, text: "x", owner: "Rowan Vale", sites: ["elsewhere.example"]).writer == nil)
        // The feed's address counts as well as the item's link; no owner name still says "the reader themselves".
        var viaFeed = post
        viaFeed.link = URL(string: "https://medium.example/@rv/ship"); viaFeed.feedURL = "https://blog.rowanvale.example/rss"
        let anonymous = SocialGists.input(viaFeed, text: "x", owner: nil, sites: ["rowanvale.example"])
        #expect(anonymous.writer?.isOwner == true && anonymous.writer?.promptLine == "the reader themselves")
    }

    @Test func aGistThatFailsTheOutputChecksIsDropped() {
        var mine = SocialItem(id: 3, feedID: 1, creator: "Rowan Vale", title: "Building a calm app", link: nil, published: now, text: "Notes.", kind: .blog)
        mine.sourceTitle = "Rowan Vale's notes"
        let own = SocialGists.input(mine, text: mine.text, owner: "Rowan Vale")
        func gist(_ s: String) -> CounterphaseModels.MailSummary { CounterphaseModels.MailSummary(summary: s) }
        #expect(SocialGists.accepted(gist("Rowan Vale built a calm app."), input: own, owner: "Rowan Vale") == "")
        #expect(SocialGists.accepted(gist("You built a calm app."), input: own, owner: "Rowan Vale") == "You built a calm app.")
        var other = mine
        other.creator = "Ana Ruiz"; other.sourceTitle = "Ruiz Weekly"
        let theirs = SocialGists.input(other, text: "x", owner: "Rowan Vale")
        #expect(SocialGists.accepted(gist("New notes from a writer you follow."), input: theirs, owner: "Rowan Vale") == "")
        #expect(SocialGists.accepted(gist("Ana Ruiz on calm apps."), input: theirs, owner: "Rowan Vale") == "Ana Ruiz on calm apps.")
    }
}

@Suite struct FeedTitleTests {
    @Test func anXHTMLOrInlineMarkedTitleIsKeptNotTheBody() throws {
        let atom = """
            <?xml version="1.0" encoding="utf-8"?>
            <feed xmlns="http://www.w3.org/2005/Atom"><title>Rowan's notes</title>
            <entry><id>a</id><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Why I built <em>a calm</em> reader</div></title>
              <link href="https://rowan.example.org/a"/><updated>2026-12-08T10:00:00Z</updated>
              <content type="html">&lt;p&gt;It started with too many tabs. Then it grew.&lt;/p&gt;</content></entry>
            <entry><id>b</id><title type="html">Tea &amp;amp; &lt;em&gt;biscuits&lt;/em&gt;</title>
              <link href="https://rowan.example.org/b"/><updated>2026-12-07T10:00:00Z</updated><content>Body b.</content></entry>
            <entry><id>c</id><link href="https://rowan.example.org/c"/><updated>2026-12-06T10:00:00Z</updated><content>A short note with no title.</content></entry>
            </feed>
            """
        let feed = try FeedParser.parse(Data(atom.utf8))
        #expect(feed.entries.map(\.title) == ["Why I built a calm reader", "Tea & biscuits", "A short note with no title."])
        #expect(feed.title == "Rowan's notes", "the feed's own title is untouched")
        let rss = """
            <rss version="2.0"><channel><title>Blog</title>
            <item><title><![CDATA[Shipping 0.1.2]]></title><guid>x</guid><description>First sentence of the body. More.</description></item>
            </channel></rss>
            """
        #expect(try FeedParser.parse(Data(rss.utf8)).entries.first?.title == "Shipping 0.1.2")
    }
}

@Suite struct WriterNameCopyTests {
    @Test func whyHereNamesTheWriter() {
        #expect(WhySignals.writerSignal("Jason Snell") == "you read Jason Snell")
        #expect(WhySignals.writerSignal("\"Jason Snell\" <jason@example.org>") == "you read Jason Snell")
        #expect(WhySignals.writerSignal("") == "a writer you read")
        #expect(WhySignals.writerSignal("news@example.org") == "a writer you read")
        // The prompts never teach a stand-in (PromptLintTests covers every prompt source).
        #expect(!OutputChecks.hasStandIn(FeedRelevancePrompt.system) && !OutputChecks.hasStandIn(ReadingTidyPrompt.system))
    }
}
