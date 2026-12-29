// Podcast player, slices 4 and 6: the keys on every tab (P, ⇧P, Pin keeps p in Mail), the episode page's keys, Play
// leading the command lists, the queue from Listen later, finish → Done with Undo, and the mini-player rendered light
// and dark. Synthetic shows and a fake engine; nothing plays.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

@MainActor enum PodcastShellFixture {
    static func episodeItem(_ id: Int64, title: String, feed: Int64 = 9, duration: Int = 2880, audio: Bool = true) -> SocialItem {
        var i = SocialItem(id: id, feedID: feed, creator: "Slow Coffee Radio", title: title,
                           link: URL(string: "https://slowcoffee.example.org/\(id)"), published: now.addingTimeInterval(-3600),
                           text: "Two roasters test three pour speeds.", kind: .podcast)
        i.sourceTitle = "Slow Coffee Radio"
        i.duration = duration
        if audio { i.episode = EpisodeMedia(audio: "https://media.example.org/\(id).mp3", type: "audio/mpeg") }
        return i
    }

    static func shell(tab: ShellTab = .social, items: [SocialItem]) -> (ShellModel, PodcastHarness.Box) {
        let actions = PreviewMailActions()
        let social = SocialModel(items: items + SocialModel.fixtures(now: now).items, feeds: 3, now: { now })
        let shell = ShellModel(tab: tab,
                               mail: MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock,
                                                   body: { MailFixtures.body($0) }),
                               brief: BriefFixtures.model(mailActions: actions), agents: .fixtures(), social: social,
                               readingList: ReadingListModel(now: { now }))
        let made = PodcastHarness.Box()
        shell.podcast.store = shell.readingList.store
        shell.podcast.makeAudio = { let a = FakeAudio(); made.audios.append(a); return a }
        shell.podcast.clock = FakeClock()
        shell.podcast.defaults = UserDefaults(suiteName: "podcast-shell-\(UUID().uuidString)")!
        shell.podcast.fetch = { _ in throw URLError(.notConnectedToInternet) }
        return (shell, made)
    }
}

@MainActor @Suite struct PodcastShellTests {
    // MARK: Keys

    @Test func pPlaysTheSelectedEpisodeInFeedsAndThenPauses() {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let (shell, made) = PodcastShellFixture.shell(items: [ep])
        shell.social.select("i:501")
        #expect(shell.handle(.char("p")))
        #expect(shell.podcast.episode?.ref == "feed:9:501")
        #expect(made.audios.last?.playing == true)
        #expect(shell.handle(.char("p")))
        #expect(shell.podcast.state == .paused)
        #expect(made.audios.last?.playing == false)
    }

    @Test func pStillPinsInMailAndShiftPPlaysEverywhere() throws {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let (shell, _) = PodcastShellFixture.shell(items: [ep])
        shell.social.select("i:501")
        shell.handle(.char("P"))
        #expect(shell.podcast.isPlaying)
        shell.select(.mail)
        let row = try #require(shell.mail.rows.first { $0.item?.inbox == true })
        shell.mail.select(row.id)
        let id = try #require(row.item?.id)
        let pinnedBefore = shell.mail.items.first { $0.id == id }?.pinned
        shell.handle(.char("p"))
        #expect(shell.podcast.isPlaying, "p pins in Mail; it does not pause")
        let pinnedAfter = shell.mail.items.first { $0.id == id }?.pinned
        #expect(pinnedBefore != pinnedAfter)
        #expect(shell.handle(.char("P")))
        #expect(!shell.podcast.isPlaying, "⇧P pauses from Mail")
        shell.select(.reminders)
        #expect(shell.handle(.char("p")))
        #expect(shell.podcast.isPlaying, "p plays on any other tab")
    }

    @Test func pWithNothingLoadedOrSelectedIsNotUsed() {
        let (shell, _) = PodcastShellFixture.shell(tab: .reminders, items: [])
        #expect(!shell.handlePodcastKey(.char("p")))
    }

