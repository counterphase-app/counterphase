// Feeds like Mail (3 December 2026): tiers, stars, archive with Undo, search, source icons, theming, the two panes,
// pictures from the feed, the event shortcut and the article view's rules. Synthetic feeds only; no network.

import Testing
import Foundation
import AppKit
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, feed: Int64 = 1, source: String = "Northwind Notes", by creator: String? = nil, hours: Double = 2,
                  title: String? = nil, seen: Bool = false, text: String = "", gist: String = "") -> SocialItem {
    var i = SocialItem(id: id, feedID: feed, creator: creator ?? source, title: title ?? "Story \(id)",
                       link: URL(string: "https://\(source.lowercased().replacingOccurrences(of: " ", with: "")).example.org/\(id)"),
                       published: now.addingTimeInterval(-hours * 3600), text: text, kind: .blog, seen: seen, gist: gist)
    i.sourceTitle = source
    return i
}

/// Items drawn in the list or standing behind a closed group row (groups are closed by default since the calmer list).
@MainActor private func listed(_ m: SocialModel) -> [Int64] {
    m.rows.flatMap { r -> [Int64] in
        if let i = r.item { return [i.id] }
        if let g = r.group, !g.open { return g.ids }
        return []
    }
}

@MainActor @Suite struct FeedsLikeMailTests {
    // MARK: Tiers

