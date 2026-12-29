// Companion mode ("Tamagotchi mode", Bonsai/BonsaiPet.swift) and the bonsai's extra seasonal life (0.1.2): the care
// rules and streak, what is kept on disk, the model's actions, Reduce Motion and the no-timer guarantee, and that every
// new picture stays small and inside its tile. Nothing here opens a window.

import Testing
import Foundation
import SwiftUI
@testable import CounterphaseUI

private let day = BonsaiCare.day
private let hour = BonsaiCare.hour
private var utc: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}
/// A wall-clock moment in June 2026 (UTC).
private func at(_ d: Int, _ h: Double) -> Date {
    utc.date(from: DateComponents(year: 2026, month: 6, day: 1))!.addingTimeInterval(Double(d - 1) * day + h * hour)
}
private let t0 = at(3, 9)

@Suite struct BonsaiPetCareTests {
    func fresh() -> BonsaiTree { BonsaiTree(planted: t0, lastWatered: t0, tended: 4) }

    @Test func aWellKeptTreeIsHappyAndEveryMeasureFadesButNeverToNothing() {
        var tree = fresh()
        BonsaiPet.care(.sun, tree: &tree, now: t0, calendar: utc)
        BonsaiPet.care(.trim, tree: &tree, now: t0, calendar: utc)
        let v = BonsaiPet.vitality(tree, now: t0, calendar: utc)
        #expect(v.hydration == 1 && v.sunlight == 1 && v.tidiness == 1)
        #expect(BonsaiPet.mood(tree, now: t0, calendar: utc) == .happy)
        // Half a waking day on, the sun has faded part way.
        let later = BonsaiPet.vitality(tree, now: t0.addingTimeInterval(6 * hour), calendar: utc)
        #expect(later.sunlight < 0.7 && later.sunlight > BonsaiPet.floor)
        // A month away: dull, never dead.
        let away = BonsaiPet.vitality(tree, now: t0.addingTimeInterval(30 * day), calendar: utc)
        #expect(away.hydration >= BonsaiPet.floor && away.sunlight == BonsaiPet.floor && away.tidiness == BonsaiPet.floor)
        #expect(BonsaiPet.mood(tree, now: at(33, 14), calendar: utc) == .thirsty, "the drink is wanted most")
    }

    @Test func eachMoodHasItsCause() {
        var tree = fresh()
        BonsaiPet.care(.trim, tree: &tree, now: t0, calendar: utc)
        // Watered and trimmed but no sun for a long waking day: it would like some sun.
        tree.lastWatered = at(3, 19)
        #expect(BonsaiPet.mood(tree, now: at(3, 19.5), calendar: utc) == .wanting)
        #expect(BonsaiPet.wants(BonsaiPet.vitality(tree, now: at(3, 19.5), calendar: utc)) == .sun)
        // At night it sleeps, whatever else.
        #expect(BonsaiPet.mood(tree, now: at(3, 23.5), calendar: utc) == .sleepy)
        // Fully sunned and trimmed but dry for a day: thirsty.
        var dry = BonsaiTree(planted: at(1, 9), lastWatered: at(1, 9), tended: 4)
        BonsaiPet.care(.sun, tree: &dry, now: at(2, 15), calendar: utc)
        BonsaiPet.care(.trim, tree: &dry, now: at(2, 15), calendar: utc)
        #expect(BonsaiPet.mood(dry, now: at(2, 15), calendar: utc) == .thirsty)
    }

    @Test func aMistFreshensItForAFewHours() {
        var tree = BonsaiTree(planted: t0, lastWatered: t0, tended: 4)
        let thirsty = t0.addingTimeInterval(6 * hour)
        let before = BonsaiPet.vitality(tree, now: thirsty, calendar: utc).hydration
        #expect(before < 1)
        let result = BonsaiPet.care(.mist, tree: &tree, now: thirsty, calendar: utc)
        #expect(result.before == before)
        let after = BonsaiPet.vitality(tree, now: thirsty, calendar: utc).hydration
        #expect(after > before && after <= 1)
        #expect(tree.lastWatered == t0, "a mist is not a drink")
        let gone = thirsty.addingTimeInterval(BonsaiPet.mistHours * hour + 60)
        #expect(BonsaiPet.vitality(tree, now: gone, calendar: utc).hydration == max(BonsaiPet.floor, 1 - 0.8 * BonsaiCare.droop(tree, now: gone, calendar: utc)))
    }

