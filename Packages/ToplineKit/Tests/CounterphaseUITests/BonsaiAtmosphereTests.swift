// The bonsai's sky and weather (Bonsai/BonsaiAtmosphere.swift): the night sky easing in through dusk, the Brief's
// weather in the tree's terms, and every combination of light, sky and wind drawn within the tile and within budget.

import Testing
import Foundation
import SwiftUI
@testable import CounterphaseUI

@Suite struct BonsaiAtmosphereTests {
    static let tile = CGRect(origin: .zero, size: BonsaiArt.space).insetBy(dx: -1, dy: -1)

    @Test func theNightSkyEasesInThroughDuskAndOutAtDawn() {
        let noon = BonsaiAtmosphere.night(.at(hour: 13))
        let dusk = BonsaiAtmosphere.night(.at(hour: 19.8))
        let night = BonsaiAtmosphere.night(.at(hour: 23))
        #expect(noon == 0 && night == 1)
        #expect(dusk > 0.05 && dusk < 0.95, "partway through dusk: \(dusk)")
        #expect(!BonsaiLight.at(hour: 13).isNight && BonsaiLight.at(hour: 23).isNight)
        // Never falls back as the evening goes on, and rises again before dawn's end.
        var last = 0.0
        for h in stride(from: 17.0, through: 24, by: 0.25) {
            let n = BonsaiAtmosphere.night(.at(hour: h))
            #expect(n >= last - 1e-12, "\(h)")
            last = n
        }
        #expect(BonsaiAtmosphere.night(.at(hour: 4)) == 1 && BonsaiAtmosphere.night(.at(hour: 9)) == 0)
    }

    @Test func theMoonAndStarsComeOutAtNightEvenWithNoWeatherReading() {
        let day = BonsaiScene(style: .maple, light: .at(hour: 12))
        let night = BonsaiScene(style: .maple, light: .at(hour: 23))
        #expect(BonsaiArt.shapes(day, part: .sky).isEmpty, "nothing in a clear day sky")
        let sky = BonsaiArt.shapes(night, part: .sky)
        #expect(sky.count == 4, "two glows, the crescent, the stars")
        #expect(sky.allSatisfy { $0.line == nil && $0.color.a > 0.02 && Self.tile.contains($0.path.boundingRect) })
        // Rain hides the stars and dims the moon; it does not take the moon away.
        let rainy = BonsaiArt.shapes(BonsaiScene(style: .maple, light: .at(hour: 23), sky: .rain), part: .sky)
        #expect(rainy.count == 3 + 3, "a soft wash, the moon, no stars")
        #expect(BonsaiAtmosphere.stars(.rain) == 0 && BonsaiAtmosphere.moon(.rain) > 0)
        // The moon is opposite the sun: east in the evening, west before dawn.
        let evening = BonsaiScene(style: .maple, light: BonsaiLight(sun: 0.9, day: 0, warmth: 0))
        let early = BonsaiScene(style: .maple, light: BonsaiLight(sun: -0.9, day: 0, warmth: 0))
        #expect(BonsaiArt.shapes(evening, part: .sky)[2].path.boundingRect.midX < 44)
        #expect(BonsaiArt.shapes(early, part: .sky)[2].path.boundingRect.midX > 44)
    }

    @Test func theBriefsWeatherMapsToTheTreesTerms() {
        #expect(BonsaiWeather(nil) == nil, "no reading: fair and calm")
        let cases: [(Int, BonsaiSky)] = [(0, .clear), (2, .clear), (3, .cloudy), (45, .mist), (53, .drizzle), (63, .rain),
                                          (81, .rain), (95, .rain), (73, .snow), (86, .snow)]
        for (code, sky) in cases {
            #expect(BonsaiWeather(BriefWeather(place: "Testville", temperature: 5, sky: "?", code: code))?.sky == sky, "\(code)")
        }
        #expect(BonsaiWeather(BriefWeather(place: "Testville", temperature: 1, sky: "Light snow"))?.sky == .snow)
        #expect(BonsaiWeather.windiness(5) == 0 && BonsaiWeather.windiness(nil) == 0 && BonsaiWeather.windiness(80) == 1)
        let breezy = BonsaiWeather(BriefWeather(place: "Testville", temperature: 12, sky: "clear", code: 0, wind: 30))!
        #expect(breezy.wind >= BonsaiAtmosphere.windy && BonsaiAtmosphere.animates(breezy), "windy: wisps")
        #expect(!BonsaiAtmosphere.animates(BonsaiWeather(sky: .clear, wind: 0.1)), "a light breeze: still air")
        #expect(!BonsaiAtmosphere.animates(BonsaiWeather(sky: .cloudy)) && !BonsaiAtmosphere.animates(nil))
        #expect(BonsaiAtmosphere.animates(BonsaiWeather(sky: .rain)) && BonsaiAtmosphere.animates(BonsaiWeather(sky: .snow)))
    }

