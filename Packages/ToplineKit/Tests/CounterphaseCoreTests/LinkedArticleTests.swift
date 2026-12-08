// Link-only feed items, the pure part (7 December 2026): when an item's own content is only a pointer to an article
// elsewhere, and what a model is given instead. Every name, address and story is invented.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct LinkedArticleTests {
    let hnrss = URL(string: "https://hnrss.org/frontpage")!

    func url(_ s: String) -> URL { URL(string: s)! }

    @Test func aHackerNewsFrontPageStubPointsAtItsArticle() throws {
        let text = "Article URL: https://quietmodels.example/local-is-enough Comments URL: https://news.ycombinator.com/item?id=4242 Points: 512 # Comments: 230"
        let p = try #require(LinkedArticle.pointer(text: text, link: url("https://quietmodels.example/local-is-enough"),
                                                   feedAddress: hnrss, articleKind: true))
        #expect(p.url.absoluteString == "https://quietmodels.example/local-is-enough")
        #expect(p.discussion?.absoluteString == "https://news.ycombinator.com/item?id=4242")
        #expect(p.hackerNewsID == 4242)
        #expect(p.host == "quietmodels.example")
        #expect(p.context == "Points: 512 # Comments: 230")
    }

    @Test func theArticleURLLineWinsWhenTheItemLinksToTheDiscussion() throws {
        // hnrss with ?link=comments: the item's link is the discussion.
        let text = "Article URL: https://slowweb.example/post Comments URL: https://news.ycombinator.com/item?id=77 Points: 90 # Comments: 12"
        let p = try #require(LinkedArticle.pointer(text: text, link: url("https://news.ycombinator.com/item?id=77"),
                                                   feedAddress: hnrss, articleKind: true))
        #expect(p.url.absoluteString == "https://slowweb.example/post")
        #expect(p.hackerNewsID == 77)
    }

    @Test func theBuiltInHackerNewsFeedsStubPointsToo() throws {
        let p = try #require(LinkedArticle.pointer(text: "312 points and 88 comments on Hacker News · posted by quietfox.",
                                                   link: url("https://www.lanternlabs.example/blog/fast-builds"), guid: "hn:991",
                                                   feedAddress: url("https://hacker-news.firebaseio.com/v0/topstories.json"),
                                                   feedSite: url("https://news.ycombinator.com/"), articleKind: true))
        #expect(p.host == "lanternlabs.example")
        #expect(p.hackerNewsID == 991)
        #expect(p.discussion?.absoluteString == "https://news.ycombinator.com/item?id=991")
    }

    @Test func anAskHNPostHasNoArticleElsewhere() {
        #expect(LinkedArticle.pointer(text: "Points: 40 # Comments: 18",
                                      link: url("https://news.ycombinator.com/item?id=55"), feedAddress: hnrss, articleKind: true) == nil)
    }

    @Test func lobstersAndRedditLinkPosts() throws {
        let lobsters = try #require(LinkedArticle.pointer(
            text: "Comments", html: #"<p><a href="https://lobste.rs/s/abc123/tidy_parsers">Comments</a></p>"#,
            link: url("https://parsers.example/tidy"), feedAddress: url("https://lobste.rs/rss"), articleKind: true))
        #expect(lobsters.host == "parsers.example")
        #expect(lobsters.discussion?.host() == "lobste.rs")

        // Reddit: the item links to the thread; the article is the "[link]" anchor.
        let html = #"""
            <table><tr><td> &#32; submitted by &#32; <a href="https://www.reddit.com/user/example_user"> /u/example_user </a> \
            <br/> <span><a href="https://gardennotes.example/compost-heat">[link]</a></span> &#32; \
            <span><a href="https://www.reddit.com/r/gardening/comments/x1/compost/">[comments]</a></span></td></tr></table>
            """#
        let reddit = try #require(LinkedArticle.pointer(
            text: "submitted by /u/example_user [link] [comments]", html: html,
            link: url("https://www.reddit.com/r/gardening/comments/x1/compost/"),
            feedAddress: url("https://www.reddit.com/r/gardening/.rss"), articleKind: true))
        #expect(reddit.url.absoluteString == "https://gardennotes.example/compost-heat")
        #expect(reddit.discussion?.absoluteString == "https://www.reddit.com/r/gardening/comments/x1/compost/")
    }

    @Test func aRedditTextPostIsNotAPointer() {
        let text = "submitted by /u/example_user [link] [comments]"
        let html = #"<a href="https://www.reddit.com/r/gardening/comments/x2/">[link]</a> <a href="https://www.reddit.com/r/gardening/comments/x2/">[comments]</a>"#
        #expect(LinkedArticle.pointer(text: text, html: html, link: url("https://www.reddit.com/r/gardening/comments/x2/"),
                                      feedAddress: url("https://www.reddit.com/r/gardening/.rss"), articleKind: true) == nil)
    }

    @Test func aShortLinkBlogEntryPointsButALongOneHasTextOfItsOwn() throws {
        let feed = url("https://linkblog.example/feed")
        let short = try #require(LinkedArticle.pointer(text: "Worth reading on calm software.", link: url("https://calmtools.example/essay"),
                                                       feedAddress: feed, articleKind: true))
        #expect(short.context == "Worth reading on calm software.")
        let long = String(repeating: "The essay argues that quiet tools win over time because people trust them. ", count: 6)
        #expect(LinkedArticle.pointer(text: long, link: url("https://calmtools.example/essay"), feedAddress: feed, articleKind: true) == nil)
        // A link blog whose item link is its own permalink: the one outbound address in the markup.
        let permalink = try #require(LinkedArticle.pointer(
            text: "Calm tools, again.", html: #"<p><a href="https://calmtools.example/essay">Calm tools</a>, again.</p>"#,
            link: url("https://linkblog.example/2026/12/calm"), feedAddress: feed, articleKind: true))
        #expect(permalink.url.absoluteString == "https://calmtools.example/essay")
    }

    @Test func anExcerptOnTheFeedsOwnSiteIsNotAPointer() {
        #expect(LinkedArticle.pointer(text: "Short teaser.", link: url("https://bench.example/meridian"),
                                      feedAddress: url("https://bench.example/rss"), articleKind: true) == nil)
        // A subdomain of the feed's site, or the site the feed declares, counts as its own.
        #expect(LinkedArticle.pointer(text: "Short teaser.", link: url("https://blog.bench.example/meridian"),
                                      feedAddress: url("https://feeds.bench.example/rss"), articleKind: true) == nil)
        #expect(LinkedArticle.pointer(text: "Short teaser.", link: url("https://bench.example/meridian"),
                                      feedAddress: url("https://feeds.hostedrss.example/bench"), feedSite: url("https://www.bench.example/"),
                                      articleKind: true) == nil)
        #expect(LinkedArticle.pointer(text: "Short teaser.", link: url("https://news.bench.co.uk/a"),
                                      feedAddress: url("https://bench.co.uk/rss"), articleKind: true) == nil)
    }

    @Test func videosPicturesFilesAndNonArticleKindsAreNotPointers() {
        for target in ["https://www.youtube.com/watch?v=abc", "https://x.com/someone/status/1", "https://i.redd.it/pic.jpg",
                       "https://papers.example/paper.pdf", "ftp://files.example/a"] {
            #expect(LinkedArticle.pointer(text: "Points: 3", link: url(target), feedAddress: hnrss, articleKind: true) == nil, "\(target)")
        }
        #expect(LinkedArticle.pointer(text: "Points: 3", link: url("https://quietmodels.example/a"), feedAddress: hnrss, articleKind: false) == nil)
    }

    @Test func aNewsAlertPointsAtThePublisher() throws {
        let p = try #require(LinkedArticle.pointer(text: "Harbour town opens a new ferry route  Coastal Gazette",
                                                   link: url("https://coastalgazette.example/ferry"),
                                                   feedAddress: url("https://news.google.com/rss/search?q=ferry"), articleKind: true))
        #expect(p.host == "coastalgazette.example")
    }

    @Test func composeGivesTheArticleOrSaysPlainlyOnlyTheLinkWasAvailable() throws {
        let p = LinkedArticle.Pointer(url: url("https://quietmodels.example/a"), context: "Points: 512 # Comments: 230")
        let with = LinkedArticle.compose(p, article: "# Local is enough\n\nSmall models now run well on a laptop.")
        #expect(with.contains("Listing: Points: 512 # Comments: 230"))
        #expect(with.contains("Linked article from quietmodels.example"))
        #expect(with.contains("Small models now run well on a laptop."))
        #expect(LinkedArticle.hasArticle(with))
        #expect(!with.contains("https://"))

        let without = LinkedArticle.compose(p, article: nil)
        #expect(without.contains(LinkedArticle.onlyLinkLine))
        #expect(!LinkedArticle.hasArticle(without))

        let long = LinkedArticle.compose(p, article: String(repeating: "a", count: LinkedArticle.maxArticleCharacters + 500))
        #expect(long.count < LinkedArticle.maxArticleCharacters + 200)

        #expect(LinkedArticle.listing(p) == "Listing: Points: 512 # Comments: 230\n\nA link to an article on quietmodels.example.")
    }

    @Test func focusMarkupEscapesTheArticle() {
        let html = LinkedArticle.html(fromText: "# Title <b>\n\nA & B <script>x</script>\n\n- one")
        #expect(html == "<h2>Title &lt;b&gt;</h2>\n<p>A &amp; B &lt;script&gt;x&lt;/script&gt;</p>\n<ul><li>one</li></ul>")
    }
}
