// Background YouTube playback tests: setting persistence, controller state transitions across Feeds and other tabs,
// audio-only override, mutual exclusion with PodcastPlayer, SettingsIndex search, and static rendering of the
// floating mini-player, audio-only sidebar bar and Settings card. Synthetic items only; no network.

import AppKit
import CounterphaseCore
import CounterphaseStore
import Foundation
import SwiftUI
import Testing
@testable import CounterphaseUI

private let testNow = Date(timeIntervalSince1970: 1_796_137_200)
private let testVid1 = "Ab3_dE-9xYz"
private let testVid2 = "Zz9_yY8-xX7"

private func makeVideoItem(id: Int64, videoID: String = testVid1, title: String = "Along the dry cut",
                           channel: String = "Canal Walks") -> SocialItem {
    var item = SocialItem(id: id, feedID: 10, creator: channel, title: title,
                          link: URL(string: "https://www.youtube.com/watch?v=\(videoID)"),
                          published: testNow, text: "A short description.", kind: .video)
    item.sourceTitle = channel
    item.videoID = videoID
    item.duration = 754
    return item
}

private func makeArticleItem(id: Int64, title: String = "Seed notes") -> SocialItem {
    var item = SocialItem(id: id, feedID: 11, creator: "Fernwood", title: title,
                          link: URL(string: "https://fernwood.example.org/seeds"),
                          published: testNow, text: "Notes on overwintering seeds.", kind: .blog)
    item.sourceTitle = "Fernwood"
    return item
}

private func makePodcastRef() -> PodcastEpisodeRef {
    let media = EpisodeMedia(audio: "https://pottingshed.example.net/ep88.mp3")
    return PodcastEpisodeRef(ref: "feed:20:88", title: "Episode 88", show: "The Potting Shed",
                             feedID: 20, feedItemID: 88, episode: media, duration: 1800)
}

