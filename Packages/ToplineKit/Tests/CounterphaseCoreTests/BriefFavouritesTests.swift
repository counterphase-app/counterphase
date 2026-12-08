// From your favourites, the pure part: grouping across sources, no repeat of the urgent mail group, the caps, the
// order, the freshness window, the stored-gist fallback and the per-person cache. Every name is invented.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct BriefFavouritesTests {
    let now = Date(timeIntervalSince1970: 1_796_000_000)
    func ago(_ hours: Double) -> Date { now.addingTimeInterval(-hours * 3600) }

    let owen = FavouritePerson(id: 1, name: "Owen Aldridge", aliases: ["@owenaldridge", "The Quiet Stack"], address: "owen@example.com")
    let clara = FavouritePerson(id: 2, name: "Clara Whitfield", address: "clara@example.org", note: "my sister")

    func mail(_ id: Int64, from: String, addr: String, _ subject: String, hours: Double, needs: Needs = .none, gist: String = "") -> FavouriteBriefCandidate {
        FavouriteBriefCandidate(ref: .mail(id), source: .mail, author: from, address: addr, title: subject, date: ago(hours), gist: gist, needs: needs)
    }

    func feed(_ id: Int64, _ source: FavouriteBriefSource, author: String, pub: String = "", _ title: String, hours: Double,
              gist: String = "", handle: String = "") -> FavouriteBriefCandidate {
        FavouriteBriefCandidate(ref: .feed(id), source: source, author: author, publication: pub, handle: handle, title: title,
                                date: ago(hours), gist: gist)
    }

    @Test func onePersonAcrossMailNewsletterAndX() {
        let items = [
            feed(10, .newsletter, author: "Owen Aldridge", pub: "The Quiet Stack", "Trust is the new latency", hours: 1),
            feed(11, .x, author: "Owen A.", "2 posts from @owenaldridge", hours: 20, handle: "OwenAldridge"),
            mail(12, from: "O. Aldridge", addr: "OWEN@example.com", "Coffee next week?", hours: 3),
            feed(13, .blog, author: "Someone Else", pub: "Unrelated", "Not a favourite", hours: 2),
        ]
        let groups = FavouriteBriefGrouping.group(items, people: [owen], starred: [], shownElsewhere: [], now: now)
        #expect(groups.count == 1)
        let g = try! #require(groups.first)
        #expect(g.id == "person:1" && g.name == "Owen Aldridge" && g.isPerson)
        #expect(g.items.map(\.id) == ["f:10", "m:12", "f:11"], "newest first")
        #expect(g.sources == [.newsletter, .mail, .x])
        #expect(!g.opensDirectly)
    }

    @Test func starredSourcesGroupByWriterElseFeed_andMailNeedsAFavouritePerson() {
        let items = [
            feed(20, .blog, author: "Tomás Vega", pub: "Write-Ahead", "WAL beats queues", hours: 5),
            feed(21, .youtube, author: "", pub: "Grid & Home", "Why smart tariffs fail small flats", hours: 3),
            feed(22, .blog, author: "Staff", pub: "Grid & Home", "Second video notes", hours: 4),
            mail(23, from: "Tomás Vega", addr: "news@writeahead.example.com", "This week's issue", hours: 1),
        ]
        let groups = FavouriteBriefGrouping.group(items, people: [], starred: ["tomás vega", "Grid & Home"], shownElsewhere: [], now: now)
        #expect(groups.map(\.id) == ["creator:grid & home", "creator:tomas vega"])
        #expect(groups[0].items.map(\.id) == ["f:21", "f:22"], "a generic byline falls back to the feed")
        #expect(groups[1].items.map(\.id) == ["f:20"], "a starred writer's mail is read from Feeds, never twice")
        #expect(groups[1].opensDirectly)
    }

    @Test func nothingShownInTheUrgentGroupIsRepeated() {
        let items = [
            mail(30, from: "Clara Whitfield", addr: "clara@example.org", "Sunday lunch?", hours: 2, needs: .reply),
            mail(31, from: "Clara Whitfield", addr: "clara@example.org", "Photos from the weekend", hours: 5),
            mail(32, from: "Owen Aldridge", addr: "owen@example.com", "Q4 deck", hours: 1, needs: .action),
        ]
        let groups = FavouriteBriefGrouping.group(items, people: [owen, clara], starred: [], shownElsewhere: ["m:30", "m:32"], now: now)
        #expect(groups.map(\.id) == ["person:2"], "Owen's only new item is already there: he does not appear")
        #expect(groups[0].items.map(\.id) == ["m:31"], "Clara's line covers only her other item")
        #expect(groups[0].opensDirectly)
    }

    @Test func capsAndOneOfEachSourceFirst() {
        var items: [FavouriteBriefCandidate] = (0..<6).map { n in
            feed(100 + Int64(n), .x, author: "Owen", "Post \(n)", hours: Double(n) + 1, handle: "owenaldridge")
        }
        items.append(feed(200, .newsletter, author: "Owen Aldridge", pub: "The Quiet Stack", "Monthly issue", hours: 30))
        let g = FavouriteBriefGrouping.group(items, people: [owen], starred: [], shownElsewhere: [], now: now)[0]
        #expect(g.items.count == FavouriteBriefGrouping.perPerson)
        #expect(g.items.contains { $0.id == "f:200" }, "a busy X account does not crowd out the newsletter")

        let many = (1...11).map { n in feed(Int64(n), .blog, author: "Writer \(n)", "Item", hours: Double(n)) }
        let groups = FavouriteBriefGrouping.group(many, people: [], starred: Set((1...11).map { "writer \($0)" }), shownElsewhere: [], now: now)
        #expect(groups.count == FavouriteBriefGrouping.maxPeople)
        #expect(FavouriteBriefGrouping.inlineCount(8) == 4)
        #expect(FavouriteBriefGrouping.inlineCount(5) == 5, "never a 'Show 1 more'")
        #expect(FavouriteBriefGrouping.inlineCount(6) == 4)
        #expect(FavouriteBriefGrouping.inlineCount(3) == 3)
    }

    @Test func asksFirstThenAcrossSourcesThenNewest() {
        let items = [
            feed(1, .blog, author: "Nadia Okafor", "Rail freight grew", hours: 0.5),
            feed(2, .newsletter, author: "Owen Aldridge", "Issue", hours: 6),
            feed(3, .x, author: "Owen", "Posts", hours: 7, handle: "owenaldridge"),
            mail(4, from: "Clara Whitfield", addr: "clara@example.org", "Can you call me?", hours: 9, needs: .reply),
        ]
        let groups = FavouriteBriefGrouping.group(items, people: [owen, clara], starred: ["nadia okafor"], shownElsewhere: [], now: now)
        #expect(groups.map(\.id) == ["person:2", "person:1", "creator:nadia okafor"])
    }

    @Test func freshnessWindowWidensAfterABreakAndOnMondays() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/London")!
        let tuesday = cal.date(from: DateComponents(year: 2026, month: 12, day: 8, hour: 9))!
        let monday = cal.date(from: DateComponents(year: 2026, month: 12, day: 7, hour: 9))!
        #expect(FavouriteBriefGrouping.window(now: tuesday, previousVisit: tuesday.addingTimeInterval(-3600), calendar: cal) == 48 * 3600)
        #expect(FavouriteBriefGrouping.window(now: tuesday, previousVisit: tuesday.addingTimeInterval(-30 * 3600), calendar: cal) == 72 * 3600)
        #expect(FavouriteBriefGrouping.window(now: monday, previousVisit: nil, calendar: cal) == 72 * 3600)
        let old = [feed(1, .blog, author: "Owen Aldridge", "Old", hours: 50)]
        #expect(FavouriteBriefGrouping.group(old, people: [owen], starred: [], shownElsewhere: [], now: now).isEmpty)
        #expect(FavouriteBriefGrouping.group(old, people: [owen], starred: [], shownElsewhere: [], now: now, window: 72 * 3600).count == 1)
    }

    @Test func unprioritisedPeopleAreLeftOut() {
        var quiet = owen
        quiet.prioritise = false
        let items = [feed(1, .blog, author: "Owen Aldridge", "Post", hours: 1)]
        #expect(FavouriteBriefGrouping.group(items, people: [quiet], starred: [], shownElsewhere: [], now: now).isEmpty)
    }

    @Test func storedGistsWithoutAModel() {
        let g = FavouriteBriefGroup(id: "person:1", name: "Owen", isPerson: true, items: [
            feed(1, .newsletter, author: "Owen", "With gist", hours: 1, gist: "Argues local-first wins on trust."),
            feed(2, .youtube, author: "Owen", "No gist", hours: 2),
        ])
        let s = try! #require(FavouriteBriefSummary.gists(g))
        #expect(s.overview == "Argues local-first wins on trust." && !s.fromModel)
        #expect(s.points == ["f:1": "Argues local-first wins on trust."], "an item with no gist is left out, not padded")
        let bare = FavouriteBriefGroup(id: "person:2", name: "Clara", isPerson: true, items: [feed(3, .blog, author: "Clara", "Title only", hours: 1)])
        #expect(FavouriteBriefSummary.gists(bare) == nil)
    }

    @Test func cacheIsKeyedByTheItemsAndPrunedAfterAWeek() {
        var g = FavouriteBriefGroup(id: "person:1", name: "Owen", isPerson: true, items: [feed(1, .blog, author: "Owen", "A", hours: 1)])
        var cache = FavouriteBriefCache()
        let s = FavouriteBriefSummary(overview: "Says A.", fromModel: true)
        cache.store(s, for: g, promptVersion: "v1", at: now, route: "fake")
        #expect(cache.summary(for: g, promptVersion: "v1") == s)
        #expect(cache.summary(for: g, promptVersion: "v2") == nil, "a new prompt version asks again")
        let round = FavouriteBriefCache.decode(cache.encoded())
        #expect(round == cache)
        var changed = g
        changed.items[0].gist = "A gist arrived"
        #expect(cache.summary(for: changed, promptVersion: "v1") == nil, "changed content asks again")
        g.items.append(feed(2, .blog, author: "Owen", "B", hours: 2))
        #expect(cache.summary(for: g, promptVersion: "v1") == nil, "a new item asks again")
        cache.prune(now: now.addingTimeInterval(8 * 86400))
        #expect(cache.entries.isEmpty)
        #expect(FavouriteBriefCache.decode("not json") == FavouriteBriefCache())
    }
}
