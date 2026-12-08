// Podcast player, slice 3: Now Playing's fields, the remote commands (media keys, AirPods, Control Centre) and that
// the system hears about events only, never a clock. Fake engine; nothing is registered with the real system.

import Testing
import Foundation
import MediaPlayer
import CounterphaseCore
@testable import CounterphaseUI

@MainActor final class SystemRecorder: PodcastSystem {
    var updates: [PodcastNowPlaying] = []
    var cleared = 0
    func update(_ player: PodcastPlayer) { if let np = PodcastNowPlaying.of(player) { updates.append(np) } }
    func clear() { cleared += 1 }
}

@MainActor @Suite struct PodcastNowPlayingTests {
    @Test func nowPlayingFields() throws {
        let h = try PodcastHarness()
        let rec = SystemRecorder()
        h.player.system = rec
        let c = [EpisodeChapter(start: 0, title: "Hello"), EpisodeChapter(start: 600, title: "Water and time")]
        h.player.play(PodcastHarness.episode(41, chapters: c))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.player.setRate(1.2)
        h.audio?.currentTime = 978
        h.player.seek(to: 978)
        let np = try #require(rec.updates.last)
        #expect(np.title == "Episode 41")
        #expect(np.show == "Slow Coffee Radio")
        #expect(np.duration == 2880)
        #expect(np.elapsed == 978)
        #expect(np.rate == 1.2)
        #expect(np.chapter == 1)
        #expect(np.chapterCount == 2)
        #expect(np.playback == .playing)
        let info = np.info
        #expect(info[MPMediaItemPropertyTitle] as? String == "Episode 41 · Water and time")
        #expect(info[MPMediaItemPropertyArtist] as? String == "Slow Coffee Radio")
        #expect(info[MPNowPlayingInfoPropertyChapterNumber] as? Int == 1)
        #expect(info[MPNowPlayingInfoPropertyPlaybackRate] as? Double == 1.2)
        h.player.pause()
        #expect(rec.updates.last?.rate == 0, "paused: rate 0 so the system stops the clock")
        #expect(rec.updates.last?.playback == .paused)
        #expect(rec.updates.last?.state == .paused)
        h.player.stop()
        #expect(rec.cleared == 1)
    }

    @Test func updatesComeFromEventsNotFromTheClock() throws {
        let h = try PodcastHarness()
        let rec = SystemRecorder()
        h.player.system = rec
        h.player.viewAppeared()
        h.player.play(PodcastHarness.episode(41))
        let afterPlay = rec.updates.count
        for t in stride(from: 0.5, through: 30, by: 0.5) { h.audio?.timeHandler?(t) }
        #expect(rec.updates.count == afterPlay, "the scrubber's ticks never reach the system")
        h.player.skipForward()
        #expect(rec.updates.count == afterPlay + 1)
    }

    @Test func remoteCommands() throws {
        let h = try PodcastHarness()
        #expect(!h.player.handle(remote: .toggle), "nothing loaded")
        let c = [EpisodeChapter(start: 0, title: "A"), EpisodeChapter(start: 100, title: "B")]
        h.player.play(PodcastHarness.episode(41, chapters: c))
        h.audio?.onEvent?(.ready(duration: 2880))
        #expect(h.player.handle(remote: .pause))
        #expect(h.player.state == .paused)
        #expect(h.player.handle(remote: .play))
        #expect(h.player.isPlaying)
        h.player.handle(remote: .toggle)
        #expect(!h.player.isPlaying)
        h.player.handle(remote: .toggle)
        h.audio?.currentTime = 10
        h.player.handle(remote: .nextTrack)
        #expect(h.audio?.currentTime == 100, "next track = next chapter")
        h.player.handle(remote: .skipBack)
        #expect(h.audio?.currentTime == 85)
        h.player.handle(remote: .skipForward)
        #expect(h.audio?.currentTime == 115)
        h.player.handle(remote: .position(1200))
        #expect(h.audio?.currentTime == 1200)
        h.player.handle(remote: .rate(1.5))
        #expect(h.player.rate == 1.5)
        // Without chapters, next and previous track are the skips.
        h.player.play(PodcastHarness.episode(42))
        h.audio?.onEvent?(.ready(duration: 2880))
        h.audio?.currentTime = 200
        h.player.handle(remote: .nextTrack)
        #expect(h.audio?.currentTime == 230)
        h.player.handle(remote: .previousTrack)
        #expect(h.audio?.currentTime == 215)
    }
}
