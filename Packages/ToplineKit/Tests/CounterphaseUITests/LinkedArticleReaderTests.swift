// Link-only feed items read through to their article, and link-blog posts kept apart from the article they link to
// (7 December 2026). A fake page fetcher stands in for the network; every feed, page and name is invented.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseUI

/// Pages by address; an address not listed fails. Counts requests.
private actor FakePages: ArticlePageFetching {
    var pages: [String: String]
    var requested: [String] = []
    init(_ pages: [String: String]) { self.pages = pages }
    func set(_ url: String, _ html: String) { pages[url] = html }
    nonisolated func page(_ url: URL) async throws -> String { try await serve(url) }
    private func serve(_ url: URL) throws -> String {
        requested.append(url.absoluteString)
        guard let html = pages[url.absoluteString] else { throw ArticlePageError.status(403) }
        return html
    }
}

/// Records every request; answers with nothing useful (the tests read the request, not the answer).
private actor RequestLog { var requests: [ModelRequest] = []; func add(_ r: ModelRequest) { requests.append(r) } }

private struct CapturingModel: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let log = RequestLog()
    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        await log.add(request)
        return ModelResponse(text: "{}", stopReason: .endTurn, usage: TokenUsage(inputTokens: 10, outputTokens: 2), model: "fake")
    }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

private enum Fixture {
    static let now = Date(timeIntervalSince1970: 1_796_119_200)
    static let articleURL = "https://quietmodels.example/local-is-enough"
    static let articleSentence = "Small open models now run comfortably on an ordinary laptop for everyday writing."
    static let articleHTML = """
        <html><head><title>Local is enough</title></head><body><nav>Home · About</nav>
        <article><h1>Local is enough</h1>
        <p>\(articleSentence)</p>
        <p>\(String(repeating: "The author measured several tasks over a month and kept notes on speed and quality. ", count: 8))</p>
        </article></body></html>
        """
    static let stub = "Article URL: \(articleURL) Comments URL: https://news.ycombinator.com/item?id=4242 Points: 512 # Comments: 230"

    /// A store with a Hacker News Front Page feed (hnrss.org) and one link-only item, id 1, plus `more` similar ones.
    static func store(more: Int = 0) throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        let t = Int64(now.timeIntervalSince1970) - 3600
        try store.db.write { db in
            try db.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (1, 'https://hnrss.org/frontpage', 'Hacker News Front Page', 'blog', ?)",
                           arguments: [t])
            try db.execute(sql: """
                INSERT INTO feed_item(id, feed_id, guid, title, link, published, text, fetched)
                VALUES (1, 1, 'https://news.ycombinator.com/item?id=4242', 'Local models are good enough now', ?, ?, ?, ?)
                """, arguments: [articleURL, t, stub, t])
            for n in 0..<more {
                let id = 10 + n
                try db.execute(sql: """
                    INSERT INTO feed_item(id, feed_id, guid, title, link, published, text, fetched)
                    VALUES (?, 1, ?, ?, ?, ?, ?, ?)
                    """, arguments: [id, "g\(id)", "Story \(id)", "https://site\(id).example/post", t,
                                     "Article URL: https://site\(id).example/post Points: 50 # Comments: 3", t])
            }
            // A Telegram channel kept from AI (the default), with a link-only shaped message.
            try db.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (2, 'https://t.me/s/examplechannel', 'Example channel', 'blog', ?)",
                           arguments: [t])
            try db.execute(sql: """
                INSERT INTO feed_item(id, feed_id, guid, title, link, published, text, fetched)
                VALUES (2, 2, 'tg2', 'A link', 'https://elsewhere.example/a', ?, 'Article URL: https://elsewhere.example/a', ?)
                """, arguments: [t, t])
        }
        return store
    }
}

@Suite struct LinkedArticleReaderTests {
    // MARK: The reader's cache

