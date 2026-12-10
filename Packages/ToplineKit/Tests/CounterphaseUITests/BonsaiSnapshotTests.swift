// The bonsai's art, rendered offscreen with ImageRenderer (no window). Always checks that every scene renders; writes
// PNG sheets only when COUNTERPHASE_SNAPSHOTS names a folder outside the repository.

import Testing
import SwiftUI
import AppKit
@testable import CounterphaseUI

@MainActor @Suite struct BonsaiSnapshotTests {
    func write(_ name: String, background: Color, scale: CGFloat = 2, @ViewBuilder _ content: () -> some View) throws {
        let view = content().padding(16).background(background)
        let renderer = ImageRenderer(content: view)
        renderer.scale = scale
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width > 0)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    /// One tree at `size` times the art's own 88 × 104.
    func tile(_ scene: BonsaiScene, _ caption: String, ink: Color, size: CGFloat = 1.25) -> some View {
        VStack(spacing: 2) {
            BonsaiPicture(scene: scene).frame(width: BonsaiLayout.tile.width * size, height: BonsaiLayout.tile.height * size)
            Text(caption).font(.system(size: 9)).foregroundStyle(ink)
        }
    }

    /// The size the panel draws them at in its widest section.
    static let panelSize = BonsaiLayout.panelScales.upperBound

    /// The three plants at the panel's size, full grown and half grown.
    @Test(arguments: [false, true])
    func theThreeTreesAtThePanelsSize(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        let size = Self.panelSize
        try write("bonsai-trees-\(dark ? "dark" : "light")", background: p.background) {
            VStack(spacing: 12) {
                ForEach([6.0, 2.5], id: \.self) { growth in
                    HStack(spacing: 16) {
                        ForEach(BonsaiStyle.allCases) { style in
                            tile(BonsaiScene(style: style, growth: growth, light: .at(hour: 10), dark: dark), "\(style.name) · stage \(growth.formatted()) · \(Int(88 * size)) × \(Int(104 * size)) pt",
                                 ink: p.dim, size: size)
                        }
                    }
                }
            }
        }
    }

    @Test(arguments: [false, true])
    func growthAndCare(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        try write("bonsai-growth-\(dark ? "dark" : "light")", background: p.background) {
            VStack(spacing: 10) {
                ForEach(BonsaiStyle.allCases) { style in
                    HStack(spacing: 6) {
                        ForEach([0.0, 1, 2.5, 4, 6], id: \.self) { g in
                            tile(BonsaiScene(style: style, growth: g, dark: dark), "\(style.name) · stage \(g.formatted())", ink: p.dim)
                        }
                    }
                }
            }
        }
    }

    /// Companion mode: each mood's face, and each care action's burst; plus spring buds, dusk fireflies and a bird.
    @Test(arguments: [false, true])
    func companionAndSeasonalLife(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        try write("bonsai-companion-\(dark ? "dark" : "light")", background: p.background) {
            VStack(spacing: 10) {
                ForEach(BonsaiStyle.allCases) { style in
                    HStack(spacing: 6) {
                        ForEach(BonsaiPetMood.allCases, id: \.self) { mood in
                            tile(BonsaiScene(style: style, growth: 5, droop: mood == .thirsty ? 0.7 : 0,
                                             light: .at(hour: mood == .sleepy ? 23 : 11), dark: dark, pet: BonsaiPetLook(mood: mood, vitality: 0.9)),
                                 mood.rawValue, ink: p.dim, size: 1.6)
                        }
                    }
                }
                HStack(spacing: 6) {
                    ForEach(BonsaiCareAction.allCases) { action in
                        tile(BonsaiScene(style: .maple, growth: 5, dark: dark, pour: 0.62, pet: BonsaiPetLook(mood: .happy, vitality: 1),
                                         care: action, carePop: true), action.title, ink: p.dim, size: 1.6)
                    }
                    tile(BonsaiScene(style: .maple, growth: 5, year: 0.27, dark: dark), "maple buds", ink: p.dim, size: 1.6)
                    tile(BonsaiScene(style: .juniper, growth: 5, year: 0.27, dark: dark, air: BonsaiAir(kind: .bird, seed: 1, time: 5)),
                         "bird", ink: p.dim, size: 1.6)
                    tile(BonsaiScene(style: .cherry, growth: 5, light: .at(hour: 20), dark: dark, air: BonsaiAir(kind: .firefly, seed: 2, time: 6)),
                         "dusk", ink: p.dim, size: 1.6)
                }
            }
        }
    }

