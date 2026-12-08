// The top bar's groups and cues (owner, 3 December 2026): chips grouped by kind with your order kept within a group,
// "+N" per group, weather's day in parts (steady or changing, only the parts still ahead), each kind's glyph and
// accent, and Open-Meteo's hourly answer read in the place's own hours. Synthetic data only.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

/// A day of hours at a place on the UTC offset `offset`: 00:00 to 23:00 local on 1 December 2026, from `sky(hour)` and
/// `temp(hour)`.
func weatherDay(offset: Int = 0, sky: (Int) -> Int, temp: (Int) -> Double) -> [WeatherHour] {
    let midnightUTC = Date(timeIntervalSince1970: 1_796_083_200)      // 1 December 2026 00:00 UTC
    return (0..<24).map { h in
        WeatherHour(time: midnightUTC.addingTimeInterval(TimeInterval(h * 3600 - offset)), hour: h, temperature: temp(h), code: sky(h),
                    isDay: (8..<16).contains(h))
    }
}

@Suite struct BriefChipGroupingTests {
    let cal = london()

    // MARK: Order and groups

    @Test func barOrderIsByGroupWithYourOrderWithin() {
        let specs: [BriefChipSpec] = [
            BriefChipSpec(.currency, from: "GBP", to: "CHF"), BriefChipSpec(.worldClock, zone: "Asia/Hong_Kong"),
            BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24"), BriefChipSpec(.weather, place: "Testville"),
            BriefChipSpec(.worldClock, zone: "Australia/Sydney"), BriefChipSpec(.clock), BriefChipSpec(.stock, symbol: "EXMP"),
            BriefChipSpec(.flight, flight: "BA117"), BriefChipSpec(.crypto, coin: "bitcoin"),
        ]
        let arranged = BriefChipOrder.arranged(specs)
        #expect(arranged.map(\.kind) == [.clock, .worldClock, .worldClock, .weather, .currency, .stock, .crypto, .countdown, .flight])
        #expect(arranged[1].zone == "Asia/Hong_Kong" && arranged[2].zone == "Australia/Sydney", "your order within the group")
        #expect(arranged.map(\.kind.group) == [.time, .time, .time, .weather, .money, .money, .money, .other, .other])
        #expect(BriefChipOrder.arranged(arranged) == arranged, "stable")
    }

    // MARK: Weather through the day

    @Test func steadyDayIsOneLine() {
        let hours = weatherDay(sky: { _ in 53 }, temp: { 10 + Double($0 % 2) })
        let day = WeatherDayParts.summarise(hours, now: at("2026-12-01 07:30"))
        guard case .steady(let sky, let low, let high, let parts)? = day else { Issue.record("expected steady, got \(String(describing: day))"); return }
        #expect(sky == .drizzle && low >= 10 && high <= 11 && parts == WeatherDayPart.allCases)
        #expect(WeatherDayParts.steadyPhrase(parts) == "all day")
        #expect(WeatherDayParts.steadyPhrase([.afternoon, .evening]) == "rest of the day" && WeatherDayParts.steadyPhrase([.evening]) == "tonight")
    }

    @Test func changingDayListsOnlyThePartsStillAhead() {
        // Cloud in the morning, rain at midday, cloud in the afternoon, clear in the evening; cooling after dark.
        let hours = weatherDay(sky: { h in h < 11 ? 3 : h < 14 ? 63 : h < 18 ? 3 : 0 },
                               temp: { h in h < 11 ? 9 : h < 14 ? 11 : h < 18 ? 10 : 7 })
        let morning = WeatherDayParts.parts(hours, now: at("2026-12-01 07:00"))
        #expect(morning.map(\.part) == WeatherDayPart.allCases)
        #expect(morning.map(\.sky) == [.cloudy, .rain, .cloudy, .clear] && morning.map(\.temperature) == [9, 11, 10, 7])
        #expect(morning.last?.symbol == "moon.stars", "evening is after dark")
        // At 16:13 only the afternoon (from now) and the evening are left.
        let late = WeatherDayParts.summarise(hours, now: at("2026-12-01 16:13"))
        guard case .changing(let parts)? = late else { Issue.record("expected changing"); return }
        #expect(parts.map(\.part) == [.afternoon, .evening])
        #expect(WeatherDayParts.sentence(parts) == "Afternoon cloudy 10°, evening clear 7°.")
        // After 23:00 nothing of today is left; a reading from yesterday says nothing either.
        #expect(WeatherDayParts.summarise(hours, now: at("2026-12-01 23:30")) == nil)
        #expect(WeatherDayParts.summarise(hours, now: at("2026-12-02 09:00")) == nil)
    }