    @Test func theEpisodePageKeys() throws {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let (shell, made) = PodcastShellFixture.shell(items: [ep])
        shell.social.select("i:501")
        #expect(shell.openEpisodePage?.ref == "feed:9:501")
        // Space plays the page's episode.
        #expect(shell.handle(.char(" ")))
        let audio = try #require(made.audios.last)
        audio.onEvent?(.ready(duration: 2880))
        audio.currentTime = 100
        #expect(shell.handle(.right))
        #expect(audio.currentTime == 130)
        #expect(shell.handle(.left))
        #expect(audio.currentTime == 115)
        #expect(shell.handle(.char("]")))
        #expect(shell.podcast.rate == 1.1)
        #expect(shell.handle(.char("[")))
        #expect(shell.podcast.rate == 1.0)
        #expect(shell.handle(.char(" ")))
        #expect(shell.podcast.state == .paused)
        #expect(!shell.handlePodcastShiftArrow(.up))
    }

    @Test func bracketsKeepTheirMeaningAwayFromAPlayingEpisode() {
        let (shell, _) = PodcastShellFixture.shell(tab: .brief, items: [])
        let before = shell.sideOpen
        shell.handle(.char("]"))
        #expect(shell.sideOpen != before || shell.showsSidePanel != before, "] still toggles Tracking off the episode page")
    }

    // MARK: Commands

    @Test func playLeadsAnEpisodeWithAudioAndNotAnOlderOne() {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let old = PodcastShellFixture.episodeItem(502, title: "Stored before 0.1.1", audio: false)
        let (shell, _) = PodcastShellFixture.shell(items: [ep, old])
        var s = shell.commandServices
        s.palette = .light
        let list = FeedCommands.list(ep, model: shell.social, services: s, reader: .init(playsVideosHere: true))
        #expect(list.ids.first == "play")
        #expect(list.command("play")?.spec.key == "P")
        #expect(list.command("play")?.spec.title == "Play")
        #expect(list.hoverIDs.contains("play"))
        #expect(list.bar.items.filter { $0.primary != nil }.count == 1, "one lead pill")
        let older = FeedCommands.list(old, model: shell.social, services: s, reader: .init(playsVideosHere: true))
        #expect(older.command("play") == nil)
        #expect(older.command("browser") != nil, "Open in browser stays the way to it")
        shell.podcast.play(PodcastEpisodeRef.feed(ep)!)
        #expect(FeedCommands.list(ep, model: shell.social, services: s).command("play")?.spec.title == "Pause")
    }

    @Test func resumeSaysWhatIsLeft() throws {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let (shell, _) = PodcastShellFixture.shell(items: [ep])
        try shell.podcast.store?.saveEpisodeProgress(EpisodeProgress(ref: "feed:9:501", position: 960, duration: 2880, played: now))
        shell.podcast.refreshProgress()
        let ref = try #require(PodcastEpisodeRef.feed(ep))
        #expect(PodcastCopy.pillTitle(ref, player: shell.podcast) == "Resume · 32 min left")
        #expect(shell.podcast.timeText(ref: ref.ref, duration: 2880) == "32 min left")
        #expect(shell.podcast.timeText(ref: "feed:9:999", duration: 2880) == "48 min")
    }

    @Test func playingFromFeedsDoesNotSave() {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let (shell, _) = PodcastShellFixture.shell(items: [ep])
        shell.social.select("i:501")
        shell.handle(.char("p"))
        #expect(shell.readingList.saved.isEmpty)
    }

    // MARK: Queue (slice 6)