    /// Companion mode's care bar under the tree, as the section draws it.
    @Test(arguments: [false, true])
    func companionCareBar(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        let m = BonsaiModel()
        m.now = { Self.morning }
        m.tidies = false
        m.load(preferences: BonsaiPreferences(enabled: true, style: .maple, pet: true), garden: Self.garden)
        m.care(.sun, animated: false)
        m.clearNote()
        let scale = BonsaiLayout.panelScale(width: 300)
        try write("bonsai-companion-bar-\(dark ? "dark" : "light")", background: p.background, scale: 2) {
            VStack(spacing: 8) {
                BonsaiPicture(scene: m.scene(at: Self.morning, dark: dark))
                    .frame(width: BonsaiLayout.tile.width * scale, height: BonsaiLayout.tile.height * scale)
                BonsaiCareBar(model: m, tint: ChipHue.green.color(p), care: { _ in })
            }
            .frame(width: 300)
            .environment(\.apPalette, p)
            .environment(\.apStaticRendering, true)
        }
    }

    /// A day without a drink after one at eight: the hours, by the rules in BonsaiCare.
    @Test(arguments: [false, true])
    func wiltingThroughTheDay(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        try write("bonsai-wilting-\(dark ? "dark" : "light")", background: p.background) {
            VStack(spacing: 10) {
                ForEach(BonsaiStyle.allCases) { style in
                    HStack(spacing: 6) {
                        ForEach([0.0, 3.5, 5, 6.5, 8, 10, 12, 14], id: \.self) { h in
                            tile(BonsaiScene(style: style, growth: 5, droop: BonsaiCare.droop(hours: h), light: .at(hour: min(19, 8 + h)), dark: dark,
                                             wet: max(0, 1 - h / 4)),
                                 "\(h.formatted()) h dry · droop \(BonsaiCare.droop(hours: h).formatted(.number.precision(.fractionLength(2))))", ink: p.dim, size: 1.6)
                        }
                    }
                }
            }
        }
    }

    @Test(arguments: [false, true])
    func lightThroughTheDay(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        try write("bonsai-day-\(dark ? "dark" : "light")", background: p.background) {
            VStack(spacing: 10) {
                ForEach(BonsaiStyle.allCases) { style in
                    HStack(spacing: 6) {
                        ForEach([6.5, 9, 13, 17, 19.5, 23], id: \.self) { h in
                            tile(BonsaiScene(style: style, growth: 5, light: .at(hour: h), dark: dark,
                                             air: h < 20 ? nil : BonsaiAir(kind: .firefly, seed: 3, time: 6)), "\(h.formatted()) h", ink: p.dim)
                        }
                    }
                }
            }
        }
    }

