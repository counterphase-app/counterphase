// The podcast player on the runtime (docs/proposals/2026-12-07-podcast-player-fable.md): the store, Now Playing and
// the remote commands, the last unfinished episode brought back paused (one row; no audio engine, no network), the
// position saved on quit, and positions older than 90 days pruned. Kept apart from the shared runtime files so it
// merges cleanly.

import AppKit
import Foundation
import CounterphaseStore

extension CounterphaseRuntime {
    func configurePodcast() {
        let player = shell.podcast
        player.store = store
        player.system = SystemNowPlaying()
        player.transcripts.onTranscriptUpdated = { [weak shell] ref, _ in
            shell?.itemAsk.invalidateSource(ref)
        }
        player.restore()
        try? store.pruneEpisodeProgress(now: deps.now())
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak player] _ in
            MainActor.assumeIsolated { player?.willTerminate() }
        }
        // The Reading list changed (saved, done, removed): rows read positions again.
        let previous = shell.readingList.changed
        shell.readingList.changed = { [weak player] in
            previous?()
            player?.refreshProgress()
        }
    }
}
