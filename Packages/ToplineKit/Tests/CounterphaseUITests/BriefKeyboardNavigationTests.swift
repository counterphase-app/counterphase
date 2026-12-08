// Power-user keyboard navigation across every section of the Brief:
// Cards (agenda + mail) -> From your favourites (groups + expanded children) -> From your feeds.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseUI

@Suite @MainActor struct BriefKeyboardNavigationTests {
    /// Builds a BriefModel with cards, visible Favourites (one multi-item group + one direct single-item group),
    /// and Feed picks (an article + a playable podcast episode).
    private func makeBrief() -> (brief: BriefModel, feeds: SocialModel, nav: NavBox) {
        let now = FavDemo.now
        let nav = NavBox()

        var article = FavDemo.feed(701, creator: "Field Notes", source: "Field Notes",
                                   "Winter transit patterns", hours: 1, kind: .blog,
                                   gist: "Compares bus reliability in frost.")
        article.relevance = 3

        var podcast = FavDemo.feed(702, creator: "Slow Coffee Radio", source: "Slow Coffee Radio",
                                   "Roast curves explained", hours: 2, kind: .podcast,
                                   gist: "Why development time matters.")
        podcast.relevance = 3
        podcast.duration = 1800
        podcast.episode = EpisodeMedia(audio: "https://cdn.example.org/ep-702.mp3")

        // Favourite items: Owen has 2 items (multi-item group, expandable); Priya has 1 item (opensDirectly).
        let items = FavDemo.items.filter { [610, 611, 620].contains($0.id) } + [article, podcast]
        let people = [FavDemo.owen, FavDemo.priya]

        let inputs = BriefInputs(mail: Array(MailFixtures.items.prefix(2)),
                                 reminders: Array(BriefFixtures.reminders.prefix(1)),
                                 calendar: .events(Array(BriefFixtures.events.prefix(1))))
        let brief = BriefFixtures.model(inputs: inputs)
        brief.navigate = { nav.events.append($0) }

        let feeds = SocialModel(items: items, feeds: 5, now: { now })
        brief.feeds = feeds
        brief.favourites.debounce = .zero
        brief.favourites.services.people = { people }
        brief.apply(inputs)
        return (brief, feeds, nav)
    }

    final class NavBox {
        var events: [BriefNavigation] = []
    }

    @Test func arrowsAndJKWalkCardsFavouritesAndFeedsTopToBottom() throws {
        let (brief, _, _) = makeBrief()
        let cards = brief.cards
        let favs = brief.favourites.visibleShown
        let groupedFeeds = BriefFeedPicks.grouped(brief.feedPicks).flatMap(\.picks)

        #expect(!cards.isEmpty)
        #expect(favs.count == 2)
        #expect(groupedFeeds.count == 2)

        let expected = cards.map(\.id)
            + favs.map { BriefModel.favouriteGroupID($0.group.id) }
            + groupedFeeds.map { BriefModel.feedPickID($0.item.id) }
        #expect(brief.briefSelectableIDs == expected)
        #expect(brief.selectedID == expected.first)

        // Walk all the way down with ↓ / J
        for (idx, id) in expected.enumerated() {
            #expect(brief.selectedID == id)
            if idx + 1 < expected.count {
                let key: ShellKey = idx.isMultiple(of: 2) ? .down : .char("j")
                #expect(brief.handle(key))
            }
        }
        // Moving down past the last item stays clamped at the last item.
        #expect(brief.handle(.down))
        #expect(brief.selectedID == expected.last)

        // Walk all the way back up with ↑ / K
        for (idx, id) in expected.reversed().enumerated() {
            #expect(brief.selectedID == id)
            if idx + 1 < expected.count {
                let key: ShellKey = idx.isMultiple(of: 2) ? .up : .char("k")
                #expect(brief.handle(key))
            }
        }
        #expect(brief.selectedID == expected.first)
    }

    @Test func returnExpandsMultiItemFavouriteAndTraversesChildren() throws {
        let (brief, _, nav) = makeBrief()
        let owen = try #require(brief.favourites.visibleShown.first { $0.group.id == "person:1" }?.group)
        #expect(!owen.opensDirectly)
        #expect(owen.items.count == 2)

        let owenID = BriefModel.favouriteGroupID(owen.id)
        brief.select(owenID)
        #expect(brief.selectedID == owenID)
        #expect(!brief.favourites.expanded.contains(owen.id))

        // Return toggles expand on a multi-item group without navigating away.
        #expect(brief.handle(.enter))
        #expect(brief.favourites.expanded.contains(owen.id))
        #expect(nav.events.isEmpty)

        // Pressing ↓ enters the expanded child rows in order.
        let child0 = BriefModel.favouriteItemID(owen.items[0].id)
        let child1 = BriefModel.favouriteItemID(owen.items[1].id)
        #expect(brief.handle(.down))
        #expect(brief.selectedID == child0)
        #expect(brief.selectedFavouriteItem?.id == owen.items[0].id)

        // Return on an expanded child opens it.
        #expect(brief.handle(.enter))
        if case .feed(let openedID)? = nav.events.last {
            #expect(openedID == owen.items[0].feedID)
        } else {
            Issue.record("Expected .feed navigation for favourite child, got \(String(describing: nav.events.last))")
        }

        // Move to second child, then back up to group and collapse with Return.
        #expect(brief.handle(.down))
        #expect(brief.selectedID == child1)
        #expect(brief.handle(.up))
        #expect(brief.handle(.up))
        #expect(brief.selectedID == owenID)
        #expect(brief.handle(.enter))
        #expect(!brief.favourites.expanded.contains(owen.id))
        #expect(!brief.briefSelectableIDs.contains(child0))
    }