    @Test func aPageIsFetchedOnceThenComesFromTheCache() async throws {
        let pages = FakePages([Fixture.articleURL: Fixture.articleHTML])
        let reader = LinkedArticleReader(fetcher: pages)
        let url = try #require(URL(string: Fixture.articleURL))
        let first = try #require(await reader.article(url))
        #expect(first.contains(Fixture.articleSentence))
        #expect(!first.contains("Home · About") || first.contains(Fixture.articleSentence))
        let again = await reader.article(url)
        #expect(again == first)
        #expect(await reader.fetches == 1)
        #expect(await reader.cached(url) == first)
    }

    @Test func aFailureIsRememberedForAnHourThenTriedAgain() async throws {
        let pages = FakePages([:])
        let clock = Clock()
        let reader = LinkedArticleReader(fetcher: pages, now: { clock.now })
        let url = try #require(URL(string: Fixture.articleURL))
        #expect(await reader.article(url) == nil)
        #expect(await reader.article(url) == nil)
        #expect(await reader.fetches == 1)
        #expect(await reader.isSettled(url))
        clock.now = clock.now.addingTimeInterval(LinkedArticleReader.failureRetry + 1)
        await pages.set(Fixture.articleURL, Fixture.articleHTML)
        #expect(await reader.article(url)?.contains(Fixture.articleSentence) == true)
        #expect(await reader.fetches == 2)
    }

    @Test func thePageFetcherRefusesRedirectsToThisMacOrTheLAN() throws {
        let fetcher = URLSessionArticlePageFetcher()
        let guardian = try #require(fetcher.session.delegate as? URLSessionConnectionHTTP.RedirectGuard)
        #expect(guardian.policy == .publicHosts)
        let from = URL(string: "https://news.example.com/story")
        #expect(!guardian.policy.allows(from: from, to: URL(string: "http://127.0.0.1/admin")))
        #expect(!guardian.policy.allows(from: from, to: URL(string: "https://192.168.1.1/")))
        #expect(guardian.policy.allows(from: from, to: URL(string: "https://example.org/story")))
    }

    @Test func onlyMailingListHeadersMarkANewsletter() {
        let list = Data("From: a@example.com\r\nList-Id: <daily.example.com>\r\nSubject: Hi\r\n\r\nBody".utf8)
        let unsubscribe = Data("From: a@example.com\nlist-unsubscribe: <https://example.com/u>\n\nBody".utf8)
        let personal = Data("From: a@example.com\r\nSubject: Hi\r\n\r\nList-Id: not a header\r\n".utf8)
        #expect(StoreKnowledgeServices.isMailingList(raw: list))
        #expect(StoreKnowledgeServices.isMailingList(raw: unsubscribe))
        #expect(!StoreKnowledgeServices.isMailingList(raw: personal))
    }

    @Test func aPaywallsFewLinesAreNotAnArticle() {
        let wall = "<html><body><p>Subscribe to keep reading.</p><p>Already a member? Sign in.</p></body></html>"
        #expect(LinkedArticleReader.extract(html: wall) == nil)
        #expect(LinkedArticleReader.extract(html: Fixture.articleHTML)?.contains(Fixture.articleSentence) == true)
    }

    // MARK: What AI paths read

    @Test func aLinkOnlyItemReadsTheArticleWithItsListing() async throws {
        let store = try Fixture.store()
        let reader = LinkedArticleReader(fetcher: FakePages([Fixture.articleURL: Fixture.articleHTML]))
        let linked = try #require(await LinkedFeedItems.text(itemID: 1, store: store, reader: reader))
        #expect(linked.hasArticle)
        #expect(linked.text.contains(Fixture.articleSentence))
        #expect(linked.text.contains("Listing: Points: 512 # Comments: 230"))
        #expect(!linked.text.contains("Article URL:"))
        #expect(linked.pointer.hackerNewsID == 4242)
    }

    @Test func whenThePageCannotBeReadItSaysOnlyTheLinkWasAvailable() async throws {
        let store = try Fixture.store()
        let reader = LinkedArticleReader(fetcher: FakePages([:]))
        let linked = try #require(await LinkedFeedItems.text(itemID: 1, store: store, reader: reader))
        #expect(!linked.hasArticle)
        #expect(linked.text.contains(LinkedArticle.onlyLinkLine))
        #expect(linked.text.contains("Points: 512"))
    }

