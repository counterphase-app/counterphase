// R3-B wiring: Out there reads through the anti-noise filter, counterphase.toml's `[[feeds]]` is merged into the feed
// table whenever the file changes, and the tab's mutes and saves reach the store. Kept apart from the shared runtime
// files so their edits stay to one line each.

import Foundation
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore

extension CounterphaseRuntime {
    func configureR3B() {
        let store = store, now = deps.now
        let social = shell.social
        configureR3BLoad()
        social.onLoad = { [weak self] m in self?.shell.brief.worldNote = m.briefLine }
        social.markSaved = { id in try? FeedStore(store.db).setSaved(id) }
        social.muteBy = { [weak self] kind, value in
            try? FeedStore(store.db).mute(kind, value, now: now())
            self?.track { await self?.shell.social.refresh() }
        }
        social.unsubscribeFeed = { [weak self] feedID in
            guard let self else { return nil }
            let feeds = FeedStore(self.store.db)
            if let f = try? feeds.feeds().first(where: { $0.id == feedID }), f.origin == .file {
                return "That feed is listed in counterphase.toml. Remove it there, or set enabled = false."
            }
            try? feeds.remove(feedID)
            self.track { await self.shell.social.refresh() }
            return nil
        }
        _ = try? FeedStore(store.db).syncFile(config.values.feeds, now: now())
        configureFeeds()      // Feeds like Mail: stars, archive, gists on screen (RuntimeFeeds.swift)
    }

    /// counterphase.toml's feeds changed: merge them (new sites still wait for the reader's OK), then read again.
    func feedsFileChanged(_ specs: [FeedSpec]) {
        let store = store, now = deps.now
        _ = try? FeedStore(store.db).syncFile(specs, now: now())
        configureR3BLoad()
        refreshOutThere(force: false)
    }

    /// The loader captures the config values; rebuilt when they change.
    private func configureR3BLoad() {
        let store = store, now = deps.now, values = config.values
        shell.social.load = {
            let feeds = FeedStore(store.db)
            let context = values.readerContext(ProfilePreferences.load(from: store))
            let writers = values.favourites(FavouritePreferences.load(from: store)).creators.filter { $0.on ?? true }
                .flatMap { [$0.match] + ($0.name.map { [$0] } ?? []) }
            let items = CounterphaseRuntime.feedLifts((try? feeds.outThere(context: context, writers: writers, now: now())) ?? [], store: store)
            return (items, (try? feeds.feeds().filter(\.enabled).count) ?? 0)
        }
    }
}