    @Test func aPartTakesRainWhenItFallsForAThirdOfIt() {
        // Midday 11–13: one hour of rain in three counts; afternoon 14–17: one hour in four does not.
        let hours = weatherDay(sky: { h in h == 12 || h == 15 ? 61 : 2 }, temp: { _ in 8 })
        let parts = WeatherDayParts.parts(hours, now: at("2026-12-01 06:00"))
        #expect(parts.map(\.sky) == [.partly, .rain, .partly, .partly])
        #expect(WeatherDayParts.laterPhrase(now: .partly, ahead: parts) == "rain later")
        #expect(WeatherDayParts.laterPhrase(now: .rain, ahead: [parts[1], parts[2]]) == "drier later")
    }

    @Test func temperaturesSpreadingCountsAsChanging() {
        let hours = weatherDay(sky: { _ in 3 }, temp: { h in h < 12 ? 2 : 9 })
        guard case .changing? = WeatherDayParts.summarise(hours, now: at("2026-12-01 07:00")) else { Issue.record("expected changing"); return }
    }

    @Test func partsFollowThePlacesOwnHours() {
        // Sydney is 11 h ahead: at 16:13 in London it is 03:13 there, so the whole of Sydney's next day is ahead.
        let sydney = weatherDay(offset: 11 * 3600, sky: { _ in 0 }, temp: { _ in 24 })
        let nextDay = sydney.map { WeatherHour(time: $0.time.addingTimeInterval(86_400), hour: $0.hour, temperature: $0.temperature, code: $0.code, isDay: $0.isDay) }
        #expect(WeatherDayParts.parts(nextDay, now: at("2026-12-01 16:13")).map(\.part) == WeatherDayPart.allCases)
    }

    @Test func weatherChipSaysSteadyOrCarriesSteps() throws {
        let changing = weatherDay(sky: { h in h < 11 ? 3 : h < 14 ? 63 : h < 18 ? 3 : 0 }, temp: { h in h < 11 ? 9 : h < 14 ? 11 : h < 18 ? 10 : 7 })
        let w = BriefWeather(place: "Testville", temperature: 9, sky: "cloudy", code: 3, isDay: true, hours: changing)
        let v = try #require(WeatherChip(spec: BriefChipSpec(.weather, place: "Testville"), reading: w).value(now: at("2026-12-01 10:30")))
        #expect(v.text == "9° cloudy" && v.glyph == "cloud" && v.secondary == "rain later")
        #expect(v.steps?.map(\.label) == ["Morning", "Midday", "Afternoon", "Evening"] && v.steps?.map(\.text) == ["9°", "11°", "10°", "7°"])
        #expect(v.help.contains("Morning cloudy 9°, midday rain 11°, afternoon cloudy 10°, evening clear 7°."))

        let steady = BriefWeather(place: "Testville", temperature: 11, sky: "drizzle", code: 53, isDay: true,
                                  hours: weatherDay(sky: { _ in 53 }, temp: { _ in 11 }))
        let s = try #require(WeatherChip(spec: BriefChipSpec(.weather), reading: steady).value(now: at("2026-12-01 09:00")))
        #expect(s.text == "11° drizzle" && s.secondary == "all day" && s.steps == nil && s.help.contains("Drizzle all day, 11°."))

        let old = BriefWeather(place: "Testville", temperature: 7, sky: "partly cloudy")
        let o = try #require(WeatherChip(spec: BriefChipSpec(.weather), reading: old).value(now: at("2026-12-01 09:00")))
        #expect(o.text == "7° partly cloudy" && o.secondary == nil && o.steps == nil && o.glyph == nil, "a reading without hours is one line")
    }

