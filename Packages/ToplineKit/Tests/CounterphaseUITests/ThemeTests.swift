// Appearance themes: the choice → palette mapping, persistence through Settings and the runtime, and screenshots of
// the Brief and Mail in each theme. PNGs are written only when COUNTERPHASE_THEME_SNAPSHOTS names a folder
// (docs/design/counterphase-themes in the repository holds the committed set).

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseStore
@testable import CounterphaseUI

@Suite struct ThemeMappingTests {
    @Test func lightSchemeIsAlwaysTheLightPalette() {
        for style in DarkStyle.allCases {
            #expect(APPalette.forScheme(.light, darkStyle: style) == .light)
        }
    }

    @Test func darkSchemeFollowsTheDarkStyle() {
        #expect(APPalette.forScheme(.dark, darkStyle: .black) == .black)
        #expect(APPalette.forScheme(.dark, darkStyle: .mocha) == .mocha)
        #expect(APPalette.forScheme(.dark, darkStyle: .graphite) == .graphite)
        #expect(APPalette.forScheme(.dark) == .black, "Black is the default dark")
        #expect(APPalette.dark == .black)
    }

    @Test func palettesAreDistinctAndMarkedCorrectly() {
        let all: [APPalette] = [.light, .black, .mocha, .graphite]
        for (i, a) in all.enumerated() { for b in all[(i + 1)...] { #expect(a != b) } }
        #expect(!APPalette.light.isDark && APPalette.light.hasShadow)
        for d in [APPalette.black, .mocha, .graphite] { #expect(d.isDark && !d.hasShadow) }
    }

    @Test(arguments: DarkStyle.allCases)
    func modeOverridesTheSystemScheme(_ style: DarkStyle) {
        let system = AppearancePreferences(mode: .system, darkStyle: style)
        #expect(system.palette(system: .light) == .light)
        #expect(system.palette(system: .dark) == .forDarkStyle(style))
        let light = AppearancePreferences(mode: .light, darkStyle: style)
        #expect(light.palette(system: .dark) == .light)
        let dark = AppearancePreferences(mode: .dark, darkStyle: style)
        #expect(dark.palette(system: .light) == .forDarkStyle(style))
    }

    @Test func modeMapsToColourSchemeAndAppKitAppearance() {
        #expect(AppearanceMode.system.colorScheme == nil)
        #expect(AppearanceMode.light.colorScheme == .light)
        #expect(AppearanceMode.dark.colorScheme == .dark)
        #expect(AppearancePreferences(mode: .system).appAppearance == nil)
        #expect(AppearancePreferences(mode: .light).appAppearance == .aqua)
        #expect(AppearancePreferences(mode: .dark).appAppearance == .darkAqua)
    }

    @Test func titlesAreUserFacing() {
        #expect(AppearanceMode.allCases.map(\.title) == ["System", "Light", "Dark"])
        #expect(DarkStyle.allCases.map(\.title) == ["Black", "Mocha", "Graphite"])
        #expect(SettingsPane.appearance.title == "Appearance")
    }
}

@Suite struct AppearancePreferencesCodingTests {
    @Test func defaultsAreSystemAndBlack() {
        let d = AppearancePreferences()
        #expect(d.mode == .system && d.darkStyle == .black)
    }

    @Test func roundTrips() throws {
        let p = AppearancePreferences(mode: .dark, darkStyle: .mocha)
        let back = try JSONDecoder().decode(AppearancePreferences.self, from: JSONEncoder().encode(p))
        #expect(back == p)
    }

    @Test func missingOrUnknownValuesFallBackToDefaults() throws {
        let empty = try JSONDecoder().decode(AppearancePreferences.self, from: Data("{}".utf8))
        #expect(empty == AppearancePreferences())
        let unknown = try JSONDecoder().decode(AppearancePreferences.self, from: Data(#"{"mode":"sepia","darkStyle":"mocha"}"#.utf8))
        #expect(unknown.mode == .system && unknown.darkStyle == .mocha)
        let unknownStyle = try JSONDecoder().decode(AppearancePreferences.self, from: Data(#"{"mode":"dark","darkStyle":"neon"}"#.utf8))
        #expect(unknownStyle.mode == .dark && unknownStyle.darkStyle == .black)
    }
}

@MainActor @Suite struct AppearancePersistenceTests {
    @Test func settingsSavesAppearanceAsItChanges() throws {
        let h = try SettingsHarness()
        let m = h.model
        #expect(m.appearance == AppearancePreferences())
        m.appearance.mode = .dark
        m.appearance.darkStyle = .mocha
        #expect(h.calls.filter { $0 == "prefs" }.count == 2, "each change saves and tells the runtime")
        let stored = try h.store.setting(AppearancePreferences.key, as: AppearancePreferences.self)
        #expect(stored == AppearancePreferences(mode: .dark, darkStyle: .mocha))
        #expect(h.reopened().appearance == AppearancePreferences(mode: .dark, darkStyle: .mocha))
    }

    @Test func reloadDoesNotWriteBack() throws {
        let h = try SettingsHarness()
        try h.store.setSetting(AppearancePreferences.key, json: AppearancePreferences(mode: .light, darkStyle: .graphite))
        h.model.reload()
        #expect(h.model.appearance == AppearancePreferences(mode: .light, darkStyle: .graphite))
        #expect(!h.calls.contains("prefs"))
    }
}

/// The Brief and Mail tabs in Light, Black, Mocha and Graphite.
@MainActor @Suite struct ThemeSnapshotTests {
    static let size = CGSize(width: 1320, height: 900)
    static let themes: [(String, ColorScheme, DarkStyle)] = [
        ("light", .light, .black), ("black", .dark, .black), ("mocha", .dark, .mocha), ("graphite", .dark, .graphite),
    ]

    func render(_ name: String, scheme: ColorScheme, style: DarkStyle, tab: ShellTab, _ configure: (ShellModel) -> Void = { _ in }) throws {
        let model = ShellModel.fixtures(tab: tab)
        configure(model)
        let view = ShellView(model: model)
            .counterphaseTheme()
            .environment(\.apDarkStyle, style)
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: Self.size.width, height: Self.size.height)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(Self.size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_THEME_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test func briefAndMailInEveryTheme() throws {
        for (name, scheme, style) in Self.themes {
            try render("brief-\(name)", scheme: scheme, style: style, tab: .brief)
            try render("mail-\(name)", scheme: scheme, style: style, tab: .mail)
            try render("reader-\(name)", scheme: scheme, style: style, tab: .mail) { $0.mail.activate("i:1") }
        }
    }

    @Test func appearancePaneInEveryTheme() async throws {
        let h = try SettingsHarness()
        h.model.pane = .appearance
        for (name, scheme, style) in Self.themes {
            h.model.appearance = AppearancePreferences(mode: scheme == .dark ? .dark : .light, darkStyle: style)
            let view = CounterphaseSettingsView(model: h.model)
                .counterphaseTheme()
                .environment(\.apDarkStyle, style)
                .environment(\.colorScheme, scheme)
                .environment(\.apStaticRendering, true)
                .frame(width: 900, height: 700)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            let image = try #require(renderer.cgImage)
            guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_THEME_SNAPSHOTS"] else { continue }
            let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("settings-appearance-\(name).png"))
        }
    }
}