    @Test func onlyADrinkGrowsIt() {
        var tree = BonsaiTree(planted: t0.addingTimeInterval(-3 * day), lastWatered: t0.addingTimeInterval(-day), tended: 2)
        for action in [BonsaiCareAction.mist, .trim, .sun] {
            BonsaiPet.care(action, tree: &tree, now: t0, calendar: utc)
        }
        #expect(tree.tended == 2 && tree.lastWatered == t0.addingTimeInterval(-day))
        let drink = BonsaiPet.care(.water, tree: &tree, now: t0, calendar: utc)
        #expect(tree.tended == 3 && drink.watering?.grew == true && tree.lastWatered == t0)
    }

    @Test func theStreakCountsDaysInARowAndRestartsGently() {
        var tree = fresh()
        #expect(BonsaiPet.care(.water, tree: &tree, now: at(3, 9), calendar: utc).streakAfter == 1)
        #expect(BonsaiPet.care(.mist, tree: &tree, now: at(3, 18), calendar: utc).newDay == false, "once a day")
        #expect(BonsaiPet.care(.sun, tree: &tree, now: at(4, 8.5), calendar: utc).streakAfter == 2)
        #expect(BonsaiPet.care(.trim, tree: &tree, now: at(5, 23.9), calendar: utc).streakAfter == 3)
        let gap = BonsaiPet.care(.water, tree: &tree, now: at(8, 10), calendar: utc)
        #expect(gap.streakBefore == 3 && gap.streakAfter == 1, "a gap starts again at one, never below")
        #expect(tree.pet?.bestStreak == 3)
        #expect(BonsaiPet.care(.water, tree: &tree, now: at(6, 10), calendar: utc).streakAfter == 1, "a clock set back starts again")
    }

