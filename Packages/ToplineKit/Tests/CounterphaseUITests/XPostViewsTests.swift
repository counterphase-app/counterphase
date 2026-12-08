// X via Grok cards (7 December 2026): a person's card and Posts mode's post card render in light and dark with a reply
// on its rail, a quote inset, a repost, described pictures, long names and no pictures loaded; "Show the post here"
// stays hidden in image rendering. Writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder. Invented people only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct XPostViewsTests {
    static let now = ISO8601DateFormatter().date(from: "2026-12-07T09:00:00Z")!

    func render(_ name: String, scheme: ColorScheme, width: CGFloat = 640, _ view: some View) throws {
        let content = view.padding(20).frame(width: width)
            .background(scheme == .dark ? Color(red: 0.02, green: 0.02, blue: 0.024) : Color.white)
            .counterphaseTheme().environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2) && image.height > 200)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("x-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    static func url(_ h: String, _ id: String) -> URL { URL(string: "https://x.com/\(h)/status/\(id)")! }

    static let reply = XPost(id: "102", url: url("ada_example", "102"), handle: "ada_example", time: now.addingTimeInterval(-2 * 3600), kind: .reply,
                             text: "Agreed: the 7:10 has been late every day this week, and the replacement bus does not stop at the station.",
                             context: XPostRef(handle: "dee_example", name: "Dee Example", url: url("dee_example", "90"),
                                               text: "Is the 7:10 ever on time? Asking for everyone on platform two, who has been standing in the rain since half past six."))
    static let quote = XPost(id: "103", url: url("ada_example", "103"), handle: "ada_example", time: now.addingTimeInterval(-3 * 3600), kind: .quote,
                             text: "Worth reading before the fares change in January.",
                             context: XPostRef(handle: "eve_example", name: "Eve", text: "A long thread on how rail fares are set, with the numbers."),
                             images: ["Chart of weekly journeys, up 12% on last year"])
    static let plain = XPost(id: "101", url: url("ada_example", "101"), handle: "ada_example", time: now.addingTimeInterval(-6 * 3600),
                             text: "The new timetable is out today.")
    static let repost = XPost(id: "104", url: url("frank_example", "104"), handle: "frank_example", name: "Frank", time: now.addingTimeInterval(-26 * 3600),
                              kind: .repost, text: "Station reopens on Monday after the works.", repostedBy: "ada_example")

    static let digest = XPersonDigest(handle: "ada_example", name: "Ada Example", favouriteName: "Ada Fernwood-Longname-Example",
                                      headline: "Trains and fares", summary: "Ada was annoyed by late trains this week and pointed people at a thread on fares.",
                                      keyPoints: ["The 7:10 is late every day", "Fares change in January", "The station reopens Monday"],
                                      posts: [reply, quote, plain, repost], quiet: ["bo_example", "cy_example"])

    @Test(arguments: [ColorScheme.light, .dark])
    func personCardRenders(scheme: ColorScheme) throws {
        try render("person", scheme: scheme, XPersonCard(digest: Self.digest, now: Self.now) { _ in })
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func postCardsRender(scheme: ColorScheme) throws {
        let cards = VStack(spacing: 10) {
            ForEach([Self.reply, Self.quote, Self.repost], id: \.id) { post in
                XPostCard(post: post, personName: "Ada Example", now: Self.now) { _ in }
            }
        }
        try render("posts", scheme: scheme, cards)
        // Narrow: names and the time stay on one line each, nothing overflows.
        try render("posts-narrow", scheme: scheme, width: 360, cards)
    }

    @Test func topicPostsUseTheSameCard() throws {
        var doc = GrokSummaryDocument(leadSummary: "Installers report longer waits.", posts: [
            GrokSummaryPost(handle: "@ada_example", gist: "Disagrees with the scheme's numbers.", url: Self.reply.url)])
        doc.attach([Self.reply])
        #expect(doc.posts.first?.x?.context?.handle == "dee_example")
        try render("topic", scheme: .dark, GrokSummaryBodyView(document: doc) { _ in })
    }

    @Test func theSummaryIsNotRepeatedUnderTheCallout() {
        let summary = Self.digest.summary
        #expect(XPersonCard.repeats(summary, shown: summary))
        #expect(XPersonCard.repeats(summary, shown: String(summary.prefix(30)) + "…"))
        #expect(!XPersonCard.repeats(summary, shown: ""))
        #expect(!XPersonCard.repeats(summary, shown: "Something else entirely."))
    }

    @Test func avatarsTakeEachPersonsOwnColour() {
        #expect(XAvatar.hue("Ada_Example") == XAvatar.hue("ada_example"), "the same person reads the same everywhere")
        #expect(FeedTheme.palette.contains(XAvatar.hue("bo_example")))
    }

    @Test func listRowsUseThePersonsAvatar() {
        var item = SocialItem(id: 1, feedID: 1, creator: "Ada", title: "T", link: nil, published: Self.now, text: "", kind: .blog)
        #expect(FeedItemRow.xPerson(item) == nil)
        item.x = XFeedPayload(person: Self.digest)
        #expect(FeedItemRow.xPerson(item) == "ada_example")
        item.x = XFeedPayload(post: Self.repost, personName: "Ada")
        #expect(FeedItemRow.xPerson(item) == "ada_example", "a repost shows the favourite who reposted it")
    }

    // MARK: Person card layout (8 December 2026)

    @Test func postsInAPersonsCardShowOnlyTimeTextAndContext() {
        // The card's header already shows the avatar, name, @handle and "3 posts · 2h".
        for post in [Self.reply, Self.quote, Self.plain] {
            let inCard = XPostLayout(post: post, byline: XPersonCard.postByline)
            #expect(!inCard.showsAvatar && !inCard.showsName && !inCard.showsGlyph, "\(post.id)")
        }
        #expect(XPostLayout(post: Self.reply, byline: false).parent == .rail)
        #expect(XPostLayout(post: Self.quote, byline: false).parent == .none, "a quote's post goes in the inset, not on the rail")
        // A repost is someone else's post: the card still names its author.
        #expect(XPostLayout(post: Self.repost, byline: false).showsName)
        // Every post, topics and Ask keep the full byline.
        let full = XPostLayout(post: Self.reply, byline: true)
        #expect(full.showsAvatar && full.showsName && full.showsGlyph)
    }

    @Test func aReplyWithoutItsParentShowsOneLine() {
        var noText = Self.reply
        noText.context = XPostRef(handle: "dee_example", url: Self.url("dee_example", "90"), text: "")
        #expect(XPostLayout(post: noText, byline: false).parent == .line(handle: "dee_example"))
        #expect(XPostLayout.replyLink(noText) == Self.url("dee_example", "90"), "the handle opens the parent post")
        var handleOnly = noText
        handleOnly.context = XPostRef(handle: "dee_example", text: "")
        #expect(XPostLayout.replyLink(handleOnly)?.absoluteString == "https://x.com/dee_example", "or the account, when its address is unknown")
        var bare = Self.reply
        bare.context = nil
        #expect(XPostLayout(post: bare, byline: true).parent == .line(handle: nil))
        #expect(XPostLayout.replyLink(bare) == nil)
        #expect(XPostLayout.replyLink(Self.quote) == nil, "only replies")
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func repliesWithoutParentsAndUncitedLinksRender(scheme: ColorScheme) throws {
        var handleOnly = Self.reply
        handleOnly.context = XPostRef(handle: "dee_example", text: "")
        var bare = Self.plain
        bare.kind = .reply
        var uncited = Self.reply
        uncited.id = "105"
        uncited.context?.uncited = true
        let digest = XPersonDigest(handle: "ada_example", name: "Ada Example", headline: "Trains", summary: "Trains.",
                                   posts: [handleOnly, bare, uncited])
        try render("replies", scheme: scheme, VStack(spacing: 16) {
            XPersonCard(digest: digest, now: Self.now) { _ in }
            XPostCard(post: handleOnly, personName: "Ada", now: Self.now) { _ in }
            XPostCard(post: bare, personName: "Ada", now: Self.now) { _ in }
        })
    }

    @Test func embedBlockLoadsOnlyOnClick() async throws {
        actor Calls { var urls: [URL] = []; func add(_ u: URL) { urls.append(u) } }
        let calls = Calls()
        let loader = XEmbedLoader { url in await calls.add(url); return XEmbed.Post(text: "Exact text.") }
        // Building the view (and rendering it) asks for nothing.
        _ = XEmbedBlock(post: Self.plain, state: .constant(.idle)) { _ in }.environment(\.xEmbedLoader, loader)
        #expect(await calls.urls.isEmpty)
        #expect(await loader.load(Self.plain.url)?.text == "Exact text.")
        #expect(await calls.urls == [Self.plain.url])
    }
}
