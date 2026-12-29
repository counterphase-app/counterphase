// Podcast player, slice 5: the episode page. Chapters for a page that is not playing come from the stored episode
// (sources 1–4, nothing invented), the footer names the page's keys, and the page renders light and dark with and
// without chapters. Synthetic shows and a fake engine; nothing plays.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct EpisodePageTests {
    static let chapters = [
        EpisodeChapter(start: 0, title: "Hello"),
        EpisodeChapter(start: 300, title: "The grinder"),
        EpisodeChapter(start: 960, title: "Water and time"),
        EpisodeChapter(start: 1800, title: "Letters"),
    ]

    @Test func chaptersForAPageNotPlayingComeFromTheEpisode() async throws {
        let h = try PodcastHarness()
        let got = await h.player.chapters(for: PodcastHarness.episode(7, chapters: Self.chapters))
        #expect(got.chapters.map(\.title) == ["Hello", "The grinder", "Water and time", "Letters"])
        #expect(got.source == .podlove)
        // Nothing loads or plays for a page that is only looked at.
        #expect(h.audio == nil)
        #expect(h.player.episode == nil)
    }

    @Test func notesTimestampsAreTheLastResort() async throws {
        let h = try PodcastHarness()
        let notes = "00:00 Hello\n05:00 The grinder\n16:00 Water and time"
        let got = await h.player.chapters(for: PodcastHarness.episode(8, notes: notes))
        #expect(got.chapters.count == 3)
        #expect(got.source == .notes)
        let none = await h.player.chapters(for: PodcastHarness.episode(9, notes: "A conversation about grinders."))
        #expect(none.chapters.isEmpty && none.source == nil)
    }

    @Test func theFooterNamesThePageKeys() {
        let ep = PodcastShellFixture.episodeItem(511, title: "The patient pour")
        let (shell, _) = PodcastShellFixture.shell(items: [ep])
        shell.social.select("i:511")
        let hints = FooterHints.hints(shell.footerContext)
        #expect(hints.contains { $0 == ("P", "play") })
        #expect(hints.contains { $0 == ("← →", "skip") })
        #expect(hints.contains { $0 == ("[ ]", "speed") })
        // An article keeps its own hints.
        let plain = FooterHints.Context(tab: .social, readerOpen: true)
        #expect(!FooterHints.hints(plain).contains { $0.0 == "[ ]" })
    }

    @Test func jumpingToAChapterSeeksAndMarksIt() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(12, chapters: Self.chapters)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.jump(toChapter: 2)
        #expect(h.audio?.currentTime == 960)
        #expect(PodcastChapters.index(at: h.player.position, in: h.player.chapters) == 2)
    }

    // MARK: Light and dark

    func render(_ name: String, scheme: ColorScheme, _ view: some View) throws {
        let size = CGSize(width: 620, height: 520)
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height, alignment: .top)
            .background(scheme == .dark ? Color.black : Color.white)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("episode-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test func theEpisodePageLightAndDark() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(21, chapters: Self.chapters)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.seek(to: 1010)
        let notes = Text("Two roasters test three pour speeds and talk about water.").font(.system(size: 15)).padding(26)
        for scheme in [ColorScheme.light, .dark] {
            try render("chapters", scheme: scheme,
                       EpisodePageSection(ref: ep, player: h.player, insets: EdgeInsets(top: 18, leading: 26, bottom: 0, trailing: 26)) { notes })
        }
        // Another episode, not playing, no chapters: Notes only, at its saved position.
        let other = PodcastHarness.episode(22, feed: 2, duration: 1800)
        try h.store.saveEpisodeProgress(EpisodeProgress(ref: other.ref, position: 600, duration: 1800, played: Date()))
        h.player.refreshProgress()
        for scheme in [ColorScheme.light, .dark] {
            try render("notes", scheme: scheme,
                       EpisodePageSection(ref: other, player: h.player, insets: EdgeInsets(top: 18, leading: 26, bottom: 0, trailing: 26)) { notes })
        }
    }

    @Test func theSettingsCardAndWhatItSets() throws {
        let d = UserDefaults(suiteName: "podcast-settings-\(UUID().uuidString)")!
        #expect(PodcastSettings.defaultSpeed(d) == 1.0)
        #expect(PodcastSettings.afterEpisode(d) == .stop)
        d.set(9.0, forKey: PodcastSettings.speedKey)
        #expect(PodcastSettings.defaultSpeed(d) == 2.5)
        d.set(PodcastAfterEpisode.keepPlaying.rawValue, forKey: PodcastAfterEpisode.key)
        #expect(PodcastSettings.afterEpisode(d) == .keepPlaying)
        #expect(PodcastSettingCard.privacy.contains("no cookies"))
        for scheme in [ColorScheme.light, .dark] {
            try render("settings", scheme: scheme, PodcastSettingCard(tint: .pink).padding(20))
        }
    }
}