@MainActor @Suite struct YouTubePlaybackTests {
    private func freshDefaults() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: "YouTubePlaybackTests.\(UUID().uuidString)"))
    }

    private func makeShell(defaults: UserDefaults, items: [SocialItem]) -> ShellModel {
        let social = SocialModel(items: items, feeds: 2, now: { testNow })
        social.defaults = defaults
        let shell = ShellModel(tab: .social, mail: MailViewModel(items: [], actions: PreviewMailActions()), social: social)
        shell.youTube.defaults = defaults
        shell.youTube.createsWebView = false
        return shell
    }

    // MARK: Setting persistence

    @Test func backgroundModeDefaultsToMiniPlayerAndPersistsRoundTrip() throws {
        let defaults = try freshDefaults()
        #expect(FeedVideoSetting.backgroundMode(defaults) == .miniPlayer)

        FeedVideoSetting.set(backgroundMode: .audioOnly, defaults)
        #expect(FeedVideoSetting.backgroundMode(defaults) == .audioOnly)
        #expect(defaults.string(forKey: FeedVideoSetting.backgroundModeKey) == YouTubeBackgroundMode.audioOnly.rawValue)

        FeedVideoSetting.set(backgroundMode: .stop, defaults)
        #expect(FeedVideoSetting.backgroundMode(defaults) == .stop)

        FeedVideoSetting.set(backgroundMode: .miniPlayer, defaults)
        #expect(FeedVideoSetting.backgroundMode(defaults) == .miniPlayer)

        // Unknown value falls back safely to default.
        defaults.set("invalid-mode", forKey: FeedVideoSetting.backgroundModeKey)
        #expect(FeedVideoSetting.backgroundMode(defaults) == .miniPlayer)
    }

    // MARK: Controller & Shell transitions

    @Test func miniPlayerFloatsOnTabAndItemSwitchAndRedocksOnReturn() throws {
        let defaults = try freshDefaults()
        let v1 = makeVideoItem(id: 101)
        let article = makeArticleItem(id: 102)
        let shell = makeShell(defaults: defaults, items: [v1, article])

        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        #expect(shell.social.playingItemID == v1.id)
        #expect(shell.youTube.itemID == v1.id)
        #expect(shell.youTube.video?.id == testVid1)
        #expect(shell.youTube.title == v1.title)
        #expect(shell.youTube.channel == v1.sourceName)
        #expect(shell.youTube.presentation == .docked)

        // Switch tab to Mail → floats in mini-player without clearing active video.
        shell.select(.mail)
        #expect(shell.youTube.presentation == .miniPlayer)
        #expect(shell.youTube.itemID == v1.id)
        #expect(shell.social.playingItemID == v1.id)

        // Switch back to Feeds → docks seamlessly back into the reader.
        shell.select(.social)
        #expect(shell.youTube.presentation == .docked)
        #expect(shell.youTube.itemID == v1.id)

        // Select another item in Feeds → floats in mini-player, keeping playingItemID synced.
        shell.social.select("i:\(article.id)")
        #expect(shell.youTube.presentation == .miniPlayer)
        #expect(shell.youTube.itemID == v1.id)
        #expect(shell.social.playingItemID == v1.id)

        // Select the video item again → docks immediately.
        shell.social.select("i:\(v1.id)")
        #expect(shell.youTube.presentation == .docked)

        // Stop tears down cleanly.
        shell.youTube.stop()
        #expect(!shell.youTube.isActive)
        #expect(shell.youTube.itemID == nil)
        #expect(shell.youTube.video == nil)
        #expect(shell.youTube.title.isEmpty)
        #expect(shell.youTube.channel.isEmpty)
        #expect(shell.youTube.isAudioOnlyOverride == nil)
        #expect(!shell.youTube.isPaused)
        #expect(shell.youTube.presentation == .inactive)
        #expect(shell.youTube.webView == nil)
        #expect(shell.social.playingItemID == nil)
    }

    @Test func audioOnlyModeAndPerSessionToggleWork() throws {
        let defaults = try freshDefaults()
        FeedVideoSetting.set(backgroundMode: .audioOnly, defaults)
        let v1 = makeVideoItem(id: 201)
        let shell = makeShell(defaults: defaults, items: [v1])

        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        #expect(shell.youTube.presentation == .docked)

        // Switching tab enters audio-only bar mode.
        shell.select(.brief)
        #expect(shell.youTube.presentation == .audioOnly)
        #expect(shell.youTube.itemID == v1.id)

        // Clicking "Show video" pops open the floating mini-player.
        shell.youTube.setAudioOnly(false)
        #expect(shell.youTube.isAudioOnlyOverride == false)
        #expect(shell.youTube.presentation == .miniPlayer)

        // Clicking "Audio only" collapses back to the sidebar bar.
        shell.youTube.setAudioOnly(true)
        #expect(shell.youTube.isAudioOnlyOverride == true)
        #expect(shell.youTube.presentation == .audioOnly)

        // Back to video returns to Feeds and docks the player.
        shell.youTube.returnToVideo()
        #expect(shell.tab == .social)
        #expect(shell.social.openItem?.id == v1.id)
        #expect(shell.youTube.presentation == .docked)
    }

    @Test func stopModeStopsImmediatelyOnTabOrItemSwitch() throws {
        let defaults = try freshDefaults()
        FeedVideoSetting.set(backgroundMode: .stop, defaults)
        let v1 = makeVideoItem(id: 301)
        let article = makeArticleItem(id: 302)
        let shell = makeShell(defaults: defaults, items: [v1, article])

        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        #expect(shell.youTube.presentation == .docked)

        // Tab switch stops immediately.
        shell.select(.mail)
        #expect(shell.youTube.presentation == .inactive)
        #expect(shell.youTube.itemID == nil)
        #expect(shell.social.playingItemID == nil)

        // Item switch stops immediately.
        shell.select(.social)
        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        #expect(shell.youTube.presentation == .docked)
        shell.social.select("i:\(article.id)")
        #expect(shell.youTube.presentation == .inactive)
        #expect(shell.youTube.itemID == nil)
        #expect(shell.social.playingItemID == nil)
    }

    @Test func backToVideoReopensArchivedItemDetached() throws {
        let defaults = try freshDefaults()
        let v1 = makeVideoItem(id: 401)
        let article = makeArticleItem(id: 402)
        let shell = makeShell(defaults: defaults, items: [v1, article])

        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        shell.social.archive(v1)
        #expect(shell.youTube.presentation == .miniPlayer)

        shell.select(.mail)
        shell.youTube.returnToVideo()
        #expect(shell.tab == .social)
        #expect(shell.social.openItem?.id == v1.id)
        #expect(shell.youTube.presentation == .docked)
    }

    @Test func togglePlayPauseExecutesJSAndUpdatesPausedState() throws {
        let defaults = try freshDefaults()
        let v1 = makeVideoItem(id: 501)
        let shell = makeShell(defaults: defaults, items: [v1])
        var scripts: [String] = []
        shell.youTube.evaluateJS = { scripts.append($0) }

        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        #expect(!shell.youTube.isPaused)

        shell.youTube.togglePlayPause()
        #expect(shell.youTube.isPaused)
        #expect(scripts.last?.contains("pauseVideo") == true)

        shell.youTube.togglePlayPause()
        #expect(!shell.youTube.isPaused)
        #expect(scripts.last?.contains("playVideo") == true)
    }

    @Test func switchingToSecondVideoReplacesStateCleanly() throws {
        let defaults = try freshDefaults()
        let v1 = makeVideoItem(id: 601, videoID: testVid1, title: "First walk")
        let v2 = makeVideoItem(id: 602, videoID: testVid2, title: "Second walk")
        let shell = makeShell(defaults: defaults, items: [v1, v2])

        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        shell.social.select("i:\(v2.id)")
        #expect(shell.youTube.presentation == .miniPlayer)
        shell.youTube.setAudioOnly(true)
        #expect(shell.youTube.presentation == .audioOnly)

        shell.social.play(v2)
        #expect(shell.youTube.itemID == v2.id)
        #expect(shell.youTube.video?.id == testVid2)
        #expect(shell.youTube.title == "Second walk")
        #expect(shell.youTube.isAudioOnlyOverride == nil)
        #expect(shell.youTube.presentation == .docked)
    }

    // MARK: Mutual exclusion with PodcastPlayer

    @Test func mutualExclusionBetweenYouTubeAndPodcastPlayer() throws {
        let defaults = try freshDefaults()
        let v1 = makeVideoItem(id: 701)
        let shell = makeShell(defaults: defaults, items: [v1])
        let fakeAudio = FakeAudio()
        shell.podcast.makeAudio = { fakeAudio }
        shell.podcast.defaults = defaults
        var ytScripts: [String] = []
        shell.youTube.evaluateJS = { ytScripts.append($0) }

        // 1. Podcast plays -> starting YouTube pauses the podcast.
        shell.podcast.play(makePodcastRef())
        #expect(shell.podcast.isPlaying)
        shell.social.select("i:\(v1.id)")
        shell.social.play(v1)
        #expect(!shell.podcast.isPlaying, "starting YouTube pauses active podcast")
        #expect(shell.youTube.isActive && !shell.youTube.isPaused)

        // 2. Podcast resumes -> pauses active YouTube video.
        shell.podcast.toggle()
        #expect(shell.podcast.isPlaying)
        #expect(shell.youTube.isPaused, "starting podcast pauses active YouTube video")
        #expect(ytScripts.last?.contains("pauseVideo") == true)

        // 3. Resuming YouTube pauses the podcast again.
        shell.youTube.togglePlayPause()
        #expect(!shell.youTube.isPaused)
        #expect(!shell.podcast.isPlaying, "resuming YouTube pauses active podcast")
    }

    // MARK: SettingsIndex search

    @Test func settingsIndexFindsYouTubeMiniPlayerAndAudioOnly() {
        for query in ["YouTube mini player", "audio only", "floating video"] {
            let hit = SettingsIndex.search(query).first?.entry
            #expect(hit?.id == "social.youtubeBackground", "query '\(query)' → \(hit?.id ?? "nil")")
            #expect(hit?.pane == .social)
            #expect(hit?.section == .youtube)
        }
    }

    // MARK: Static view renders

    @Test(arguments: [ColorScheme.light, .dark])
    func miniPlayerAudioBarAndSettingsCardRender(_ scheme: ColorScheme) throws {
        let defaults = try freshDefaults()
        let controller = YouTubePlaybackController(defaults: defaults)
        controller.createsWebView = false
        let item = makeVideoItem(id: 801)
        controller.play(item: item, video: try #require(FeedVideo.of(item)), openExternally: { _ in })
        controller.updateContext(onFeedsTab: false, openItemID: nil)

        func render(_ view: some View, width: CGFloat) throws {
            let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
                .frame(width: width).fixedSize(horizontal: false, vertical: true)
            let renderer = ImageRenderer(content: content)
            renderer.scale = 2
            #expect(renderer.cgImage != nil)
        }

        try render(YouTubeFloatingMiniPlayer(controller: controller), width: 300)
        controller.setAudioOnly(true)
        try render(YouTubeAudioBar(controller: controller, compact: false), width: 176)
        try render(YouTubeAudioBar(controller: controller, compact: true), width: 64)
        try render(YouTubePlaybackSettingCard(tint: .red), width: 560)
    }
}