    @Test func aSourceKeptFromAIIsNeverFetched() async throws {
        let store = try Fixture.store()
        let pages = FakePages(["https://elsewhere.example/a": Fixture.articleHTML])
        let reader = LinkedArticleReader(fetcher: pages)
        #expect(await LinkedFeedItems.text(itemID: 2, store: store, reader: reader) == nil)
        let loader = AskContentLoader(store: store, articles: reader)
        let loaded = await loader.loadFeedItems([2])
        #expect(loaded[2] == nil)
        #expect(await pages.requested.isEmpty)
    }

    @Test func askReadsTheArticleWithinItsPageBudget() async throws {
        let store = try Fixture.store(more: 5)
        var pages: [String: String] = [Fixture.articleURL: Fixture.articleHTML]
        for n in 0..<5 { pages["https://site\(10 + n).example/post"] = Fixture.articleHTML }
        let fake = FakePages(pages)
        let reader = LinkedArticleReader(fetcher: fake)
        let loader = AskContentLoader(store: store, articles: reader)
        let ids: [Int64] = [1, 10, 11, 12, 13, 14]
        let texts = await loader.loadFeedItems(ids)
        #expect(texts[1]?.contains(Fixture.articleSentence) == true)
        #expect(await fake.requested.count == AskContentLoader.maxArticleFetches)
        // Past the budget: the listing and where it links, never the raw stub or "could not be read".
        let last = try #require(texts[14])
        #expect(last.contains("A link to an article on site14.example."))
        #expect(!last.contains("Article URL:"))
        // A second question: the pages read are free, so the rest are read now.
        _ = await loader.loadFeedItems(ids)
        #expect(await fake.requested.count == ids.count)
    }

