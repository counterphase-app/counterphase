// The bonsai in the side panel's Bonsai section: its state (a drink every few hours, wilting through the day, growth,
// the one plant and the move from three, what is kept on disk), the section's states (hidden, not planted, growing) and
// the size it is drawn at, the rules for when it moves (Reduce Motion, Low Power Mode, an inactive or hidden window),
// what passes in the air and how rarely, the weather it takes from the Brief, the words on hover, and the cost of a
// frame. Nothing here opens a window.

import Testing
import Foundation
import SwiftUI
import CoreGraphics
import CounterphaseStore
@testable import CounterphaseUI

private let day = BonsaiCare.day
private let hour = BonsaiCare.hour
private var utc: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}
/// A wall-clock moment in June 2026 (UTC): day 1 is a Monday.
private func at(_ d: Int, _ h: Double) -> Date {
    utc.date(from: DateComponents(year: 2026, month: 6, day: 1))!.addingTimeInterval(Double(d - 1) * day + h * hour)
}
private let t0 = at(3, 9)
private func after(_ days: Double) -> Date { t0.addingTimeInterval(days * day) }
private func close(_ a: Double, _ b: Double, _ eps: Double = 1e-9) -> Bool { abs(a - b) < eps }

@Suite struct BonsaiCareTests {
    @Test func aDrinkLastsAFewHoursThenItDroopsThroughTheDay() {
        let cal = utc
        var tree = BonsaiTree(planted: at(1, 8))
        BonsaiCare.water(&tree, now: at(1, 8), calendar: cal)
        // Fresh through the morning.
        #expect(BonsaiCare.droop(tree, now: at(1, 9), calendar: cal) == 0)
        #expect(BonsaiCare.droop(tree, now: at(1, 11.5), calendar: cal) == 0)
        #expect(BonsaiCare.mood(tree, now: at(1, 11.4), calendar: cal) == .fresh)
        // Then a little thirsty, drooping gradually.
        #expect(BonsaiCare.mood(tree, now: at(1, 12), calendar: cal) == .thirsty)
        #expect(close(BonsaiCare.droop(tree, now: at(1, 13.75), calendar: cal), 0.25))
        #expect(close(BonsaiCare.droop(tree, now: at(1, 16), calendar: cal), 0.5))
        #expect(BonsaiCare.mood(tree, now: at(1, 16), calendar: cal) == .droopy)
        #expect(close(BonsaiCare.droop(tree, now: at(1, 19), calendar: cal), 0.75))
        // It only ever gets worse as the day goes on, and never past "a bit droopy".
        var last = 0.0
        for h in stride(from: 8.0, through: 20, by: 0.25) {
            let d = BonsaiCare.droop(tree, now: at(1, h), calendar: cal)
            #expect(d >= last && d <= 1)
            last = d
        }
        #expect(last > 0.8 && last < 1, "by the evening it is droopy, not finished")
    }

    @Test func aFewDrinksADayKeepItFresh() {
        let cal = utc
        var tree = BonsaiTree(planted: at(1, 8))
        for d in 1...3 {
            for h in [8.5, 11.5, 14.5, 17.5] {
                #expect(BonsaiCare.mood(tree, now: at(d, h), calendar: cal) == .fresh, "day \(d) at \(h)")
                BonsaiCare.water(&tree, now: at(d, h), calendar: cal)
            }
        }
        #expect(BonsaiCare.freshHours >= 3 && BonsaiCare.freshHours <= 4)
    }

    @Test func theNightDoesNotCount() {
        let cal = utc
        let evening = BonsaiTree(planted: at(1, 8), lastWatered: at(1, 18))
        #expect(close(BonsaiCare.thirst(evening, now: at(1, 20), calendar: cal), 2))
        #expect(close(BonsaiCare.thirst(evening, now: at(2, 3), calendar: cal), 2), "asleep")
        #expect(close(BonsaiCare.thirst(evening, now: at(2, 8), calendar: cal), 2), "in the morning it is as you left it")
        #expect(BonsaiCare.mood(evening, now: at(2, 9), calendar: cal) == .fresh)
        #expect(BonsaiCare.mood(evening, now: at(2, 9.75), calendar: cal) == .thirsty)
        // A drink late at night lasts the morning.
        let late = BonsaiTree(planted: at(1, 8), lastWatered: at(1, 23))
        #expect(BonsaiCare.thirst(late, now: at(2, 8), calendar: cal) == 0)
        #expect(BonsaiCare.mood(late, now: at(2, 11), calendar: cal) == .fresh)
        // Left thirsty in the afternoon: no worse at dawn than at dusk.
        let afternoon = BonsaiTree(planted: at(1, 8), lastWatered: at(1, 12))
        #expect(BonsaiCare.droop(afternoon, now: at(1, 20), calendar: cal) == BonsaiCare.droop(afternoon, now: at(2, 8), calendar: cal))
        // By the wall clock where you are.
        var zurich = utc
        zurich.timeZone = TimeZone(identifier: "Europe/Zurich")!
        let dusk = zurich.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 20))!
        let dawn = zurich.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: 8))!
        #expect(BonsaiCare.waking(from: dusk, to: dawn, calendar: zurich) == 0)
        #expect(BonsaiCare.waking(from: dusk.addingTimeInterval(-hour), to: dawn.addingTimeInterval(2 * hour), calendar: zurich) == 3 * hour)
    }

    @Test func wakingHoursOverLongerSpans() {
        let cal = utc
        #expect(BonsaiCare.waking(from: at(1, 8), to: at(1, 20), calendar: cal) == 12 * hour)
        #expect(BonsaiCare.waking(from: at(5, 17), to: at(8, 9), calendar: cal) == 28 * hour, "Friday five o'clock to Monday nine")
        #expect(BonsaiCare.waking(from: at(1, 0), to: at(4, 0), calendar: cal) == 36 * hour)
        #expect(BonsaiCare.waking(from: at(1, 9), to: at(31, 9), calendar: cal) == 15 * day, "a long absence: half of it is night")
        #expect(BonsaiCare.waking(from: at(2, 9), to: at(1, 9), calendar: cal) == 0)
        // A clock change does not break it: the night of 28–29 March 2026 in Zurich is an hour short.
        var zurich = utc
        zurich.timeZone = TimeZone(identifier: "Europe/Zurich")!
        let a = zurich.date(from: DateComponents(year: 2026, month: 3, day: 28, hour: 18))!
        let b = zurich.date(from: DateComponents(year: 2026, month: 3, day: 29, hour: 10))!
        #expect(BonsaiCare.waking(from: a, to: b, calendar: zurich) == 4 * hour)
    }

    @Test func itNeverGetsWorseThanABitDroopy() {
        let cal = utc
        var tree = BonsaiTree(planted: t0)
        BonsaiCare.water(&tree, now: t0, calendar: cal)
        #expect(BonsaiCare.droop(tree, now: after(3), calendar: cal) == 1)
        #expect(BonsaiCare.droop(tree, now: after(400), calendar: cal) == 1, "a year away looks like a weekend")
        #expect(BonsaiCare.mood(tree, now: after(400), calendar: cal) == .droopy, "there is no dead")
        #expect(BonsaiCare.droop(hours: 14) == 1 && BonsaiCare.droop(hours: 1e9) == 1)
        let grown = BonsaiTree(planted: t0, lastWatered: t0, tended: 20)
        #expect(BonsaiCare.stage(grown) == 3)
        #expect(BonsaiCare.growth(grown) == BonsaiCare.growth(BonsaiTree(planted: t0, lastWatered: after(-300), tended: 20)),
                "growth does not depend on when it last drank: neglect takes nothing back")
    }

    @Test func wateringBringsItBack() {
        let cal = utc
        var tree = BonsaiTree(planted: t0, lastWatered: t0, tended: 10)
        let result = BonsaiCare.water(&tree, now: after(20), calendar: cal)
        #expect(result.droopBefore == 1)
        #expect(BonsaiCare.droop(tree, now: after(20), calendar: cal) == 0)
        #expect(BonsaiCare.mood(tree, now: after(20).addingTimeInterval(2 * hour), calendar: cal) == .fresh)
        #expect(tree.lastWatered == after(20))
    }

    @Test func neverWateredCountsFromPlanting() {
        let cal = utc
        let tree = BonsaiTree(planted: at(1, 9))
        #expect(BonsaiCare.droop(tree, now: at(1, 12), calendar: cal) == 0)
        #expect(close(BonsaiCare.droop(tree, now: at(1, 17), calendar: cal), 0.5))
    }

    @Test func aClockSetBackDoesNoHarm() {
        let cal = utc
        var tree = BonsaiTree(planted: t0, lastWatered: after(5), tended: 4)
        #expect(BonsaiCare.droop(tree, now: t0, calendar: cal) == 0)
        BonsaiCare.water(&tree, now: t0, calendar: cal)
        #expect(tree.tended == 4)
        #expect(tree.lastWatered == t0)
    }

    @Test func growthComesFromWeeksOfCare() {
        let cal = utc
        var tree = BonsaiTree(planted: at(1, 9))
        #expect(BonsaiCare.stage(tree) == 0)
        // Three drinks a day for three weeks.
        var grew = 0
        for d in 1...22 {
            for h in [9.0, 13, 17] where !(d == 1 && h == 9) {
                if BonsaiCare.water(&tree, now: at(d, h), calendar: cal).grew { grew += 1 }
            }
        }
        #expect(close(tree.tended, 21 + 8.0 / 24, 1e-6), "the days it was looked after")
        #expect(BonsaiCare.stage(tree) == 3, "3, 8 and 15 days of care are behind it")
        #expect(grew == 3, "each new branch is reported once")
        #expect(BonsaiCare.growth(tree) > 3 && BonsaiCare.growth(tree) < 4)
    }

    @Test func threeADayAndOnceADayGrowAlike() {
        let cal = utc
        var often = BonsaiTree(planted: at(1, 9)), daily = BonsaiTree(planted: at(1, 9))
        for d in 1...29 {
            for h in [13.0, 17] { BonsaiCare.water(&often, now: at(d, h), calendar: cal) }
            BonsaiCare.water(&often, now: at(d + 1, 9), calendar: cal)
            BonsaiCare.water(&daily, now: at(d + 1, 9), calendar: cal)
        }
        #expect(close(often.tended, 29, 1e-6))
        #expect(close(daily.tended, 29, 1e-6), "one drink a day earns the whole day")
    }

    @Test func clickingTwiceAddsNothingAndAnAbsenceCostsOnlyTheDaysMissed() {
        let cal = utc
        var tree = BonsaiTree(planted: t0, lastWatered: t0, tended: 5)
        BonsaiCare.water(&tree, now: after(0.5), calendar: cal)
        let once = tree.tended
        BonsaiCare.water(&tree, now: after(0.5), calendar: cal)
        BonsaiCare.water(&tree, now: after(0.5).addingTimeInterval(2), calendar: cal)
        #expect(tree.tended - once < 0.001)
        // A month away: the drink on return counts as one day, no more, and nothing is lost.
        BonsaiCare.water(&tree, now: after(31), calendar: cal)
        #expect(close(tree.tended, once + 1, 0.001))
    }

    @Test func growthStopsFullGrown() {
        var tree = BonsaiTree(planted: t0, lastWatered: t0, tended: 500)
        #expect(BonsaiCare.stage(tree) == BonsaiCare.maxStage)
        #expect(BonsaiCare.growth(tree) == Double(BonsaiCare.maxStage))
        let more = BonsaiCare.water(&tree, now: after(2), calendar: utc)
        #expect(!more.grew)
        #expect(BonsaiCare.stages == BonsaiCare.stages.sorted())
    }

    @Test func soilIsDampWhileADrinkLasts() {
        let tree = BonsaiTree(planted: t0, lastWatered: t0)
        #expect(BonsaiCare.wet(tree, now: t0) == 1)
        #expect(BonsaiCare.wet(tree, now: t0.addingTimeInterval(2 * hour)) == 0.5)
        #expect(BonsaiCare.wet(tree, now: t0.addingTimeInterval(5 * hour)) == 0)
        #expect(BonsaiCare.wet(BonsaiTree(planted: t0), now: t0) == 0)
    }
}

