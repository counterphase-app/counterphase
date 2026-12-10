// 0.1.2 Feeds, Mail & Brief UX: the X filter, source marks on feed cards, hiding Trending, Calm / Balanced / Show more
// in Feeds and the Brief, and organising Feeds and Mail by topic or by author/sender. Synthetic items; each test uses
// its own UserDefaults suite; no window, model or network.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func suite() throws -> UserDefaults {
    try #require(UserDefaults(suiteName: "feeds-mail-brief-ux-\(UUID().uuidString)"))
}

private func item(_ id: Int64, _ kind: FeedURL.Kind = .blog, source: String = "Northwind Notes", by creator: String? = nil,
                  host: String? = nil, hours: Double = 2, seen: Bool = true) -> SocialItem {
    let h = host ?? source.lowercased().replacingOccurrences(of: " ", with: "") + ".example.org"
    var i = SocialItem(id: id, feedID: id, creator: creator ?? source, title: "Story \(id)", link: URL(string: "https://\(h)/\(id)"),
                       published: now.addingTimeInterval(-hours * 3600), text: "Text", kind: kind, seen: seen)
    i.sourceTitle = source
    return i
}

@MainActor @Suite struct FeedsXFilterAndMarksTests {
    @Test func xPostsGetTheirOwnFilter() throws {
        let x = item(1, .post, source: "X", by: "Rowan Vale", host: "x.com")
        let mastodon = item(2, .post, source: "Harbour Social", host: "harbour.example.social")
        let blog = item(3)
        #expect(FeedCategory.isX(x) && !FeedCategory.isX(mastodon) && !FeedCategory.isX(blog))
        #expect(FeedCategory.of(x) == .social, "X is a filter, never an item's own category")
        #expect(FeedCategory.x.contains(x) && !FeedCategory.x.contains(mastodon))
        #expect(!FeedCategory.kinds.contains(.x), "Settings cannot hide X separately")

        let m = SocialModel(items: [x, mastodon, blog], feeds: 3, now: { now })
        m.listStore = try suite()
        #expect(m.categoryChoices == [.all, .news, .social, .x])
        m.category = .x
        #expect(m.categorised(m.items).map(\.id) == [1])
        m.category = .social
        #expect(Set(m.categorised(m.items).map(\.id)) == [1, 2])
        // No X posts: no X chip.
        let plain = SocialModel(items: [mastodon, blog], feeds: 2, now: { now })
        #expect(!plain.categoryChoices.contains(.x))
    }

    @Test func hidingSocialHidesXToo() throws {
        let d = try suite()
        FeedCategorySettings.setHidden([.social, .x], d)
        #expect(FeedCategorySettings.hidden(d) == [.social])
        let m = SocialModel(items: [item(1, .post, host: "x.com"), item(2), item(3, .video)], feeds: 3, now: { now })
        m.listStore = d
        #expect(!m.categoryChoices.contains(.x))
    }

    @Test func cardsAreMarkedBySourceKind() {
        #expect(FeedSourceMark.of(item(1, .post, host: "twitter.com")) == .x)
        var video = item(2, .video, host: "www.youtube.com")
        #expect(FeedSourceMark.of(video) == .youtube)
        video.videoID = "abc123"
        #expect(FeedSourceMark.of(video) == .youtube)
        #expect(FeedSourceMark.of(item(3, .video, host: "vimeo.example.org")) == nil)
        #expect(FeedSourceMark.of(item(4, .blog)) == .rss)
        #expect(FeedSourceMark.of(item(5, .newsletter)) == .rss)
        #expect(FeedSourceMark.of(item(6, .hackernews)) == .rss)
        var telegram = item(7, .blog)
        telegram.source = .telegramChannel
        #expect(FeedSourceMark.of(telegram) == nil)
        var episode = item(8, .podcast)
        episode.episode = EpisodeMedia(audio: "https://example.org/8.mp3")
        #expect(FeedSourceMark.of(episode) == nil)
        #expect(FeedSourceMark.isYouTube("youtu.be") && FeedSourceMark.isYouTube("m.youtube.com") && !FeedSourceMark.isYouTube("notyoutube.com"))
    }

    @Test func hidingTrendingTurnsItOffAndClearsItsTopic() throws {
        let d = try suite()
        let m = SocialModel(items: [item(1), item(2)], feeds: 2, now: { now })
        m.insights.filter = .topic(id: "t", title: "Harbours", ids: [1])
        #expect(FeedTrendingSettings.isShown(d))
        FeedTrendingBar.hide(m.insights, defaults: d)
        #expect(!FeedTrendingSettings.isShown(d))
        #expect(m.insights.filter == .all)
    }
}

