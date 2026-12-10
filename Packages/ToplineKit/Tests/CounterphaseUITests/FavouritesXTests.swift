// Favourites quick wins (9 December 2026): pasted X links count as handles, the X field's echo, saving stores an @
// alias and starts one first check for a new handle (a week back), "It's just quiet", the Refresh X bar's words and
// the Favourites pane in Settings.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
import CounterphaseModels
@testable import CounterphaseUI

@Suite(.serialized) struct FavouritesXTests {
    typealias G = GrokResearchRunnerTests
    typealias F = GrokFavouritesTests

    @Test func pastedXLinksInAliasesAreHandles() {
        #expect(GrokFavouritesFeed.handles(aliases: ["Medhi", "https://x.com/BetterCallMedhi", "@BetterCallMedhi"]) == ["BetterCallMedhi"])
        #expect(GrokFavouritesFeed.handles(aliases: ["@a_one", "twitter.com/b_two/status/5", "x.com/home", "Sammy"]) == ["a_one", "b_two"])
        #expect(GrokFavouritesFeed.handles(aliases: ["@bad-handle"]).isEmpty)
    }

    @Test func thePeopleFeedReadsAPastedLink() throws {
        let store = try CounterphaseStore.inMemory()
        try FavouritePeopleStore(store.db).save(FavouritePerson(name: "Mehdi", aliases: ["https://x.com/BetterCallMedhi"], address: "", prioritise: true), now: 1)
        #expect(GrokFavouritesFeed.handles(store) == ["BetterCallMedhi"])
    }

    @Test func theXFieldEchoesOrExplains() {
        #expect(XHandleField.read("https://x.com/BetterCallMedhi").echo == "X · @BetterCallMedhi")
        #expect(XHandleField.read("@a, @A, b").handles == ["a", "b"])
        #expect(XHandleField.read("x.com/explore").problem?.contains("page on X") == true)
        #expect(XHandleField.read("").echo == nil && XHandleField.read("").problem == nil)
    }

