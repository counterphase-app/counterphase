// Retention on the runtime (3 December 2026): the windows from Settings reach Mail and Feeds, activity is noted on
// activation (and on a feed pass while the reader is at the Mac), and after each feed pass old items are deleted and,
// after an absence longer than the window, the model keeps a handful of items it rated 3 ("Kept while you were away").
// Kept apart from the shared runtime files so their edits stay to one line each.

import Foundation
import AppKit
import CoreGraphics
import CounterphaseCore
import CounterphaseStore

extension CounterphaseRuntime {
    /// Settings changed (or launch): Mail's list window and Feeds' hidden categories; the feed list is read again.
    func applyRetention(launch: Bool) {
        shell.mail.listClock = deps.now
        shell.mail.listDays = MailRetention.days(store)
        shell.social.setHiddenCategories(FeedCategorySettings.hidden(shell.social.listStore ?? .standard))
        guard !launch else { return }
        track { [weak self] in await self?.shell.social.refresh() }
    }

    /// The app became active (and once at start): the reader is here. An absence longer than the window is left for
    /// the next feed pass.
    func observeFeedActivity() {
        let store = store, now = deps.now
        FeedRetention.noteActivity(store, now: now())
        let token = NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            FeedRetention.noteActivity(store, now: now())
        }
        sourceObservers.append((NotificationCenter.default, token))
    }

    /// After a feed pass: still at the Mac (app in front, input in the last ten minutes) counts as activity; items past
    /// the window and its grace are deleted; after an absence, items that left the window unscored are scored and up
    /// to five rated 3 are kept for one more window.
    func feedRetentionPass() async {
        let store = store, deps = deps, now = deps.now, values = config.values
        if deps.liveMail != nil, NSApp?.isActive == true, Self.idleSeconds() < 600 { FeedRetention.noteActivity(store, now: now()) }
        await Task.detached(priority: .utility) {
            let date = now()
            _ = try? FeedStore(store.db).purge(now: date)
            try? store.pruneStats(now: date)
        }.value
        guard FeedRetention.takeAway(store) != nil else { return }
        if let model = (try? deps.summaries(store)) ?? nil {
            let interests = values.readerContext(ProfilePreferences.load(from: store)).interests
            let learning = shell.social.learning
            let task = Task.detached(priority: .utility) { () -> Int in
                let feeds = FeedStore(store.db)
                let picks = (try? feeds.awayCandidates(now: now())) ?? []
                guard !picks.isEmpty else { return 0 }
                let knowledge = try? RuntimeStore(store).knowledgeContext()
                let profile = FeedRelevanceRun.profile(interests: interests, knowledge: knowledge, learning: learning)
                return await FeedRelevanceRun.score(picks, store: store, model: model, profile: profile, now: now)
            }
            _ = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        }
        let kept = await Task.detached(priority: .utility) { (try? FeedStore(store.db).keepWhileAway(now: now())) ?? [] }.value
        if !kept.isEmpty, !Task.isCancelled { await shell.social.refresh() }
    }

    /// Seconds since the last keyboard, mouse or trackpad input in this session.
    nonisolated static func idleSeconds() -> TimeInterval {
        guard let any = CGEventType(rawValue: ~0) else { return 0 }
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
    }
}

extension FeedStore {
    /// Items that left the window unread and unscored (the app may have been closed while you were away), newest first:
    /// the model rates them before the away pass keeps any.
    public func awayCandidates(now: Date, limit: Int = FeedRelevancePrompt.perRefresh) throws -> [SocialItem] {
        let cutoff = Date(timeIntervalSince1970: TimeInterval(try db.read { FeedRetention.cutoff(days: FeedRetention.days($0), now: now) }))
        return Array(try items().filter { i in
            i.published < cutoff && !i.seen && !i.saved && i.relevance == nil && i.automaticAIAllowed && !i.commercial
                && i.source != .grokResearch
        }.prefix(limit))
    }
}
