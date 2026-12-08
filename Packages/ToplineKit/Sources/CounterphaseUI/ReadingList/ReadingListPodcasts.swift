// Podcast player, slice 6 (docs/proposals/2026-12-07-podcast-player-fable.md §4 Queue): the queue is the Reading
// list's Listen later items in the order shown there. Play next puts an episode at the top; a saved episode played to
// the end is marked Done with Undo, as reading an article is. No second list to manage.

import CounterphaseCore
import CounterphaseStore
import Foundation

extension ReadingListModel {
    /// Saved episodes with audio, in the list's order (Play next first, then as shown).
    public var listenQueue: [SavedItem] {
        let order = ordered
        let index = Dictionary(order.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        return saved.filter { $0.kind == .podcast && $0.episode?.playURL != nil }
            .sorted { a, b in
                let pa = a.playNext?.timeIntervalSince1970 ?? 0, pb = b.playNext?.timeIntervalSince1970 ?? 0
                if pa != pb { return pa > pb }
                return (index[a.id] ?? .max, a.id) < (index[b.id] ?? .max, b.id)
            }
    }

    /// The episode after `ref` in the queue; the first in the queue when `ref` is not on it.
    public func upNextEpisode(after ref: String) -> PodcastEpisodeRef? {
        let queue = listenQueue
        let next: SavedItem?
        if let i = queue.firstIndex(where: { $0.ref == ref }) {
            next = queue[(i + 1)...].first
        } else {
            next = queue.first { $0.ref != ref }
        }
        return next.flatMap { PodcastEpisodeRef.saved($0) }
    }

    /// Play next: to the top of Listen later.
    public func playNext(_ id: Int64) {
        try? store.setPlayNext(id, at: now())
        reload()
        say("Plays next")
        changed?()
    }

    /// A saved episode played to the end: Done, with Undo.
    public func episodeFinished(_ ref: String) {
        guard let item = saved.first(where: { $0.ref == ref }) else { return }
        change([item.id], to: .done, notice: "Finished · marked done")
    }
}