    @MainActor @Test func savingStoresAnAliasAndChecksANewHandleOnce() async throws {
        let store = try CounterphaseStore.inMemory()
        let people = FavouritePeopleStore(store.db)
        let model = FavouritePeopleModel(store: people)
        var checked: [String] = []
        model.checkHandle = { h in checked.append(h); return .done(posts: 0, batches: 1) }
        model.loadChecks = { [:] }
        model.reload()

        model.beginAdd()
        model.editing?.name = "Mehdi"
        model.aliasText = "Medhi"
        model.xText = "x.com/home"
        #expect(!model.save(), "an X page is refused")
        #expect(model.error?.contains("page on X") == true)

        model.xText = "https://x.com/BetterCallMehdi"
        #expect(model.save())
        let saved = try #require(model.people.first)
        #expect(saved.aliases == ["Medhi", "@BetterCallMehdi"])
        for _ in 0..<50 where model.checking.count > 0 || checked.isEmpty { await Task.yield() }
        #expect(checked == ["BetterCallMehdi"])
        #expect(model.checkNotes["bettercallmehdi"] == "Nothing in the last 7 days")

        // Editing splits the aliases back; fixing the typo checks the new handle only.
        model.beginEdit(saved)
        #expect(model.aliasText == "Medhi" && model.xText == "@BetterCallMehdi")
        model.xText = "@BetterCallMedhi"
        #expect(model.save())
        for _ in 0..<50 where checked.count < 2 { await Task.yield() }
        #expect(checked == ["BetterCallMehdi", "BetterCallMedhi"])
        #expect(model.people.first?.aliases == ["Medhi", "@BetterCallMedhi"])

        // Saving again without a change sends nothing.
        model.beginEdit(try #require(model.people.first))
        #expect(model.save())
        for _ in 0..<10 { await Task.yield() }
        #expect(checked.count == 2)
        #expect(model.beginEdit(handle: "bettercallmedhi") && model.editing?.name == "Mehdi")
    }

    @MainActor @Test func noFirstCheckWhenXViaGrokIsNotSetUp() async throws {
        let model = FavouritePeopleModel(store: FavouritePeopleStore(try CounterphaseStore.inMemory().db))
        var checked = 0
        model.checkHandle = { _ in checked += 1; return .off }
        model.loadChecks = { nil }
        model.beginAdd()
        model.editing?.name = "Sam"
        model.xText = "@samreader"
        #expect(model.save())
        for _ in 0..<10 { await Task.yield() }
        #expect(checked == 0)
    }

    @Test func firstCheckAsksAboutOneHandleAWeekBack() async throws {
        let r = try F.rig(people: 3, responses: [F.people([("person_1", ["41"])])])
        let outcome = await r.runner.firstCheck("person_1", now: G.t0)
        #expect(outcome == .done(posts: 1, batches: 1))
        #expect(F.handlesSent(r) == [["person_1"]])
        let tools = try #require(r.http.sent.first?.body["tools"] as? [[String: Any]])
        #expect(tools.first?["from_date"] as? String == "2026-11-25", "a week before 2 December")
        let state = GrokStateBox.state(r.store).favourites
        #expect(state?.people?["person_1"]?.lastPostAt != nil)
        #expect(state?.lastRunAt == nil && state?.costs == nil, "not a refresh: the schedule and the estimate are left alone")
        #expect(try F.items(r).count == 1)
    }

    @Test func firstCheckOfAQuietHandleCountsAQuietRunAndAddsNoItem() async throws {
        let r = try F.rig(people: 1, responses: [F.people([("person_0", [])])])
        #expect(await r.runner.firstCheck("@person_0", now: G.t0) == .done(posts: 0, batches: 1))
        #expect(GrokStateBox.state(r.store).favourites?.people?["person_0"]?.quietRuns == 1)
        #expect(try F.items(r).isEmpty)
    }

    @Test func firstCheckNeedsTheSetUp() async throws {
        let noConsent = try F.rig(people: 1, consent: false)
        #expect(await noConsent.runner.firstCheck("person_0", now: G.t0) == .needsConsent)
        let noKey = try F.rig(people: 1, key: false)
        #expect(await noKey.runner.firstCheck("person_0", now: G.t0) == .needsKey)
        let off = try F.rig(people: 1, favourites: GrokFavouritesSettings(enabled: false))
        #expect(await off.runner.firstCheck("person_0", now: G.t0) == .off)
        let r = try F.rig(people: 1)
        #expect(await r.runner.firstCheck("not_a_favourite", now: G.t0) == .noHandles)
        #expect(noConsent.http.count + noKey.http.count + off.http.count + r.http.count == 0)
    }

    @Test func statusHintsNeverSeenHandlesUntilAcknowledged() throws {
        let r = try F.rig(people: 2)
        GrokStateBox.update(r.store) { s in
            var f = GrokFavouritesState()
            f.people = ["person_0": GrokPersonCheck(checkedAt: G.t0, quietRuns: 3), "person_1": GrokPersonCheck(checkedAt: G.t0, lastPostAt: G.t0)]
            f.costs = [0.02, 0.04]
            f.lastSuccessAt = G.t0.addingTimeInterval(-7200)
            s.favourites = f
        }
        var status = r.runner.xStatus(now: G.t0)
        #expect(status.active && status.neverSeen.map(\.handle) == ["person_0"])
        #expect(status.neverSeenLine == "No posts found yet for @person_0 (Person 0).")
        #expect(status.refreshTitle == "Refresh X (~$0.03 via xAI)")
        #expect(status.lastLine(now: G.t0) == "Last refreshed 2 h ago")
        r.runner.acknowledgeQuiet("Person_0")
        status = r.runner.xStatus(now: G.t0)
        #expect(status.neverSeen.isEmpty && status.neverSeenLine == nil)
        #expect(GrokStateBox.state(r.store).favourites?.people?["person_0"]?.quietRuns == 3, "the check itself is kept")
    }

    @Test func refreshTitleSaysItUsesCredits() {
        #expect(XFavouritesStatus.refreshTitle(costPerRun: nil) == "Refresh X (uses xAI credits)")
        #expect(XFavouritesStatus.refreshTitle(costPerRun: 0) == "Refresh X (uses xAI credits)")
        #expect(XFavouritesStatus.refreshTitle(costPerRun: 0.004) == "Refresh X (~<$0.01 via xAI)")
        #expect(XFavouritesStatus(active: true).lastLine(now: G.t0) == "Not refreshed yet")
    }

    @MainActor @Test func theRefreshXBarShowsOnTheXFilterOnly() {
        let model = SocialModel()
        model.refreshGrokFavourites = { "Refreshed: 0 posts." }
        model.setXStatus(XFavouritesStatus(active: true, costPerRun: 0.02))
        model.category = .all
        #expect(!model.showsRefreshX)
        model.category = .x
        #expect(model.showsRefreshX)
        model.setXStatus(nil)
        #expect(!model.showsRefreshX)
    }

    @MainActor @Test func justQuietDropsTheLineAtOnce() {
        let model = SocialModel()
        var acknowledged: [String] = []
        model.acknowledgeXQuiet = { acknowledged.append($0) }
        model.setXStatus(XFavouritesStatus(active: true, neverSeen: [.init(handle: "BetterCallMehdi", name: "Mehdi")]))
        model.acknowledgeQuiet("bettercallmehdi")
        #expect(acknowledged == ["bettercallmehdi"] && model.xStatus?.neverSeen.isEmpty == true)
    }

    @Test func favouritesIsItsOwnSettingsPane() {
        #expect(SettingsPane.sidebarPanes.contains(.favourites))
        #expect(SettingsPane.favourites.sidebarPane == .favourites && SettingsPane.favourites.title == "Favourites")
        #expect(SettingsPane.favourites.matches("favourite"))
        #expect(SettingsIndex.search("favourite").first?.entry.pane == .favourites)
        #expect(SettingsIndex.search("favorite people").first?.entry.id == "taught.favouritePeople")
        #expect(FavouritesPane.model.contains("Follow brings it in") && FavouritesPane.model.contains("Grok"))
    }
}
