// Ask about this item, for feed items (8 December 2026, Marc's screenshot: on an X via Grok card the model said the item
// showed the person only as "the source collection", with posts quoted from someone else). The X item text names whose
// posts they are, marks replies, quotes and reposts with the other author, keeps each x.com link, survives rows written
// before the payload, and respects the Grok AI switch; every feed kind goes with a non-empty labelled text; the field
// clears after a question and rebuilds only on an outside change. Invented people and synthetic data only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineCore
@testable import CounterphaseUI

@MainActor @Suite struct ItemAskFeedTextTests {
    static let now = ISO8601DateFormatter().date(from: "2026-12-07T09:00:00Z")!
    static var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
    static func url(_ h: String, _ id: String) -> URL { URL(string: "https://x.com/\(h)/status/\(id)")! }

    static let reply = XPost(id: "102", url: url("ada_example", "102"), handle: "ada_example", time: now.addingTimeInterval(-2 * 3600), kind: .reply,
                             text: "Agreed: the 7:10 has been late every day this week.",
                             context: XPostRef(handle: "dee_example", name: "Dee Example", url: url("dee_example", "90"),
                                               text: "Is the 7:10 ever on time?"))
    static let quote = XPost(id: "103", url: url("ada_example", "103"), handle: "ada_example", time: now.addingTimeInterval(-3 * 3600), kind: .quote,
                             text: "Worth reading before the fares change.",
                             context: XPostRef(handle: "eve_example", name: "Eve", text: "A long thread on how rail fares are set."),
                             images: ["Chart of weekly journeys"])
    static let plain = XPost(id: "101", url: url("ada_example", "101"), handle: "ada_example", time: now.addingTimeInterval(-6 * 3600),
                             text: "The new timetable is out today.")
    static let repost = XPost(id: "104", url: url("frank_example", "104"), handle: "frank_example", name: "Frank", time: now.addingTimeInterval(-26 * 3600),
                              kind: .repost, text: "Station reopens on Monday.", repostedBy: "ada_example")
    static let digest = XPersonDigest(handle: "ada_example", name: "Ada X", favouriteName: "Ada Fernwood",
                                      headline: "Trains and fares", summary: "Ada was annoyed by late trains this week.",
                                      keyPoints: ["Late trains", "Fares change", "Station reopens"], posts: [reply, quote, plain, repost])

    static func labelled(_ facts: ItemAskFeedFacts, text: String = "", author: String = "") -> ItemAskSource {
        var s = ItemAskSource(text: text)
        ItemAskFeedText.apply(facts, to: &s, author: author, calendar: utc)
        return s
    }

    static let xFacts = ItemAskFeedFacts(kind: .topic, source: .grokResearch, feedTitle: "Favourite people on X",
                                         link: url("ada_example", "102"), x: XFeedPayload(person: digest), isGrokFavourites: true)

    // MARK: X via Grok

    @Test func aPersonsCardNamesWhosePostsTheyAreAndMarksRepliesAndQuotes() throws {
        let s = Self.labelled(Self.xFacts, text: "• Repost: @frank_example\nflat stored text", author: "Ada Fernwood")
        #expect(s.blocked == nil)
        #expect(s.text.hasPrefix("Posts by Ada Fernwood (@ada_example) on X, as reported by Grok (xAI)."))
        #expect(!s.text.contains("flat stored text"), "the payload replaces the card's flat text")
        #expect(s.from == "Ada Fernwood (@ada_example), on X")
        let lines = s.text.components(separatedBy: "\n")
        let replyLine = try #require(lines.first { $0.contains("/status/102") })
        #expect(replyLine == "- Mon 7 Dec 2026, 07:00 — Agreed: the 7:10 has been late every day this week. [reply to @dee_example: \"Is the 7:10 ever on time?\"] — https://x.com/ada_example/status/102")
        let quoteLine = try #require(lines.first { $0.contains("/status/103") })
        #expect(quoteLine.contains("[quoting @eve_example: \"A long thread on how rail fares are set.\"]") && quoteLine.contains("[pictures: Chart of weekly journeys]"))
        let repostLine = try #require(lines.first { $0.contains("/status/104") })
        #expect(repostLine.contains("reposted a post by Frank (@frank_example): Station reopens on Monday."))
        // The quoted and replied-to authors never read as the item's author.
        #expect(!s.text.contains("Posts by Dee") && !s.text.contains("Posts by Eve") && !s.text.contains("Posts by Frank"))
        #expect(s.text.contains("Grok's summary of these posts: Ada was annoyed"))
        #expect(s.textLabel == "Posts" && s.guidance.contains("never say the person wrote it") && s.guidance.contains("x.com link"))
        #expect(s.details.first == ItemAskField("Kind of item", "Posts on X, as reported by Grok (xAI)"))
    }