    /// Frames of what passes in the air, at the standard size: rain, drizzle, snow, a butterfly, and the rest.
    @Test(arguments: [false, true])
    func inTheAir(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        let size = Self.panelSize
        func frame(_ style: BonsaiStyle, _ kind: BonsaiEventKind, _ u: Double, seed: Int = 4, sky: BonsaiSky? = nil, hour: Double = 11, year: Double = 0.45,
                   _ caption: String) -> some View {
            tile(BonsaiScene(style: style, growth: 6, light: .at(hour: hour), year: year, dark: dark, sky: sky,
                             air: BonsaiAir(kind: kind, seed: seed, time: u * kind.length), wet: sky == .rain || sky == .drizzle ? 0.6 : 0),
                 caption, ink: p.dim, size: size)
        }
        try write("bonsai-rain-\(dark ? "dark" : "light")", background: p.background) {
            HStack(spacing: 16) {
                frame(.maple, .shower, 0.45, sky: .rain, "rain")
                frame(.juniper, .shower, 0.5, sky: .drizzle, "drizzle")
                frame(.cherry, .shower, 0.6, seed: 9, sky: .rain, hour: 22, "rain at night")
            }
        }
        try write("bonsai-snow-\(dark ? "dark" : "light")", background: p.background) {
            HStack(spacing: 16) {
                frame(.juniper, .flurry, 0.5, sky: .snow, year: 0.95, "snow")
                frame(.maple, .flurry, 0.4, seed: 8, sky: .snow, year: 0.95, "snow")
                frame(.cherry, .flurry, 0.6, seed: 2, sky: .snow, hour: 17.5, year: 0.05, "snow at dusk")
            }
        }
        try write("bonsai-butterfly-\(dark ? "dark" : "light")", background: p.background) {
            HStack(spacing: 16) {
                frame(.maple, .butterfly, 0.22, seed: 0, "a butterfly arriving")
                frame(.cherry, .butterfly, 0.52, seed: 15, year: 0.27, "settled, wings opening")
                frame(.juniper, .butterfly, 0.8, seed: 23, "leaving")
                frame(.cherry, .bee, 0.5, seed: 6, year: 0.27, "a bee")
            }
        }
        try write("bonsai-air-\(dark ? "dark" : "light")", background: p.background) {
            HStack(spacing: 16) {
                frame(.maple, .leaf, 0.4, year: 0.82, "a leaf falling")
                frame(.maple, .gust, 0.5, year: 0.82, "a gust")
                frame(.juniper, .glint, 0.45, sky: .clear, "a glint of sun")
                frame(.maple, .mist, 0.5, sky: .mist, hour: 8, "mist")
                frame(.cherry, .firefly, 0.45, hour: 23, "a firefly")
            }
        }
    }

    @Test func seasonsAndWatering() throws {
        let p = APPalette.light
        try write("bonsai-seasons", background: p.background) {
            VStack(spacing: 10) {
                ForEach([BonsaiStyle.maple, .cherry]) { style in
                    HStack(spacing: 6) {
                        ForEach([0.04, 0.2, 0.28, 0.5, 0.72, 0.8, 0.9], id: \.self) { y in
                            tile(BonsaiScene(style: style, growth: 6, year: y), "year \(y.formatted())", ink: p.dim)
                        }
                    }
                }
            }
        }
        try write("bonsai-watering", background: p.background) {
            HStack(spacing: 6) {
                ForEach([0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95], id: \.self) { w in
                    tile(BonsaiScene(style: .maple, growth: 4, droop: 0.8 * (1 - w), wet: w, pour: w), "pour \(w.formatted())", ink: p.dim, size: 2)
                }
            }
        }
    }

    static let morning = Date(timeIntervalSince1970: 1_780_000_000 + 13 * 3600)      // 09:26 UTC
    static var garden: BonsaiGarden {
        let planted = morning.addingTimeInterval(-70 * 86_400)
        return BonsaiGarden(trees: [
            "juniper": BonsaiTree(planted: planted, lastWatered: morning.addingTimeInterval(-3600), tended: 55),
            "maple": BonsaiTree(planted: planted, lastWatered: morning.addingTimeInterval(-1800), tended: 40),
            "cherry": BonsaiTree(planted: planted, lastWatered: morning.addingTimeInterval(-7200), tended: 30),
        ])
    }