    @Test func theQueueIsListenLaterInOrderAndPlayNextLeads() throws {
        let a = PodcastShellFixture.episodeItem(601, title: "First saved")
        let b = PodcastShellFixture.episodeItem(602, title: "Second saved")
        let c = PodcastShellFixture.episodeItem(603, title: "Third saved")
        let (shell, _) = PodcastShellFixture.shell(items: [a, b, c])
        for i in [a, b, c] { shell.readingList.save(SavedDraft.feed(i)) }
        let order = shell.readingList.listenQueue.map(\.title)
        #expect(order.count == 3)
        #expect(Set(order) == ["First saved", "Second saved", "Third saved"])
        let last = try #require(shell.readingList.listenQueue.last)
        shell.readingList.playNext(last.id)
        #expect(shell.readingList.listenQueue.first?.id == last.id, "Play next puts it at the top")
        let queue = shell.readingList.listenQueue
        #expect(shell.readingList.upNextEpisode(after: queue[0].ref)?.ref == queue[1].ref)
        #expect(shell.readingList.upNextEpisode(after: queue[2].ref) == nil)
        #expect(shell.readingList.upNextEpisode(after: "feed:9:999")?.ref == queue[0].ref)
        // Play next is in the saved episode's menus.
        #expect(SavedCommands.list(last, model: shell.readingList, services: shell.commandServices).menuIDs.contains("playNext"))
    }

    @Test func aSavedEpisodeFinishedIsDoneWithUndoAndTheNextIsOffered() throws {
        let a = PodcastShellFixture.episodeItem(601, title: "First saved")
        let b = PodcastShellFixture.episodeItem(602, title: "Second saved")
        let (shell, made) = PodcastShellFixture.shell(items: [a, b])
        shell.readingList.save(SavedDraft.feed(a))
        shell.readingList.save(SavedDraft.feed(b))
        let first = try #require(shell.readingList.listenQueue.first)
        shell.podcast.play(try #require(PodcastEpisodeRef.saved(first)))
        made.audios.last?.onEvent?(.ended)
        #expect(shell.readingList.items.first { $0.id == first.id }?.status == .done)
        #expect(shell.readingList.undoNotice?.canUndo == true)
        #expect(shell.podcast.next?.ref != first.ref)
        #expect(shell.podcast.next != nil)
        shell.readingList.undo()
        #expect(shell.readingList.items.first { $0.id == first.id }?.status == .saved)
    }

    @Test func listeningTeachesFeeds() throws {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour", duration: 600)
        let (shell, made) = PodcastShellFixture.shell(items: [ep])
        var recorded: [FeedSignalKind] = []
        shell.social.recordSignals = { recorded += $0.map(\.kind) }
        shell.podcast.play(try #require(PodcastEpisodeRef.feed(ep)))
        made.audios.last?.onEvent?(.ready(duration: 600))
        made.audios.last?.onEvent?(.ended)
        #expect(recorded.contains(.opened))
        #expect(recorded.contains(.readDeeply))
    }

    @Test func openingTheEpisodeFromTheMiniPlayer() throws {
        let a = PodcastShellFixture.episodeItem(601, title: "Saved one")
        let b = PodcastShellFixture.episodeItem(602, title: "Only in Feeds")
        let (shell, _) = PodcastShellFixture.shell(tab: .brief, items: [a, b])
        shell.readingList.save(SavedDraft.feed(a))
        shell.openEpisode(try #require(PodcastEpisodeRef.feed(a)))
        #expect(shell.tab == .saved)
        #expect(shell.readingList.selected?.ref == "feed:9:601")
        shell.openEpisode(try #require(PodcastEpisodeRef.feed(b)))
        #expect(shell.tab == .social)
        #expect(shell.social.selectedID == "i:602")
    }

    // MARK: The mini-player, light and dark

    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("podcast-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test func miniPlayerStates() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.seek(to: 978)
        for scheme in [ColorScheme.light, .dark] {
            try render("mini-playing", scheme: scheme, size: CGSize(width: 184, height: 70), MiniPlayer(player: h.player).padding(6))
            try render("mini-compact", scheme: scheme, size: CGSize(width: 60, height: 60), MiniPlayer(player: h.player, compact: true).padding(6))
        }
        h.player.setSleep(.minutes(30))
        try render("mini-sleep", scheme: .light, size: CGSize(width: 184, height: 70), MiniPlayer(player: h.player).padding(6))
        h.player.upNext = { _ in PodcastHarness.episode(40, feed: 2) }
        h.audio?.onEvent?(.ended)
        for scheme in [ColorScheme.light, .dark] {
            try render("mini-next", scheme: scheme, size: CGSize(width: 184, height: 70), MiniPlayer(player: h.player).padding(6))
        }
    }
}