    @Test func openMeteoHourlyIsReadInThePlacesHours() throws {
        // Two hours of a forecast for a place one hour ahead of UTC.
        let json = #"""
            {"utc_offset_seconds":3600,"current":{"time":"2026-12-01T10:30","temperature_2m":8.6,"weather_code":61,"is_day":1},
             "hourly":{"time":["2026-12-01T00:00","2026-12-01T13:00"],"temperature_2m":[4.2,null],"weather_code":[3,61],"is_day":[0,1]}}
            """#
        let w = try OpenMeteoWeather.parseForecast(Data(json.utf8), place: "Testville")
        #expect(w.temperature == 9 && w.sky == "rain" && w.code == 61 && w.isDay == true)
        #expect(w.hours.count == 1, "an hour without a temperature is left out")
        #expect(w.hours.first?.hour == 0 && w.hours.first?.isDay == false)
        #expect(w.hours.first?.time == Date(timeIntervalSince1970: 1_796_083_200 - 3600), "local midnight, one hour ahead of UTC")
        let url = OpenMeteoWeather.forecastURL(latitude: 51.5, longitude: -0.12)
        #expect(url.host == "api.open-meteo.com" && url.query?.contains("hourly=temperature_2m,weather_code,is_day") == true)
    }

    // MARK: Each kind's cue

    @Test func eachKindHasItsOwnCue() {
        let now = at("2026-12-01 16:13")
        func style(_ spec: BriefChipSpec, _ v: ChipValue = ChipValue("x"), _ s: ChipDisplay.State = .ready) -> ChipStyle {
            ChipStyles.style(spec: spec, value: v, state: s, now: now)
        }
        #expect(style(BriefChipSpec(.clock)) == ChipStyle(glyph: "clock", accent: .neutral))
        #expect(style(BriefChipSpec(.worldClock, zone: "Asia/Hong_Kong")) == ChipStyle(glyph: "moon", accent: .neutral), "00:13 there")
        #expect(style(BriefChipSpec(.worldClock, zone: "America/New_York")) == ChipStyle(glyph: "sun.max", accent: .neutral), "11:13 there")
        #expect(style(BriefChipSpec(.weather), ChipValue("9°", glyph: "cloud.rain")) == ChipStyle(glyph: "cloud.rain", accent: .sky))
        let fx = BriefChipSpec(.currency, from: "GBP", to: "CHF")
        #expect(style(fx, ChipValue("1.1", trend: .up)) == ChipStyle(glyph: "arrow.up.right", accent: .money, glyphTint: .up))
        #expect(style(fx, ChipValue("1.1", trend: .down)) == ChipStyle(glyph: "arrow.down.right", accent: .money, glyphTint: .down))
        #expect(style(fx) == ChipStyle(glyph: "arrow.left.arrow.right", accent: .money))
        #expect(style(BriefChipSpec(.stock, symbol: "EXMP"), ChipValue("1", tint: .down)).glyph == "chart.line.downtrend.xyaxis")
        #expect(style(BriefChipSpec(.crypto, coin: "bitcoin")).accent == .money)
        #expect(style(BriefChipSpec(.countdown, date: "2026-12-24")) == ChipStyle(glyph: "hourglass", accent: .dates))
        #expect(style(BriefChipSpec(.flight, flight: "BA117")) == ChipStyle(glyph: "airplane", accent: .dates))
        #expect(style(fx, ChipValue("1.1", trend: .up), .stale).accent == .money, "a stale value keeps its cue")
        for s in [ChipDisplay.State.loading, .needsConsent, .problem] {
            #expect(style(fx, ChipValue("…"), s) == ChipStyle(glyph: "arrow.left.arrow.right", accent: .neutral), "no colour without a live value")
        }
        // Every palette gives the accents a colour and the neutral none.
        for p in [APPalette.light, .black, .mocha, .graphite] {
            #expect(p.chipAccent(.neutral) == nil && p.chipAccent(.sky) != nil && p.chipAccent(.money) != nil && p.chipAccent(.dates) != nil)
        }
    }
}
