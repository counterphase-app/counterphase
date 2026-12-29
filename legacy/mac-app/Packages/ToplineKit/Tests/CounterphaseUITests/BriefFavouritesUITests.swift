// From your favourites on the Brief: grouping from Mail's and Feeds' items, no repeat of the urgent mail group, a
// one-item person opening directly, the inline cap and "Show more", cached and incremental calls, Telegram left out,
// the hidden empty state, From your feeds de-duplicated, Mark caught up with Z, and Ask more opening the reader's Ask
// panel. Also renders the section in light and dark from demo data when COUNTERPHASE_FAVOURITES_SNAPSHOTS names a
// folder (docs/proposals/brief-favourites-screens/). Every name, address and text is invented.

import AppKit
import Foundation
import SwiftUI
import Testing
import CounterphaseCore
@testable import CounterphaseUI

@MainActor
enum FavDemo {
    static var now: Date { MailFixtures.now }
    static func ago(_ hours: Double) -> Date { now.addingTimeInterval(-hours * 3600) }
    static func stamp(_ hours: Double) -> Timestamp { Timestamp(ago(hours).timeIntervalSince1970) }

    static let owen = FavouritePerson(id: 1, name: "Owen Aldridge", aliases: ["@owenaldridge"], address: "owen@example.com", note: "tech analyst")
    static let clara = FavouritePerson(id: 2, name: "Clara Whitfield", address: "clara@example.org", note: "my sister")
    static let hannah = FavouritePerson(id: 3, name: "Hannah Mercer", address: "hannah@example.net")
    static let priya = FavouritePerson(id: 4, name: "Priya Subramanian", aliases: ["Grid & Home"])
    static var people: [FavouritePerson] { [owen, clara, hannah, priya] }

    /// Hannah's mail is urgent (the Brief's To process takes it); Clara has one urgent and one other.
    static var mail: [MailItem] {
        [
            MailItem(id: 901, mid: "<fav-901@example.net>", from: "Hannah Mercer", addr: "hannah@example.net",
                     subject: "Q4 roadmap deck before Wednesday", ts: stamp(0.75), matters: true, why: "Waiting for your reply",
                     needs: .reply, summary: "Wants the Q4 slides by 16:00 tomorrow.", summarised: true, tier: .new),
            MailItem(id: 902, mid: "<fav-902@example.org>", from: "Clara Whitfield", addr: "clara@example.org",
                     subject: "Sunday lunch?", ts: stamp(2), matters: false,
                     needs: .reply, summary: "Asks if you can come for Sunday lunch at 13:00.", summarised: true,
                     tier: .held, lane: .worthReading),
        ]
    }

    static func feed(_ id: Int64, creator: String, source: String, _ title: String, hours: Double, kind: FeedURL.Kind = .newsletter,
                     gist: String = "", text: String = "") -> SocialItem {
        var i = SocialItem(id: id, feedID: id / 10, creator: creator, title: title, link: URL(string: "https://example.com/\(id)"),
                           published: ago(hours), text: text.isEmpty ? title + ". " + gist : text, kind: kind, gist: gist)
        i.sourceTitle = source
        return i
    }

    static var items: [SocialItem] {
        var x = feed(611, creator: "Owen Aldridge", source: "Favourite people on X", "Owen Aldridge on X", hours: 19, kind: .topic,
                     gist: "Says browser agents stall on login walls.")
        x.source = .grokResearch
        x.x = XFeedPayload(person: XPersonDigest(handle: "owenaldridge", name: "Owen A.", favouriteName: "Owen Aldridge",
                                                 summary: "Says browser agents stall on login walls.",
                                                 posts: [XPost(id: "1", url: URL(string: "https://x.com/owenaldridge/status/1")!, handle: "owenaldridge",
                                                               time: ago(19), text: "Browser agents keep stalling on login walls.")]))
        var telegram = feed(640, creator: "Nadia Okafor", source: "Rail Notes", "Night corridor slots", hours: 1, kind: .post,
                            gist: "Telegram channel post.")
        telegram.source = .telegramChannel
        telegram.aiBlocked = "Not summarised: Telegram's terms"
        var old = feed(650, creator: "Owen Aldridge", source: "The Quiet Stack", "Last week's issue", hours: 80, gist: "Old.")
        old.seen = false
        return [
            feed(610, creator: "Owen Aldridge", source: "The Quiet Stack", "Trust is the new latency", hours: 1,
                 gist: "Argues local-first apps win on trust."),
            x,
            feed(620, creator: "Grid & Home", source: "Grid & Home", "Why smart tariffs fail small flats", hours: 3, kind: .video,
                 gist: "Compares three winter bills."),
            feed(630, creator: "Tomás Vega", source: "Write-Ahead", "WAL beats queues for desktop apps", hours: 5, kind: .blog,
                 gist: "Argues SQLite WAL beats client-server queues."),
            feed(631, creator: "Nadia Okafor", source: "Freight Weekly", "Rail freight grew 6% in Q3", hours: 6,
                 gist: "Reports rail freight grew 6% in Q3."),
            feed(632, creator: "Ines Duarte", source: "Small Rooms", "Why galley kitchens work", hours: 9, kind: .blog,
                 gist: "Argues galley kitchens save steps."),
            telegram, old,
            feed(660, creator: "Field Notes", source: "Field Notes", "How bike counters estimate winter data", hours: 2, kind: .blog,
                 gist: "Loop sensors drop out in freezing rain."),
        ]
    }

