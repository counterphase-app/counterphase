// Podcast player, slice 2: the player around a fake engine and a fake clock. Resume positions, the finished rule,
// speed per show, the sleep timer, end-of-episode behaviour, errors and energy (no timers or observers while paused,
// nothing made at launch). No media is ever played.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let t0 = Date(timeIntervalSince1970: 1_796_137_200)

@MainActor final class FakeAudio: PodcastAudio {
    var onEvent: (@MainActor (PodcastAudioEvent) -> Void)?
    var currentTime: Double = 0
    var loaded: [(URL, Double)] = []
    var playing = false
    var rate: Double = 0
    var volumeFaded = false
    var timeHandler: (@MainActor (Double) -> Void)?
    var boundaryTimes: [Double] = []
    var boundaryHandler: (@MainActor () -> Void)?
    var fileChapterList: [EpisodeChapter] = []
    var closed = false
    var fadeDone: (@MainActor () -> Void)?

    /// As the real engine: loading replaces the item and drops its observers.
    func load(_ url: URL, start: Double) { loaded.append((url, start)); currentTime = start; timeHandler = nil; boundaryHandler = nil }
    func play(rate: Double) { playing = true; self.rate = rate; volumeFaded = false }
    func pause() { playing = false }
    func seek(to seconds: Double) { currentTime = seconds }
    func setRate(_ rate: Double) { self.rate = rate }
    func fadeOut(over seconds: TimeInterval, done: @escaping @MainActor () -> Void) { volumeFaded = true; fadeDone = done }
    func observeTime(every seconds: Double, _ handler: (@MainActor (Double) -> Void)?) { timeHandler = handler }
    func observeBoundaries(_ times: [Double], _ handler: (@MainActor () -> Void)?) { boundaryTimes = handler == nil ? [] : times; boundaryHandler = handler }
    func fileChapters() async -> [EpisodeChapter] { fileChapterList }
    func close() { closed = true; playing = false; timeHandler = nil; boundaryHandler = nil }

    /// Plays on for `seconds` at its rate.
    func advance(_ seconds: Double) { if playing { currentTime += seconds * rate } }
}

@MainActor final class FakeClock: PodcastClock {
    var now: Date = t0
    final class Timer: PodcastTimer {
        let after: TimeInterval; let repeats: Bool; let fire: @MainActor () -> Void
        var cancelled = false
        init(after: TimeInterval, repeats: Bool, fire: @escaping @MainActor () -> Void) { self.after = after; self.repeats = repeats; self.fire = fire }
        func cancel() { cancelled = true }
    }
    var timers: [Timer] = []
    var live: [Timer] { timers.filter { !$0.cancelled } }
    func schedule(after seconds: TimeInterval, repeats: Bool, _ fire: @escaping @MainActor () -> Void) -> any PodcastTimer {
        let t = Timer(after: seconds, repeats: repeats, fire: fire)
        timers.append(t)
        return t
    }
    func fire(_ t: Timer) {
        t.fire()
        if !t.repeats { t.cancelled = true }
    }
}

@MainActor struct PodcastHarness {
    let store: CounterphaseStore
    let clock = FakeClock()
    let defaults: UserDefaults
    var audios: [FakeAudio] = []
    let player: PodcastPlayer
    let made: Box

    final class Box { var audios: [FakeAudio] = [] }

    init(fetch: @escaping @Sendable (URL) async throws -> Data = { _ in throw URLError(.notConnectedToInternet) }) throws {
        store = try CounterphaseStore.inMemory()
        defaults = UserDefaults(suiteName: "podcast-tests-\(UUID().uuidString)")!
        let made = Box()
        self.made = made
        player = PodcastPlayer(store: store, clock: clock, makeAudio: { let a = FakeAudio(); made.audios.append(a); return a },
                               defaults: defaults, fetch: fetch)
        try store.db.write {
            try $0.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (1, 'https://scr.example.org/feed', 'Slow Coffee Radio', 'podcast', 1)")
            try $0.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (2, 'https://ft.example.org/feed', 'Field Notes on Trails', 'podcast', 1)")
        }
    }

    var audio: FakeAudio? { made.audios.last }

    static func episode(_ n: Int, feed: Int64 = 1, duration: Double? = 2880, chapters: [EpisodeChapter] = [], http: Bool = false,
                        notes: String = "") -> PodcastEpisodeRef {
        PodcastEpisodeRef(ref: "feed:\(feed):\(n)", title: "Episode \(n)", show: feed == 1 ? "Slow Coffee Radio" : "Field Notes on Trails",
                          feedID: feed, feedItemID: Int64(n),
                          episode: EpisodeMedia(audio: "\(http ? "http" : "https")://media.example.org/\(n).mp3", type: "audio/mpeg", psc: chapters),
                          duration: duration, notes: notes)
    }
}