@MainActor @Suite struct FeedsOrganizationTests {
    private func labels(_ rows: [FeedRow]) -> [String] { rows.compactMap { $0.group?.label } }

    @Test func byTopicGroupsByLabelTrendingThenModelTopicWithOtherLast() {
        var a = item(1, hours: 1); a.label = "Climate"
        var b = item(2, hours: 3); b.relevanceTopic = "Design"
        let c = item(3, hours: 2)                                       // no topic: Other
        var d = item(4, hours: 4); d.label = "climate"                  // same group as a
        let e = item(5, hours: 5)                                       // trending topic from insights
        var options = FeedListOptions(topics: [5: "Ports"])
        options.organization = .byTopic
        let rows = FeedRanking.build([a, b, c, d, e], favourites: FeedFavourites([]), now: now, options: options)
        #expect(labels(rows) == ["Climate", "Design", "Ports", "Other"])
        // Groups start open, newest first inside.
        let climate = rows.first { $0.group?.label == "Climate" }?.group
        #expect(climate?.open == true && climate?.ids == [1, 4])
        #expect(rows.compactMap { $0.item?.id } == [1, 4, 2, 5, 3])
    }

    @Test func byAuthorUsesPostAuthorsAndSourcesAndKeepsHeldBackFolded() {
        let x1 = item(1, .post, source: "X", by: "Rowan Vale", host: "x.com", hours: 1)
        let x2 = item(2, .post, source: "X", by: "Ana Lopes", host: "x.com", hours: 2)
        let blog = item(3, source: "Harbour Weekly", by: "Sam Reed", hours: 3)
        var ad = item(4, source: "Shop Talk", hours: 1); ad.commercial = true
        var options = FeedListOptions()
        options.organization = .byAuthor
        let rows = FeedRanking.build([x1, x2, blog, ad], favourites: FeedFavourites([]), now: now, options: options)
        #expect(labels(rows) == ["Rowan Vale", "Ana Lopes", "Harbour Weekly"])
        #expect(rows.last?.section == .held)
        #expect(!rows.contains { $0.item?.id == 4 }, "Held back stays folded")
    }

    @Test func organisedGroupsCloseAndReopenAndModeIsRemembered() throws {
        let d = try suite()
        var a = item(1, hours: 1); a.label = "Climate"
        let m = SocialModel(items: [a, item(2, hours: 2)], feeds: 2, now: { now })
        m.listStore = d
        m.organization = .byTopic
        #expect(FeedOrganizationMode.load(forKey: FeedOrganizationMode.feedsKey, defaults: d) == .byTopic)
        let key = try #require(m.rows.first?.group?.key)
        #expect(m.rows.contains { $0.item?.id == 1 })
        m.quiet = true                       // Quiet does not hide organised groups' items
        m.toggle(key)
        #expect(m.rows.first?.group?.open == false && !m.rows.contains { $0.item?.id == 1 })
        m.toggle(key)
        #expect(m.rows.first?.group?.open == true)
        // Keyboard: ↓ steps from the group line to its first item.
        m.selectedID = m.rows.first?.id
        _ = m.handle(.down)
        #expect(m.selectedID == "i:1")
        // E archives it there too; the group closes up.
        _ = m.handle(.char("e"))
        #expect(!m.rows.contains { $0.item?.id == 1 })
        // Another window or Settings changed it: the list follows.
        FeedOrganizationMode.save(.importantRecent, forKey: FeedOrganizationMode.feedsKey, defaults: d)
        m.reloadListModes()
        #expect(m.organization == .importantRecent)
        #expect(!m.rows.contains { $0.group?.key.hasPrefix(FeedRanking.organizedPrefix) == true })
    }

    @Test func calmnessSetsHowManyForYouShows() throws {
        let picks = (1...8).map { n -> SocialItem in
            var i = item(Int64(n), source: "Source \(n)", hours: Double(n), seen: false)
            i.relevance = 3
            return i
        }
        func shown(_ c: FeedCalmness) -> Int {
            var options = FeedListOptions()
            options.tierCap = c.feedTierCap
            return FeedRanking.build(picks, favourites: FeedFavourites([]), now: now, options: options).filter { $0.item != nil }.count
        }
        #expect(shown(.calm) == 3 && shown(.balanced) == 5 && shown(.showMore) == 8)

        let d = try suite()
        let m = SocialModel(items: picks, feeds: 8, now: { now })
        m.listStore = d
        m.calmness = .calm
        #expect(m.rows.filter { $0.item != nil }.count == 3)
        #expect(FeedCalmness.load(forKey: FeedCalmness.feedsKey, defaults: d) == .calm)
        FeedCalmness.save(.showMore, forKey: FeedCalmness.feedsKey, defaults: d)
        m.reloadListModes()
        #expect(m.calmness == .showMore && m.rows.filter { $0.item != nil }.count == 8)
    }
}