    @Test func returnAndAOnDirectFavouriteAndChild() throws {
        let (brief, _, nav) = makeBrief()
        let priya = try #require(brief.favourites.visibleShown.first { $0.group.id == "person:4" }?.group)
        #expect(priya.opensDirectly)
        let priyaItem = try #require(priya.items.first)
        #expect(priyaItem.modelAllowed)

        brief.select(BriefModel.favouriteGroupID(priya.id))

        // Return on a direct favourite opens the item directly.
        #expect(brief.handle(.enter))
        if case .feed(let openedID)? = nav.events.last {
            #expect(openedID == priyaItem.feedID)
        } else {
            Issue.record("Expected .feed navigation for direct favourite")
        }

        // A on a direct favourite opens Ask about it.
        #expect(brief.handle(.char("a")))
        if case .askFeed(let askedID)? = nav.events.last {
            #expect(askedID == priyaItem.feedID)
        } else {
            Issue.record("Expected .askFeed navigation for direct favourite")
        }

        // A on an expanded child opens Ask when modelAllowed.
        let owen = try #require(brief.favourites.visibleShown.first { $0.group.id == "person:1" }?.group)
        brief.favourites.toggle(owen.id)
        let child = try #require(owen.items.first { $0.modelAllowed })
        brief.select(BriefModel.favouriteItemID(child.id))
        #expect(brief.handle(.char("a")))
        if case .askFeed(let askedID)? = nav.events.last {
            #expect(askedID == child.feedID)
        } else {
            Issue.record("Expected .askFeed navigation for favourite child")
        }
    }

    @Test func archiveFavouriteAdvancesSelectionAndUndoesWithZ() throws {
        let (brief, feeds, _) = makeBrief()
        let priya = try #require(brief.favourites.visibleShown.first { $0.group.id == "person:4" }?.group)
        let priyaID = BriefModel.favouriteGroupID(priya.id)
        let before = brief.briefSelectableIDs
        let priyaIdx = try #require(before.firstIndex(of: priyaID))
        let expectedNext = before[priyaIdx + 1]

        brief.select(priyaID)
        #expect(brief.handle(.char("e")))

        // Priya's row is gone, archived in Feeds, and selection advanced cleanly to the next visible row.
        #expect(!brief.briefSelectableIDs.contains(priyaID))
        #expect(brief.selectedID == expectedNext)
        #expect(!feeds.items.contains { $0.id == priya.items.first?.feedID })

        // Z undoes the archive and restores Priya's favourite row.
        #expect(brief.handle(.char("z")))
        #expect(brief.briefSelectableIDs.contains(priyaID))
    }

    @Test func feedPickOpenSaveArchiveAdvanceAndUndo() throws {
        let (brief, feeds, nav) = makeBrief()
        var savedIDs: [Int64] = []
        feeds.saveForLater = { savedIDs.append($0.id) }

        let grouped = BriefFeedPicks.grouped(brief.feedPicks).flatMap(\.picks)
        #expect(grouped.count == 2)
        let first = grouped[0]
        let second = grouped[1]
        let firstID = BriefModel.feedPickID(first.item.id)
        let secondID = BriefModel.feedPickID(second.item.id)

        brief.select(firstID)
        #expect(brief.selectedFeedPick?.id == first.id)

        // Return opens the feed pick in Feeds.
        #expect(brief.handle(.enter))
        if case .feed(let openedID)? = nav.events.last {
            #expect(openedID == first.item.id)
        } else {
            Issue.record("Expected .feed navigation on Return")
        }

        // Q saves to Read later.
        #expect(brief.handle(.char("q")))
        #expect(savedIDs == [first.item.id])

        // E archives in Feeds and advances selection cleanly to the next feed pick.
        #expect(brief.handle(.char("e")))
        #expect(!brief.briefSelectableIDs.contains(firstID))
        #expect(brief.selectedID == secondID)
        #expect(!feeds.items.contains { $0.id == first.item.id })

        // Z undoes the archive and brings the feed pick back.
        #expect(brief.handle(.char("z")))
        #expect(brief.briefSelectableIDs.contains(firstID))
    }

    @Test func pPlaysAndPausesPodcastFeedPick() throws {
        let (brief, _, _) = makeBrief()
        let harness = try PodcastHarness()
        brief.podcast = harness.player

        let podcastPick = try #require(brief.feedPicks.first { $0.item.id == 702 })
        let articlePick = try #require(brief.feedPicks.first { $0.item.id == 701 })
        let ep = try #require(PodcastEpisodeRef.feed(podcastPick.item))

        // On a non-podcast feed pick, P is not handled.
        brief.select(BriefModel.feedPickID(articlePick.item.id))
        #expect(!brief.handle(.char("p")))
        #expect(harness.player.episode == nil)

        // On a podcast feed pick, P starts playback and pressing P again pauses it.
        brief.select(BriefModel.feedPickID(podcastPick.item.id))
        #expect(brief.handle(.char("p")))
        #expect(harness.player.isPlaying(ep.ref))

        #expect(brief.handle(.char("p")))
        #expect(!harness.player.isPlaying(ep.ref))
    }

    @Test func foldedFavouritesAreExcludedFromSelectableIDs() {
        let (brief, _, _) = makeBrief()
        #expect(brief.briefSelectableIDs.contains { $0.hasPrefix("fav:") })

        brief.favourites.folded = true
        #expect(!brief.briefSelectableIDs.contains { $0.hasPrefix("fav:") })
    }
}