    @Test func aPostModeCardNamesItsAuthorAndARepostNamesBoth() {
        let post = Self.labelled(ItemAskFeedFacts(kind: .topic, source: .grokResearch, x: XFeedPayload(post: Self.quote, personName: "Ada Fernwood"),
                                                  isGrokFavourites: true))
        #expect(post.text.hasPrefix("A post by Ada Fernwood (@ada_example) on X, as reported by Grok (xAI)."))
        #expect(post.text.contains("[quoting @eve_example:") && post.from == "Ada Fernwood (@ada_example), on X")
        let repost = Self.labelled(ItemAskFeedFacts(kind: .topic, source: .grokResearch, x: XFeedPayload(post: Self.repost, personName: "Ada Fernwood"),
                                                    isGrokFavourites: true))
        #expect(repost.text.hasPrefix("A repost by Ada Fernwood (@ada_example) on X"))
        #expect(repost.text.contains("reposted a post by Frank (@frank_example): Station reopens on Monday."))
        #expect(repost.from == "Ada Fernwood (@ada_example), on X")
    }

    @Test func aRowWrittenBeforeThePayloadKeepsItsTextUnderTheSameHeading() {
        let stored = "Ada talked about trains.\n\nPosts\n• Repost: @frank_example, 6 Dec 07:00\nStation reopens.\n\n" + GrokFavouritesFeed.footer
        let s = Self.labelled(ItemAskFeedFacts(kind: .topic, source: .grokResearch, feedTitle: "Favourite people on X", isGrokFavourites: true),
                              text: stored, author: "Ada Fernwood")
        #expect(s.text.hasPrefix("Posts on X from Ada Fernwood, as reported by Grok (xAI)."))
        #expect(s.text.contains("may be someone other than Ada Fernwood"))
        #expect(s.text.contains("Station reopens.") && !s.text.contains(GrokFavouritesFeed.footer))
        #expect(s.guidance == ItemAskFeedText.xRule)
    }

    @Test func theGrokSwitchOffSendsNothingAndSaysSoInOneLine() async throws {
        var facts = Self.xFacts
        facts.aiBlocked = SourcePolicy.grokBlockedText
        let s = Self.labelled(facts, text: "anything")
        #expect(s.blocked == ItemAskCenter.grokBlockedText && s.text.isEmpty && s.details.isEmpty)
        #expect(!ItemAskCenter.grokBlockedText.contains("\n") && ItemAskCenter.grokBlockedText.contains("Settings → Feeds & Podcasts"))

        // Through the center: the turn fails with the line and the model is never asked.
        let center = ItemAskCenter()
        center.services.loadSource = { _ in s }
        center.services.ask = { _ in nil }
        let subject = KnowledgeSubject(key: "feed:1:2", kind: .feed, title: "Trains and fares", author: "Ada Fernwood", date: Self.now)
        center.ask(subject, text: "what is Ada saying here?")
        await center.settle(subject.key)
        #expect(center.conversation(subject.key)?.turns.last?.state == .failed(ItemAskCenter.grokBlockedText))
        #expect(center.lastRequest == nil, "no request was built, so nothing was sent")

        // The row's own flag (the list's subject) gives the same line.
        var flagged = subject
        flagged.aiBlocked = SourcePolicy.grokBlockedText
        center.clear(subject.key)
        center.ask(flagged, text: "again?")
        await center.settle(subject.key)
        #expect(center.conversation(subject.key)?.turns.last?.state == .failed(ItemAskCenter.grokBlockedText))
    }