    @Test func recordsReadOldAndNew() throws {
        // Off: the calm record is written exactly as before (no companion key).
        let calm = try JSONEncoder().encode(BonsaiPreferences(enabled: true, style: .maple, offerAnswered: true))
        #expect(!String(decoding: calm, as: UTF8.self).contains("companion"))
        #expect(try JSONDecoder().decode(BonsaiPreferences.self, from: calm).pet == false)
        let on = try JSONDecoder().decode(BonsaiPreferences.self, from: JSONEncoder().encode(BonsaiPreferences(enabled: true, pet: true)))
        #expect(on.pet)
        let old = Data(#"{"enabled":true,"style":"cherry","offerAnswered":true}"#.utf8)
        #expect(try JSONDecoder().decode(BonsaiPreferences.self, from: old).pet == false)

        // A tree from before companion mode reads with no pet record; one with it round-trips through the garden.
        let oldTree = Data(#"{"planted":0,"tended":3}"#.utf8)
        #expect(try JSONDecoder().decode(BonsaiTree.self, from: oldTree).pet == nil)
        var tree = fresh()
        BonsaiPet.care(.sun, tree: &tree, now: t0, calendar: utc)
        var garden = BonsaiGarden()
        garden[.juniper] = tree
        let back = try JSONDecoder().decode(BonsaiGarden.self, from: JSONEncoder().encode(garden))
        #expect(back[.juniper] == tree && back[.juniper]?.pet?.streak == 1 && back[.juniper]?.pet?.lastSunned == t0)
        // A damaged pet record does not lose the tree.
        let damaged = Data(#"{"planted":0,"tended":3,"pet":{"streak":"lots"}}"#.utf8)
        let read = try JSONDecoder().decode(BonsaiTree.self, from: damaged)
        #expect(read.tended == 3 && (read.pet?.streak ?? 0) == 0)
    }

    @Test func switchingPlantsTakesTheCompanionRecordAlong() {
        var garden = BonsaiGarden()
        var tree = fresh()
        BonsaiPet.care(.trim, tree: &tree, now: t0, calendar: utc)
        garden[.maple] = tree
        garden.carry(from: .maple, to: .cherry)
        #expect(garden[.cherry]?.pet == tree.pet)
    }

    @Test func theWords() {
        #expect(BonsaiText.petLine(.happy, streak: 1) == "Happy")
        #expect(BonsaiText.petLine(.thirsty, streak: 4) == "Thirsty · 4 days in a row")
        #expect(BonsaiText.petLine(.wanting, wants: .trim, streak: 1) == "Would like a trim")
        #expect(BonsaiText.petLine(.wanting, wants: .sun, streak: 1) == "Would like some sun")
        #expect(BonsaiText.petValue(.wanting, wants: .trim) == "Would like a trim.")
        let plain = BonsaiCareResult(action: .mist, watering: nil, before: 0.5, streakBefore: 1, streakAfter: 1)
        #expect(BonsaiText.petNote(plain, animated: true) == nil)
        #expect(BonsaiText.petNote(plain, animated: false) == "Misted", "a word stands in for the picture")
        let third = BonsaiCareResult(action: .sun, watering: nil, before: 0.5, streakBefore: 2, streakAfter: 3)
        #expect(BonsaiText.petNote(third, animated: true) == "3 days in a row")
        for action in BonsaiCareAction.allCases {
            #expect(NSImage(systemSymbolName: action.symbol, accessibilityDescription: nil) != nil, "\(action.symbol)")
        }
    }
}

@MainActor @Suite struct BonsaiPetModelTests {
    final class Saved {
        var gardens: [BonsaiGarden] = []
        var prefs: [BonsaiPreferences] = []
    }

    func model(_ prefs: BonsaiPreferences, garden: BonsaiGarden = BonsaiGarden()) -> (BonsaiModel, Saved, (Double) -> Void) {
        let m = BonsaiModel()
        let saved = Saved()
        var date = t0
        m.now = { date }
        m.calendar = utc
        m.tidies = false
        m.saveGarden = { saved.gardens.append($0) }
        m.savePreferences = { saved.prefs.append($0) }
        m.load(preferences: prefs, garden: garden)
        return (m, saved, { date = date.addingTimeInterval($0 * hour) })
    }

    @Test func offByDefaultTheCalmTreeIsUntouched() {
        let (m, saved, _) = model(BonsaiPreferences(enabled: true, style: .maple))
        #expect(!m.preferences.pet && !m.petShowing)
        let before = saved.gardens.count
        for action in [BonsaiCareAction.mist, .trim, .sun] { #expect(m.care(action) == nil) }
        #expect(saved.gardens.count == before, "nothing is saved for care companion mode is not on for")
        let scene = m.scene(at: t0, dark: false)
        #expect(scene.pet == nil && scene.care == nil && !scene.carePop)
        m.water()
        let drinking = m.scene(at: t0.addingTimeInterval(0.5), dark: false)
        #expect(drinking.care == nil && !drinking.carePop, "a plain drink, as before")
        #expect(m.tree?.pet == nil, "no companion record until it is used")
        #expect(m.care(.water)?.watering != nil, "the bar's Water is the same drink")
    }

    @Test func switchingItOnAddsTheFaceAndTheActionsAndIsSaved() {
        let (m, saved, later) = model(BonsaiPreferences(enabled: true, style: .cherry))
        m.setPet(true)
        #expect(saved.prefs.last?.pet == true && m.petShowing)
        #expect(m.scene(at: t0, dark: false).pet != nil)
        later(1)
        let result = m.care(.mist)
        #expect(result?.action == .mist && result?.streakAfter == 1)
        #expect(saved.gardens.last?[.cherry]?.pet?.lastMisted == t0.addingTimeInterval(hour))
        #expect(m.pour?.action == .mist && m.pour?.pet == true)
        let burst = m.scene(at: t0.addingTimeInterval(hour + 0.9), dark: false)
        #expect(burst.care == .mist && burst.carePop && burst.pour != nil)
        #expect(m.streak == 1)
        // A click on the tree is the same drink, counted towards the streak.
        m.finishPour()
        later(24)
        m.water()
        #expect(m.streak == 2 && m.pour?.action == .water && m.pour?.pet == true)
        #expect(m.value().hasSuffix("Happy.") || m.value().hasSuffix("Content.") || m.value().contains("Would like"))
        // Off again: the record stays for next time, the face goes.
        m.setPet(false)
        #expect(saved.prefs.last?.pet == false && m.tree?.pet?.streak == 2)
        #expect(m.scene(at: t0.addingTimeInterval(30 * hour), dark: false).pet == nil)
    }

    @Test func reduceMotionShowsAWordAndStartsNothing() {
        let (m, _, _) = model(BonsaiPreferences(enabled: true, style: .juniper, pet: true))
        for action in BonsaiCareAction.allCases {
            m.clearNote()
            #expect(m.care(action, animated: false) != nil)
            #expect(m.pour == nil && !m.pouring, "\(action): no burst")
            #expect(m.note == action.done || m.note == "A new branch")
        }
    }

    @Test func noTimerRunsForItHeldStill() {
        // Companion mode adds nothing to the timeline: held still, an hour is still six looks on the ten-minute marks,
        // and the care bar reads the clock only when drawn.
        let (m, _, _) = model(BonsaiPreferences(enabled: true, style: .maple, pet: true))
        m.care(.sun, animated: false)
        let start = Date(timeIntervalSinceReferenceDate: 800_000_000 + 37)
        for still in [BonsaiConditions(reduceMotion: true), BonsaiConditions(lowPower: true), BonsaiConditions(windowActive: false),
                      BonsaiConditions(visible: false), BonsaiConditions(staticRendering: true)] {
            var ticks = BonsaiTicks(from: start, conditions: still, pouring: m.pouring, style: .maple, weather: BonsaiWeather(sky: .clear), calendar: utc)
            var seen: [Date] = []
            while let t = ticks.next(), t < start.addingTimeInterval(3600) { seen.append(t) }
            #expect(seen.count == 7, "\(still)")
            #expect(BonsaiMotion.interval(still, pouring: m.pouring) == BonsaiMotion.still)
            // Not even an animated care moves a held-still tree under Reduce Motion or Low Power Mode.
            if still.reduceMotion || still.lowPower { #expect(!BonsaiMotion.pours(still)) }
        }
        // The face and the sparkles are part of the still picture: nothing in the air for them.
        let scene = m.scene(at: t0, dark: false)
        #expect(scene.pet != nil && !BonsaiArt.hasAir(scene))
        #expect(BonsaiArt.shapes(scene, part: .air).isEmpty)
    }
}

@Suite struct BonsaiLifeTests {
    static let tile = CGRect(origin: .zero, size: BonsaiArt.space).insetBy(dx: -1, dy: -1)

    func check(_ scene: BonsaiScene, _ what: String) {
        let shapes = BonsaiArt.shapes(scene)
        #expect(shapes.count > 10 && shapes.count < 80, "\(what): \(shapes.count)")
        for s in shapes where !s.path.isEmpty {
            let b = s.path.boundingRect
            #expect(b.origin.x.isFinite && b.origin.y.isFinite && b.width.isFinite && b.height.isFinite)
            #expect(Self.tile.contains(b), "\(what): \(b)")
            #expect(s.color.a >= 0 && s.color.a <= 1)
        }
    }

    @Test func everyCompanionPictureIsSmallAndStaysInItsTile() {
        for style in BonsaiStyle.allCases {
            for mood in BonsaiPetMood.allCases {
                for growth in [0.0, 3, 6] {
                    for dark in [false, true] {
                        check(BonsaiScene(style: style, growth: growth, droop: mood == .thirsty ? 0.8 : 0, dark: dark,
                                          pet: BonsaiPetLook(mood: mood, vitality: 0.9)), "\(style) \(mood)")
                        for action in BonsaiCareAction.allCases {
                            for w in [0.05, 0.3, 0.55, 0.8, 0.97] {
                                check(BonsaiScene(style: style, growth: growth, dark: dark, pour: w, pet: BonsaiPetLook(mood: mood, vitality: 0.9),
                                                  care: action, carePop: true), "\(style) \(mood) \(action) \(w)")
                            }
                        }
                    }
                }
            }
        }
    }

    @Test func theFaceAndSparklesAreStillAndOnlyInCompanionMode() {
        for style in BonsaiStyle.allCases {
            let calm = BonsaiScene(style: style)
            let happy = BonsaiScene(style: style, pet: BonsaiPetLook(mood: .happy, vitality: 1))
            let content = BonsaiScene(style: style, pet: BonsaiPetLook(mood: .content, vitality: 0.6))
            #expect(BonsaiArt.shapes(happy, part: .ground).count > BonsaiArt.shapes(calm, part: .ground).count, "a face")
            #expect(BonsaiArt.shapes(happy, part: .tree).count == BonsaiArt.shapes(calm, part: .tree).count + 1, "sparkles")
            #expect(BonsaiArt.shapes(content, part: .tree).count == BonsaiArt.shapes(calm, part: .tree).count, "no sparkles unless happy")
        }
    }

    @Test func eachCareActionShowsItsOwnBurst() {
        for action in BonsaiCareAction.allCases {
            let scene = BonsaiScene(style: .maple, growth: 4, pour: 0.6, care: action, carePop: true)
            let air = BonsaiArt.shapes(scene, part: .air).filter { !$0.path.isEmpty && $0.color.a > 0.01 }
            #expect(!air.isEmpty, "\(action)")
            // Only a drink rings the soil.
            let rings = BonsaiArt.shapes(scene, part: .ground).filter { $0.line != nil }
            #expect(rings.isEmpty == (action != .water), "\(action)")
        }
    }

    @Test func aDrinkRipplesTheSoilAndThePerksUpLeaves() {
        let calm = BonsaiScene(style: .juniper, growth: 4)
        let landing = BonsaiScene(style: .juniper, growth: 4, pour: 0.6)
        #expect(BonsaiArt.shapes(landing, part: .ground).filter { $0.line != nil }.count == 1, "one delicate stroke of rings")
        #expect(BonsaiArt.shapes(calm, part: .ground).allSatisfy { $0.line == nil })
        let perking = BonsaiArt.shapes(BonsaiScene(style: .juniper, growth: 4, pour: 0.8), part: .air)
        let early = BonsaiArt.shapes(BonsaiScene(style: .juniper, growth: 4, pour: 0.3), part: .air)
        #expect(perking.count > 0 && early.count > 0)
    }

    @Test func springBudsOnTheMapleAndJuniperOnly() {
        for style in BonsaiStyle.allCases {
            let spring = BonsaiArt.shapes(BonsaiScene(style: style, growth: 4, year: 0.27), part: .tree).count
            let summer = BonsaiArt.shapes(BonsaiScene(style: style, growth: 4, year: 0.55), part: .tree).count
            #expect(spring == summer + (style == .cherry ? 0 : 1), "\(style)")
        }
        // A droopy tree's buds are fainter (they are the last thing drawn on the tree).
        let fresh = BonsaiArt.shapes(BonsaiScene(style: .maple, growth: 4, year: 0.27), part: .tree).last!.color.a
        let droopy = BonsaiArt.shapes(BonsaiScene(style: .maple, growth: 4, droop: 1, year: 0.27), part: .tree).last!.color.a
        #expect(droopy < fresh * 0.5)
    }

    @Test func aBirdPerchesAMomentAndIsAFewFills() {
        for style in BonsaiStyle.allCases {
            let still = BonsaiScene(style: style, growth: 5)
            let rests = [0.4, 0.5].map { u -> CGRect in
                var s = still
                s.air = BonsaiAir(kind: .bird, seed: 2, time: u * BonsaiEventKind.bird.length)
                let shapes = BonsaiArt.shapes(s, part: .air)
                #expect(shapes.count <= 3)
                return shapes[0].path.boundingRect
            }
            #expect(abs(rests[0].midX - rests[1].midX) < 1.5 && abs(rests[0].midY - rests[1].midY) < 2, "\(style): it sits")
        }
    }

    @Test func firefliesOnAWarmDuskNeverAtDawnOrInWinter() {
        func w(day: Double, year: Double, evening: Bool, _ sky: BonsaiSky? = nil) -> Double {
            BonsaiEvents.weights(BonsaiEvents.Setting(style: .maple, day: day, year: year, weather: sky.map { BonsaiWeather(sky: $0) }, evening: evening))[.firefly] ?? 0
        }
        #expect(w(day: 0.5, year: 0.5, evening: true) > 0)
        #expect(w(day: 0.5, year: 0.5, evening: false) == 0, "dawn")
        #expect(w(day: 0.5, year: 0.95, evening: true) == 0, "winter")
        #expect(w(day: 0.5, year: 0.5, evening: true, .rain) == 0, "rain")
        // The clock says which: a summer evening slot is an evening one.
        let slot = BonsaiEvents.slot(of: at(3, 20))
        #expect(BonsaiEvents.setting(slot: slot, style: .maple, weather: nil, calendar: utc).evening)
        #expect(!BonsaiEvents.setting(slot: BonsaiEvents.slot(of: at(3, 6)), style: .maple, weather: nil, calendar: utc).evening)
    }
}

@MainActor @Suite struct BonsaiPetSettingsTests {
    /// Companion mode is switched in the panel; changing the plant in Settings keeps it on.
    @Test func settingsKeepsCompanionModeWhenItChangesThePlant() throws {
        let h = try SettingsHarness()
        _ = h.model
        try h.store.setSetting(BonsaiPreferences.key, json: BonsaiPreferences(enabled: true, style: .maple, offerAnswered: true, pet: true))
        h.model.bonsai.style = .cherry
        let stored = try #require(try h.store.setting(BonsaiPreferences.key, as: BonsaiPreferences.self))
        #expect(stored.pet && stored.style == .cherry)
    }
}