    static let starred = ["tomás vega", "nadia okafor", "ines duarte"]

    nonisolated static let lines: [String: (String, [String])] = [
        "person:1": ("In his latest newsletter he argues local-first software wins on trust rather than speed; yesterday on X he added that browser agents stall on login walls.",
                     ["Argues people pick local-first apps because their data stays legible on disk, not because sync is faster.",
                      "Said browser agents stall on login walls and predicted desktop apps with local indexes will outlast them."]),
        "person:2": ("Asks if you can come for Sunday lunch at 13:00 and whether she should save a seat for Sam.", ["Asks about Sunday lunch at 13:00."]),
        "person:4": ("On Grid & Home she compares three winter tariffs to show why time-of-use pricing still penalises small flats.",
                     ["Compares three winter bills and what standing-charge reform would change for renters."]),
        "creator:tomas vega": ("Argues SQLite write-ahead logs beat client-server queues for single-user desktop apps.", ["Argues WAL wins."]),
        "creator:nadia okafor": ("Reports European rail freight grew 6% in Q3, driven by new night-corridor slots.", ["Reports 6% growth."]),
        "creator:ines duarte": ("Argues galley kitchens save steps because everything sits within one turn.", ["Argues galley kitchens save steps."]),
    ]

    /// A fake model: canned lines per person, counting calls.
    final class Model: @unchecked Sendable {
        let lock = NSLock()
        private(set) var asked: [String] = []
        func summary(_ g: FavouriteBriefGroup) -> FavouriteBriefSummary? {
            lock.lock(); asked.append(g.id); lock.unlock()
            guard let (overview, points) = FavDemo.lines[g.id] else { return FavouriteBriefSummary(overview: "Says something new.", fromModel: true) }
            var map: [String: String] = [:]
            for (n, i) in g.items.enumerated() where n < points.count { map[i.id] = points[n] }
            return FavouriteBriefSummary(overview: overview, points: map, fromModel: true)
        }
        var count: Int { lock.lock(); defer { lock.unlock() }; return asked.count }
    }

    /// A Brief with the demo mail and feeds, favourite people and a fake model (nil: no model).
    static func brief(model: Model?, items: [SocialItem] = FavDemo.items, people: [FavouritePerson] = FavDemo.people,
                      starred: [String] = FavDemo.starred, cache: Box? = nil) -> (BriefModel, SocialModel) {
        let inputs = BriefInputs(mail: MailFixtures.items + mail, reminders: BriefFixtures.reminders, calendar: .events(BriefFixtures.events))
        let b = BriefFixtures.model(inputs: inputs)
        let social = SocialModel(items: items, feeds: 6, now: { now })
        social.favourites = FeedFavourites(starred)
        let f = b.favourites
        f.debounce = .zero
        f.services.people = { people }
        if let model {
            f.services.route = { BriefFavouritesServices.Route(isLocal: false, label: "fake") { g in model.summary(g) } }
        }
        if let cache {
            f.services.loadCache = { cache.value }
            f.services.saveCache = { cache.value = $0; cache.saves += 1 }
        }
        b.feeds = social
        b.repickFeeds()
        return (b, social)
    }

    final class Box { var value = FavouriteBriefCache(); var saves = 0 }
}

