// Feeds sections fold, and Feeds and Mail refresh by hand (3 December 2026). Section headers fold with a chevron
// (remembered on this Mac, count and newest headline still shown, the selection kept on the header); ⌘R fetches every
// feed past the age rule but never past a site's backoff; a refresh's new items wait behind "N new" while the list is
// scrolled down; the status bar says "Updated 2 min ago · next in 13 min". Synthetic feeds only; no network, no windows.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, source: String = "Northwind Notes", hours: Double = 2, title: String? = nil, seen: Bool = false) -> SocialItem {
    var i = SocialItem(id: id, feedID: Int64(abs(source.hashValue % 1000)), creator: source, title: title ?? "Story \(id)",
                       link: URL(string: "https://example.org/\(id)"), published: now.addingTimeInterval(-hours * 3600), text: "", kind: .blog,
                       seen: seen)
    i.sourceTitle = source
    return i
}

/// Two favourites, two picks, three others in two groups, one advert.
private func list() -> [SocialItem] {
    var pickA = item(3, source: "Quiet Press", hours: 6, title: "Older pick")
    pickA.lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 40)      // ranks first, but is older
    var pickB = item(4, source: "Garden Post", hours: 1, title: "Newest pick")
    pickB.interest = "gardening"
    var ad = item(8, source: "Shop Talk", hours: 1, title: "Sale")
    ad.commercial = true
    return [item(1, source: "Harbour Weekly", hours: 1, title: "Harbour news"), item(2, source: "Harbour Weekly", hours: 5),
            pickA, pickB, item(5, source: "Tech Desk", hours: 2), item(6, source: "Tech Desk", hours: 3), item(7, source: "River Diary", hours: 4), ad]
}

@MainActor private func model(_ store: UserDefaults? = nil) -> SocialModel {
    let m = SocialModel(items: list(), feeds: 5, now: { now })
    m.favourites = FeedFavourites(["Harbour Weekly"])
    m.listStore = store
    return m
}

@MainActor @Suite struct FeedsFoldRefreshTests {
    // MARK: Folding sections

    @Test func foldStateIsRememberedPerSectionOnThisMac() throws {
        let name = "feeds-fold-\(UUID().uuidString)"
        let store = try #require(UserDefaults(suiteName: name))
        defer { store.removePersistentDomain(forName: name) }
        let a = model(store)
        #expect(!a.isFolded(.favourites) && !a.isFolded(.forYou) && !a.isFolded(.more))
        #expect(a.isFolded(.held), "Held back starts folded, as before")
        a.toggleFold(.forYou)
        a.toggleFold(.held)

        let b = model(store)
        #expect(b.foldedSections == [.forYou], "each section is remembered on its own")
        #expect(b.isFolded(.forYou) && !b.isFolded(.favourites) && !b.isFolded(.held))
        #expect(!b.rows.contains { $0.item?.id == 3 || $0.item?.id == 4 }, "a folded section shows only its header")
        #expect(b.rows.contains { $0.item?.id == 8 }, "Held back opened stays open")
        b.toggleFold(.forYou)
        #expect(model(store).foldedSections.isEmpty)
        #expect(!FeedSection.results.foldable, "search results are the search itself")
    }