    @Test func theRequestCarriesTheLabelsAndTheRuleOutsideTheFence() throws {
        let s = Self.labelled(Self.xFacts, author: "Ada Fernwood")
        let r = ItemAskRequest(kind: .item, title: "Trains and fares", source: s.from ?? "", date: Self.now, details: s.details, text: s.text,
                               question: "what is Ada saying here?", now: Self.now, textLabel: s.textLabel, guidance: s.guidance)
        let req = ItemAskEngine.request(r, isLocal: false, nonce: "0123456789abcdef")
        let system = try #require(req.system)
        let user = try #require(req.messages.first?.text)
        #expect(system.contains("never say the person wrote it"))
        #expect(!system.contains("Ada"), "names stay inside the fenced item")
        #expect(user.contains("From: Ada Fernwood (@ada_example), on X"))
        #expect(user.contains("Posts:\nPosts by Ada Fernwood (@ada_example) on X"))
        #expect(user.contains("Link: https://x.com/ada_example/status/102"))
        // The posts' links survive the answer check.
        let allowed = ItemAskOutput.allowed([s.text])
        #expect(ItemAskOutput.clean("“Agreed” https://x.com/ada_example/status/102", allowed: allowed).contains("https://x.com/ada_example/status/102"))
    }

    @Test func aResearchTopicNamesEachPostsAuthorOnce() {
        let stored = "Rail fares are rising.\n\nKey points\n• Fares up\n\nNotable posts\n• @ada_example, 7 Dec 07:00: gist https://x.com/ada_example/status/102\n\n" + GrokResearchItem.footer
        let s = Self.labelled(ItemAskFeedFacts(kind: .topic, source: .grokResearch, feedTitle: "Rail fares", x: XFeedPayload(posts: [Self.reply, Self.repost])),
                              text: stored, author: GrokResearchItem.author)
        #expect(s.text.hasPrefix("Grok research on “Rail fares”: a summary written by Grok (xAI)"))
        #expect(s.text.contains("Rail fares are rising.") && s.text.contains("• Fares up"))
        #expect(!s.text.contains("\nNotable posts\n"), "the plain list gives way to the labelled one")
        #expect(s.text.contains("by @ada_example: Agreed") || s.text.contains("by Ada"), "a topic's post names its author")
        #expect(s.text.contains("[reply to @dee_example:") && s.textLabel == "Grok's summary" && s.guidance == ItemAskFeedText.topicRule)
        #expect(s.details.first?.value.hasPrefix("Grok research topic") == true)
        // Without a payload the stored list stays.
        let legacy = Self.labelled(ItemAskFeedFacts(kind: .topic, source: .grokResearch, feedTitle: "Rail fares"), text: stored)
        #expect(legacy.text.contains("Notable posts\n• @ada_example") && legacy.text.contains("starts with its author's @handle"))
    }

    // MARK: Every feed kind