    @Test func theGistReadsTheArticleInsideTheUntrustedFence() async throws {
        let store = try Fixture.store()
        let reader = LinkedArticleReader(fetcher: FakePages([Fixture.articleURL: Fixture.articleHTML]))
        let provider = CapturingModel()
        let model = try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: provider, consent: nil)
        let item = try #require(try FeedStore(store.db).items(now: Fixture.now).first { $0.id == 1 })
        #expect(item.linked?.url.absoluteString == Fixture.articleURL)
        _ = await SocialGists.write(store: store, model: model, context: ReaderContext(), now: Fixture.now, items: [item], reader: reader)
        let requests = await provider.log.requests
        let user = try #require(requests.first?.messages.first?.text)
        #expect(user.contains(Fixture.articleSentence))
        #expect(!user.contains("Comments URL:"))
        // The article sits inside the per-request fence, after its opening marker and before its closing one.
        let open = try #require(user.range(of: "<<<UNTRUSTED"))
        let close = try #require(user.range(of: "<<<END UNTRUSTED"))
        let at = try #require(user.range(of: Fixture.articleSentence))
        #expect(open.upperBound <= at.lowerBound && at.upperBound <= close.lowerBound)
    }

    @Test func theFitLineReadsTheArticleNotTheStub() async throws {
        let store = try Fixture.store()
        let reader = LinkedArticleReader(fetcher: FakePages([Fixture.articleURL: Fixture.articleHTML]))
        let provider = CapturingModel()
        let model = try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: provider, consent: nil)
        let item = try #require(try FeedStore(store.db).items(now: Fixture.now).first { $0.id == 1 })
        #expect(!item.relevanceInput.summary.contains("Article URL:"))
        _ = await FeedRelevanceRun.score([item], store: store, model: model, profile: FeedRelevanceProfile(), now: { Fixture.now }, reader: reader)
        let user = try #require(await provider.log.requests.first?.messages.first?.text)
        #expect(user.contains("Small open models now run comfortably"))
        #expect(!user.contains("Comments URL:"))
    }

    @MainActor @Test func summariseReadsTheArticleAndNeverShowsAStubSummary() async throws {
        let store = try Fixture.store()
        let pages = FakePages([Fixture.articleURL: Fixture.articleHTML])
        let services = StoreKnowledgeServices(store: store, config: ConfigCenter(store: store), timeZone: .gmt, now: { Fixture.now }) { nil }
        services.articles = LinkedArticleReader(fetcher: pages)
        // A summary of the stub, made before this fix, under the plain version.
        try DeepSummaryStore(store.db).save(DeepSummary(executive: "The supplied text contains only its listing details."),
                                            item: "feed:1:1", model: "fake", ms: 1, now: 1)
        #expect(services.cachedSummary("feed:1:1") == nil)
        let subject = KnowledgeSubject(key: "feed:1:1", kind: .feed, title: "Local models are good enough now", date: Fixture.now)
        let input = try #require(await services.input(for: subject))
        #expect(input.text.contains(Fixture.articleSentence))
        #expect(input.variant == "linked")
        #expect(input.note == nil)
        #expect(DeepSummaryPrompt.version(guidance: nil, variant: input.variant) == DeepSummaryPrompt.version + "+linked")
        // Hand-over and Save get the article too.
        #expect(await services.body(for: subject)?.contains(Fixture.articleSentence) == true)

        // The page unreadable: the listing, with the plain line for the panel.
        services.articles = LinkedArticleReader(fetcher: FakePages([:]))
        let fallback = try #require(await services.input(for: subject))
        #expect(fallback.variant == "link-only")
        #expect(fallback.note == LinkedArticle.onlyLinkLine)
    }

    @MainActor @Test func askAboutThisItemLabelsTheArticle() throws {
        let store = try Fixture.store()
        let facts = try #require(CounterphaseRuntime.itemAskFeedFacts((feed: 1, item: 1), store: store))
        #expect(facts.linked?.host == "quietmodels.example")
        var source = ItemAskSource(text: "…")
        ItemAskFeedText.apply(facts, to: &source, author: "")
        #expect(source.textLabel == "The listing, then the linked article from quietmodels.example")
        #expect(source.guidance.contains("You don't have the discussion's comments"))
        #expect(source.details.contains { $0.label == "Discussion" && $0.value == "https://news.ycombinator.com/item?id=4242" })
    }
}

private final class Clock: @unchecked Sendable {
    var now = Fixture.now
}

// MARK: - Link-blog posts

@Suite struct LinkBlogPostTests {
    static let atom = """
        <?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <title>Fireside Links</title>
          <link rel="alternate" type="text/html" href="https://firesidelinks.example/" />
          <id>https://firesidelinks.example/feeds/main</id>
          <entry>
            <title>Drawing Better Charts</title>
            <link rel="alternate" type="text/html" href="https://chartsmith.example/2026/12/better-charts" />
            <link rel="related" type="text/html" href="https://firesidelinks.example/linked/2026/12/07/better-charts" />
            <id>tag:firesidelinks.example,2026:/linked//6.41</id>
            <published>2026-12-07T09:00:00Z</published>
            <author><name>Ada Example</name></author>
            <content type="html">&lt;p&gt;Pat Chartsmith on why most charts in the press bury the one number that matters, and \
        what to draw instead. I have argued for years that defaults decide more than taste does; this is the clearest case \
        for that I have read, with worked examples from transit data and household budgets that anyone can follow.&lt;/p&gt;\
        &lt;p&gt;&lt;a href="https://firesidelinks.example/linked/2026/12/07/better-charts"&gt;★&lt;/a&gt;&lt;/p&gt;</content>
          </entry>
          <entry>
            <title>A Post of My Own</title>
            <link rel="alternate" type="text/html" href="https://firesidelinks.example/2026/12/my-own" />
            <id>tag:firesidelinks.example,2026:/my-own</id>
            <published>2026-12-06T09:00:00Z</published>
            <content type="html">&lt;p&gt;Words.&lt;/p&gt;</content>
          </entry>
        </feed>
        """