    @Test func foldedHeaderKeepsItsCountAndNewestHeadline() throws {
        let rows = FeedRanking.build(list(), favourites: FeedFavourites(["Harbour Weekly"]), now: now,
                                     options: FeedListOptions(folded: [.forYou, .more]))
        let forYou = try #require(rows.first { $0.id == "h:forYou" })
        #expect(forYou.fold == FeedSectionFold(folded: true, count: 2, newest: "Newest pick"),
                "the newest by date, not the first by rank")
        let more = try #require(rows.first { $0.id == "h:more" })
        #expect(more.fold?.folded == true && more.fold?.count == 3 && more.fold?.newest == "Story 5")
        #expect(!rows.contains { $0.group != nil }, "a folded More hides its group rows")
        let fav = try #require(rows.first { $0.id == "h:favourites" })
        #expect(fav.fold?.folded == false && fav.fold?.newest == "Harbour news" && !fav.isSelectable)
        #expect(forYou.isSelectable, "a folded header is a stop for j and k, as a closed group is")
        #expect(rows.first { $0.id == "h:held" }?.fold == FeedSectionFold(folded: true, count: 1, newest: "Sale"))
        // A trending topic opens everything, folded sections too.
        let topic = FeedRanking.build(list(), favourites: FeedFavourites(["Harbour Weekly"]), now: now,
                                      options: FeedListOptions(fold: false, folded: [.forYou]))
        #expect(topic.contains { $0.item?.id == 4 })
    }

    @Test func foldingTheSelectionsSectionSelectsItsHeader() {
        let m = model()
        m.select("i:4")
        #expect(m.openID == 4)
        #expect(m.foldCurrentSection(true))                  // ⌘←
        #expect(m.selectedID == "h:forYou", "the selection moves to the header, never out of view")
        #expect(m.openID == 4, "the reader keeps the item")
        #expect(m.foldCurrentSection(false))                 // ⌘→
        #expect(m.selectedID == "i:4", "unfolding goes back to the open item")

        // Folding another section leaves the selection alone.
        m.toggleFold(.favourites)
        #expect(m.selectedID == "i:4" && m.isFolded(.favourites))
        // ⌥-click: every section goes the way the clicked one goes (For you is open, so all fold).
        m.toggleFold(.forYou, all: true)
        #expect(m.isFolded(.favourites) && m.isFolded(.forYou) && m.isFolded(.more) && m.isFolded(.held))
        #expect(m.selectedID == "h:forYou")
        #expect(m.rows.allSatisfy { $0.section != nil }, "only headers left")
        // j moves between folded headers; Enter opens one.
        m.handle(.char("j"))
        #expect(m.selectedID == "h:more")
        m.handle(.enter)
        #expect(!m.isFolded(.more) && m.selectedID == "g:source:tech desk", "the first row of the opened section")
        m.toggleFold(.favourites, all: true)              // folded, so every section unfolds
        #expect(!m.isFolded(.favourites) && !m.isFolded(.forYou) && !m.isFolded(.more) && !m.isFolded(.held))
    }

    @Test func revealUnfoldsTheSectionThatHoldsTheItem() {
        let m = model()
        m.toggleFold(.more)
        m.reveal(7)
        #expect(!m.isFolded(.more) && m.selectedID == "i:7")
    }

    // MARK: Refresh by hand

    @Test func manualRefreshSkipsTheAgeRuleButNotASitesBackoff() async throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        _ = try feeds.add(URL(string: "https://fernwood.example.org/feed")!, kind: .blog, now: now)
        _ = try feeds.add(URL(string: "https://busy.example.net/feed")!, kind: .blog, now: now)
        try FeedStore.allow(hosts: ["fernwood.example.org", "busy.example.net"], in: store)
        let net = Net()
        let refresher = FeedRefresher(store: store, fetcher: net)
        #expect(await refresher.run(now: now).fetched == 2)
        #expect(await refresher.run(now: now.addingTimeInterval(60)).fetched == 0, "the schedule waits for 30 minutes")
        #expect(await refresher.run(now: now.addingTimeInterval(60), force: true).fetched == 2, "by hand, the age rule is skipped")

        // The busy site asks for two hours.
        net.refuse("busy.example.net", retryAfter: "7200")
        let t1 = now.addingTimeInterval(120)
        let refused = await refresher.run(now: t1, force: true)
        #expect(refused.fetched == 1 && refused.waiting["busy.example.net"] == t1.addingTimeInterval(7200))
        #expect(try feeds.feeds().first { $0.host == "busy.example.net" }?.error?.contains("asked Counterphase to wait") == true)
        net.allowAll()
        net.clear()
        let t2 = t1.addingTimeInterval(3600)
        let held = await refresher.run(now: t2, force: true)
        #expect(held.fetched == 1 && !net.asked.contains("busy.example.net"), "not asked again before its Retry-After, even by hand")
        #expect(held.waiting["busy.example.net"] != nil)
        #expect(held.notice(timeZone: TimeZone(identifier: "UTC")!).contains("busy.example.net asked Counterphase to wait"))
        #expect(FeedHostBackoff.load(store).hosts["busy.example.net"]?.failures == 1, "kept in the store across launches")

        let later = await refresher.run(now: t1.addingTimeInterval(7201), force: true)
        #expect(later.fetched == 2 && net.asked.contains("busy.example.net"))
        #expect(FeedHostBackoff.load(store).hosts.isEmpty, "an answer clears the backoff")
        #expect(later.notice() == "Feeds are up to date.")
    }

    @Test func backoffDoublesAndReadsRetryAfterDates() {
        var b = FeedHostBackoff()
        #expect(b.refused("a.example", retryAfter: nil, now: now) == now.addingTimeInterval(15 * 60))
        #expect(b.refused("a.example", retryAfter: nil, now: now) == now.addingTimeInterval(30 * 60))
        #expect(b.refused("a.example", retryAfter: 10, now: now) == now.addingTimeInterval(60 * 60), "a short Retry-After never shortens it")
        for _ in 0..<10 { b.refused("a.example", retryAfter: nil, now: now) }
        #expect(b.waiting("a.example", now: now) == now.addingTimeInterval(24 * 3600), "doubling stops at a day")
        #expect(b.waiting("a.example", now: now.addingTimeInterval(24 * 3600 + 1)) == nil)
        #expect(FeedHTTPError.retryAfter("120", now: now) == 120)
        #expect(FeedHTTPError.retryAfter("Thu, 03 Dec 2026 10:00:00 GMT", now: Date(timeIntervalSince1970: 1_796_291_400)) == 600)
        #expect(FeedHTTPError.retryAfter("soon", now: now) == nil)
        #expect(FeedHTTPError.isRefusal(429) && FeedHTTPError.isRefusal(503) && !FeedHTTPError.isRefusal(404))
    }

    @Test func refreshByHandRunsOnceAndSaysWhoWaits() async {
        let m = model()
        let calls = Calls()
        m.fetchNow = {
            calls.n += 1
            return FeedRefreshReport(fetched: 3, waiting: ["busy.example.net": now.addingTimeInterval(600)])
        }
        await m.refreshNow()
        #expect(calls.n == 1 && !m.isFetching)
        #expect(m.status.contains("busy.example.net asked Counterphase to wait"))
    }

    // MARK: "N new"

    @Test func newItemsWaitBehindThePillWhileScrolledDown() async {
        let m = model()
        var batch = list()
        m.load = { [batch] in (batch, 5) }
        await m.refresh()                                     // the first load only learns what is there
        #expect(m.arrivals.count == 0)

        m.setListAtTop(false)
        m.select("i:1")
        let before = m.rows.map(\.id)
        batch.append(item(20, source: "Harbour Weekly", hours: 0.2, title: "Fresh harbour"))
        batch.append(item(21, source: "New Site", hours: 0.5))
        m.load = { [batch] in (batch, 5) }
        await m.refresh()
        #expect(m.arrivals.count == 2, "\"2 new\"")
        #expect(ArrivalsPill.title(m.arrivals.count) == "2 new")
        #expect(m.rows.map(\.id) == before, "nothing moves under the reader")
        #expect(m.selectedID == "i:1")

        let top = m.scrollToTopRequest
        m.mergeArrivals()
        #expect(m.arrivals.count == 0 && m.rows.contains { $0.item?.id == 20 } && m.scrollToTopRequest == top + 1)

        // At the top, a refresh shows new items in place, with no pill.
        m.setListAtTop(true)
        batch.append(item(22, source: "Harbour Weekly", hours: 0.1))
        m.load = { [batch] in (batch, 5) }
        await m.refresh()
        #expect(m.arrivals.count == 0 && m.rows.contains { $0.item?.id == 22 })
    }

    @Test func arrivalsCountOnlyIdsNeverShown() {
        var a = FeedArrivals()
        a.receive([1, 2, 3], inPlace: false)
        #expect(a.count == 0, "the first load is not arrivals")
        a.receive([1, 2, 3, 4], inPlace: false)
        a.receive([1, 2, 3, 4, 5], inPlace: true)
        #expect(a.buffered == [4, 5], "once a pill shows, later ones join it")
        a.receive([1, 2, 3, 5], inPlace: false)
        #expect(a.buffered == [5], "an item that went away leaves the count")
        a.merge()
        a.receive([1, 2, 3, 5], inPlace: false)
        #expect(a.count == 0)
    }

    // MARK: Status

    @Test func statusSaysWhenUpdatedAndWhenNext() {
        let s = RefreshSchedule(updated: now.addingTimeInterval(-150), next: now.addingTimeInterval(13 * 60 - 20))
        #expect(s.line(now: now) == "Updated 2 min ago · next in 13 min")
        #expect(s.line(now: now, running: "Checking feeds…") == "Checking feeds…")
        #expect(RefreshSchedule(updated: now.addingTimeInterval(-20), next: now.addingTimeInterval(30)).line(now: now)
                == "Updated just now · next in under a minute")
        #expect(RefreshSchedule(updated: now.addingTimeInterval(-3 * 3600), next: now.addingTimeInterval(-5)).line(now: now)
                == "Updated 3 h ago · next any moment")
        #expect(RefreshSchedule(next: now.addingTimeInterval(600)).line(now: now) == "Not updated yet · next in 10 min")
        #expect(RefreshCopy.feeds == "Feeds are checked every 15 minutes and fetched when 30 minutes old; you can refresh any time with ⌘R.")
        #expect(RefreshCopy.mail.hasSuffix("You can sync any time with ⌘R."))

        let m = model()
        #expect(!m.status.contains("Updated"), "no schedule in the fixture shell")
        m.schedule = s
        #expect(m.status == "5 feeds · 8 new · Updated 2 min ago · next in 13 min")
        #expect(m.statusHelp == RefreshCopy.feeds)
        m.fetching = true
        #expect(m.status == "5 feeds · 8 new · Checking feeds…")

        let mail = MailViewModel(items: [], actions: PreviewMailActions())
        #expect(mail.statusLine(now: now) == "")
        mail.schedule = s
        #expect(mail.statusLine(now: now) == "Updated 2 min ago · next in 13 min")
        mail.status = "Archived · Z to undo"
        #expect(mail.statusLine(now: now) == "Archived · Z to undo", "what just happened comes first")
    }
}

@MainActor private final class Calls { var n = 0 }

/// A fake network: answers with a small RSS document, or refuses some hosts with a Retry-After.
private final class Net: FeedFetching, @unchecked Sendable {
    private let lock = NSLock()
    private var refused: [String: String] = [:]
    private var log: [String] = []

    var asked: [String] { lock.withLock { log } }
    func refuse(_ host: String, retryAfter: String) { lock.withLock { refused[host] = retryAfter } }
    func allowAll() { lock.withLock { refused = [:] } }
    func clear() { lock.withLock { log = [] } }

    func fetch(_ url: URL, etag: String?, lastModified: String?) async throws -> FeedResponse {
        let host = url.host() ?? ""
        let refusal: String? = lock.withLock {
            log.append(host)
            return refused[host]
        }
        if let refusal { throw FeedHTTPError.refused(status: 429, retryAfter: FeedHTTPError.retryAfter(refusal, now: now)) }
        return FeedResponse(data: FeedParserTests.rss)
    }
}