@MainActor @Suite struct PodcastPlayerTests {
    // MARK: Energy

    @Test func launchRestoresARowAndMakesNoPlayer() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        try h.store.saveEpisodeProgress(EpisodeProgress(ref: ep.ref, position: 600, duration: 2880, played: t0.addingTimeInterval(-86_400),
                                                        feedID: 1, title: ep.title, show: ep.show, episode: ep.episode))
        h.player.restore()
        #expect(h.player.episode?.ref == ep.ref)
        #expect(h.player.state == .paused)
        #expect(h.player.position == 600)
        #expect(h.made.audios.isEmpty, "no AVPlayer at launch")
        #expect(h.clock.timers.isEmpty, "no timers at launch")
    }

    @Test func pausedMeansNoTimersAndNoObservers() throws {
        let h = try PodcastHarness()
        h.player.viewAppeared()
        h.player.play(PodcastHarness.episode(41, chapters: [EpisodeChapter(start: 0, title: "A"), EpisodeChapter(start: 100, title: "B")]))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.setSleep(.minutes(15))
        #expect(h.clock.live.count == 2, "the 15 s save and the sleep timer")
        #expect(h.audio?.timeHandler != nil)
        #expect(h.audio?.boundaryHandler != nil)
        h.player.pause()
        #expect(h.clock.live.isEmpty)
        #expect(h.audio?.timeHandler == nil)
        #expect(h.audio?.boundaryHandler == nil)
        #expect(h.player.sleep == .minutes(15), "the choice stays; it re-arms on Play")
        h.player.toggle()
        #expect(h.clock.live.count == 2)
    }

    @Test func theScrubberObserverRunsOnlyWhileAViewIsVisible() throws {
        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41))
        #expect(h.audio?.timeHandler == nil)
        h.player.viewAppeared()
        #expect(h.audio?.timeHandler != nil)
        h.audio?.timeHandler?(12)
        #expect(h.player.position == 12)
        h.player.viewDisappeared()
        #expect(h.audio?.timeHandler == nil)
    }

    // MARK: Resume

    @Test func resumeStartsFromTheSavedPositionAndRewindsAfterABreak() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        try h.store.saveEpisodeProgress(EpisodeProgress(ref: ep.ref, position: 600, duration: 2880, played: t0.addingTimeInterval(-120)))
        h.player.play(ep)
        #expect(h.audio?.loaded.first?.1 == 600, "back within 5 minutes: no rewind")
        h.player.stop()
        h.clock.now = t0.addingTimeInterval(3600)
        h.player.play(ep)
        #expect(h.audio?.loaded.first?.1 == 595, "after more than 5 minutes: 5 s earlier")
    }

    @Test func positionsAreSavedOnPauseStopAndEveryFifteenSeconds() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.audio?.advance(15)
        let save = try #require(h.clock.live.first { $0.repeats })
        #expect(save.after == 15)
        h.clock.fire(save)
        #expect(try h.store.episodeProgress(ref: ep.ref)?.position == 15)
        h.audio?.advance(10)
        h.player.pause()
        #expect(try h.store.episodeProgress(ref: ep.ref)?.position == 25)
        h.player.play(ep)
        h.audio?.advance(5)
        h.player.stop()
        #expect(try h.store.episodeProgress(ref: ep.ref)?.position == 30)
        #expect(h.player.episode == nil, "Stop closes the player")
        #expect(h.audio?.closed == true)
    }

    @Test func finishedMeansTheLastMinuteOr97PercentAndStartsFromTheTop() throws {
        #expect(PodcastRules.isFinished(position: 2821, duration: 2880))
        #expect(!PodcastRules.isFinished(position: 2700, duration: 2880))
        #expect(PodcastRules.isFinished(position: 98, duration: 100))
        #expect(!PodcastRules.isFinished(position: 50, duration: nil))
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.seek(to: 2830)
        h.player.pause()
        #expect(try h.store.episodeProgress(ref: ep.ref)?.finished != nil)
        h.player.stop()
        h.player.play(ep)
        #expect(h.audio?.loaded.first?.1 == 0, "a finished episode starts from the top")
    }

    // MARK: Speed per show

    @Test func speedIsRememberedPerShow() throws {
        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41))
        #expect(h.audio?.rate == 1)
        h.player.faster()
        h.player.faster()
        #expect(h.player.rate == 1.2)
        #expect(h.audio?.rate == 1.2)
        #expect(try h.store.showSpeed(feedID: 1) == 1.2)
        // Another show: the default.
        h.player.play(PodcastHarness.episode(7, feed: 2))
        #expect(h.player.rate == 1)
        // Back to the first show: its own speed.
        h.player.play(PodcastHarness.episode(42))
        #expect(h.player.rate == 1.2)
        #expect(h.audio?.rate == 1.2)
        // The default from Settings for a show with none.
        h.defaults.set(1.5, forKey: PodcastSettings.speedKey)
        h.player.play(PodcastHarness.episode(8, feed: 2))
        #expect(h.player.rate == 1.5)
    }

    @Test func speedSteps() {
        #expect(PodcastRules.faster(2.5) == 2.5)
        #expect(PodcastRules.slower(0.8) == 0.8)
        #expect(PodcastRules.faster(1.0) == 1.1)
        #expect(PodcastRules.slower(1.0) == 0.9)
        #expect(PodcastRules.clampSpeed(1.23) == 1.2)
        #expect(PodcastRules.speedText(1.2) == "1.2×")
        #expect(PodcastRules.speedText(2) == "2×")
    }

    // MARK: Skip and chapters

    @Test func skipBackFifteenAndForwardThirty() throws {
        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.audio?.currentTime = 100
        h.player.skipForward()
        #expect(h.audio?.currentTime == 130)
        h.player.skipBack()
        #expect(h.audio?.currentTime == 115)
        h.audio?.currentTime = 5
        h.player.skipBack()
        #expect(h.audio?.currentTime == 0)
        h.audio?.currentTime = 2870
        h.player.skipForward()
        #expect(h.audio?.currentTime == 2879.5, "never past the end")
    }

    @Test func chapterKeysMoveBetweenChapters() throws {
        let h = try PodcastHarness()
        let c = [EpisodeChapter(start: 0, title: "A"), EpisodeChapter(start: 100, title: "B"), EpisodeChapter(start: 300, title: "C")]
        h.player.play(PodcastHarness.episode(41, chapters: c))
        #expect(h.player.chapterSource == .podlove)
        h.audio?.currentTime = 150
        h.player.nextChapter()
        #expect(h.audio?.currentTime == 300)
        h.audio?.currentTime = 302
        h.player.previousChapter()
        #expect(h.audio?.currentTime == 100, "within 3 s of a start: the chapter before")
        h.audio?.currentTime = 150
        h.player.previousChapter()
        #expect(h.audio?.currentTime == 100, "the start of this chapter")
    }

    // MARK: Sleep timer

    @Test func sleepTimerFadesThenPausesAndSaves() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.setSleep(.minutes(15))
        let timer = try #require(h.clock.live.first { !$0.repeats })
        #expect(timer.after == 15 * 60 - 10, "fires at the start of the 10 s fade")
        #expect(h.player.sleepEnds == t0.addingTimeInterval(900))
        h.audio?.currentTime = 890
        h.clock.fire(timer)
        #expect(h.audio?.volumeFaded == true)
        #expect(h.player.isPlaying)
        h.audio?.currentTime = 900
        h.audio?.fadeDone?()
        #expect(h.player.state == .paused)
        #expect(h.player.sleep == nil)
        #expect(h.clock.live.isEmpty)
        #expect(try h.store.episodeProgress(ref: ep.ref)?.position == 900)
    }

    @Test func sleepAtTheEndOfAChapterOrEpisodeFollowsSpeed() {
        let c = [EpisodeChapter(start: 0, title: "A"), EpisodeChapter(start: 600, title: "B")]
        #expect(SleepTimer.endOfChapter.seconds(position: 300, rate: 1, chapters: c, duration: 1200) == 300)
        #expect(SleepTimer.endOfChapter.seconds(position: 300, rate: 1.5, chapters: c, duration: 1200) == 200)
        #expect(SleepTimer.endOfChapter.seconds(position: 700, rate: 1, chapters: c, duration: 1200) == 500, "the last runs to the end")
        #expect(SleepTimer.endOfChapter.seconds(position: 700, rate: 1, chapters: c, duration: nil) == nil)
        #expect(SleepTimer.endOfEpisode.seconds(position: 200, rate: 2, chapters: [], duration: 1200) == 500)
        #expect(SleepTimer.remainingText(18 * 60 - 5) == "Stops in 18 min")
        #expect(SleepTimer.choices.map(\.title) == ["15 minutes", "30 minutes", "45 minutes", "60 minutes", "End of chapter", "End of episode"])
    }

    // MARK: The end of an episode

    @Test func atTheEndItStopsAndOffersTheNextOne() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        let next = PodcastHarness.episode(40)
        var finished: [String] = []
        h.player.upNext = { after in after == ep.ref ? next : nil }
        h.player.finishedEpisode = { finished.append($0.ref) }
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.audio?.onEvent?(.ended)
        #expect(h.player.state == .ended)
        #expect(h.player.next?.ref == next.ref)
        #expect(finished == [ep.ref])
        #expect(try h.store.episodeProgress(ref: ep.ref)?.finished != nil)
        #expect(h.audio?.playing == false || h.player.state == .ended)
        #expect(h.made.audios.count == 1, "nothing new plays by itself")
        #expect(h.clock.live.isEmpty)
        // One click: the offered episode plays.
        h.player.toggle()
        #expect(h.player.episode?.ref == next.ref)
        #expect(h.player.isPlaying)
    }

    @Test func keepPlayingListenLaterIsASetting() throws {
        let h = try PodcastHarness()
        h.defaults.set(PodcastAfterEpisode.keepPlaying.rawValue, forKey: PodcastAfterEpisode.key)
        let next = PodcastHarness.episode(40)
        h.player.upNext = { _ in next }
        h.player.play(PodcastHarness.episode(41))
        h.audio?.onEvent?(.ended)
        #expect(h.player.episode?.ref == next.ref)
        #expect(h.player.isPlaying)
    }

    // MARK: Errors

    @Test func errorsAreSaidPlainlyAndHTTPIsTriedAfterHTTPS() throws {
        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41, http: true))
        #expect(h.audio?.loaded.first?.0.scheme == "https")
        h.audio?.onEvent?(.failed(.unreachable))
        #expect(h.audio?.loaded.last?.0.scheme == "http")
        #expect(h.player.unencrypted)
        h.audio?.onEvent?(.failed(.unreachable))
        #expect(h.player.error?.line == "Can't reach the show's server")
        #expect(h.player.state == .paused)
        #expect(h.clock.live.isEmpty)
        #expect(PodcastPlaybackError.from(urlErrorCode: -1009) == .unreachable)
        #expect(PodcastPlaybackError.from(urlErrorCode: nil, httpStatus: 404) == .notFound)
    }

    // MARK: Signals

    @Test func listeningSignals() throws {
        let h = try PodcastHarness()
        var got: [PodcastRules.Signal] = []
        h.player.signal = { _, s in got.append(s) }
        h.player.play(PodcastHarness.episode(41, duration: 1200))
        h.audio?.onEvent?(.ready(duration: 1200))
        #expect(got == [.opened])
        h.audio?.advance(300)
        h.player.pause()
        #expect(got == [.opened], "a quarter is not yet a listen")
        h.player.toggle()
        h.audio?.advance(400)
        h.player.pause()
        #expect(got == [.opened, .read], "half is a listen")
        h.player.toggle()
        h.audio?.onEvent?(.ended)
        #expect(got == [.opened, .read, .readDeeply])
    }

    // MARK: Chapters from the four sources

    @Test func chaptersComeFromTheJSONFileFirst() async throws {
        let json = #"{"version":"1.2.0","chapters":[{"startTime":0,"title":"Hello"},{"startTime":90,"title":"Main"}]}"#
        let h = try PodcastHarness(fetch: { _ in Data(json.utf8) })
        var ep = PodcastHarness.episode(41, chapters: [EpisodeChapter(start: 0, title: "Podlove")])
        ep.episode.chapters = "https://scr.example.org/41/chapters.json"
        let got = await h.player.chapters(for: ep)
        #expect(got.source == .podcastJSON)
        #expect(got.chapters.map(\.title) == ["Hello", "Main"])
        #expect(try h.store.episodeText(ref: ep.ref)?.source == .podcastJSON)
    }

    @Test func showNotesAreTheLastResortAndTheFileBeatsThem() async throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41, notes: "00:00 Hello\n05:00 The middle")
        h.player.play(ep)
        #expect(h.player.chapterSource == .notes)
        h.audio?.fileChapterList = [EpisodeChapter(start: 0, title: "From the file"), EpisodeChapter(start: 60, title: "Two")]
        h.audio?.onEvent?(.ready(duration: 2880))
        for _ in 0..<20 where h.player.chapterSource != .file { await Task.yield() }
        #expect(h.player.chapterSource == .file)
        #expect(h.player.chapters.first?.title == "From the file")
    }
}