@MainActor @Suite struct MailOrganizationTests {
    private func mail(_ id: Int64, from: String, ts: Timestamp, category: MailCategory = .other, kind: ItemKind = .people,
                      todo: Bool = false, later: Timestamp? = nil) -> MailItem {
        MailItem(id: id, from: from, addr: "\(from.lowercased())@example.test", subject: "Subject \(id)", ts: ts,
                 category: category, kind: kind, later: later, tier: .recent, todo: todo)
    }

    private var items: [MailItem] {
        [mail(1, from: "Ana", ts: 500), mail(2, from: "Ben", ts: 400, category: .newsletter, kind: .content),
         mail(3, from: "Ana", ts: 300), mail(4, from: "Shop", ts: 600, category: .receipt, kind: .shopping),
         mail(5, from: "Alerts", ts: 200, kind: .notification), mail(6, from: "Cam", ts: 100, todo: true),
         mail(7, from: "Dee", ts: 700, later: 9_999)]
    }

    @Test func bySenderGroupsNewestFirstBetweenStillToDoAndLater() {
        let rows = MailFeed.organized(items: items, mode: .byAuthor, expanded: [])
        #expect(rows.compactMap { $0.group?.label } == ["Still to do", "Shop", "Ana", "Ben", "Alerts", "Later"])
        let ana = rows.first { $0.group?.label == "Ana" }?.group
        #expect(ana?.open == true && ana?.items.map(\.id) == [1, 3])
        // Row ids stay unique, so selection and archive find each mail.
        #expect(Set(rows.map(\.id)).count == rows.count)
    }

    @Test func byTopicUsesKindOfMailWithOtherLast() {
        #expect(MailFeed.topic(mail(1, from: "Ana", ts: 1)) == "People")
        #expect(MailFeed.topic(mail(2, from: "Ben", ts: 1, category: .newsletter, kind: .content)) == "Newsletters")
        #expect(MailFeed.topic(mail(5, from: "Alerts", ts: 1, kind: .notification)) == nil)
        let rows = MailFeed.organized(items: items, mode: .byTopic, expanded: [])
        #expect(rows.compactMap { $0.group?.label } == ["Still to do", "Receipts", "People", "Newsletters", "Other", "Later"])
        // Important & recent is the usual build.
        #expect(MailFeed.organized(items: items, mode: .importantRecent, expanded: []) == MailFeed.build(items: items, expanded: []))
    }

    @Test func modelSwitchesOrganisationAndKeepsKeysWorking() throws {
        let d = try suite()
        let vm = MailViewModel(items: items, actions: PreviewMailActions())
        vm.modeDefaults = d
        #expect(vm.organization == .importantRecent)
        vm.setOrganization(.byAuthor)
        #expect(MailOrganizationMode.load(forKey: MailOrganizationMode.mailKey, defaults: d) == .byAuthor)
        let shop = try #require(vm.rows.first { $0.group?.label == "Shop" }?.group)
        #expect(shop.open)
        vm.toggleGroup(shop.cat)
        #expect(vm.rows.first { $0.group?.label == "Shop" }?.group?.open == false)
        vm.toggleGroup(shop.cat, open: true)
        #expect(vm.rows.first { $0.group?.label == "Shop" }?.group?.open == true)
        // ↓ walks group lines and mail alike.
        vm.select("g:" + shop.cat)
        vm.move(1)
        #expect(vm.rows.first { $0.id == vm.selectedID }?.item?.id == 4)
        vm.setCalmness(.calm)
        #expect(vm.calmness == .calm && FeedCalmness.load(forKey: FeedCalmness.mailKey, defaults: d) == .calm)
        vm.setOrganization(.importantRecent)
        #expect(vm.rows.contains { $0.id == "h:new" })
    }
}

@MainActor @Suite struct BriefCalmnessTests {
    @Test func briefCalmnessScalesItsCapsAndFollowsSettings() throws {
        let d = try suite()
        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { now })
        brief.modeDefaults = d
        #expect(brief.calmness == .balanced && brief.effectiveCaps == brief.caps)
        brief.setCalmness(.showMore)
        #expect(brief.effectiveCaps["mail"] == brief.caps["mail"]! * 2)
        FeedCalmness.save(.calm, forKey: FeedCalmness.briefKey, defaults: d)
        brief.reloadCalmness()
        #expect(brief.calmness == .calm && brief.effectiveCaps["feeds"] == brief.caps["feeds"]! - 1)
    }
}