    @Test(arguments: [
        (FeedURL.Kind.blog, "https://blog.example.org/post", "Article", "Article text"),
        (.video, "https://www.youtube.com/watch?v=abcdefghijk", "YouTube video", "Video description, written by the channel (no transcript)"),
        (.post, "https://mastodon.example.org/@ada/1", "Mastodon post", "Post text"),
        (.post, "https://bsky.app/profile/ada.example.org/post/1", "Bluesky post", "Post text"),
        (.newsletter, "https://news.example.org/issue/3", "Newsletter", "Newsletter text"),
        (.podcast, "https://pod.example.org/ep/9", "Podcast episode", "Episode notes, written by the show (no transcript)"),
        (.hackernews, "https://news.ycombinator.com/item?id=1", "Hacker News story", "Text from Hacker News"),
        (.topic, "https://alerts.example.org/a/1", "Topic alert", "Alert text"),
    ])
    func everyKindGoesLabelled(kind: FeedURL.Kind, link: String, kindLabel: String, textLabel: String) {
        let s = Self.labelled(ItemAskFeedFacts(kind: kind, feedTitle: "Example Feed", link: URL(string: link)),
                              text: "Some synthetic text about trains.", author: "Ada Fernwood")
        #expect(s.text == "Some synthetic text about trains.")
        #expect(s.details.prefix(3) == [ItemAskField("Kind of item", kindLabel), ItemAskField("Feed", "Example Feed"), ItemAskField("Link", link)])
        #expect(s.textLabel == textLabel)
        if kind == .video || kind == .podcast { #expect(s.guidance.contains("not what is said")) }
        let r = ItemAskRequest(kind: .item, title: "A title", details: s.details, text: s.text, question: "Key points?", now: Self.now,
                               textLabel: s.textLabel, guidance: s.guidance)
        let user = ItemAskEngine.request(r, isLocal: true, nonce: "0123456789abcdef").messages.first?.text ?? ""
        #expect(user.contains("Kind of item: \(kindLabel)") && user.contains(textLabel + ":\nSome synthetic text"))
    }

    @Test func anArticleBuiltAroundAVideoSaysSoAndTelegramIsKeptOut() {
        let a = Self.labelled(ItemAskFeedFacts(kind: .blog, link: URL(string: "https://blog.example.org/v"), video: true), text: "Watch this.")
        #expect(a.details.first?.value == "Article with a video" && a.guidance == ItemAskFeedText.videoRule)
        let t = Self.labelled(ItemAskFeedFacts(kind: .post, source: .telegramChannel, aiBlocked: SourcePolicy.telegramBlockedText), text: "Hi")
        #expect(t.blocked == ItemAskCenter.telegramBlockedText && t.text.isEmpty)
    }

    // MARK: From the store (the runtime's path)

    @Test func theStoreGivesThePayloadAndTheSwitchAsItIsNow() throws {
        let store = try CounterphaseStore.inMemory()
        let feedID = try GrokFavouritesFeed.ensureRow(store, now: Self.now)
        try FeedStore(store.db).record(ParsedFeed(title: GrokFavourites.title, link: nil, entries: [
            FeedEntry(guid: "x:person:ada", title: "Trains and fares", link: Self.reply.url.absoluteString, author: "Ada Fernwood",
                      published: Self.now, text: "flat", payload: XFeedPayload(person: Self.digest).encoded()),
            FeedEntry(guid: "grok:favourites:0:old", title: "Old batch", link: nil, author: "Grok summary", published: Self.now, text: "Old."),
        ]), feedID: feedID, now: Self.now)
        let ids = try store.db.read { db in try Int64.fetchAll(db, sql: "SELECT id FROM feed_item WHERE feed_id = ? ORDER BY guid DESC", arguments: [feedID]) }
        #expect(ids.count == 2)

        let off = try #require(CounterphaseRuntime.itemAskFeedFacts((feedID, ids[0]), store: store))
        #expect(off.aiBlocked == SourcePolicy.grokBlockedText && off.x?.person?.handle == "ada_example" && off.isGrokFavourites)

        try SourcePolicy(grokAI: true).save(to: store)
        let on = try #require(CounterphaseRuntime.itemAskFeedFacts((feedID, ids[0]), store: store))
        #expect(on.aiBlocked == nil)
        #expect(Self.labelled(on, text: "flat", author: "Ada Fernwood").text.hasPrefix("Posts by Ada Fernwood (@ada_example)"))

        let old = try #require(CounterphaseRuntime.itemAskFeedFacts((feedID, ids[1]), store: store))
        #expect(old.x == nil && old.isGrokFavourites, "a row without a payload is still known by its feed")
        #expect(Self.labelled(old, text: "Old.", author: "Grok summary").text.contains("Old."))
        #expect(CounterphaseRuntime.itemAskFeedFacts((feedID, 9_999), store: store) == nil)
    }

    // MARK: The field

    @Test func typingNeverRebuildsTheFieldAndAnOutsideClearDoes() {
        var sync = AskFieldSync()
        for s in ["w", "wh", "what?"] {
            sync.fieldWrote(s)
            let rebuilt = sync.textChanged(to: s)
            #expect(!rebuilt)
        }
        #expect(sync.generation == 0)
        let cleared = sync.textChanged(to: "")
        #expect(cleared, "the question was sent and the field cleared from outside")
        let again = sync.textChanged(to: "")
        #expect(sync.generation == 1 && !again)
        sync.fieldWrote("next")
        let typed = sync.textChanged(to: "next")
        #expect(!typed && sync.generation == 1)
    }

    @Test func askingClearsTheDraftAndShowsTheQuestionAboveTheAnswer() async {
        let center = ItemAskCenter()
        center.services.loadSource = { _ in ItemAskSource(text: "Synthetic text.") }
        center.services.ask = { _ in nil }
        let subject = KnowledgeSubject(key: "feed:1:3", kind: .feed, title: "A title", date: Self.now)
        center.open(subject)
        center.drafts[subject.key] = "what does it say?"
        center.ask(subject)
        #expect(center.drafts[subject.key] == "")
        #expect(center.conversation(subject.key)?.turns.last?.label == "what does it say?")
        await center.settle(subject.key)
    }
}