@MainActor @Suite struct BriefFavouritesUITests {
    @Test func groupsAcrossSourcesWithoutRepeatingTheUrgentGroup() async {
        let model = FavDemo.Model()
        let (b, social) = FavDemo.brief(model: model)
        _ = social
        #expect(b.content.mail.contains { $0.id == 901 }, "Hannah's mail is in To process")
        #expect(b.favourites.shows && b.favourites.shown.isEmpty, "the first lines are being written")
        await b.favourites.settled()
        let ids = b.favourites.shown.map(\.group.id)
        #expect(!ids.contains("person:3"), "Hannah's only new item is already in To process")
        #expect(ids.first == "person:2", "a favourite's mail that asks comes first")
        let owen = try! #require(b.favourites.groups.first { $0.id == "person:1" })
        #expect(owen.items.map(\.id) == ["f:610", "f:611"], "newsletter and X as one person; last week's issue is too old")
        #expect(owen.sources == [.newsletter, .x])
        #expect(Set(ids) == ["person:1", "person:2", "person:4", "creator:tomas vega", "creator:nadia okafor", "creator:ines duarte"])
        // Telegram never qualifies, even from a starred creator.
        #expect(!b.favourites.groups.flatMap(\.items).contains { $0.id == "f:640" })
        // From your feeds leaves out what the section covers.
        let covered = b.favourites.coveredFeedIDs
        #expect(covered.contains(610) && covered.contains(620))
        #expect(!b.feedPicks.contains { covered.contains($0.item.id) })
    }

    @Test func onePersonWithOneItemOpensDirectly_andAskMoreOpensTheReadersAsk() async {
        let (b, social) = FavDemo.brief(model: FavDemo.Model())
        _ = social
        await b.favourites.settled()
        var went: [BriefNavigation] = []
        b.navigate = { went.append($0) }
        let clara = try! #require(b.favourites.groups.first { $0.id == "person:2" })
        #expect(clara.opensDirectly)
        b.openFavourite(clara.items[0])
        #expect(went.last == .mail(FavDemo.mail[1]))
        b.askFavourite(clara.items[0])
        #expect(went.last == .askMail(902))
        let priya = try! #require(b.favourites.groups.first { $0.id == "person:4" })
        b.openFavourite(priya.items[0])
        #expect(went.last == .feed(620))
        b.askFavourite(priya.items[0])
        #expect(went.last == .askFeed(620))
        let owen = try! #require(b.favourites.groups.first { $0.id == "person:1" })
        #expect(!owen.opensDirectly, "two items: a chevron, opened in place")
        b.favourites.toggle(owen.id)
        #expect(b.favourites.expanded == ["person:1"])
    }

    @Test func askMoreInTheShellOpensTheReaderWithAskFocused() {
        let shell = ShellModel.fixtures()
        let item = shell.social.items.first { $0.aiBlocked == nil }!
        shell.go(.askFeed(item.id))
        let key = KnowledgeSubject.feed(item).key
        #expect(shell.tab == .social)
        #expect(shell.itemAsk.isOpen(key) && shell.itemAsk.pendingFocus == key)
        let mail = MailFixtures.items[0]
        shell.go(.askMail(mail.id))
        #expect(shell.tab == .mail)
        let mailKey = KnowledgeSubject.mail(shell.mail.openItem ?? mail).key
        #expect(shell.itemAsk.isOpen(mailKey) && shell.itemAsk.pendingFocus == mailKey)
    }

    @Test func grokWithoutAIPermissionShowsItsDigestAndIsNeverSent() async {
        let items = FavDemo.items.map { i -> SocialItem in
            var i = i
            if i.source == .grokResearch { i.aiBlocked = "Not summarised: Grok's text" }
            return i
        }
        let model = FavDemo.Model()
        let (b, social) = FavDemo.brief(model: model, items: items)
        _ = social
        await b.favourites.settled()
        let owen = try! #require(b.favourites.groups.first { $0.id == "person:1" })
        #expect(owen.items.map(\.id) == ["f:610", "f:611"], "X stays in Owen's row")
        #expect(owen.items[1].modelAllowed == false && owen.items[0].modelAllowed)
        let xOnly = items.filter { $0.source == .grokResearch }
        let (b2, s2) = FavDemo.brief(model: model, items: xOnly, people: [FavDemo.owen], starred: [])
        _ = s2
        let before = model.count
        await b2.favourites.settled()
        #expect(model.count == before, "only Grok's text: no call")
        #expect(b2.favourites.shown.first?.summary.overview == "Says browser agents stall on login walls.")
    }

