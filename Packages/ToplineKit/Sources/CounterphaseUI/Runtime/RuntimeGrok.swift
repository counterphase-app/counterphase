// Grok research on the runtime: topics that are due run after each cycle (so on Sync Now, ⇧⌘R, too), one request at
// a time, within the daily run budget and xAI's Retry-After; new summaries refresh Out there. Nothing runs without
// the xAI key and the reader's OK (GrokResearchRunner checks both before any request).

import Foundation
import CounterphaseCore
import CounterphaseModels
import ToplineSecrets

extension CounterphaseRuntime {
    @discardableResult
    func refreshGrokAvailability(secrets: any SecretReading = KeychainStore.counterphase) -> Task<Void, Never> {
        grokAvailabilityRefresh?.cancel()
        let store = store, http = grokHTTP, file = config.values.grok
        let task = Task { [weak self] in
            guard !Task.isCancelled else { return }
            let available = await Task.detached(priority: .utility) {
                GrokResearchRunner(store: store, http: http, secrets: secrets, file: file).xConnected()
            }.value
            guard let self, !Task.isCancelled else { return }
            self.shell.brief.ask.canSearchX = available
            self.shell.social.insights.canSearchX = available
        }
        grokAvailabilityRefresh = task
        return task
    }

    func refreshGrok() {
        guard !grokRunning else { return }
        let store = store, http = grokHTTP, now = deps.now, file = config.values.grok
        grokRunning = true
        let activity = shell.activity
        track { [weak self] in
            activity.set(.social, "grok", ActivityText.researching)
            defer { activity.set(.social, "grok", nil) }
            let done = await Task.detached {
                await GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).runDue(now: now())
            }.value
            self?.grokRunning = false
            if done > 0 { await self?.shell.social.refresh() }
        }
    }

    /// Refresh now for Favourite people on X (Feeds reader and Settings): skips the schedule, never consent, the key
    /// or xAI's Retry-After. Returns the outcome's words.
    @discardableResult
    func refreshGrokFavourites() async -> GrokFavouritesOutcome {
        let store = store, http = grokHTTP, now = deps.now, file = config.values.grok
        let activity = shell.activity
        activity.set(.social, "grok-favourites", ActivityText.researching)
        defer { activity.set(.social, "grok-favourites", nil) }
        let outcome = await Task.detached {
            await GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).refreshFavourites(now: now(), manual: true)
        }.value
        if outcome.ran { await shell.social.refresh() }
        return outcome
    }

    /// One card per person or one per post, from the reader's switch: saved, then the feed is rewritten from the last
    /// refresh (no request to xAI).
    func setGrokFavouritesLayout(_ layout: GrokFavouritesLayout) async {
        let store = store, http = grokHTTP, now = deps.now, file = config.values.grok
        await Task.detached {
            try? GrokStateBox.updateSettings(store) { $0.favourites.showAs = layout }
            GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).relayoutFavourites(layout, now: now())
        }.value
        await shell.social.refresh()
    }

    /// `[grok]` changed in counterphase.toml: the topic rows follow the file's list (or Settings' again).
    func grokFileChanged() {
        refreshGrokAvailability()
        let e = GrokEffective(GrokStateBox.settings(store), file: config.values.grok)
        _ = try? GrokResearchFeeds.sync(store, topics: e.topics, now: deps.now())
        outThereChanged()
    }
}