    @Test func weatherTicksOnlyWhileItMovesAndMotionIsAllowed() {
        let rain = BonsaiWeather(sky: .rain)
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: false, weather: rain) == BonsaiMotion.atmosphere)
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: false, weather: BonsaiWeather(sky: .clear)) == BonsaiMotion.breeze)
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: false, weather: nil) == BonsaiMotion.breeze)
        #expect(BonsaiMotion.interval(BonsaiConditions(), pouring: false, event: .shower, weather: rain) == BonsaiMotion.event)
        for still in [BonsaiConditions(reduceMotion: true), BonsaiConditions(lowPower: true), BonsaiConditions(windowActive: false)] {
            #expect(BonsaiMotion.interval(still, pouring: false, weather: rain) == BonsaiMotion.still)
        }
        #expect(BonsaiMotion.atmosphere >= 1.0 / 30)
    }

    @Test func heldStillTheWeatherIsOneQuietFrameAndTheTwinkleIsGone() {
        let still = BonsaiScene(style: .juniper, light: .at(hour: 23), sky: .snow)
        #expect(BonsaiArt.hasWeather(still), "snow still shows when held still")
        #expect(BonsaiArt.shapes(still, part: .weather).map(\.path) == BonsaiArt.shapes(still, part: .weather).map(\.path))
        let clearNight = BonsaiScene(style: .juniper, light: .at(hour: 23))
        #expect(!BonsaiArt.hasWeather(clearNight), "no twinkle without motion")
        var moving = clearNight
        moving.ambient = 3
        #expect(BonsaiArt.hasWeather(moving) && BonsaiArt.shapes(moving, part: .weather).count == 1, "three stars twinkle")
        var later = moving
        later.ambient = 4.5
        #expect(BonsaiArt.shapes(moving, part: .weather)[0].path != BonsaiArt.shapes(later, part: .weather)[0].path)
        // By day, calm and dry: nothing at all.
        var calmDay = BonsaiScene(style: .juniper, light: .at(hour: 12), sky: .clear)
        calmDay.ambient = 3
        #expect(!BonsaiArt.hasWeather(calmDay) && BonsaiArt.shapes(calmDay, part: .weather).isEmpty)
    }

    @Test func rainFallsSnowDriftsAndWindBlowsWithoutTouchingTheStillParts() {
        let base = BonsaiScene(style: .maple, growth: 5, light: .at(hour: 10), sky: .rain)
        var rain = base
        rain.ambient = 2
        var later = rain
        later.ambient = 2.4
        #expect(BonsaiArt.shapes(rain, part: .weather).map(\.path) != BonsaiArt.shapes(later, part: .weather).map(\.path), "it falls")
        var windy = rain
        windy.wind = 0.9
        #expect(BonsaiArt.shapes(windy, part: .weather).count > BonsaiArt.shapes(rain, part: .weather).count, "wisps")
        for part in [BonsaiPart.sky, .ground, .tree] {
            #expect(BonsaiArt.shapes(windy, part: part).map(\.path) == BonsaiArt.shapes(base, part: part).map(\.path), "\(part)")
        }
        var snow = BonsaiScene(style: .cherry, light: .at(hour: 15), sky: .snow)
        snow.ambient = 1
        #expect(BonsaiArt.shapes(snow, part: .weather).count == 2, "two depths of flakes")
    }

    @Test func everyLightSkyAndWindCombinationDrawsWithinTheTile() {
        for style in BonsaiStyle.allCases {
            for hour in [6.5, 12, 19.8, 23] {
                for sky in [nil, BonsaiSky.clear, .cloudy, .mist, .drizzle, .rain, .snow] {
                    for wind in [0.0, 0.5, 1] {
                        for dark in [false, true] {
                            for ambient in [nil, 0.0, 7.3, 86_399] as [Double?] {
                                let scene = BonsaiScene(style: style, growth: 5, light: .at(hour: hour), dark: dark, sky: sky,
                                                        wind: wind, ambient: ambient)
                                let all = BonsaiArt.shapes(scene)
                                #expect(all.count < 90)
                                let weather = BonsaiArt.shapes(scene, part: .weather)
                                #expect(weather.count <= 6, "a handful of shapes")
                                #expect(BonsaiArt.hasWeather(scene) == !weather.isEmpty, "\(style) \(hour) \(String(describing: sky)) \(wind)")
                                for s in all + weather where !s.path.isEmpty {
                                    let b = s.path.boundingRect
                                    #expect(b.minX.isFinite && b.minY.isFinite && b.width.isFinite && b.height.isFinite)
                                    #expect(Self.tile.contains(b), "\(style) \(hour) \(String(describing: sky)) \(wind): \(b)")
                                    #expect(s.color.a >= 0 && s.color.a <= 1)
                                }
                            }
                        }
                    }
                }
            }
        }
        let parts = BonsaiPart.allCases.flatMap {
            BonsaiArt.shapes(BonsaiScene(style: .maple, light: .at(hour: 23), sky: .snow, wind: 0.8, ambient: 4), part: $0)
        }
        #expect(parts.map(\.path) == BonsaiArt.shapes(BonsaiScene(style: .maple, light: .at(hour: 23), sky: .snow, wind: 0.8, ambient: 4)).map(\.path))
    }
}