    @Test func capAndShowMore() async {
        let starred = (1...9).map { "Writer \($0)" }
        let items = (1...9).map { n in FavDemo.feed(Int64(700 + n), creator: "Writer \(n)", source: "Blog \(n)", "Post \(n)", hours: Double(n), kind: .blog, gist: "Gist \(n).") }
        let (b, social) = FavDemo.brief(model: nil, items: items, people: [], starred: starred.map { $0.lowercased() })
        _ = social
        #expect(b.favourites.shown.count == FavouriteBriefGrouping.maxPeople)
        #expect(FavouriteBriefGrouping.inlineCount(b.favourites.shown.count) == 4)
        #expect(b.favourites.gistsOnly, "no model: stored gists")
    }

    @Test func cachedAndIncremental() async {
        let model = FavDemo.Model()
        let cache = FavDemo.Box()
        var (b, social) = FavDemo.brief(model: model, cache: cache)
        await b.favourites.settled()
        #expect(model.count == 6, "one call per person")
        #expect(cache.value.entries.count == 6 && cache.saves == 6)
        b.repickFeeds()
        await b.favourites.settled()
        #expect(model.count == 6, "nothing changed: no call")

        // Priya posts a new video: only her call runs.
        var more = FavDemo.items
        more.append(FavDemo.feed(621, creator: "Grid & Home", source: "Grid & Home", "Heat pumps in flats", hours: 0.5, kind: .video, gist: "Shows a heat pump."))
        (b, social) = FavDemo.brief(model: model, items: more, cache: cache)
        await b.favourites.settled()
        #expect(model.count == 7 && model.asked.last == "person:4")
        // A new launch reads every line from the cache.
        let fresh = FavDemo.Model()
        let (again, s2) = FavDemo.brief(model: fresh, items: more, cache: cache)
        _ = (social, s2)
        #expect(again.favourites.shown.count == 6, "cached lines show at once")
        await again.favourites.settled()
        #expect(fresh.count == 0)
    }

    @Test func hiddenWhenEmpty() async {
        let (none, s1) = FavDemo.brief(model: FavDemo.Model(), people: [], starred: [])
        #expect(!none.favourites.shows, "no favourites: no section")
        let quiet = FavDemo.items.map { var i = $0; i.seen = true; return i }
        let (seen, s2) = FavDemo.brief(model: FavDemo.Model(), items: quiet, people: [FavDemo.owen, FavDemo.priya])
        #expect(!seen.favourites.shows, "nothing new: no section")
        let bare = FavDemo.items.map { var i = $0; i.gist = ""; i.x = nil; return i }
        let (noModel, s3) = FavDemo.brief(model: nil, items: bare, people: [FavDemo.priya], starred: [])
        #expect(!noModel.favourites.shows, "no model and no gists: left out rather than headlines")
        _ = (s1, s2, s3)
    }

    @Test func markCaughtUpAndUndo() async {
        let (b, social) = FavDemo.brief(model: FavDemo.Model())
        await b.favourites.settled()
        #expect(!b.favourites.shown.isEmpty)
        b.markFavouritesCaughtUp()
        #expect(b.favourites.shown.isEmpty && !b.favourites.shows)
        #expect(social.items.first { $0.id == 610 }?.seen == true, "feed items are marked seen")
        #expect(b.inputs.mail.first { $0.id == 902 }?.unread == true, "mail stays unread")
        b.undo()
        await b.favourites.settled()
        #expect(b.favourites.shown.contains { $0.group.id == "person:2" })
        #expect(social.items.first { $0.id == 610 }?.seen == false)
    }

    // MARK: Screens

    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.apDarkStyle, .black).environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_FAVOURITES_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(scheme == .light ? "light" : "dark").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func screens(_ scheme: ColorScheme) async throws {
        let (b, social) = FavDemo.brief(model: FavDemo.Model())
        await b.favourites.settled()
        let shell = ShellModel(tab: .brief, sideOpen: false,
                               mail: MailViewModel(items: MailFixtures.items + FavDemo.mail, actions: PreviewMailActions(), clock: MailFixtures.clock,
                                                   body: { MailFixtures.body($0) }),
                               brief: b, social: social)
        social.favourites = FeedFavourites(FavDemo.starred)
        b.feeds = social
        b.repickFeeds()
        await b.favourites.settled()
        try render("brief", scheme: scheme, size: CGSize(width: 1100, height: 2300), ShellView(model: shell))
        b.favourites.toggle("person:1")
        try render("brief-expanded", scheme: scheme, size: CGSize(width: 1100, height: 2300), ShellView(model: shell))
        b.favourites.toggle("person:1")
        b.favourites.showingMore = true
        try render("section-show-more", scheme: scheme, size: CGSize(width: 820, height: 760),
                   BriefFavouritesSection(model: b, now: FavDemo.now).padding(28).background(Color(nsColor: .clear)))
    }
}