    static let rss = """
        <?xml version="1.0"?>
        <rss version="2.0"><channel>
          <title>Margin Notes</title><link>https://marginnotes.example/</link>
          <item>
            <title>Quiet Software</title>
            <link>https://calmtools.example/essay</link>
            <guid isPermaLink="true">https://marginnotes.example/2026/12/quiet-software</guid>
            <description>Worth your time.</description>
          </item>
          <item>
            <title>Star only</title>
            <link>https://elsewhere.example/piece</link>
            <guid isPermaLink="false">mn-42</guid>
            <description>&lt;p&gt;Short and sweet. &lt;a href="https://marginnotes.example/2026/12/star"&gt;★&lt;/a&gt;&lt;/p&gt;</description>
          </item>
          <item>
            <title>Not a permalink</title>
            <link>https://elsewhere.example/other</link>
            <guid isPermaLink="false">https://marginnotes.example/2026/12/ignored</guid>
            <description>Hm.</description>
          </item>
        </channel></rss>
        """

    @Test func atomKeepsTheArticleAsTheLinkAndThePostAsItsPermalink() throws {
        let feed = try FeedParser.parse(Data(Self.atom.utf8))
        let post = try #require(feed.entries.first)
        #expect(post.link == "https://chartsmith.example/2026/12/better-charts")
        #expect(post.permalink == "https://firesidelinks.example/linked/2026/12/07/better-charts")
        #expect(feed.entries[1].permalink == nil)     // its own post: one page
    }

    @Test func rssUsesThePermalinkGuidOrTheStarAnchor() throws {
        let feed = try FeedParser.parse(Data(Self.rss.utf8))
        #expect(feed.entries[0].link == "https://calmtools.example/essay")
        #expect(feed.entries[0].permalink == "https://marginnotes.example/2026/12/quiet-software")
        #expect(feed.entries[1].permalink == "https://marginnotes.example/2026/12/star")
        #expect(feed.entries[2].permalink == nil)     // isPermaLink="false" and no anchor
    }

    @Test func jsonFeedLinkPostsKeepBoth() throws {
        let json = """
            {"version":"https://jsonfeed.org/version/1.1","title":"Fireside Links","home_page_url":"https://firesidelinks.example/",
             "items":[{"id":"1","title":"Charts","url":"https://firesidelinks.example/linked/charts",
                       "external_url":"https://chartsmith.example/charts","content_text":"Good."}]}
            """
        let e = try #require(try FeedParser.parse(Data(json.utf8)).entries.first)
        #expect(e.link == "https://chartsmith.example/charts")
        #expect(e.permalink == "https://firesidelinks.example/linked/charts")
    }

    @Test func storedPostsKeepBothLinksAndTheirCommentaryApart() async throws {
        let store = try CounterphaseStore.inMemory()
        let t = Int64(Fixture.now.timeIntervalSince1970)
        try await store.db.write { db in
            try db.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (5, 'https://firesidelinks.example/feeds/main', 'Fireside Links', 'blog', ?)",
                           arguments: [t])
        }
        let feeds = FeedStore(store.db)
        try feeds.record(try FeedParser.parse(Data(Self.atom.utf8)), feedID: 5, now: Fixture.now)
        let items = try feeds.items(now: Fixture.now)
        let post = try #require(items.first { $0.title == "Drawing Better Charts" })
        #expect(post.postLink?.absoluteString == "https://firesidelinks.example/linked/2026/12/07/better-charts")
        #expect(post.siteHost == "chartsmith.example")
        let pointer = try #require(post.linked)
        #expect(pointer.commentary?.contains("defaults decide more than taste") == true)
        #expect(pointer.commentator == "Ada Example")
        // Real commentary: Open in browser leads with the post; Full article still reads the linked page.
        #expect(FeedReading.browserTarget(post) == .post)
        #expect(FeedReading.postLabel(post) == "Fireside Links post")
        #expect(FeedReading.articleLabel(post) == "Linked article (chartsmith.example)")
        #expect(FeedReading.offersFullArticle(post))
        #expect(FeedReading.webURL(post)?.host() == "chartsmith.example")
        #expect(try #require(items.first { $0.title == "A Post of My Own" }).postLink == nil)

