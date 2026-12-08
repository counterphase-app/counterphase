// The Brief's quiet top (4 December 2026) in all four themes (Light, Graphite, Black, Mocha): the greeting, the date with
// the time, and the one weather chip; with a full old bar (only the weather shows; the "moved to the side panel" line
// once), on a travel day (the destination's reading), and at narrow widths (the chip under the date). Synthetic values
// only. Always checks that it renders; writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct BriefTopBarSnapshotTests {
    static func settings(_ n: Int) -> BriefSettings {
        let fetched = MailFixtures.now.addingTimeInterval(-300)
        let fx = BriefChipSpec(.currency, from: "GBP", to: "EUR")
        let btc = BriefChipSpec(.crypto, coin: "bitcoin", vs: "gbp")
        let stock = BriefChipSpec(.stock, symbol: "EXMP")
        let all: [BriefChipSpec] = [
            BriefChipSpec(.clock), BriefChipSpec(.worldClock, zone: "America/New_York"),
            BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24"), BriefChipSpec(.flight, date: "2026-12-20", flight: "BA117"),
            fx, btc, stock,
        ]
        let readings: [String: ChipReading] = [
            fx.id: ChipReading(value: ChipValue("1.1834", secondary: "1 Dec", tint: .faint), fetchedAt: fetched),
            btc.id: ChipReading(value: ChipValue("£45,210", secondary: "▼ 1.7%", tint: .down), fetchedAt: fetched),
            stock.id: ChipReading(value: ChipValue("US$210.00", secondary: "▲ 5.0%", tint: .up), fetchedAt: fetched),
        ]
        let chips = n == 0 ? [] : n == 3 ? Array(all.prefix(3)) : all
        return BriefSettings(chips: chips, readings: readings,
                             consented: [BriefChipHosts.currency, BriefChipHosts.crypto, BriefChipHosts.stock], nudge: n == 0)
    }

    /// The owner's bar of 3 December: the clock, two other clocks, weather that changes through the day, a rate that
    /// went up, and a countdown and a flight; added in a mixed order to show the grouping.
    static func grouped() -> BriefSettings {
        let fetched = MailFixtures.now.addingTimeInterval(-300)
        let fx = BriefChipSpec(.currency, from: "GBP", to: "CHF")
        let btc = BriefChipSpec(.crypto, coin: "bitcoin", vs: "gbp")
        let chips: [BriefChipSpec] = [
            BriefChipSpec(.clock), BriefChipSpec(.worldClock, zone: "Asia/Hong_Kong"), fx, BriefChipSpec(.weather, place: "Testville"),
            BriefChipSpec(.worldClock, zone: "America/New_York"), BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24"), btc,
            BriefChipSpec(.flight, date: "2026-12-20", flight: "BA117"),
        ]
        let hours = weatherDay(sky: { h in h < 11 ? 3 : h < 14 ? 63 : h < 18 ? 3 : 0 }, temp: { h in h < 11 ? 9 : h < 14 ? 11 : h < 18 ? 10 : 7 })
        return BriefSettings(chips: chips, weather: BriefWeather(place: "Testville", temperature: 9, sky: "cloudy", code: 3, isDay: true, hours: hours),
                             readings: [fx.id: ChipReading(value: ChipValue("1.1016", secondary: "1 Dec", tint: .faint, trend: .up), fetchedAt: fetched),
                                        btc.id: ChipReading(value: ChipValue("£45,210", secondary: "▼ 1.7%", tint: .down), fetchedAt: fetched)],
                             consented: [BriefChipHosts.currency, BriefChipHosts.crypto, BriefChipHosts.weather])
    }

    func render(_ n: Int, theme: MailPolishSnapshotTests.Theme, width: CGFloat = 900) throws {
        try render(Self.settings(n), name: "topbar-\(n)-\(Int(width))-\(theme.rawValue)", theme: theme, width: width)
    }

    func render(_ settings: BriefSettings, name: String, theme: MailPolishSnapshotTests.Theme, width: CGFloat = 900) throws {
        let model = BriefFixtures.model(settings: settings)
        let view = BriefHero(model: model, now: MailFixtures.now)
            .padding(.horizontal, 28)
            .frame(width: width, height: 200, alignment: .top)
            .background(Color.clear)
        let content = view
            .modifier(TopBarGround())
            .counterphaseTheme()
            .environment(\.colorScheme, theme == .light ? .light : .dark)
            .environment(\.apDarkStyle, theme == .graphite ? .graphite : theme == .mocha ? .mocha : .black)
            .environment(\.apStaticRendering, true)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2) && image.height == 400)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    /// The old full bar: only the weather chip is left on the Brief; with the moved line, once.
    @Test(arguments: MailPolishSnapshotTests.Theme.allCases)
    func quietTop(_ theme: MailPolishSnapshotTests.Theme) throws {
        for w: CGFloat in [1100, 620, 460] { try render(Self.grouped(), name: "brieftop-\(Int(w))-\(theme.rawValue)", theme: theme, width: w) }
        var moved = Self.grouped()
        moved.movedLine = BriefChipPlacement.movedLine(moved.chips)
        try render(moved, name: "brieftop-moved-900-\(theme.rawValue)", theme: theme)
        try render(Self.settings(0), name: "brieftop-noweather-900-\(theme.rawValue)", theme: theme)
    }

    /// A travel day: the chip carries the destination ("→ Lisbon 17°").
    @Test(arguments: MailPolishSnapshotTests.Theme.allCases)
    func travelDay(_ theme: MailPolishSnapshotTests.Theme) throws {
        var s = Self.grouped()
        s.days = Self.tripDays()
        try render(s, name: "brieftop-trip-900-\(theme.rawValue)", theme: theme)
    }

    static func tripDays() -> [DayKey: DayWeather] {
        let cal = BriefFixtures.model().calendar
        let today = DayKey.of(MailFixtures.now, calendar: cal)
        return [today: DayWeather(homeName: "Testville", home: DayForecast(day: today, code: 3, high: 9, low: 4),
                                  away: TripStop(town: "Lisbon", kind: .flight, reason: "Flight to Lisbon"), awayName: "Lisbon",
                                  awayForecast: DayForecast(day: today, code: 0, high: 17, low: 11))]
    }

    @Test func onlyTheWeatherChipStaysOnTheBrief() {
        let model = BriefFixtures.model(settings: Self.grouped())
        let d = BriefHeroWeather.display(model.settings, now: MailFixtures.now, calendar: model.calendar)
        #expect(d?.spec.kind == .weather && d?.label == "Testville")
        var trip = Self.grouped()
        trip.days = Self.tripDays()
        let t = BriefHeroWeather.display(trip, now: MailFixtures.now, calendar: model.calendar)
        #expect(t?.value.secondary == "→ Lisbon 17°" && t?.value.help.contains("Lisbon today (Flight to Lisbon)") == true)
        #expect(BriefHeroWeather.display(Self.settings(7), now: MailFixtures.now, calendar: model.calendar) == nil, "no weather: no chip")
        #expect(BriefText.dateLine(MailFixtures.now, calendar: model.calendar).contains(" · "))
    }

    @Test func fixtureWeatherShowsOnceItHasAReading() {
        let model = BriefFixtures.model()
        #expect(!ChipDisplays.compute(model.settings, now: MailFixtures.now, calendar: model.calendar).contains { $0.spec.kind == .weather })
        model.settings.weather = BriefWeather(place: "Testville", temperature: 7, sky: "partly cloudy")
        let w = ChipDisplays.compute(model.settings, now: MailFixtures.now, calendar: model.calendar).first { $0.spec.kind == .weather }
        #expect(w?.label == "Testville" && w?.value.text == "7° partly cloudy" && w?.value.attribution == .openMeteo)
    }
}

/// The Brief's ground behind the bar.
private struct TopBarGround: ViewModifier {
    @Environment(\.apPalette) private var p
    func body(content: Content) -> some View { content.background(p.background) }
}
