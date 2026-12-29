// Onboarding's Interests step (4 December 2026): topic chips and the reader's own keywords go into the one list
// Settings → You edits, merged without duplicates; Skip leaves it alone; a replay shows what is saved. On fakes only,
// with synthetic topics: no window opens.

import Testing
import Foundation
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct OnboardingInterestsTests {
    static func topic(_ title: String) -> InterestTopic { InterestTopic.named(title)! }

    static func store(interests: [String]) throws -> CounterphaseStore {
        let store = try CounterphaseStore.inMemory()
        try ProfilePreferences.save(ReaderContext(about: ["Keeps bees"], names: ["Ana"], interests: interests), to: store)
        return store
    }

    @Test func sixteenTopicsEachWithASymbolAColourAndAHoverLine() {
        #expect(InterestTopic.all.map(\.title) == ["Tech", "AI", "Science", "Business", "Finance", "Politics", "World news", "Sport",
                                                   "Design", "Health", "Food", "Travel", "Culture", "Gaming", "Climate", "Parenting"])
        #expect(InterestTopic.all.allSatisfy { !$0.symbol.isEmpty && !$0.help.isEmpty && $0.title.count <= 12 })
        #expect(InterestTopic.named(" world NEWS ")?.title == "World news")
    }

    @Test func chosenChipsAndKeywordsAreSavedToSettingsYou() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await h.reach(.interests)
        #expect(f.step == .interests && f.interests.chosen.isEmpty)
        f.interests.toggle(Self.topic("Tech"))
        f.interests.toggle(Self.topic("AI"))
        f.interests.toggle(Self.topic("Sport"))
        f.interests.toggle(Self.topic("Sport"))
        #expect(f.interests.isOn(Self.topic("AI")) && !f.interests.isOn(Self.topic("Sport")), "a second tap turns it off")
        f.interests.type("Formula 1, Swift,")
        #expect(f.interests.own == ["Formula 1", "Swift"] && f.interests.typed.isEmpty, "a comma adds the keyword")
        f.interests.type("sourdough")
        f.interests.submit()
        f.interests.type("ai")
        f.interests.submit()
        f.interests.remove("Swift")
        #expect(f.interests.chosen == ["Tech", "AI", "Formula 1", "sourdough"], "a keyword naming a topic is that topic, once")
        f.interests.type("Local history")      // still in the field: Continue adds it
        await f.next()

        #expect(f.step == .models)
        #expect(ProfilePreferences.load(from: h.store).interests == ["Tech", "AI", "Formula 1", "sourdough", "Local history"])
        #expect(h.profileChanges == 1, "the summaries and feeds hear of it")
        let settings = try SettingsHarness(store: h.store)
        settings.model.reload()
        #expect(settings.model.context.interests == ["Tech", "AI", "Formula 1", "sourdough", "Local history"], "the same list Settings → Learning & You edits")
    }

    @Test func theTopicsCountLeavesOutKeywords() {
        var d = InterestsDraft()
        d.toggle(Self.topic("Tech"))
        d.toggle(Self.topic("Science"))
        d.type("sourdough, swift,")
        #expect(d.chosen.count == 4 && d.topicCount == 2, "the Topics card counts topics; keywords have their own card")
        #expect(d.typed.isEmpty, "the comma leaves nothing in the field")
    }

    @Test func theChoicesMergeIntoWhatIsSavedWithoutDuplicates() async throws {
        let h = try OnboardingHarness(store: Self.store(interests: ["tech", "gardening"]))
        let f = h.flow!
        await h.reach(.interests)
        #expect(f.interests.isOn(Self.topic("Tech")) && f.interests.own == ["gardening"], "what is saved shows chosen")
        f.interests.toggle(Self.topic("Tech"))     // the saved "tech" is the topic, so it toggles off…
        f.interests.toggle(Self.topic("Tech"))     // …and back on
        f.interests.toggle(Self.topic("Climate"))
        f.interests.type("Gardening,")
        await f.next()
        let saved = ProfilePreferences.load(from: h.store)
        #expect(saved.interests == ["tech", "gardening", "Climate"], "the saved spelling and order are kept, new ones added")
        #expect(saved.about == ["Keeps bees"] && saved.names == ["Ana"], "the rest of Settings → Learning & You is kept")
    }

    @Test func removingAChipRemovesTheSavedInterest() async throws {
        let h = try OnboardingHarness(store: Self.store(interests: ["Politics", "chess"]))
        let f = h.flow!
        await h.reach(.interests)
        f.interests.toggle(Self.topic("Politics"))
        f.interests.remove("chess")
        f.interests.toggle(Self.topic("Food"))
        await f.next()
        #expect(ProfilePreferences.load(from: h.store).interests == ["Food"])
    }

    @Test func skippingLeavesTheInterestsUnchanged() async throws {
        let h = try OnboardingHarness(store: Self.store(interests: ["gardening"]))
        let f = h.flow!
        await h.reach(.interests)
        f.interests.toggle(Self.topic("Finance"))
        f.interests.remove("gardening")
        f.interests.type("cricket")
        await f.skipInterests()
        #expect(f.step == .models)
        #expect(ProfilePreferences.load(from: h.store).interests == ["gardening"] && h.profileChanges == 0)
        f.back()
        #expect(f.step == .interests && f.interests.chosen == ["gardening"] && f.interests.typed.isEmpty, "Skip dropped the changes")
        await f.next()
        #expect(f.step == .models && h.profileChanges == 0, "continuing untouched saves nothing")
        await h.reach(.ready)
        #expect(ProfilePreferences.load(from: h.store).interests == ["gardening"])
    }

    @Test func aReplayShowsTheSavedInterestsAndSavesOnlyAtTheEnd() async throws {
        let h = try OnboardingHarness(gliner: true, mode: .replay, store: Self.store(interests: ["Design", "Formula 1"]), folders: .useDefault)
        let f = h.flow!
        await h.reach(.interests)
        #expect(f.interests.isOn(Self.topic("Design")) && !f.interests.isOn(Self.topic("Tech")))
        #expect(f.interests.own == ["Formula 1"])
        f.interests.toggle(Self.topic("Travel"))
        await f.next()
        #expect(f.pendingChanges.contains("Save your interests"))
        #expect(ProfilePreferences.load(from: h.store).interests == ["Design", "Formula 1"], "nothing saved yet")
        f.back()
        await f.skipInterests()
        #expect(!f.pendingChanges.contains("Save your interests"), "Skip takes the save back")
        f.back()
        f.interests.toggle(Self.topic("Travel"))
        await f.next()
        await h.reach(.ready)
        await f.primary()
        #expect(ProfilePreferences.load(from: h.store).interests == ["Design", "Formula 1", "Travel"])
    }

    @Test func theListStopsAtTheMostSettingsKeeps() {
        var d = InterestsDraft(saved: (1...18).map { "keyword \($0)" })
        d.toggle(Self.topic("Tech"))
        d.type("Formula 1,")
        #expect(d.chosen.count == InterestsDraft.limit && d.isFull)
        d.toggle(Self.topic("Food"))
        #expect(!d.isOn(Self.topic("Food")), "a full list takes no more")
        d.type("sourdough")
        d.submit()
        #expect(d.typed == "sourdough" && !d.chosen.contains("sourdough"), "what could not be added stays in the field")
        d.type("chess, sourdough")
        #expect(d.typed == "chess, sourdough", "a refused keyword is not lost")
        d.toggle(Self.topic("Tech"))
        d.submit()
        #expect(d.typed == "sourdough" && d.chosen.last == "chess")
        #expect(InterestsDraft.limit == ReaderContext.limit)
    }

    @Test func blankAndRepeatedKeywordsAreIgnored() {
        var d = InterestsDraft(saved: ["  Swift ", "swift", ""])
        #expect(d.chosen == ["Swift"] && !d.changed, "saved lines are cleaned as Settings cleans them")
        d.type(" , ,")
        d.submit()
        d.type("SWIFT,")
        #expect(d.chosen == ["Swift"] && d.typed.isEmpty && !d.changed)
        d.type(String(repeating: "x", count: 100))
        d.submit()
        #expect(d.chosen.last?.count == 60, "a very long keyword is cut")
    }
}
