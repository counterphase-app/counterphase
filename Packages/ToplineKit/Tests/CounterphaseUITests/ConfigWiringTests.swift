import Foundation
import SwiftUI
import AppKit
import Testing
@testable import CounterphaseUI
import CounterphaseConfig
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

@Suite struct ConfigWiringTests {
    func values(_ toml: String) throws -> ConfigValues {
        let ev = ConfigValidator.evaluate(toml)
        #expect(ev.errors.isEmpty, "\(ev.errors)")
        return try #require(ev.snapshot).values
    }

    @Test func catalogueMatchesTheAppsChoicesAndPalettes() {
        #expect(ConfigCatalogue.appearances == AppearanceMode.allCases.map(\.rawValue))
        #expect(Set(ConfigCatalogue.darkStyles) == Set(DarkStyle.allCases.map(\.rawValue)))
        #expect(Set(ConfigCatalogue.tokens) == Set(APPalette.tokenPaths.keys))
        let d = APPalette.configDefaults()
        #expect(Set(d.keys) == Set(ConfigCatalogue.palettes))
        // Spot checks against Palette.swift's literals: the defaults come from the palettes themselves.
        #expect(d["light"]?["background"] == 0xF4F6F9)
        #expect(d["black"]?["voice"] == 0xB89DFF)
        #expect(d["graphite"]?["background"] == 0x25282F)
        #expect(d["mocha"]?["overdue"] == 0xF08B96)
        for (_, tokens) in d { #expect(tokens.count == ConfigCatalogue.tokens.count) }
    }

    @Test func tokenOverridesReplaceOnlyTheNamedColours() throws {
        let v = try values("[theme.tokens.graphite]\nbackground = \"#000000\"\nvoice = \"#ff0000\"\n")
        let p = APPalette.graphite.applying(v.tokens(for: APPalette.configName(.dark, darkStyle: .graphite)))
        #expect(APPalette.rgb(p.background) == 0x000000)
        #expect(APPalette.rgb(p.voice) == 0xFF0000)
        #expect(p.voiceBackground == Color(hex: 0xFF0000).opacity(0.10))
        #expect(p.card == APPalette.graphite.card)
        // Light is untouched by graphite's tokens.
        #expect(APPalette.light.applying(v.tokens(for: APPalette.configName(.light, darkStyle: .graphite))) == .light)
        #expect(APPalette.black.applying([:]) == .black)
    }

    @Test func precedenceIsFileThenSettingsThenDefaults() throws {
        let settings = AppearancePreferences(mode: .light, darkStyle: .mocha)
        #expect(settings.overridden(by: .defaults) == settings)
        let v = try values("[theme]\nappearance = \"dark\"\n")
        #expect(settings.overridden(by: v) == AppearancePreferences(mode: .dark, darkStyle: .mocha))

        let ctx = ReaderContext(about: ["a"], names: [], interests: ["Ceramics"])
        #expect(ConfigValues.defaults.readerContext(ctx) == ctx)
        let you = try values("[you]\ninterests = [\"ceramics\", \"home finance\"]\nwriters = [\"Example Writer\", \"news@example.org\"]\n")
        #expect(you.readerContext(ctx).interests == ["Ceramics", "home finance"])
        let fav = you.favourites(Favourites(creators: [Creator(match: "news@example.org", on: false)], interests: []))
        #expect(fav.creators.map(\.match) == ["news@example.org", "Example Writer"])
        #expect(fav.creators[0].on == false)   // Settings' own entry is not overridden by the list
        #expect(fav.creators[1].source == "counterphase.toml")
    }

    @Test func capsChangeWhatTheBriefPicks() throws {
        let now: Timestamp = 1_800_000_000
        let mail = (1...6).map { n in
            MailItem(id: Int64(n), from: "Writer \(n)", subject: "S\(n)", ts: now - Timestamp(n * 60), matters: true, tier: .new)
        }
        let inputs = BriefInputs(mail: mail)
        #expect(BriefContent.compute(inputs, now: now, timeZone: .gmt).mail.count == 3)
        let v = try values("[brief.caps]\nmail = 5\n")
        let c = BriefContent.compute(inputs, now: now, timeZone: .gmt, caps: v.briefCaps)
        #expect(c.mail.count == 5)
        #expect(c.mailMore == 1)
    }

    @Test func freshnessWindowsReTier() throws {
        let now: Timestamp = 1_800_000_000
        let it = MailItem(id: 1, from: "A", subject: "S", ts: now - 30 * 3600, unread: true, matters: true)
        #expect(Freshness.mail(it, now: now).0 == .new)
        let v = try values("[freshness]\nnew_hours = 24\n")
        #expect(Freshness.mail(it, now: now, windows: v.freshness).0 == .recent)
        #expect(Freshness.mail(it, now: now, windows: ConfigValues.defaults.freshness) == Freshness.mail(it, now: now))
    }

    @Test func sectionTitlesDefaultToTheBuiltInWording() throws {
        #expect(ConfigValues.defaults.section(.mailNew).title == "Matters now")
        #expect(ConfigValues.defaults.section(.briefToProcess).subtitle == "Mail waiting on a reply or a decision")
        let v = try values("[sections.brief_to_process]\ntitle = \"Matters now\"\n")
        #expect(v.section(.briefToProcess) == SectionText(title: "Matters now", subtitle: "Mail waiting on a reply or a decision"))
    }

    @MainActor @Test func centerRemembersTheFolderAndPublishesChanges() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-center-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try "schema = 1\n[brief.caps]\nevents = 1\n".write(to: dir.appendingPathComponent("counterphase.toml"), atomically: true, encoding: .utf8)
        let store = try CounterphaseStore.inMemory()
        let center = ConfigCenter(store: store)
        var seen: [ConfigValues] = []
        center.onChange = { _, new in seen.append(new.values) }
        center.use(folder: dir)
        #expect(center.values.cap("events") == 1)
        #expect(center.status?.ok == true)
        #expect(seen.count == 1)
        #expect(try store.setting(ConfigCenter.bookmarkKey) != nil)

        // A fresh center on the same store resumes the folder.
        let again = ConfigCenter(store: store)
        again.start(skip: false)
        #expect(again.folder?.standardizedFileURL.path == dir.standardizedFileURL.path)
        #expect(again.values.cap("events") == 1)
        // Holding ⌥ starts on the built-in settings.
        let skipped = ConfigCenter(store: store)
        skipped.start(skip: true)
        #expect(skipped.values == .defaults && skipped.skippedAtLaunch)

        center.forget()
        again.forget()
        #expect(center.values == .defaults)
        #expect(try store.setting(ConfigCenter.bookmarkKey) == nil)
    }
}