    /// The shell with the side panel open and the Bonsai section first and open (or not planted, or folded).
    func shell(_ name: String, scheme: ColorScheme, size: CGSize = CGSize(width: 1440, height: 1000), tab: ShellTab = .brief,
               weather: BriefWeather? = nil, _ configure: (ShellModel) -> Void) throws {
        let model = ShellModel.fixtures(tab: tab)
        model.sideOpen = true
        model.extras.move(.bonsai, .top)
        model.bonsai.tidies = false
        model.bonsai.now = { Self.morning }
        model.bonsai.calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
        if let weather { model.brief.settings.weather = weather }
        configure(model)
        let view = ShellView(model: model)
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    /// Growing in the panel, on the Brief and on Mail (the panel is on every tab), and in snow.
    @Test(arguments: [ColorScheme.light, .dark])
    func growingInThePanel(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        try shell("bonsai-panel-brief-\(s)", scheme: scheme) { $0.bonsai.load(preferences: BonsaiPreferences(enabled: true, style: .maple), garden: Self.garden) }
        try shell("bonsai-panel-mail-\(s)", scheme: scheme, tab: .mail) {
            $0.bonsai.load(preferences: BonsaiPreferences(enabled: true, style: .cherry), garden: Self.garden)
        }
        try shell("bonsai-panel-snow-\(s)", scheme: scheme, weather: BriefWeather(place: "Testville", temperature: -1, sky: "snow", wind: 22)) {
            $0.bonsai.load(preferences: BonsaiPreferences(enabled: true, style: .juniper), garden: Self.garden)
        }
    }

    /// Not planted: the picker; folded: one line; with the focus timer and sound beside it.
    @Test(arguments: [ColorScheme.light, .dark])
    func notPlantedFoldedAndBesideTheFocusTools(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        try shell("bonsai-panel-picker-\(s)", scheme: scheme) { $0.bonsai.load(preferences: BonsaiPreferences(), garden: BonsaiGarden()) }
        try shell("bonsai-panel-folded-\(s)", scheme: scheme) {
            $0.bonsai.load(preferences: BonsaiPreferences(enabled: true, style: .maple), garden: Self.garden)
            $0.extras.toggleFold(.bonsai)
        }
        try shell("side-panel-focus-tools-\(s)", scheme: scheme, size: CGSize(width: 1280, height: 1100)) { shell in
            shell.bonsai.load(preferences: BonsaiPreferences(enabled: true, style: .maple), garden: Self.garden)
            shell.extras.move(.focusTimer, .top)
            shell.extras.move(.sound, before: .bonsai)
            shell.focusTools.pomodoro.wakes = false
            shell.focusTools.pomodoro.now = { Self.morning }
            shell.focusTools.pomodoro.toggle()
        }
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settingsCard(_ scheme: ColorScheme) throws {
        let h = try SettingsHarness()
        h.model.bonsai.enabled = true
        h.model.bonsai.style = .maple
        h.model.extras.order = [.bonsai, .focusTimer]
        let p: APPalette = scheme == .dark ? .dark : .light
        try write("bonsai-settings-\(scheme == .dark ? "dark" : "light")", background: p.background, scale: 3) {
            VStack(alignment: .leading, spacing: 14) {
                AppearancePane(model: h.model, tint: p.agents)
            }
            .frame(width: 560)
            .environment(\.apPalette, p)
            .environment(\.apStaticRendering, true)
            .environment(\.colorScheme, scheme)
        }
    }

    /// Day and night, clear, rain and snow, calm and windy (the weather part at one moment).
    @Test(arguments: [false, true])
    func skyAndWeather(_ dark: Bool) throws {
        let p: APPalette = dark ? .dark : .light
        let skies: [BonsaiSky?] = [nil, .rain, .snow]
        try write("bonsai-sky-\(dark ? "dark" : "light")", background: p.background) {
            VStack(spacing: 10) {
                ForEach([12.0, 19.8, 23], id: \.self) { hour in
                    HStack(spacing: 6) {
                        ForEach(0..<6) { i in
                            let sky = skies[i % 3], wind = i < 3 ? 0.0 : 0.8
                            tile(BonsaiScene(style: BonsaiStyle.allCases[i % 3], growth: 5, light: .at(hour: hour), dark: dark, sky: sky,
                                             wind: wind, ambient: 3.2),
                                 "\(hour.formatted()) h · \(sky?.rawValue ?? "fair")\(wind > 0 ? " · wind" : "")", ink: p.dim)
                        }
                    }
                }
            }
        }
    }
}
