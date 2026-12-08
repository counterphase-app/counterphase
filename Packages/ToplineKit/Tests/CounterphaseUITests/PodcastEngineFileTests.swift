// Podcast player, slice 7: the real engine against a bundled two-second silent clip, generated for the purpose (no
// real show's audio). It loads and reports its length; nothing is played, so no sound and no Now Playing.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct PodcastEngineFileTests {
    @Test func theEngineLoadsAClipAndReportsItsLengthWithoutPlaying() async throws {
        let url = try #require(Bundle.module.url(forResource: "silence", withExtension: "m4a"))
        let audio = AVPodcastAudio()
        var events: [PodcastAudioEvent] = []
        audio.onEvent = { events.append($0) }
        audio.load(url, start: 0)
        for _ in 0..<100 where events.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        guard case .ready(let duration)? = events.first else {
            Issue.record("no ready event: \(events)")
            return
        }
        #expect(abs((duration ?? 0) - 2) < 0.2)
        #expect(audio.currentTime == 0)
        // A clip with no chapter metadata gives none (source 3 adds nothing invented).
        #expect(await audio.fileChapters().isEmpty)
        audio.close()
    }
}