    @Test func tiersRunFavouritesThenForYouThenEarlierThenMoreThenHeld() {
        let fav = item(1, source: "Harbour Weekly", hours: 1)
        var lifted = item(2, source: "Quiet Press", hours: 3)
        lifted.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 31)
        let oldFav = item(3, source: "Harbour Weekly", hours: 70)
        var interest = item(4, source: "Garden Post", hours: 5)
        interest.interest = "gardening"
        let plain = item(5, source: "Daily Gadget", hours: 1)
        var ad = item(6, source: "Shop Talk", hours: 1)
        ad.commercial = true
        let favs = FeedFavourites(["Harbour Weekly"])
        let rows = FeedRanking.build([plain, ad, oldFav, interest, lifted, fav], favourites: favs, now: now, expanded: [])
        let order = rows.compactMap { r -> String? in
            switch r.kind {
            case .section(let s, _): "h:" + s.rawValue
            case .item(let i, _): "\(i.id)"
            case .group(let g): "g:" + g.ids.map(String.init).joined(separator: ",")
            default: nil
            }
        }
        // Earlier picks and everything else are group rows below the two tiers (a calmer list, 3 December 2026).
        #expect(order == ["h:favourites", "1", "h:forYou", "2", "4", "h:more", "g:5,3", "h:held"])
        #expect(FeedRanking.section(oldFav, favourites: favs, now: now) == .earlier)
        #expect(rows.first { $0.item?.id == 2 }?.context?.reason == "Mentions Rowan Vale")
        #expect(rows.first { $0.item?.id == 4 }?.context?.reason == "Touches on gardening")
        #expect(rows.first { $0.item?.id == 1 }?.context?.reason == nil, "the header says Favourites")
        #expect(rows.first { $0.id == "h:held" }?.fold?.folded == true && !rows.contains { $0.item?.id == 6 }, "Held back is folded")
    }

    @Test func aLiftThatOnlyNamesTheRowsOwnSourceIsNotShown() {
        var own = item(1, source: "Fernwood Points")
        own.lift = FeedLift(text: "By Fernwood Points", name: "fernwood points", score: 30)
        #expect(FeedRanking.listReason(own, section: .favourites, favourites: FeedFavourites(["Fernwood Points"])) == nil)
        #expect(FeedRanking.reason(own, favourites: FeedFavourites()) == nil)
        var other = item(2, source: "Fernwood Points")
        other.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 30)
        #expect(FeedRanking.listReason(other, section: .more, favourites: FeedFavourites()) == "Mentions Rowan Vale")
    }

    @Test func moreIsGroupedByTopicOrSourceNewestFirstWithSinglesTogether() {
        var a1 = item(10, source: "Tech Desk", hours: 5), a2 = item(11, source: "Tech Desk", hours: 1)
        a1.label = "Technology"; a2.label = "Technology"
        let b1 = item(12, source: "River Diary", hours: 9), b2 = item(13, source: "River Diary", hours: 8)
        let lone = item(14, source: "Odd One", hours: 2)
        let rows = FeedRanking.build([a1, a2, b1, b2, lone], favourites: FeedFavourites(), now: now,
                                     options: FeedListOptions(grouping: .topic, expanded: ["topic:technology", "topic:*other"]))
        let groups = rows.compactMap { $0.group?.key }
        #expect(groups == ["topic:technology", "topic:*other"])
        let ids = rows.compactMap(\.item?.id)
        #expect(ids == [11, 10, 14, 13, 12], "newest first within each group")
        let bySource = FeedRanking.build([a1, a2, b1, b2, lone], favourites: FeedFavourites(), now: now, expanded: [])
        #expect(bySource.compactMap { $0.group?.key } == ["source:tech desk", "source:river diary", "source:*other"])
    }

    @Test func aGroupIsOneRowUntilOpened() {
        let list = (1...6).map { item(Int64($0), source: "Tech Desk", hours: Double($0)) }
        let closed = FeedRanking.build(list, favourites: FeedFavourites(), now: now, expanded: [])
        #expect(closed.compactMap(\.item).isEmpty && closed.contains { $0.id == "g:source:tech desk" })
        let open = FeedRanking.build(list, favourites: FeedFavourites(), now: now, expanded: ["source:tech desk"])
        #expect(open.compactMap(\.item).count == 6)
    }

    @Test func readingKeepsTheItemsPlaceUntilTheNextRefresh() async {
        let m = SocialModel(items: [item(1, source: "Harbour Weekly"), item(2, source: "Other")], feeds: 2, now: { now })
        m.favourites = FeedFavourites(["Harbour Weekly"])
        m.openURL = { _ in }
        let before = m.rows.map(\.id)
        m.read(m.items[0])
        #expect(m.rows.map(\.id) == before, "the list does not move under the reader")
        #expect(m.rows.first { $0.item?.id == 1 }?.item?.seen == true, "but the row shows it as read")
        m.load = { [items = m.items] in (items, 2) }
        await m.refresh()
        #expect(FeedRanking.section(m.items[0], favourites: m.favourites, now: now) == .earlier && !m.rows.contains { $0.item?.id == 1 },
                "after a refresh it moves down, into its group")
    }

    // MARK: Stars

    @Test func starringMovesAnItemBetweenTiers() {
        let m = SocialModel(items: [item(1, source: "Harbour Weekly", by: "Ana Lopes", hours: 1), item(2, source: "Other", hours: 80)],
                            feeds: 2, now: { now })
        var saved: [(String, Bool)] = []
        m.setFavourite = { match, _, on in saved.append((match, on)) }
        let sec = { (id: Int64) in FeedRanking.section(m.items.first { $0.id == id }!, favourites: m.favourites, now: now) }
        #expect(sec(1) == .more && !m.rows.contains { $0.item?.id == 1 })
        m.toggleFavourite(.author, of: m.items[0])
        #expect(m.rows.first { $0.item?.id == 1 }?.context?.section == .favourites)
        #expect(m.rows.first { $0.item?.id == 1 }?.context?.reason == "Favourite writer")
        m.toggleFavourite(.source, of: m.items[1])
        #expect(sec(2) == .earlier, "an older favourite sits one rank below")
        m.toggleFavourite(.author, of: m.items[0])
        #expect(sec(1) == .more && !m.rows.contains { $0.item?.id == 1 })
        #expect(saved.map(\.0) == ["Ana Lopes", "Other", "Ana Lopes"] && saved.map(\.1) == [true, true, false])
    }

    @Test func starsLandInTheSharedFavouritesStore() {
        var f = Favourites(creators: [Creator(match: "ben@stratechery.example", name: "Ben Thompson", source: "derived", on: true)])
        f = FeedFavouriteEdits.apply(f, match: "Harbour Weekly", name: "Harbour Weekly", on: true)
        #expect(f.creators.last == Creator(match: "Harbour Weekly", name: "Harbour Weekly", source: "manual", on: true))
        f = FeedFavouriteEdits.apply(f, match: "Harbour Weekly", name: "Harbour Weekly", on: false)
        #expect(!f.creators.contains { $0.match == "Harbour Weekly" }, "a manual star is removed")
        f = FeedFavouriteEdits.apply(f, match: "Ben Thompson", name: "Ben Thompson", on: false)
        #expect(f.creators.first?.on == false, "one Counterphase noticed is switched off, so it does not come back")
        f = FeedFavouriteEdits.apply(f, match: "ben thompson", name: "Ben Thompson", on: true)
        #expect(f.creators.count == 1 && f.creators[0].on == true)
    }

    // MARK: Archive

    @Test func archiveOneItemSelectsTheNextAndUndoBringsItBack() {
        let m = SocialModel(items: [item(1, hours: 1), item(2, hours: 2), item(3, hours: 3)], feeds: 1, now: { now })
        m.expanded = ["source:northwind notes"]
        var calls: [([Int64], Bool)] = []
        m.archive = { calls.append(($0, $1)) }
        m.select("i:2")
        m.archive(m.items[1])
        #expect(!m.items.contains { $0.id == 2 } && m.selectedID == "i:3" && m.openID == 3)
        #expect(m.bulkNotice?.canUndo == true)
        m.undoArchive()
        #expect(m.items.contains { $0.id == 2 } && m.selectedID == "i:2")
        #expect(calls.map(\.0) == [[2], [2]] && calls.map(\.1) == [true, false])
    }

    @Test func sectionArchiveAsksFirstThenUndoes() {
        var a = item(1, source: "Harbour Weekly", hours: 1), b = item(2, source: "Harbour Weekly", hours: 2)
        a.lift = nil; b.lift = nil
        let other = item(3, source: "Other", hours: 1)
        let m = SocialModel(items: [a, b, other], feeds: 2, now: { now })
        m.favourites = FeedFavourites(["Harbour Weekly"])
        var archived: [Int64] = []
        m.archive = { ids, on in if on { archived += ids } else { archived.removeAll { ids.contains($0) } } }
        m.beginArchiveAll("h:favourites")
        #expect(m.bulkConfirm?.ids == [1, 2] && m.bulkConfirm?.question == "Archive 2 items in Favourites?")
        #expect(m.items.count == 3, "nothing leaves before the confirmation")
        m.confirmArchiveAll()
        #expect(m.items.map(\.id) == [3] && Set(archived) == [1, 2])
        #expect(!m.rows.contains { $0.id == "h:favourites" })
        #expect(m.bulkNotice?.text == "Archived 2 items in Favourites")
        m.undoArchive()
        #expect(Set(m.items.map(\.id)) == [1, 2, 3] && archived.isEmpty && m.rows.contains { $0.id == "h:favourites" })
    }

    @Test func archivedItemsLeaveTheStoreReadAndComeBack() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://northwind.example.org/feed")!, kind: .blog, title: "Northwind Notes", now: now)
        try feeds.record(ParsedFeed(title: "Northwind Notes", link: "https://www.northwind.example.org/", entries: [
            FeedEntry(guid: "a", title: "First", link: "https://northwind.example.org/a", author: nil, published: now, text: "One.",
                      image: "https://cdn.example.org/a.jpg"),
            FeedEntry(guid: "b", title: "Second", link: "https://northwind.example.org/b", author: nil, published: now, text: "Two."),
        ]), feedID: id, now: now)
        var items = try feeds.items()
        #expect(items.count == 2)
        let first = try #require(items.first { $0.title == "First" })
        #expect(first.image?.absoluteString == "https://cdn.example.org/a.jpg" && first.sourceTitle == "Northwind Notes")
        #expect(first.iconHost == "northwind.example.org", "the declared home page, without www")
        try feeds.setArchived([first.id])
        items = try feeds.items()
        #expect(items.map(\.title) == ["Second"])
        try feeds.setArchived([first.id], false)
        #expect(try feeds.items().count == 2)
    }

    // MARK: Search

    @Test func searchMatchesTitleSourceAuthorAndSummaryIgnoringCaseAndAccents() {
        let a = item(1, source: "Harbour Weekly", title: "Tide tables for spring")
        let b = item(2, source: "Café Society", by: "Ana López", title: "A note")
        let c = item(3, source: "Other", title: "Unrelated", gist: "A short history of lighthouses.")
        let m = SocialModel(items: [a, b, c], feeds: 3, now: { now })
        m.setSearch("harbour")
        #expect(m.visibleItems.map(\.id) == [1])
        m.setSearch("cafe lopez")
        #expect(m.visibleItems.map(\.id) == [2])
        m.setSearch("LIGHTHOUSES")
        #expect(m.visibleItems.map(\.id) == [3] && m.rows.first?.id == "h:results")
        m.setSearch("nothing like this")
        #expect(m.rows.first?.id == "empty:search-hint" && Set(listed(m)) == [1, 2, 3])
        #expect(m.handle(.escape) && !m.isSearching && Set(listed(m)) == [1, 2, 3])
    }

    // MARK: Icons and pictures

    final class FakeNet: FeedNetFetching, @unchecked Sendable {
        var pages: [String: (Data, String)] = [:]
        private(set) var asked: [String] = []
        private let lock = NSLock()
        func get(_ url: URL, maxBytes: Int) async throws -> (data: Data, type: String?) {
            lock.withLock { asked.append(url.absoluteString) }
            guard let hit = pages[url.absoluteString] else { throw URLError(.fileDoesNotExist) }
            return (hit.0, hit.1)
        }
        var count: Int { lock.withLock { asked.count } }
    }

    static func png(_ side: Int) -> Data {
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
                                   hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        return rep.representation(using: .png, properties: [:])!
    }

    @Test func iconsAreFetchedOnceThenComeFromDisk() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "feed-icons-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let net = FakeNet()
        net.pages["https://harbour.example.org/"] = (Data(#"<html><head><link rel="icon" href="/small.png" sizes="16x16"><link rel="apple-touch-icon" href="https://cdn.example.org/touch.png"></head></html>"#.utf8), "text/html")
        net.pages["https://cdn.example.org/touch.png"] = (Self.png(180), "image/png")
        let store = FeedIconStore(net: net, folder: folder, now: { now })
        let icon = await store.load("harbour.example.org")
        #expect(icon != nil && net.count == 2, "the page, then its apple-touch-icon")
        #expect(store.cached("harbour.example.org") != nil)
        let file = folder.appendingPathComponent(FeedIcons.fileName("harbour.example.org") + ".png")
        let saved = try #require(NSImage(contentsOf: file))
        #expect(Int(saved.size.width) <= FeedIcons.iconPixels, "kept small")
        let again = FeedIconStore(net: net, folder: folder, now: { now })
        #expect(await again.load("harbour.example.org") != nil && net.count == 2, "a new session reads it from disk")
    }

    @Test func aSiteWithoutAnIconFallsBackAndIsNotAskedAgainForAWeek() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "feed-icons-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let net = FakeNet()
        net.pages["https://bare.example.org/"] = (Data("<html></html>".utf8), "text/html")
        net.pages["https://bare.example.org/favicon.ico"] = (Data("not an image".utf8), "text/plain")
        let store = FeedIconStore(net: net, folder: folder, now: { now })
        #expect(await store.load("bare.example.org") == nil)
        #expect(net.asked == ["https://bare.example.org/", "https://bare.example.org/apple-touch-icon.png", "https://bare.example.org/favicon.ico"])
        #expect(store.isMissing("bare.example.org"))
        let later = FeedIconStore(net: net, folder: folder, now: { now.addingTimeInterval(86_400) })
        #expect(await later.load("bare.example.org") == nil && net.count == 3, "remembered on disk: no new fetch within the week")
        let weekOn = FeedIconStore(net: net, folder: folder, now: { now.addingTimeInterval(8 * 86_400) })
        _ = await weekOn.load("bare.example.org")
        #expect(net.count == 6, "asked again after a week")
        #expect(MailPresentation.initials("Harbour Weekly") == "HW", "the monogram the row shows meanwhile")
    }

    @Test func declaredIconsRankTouchIconsFirstAndSkipSVG() {
        let html = """
            <link rel="icon" type="image/svg+xml" href="/i.svg"><link rel="shortcut icon" href="/favicon.ico">
            <link rel="icon" sizes="32x32" href="/32.png"><link rel="apple-touch-icon" href="//cdn.example.org/t.png">
            """
        let urls = FeedIcons.declared(in: html, base: URL(string: "https://site.example.org/")!).map(\.absoluteString)
        #expect(urls == ["https://cdn.example.org/t.png", "https://site.example.org/32.png", "https://site.example.org/favicon.ico"])
    }

    @Test func parserKeepsTheFeedsPicture() throws {
        let rss = """
            <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>T</title><link>https://t.example.org/</link>
            <item><title>A</title><guid>a</guid><media:thumbnail url="https://img.example.org/a.jpg"/></item>
            <item><title>B</title><guid>b</guid><description>&lt;img src="https://img.example.org/px.gif" width="1" height="1"&gt;&lt;p&gt;Hi&lt;img src="https://img.example.org/b.jpg"&gt;&lt;/p&gt;</description></item>
            <item><title>C</title><guid>c</guid><enclosure url="https://img.example.org/c.png" type="image/png"/></item>
            <item><title>D</title><guid>d</guid><enclosure url="https://audio.example.org/d.mp3" type="audio/mpeg"/></item>
            </channel></rss>
            """
        let feed = try FeedParser.parse(Data(rss.utf8))
        #expect(feed.entries.map(\.image) == ["https://img.example.org/a.jpg", "https://img.example.org/b.jpg", "https://img.example.org/c.png", nil])
        #expect(feed.link == "https://t.example.org/")
    }

    // MARK: Theming

    @Test func themingIsStableAndSpread() {
        #expect(FeedTheme.hue(for: "The Verge") == FeedTheme.hue(for: "the verge "))
        #expect(FeedTheme.fnv1a("abc") == 0xe71f_a219_0541_574b, "FNV-1a: the same in every session")
        let names = ["BBC News", "The New York Times", "The Wall Street Journal", "CNN", "The Verge", "Stratechery", "Hacker News",
                     "Ars Technica", "The Guardian", "Financial Times"]
        #expect(Set(names.map(FeedTheme.hue)).count >= 4, "a small palette, but not one colour")
        #expect(!names.map(FeedTheme.hue).contains(.grey))
        let rows = FeedRanking.build([item(1, source: "The Verge")], favourites: FeedFavourites(), now: now, expanded: ["source:*other"])
        #expect(rows.first { $0.item != nil }?.context?.hue == FeedTheme.hue(for: "The Verge"))
    }

    // MARK: Two panes

    @Test func selectionNeverReflowsTheTwoPanes() {
        let m = SocialModel.fixtures(now: Date(timeIntervalSince1970: 1_780_000_000))
        let widths = PanelWidths()
        let width: CGFloat = 1100
        m.setLayout(MailSplitLayout.mode(width: width))
        #expect(m.layout == .split)
        let list = MailSplitLayout.listWidth(stored: widths.mailList, content: width)
        let ids = m.rows.filter { $0.item != nil }.map(\.id)
        for id in ids {
            m.activate(id)
            #expect(m.layout == .split && !m.reading, "a click never pushes or changes the layout beside the reader")
            #expect(MailSplitLayout.listWidth(stored: widths.mailList, content: width) == list)
            #expect(m.openItem.map { "i:\($0.id)" } == id, "the reader shows what was clicked")
        }
        let rowsBefore = m.rows.map(\.id)
        _ = m.handle(.down); _ = m.handle(.up)
        #expect(m.rows.map(\.id) == rowsBefore, "moving the selection never rebuilds the list")
    }

    @Test func twoPanesAlwaysFillTheReaderAndOneColumnPushesIt() {
        let m = SocialModel(items: [item(1), item(2)], feeds: 1, now: { now })
        m.setLayout(.split)
        m.keepReaderFilled()
        #expect(m.openItem?.id == 2 && m.selectedID == "g:source:northwind notes", "a closed group still fills the reader")
        m.expanded = ["source:northwind notes"]
        m.setLayout(.single)
        m.activate("i:2")
        #expect(m.reading && m.openItem?.id == 2)
        #expect(m.handle(.escape) && !m.reading)
    }

    // MARK: Trending (Feeds B) in the tiers

    @Test func aTrendingTopicNarrowsTheTiersAndMovesTheReader() {
        var lifted = item(2, source: "Quiet Press", hours: 3)
        lifted.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 31)
        let m = SocialModel(items: [item(1, source: "Harbour Weekly", hours: 1), lifted, item(3, source: "Daily Gadget", hours: 2),
                                    item(4, source: "Daily Gadget", hours: 4)], feeds: 3, now: { now })
        m.favourites = FeedFavourites(["Harbour Weekly"])
        m.setLayout(.split)
        m.keepReaderFilled()
        #expect(m.openItem?.id == 1)
        m.insights.filter = .topic(id: "t", title: "Calm tools", ids: [2, 4])
        #expect(m.visibleItems.map(\.id) == [2, 4], "only the topic's items, in tier order")
        #expect(m.rows.contains { $0.id == "h:forYou" } && !m.rows.contains { $0.id == "h:favourites" })
        #expect(m.openItem?.id == 2, "the reader moves into the topic")
        m.setSearch("gadget")
        #expect(m.visibleItems.map(\.id) == [4], "search stays inside the topic")
        m.endSearch()
        m.insights.filter = .all
        #expect(Set(listed(m)) == [1, 2, 3, 4])
        #expect(m.openItem?.id == 2, "clearing the topic keeps what you were reading")
        m.insights.filter = .topic(id: "gone", title: "Gone", ids: [99])
        #expect(m.rows.map(\.id) == ["empty:all"])
    }

    @Test func trendingAndAskOpenItemsInTheReaderEvenWhenFoldedOrSearchedAway() {
        let list = (1...6).map { item(Int64($0), source: "Tech Desk", hours: Double($0) + 60) }
        let m = SocialModel(items: list, feeds: 1, now: { now })
        m.setLayout(.split)
        #expect(!m.rows.contains { $0.id == "i:6" }, "folded")
        m.insights.open?(6)
        #expect(m.selectedID == "i:6" && m.openItem?.id == 6 && m.rows.contains { $0.id == "i:6" })
        #expect(m.items.first { $0.id == 6 }?.seen == false, "opening does not mark it read")
        m.setSearch("Story 1")
        m.insights.open?(5)
        #expect(!m.isSearching && m.openItem?.id == 5)
        m.setLayout(.single)
        m.insights.open?(2)
        #expect(m.reading && m.openItem?.id == 2)
    }

    // MARK: Knowledge lifts

    @Test func liftsComeFromWhatCounterphaseKnows() {
        let records = [KnowledgeRecord(id: "i-1", kind: .interest, says: "Rowan Vale", created: 1,
                                       interest: InterestBody(name: "Rowan Vale", category: .writer)),
                       KnowledgeRecord(id: "i-2", kind: .interest, says: "Rust", created: 1,
                                       interest: InterestBody(name: "rust language", category: .topic))]
        let index = AliasIndex(records: records)
        let named = item(1, title: "An afternoon with Rowan Vale")
        let byline = item(2, by: "Rowan Vale", title: "Notes")
        let weak = item(3, title: "Gardens", text: "Somewhere the rust language came up.")
        let out = FeedLifts.apply([named, byline, weak], index: index)
        #expect(out[0].lift?.text == "About Rowan Vale")
        #expect(out[1].lift?.text == "By Rowan Vale")
        #expect(out[2].lift == nil, "a topic only in the text is too weak alone")
    }

    // MARK: Reader

    @Test func eventsOfferAddToCalendar() {
        let talk = item(1, title: "Talk at the library on 12 December 2026 at 18:00", text: "Join us for a talk.")
        let essay = item(2, title: "Why tides matter", text: "Written on 1 November 2026.")
        let event = FeedEvents.detect(talk, now: now)
        #expect(event != nil && event?.allDay == false)
        #expect(FeedEvents.detect(essay, now: now) == nil)
        if let event {
            let ics = FeedEvents.ics(event, item: talk, stamp: now)
            #expect(ics.contains("BEGIN:VEVENT") && ics.contains("SUMMARY:Talk at the library on 12 December 2026 at 18:00"))
            #expect(ics.contains("UID:feed-1-1@counterphase.app") && ics.hasSuffix("END:VCALENDAR\r\n"))
        }
    }

    @Test func theArticleViewStaysOnItsSite() {
        let home = URL(string: "https://www.harbour.example.org/2026/story")!
        #expect(ArticlePolicy.decide(home, home: home, userClick: false, mainFrame: true) == .allow)
        #expect(ArticlePolicy.decide(URL(string: "https://consent.other.example/")!, home: home, userClick: false, mainFrame: true) == .allow,
                "redirects load")
        #expect(ArticlePolicy.decide(URL(string: "https://elsewhere.example.net/")!, home: home, userClick: true, mainFrame: true) == .external)
        #expect(ArticlePolicy.decide(URL(string: "https://harbour.example.org/next")!, home: home, userClick: true, mainFrame: true) == .allow)
        #expect(ArticlePolicy.decide(URL(string: "file:///etc/hosts")!, home: home, userClick: true, mainFrame: true) == .block)
        #expect(ArticlePolicy.decide(URL(string: "http://ads.example.net/x")!, home: home, userClick: false, mainFrame: false) == .block)
        var excerpt = item(1, text: "Short.")
        #expect(FeedReading.isExcerpt(excerpt) && FeedReading.webURL(excerpt) != nil)
        excerpt.source = .grokResearch
        #expect(FeedReading.webURL(excerpt) == nil)
    }

    @Test func keysArchiveStarAndTeach() {
        let m = SocialModel(items: [item(1, hours: 1), item(2, hours: 2)], feeds: 1, now: { now })
        var taught: [Int64?] = []
        m.teach = { taught.append($0?.id) }
        m.select("i:1")
        #expect(m.handle(.char("*")) && m.favourites.isSource(m.items[0]))
        #expect(m.handle(.char("t")) && taught == [1])
        #expect(m.handle(.char("e")) && !m.items.contains { $0.id == 1 })
        #expect(m.handle(.char("z")) && m.items.contains { $0.id == 1 })
        // Feed items teach as Feeds items (no mail stand-in): Feeds wording, Feeds targets.
        let subject = m.items.first { $0.id == 1 }!.ruleSubject()
        #expect(subject.destination == .feeds && subject.item?.key == "feed:1:1")
    }
}
