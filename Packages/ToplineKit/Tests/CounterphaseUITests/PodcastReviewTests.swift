// Podcast player, the pre-beta review (7 December 2026): what a first listener would trip over. A stream that fails
// can be played again; an http fallback only when https never opened; the sleep timer's minutes survive a skip, its
// end-of-episode choice never rolls into the next one and turning it off during the fade brings the sound back; a
// trailer is not finished the moment it starts; an episode brought back paused leaves the media keys alone; and the
// system may call Now Playing's handlers from its own queue.

import Testing
import Foundation
import AppKit
import MediaPlayer
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// The fake clock's start (PodcastPlayerTests keeps its own private).
@MainActor private var t0: Date { FakeClock().now }

@MainActor @Suite struct PodcastReviewTests {
    @Test func aFailedStreamOpensAgainOnPlayAtTheSamePlace() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        h.player.play(ep)
        h.audio?.onEvent?(.ready(duration: 2880))
        h.audio?.currentTime = 700
        h.audio?.onEvent?(.failed(.unreachable))
        #expect(h.player.error == .unreachable)
        #expect(h.player.state == .paused)
        #expect(h.audio?.closed == true, "a failed stream is released")
        #expect(try h.store.episodeProgress(ref: ep.ref)?.position == 700)
        h.player.toggle()
        #expect(h.made.audios.count == 2, "Play opens the stream again")
        #expect(h.audio?.loaded.last?.1 == 700)
        #expect(h.player.isPlaying)
        #expect(h.player.error == nil)
    }

    @Test func aFailureBeforeTheStreamOpensKeepsTheSavedPlace() throws {
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(41)
        try h.store.saveEpisodeProgress(EpisodeProgress(ref: ep.ref, position: 600, duration: 2880, played: t0, feedID: 1, episode: ep.episode))
        h.player.play(ep)
        h.audio?.currentTime = 0            // a stream that never opened reports no time
        h.audio?.onEvent?(.failed(.unreachable))
        #expect(try h.store.episodeProgress(ref: ep.ref)?.position == 600)
    }

    @Test func httpIsTriedOnlyWhenHTTPSNeverOpenedAndTheScrubberFollowsIt() throws {
        let h = try PodcastHarness()
        h.player.viewAppeared()
        h.player.play(PodcastHarness.episode(41, chapters: [EpisodeChapter(start: 0, title: "A"), EpisodeChapter(start: 100, title: "B")], http: true))
        h.audio?.onEvent?(.failed(.unreachable))
        #expect(h.audio?.loaded.last?.0.scheme == "http")
        #expect(h.audio?.timeHandler != nil, "the scrubber follows the http stream too")
        #expect(h.audio?.boundaryHandler != nil)
        // It opened over https, then the network dropped: no quiet move to http.
        let g = try PodcastHarness()
        g.player.play(PodcastHarness.episode(42, http: true))
        g.audio?.onEvent?(.ready(duration: 2880))
        g.audio?.onEvent?(.failed(.unreachable))
        #expect(g.audio?.loaded.count == 1)
        #expect(!g.player.unencrypted)
        #expect(g.player.error == .unreachable)
    }

    @Test func aSkipDoesNotStartTheSleepMinutesAgain() throws {
        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.setSleep(.minutes(15))
        h.clock.now = t0.addingTimeInterval(600)
        h.player.skipForward()
        h.player.setRate(1.5)
        #expect(h.player.sleepEnds == t0.addingTimeInterval(900))
        #expect(abs((h.clock.live.first { !$0.repeats }?.after ?? 0) - 290) < 0.001)
        // Choosing again starts a new count.
        h.player.setSleep(.minutes(30))
        #expect(h.player.sleepEnds == t0.addingTimeInterval(600 + 1800))
    }

    @Test func sleepAtTheEndOfTheEpisodeNeverRollsIntoTheNext() throws {
        let h = try PodcastHarness()
        h.defaults.set(PodcastAfterEpisode.keepPlaying.rawValue, forKey: PodcastAfterEpisode.key)
        let next = PodcastHarness.episode(40)
        h.player.upNext = { _ in next }
        h.player.play(PodcastHarness.episode(41))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.setSleep(.endOfEpisode)
        h.audio?.onEvent?(.ended)           // the file ran out before the timer (feed lengths are often a little off)
        #expect(h.player.state == .ended)
        #expect(h.made.audios.count == 1)
        #expect(h.player.next?.ref == next.ref, "still offered")
    }

    @Test func turningTheSleepTimerOffDuringTheFadeBringsTheSoundBack() throws {
        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.setSleep(.minutes(15))
        h.clock.fire(try #require(h.clock.live.first { !$0.repeats }))
        #expect(h.audio?.volumeFaded == true)
        h.player.setSleep(nil)
        #expect(h.audio?.volumeFaded == false)
        h.audio?.fadeDone?()                // the old fade's end changes nothing
        #expect(h.player.isPlaying)
        #expect(h.clock.live.allSatisfy { $0.repeats }, "only the 15 s save is left")
    }

    @Test func aTrailerIsNotFinishedTheMomentItStarts() throws {
        #expect(!PodcastRules.isFinished(position: 0, duration: 45))
        #expect(!PodcastRules.isFinished(position: 60, duration: 110))
        #expect(PodcastRules.isFinished(position: 44, duration: 45))
        #expect(PodcastRules.isFinished(position: 2830, duration: 2880))
        let h = try PodcastHarness()
        let ep = PodcastHarness.episode(7, duration: 45)
        h.player.play(ep)
        #expect(try h.store.episodeProgress(ref: ep.ref)?.finished == nil)
    }

    @Test func anEpisodeBroughtBackPausedLeavesTheMediaKeysAlone() throws {
        let h = try PodcastHarness()
        let rec = SystemRecorder()
        h.player.system = rec
        let ep = PodcastHarness.episode(41)
        try h.store.saveEpisodeProgress(EpisodeProgress(ref: ep.ref, position: 600, duration: 2880, played: t0, feedID: 1, title: ep.title,
                                                        show: ep.show, episode: ep.episode))
        h.player.restore()
        h.player.seek(to: 900)
        h.player.setRate(1.2)
        h.player.setSleep(.minutes(15))
        #expect(rec.updates.isEmpty, "nothing is told to the system until Play")
        #expect(h.made.audios.isEmpty)
        h.player.toggle()
        #expect(!rec.updates.isEmpty)
    }

    /// The system asks for the artwork and sends commands on queues of its own choosing. A handler made on the main
    /// actor would stop the app there (Swift 6 checks the actor at run time).
    @Test func theSystemMayCallNowPlayingsHandlersOffTheMainThread() async throws {
        let art = SystemNowPlaying.artwork(NSImage(size: NSSize(width: 8, height: 8)))
        let size = await Task.detached { art.image(at: CGSize(width: 8, height: 8))?.size }.value
        #expect(size != nil)

        let h = try PodcastHarness()
        h.player.play(PodcastHarness.episode(41))
        h.audio?.onEvent?(.ready(duration: 2880))
        let player = h.player
        // (The system's event object cannot be made in a test; this is the step after it is read.)
        let status = await Task.detached {
            SystemNowPlaying.onMain(.pause) { cmd in player.handle(remote: cmd) ? .success : .commandFailed }
        }.value
        #expect(status == .success)
        #expect(h.player.state == .paused)
    }
}

@MainActor @Suite struct PodcastEngineResumeTests {
    /// The real engine against the bundled silent clip: it opens at the saved place. Nothing is played.
    @Test func theEngineOpensAtTheSavedPlace() async throws {
        let url = try #require(Bundle.module.url(forResource: "silence", withExtension: "m4a"))
        let audio = AVPodcastAudio()
        var ready = false
        audio.onEvent = { if case .ready = $0 { ready = true } }
        audio.load(url, start: 1)
        for _ in 0..<100 where !ready { try await Task.sleep(for: .milliseconds(50)) }
        #expect(ready)
        for _ in 0..<40 where abs(audio.currentTime - 1) > 0.25 { try await Task.sleep(for: .milliseconds(50)) }
        #expect(abs(audio.currentTime - 1) < 0.25)
        audio.close()
    }
}