        // AI paths get both, labelled apart.
        let pages = FakePages(["https://chartsmith.example/2026/12/better-charts": Fixture.articleHTML])
        let linked = try #require(await LinkedFeedItems.text(itemID: post.id, store: store, reader: LinkedArticleReader(fetcher: pages)))
        let text = linked.text
        let commentary = try #require(text.range(of: "Commentary by Ada Example, the post itself on firesidelinks.example:"))
        let article = try #require(text.range(of: "The article it links to, by someone else on chartsmith.example, read from its page:"))
        #expect(commentary.upperBound <= article.lowerBound)
        #expect(text.contains("defaults decide more than taste"))
        #expect(text.contains(Fixture.articleSentence))

        let facts = try #require(await MainActor.run { CounterphaseRuntime.itemAskFeedFacts((feed: 5, item: post.id), store: store) })
        var source = ItemAskSource(text: "…")
        ItemAskFeedText.apply(facts, to: &source, author: "Ada Example")
        #expect(source.textLabel == "The post (Ada Example's commentary), then the article it links to from chartsmith.example")
    }

    @Test func anHNRSSItemKeepsItsThreadAndStaysLinkOnly() async throws {
        let rss = """
            <?xml version="1.0"?><rss version="2.0"><channel><title>Hacker News: Front Page</title>
            <link>https://news.ycombinator.com/</link>
            <item><title>Local models are good enough now</title>
              <description><![CDATA[<p>Article URL: <a href="\(Fixture.articleURL)">\(Fixture.articleURL)</a></p>
              <p>Comments URL: <a href="https://news.ycombinator.com/item?id=4242">https://news.ycombinator.com/item?id=4242</a></p>
              <p>Points: 512</p><p># Comments: 230</p>]]></description>
              <link>\(Fixture.articleURL)</link>
              <comments>https://news.ycombinator.com/item?id=4242</comments>
              <guid isPermaLink="false">https://news.ycombinator.com/item?id=4242</guid>
            </item></channel></rss>
            """
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try db.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (1, 'https://hnrss.org/frontpage', 'Hacker News Front Page', 'blog', 0)")
        }
        let feeds = FeedStore(store.db)
        try feeds.record(try FeedParser.parse(Data(rss.utf8)), feedID: 1, now: Fixture.now)
        let item = try #require(try feeds.items(now: Fixture.now).first)
        let pointer = try #require(item.linked)
        #expect(pointer.isLinkOnly)
        #expect(pointer.hackerNewsID == 4242)
        #expect(pointer.url.absoluteString == Fixture.articleURL)
        #expect(FeedReading.browserTarget(item) == .article)
        #expect(FeedReading.postLabel(item) == "Discussion (news.ycombinator.com)")
        let linked = try #require(await LinkedFeedItems.text(itemID: item.id, store: store,
                                                             reader: LinkedArticleReader(fetcher: FakePages([Fixture.articleURL: Fixture.articleHTML]))))
        #expect(linked.text.contains(Fixture.articleSentence))
        #expect(linked.text.contains("Points: 512 # Comments: 230"))
    }

    @Test func aLinkOnlyPostOpensTheArticleFirst() throws {
        var item = SocialItem(id: 1, feedID: 1, creator: "Margin Notes", title: "Quiet Software", link: URL(string: "https://calmtools.example/essay"),
                              published: Fixture.now, text: "Worth your time.", kind: .blog)
        item.postLink = URL(string: "https://marginnotes.example/2026/12/quiet-software")
        item.linked = LinkedArticle.pointer(text: item.text, link: item.link, feedAddress: URL(string: "https://marginnotes.example/feed"),
                                            postLink: item.postLink, articleKind: true)
        #expect(item.linked?.isLinkOnly == true)
        #expect(FeedReading.browserTarget(item) == .article)
    }
}