@Suite struct BonsaiPreferencesTests {
    @Test func notPlantedByDefaultWithOnePlant() {
        let p = BonsaiPreferences()
        #expect(!p.enabled)
        #expect(p.growing == nil)
        #expect(p.style == .juniper)
        #expect(BonsaiStyle.allCases.count == 3)
        #expect(BonsaiPreferences(enabled: true, style: .cherry).growing == .cherry)
    }

    @Test func aRecordFromWhenThereWereThreeTreesBecomesOne() throws {
        let decoder = JSONDecoder()
        // The first version kept `styles`: any one to three of them, in shelf order.
        let three = try decoder.decode(BonsaiPreferences.self, from: Data(#"{"enabled":true,"styles":["juniper","maple","cherry"],"offerAnswered":true}"#.utf8))
        #expect(three.enabled && three.style == .juniper, "the first of the three")
        #expect(three.offerAnswered)
        let two = try decoder.decode(BonsaiPreferences.self, from: Data(#"{"enabled":true,"styles":["cherry","maple"]}"#.utf8))
        #expect(two.style == .maple, "shelf order, as it was shown: the maple stood above the cherry")
        let one = try decoder.decode(BonsaiPreferences.self, from: Data(#"{"enabled":false,"styles":["cherry"],"offerShown":1000}"#.utf8))
        #expect(one.style == .cherry && !one.enabled && one.offerShown != nil)
        // Once chosen here, `style` wins over the old list.
        let both = try decoder.decode(BonsaiPreferences.self, from: Data(#"{"enabled":true,"style":"cherry","styles":["juniper"]}"#.utf8))
        #expect(both.style == .cherry)
    }

    @Test func theNewRecordStillReadsInTheFirstVersion() throws {
        let data = try JSONEncoder().encode(BonsaiPreferences(enabled: true, style: .maple))
        let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(json["styles"] as? [String] == ["maple"], "an older build shows the same one tree")
        #expect(json["style"] as? String == "maple")
        #expect(json["size"] == nil && json["spot"] == nil, "the Brief's size and place are no longer kept")
        #expect(try JSONDecoder().decode(BonsaiPreferences.self, from: data) == BonsaiPreferences(enabled: true, style: .maple))
    }

    @Test func aRecordFromTheBriefStillReads() throws {
        // What the Brief's gutter version wrote: a size and a place, now passed over.
        let brief = try JSONDecoder().decode(BonsaiPreferences.self,
                                             from: Data(#"{"enabled":true,"style":"cherry","styles":["cherry"],"size":3.8,"spot":{"side":"left","level":"bottom"},"offerShown":1000,"offerAnswered":true}"#.utf8))
        #expect(brief == BonsaiPreferences(enabled: true, style: .cherry, offerShown: Date(timeIntervalSinceReferenceDate: 1000), offerAnswered: true))
    }

    @Test func recordsSurviveTheStore() throws {
        let store = try CounterphaseStore.inMemory()
        var garden = BonsaiGarden()
        garden.plant(.maple, at: t0)
        var maple = try #require(garden[.maple])
        BonsaiCare.water(&maple, now: after(2), calendar: utc)
        garden[.maple] = maple
        let prefs = BonsaiPreferences(enabled: true, style: .maple, offerShown: t0, offerAnswered: true)
        try store.setSetting(BonsaiGarden.key, json: garden)
        try store.setSetting(BonsaiPreferences.key, json: prefs)
        #expect(try store.setting(BonsaiGarden.key, as: BonsaiGarden.self) == garden)
        #expect(try store.setting(BonsaiPreferences.key, as: BonsaiPreferences.self) == prefs)
        let raw = try #require(try store.setting(BonsaiGarden.key))
        #expect(raw.utf8.count < 400, "tiny: two dates and a number a tree")
        #expect(try #require(try store.setting(BonsaiPreferences.key)).utf8.count < 300)
    }

    @Test func olderAndNewerRecordsStillRead() throws {
        let decoder = JSONDecoder()
        let empty = try decoder.decode(BonsaiPreferences.self, from: Data("{}".utf8))
        #expect(empty == BonsaiPreferences())
        let newer = try decoder.decode(BonsaiPreferences.self, from: Data(#"{"enabled":true,"style":"ginkgo","styles":["ginkgo","maple"],"mood":"sunny","spot":{"side":"roof","level":"upper"}}"#.utf8))
        #expect(newer.growing == .maple, "a plant this build does not know is passed over")
        let odd = try decoder.decode(BonsaiPreferences.self, from: Data(#"{"spot":"left","size":"big","enabled":"yes"}"#.utf8))
        #expect(odd == BonsaiPreferences())
        let garden = try decoder.decode(BonsaiGarden.self, from: Data(#"{"trees":{"ginkgo":{"planted":1,"tended":2},"maple":{"tended":-4}}}"#.utf8))
        #expect(garden.trees["ginkgo"]?.tended == 2, "and its tree is kept for the build that does")
        #expect(garden[.maple]?.tended == 0)
        #expect(try decoder.decode(BonsaiGarden.self, from: Data("{}".utf8)) == BonsaiGarden())
    }

    @Test func aPlantYouSwitchAwayFromKeepsItsRecordAndYourCareGoesWithYou() {
        var garden = BonsaiGarden()
        let first = garden.plant(.juniper, at: t0)
        #expect(first)
        garden[.juniper]?.tended = 20
        garden[.juniper]?.lastWatered = after(19)
        let again = garden.plant(.juniper, at: after(30))
        #expect(!again, "already potted")
        #expect(garden[.juniper]?.tended == 20)
        // Switching: the cherry starts as grown as the juniper was, and was watered when it was.
        let carried = garden.carry(from: .juniper, to: .cherry)
        #expect(carried)
        #expect(garden[.cherry] == BonsaiTree(planted: t0, lastWatered: after(19), tended: 20))
        #expect(garden[.juniper]?.tended == 20, "the juniper keeps its record")
        // A plant that was further along stays as it was.
        garden[.maple] = BonsaiTree(planted: after(-90), lastWatered: after(2), tended: 40)
        let onward = garden.carry(from: .cherry, to: .maple)
        #expect(onward)
        #expect(garden[.maple]?.tended == 40 && garden[.maple]?.lastWatered == after(19) && garden[.maple]?.planted == after(-90))
        let same = garden.carry(from: .maple, to: .maple)
        #expect(!same)
        var empty = BonsaiGarden()
        let nothing = empty.carry(from: .maple, to: .cherry)
        #expect(!nothing, "nothing to carry")
    }
}

@Suite struct BonsaiTextTests {
    @Test func hoverText() {
        let cal = utc
        var tree = BonsaiTree(planted: t0)
        #expect(BonsaiText.help(.maple, tree: tree, now: t0, calendar: cal) == "Water the maple · planted just now")
        tree.lastWatered = t0
        func help(_ seconds: Double, _ style: BonsaiStyle = .maple) -> String { BonsaiText.help(style, tree: tree, now: t0.addingTimeInterval(seconds), calendar: cal) }
        #expect(help(60) == "Water the maple · last watered just now")
        #expect(help(25 * 60) == "Water the maple · last watered 20 minutes ago")
        #expect(help(70 * 60) == "Water the maple · last watered an hour ago")
        #expect(help(3 * hour) == "Water the maple · last watered 3 hours ago")
        #expect(help(10 * hour) == "Water the maple · last watered 10 hours ago")
        #expect(help(day) == "Water the maple · last watered yesterday")
        #expect(help(5 * day, .juniper) == "Water the juniper · last watered 5 days ago")
        #expect(help(21 * day, .cherry) == "Water the cherry · last watered 3 weeks ago")
        #expect(BonsaiText.lastWatered(tree, now: after(200), calendar: cal) == "last watered a while ago")
        // Just after midnight it is still "hours ago", not "yesterday".
        let late = BonsaiTree(planted: t0, lastWatered: at(3, 23))
        #expect(BonsaiText.lastWatered(late, now: at(4, 1), calendar: cal) == "last watered 2 hours ago")
        #expect(BonsaiText.lastWatered(late, now: at(4, 9), calendar: cal) == "last watered yesterday")
    }

    @Test func voiceOverSaysHowItIsWithoutReproach() {
        let cal = utc
        let tree = BonsaiTree(planted: t0, lastWatered: t0)
        #expect(BonsaiText.label(.cherry) == "Cherry bonsai")
        #expect(BonsaiText.value(tree, now: t0.addingTimeInterval(2 * hour), calendar: cal) == "Last watered 2 hours ago.")
        #expect(BonsaiText.value(tree, now: t0.addingTimeInterval(5 * hour), calendar: cal) == "Last watered 5 hours ago. A little thirsty.")
        #expect(BonsaiText.value(tree, now: after(30), calendar: cal) == "Last watered 4 weeks ago. A bit droopy; a drink brings it back.")
    }

    @Test func theNoteAfterADrink() {
        let grew = BonsaiWatering(droopBefore: 0, stageBefore: 1, stageAfter: 2)
        let same = BonsaiWatering(droopBefore: 0, stageBefore: 1, stageAfter: 1)
        #expect(BonsaiText.note(grew, animated: true) == "A new branch")
        #expect(BonsaiText.note(same, animated: true) == nil, "the animation says it")
        #expect(BonsaiText.note(same, animated: false) == "Watered", "with Reduce Motion a word stands in")
    }

    @Test func theWordsSayWhereToBringItBack() {
        #expect(BonsaiText.notNowHelp.contains("⋯ menu") && BonsaiText.notNowHelp.contains("Settings → Appearance"))
        #expect(BonsaiText.hideHelp.contains("⋯ menu"))
        #expect(BonsaiText.pick(.maple) == "Grow the maple. Colours with the seasons.")
        #expect(!BonsaiText.tips.contains { $0.contains("Drag") || $0.contains("corner") }, "it no longer moves or resizes")
    }
}

@Suite struct BonsaiVisibilityTests {
    static let held = [BonsaiConditions(reduceMotion: true), BonsaiConditions(lowPower: true), BonsaiConditions(windowActive: false),
                       BonsaiConditions(visible: false), BonsaiConditions(staticRendering: true)]

    @Test func theBreezeNeedsEverything() {
        let ok = BonsaiConditions()
        #expect(BonsaiMotion.sways(ok))
        #expect(BonsaiMotion.interval(ok, pouring: false) == BonsaiMotion.breeze)
        #expect(BonsaiMotion.breeze >= 1.0 / 10, "a few frames a second, never a display-rate timer")
        for still in Self.held {
            #expect(!BonsaiMotion.sways(still))
            #expect(BonsaiMotion.interval(still, pouring: false) == BonsaiMotion.still, "still: redrawn only for the light")
            #expect(BonsaiMotion.interval(still, pouring: false, event: .shower) == BonsaiMotion.still, "and nothing passes in the air")
        }
        #expect(BonsaiMotion.still >= 60)
    }

    @Test func somethingInTheAirTicksFasterOnlyWhileItIsThere() {
        for kind in BonsaiEventKind.allCases where kind != .mist {
            #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: false, event: kind) == BonsaiMotion.event)
        }
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: false, event: .mist) == BonsaiMotion.breeze, "mist drifts: the breeze's rate will do")
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: true, event: .mist) == BonsaiMotion.pour)
        #expect(BonsaiMotion.event >= 1.0 / 24 && BonsaiMotion.event < BonsaiMotion.breeze)
        let now = Date(timeIntervalSinceReferenceDate: 12_345.5)
        #expect(BonsaiMotion.next(after: now, BonsaiConditions(), pouring: false, event: nil) == now.addingTimeInterval(BonsaiMotion.breeze))
        #expect(BonsaiMotion.next(after: now, BonsaiConditions(), pouring: false, event: .butterfly) == now.addingTimeInterval(BonsaiMotion.event))
        #expect(BonsaiMotion.next(after: now, BonsaiConditions(reduceMotion: true), pouring: false, event: .butterfly) == Date(timeIntervalSinceReferenceDate: 12_600),
                "held still, the next look is the next ten-minute mark")
    }

    @Test func aDrinkAnimatesBrieflyButNeverWithReduceMotionOrLowPower() {
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: true) == BonsaiMotion.pour)
        #expect(BonsaiMotion.interval(BonsaiConditions(lowPower: true), pouring: true) == BonsaiMotion.still, "Low Power Mode renders static state")
        #expect(BonsaiMotion.interval(BonsaiConditions(reduceMotion: true), pouring: true) == BonsaiMotion.still)
        #expect(!BonsaiMotion.pours(BonsaiConditions(reduceMotion: true)))
        #expect(!BonsaiMotion.pours(BonsaiConditions(lowPower: true)))
        #expect(!BonsaiMotion.pours(BonsaiConditions(visible: false)))
        #expect(BonsaiMotion.pourSeconds < 2)
    }

    @Test func breathingAndTreeTransformRespectVisibilityReduceMotionAndLowPower() {
        let tile = CGSize(width: 176, height: 208)
        let soil = BonsaiArt.rootLine(in: tile)
        let root = CGPoint(x: tile.width / 2, y: soil)

        // Held still (time == nil, which is used whenever !sways): strictly static identity.
        for still in Self.held {
            #expect(!BonsaiMotion.sways(still))
            #expect(BonsaiMotion.breath(.juniper, time: nil) == 1)
            #expect(BonsaiMotion.treeTransform(.juniper, time: nil, tile: tile) == .identity)
        }

        // Active & visible: gentle breathing around 1.0, anchored at the root line, calmer when droopy.
        var freshAmp = 0.0, droopyAmp = 0.0
        for t in stride(from: 0.0, through: 20, by: 0.25) {
            freshAmp = max(freshAmp, abs(BonsaiMotion.breath(.maple, time: t, droop: 0) - 1))
            droopyAmp = max(droopyAmp, abs(BonsaiMotion.breath(.maple, time: t, droop: 1) - 1))
            let xform = BonsaiMotion.treeTransform(.maple, time: t, droop: 0, tile: tile)
            let movedRoot = root.applying(xform)
            #expect(abs(movedRoot.x - root.x) < 1e-6 && abs(movedRoot.y - root.y) < 1e-6, "root stays anchored on the soil")
        }
        #expect(freshAmp > 0.01 && freshAmp < 0.02, "subtle breathing")
        #expect(droopyAmp < freshAmp * 0.6, "neglected tree breathes more faintly")
    }

    @Test func heldStillTheTimelineOnlyMovesWithTheLight() {
        // Reduce Motion, Low Power Mode, a window that is not the active one, off screen: an hour is six looks, on the
        // ten-minute marks, whatever the weather would have sent by.
        let start = Date(timeIntervalSinceReferenceDate: 800_000_000 + 37)
        let rain = BonsaiWeather(sky: .rain, wind: 1)
        for still in Self.held {
            var ticks = BonsaiTicks(from: start, conditions: still, style: .maple, weather: rain, calendar: utc)
            var seen: [Date] = []
            while let t = ticks.next(), t < start.addingTimeInterval(3600) { seen.append(t) }
            #expect(seen.count == 7, "\(still)")
            #expect(seen.dropFirst().allSatisfy { $0.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 600) == 0 })
        }
    }

    @Test func movingItTicksSixTimesASecondAndFasterOnlyForAnEvent() {
        let start = Date(timeIntervalSinceReferenceDate: 800_000_000)
        // A dry, calm sky: rain, snow and wind tick the weather layer faster (BonsaiAtmosphereTests).
        var ticks = BonsaiTicks(from: start, conditions: BonsaiConditions(), style: .maple, weather: BonsaiWeather(sky: .cloudy), calendar: utc)
        var last = start, slow = 0, fast = 0
        _ = ticks.next()
        while let t = ticks.next(), t < start.addingTimeInterval(3600) {
            let step = t.timeIntervalSince(last)
            if abs(step - BonsaiMotion.breeze) < 1e-6 { slow += 1 } else if abs(step - BonsaiMotion.event) < 1e-6 { fast += 1 } else { Issue.record("an odd step: \(step)") }
            last = t
        }
        // In rain the whole hour is at the weather's calm rate, or faster for a passing shower.
        var rainy = BonsaiTicks(from: start, conditions: BonsaiConditions(), style: .maple, weather: BonsaiWeather(sky: .rain), calendar: utc)
        var previous = start
        _ = rainy.next()
        while let t = rainy.next(), t < start.addingTimeInterval(600) {
            let step = t.timeIntervalSince(previous)
            #expect(abs(step - BonsaiMotion.atmosphere) < 1e-6 || abs(step - BonsaiMotion.event) < 1e-6)
            previous = t
        }
        #expect(fast > 0, "something passed")
        let seconds = Double(fast) * BonsaiMotion.event
        #expect(seconds < 3600 * 0.06, "\(seconds) s of an hour at the faster rate")
        #expect(abs(Double(slow) * BonsaiMotion.breeze + seconds - 3600) < 1)
    }
}

/// The size it is drawn at in the panel: as wide as the section allows, within limits, so it never overflows a narrow
/// panel or towers in a wide one.
@Suite struct BonsaiPanelSizeTests {
    @Test func itFitsThePanelsWidth() {
        let narrow = BonsaiLayout.panelScale(width: 232)          // a 260-point panel, less its padding
        let wide = BonsaiLayout.panelScale(width: 292)            // a 320-point panel
        #expect(narrow < wide)
        #expect(BonsaiLayout.tile.width * narrow + 2 * BonsaiLayout.panelMargin <= 232 + 0.5)
        #expect(BonsaiLayout.tile.width * wide <= 292)
        #expect(BonsaiLayout.panelScale(width: 2000) == BonsaiLayout.panelScales.upperBound, "never towering")
        #expect(BonsaiLayout.panelScale(width: 50) == BonsaiLayout.panelScales.lowerBound)
        #expect(BonsaiLayout.panelScale(width: .nan) == BonsaiLayout.panelScales.lowerBound)
        #expect(BonsaiLayout.panelScale(width: 0) == BonsaiLayout.panelScales.lowerBound)
        // The picker's three plants fit the narrowest section.
        #expect(3 * BonsaiLayout.pick.width + 2 * BonsaiLayout.pickSpacing + 24 <= 232)
    }
}

@Suite struct BonsaiWeatherTests {
    @Test func theBriefsWeatherBecomesTheTrees() throws {
        // The Brief's reading carries Open-Meteo's code as a word (OpenMeteoWeather.sky); every code lands somewhere.
        let expect: [(Int, BonsaiSky)] = [(0, .clear), (1, .clear), (2, .clear), (3, .cloudy), (45, .mist), (48, .mist), (51, .drizzle), (55, .drizzle),
                                          (57, .drizzle), (61, .rain), (65, .rain), (67, .rain), (71, .snow), (75, .snow), (77, .snow), (80, .rain),
                                          (82, .rain), (85, .snow), (86, .snow), (95, .rain), (99, .rain), (42, .cloudy)]
        for (code, sky) in expect {
            let reading = BriefWeather(place: "Testville", temperature: 4, sky: OpenMeteoWeather.sky(code))
            #expect(BonsaiWeather(reading)?.sky == sky, "WMO \(code): \(reading.sky)")
        }
        // The words as the chip may show them, and Upcoming's longer ones.
        #expect(BonsaiWeather.sky("Partly cloudy") == .clear)
        #expect(BonsaiWeather.sky("Light showers") == .rain)
        #expect(BonsaiWeather.sky("Freezing drizzle") == .drizzle)
        #expect(BonsaiWeather.sky("Thunderstorms and hail") == .rain)
        #expect(BonsaiWeather.sky("Snow grains") == .snow)
        #expect(BonsaiWeather.sky("Sleet") == .snow)
        #expect(BonsaiWeather.sky("") == .cloudy)
        // No reading (the chip is off): no weather, which the tree takes as fair.
        #expect(BonsaiWeather(nil) == nil)
    }

    @Test func wmoCodesMapDirectlyAndTakePrecedenceOverSkyText() {
        let cases: [(Int, BonsaiSky)] = [
            (0, .clear), (1, .clear), (2, .clear),
            (3, .cloudy), (42, .cloudy),
            (45, .mist), (48, .mist),
            (51, .drizzle), (53, .drizzle), (55, .drizzle), (56, .drizzle), (57, .drizzle),
            (61, .rain), (63, .rain), (65, .rain), (66, .rain), (67, .rain),
            (80, .rain), (81, .rain), (82, .rain), (95, .rain), (96, .rain), (99, .rain),
            (71, .snow), (73, .snow), (75, .snow), (77, .snow), (85, .snow), (86, .snow),
        ]
        for (code, expected) in cases {
            #expect(BonsaiWeather.sky(code: code) == expected, "WMO \(code)")
            let reading = BriefWeather(place: "Testville", temperature: 10, sky: "unknown", code: code, wind: 25)
            #expect(BonsaiWeather(reading)?.sky == expected, "BriefWeather prefers WMO \(code)")
        }
    }

    @Test func windComesFromTheSameReading() {
        #expect(BonsaiWeather.windiness(nil) == 0)
        #expect(BonsaiWeather.windiness(5) == 0)
        #expect(BonsaiWeather.windiness(12) == 0)
        #expect(BonsaiWeather.windiness(31) == 0.5)
        #expect(BonsaiWeather.windiness(50) == 1)
        #expect(BonsaiWeather.windiness(120) == 1)
        #expect(BonsaiWeather.windiness(.nan) == 0)
        #expect(BonsaiWeather(BriefWeather(place: "Testville", temperature: 9, sky: "rain", wind: 50)) == BonsaiWeather(sky: .rain, wind: 1))
        #expect(BonsaiWeather(BriefWeather(place: "Testville", temperature: 9, sky: "clear"))?.wind == 0)
        #expect(BonsaiWeather(sky: .clear, wind: 7).wind == 1)
    }

    @Test func itSwaysMoreInWindAndLeansOverInAGust() {
        for style in BonsaiStyle.allCases {
            var calm = 0.0, windy = 0.0
            for t in stride(from: 0.0, through: 120, by: 0.37) {
                let c = abs(BonsaiMotion.lean(style, time: t)), w = abs(BonsaiMotion.lean(style, time: t, wind: 1))
                #expect(c <= BonsaiMotion.widestLean() + 1e-9, "a fiftieth of its height, or so")
                #expect(abs(BonsaiMotion.lean(style, time: t, night: 1)) <= 0.012, "calmer at night")
                #expect(w <= BonsaiMotion.widestLean(wind: 1) + 1e-9)
                #expect(abs(BonsaiMotion.lean(style, time: t, wind: 1, gust: 1)) <= BonsaiMotion.widestLean(wind: 1, gust: 1) + 1e-9)
                calm = max(calm, c); windy = max(windy, w)
            }
            #expect(windy > calm * 1.8, "\(style): wider in a strong wind")
            #expect(BonsaiMotion.lean(style, time: nil, wind: 1, gust: 1) == 0, "held still, wind or no wind")
        }
        #expect(BonsaiMotion.widestLean() <= 0.026)
        #expect(BonsaiMotion.widestLean(wind: 1, gust: 1) < 0.1, "still a lean, not a fall")
        #expect(BonsaiMotion.lean(.juniper, time: 5) != BonsaiMotion.lean(.maple, time: 5), "each keeps its own time")
        #expect(BonsaiAir(kind: .gust, time: 3).gust == 1 && BonsaiAir(kind: .gust, time: 0).gust == 0)
        #expect(BonsaiAir(kind: .leaf, time: 3).gust == 0)
    }
}

@Suite struct BonsaiEventsTests {
    static func events(_ setting: BonsaiEvents.Setting, slots: Range<Int> = 0..<4000) -> [BonsaiEvent] {
        slots.compactMap { BonsaiEvents.event(slot: $0, setting) }
    }

    static func kinds(_ setting: BonsaiEvents.Setting) -> Set<BonsaiEventKind> { Set(events(setting).map(\.kind)) }

    @Test func eventsAreRare() {
        // A whole day, in every weather: never two in a slot, never closer than two and a half minutes, each over in
        // seconds, and all of them together a small part of the time.
        let slots = 0..<288
        let settings: [BonsaiEvents.Setting] = BonsaiStyle.allCases.flatMap { style in
            [nil, BonsaiWeather(sky: .clear), BonsaiWeather(sky: .rain, wind: 1), BonsaiWeather(sky: .snow), BonsaiWeather(sky: .mist)].flatMap { weather in
                [BonsaiEvents.Setting(style: style, day: 1, year: 0.45, weather: weather), BonsaiEvents.Setting(style: style, day: 0, year: 0.9, weather: weather)]
            }
        }
        for setting in settings {
            let events = Self.events(setting, slots: slots)
            #expect(events.count <= 288 * 85 / 100, "\(setting)")
            var airborne = 0.0
            for (i, e) in events.enumerated() {
                #expect(e.kind.length <= 18 && e.kind.length >= 5)
                let slot = Int((e.start / BonsaiEvents.slot).rounded(.down))
                #expect(e.end <= Double(slot + 1) * BonsaiEvents.slot, "over within its own five minutes")
                #expect(e.start - Double(slot) * BonsaiEvents.slot <= BonsaiEvents.latestStart)
                if i > 0 { #expect(e.start - events[i - 1].end >= 150, "at least two and a half minutes of nothing between two") }
                airborne += e.kind.length
            }
            #expect(airborne < 86_400 * 0.05, "\(airborne) s of the day with something in the air")
        }
        #expect(BonsaiEvents.slot >= 180, "at most one every few minutes")
        #expect(BonsaiEvents.slot - BonsaiEvents.latestStart - (BonsaiEventKind.allCases.map(\.length).max() ?? 0) >= 150)
        #expect(BonsaiEvents.chance < 1, "and some slots are simply quiet")
    }

    @Test func theSameSlotAlwaysHoldsTheSameEvent() {
        let s = BonsaiEvents.Setting(style: .cherry, day: 1, year: 0.3, weather: BonsaiWeather(sky: .clear))
        for slot in 0..<200 {
            #expect(BonsaiEvents.event(slot: slot, s) == BonsaiEvents.event(slot: slot, s))
        }
        #expect(Set(Self.events(s).map(\.seed)).count > 100, "but no two butterflies are alike")
        #expect(BonsaiEvents.slot(of: Date(timeIntervalSinceReferenceDate: 899.9)) == 2)
        #expect(BonsaiEvents.slot(of: Date(timeIntervalSinceReferenceDate: -1)) == -1)
    }

    @Test func whatPassesFollowsTheHourTheSeasonAndTheWeather() {
        let summer = 0.5, winter = 0.95
        func s(_ style: BonsaiStyle = .maple, day: Double = 1, year: Double = summer, _ sky: BonsaiSky? = nil, wind: Double = 0) -> BonsaiEvents.Setting {
            BonsaiEvents.Setting(style: style, day: day, year: year, weather: sky.map { BonsaiWeather(sky: $0, wind: wind) })
        }
        // A summer's day in fair weather: leaves, visitors, a glint, a small bird.
        #expect(Self.kinds(s(.maple, .clear)) == [.leaf, .butterfly, .bee, .glint, .bird])
        #expect(Self.kinds(s(.maple)) == [.leaf, .butterfly, .bee, .glint, .bird], "no reading: fair")
        #expect(Self.kinds(s(.maple, .cloudy)) == [.leaf, .butterfly, .bee, .bird])
        #expect(Self.kinds(s(.juniper, .clear)) == [.butterfly, .bee, .glint, .bird], "the juniper keeps its needles")
        // Winter: no insects; a bird only on a clear day.
        #expect(Self.kinds(s(.maple, year: winter, .clear)) == [.leaf, .glint, .bird])
        #expect(Self.kinds(s(.juniper, year: winter, .cloudy)).isEmpty, "a grey winter's day: just the breeze")
        #expect(BonsaiEvents.warmth(0.02) == 0 && BonsaiEvents.warmth(0.5) == 1 && BonsaiEvents.warmth(0.9) == 0)
        // Night: a firefly and nothing else; none in the rain.
        #expect(Self.kinds(s(.maple, day: 0, .clear)) == [.firefly])
        #expect(Self.kinds(s(.cherry, day: 0)) == [.firefly])
        #expect(Self.kinds(s(.maple, day: 0, .rain)) == [.shower])
        // Rain and drizzle: drops, and no visitors. Snow: flakes. Fog: mist.
        #expect(Self.kinds(s(.maple, .rain)) == [.leaf, .shower])
        #expect(Self.kinds(s(.juniper, .drizzle)) == [.shower])
        #expect(Self.kinds(s(.maple, year: winter, .snow)) == [.leaf, .flurry])
        #expect(Self.kinds(s(.juniper, .mist)) == [.mist])
        for sky in BonsaiSky.allCases {
            let found = Self.kinds(s(.cherry, sky))
            #expect(found.contains(.shower) == (sky == .rain || sky == .drizzle))
            #expect(found.contains(.flurry) == (sky == .snow))
            #expect(found.contains(.mist) == (sky == .mist))
            #expect(found.contains(.butterfly) == !(sky.falls || sky == .mist), "\(sky)")
        }
        // Wind: gusts, and fewer visitors.
        #expect(Self.kinds(s(.maple, .clear, wind: 1)).contains(.gust))
        #expect(!Self.kinds(s(.maple, .clear, wind: 0.2)).contains(.gust))
        let still = BonsaiEvents.weights(s(.maple, .clear)), windy = BonsaiEvents.weights(s(.maple, .clear, wind: 1))
        #expect((windy[.butterfly] ?? 0) < (still[.butterfly] ?? 0) / 2)
        // Dawn and dusk: neither visitors nor fireflies.
        #expect(Self.kinds(s(.maple, day: 0.5, .clear)) == [.leaf])
        // The cherry in flower draws more bees than the maple.
        #expect((BonsaiEvents.weights(s(.cherry, year: 0.27))[.bee] ?? 0) > (BonsaiEvents.weights(s(.maple, year: 0.27))[.bee] ?? 0))
        // When it rains, most of what passes is rain.
        let rainy = Self.events(s(.maple, .rain))
        #expect(rainy.filter { $0.kind == .shower }.count > rainy.count / 2)
        // Autumn increases leaf shedding relative to summer.
        #expect(BonsaiEvents.autumn(0.82) > 0.9 && BonsaiEvents.autumn(0.5) < 0.05)
        #expect((BonsaiEvents.weights(s(.maple, year: 0.82, .clear))[.leaf] ?? 0) > (BonsaiEvents.weights(s(.maple, year: 0.5, .clear))[.leaf] ?? 0))
    }

    @Test func lookupThreadsWindIntoAirEvents() {
        let cal = utc
        let noon = cal.date(from: DateComponents(year: 2026, month: 7, day: 10, hour: 12))!
        let weather = BonsaiWeather(sky: .rain, wind: 0.75)
        var lookup = BonsaiEvents.Lookup()
        var found: BonsaiAir?
        for slot in BonsaiEvents.slot(of: noon)..<(BonsaiEvents.slot(of: noon) + 20) {
            let start = Date(timeIntervalSinceReferenceDate: Double(slot) * BonsaiEvents.slot)
            if let e = lookup.event(at: start, style: .maple, weather: weather, calendar: cal) {
                found = lookup.air(at: Date(timeIntervalSinceReferenceDate: e.start + 1), style: .maple, weather: weather, calendar: cal)
                if found != nil { break }
            }
        }
        #expect(found != nil)
        #expect(found?.wind == 0.75)
    }

    @Test func theSettingComesFromTheClockAndTheBriefsReading() {
        let cal = utc
        let noon = cal.date(from: DateComponents(year: 2026, month: 7, day: 10, hour: 12))!, night = cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 23))!
        let day = BonsaiEvents.setting(slot: BonsaiEvents.slot(of: noon), style: .maple, weather: nil, calendar: cal)
        #expect(day.day == 1 && BonsaiEvents.warmth(day.year) == 1 && day.weather == nil)
        let dark = BonsaiEvents.setting(slot: BonsaiEvents.slot(of: night), style: .maple, weather: BonsaiWeather(sky: .snow), calendar: cal)
        #expect(dark.day == 0 && BonsaiEvents.warmth(dark.year) == 0 && dark.weather?.sky == .snow)
        // The lookup gives the slot's event, and what is in the air only while it lasts.
        var lookup = BonsaiEvents.Lookup()
        var seen = 0
        for slot in BonsaiEvents.slot(of: noon)..<(BonsaiEvents.slot(of: noon) + 60) {
            let start = Date(timeIntervalSinceReferenceDate: Double(slot) * BonsaiEvents.slot)
            guard let e = lookup.event(at: start, style: .cherry, weather: nil, calendar: cal) else {
                let quiet = lookup.air(at: start.addingTimeInterval(60), style: .cherry, weather: nil, calendar: cal)
                #expect(quiet == nil)
                continue
            }
            seen += 1
            let begins = Date(timeIntervalSinceReferenceDate: e.start)
            let before = lookup.air(at: begins.addingTimeInterval(-0.5), style: .cherry, weather: nil, calendar: cal)
            let during = lookup.air(at: begins.addingTimeInterval(1), style: .cherry, weather: nil, calendar: cal)
            let after = lookup.air(at: begins.addingTimeInterval(e.kind.length + 0.1), style: .cherry, weather: nil, calendar: cal)
            #expect(before == nil || e.start - Double(slot) * BonsaiEvents.slot < 0.5)
            #expect(abs((during?.time ?? 0) - 1) < 1e-6 && during?.kind == e.kind && during?.seed == e.seed)
            #expect(after == nil)
            #expect(e.time(at: begins.addingTimeInterval(e.kind.length)) == nil)
        }
        #expect(seen > 20 && seen < 60)
    }
}

@Suite struct BonsaiLightTests {
    @Test func lightMovesThroughTheDay() {
        let morning = BonsaiLight.at(hour: 8), noon = BonsaiLight.at(hour: 13), evening = BonsaiLight.at(hour: 18.5), night = BonsaiLight.at(hour: 23)
        #expect(morning.sun < 0 && evening.sun > 0, "from the east in the morning, the west in the evening")
        #expect(abs(noon.sun) < 0.01)
        #expect(noon.day == 1 && !noon.isNight)
        #expect(night.day == 0 && night.isNight)
        #expect(BonsaiLight.at(hour: 3).isNight)
        #expect(morning.warmth > noon.warmth && evening.warmth > noon.warmth, "gold early and late")
        #expect(night.warmth < 0.05)
        var cal = utc
        cal.timeZone = TimeZone(identifier: "Europe/Zurich")!
        let date = cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 23, minute: 30))!
        #expect(BonsaiLight.at(date, calendar: cal).isNight, "by the wall clock where you are")
    }

    @Test func theYearColoursTheMapleAndFlowersTheCherry() {
        let cal = utc
        func phase(_ month: Int) -> Double { BonsaiYear.phase(cal.date(from: DateComponents(year: 2026, month: month, day: 15))!, calendar: cal) }
        let summer = BonsaiYear.mapleLeaf(phase(7)), autumn = BonsaiYear.mapleLeaf(phase(10))
        #expect(summer.g > summer.r, "green in summer")
        #expect(autumn.r > autumn.g, "orange and red in autumn")
        #expect(BonsaiYear.blossom(phase(4)) > 0.9, "a cloud of blossom in spring")
        #expect(BonsaiYear.blossom(phase(10)) >= 0.3, "and some all year: it is the one that flowers")
        #expect(BonsaiYear.mapleCover(phase(1)) >= 0.7, "thinner in winter, never bare")
        for p in stride(from: 0.0, through: 1, by: 0.05) {
            let c = BonsaiYear.mapleLeaf(p)
            #expect((0...1).contains(c.r) && (0...1).contains(c.g) && (0...1).contains(c.b))
        }
    }
}

@MainActor @Suite struct BonsaiModelTests {
    final class Saved {
        var gardens: [BonsaiGarden] = []
        var prefs: [BonsaiPreferences] = []
    }

    func model(_ prefs: BonsaiPreferences = BonsaiPreferences(), garden: BonsaiGarden = BonsaiGarden(), now: Date = t0) -> (BonsaiModel, Saved, (Double) -> Void) {
        let m = BonsaiModel()
        let saved = Saved()
        var date = now
        m.now = { date }
        m.calendar = utc
        m.tidies = false
        m.saveGarden = { saved.gardens.append($0) }
        m.savePreferences = { saved.prefs.append($0) }
        m.load(preferences: prefs, garden: garden)
        return (m, saved, { date = date.addingTimeInterval($0 * hour) })
    }

    @Test func aFixtureShellShowsNothing() {
        let m = BonsaiModel()
        #expect(m.showing == nil)
        #expect(ShellModel.fixtures().bonsai.showing == nil)
    }

    @Test func notPlantedUntilYouPickOne() {
        let (m, saved, _) = model()
        #expect(m.showing == nil)
        #expect(BonsaiSectionState(shown: true, model: m) == .notPlanted)
        m.accept(.cherry)
        #expect(m.showing == .cherry, "the one you picked, and only that one")
        #expect(BonsaiSectionState(shown: true, model: m) == .growing(.cherry))
        #expect(BonsaiSectionState(shown: false, model: m) == .hidden)
        #expect(saved.prefs.last?.enabled == true && saved.prefs.last?.style == .cherry)
        #expect(saved.gardens.last?.trees.count == 1, "potted and saved")
        #expect(m.tree?.planted == t0)
        #expect(m.note == BonsaiText.welcome)
    }

    @Test func theSectionsThreeStates() {
        let shell = ShellModel.fixtures()
        func state() -> BonsaiSectionState { BonsaiSectionState(shown: shell.extras.shows(.bonsai), model: shell.bonsai) }
        #expect(state() == .notPlanted)
        shell.bonsai.tidies = false
        shell.bonsai.accept(.juniper)
        #expect(state() == .growing(.juniper))
        shell.extras.setShown(.bonsai, false)
        #expect(state() == .hidden)
        #expect(shell.bonsai.showing == .juniper, "hiding the section keeps the tree")
        shell.extras.reveal(.bonsai)
        #expect(state() == .growing(.juniper))
    }

    @Test func threeTreesFromTheFirstVersionBecomeTheFirstWithItsGrowth() throws {
        // What the first version left in the store: three trees, each with its own record.
        let prefs = try JSONDecoder().decode(BonsaiPreferences.self, from: Data(#"{"enabled":true,"styles":["juniper","maple","cherry"],"offerAnswered":true}"#.utf8))
        let garden = BonsaiGarden(trees: [
            "juniper": BonsaiTree(planted: after(-40), lastWatered: after(-1), tended: 30),
            "maple": BonsaiTree(planted: after(-40), lastWatered: after(-9), tended: 12),
            "cherry": BonsaiTree(planted: after(-40), lastWatered: after(-2), tended: 20),
        ])
        let (m, saved, _) = model(prefs, garden: garden)
        #expect(m.showing == .juniper, "one tree: the first")
        #expect(m.tree?.tended == 30, "with the growth it had")
        #expect(m.garden == garden, "and the other two keep their records")
        #expect(saved.gardens.isEmpty && saved.prefs.isEmpty, "reading it writes nothing")
        // Two of the three, the juniper left out: the maple.
        let two = try JSONDecoder().decode(BonsaiPreferences.self, from: Data(#"{"enabled":true,"styles":["maple","cherry"]}"#.utf8))
        let (n, _, _) = model(two, garden: garden)
        #expect(n.showing == .maple && n.tree?.tended == 12)
        // Switched off in the first version: still off, the trees kept for later.
        let off = try JSONDecoder().decode(BonsaiPreferences.self, from: Data(#"{"enabled":false,"styles":["cherry"],"offerAnswered":true}"#.utf8))
        let (o, _, _) = model(off, garden: garden)
        #expect(o.showing == nil)
        o.accept(.cherry)
        #expect(o.tree?.tended == 20, "the same cherry comes back")
    }

    @Test func wateringSavesAndShows() {
        let (m, saved, later) = model(BonsaiPreferences(enabled: true, style: .maple))
        let before = saved.gardens.count
        #expect(m.help() == "Water the maple · planted just now")
        later(5)
        #expect(m.help() == "Water the maple · planted 5 hours ago")
        #expect(m.value() == "Planted 5 hours ago. A little thirsty.")
        let result = m.water()
        #expect(result?.grew == false)
        #expect(result?.droopBefore ?? 0 > 0, "it had begun to droop")
        #expect(saved.gardens.count == before + 1)
        #expect(saved.gardens.last?[.maple]?.lastWatered == t0.addingTimeInterval(5 * hour))
        #expect(saved.gardens.last?.trees.count == 1, "one tree")
        #expect(m.pour != nil && m.pouring)
        #expect(m.note == nil)
        #expect(m.help() == "Water the maple · last watered just now", "at once, not at the next ten-minute mark")
        #expect(m.value() == "Last watered just now.")
        m.finishPour()
        #expect(!m.pouring)
        #expect(m.water(animated: false) != nil)
        #expect(m.pour == nil, "Reduce Motion: no animation")
        #expect(m.note == "Watered")
        m.clearNote()
        #expect(m.note == nil)
    }

    @Test func aNewBranchIsSaid() {
        var garden = BonsaiGarden()
        garden[.juniper] = BonsaiTree(planted: after(-30), lastWatered: after(-2), tended: 2.5)
        let (m, _, _) = model(BonsaiPreferences(enabled: true, style: .juniper), garden: garden)
        #expect(m.water()?.grew == true)
        #expect(m.note == "A new branch")
    }

    @Test func thePictureLiftsFromItsDroopWhileItDrinks() {
        var garden = BonsaiGarden()
        garden[.maple] = BonsaiTree(planted: after(-40), lastWatered: after(-20), tended: 9)
        let (m, _, _) = model(BonsaiPreferences(enabled: true, style: .maple), garden: garden)
        #expect(m.scene(at: t0, dark: false).droop == 1)
        m.water()
        let start = m.scene(at: t0.addingTimeInterval(0.1), dark: false)
        #expect(BonsaiArt.hasAir(start), "the can is in the air even when nothing else moves")
        #expect(start.pour != nil && start.droop > 0.9, "still drooping as the can arrives")
        let late = m.scene(at: t0.addingTimeInterval(BonsaiMotion.pourSeconds * 0.9), dark: false)
        #expect(late.droop < 0.05)
        let done = m.scene(at: t0.addingTimeInterval(BonsaiMotion.pourSeconds + 0.1), dark: true)
        #expect(done.pour == nil && done.droop == 0 && done.wet > 0.9 && done.dark)
        #expect(done.growth == BonsaiCare.growth(m.tree!))
        #expect(!BonsaiArt.hasAir(done))
    }

    @Test func itWiltsThroughTheDayInThePicture() {
        var garden = BonsaiGarden()
        garden[.cherry] = BonsaiTree(planted: at(1, 8), lastWatered: at(3, 8), tended: 2)
        let (m, _, _) = model(BonsaiPreferences(enabled: true, style: .cherry), garden: garden)
        let droops = [9.0, 11, 13, 15, 17, 19].map { m.scene(at: at(3, $0), dark: false).droop }
        #expect(droops[0] == 0 && droops[1] == 0, "fresh through the morning")
        #expect(droops == droops.sorted() && droops[5] > 0.7, "then a little more each hour")
        #expect(m.scene(at: at(4, 7.9), dark: false).droop == m.scene(at: at(3, 20), dark: false).droop, "and no worse overnight")
    }

    @Test func switchingPlantsKeepsYourCare() {
        var garden = BonsaiGarden()
        garden[.juniper] = BonsaiTree(planted: after(-40), lastWatered: t0.addingTimeInterval(-2 * hour), tended: 17)
        let (m, saved, _) = model(BonsaiPreferences(enabled: true, style: .juniper), garden: garden)
        m.choose(.maple)
        #expect(m.showing == .maple)
        #expect(m.tree == BonsaiTree(planted: after(-40), lastWatered: t0.addingTimeInterval(-2 * hour), tended: 17), "as grown, and as recently watered")
        #expect(saved.prefs.last?.style == .maple)
        #expect(saved.gardens.last?[.maple]?.tended == 17 && saved.gardens.last?[.juniper]?.tended == 17)
        #expect(m.help() == "Water the maple · last watered 2 hours ago")
        let writes = saved.gardens.count
        m.choose(.maple)
        #expect(saved.gardens.count == writes, "the same one again: nothing to do")
        // Care for the maple, go back: the juniper has it too.
        m.water()
        m.finishPour()
        m.choose(.juniper)
        #expect(m.tree?.tended == m.garden[.maple]?.tended && m.tree?.lastWatered == t0)
        // Before one is planted, a choice is only a choice.
        let (n, _, _) = model()
        n.choose(.cherry)
        #expect(n.garden == BonsaiGarden() && n.preferences.style == .cherry && n.showing == nil)
    }

    @Test func settingsChangesArriveThroughLoad() {
        var garden = BonsaiGarden()
        garden[.juniper] = BonsaiTree(planted: after(-9), lastWatered: after(-1), tended: 8)
        let (m, saved, _) = model(BonsaiPreferences(enabled: true, style: .juniper), garden: garden)
        #expect(m.showing == .juniper)
        // Another plant picked in Settings: your care goes with you there too.
        m.load(preferences: BonsaiPreferences(enabled: true, style: .maple), garden: m.garden)
        #expect(m.showing == .maple && m.tree?.tended == 8)
        #expect(saved.gardens.last?[.maple]?.tended == 8, "and is saved")
        m.load(preferences: BonsaiPreferences(enabled: false, style: .maple), garden: m.garden)
        #expect(m.showing == nil)
    }

    @Test func theBriefsWeatherShowsInThePicture() {
        var garden = BonsaiGarden()
        garden[.maple] = BonsaiTree(planted: after(-9), lastWatered: after(-1), tended: 8)
        let (m, _, _) = model(BonsaiPreferences(enabled: true, style: .maple), garden: garden)
        let dry = m.scene(at: t0, dark: false)
        #expect(dry.wet == 0 && dry.sky == nil && dry.air == nil)
        let rain = m.scene(at: t0, dark: false, weather: BonsaiWeather(sky: .rain))
        #expect(rain.wet >= 0.6 && rain.sky == .rain, "rained on: the soil is damp")
        #expect(rain.droop == dry.droop, "but rain is not a drink")
        let snow = m.scene(at: t0, dark: false, weather: BonsaiWeather(sky: .snow))
        #expect(snow.sky == .snow && snow.wet == 0)
        #expect(BonsaiArt.shapes(snow, part: .ground).count == BonsaiArt.shapes(dry, part: .ground).count + 4, "snow lying on the stand and the pot")
        #expect(BonsaiArt.shapes(snow, part: .tree).map(\.path) == BonsaiArt.shapes(dry, part: .tree).map(\.path))
        // What is in the air comes from the model, for the plant it shows.
        var seen: Set<BonsaiEventKind> = []
        for s in stride(from: 0.0, to: 6 * 3600, by: 2) {
            if let air = m.air(at: t0.addingTimeInterval(s), weather: BonsaiWeather(sky: .rain)) { seen.insert(air.kind) }
        }
        #expect(seen == [.leaf, .shower], "nine in the morning to three, in rain")
        #expect(m.scene(at: t0, dark: false, air: BonsaiAir(kind: .shower, time: 2)).air?.kind == .shower)
    }
}

@MainActor @Suite struct BonsaiSettingsTests {
    @Test func pickingAPlantInSettingsPlantsItAndIsSaved() throws {
        let h = try SettingsHarness()
        #expect(h.model.bonsai == BonsaiPreferences())
        h.model.bonsai.style = .maple
        h.model.bonsai.enabled = true
        let stored = try #require(try h.store.setting(BonsaiPreferences.key, as: BonsaiPreferences.self))
        #expect(stored.enabled && stored.style == .maple)
        #expect(h.calls.filter { $0 == "prefs" }.count == 2, "each change tells the runtime, once")
        #expect(h.reopened().bonsai == stored)
    }

    @Test func settingsDoesNotWriteOverWhatThePanelSaved() throws {
        let h = try SettingsHarness()
        _ = h.model   // Settings is open with what it read
        try h.store.setSetting(BonsaiPreferences.key, json: BonsaiPreferences(enabled: true, offerShown: t0, offerAnswered: true))
        h.model.bonsai.style = .cherry
        let stored = try #require(try h.store.setting(BonsaiPreferences.key, as: BonsaiPreferences.self))
        #expect(stored.offerShown == t0, "the old date is kept")
        #expect(stored.enabled, "and that it was planted in the panel")
        #expect(stored.style == .cherry)
    }

    @Test func switchingTheSectionOnInSettingsShowsItOpen() throws {
        let h = try SettingsHarness()
        try h.store.setSetting(ExtrasPreferences.key, json: ExtrasPreferences(hidden: [.bonsai], folded: [.bonsai, .sound]))
        h.model.reload()
        h.model.extras.hidden = []
        let stored = h.store.preference(ExtrasPreferences.key, default: ExtrasPreferences())
        #expect(stored.hidden.isEmpty && stored.folded == [.sound], "the one switched on opens; the other keeps its fold")
    }

    @Test func reloadDoesNotWriteBack() throws {
        let h = try SettingsHarness()
        try h.store.setSetting(BonsaiPreferences.key, json: BonsaiPreferences(enabled: true, style: .maple))
        h.model.reload()
        #expect(h.model.bonsai.growing == .maple)
        #expect(!h.calls.contains("prefs"))
        #expect(try h.store.setting(BonsaiPreferences.key, as: BonsaiPreferences.self)?.offerAnswered == false)
    }
}

@Suite struct BonsaiArtTests {
    /// Every kind of thing in the air, at several moments and for several seeds.
    static var airs: [BonsaiAir?] {
        var out: [BonsaiAir?] = [nil]
        for kind in BonsaiEventKind.allCases {
            for seed in [0, 1, 7, 12_345] {
                for u in [0.0, 0.03, 0.2, 0.41, 0.5, 0.63, 0.8, 0.97, 0.999] {
                    out.append(BonsaiAir(kind: kind, seed: seed, time: u * kind.length))
                }
            }
        }
        return out
    }

    @Test func everySceneIsDrawableAndStaysInItsTile() {
        let tile = CGRect(origin: .zero, size: BonsaiArt.space).insetBy(dx: -1, dy: -1)
        func check(_ scene: BonsaiScene, _ what: String) {
            let shapes = BonsaiArt.shapes(scene)
            #expect(shapes.count > 10 && shapes.count < 80)
            for s in shapes where !s.path.isEmpty {
                let b = s.path.boundingRect
                #expect(b.origin.x.isFinite && b.origin.y.isFinite && b.width.isFinite && b.height.isFinite)
                #expect(tile.contains(b), "\(what): \(b)")
                #expect(s.color.a >= 0 && s.color.a <= 1)
            }
        }
        for style in BonsaiStyle.allCases {
            for growth in [0.0, 1.5, 3, 6] {
                for droop in [0.0, 0.5, 1] {
                    for hour in [7.0, 13, 23] {
                        for sky in [nil, BonsaiSky.snow, .rain] {
                            check(BonsaiScene(style: style, growth: growth, droop: droop, light: .at(hour: hour), year: growth / 6, dark: hour > 20,
                                              sky: sky, wet: droop, pour: droop == 0 ? nil : droop * 0.7),
                                  "\(style) growth \(growth) droop \(droop)")
                        }
                    }
                }
            }
            for growth in [0.0, 2.4, 6] {
                for air in Self.airs {
                    for dark in [false, true] {
                        check(BonsaiScene(style: style, growth: growth, droop: 0.3, light: .at(hour: dark ? 23 : 11), dark: dark,
                                          sky: air?.kind == .shower ? .rain : nil, air: air),
                              "\(style) growth \(growth) \(String(describing: air))")
                    }
                }
            }
        }
    }

    @Test func careGrowsABranchAtATime() {
        for style in BonsaiStyle.allCases {
            let counts = (0...BonsaiCare.maxStage).map { BonsaiArt.branchCount(style, growth: Double($0)) }
            #expect(counts == Array(1...7), "\(style): one more branch each stage")
        }
    }

    @Test func heldStillNothingIsInTheAir() {
        // Reduce Motion, Low Power Mode, an inactive window: nothing reaches the picture's air, so there is nothing to move.
        for style in BonsaiStyle.allCases {
            for hour in [10.0, 23] {
                let still = BonsaiScene(style: style, light: .at(hour: hour), sky: .rain)
                #expect(!BonsaiArt.hasAir(still))
                #expect(BonsaiArt.shapes(still, part: .air).isEmpty)
                #expect(BonsaiMotion.lean(style, time: nil, wind: 1) == 0)
            }
        }
    }

    @Test func whatIsInTheAirIsAFewSmallShapesAndNeverTouchesTheTree() {
        for style in BonsaiStyle.allCases {
            let still = BonsaiScene(style: style, sky: .rain)
            for air in Self.airs.compactMap({ $0 }) {
                var busy = still
                busy.air = air
                #expect(BonsaiArt.hasAir(busy))
                // The ground and the tree do not depend on it: they are not drawn again for it.
                for part in [BonsaiPart.ground, .tree] {
                    #expect(BonsaiArt.shapes(busy, part: part).map(\.path) == BonsaiArt.shapes(still, part: part).map(\.path))
                }
                #expect(BonsaiArt.shapes(busy, part: .air).count <= 3, "\(air.kind): a handful of fills")
            }
            // Each kind does show at its middle (the juniper drops no leaves).
            for kind in BonsaiEventKind.allCases {
                var busy = still
                busy.air = BonsaiAir(kind: kind, seed: 3, time: kind.length * 0.4)
                let shapes = BonsaiArt.shapes(busy, part: .air).filter { !$0.path.isEmpty && $0.color.a > 0.01 }
                let leafless = style == .juniper && (kind == .leaf || kind == .gust)
                #expect(shapes.isEmpty == leafless, "\(style) \(kind)")
            }
        }
        // Rain is more and faster than drizzle.
        func drops(_ sky: BonsaiSky) -> Int {
            let path = BonsaiArt.shapes(BonsaiScene(style: .maple, sky: sky, air: BonsaiAir(kind: .shower, seed: 5, time: 6)), part: .air)[0].path
            var n = 0
            path.forEach { if case .move = $0 { n += 1 } }
            return n
        }
        #expect(drops(.rain) > drops(.drizzle) && drops(.drizzle) >= 4 && drops(.rain) <= 16)
        // A butterfly rests on the foliage for a moment: the same place two frames running.
        let perched = [0.45, 0.55].map { u in
            BonsaiArt.shapes(BonsaiScene(style: .maple, growth: 6, air: BonsaiAir(kind: .butterfly, seed: 4, time: u * 11)), part: .air).last!.path.boundingRect
        }
        #expect(abs(perched[0].midX - perched[1].midX) < 1.5 && abs(perched[0].midY - perched[1].midY) < 1.5)
    }

    @Test func thePartsMakeTheWholePicture() {
        let scene = BonsaiScene(style: .cherry, growth: 3, droop: 0.6, sky: .snow, air: BonsaiAir(kind: .butterfly, seed: 2, time: 4), wet: 0.4, pour: 0.5)
        let parts = BonsaiPart.allCases.flatMap { BonsaiArt.shapes(scene, part: $0) }
        #expect(parts.map(\.path) == BonsaiArt.shapes(scene).map(\.path))
        #expect(BonsaiArt.rootLine(in: BonsaiArt.space) == 79.5)
        #expect(BonsaiArt.rootLine(in: CGSize(width: 264, height: 312)) == 238.5, "at the standard size")
    }

    @Test func witheringVisiblyChangesFoliagePostureSoilAndFallenLeavesForEveryStyle() {
        for style in BonsaiStyle.allCases {
            let fresh = BonsaiScene(style: style, growth: 4, droop: 0, light: .noon, year: 0.45)
            let withered = BonsaiScene(style: style, growth: 4, droop: 1, light: .noon, year: 0.45)

            // Ground gains fallen dry leaves/needles for every style (including juniper).
            let freshGround = BonsaiArt.shapes(fresh, part: .ground)
            let witheredGround = BonsaiArt.shapes(withered, part: .ground)
            #expect(witheredGround.count == freshGround.count + 1, "\(style): fallen dry foliage appears on neglect")

            // Soil pales visibly when parched vs fresh.
            let freshSoil = freshGround[6].color
            let witheredSoil = witheredGround[6].color
            #expect(witheredSoil.r > freshSoil.r + 0.08, "\(style): dry soil visibly pales")

            // Foliage shifts noticeably warmer/browner and tree canopy lowers when withered.
            let freshTree = BonsaiArt.shapes(fresh, part: .tree)
            let witheredTree = BonsaiArt.shapes(withered, part: .tree)
            let freshBounds = freshTree.reduce(CGRect.null) { $0.union($1.path.boundingRect) }
            let witheredBounds = witheredTree.reduce(CGRect.null) { $0.union($1.path.boundingRect) }
            #expect(witheredBounds.minY > freshBounds.minY + 1.0, "\(style): canopy visibly droops downward")

            // Primary foliage colour shifts strongly toward warm brown-olive (delta > 0.12 in RGB).
            let freshLeaf = freshTree[freshTree.count - 2].color
            let witheredLeaf = witheredTree[witheredTree.count - 2].color
            let colorDelta = abs(freshLeaf.r - witheredLeaf.r) + abs(freshLeaf.g - witheredLeaf.g) + abs(freshLeaf.b - witheredLeaf.b)
            #expect(colorDelta > 0.12, "\(style): leaf colour visibly dulls and browns (delta=\(colorDelta))")
        }

        // Growth pulse on watering stays inside tile and adds extra glints.
        let grown = BonsaiScene(style: .maple, growth: 3, droop: 0.2, pour: 0.72, grew: true)
        let tile = CGRect(origin: .zero, size: BonsaiArt.space).insetBy(dx: -1, dy: -1)
        for s in BonsaiArt.shapes(grown) where !s.path.isEmpty {
            #expect(tile.contains(s.path.boundingRect))
        }
    }

    @Test func ambientSunRainSnowAndAutumnLeavesAreDeterministicAndRestrained() {
        let tile = CGRect(origin: .zero, size: BonsaiArt.space).insetBy(dx: -1, dy: -1)

        // Clear day: soft warm sunlight glow and diagonal sunbeams in `.ground` (also visible in Reduce Motion), absent at night.
        let clearDay = BonsaiScene(style: .maple, growth: 5, light: .at(hour: 10), sky: .clear)
        let plainDay = BonsaiScene(style: .maple, growth: 5, light: .at(hour: 10), sky: nil)
        let clearNight = BonsaiScene(style: .maple, growth: 5, light: .at(hour: 23), sky: .clear)
        let sunGround = BonsaiArt.shapes(clearDay, part: .ground)
        let plainGround = BonsaiArt.shapes(plainDay, part: .ground)
        #expect(sunGround.count == plainGround.count + 3, "soft sun glow + diagonal sunbeams on a clear day")
        #expect(sunGround.prefix(3).allSatisfy { $0.color.a > 0.01 && $0.color.a < 0.2 && tile.contains($0.path.boundingRect) })
        #expect(BonsaiArt.shapes(clearNight, part: .ground).count == BonsaiArt.shapes(BonsaiScene(style: .maple, growth: 5, light: .at(hour: 23)), part: .ground).count, "no sunbeams at night")
        // Reduce Motion / paused state still shows static sun glow with zero air layer.
        #expect(!BonsaiArt.hasAir(clearDay))
        #expect(BonsaiArt.shapes(clearDay, part: .air).isEmpty)

        // Rain: <= 14 drops, tiny pot/ground ripples, wind-angled drift, and static resting beads on pot/stand.
        let rainCalm = BonsaiScene(style: .maple, growth: 5, sky: .rain, air: BonsaiAir(kind: .shower, seed: 5, time: 5, wind: 0))
        let rainWindy = BonsaiScene(style: .maple, growth: 5, sky: .rain, air: BonsaiAir(kind: .shower, seed: 5, time: 5, wind: 1))
        let calmRainShapes = BonsaiArt.shapes(rainCalm, part: .air)
        let windyRainShapes = BonsaiArt.shapes(rainWindy, part: .air)
        #expect(calmRainShapes.map(\.path) == BonsaiArt.shapes(rainCalm, part: .air).map(\.path), "deterministic rain")
        #expect(calmRainShapes.count == 2, "drops + pot/ground ripples")
        var dropCount = 0
        calmRainShapes[0].path.forEach { if case .move = $0 { dropCount += 1 } }
        #expect(dropCount >= 4 && dropCount <= 14, "restrained raindrop budget (<=14)")
        #expect(calmRainShapes[0].path != windyRainShapes[0].path, "wind angles raindrops")
        #expect(BonsaiArt.shapes(BonsaiScene(style: .maple, growth: 5, sky: .rain), part: .ground).count == plainGround.count + 1, "static resting rain beads")

        // Snow: <= 12 flakes across 2 soft layers, wind-angled drift, deterministic.
        let snowCalm = BonsaiScene(style: .juniper, growth: 5, sky: .snow, air: BonsaiAir(kind: .flurry, seed: 7, time: 6, wind: 0))
        let snowWindy = BonsaiScene(style: .juniper, growth: 5, sky: .snow, air: BonsaiAir(kind: .flurry, seed: 7, time: 6, wind: 1))
        let snowShapes = BonsaiArt.shapes(snowCalm, part: .air)
        #expect(snowShapes.map(\.path) == BonsaiArt.shapes(snowCalm, part: .air).map(\.path), "deterministic snow")
        #expect(snowShapes.count == 2, "two soft depth layers")
        #expect(snowShapes.map(\.path) != BonsaiArt.shapes(snowWindy, part: .air).map(\.path), "wind carries snowflakes")

        // Falling leaf: wind carries it horizontally; autumn leaf takes a warm dry/russet hue.
        let leafCalm = BonsaiScene(style: .maple, growth: 5, year: 0.82, air: BonsaiAir(kind: .leaf, seed: 2, time: 3.5, wind: 0))
        let leafWindy = BonsaiScene(style: .maple, growth: 5, year: 0.82, air: BonsaiAir(kind: .leaf, seed: 2, time: 3.5, wind: 1))
        let calmLeaf = BonsaiArt.shapes(leafCalm, part: .air)
        let windyLeaf = BonsaiArt.shapes(leafWindy, part: .air)
        #expect(calmLeaf.count == 1 && windyLeaf.count == 1)
        #expect(windyLeaf[0].path.boundingRect.midX > calmLeaf[0].path.boundingRect.midX + 2, "wind carries falling leaf")
        #expect(calmLeaf[0].color.r > calmLeaf[0].color.g, "autumn leaf has warm russet/amber tone")
    }
}

@MainActor @Suite struct BonsaiRedrawTests {
    @Test func breezeTicksGetTheSamePictureSoNothingIsRedrawn() {
        let m = BonsaiModel()
        m.calendar = utc
        m.load(preferences: BonsaiPreferences(enabled: true, style: .maple), garden: BonsaiGarden(trees: ["maple": BonsaiTree(planted: t0, lastWatered: t0, tended: 9)]))
        let start = BonsaiMotion.settled(t0).addingTimeInterval(BonsaiMotion.still)      // the top of a ten-minute span
        let weather = BonsaiWeather(sky: .snow, wind: 0.8)
        let first = m.scene(at: start, dark: false, weather: weather)
        for tick in 1..<600 {
            #expect(m.scene(at: start.addingTimeInterval(Double(tick) * BonsaiMotion.breeze), dark: false, weather: weather) == first)
        }
        #expect(BonsaiPicture(scene: first, part: .tree) == BonsaiPicture(scene: m.scene(at: start.addingTimeInterval(99), dark: false, weather: weather), part: .tree))
        // The wind only leans it; a change in the sky is another picture, as are the light hours later and the other palette.
        #expect(m.scene(at: start, dark: false, weather: BonsaiWeather(sky: .snow, wind: 0)) == first)
        #expect(m.scene(at: start, dark: false, weather: BonsaiWeather(sky: .clear)) != first)
        #expect(m.scene(at: start.addingTimeInterval(8 * 3600), dark: false, weather: weather) != first)
        #expect(m.scene(at: start, dark: true, weather: weather) != first)
        #expect(BonsaiMotion.settled(start) == start)
        #expect(BonsaiMotion.settled(start.addingTimeInterval(599)) == start)
    }
}

/// What the bonsai costs. The live app was not launched for this work, so this is the drawing itself: building the
/// shapes and filling them into a Retina bitmap with Core Graphics at the largest size the tree can be, timed on this
/// thread's CPU clock. It leaves out SwiftUI's own share (a timeline tick, one layer transform) and the window server's
/// compositing.
@MainActor @Suite struct BonsaiCostTests {
    static func threadCPU() -> Double {
        var t = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)
        return Double(t.tv_sec) + Double(t.tv_nsec) / 1e9
    }

    static func fill(_ shapes: [BonsaiShape], _ context: CGContext) {
        for s in shapes {
            let color = CGColor(srgbRed: s.color.r, green: s.color.g, blue: s.color.b, alpha: s.color.a)
            context.addPath(s.path.cgPath)
            if let w = s.line {
                context.setStrokeColor(color); context.setLineWidth(w); context.setLineCap(.round); context.strokePath()
            } else {
                context.setFillColor(color); context.fillPath()
            }
        }
    }

    /// Median and 95th percentile of this thread's CPU seconds over `runs` calls.
    static func measure(runs: Int = 300, _ body: (Int) -> Void) -> (median: Double, p95: Double) {
        for i in 0..<20 { body(i) }
        var samples: [Double] = []
        for i in 0..<runs {
            let start = threadCPU()
            body(i)
            samples.append(threadCPU() - start)
        }
        samples.sort()
        return (samples[runs / 2], samples[runs * 95 / 100])
    }

    @Test func theBreezeCostsAlmostNothingAnEventLittleAndARedrawIsRare() throws {
        let m = BonsaiModel()
        m.calendar = utc
        m.load(preferences: BonsaiPreferences(enabled: true, style: .maple),
               garden: BonsaiGarden(trees: ["maple": BonsaiTree(planted: t0, lastWatered: t0, tended: 60)]))
        let weather = BonsaiWeather(sky: .rain, wind: 0.6)
        let all = CGRect(origin: .zero, size: BonsaiArt.space)
        func bitmap(_ scale: CGFloat) throws -> CGContext {
            let context = try #require(CGContext(data: nil, width: Int(BonsaiArt.space.width * scale), height: Int(BonsaiArt.space.height * scale),
                                                 bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                 bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.scaleBy(x: scale, y: scale)
            return context
        }
        // Retina, at the panel's usual size and at the largest it draws the tree.
        let standard: CGFloat = 2 * BonsaiLayout.panelScale(width: 260), largest: CGFloat = 2 * BonsaiLayout.panelScales.upperBound
        let context = try bitmap(largest), usual = try bitmap(standard)
        func scene(_ style: BonsaiStyle, air: BonsaiAir? = nil, pour: Double? = nil) -> BonsaiScene {
            BonsaiScene(style: style, growth: 6, droop: 0.2, light: .at(hour: 10), year: 0.3, sky: .rain, air: air, wet: 0.5, pour: pour)
        }

        // One breeze tick: what the view does six times a second. The picture for this ten minutes (found, not made),
        // "is anything in the air?" (no), the words on hover, and the lean. Nothing is drawn.
        let start = BonsaiMotion.settled(t0).addingTimeInterval(BonsaiMotion.still)
        let tick = Self.measure(runs: 2000) { i in
            let date = start.addingTimeInterval(Double(i % 3000) * BonsaiMotion.breeze)
            let s = m.scene(at: date, dark: false, weather: weather)
            _ = m.air(at: date, weather: nil)
            _ = m.help(at: date)
            _ = m.value(at: date)
            _ = BonsaiMotion.lean(.maple, time: Double(i) * BonsaiMotion.breeze, night: 1 - s.light.day, wind: weather.wind)
        }
        // One frame of each kind of event: the air layer cleared and drawn afresh, twenty times a second while it lasts.
        var frames: [(kind: BonsaiEventKind, median: Double)] = []
        for kind in BonsaiEventKind.allCases {
            let style: BonsaiStyle = kind == .bee ? .cherry : .maple
            let frame = Self.measure(runs: 200) { i in
                context.clear(all)
                Self.fill(BonsaiArt.shapes(scene(style, air: BonsaiAir(kind: kind, seed: i, time: kind.length * Double(i % 200) / 200)), part: .air), context)
            }
            frames.append((kind, frame.median))
        }
        // The dearest kind: its frame's cost at its rate, for as long as it lasts.
        func load(_ f: (kind: BonsaiEventKind, median: Double)) -> Double { f.median / BonsaiMotion.interval(BonsaiConditions(), pouring: false, event: f.kind) }
        let worst = frames.max { load($0) * $0.kind.length < load($1) * $1.kind.length }!
        // The share of time it is in the air if every event were that kind: at most one in five minutes, in seven slots of ten.
        let airborne = BonsaiEvents.chance * worst.kind.length / BonsaiEvents.slot
        let events = load(worst) * airborne
        // A full redraw (the light moved on, every ten minutes; a drink; a change of size), the heaviest of the three.
        var redraws: [(style: BonsaiStyle, large: Double, usual: Double)] = []
        for style in BonsaiStyle.allCases {
            let large = Self.measure(runs: 100) { _ in
                context.clear(all)
                Self.fill(BonsaiArt.shapes(scene(style)), context)
            }
            let normal = Self.measure(runs: 100) { _ in
                usual.clear(all)
                Self.fill(BonsaiArt.shapes(scene(style)), usual)
            }
            redraws.append((style, large.median, normal.median))
        }
        let redraw = redraws.map(\.large).max()!
        // One frame of a drink: every part.
        let drink = Self.measure(runs: 100) { i in
            context.clear(all)
            Self.fill(BonsaiArt.shapes(scene(.maple, pour: Double(i % 50) / 50)), context)
        }
        let breeze = tick.median / BonsaiMotion.breeze
        let idle = redraw / BonsaiMotion.still
        print(String(format: "BONSAI COST v2 (debug build, one tree, Core Graphics into a %.1fx bitmap = %d x %d px, thread CPU time):",
                     largest, context.width, context.height))
        print(String(format: "  breeze tick (scene, air, words and lean looked up; nothing drawn): median %.2f us, p95 %.2f us; at %.0f a second = %.5f%% of one core",
                     tick.median * 1e6, tick.p95 * 1e6, 1 / BonsaiMotion.breeze, breeze * 100))
        for f in frames {
            let rate = 1 / BonsaiMotion.interval(BonsaiConditions(), pouring: false, event: f.kind)
            print(String(format: "  event frame, %@: median %.0f us; at %.0f a second = %.3f%% of one core for its %.0f s", f.kind.rawValue as NSString, f.median * 1e6,
                         rate, f.median * rate * 100, f.kind.length))
        }
        print(String(format: "  events over the day (were they all %@, %.1f%% of the time in the air): %.5f%% of one core", worst.kind.rawValue as NSString, airborne * 100, events * 100))
        for r in redraws {
            print(String(format: "  full redraw, %@: median %.2f ms at the largest size, %.2f ms at the standard size (%.0fx)", r.style.rawValue as NSString,
                         r.large * 1e3, r.usual * 1e3, standard))
        }
        print(String(format: "  full redraw once every %.0f s = %.5f%% of one core", BonsaiMotion.still, idle * 100))
        print(String(format: "  a drink: median %.2f ms a frame; %.0f frames over %.1f s = %.0f ms in all",
                     drink.median * 1e3, BonsaiMotion.pourSeconds / BonsaiMotion.pour, BonsaiMotion.pourSeconds,
                     drink.median * 1e3 * BonsaiMotion.pourSeconds / BonsaiMotion.pour))
        #expect(breeze + idle + events < 0.001, "the breeze, the ten-minute redraw and the events together stay under a tenth of a percent of a core")
        #expect(frames.allSatisfy { $0.median < BonsaiMotion.event / 10 }, "an event's frame is a small part of its twentieth of a second")
        #expect(redraw < 0.03, "a redraw fits inside a frame or two")
        #expect(drink.median < BonsaiMotion.pour, "a drink's frame fits in its thirtieth of a second")
    }
}