/// Screenshots: the Config file card in Settings (in use, and a rejected save) and the Brief and Mail with a file's
/// titles, caps and graphite tokens. PNGs are written only when COUNTERPHASE_R2E_SNAPSHOTS names a folder
/// (docs/design/counterphase-r2 holds the committed set).
@MainActor @Suite(.serialized) struct ConfigSnapshotTests {
    func write(_ image: CGImage, _ name: String) throws {
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_R2E_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r2e-\(name).png"))
    }

    func center(_ toml: String) throws -> (ConfigCenter, URL) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-snap-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try toml.write(to: dir.appendingPathComponent("counterphase.toml"), atomically: true, encoding: .utf8)
        let c = ConfigCenter(store: try CounterphaseStore.inMemory())
        c.use(folder: dir)
        return (c, dir)
    }

    @Test func configCardStates() throws {
        let cases = [("settings-config-ok", "schema = 1\n[brief.caps]\nmail = 4\n[sections.mail_new]\ntitle = \"Matters now\"\n"),
                     ("settings-config-error", "schema = 1\n[theme]\ndark_style = \"grafite\"\n")]
        for (name, toml) in cases {
            let (c, dir) = try center(toml)
            defer { c.forget(); try? FileManager.default.removeItem(at: dir) }
            let view = VStack(alignment: .leading, spacing: 16) { ConfigFileSection(tint: APPalette.light.today) }
                .padding(24).frame(width: 640).background(APPalette.light.background)
                .environment(c)
                .counterphaseTheme()
                .environment(\.colorScheme, .light)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            try write(try #require(renderer.cgImage, "render \(name)"), name)
        }
    }

    @Test func briefAndMailWithAFile() throws {
        let toml = """
            [theme.tokens.graphite]
            background = "#1f2228"
            voice = "#9fd0ff"
            [sections.brief_to_process]
            title = "Matters now"
            subtitle = "What deserves you first. Not everything new."
            [sections.mail_new]
            title = "Matters now"
            [brief.caps]
            mail = 1
            """
        let values = try #require(ConfigValidator.evaluate(toml).snapshot).values
        for tab in [ShellTab.brief, .mail] {
            let model = ShellModel.fixtures(tab: tab)
            model.brief.caps = values.briefCaps
            let view = ShellView(model: model)
                .counterphaseTheme()
                .environment(\.apConfig, values)
                .environment(\.apDarkStyle, .graphite)
                .environment(\.colorScheme, .dark)
                .environment(\.apStaticRendering, true)
                .frame(width: 1320, height: 900)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            try write(try #require(renderer.cgImage), "\(tab == .brief ? "brief" : "mail")-graphite-file")
        }
    }
}
