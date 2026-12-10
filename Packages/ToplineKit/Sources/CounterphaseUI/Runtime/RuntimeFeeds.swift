// Feeds like Mail (3 December 2026) on the runtime: stars go to the shared favourites store (the same list Mail's
// favourite writers and the knowledge layer read), archive and Undo reach the store, gists are written for the rows
// that come on screen, and each load marks what the knowledge index finds ("Mentions Ben Thompson"). Kept apart from
// the shared runtime files so their edits stay to one line.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

extension CounterphaseRuntime {
    func configureFeeds() {
        let store = store, deps = deps, now = deps.now, values = config.values
        let social = shell.social
        social.loadFavourites = {
            let f = values.favourites(FavouritePreferences.load(from: store))
            let creators = f.creators.filter { $0.on ?? true }.flatMap { [$0.match] + ($0.name.map { [$0] } ?? []) }
            let people = (try? FavouritePeopleStore(store.db).priorityFeedMatches()) ?? []
            return creators + people
        }
        social.setFavourite = { match, name, on in
            var f = FavouritePreferences.load(from: store)
            f = FeedFavouriteEdits.apply(f, match: match, name: name, on: on)
            try? FavouritePreferences.save(f, to: store)
        }
        social.saveSummaryExclusions = { try? SummaryExclusionsStore.save($0, to: store) }
        social.loadSummaryExclusions = { SummaryExclusionsStore.load(from: store) }
        social.articleHTML = { id in (try? FeedStore(store.db).html(id)) ?? nil }
        social.articleHTMLReader = { id in (try? FeedStore(store.db).html(id)) ?? nil }
        social.archive = { ids, on in
            Task.detached { try? FeedStore(store.db).setArchived(ids, on) }
        }
        // Model-ranked feeds: what you do with items is kept as signals; "skipped" is worked out at each read.
        social.loadSignals = {
            let feeds = FeedStore(store.db)
            _ = try? feeds.markSkipped(now: now())
            return (try? feeds.signals(now: now())) ?? []
        }
        social.recordSignals = { signals in
            Task.detached(priority: .utility) {
                let feeds = FeedStore(store.db)
                try? feeds.record(signals)
                // A thumb on a busy source's post is a better example: its "unsure" posts are asked about again.
                for s in signals where (s.kind == .moreLikeThis || s.kind == .lessLikeThis) && s.itemID != 0 {
                    try? feeds.clearUnsureWithin(feedOf: s.itemID)
                }
            }
        }
        // Newsletters in Mail teach Feeds at half the weight (4 December 2026), unless switched off in Settings → Feeds.
        // Only the sender's name (or the matching feed's, or the domain), the act and the time are kept; the next
        // refresh folds it in.
        shell.mail.newsletterSignal = { item, kind in
            guard FeedLearningSettings.learnsFromMail() else { return }
            let at = now()
            Task.detached(priority: .utility) {
                let feeds = FeedStore(store.db)
                guard let signal = MailNewsletterSignals.signal(item, kind: kind, feeds: (try? feeds.feeds()) ?? [], at: at) else { return }
                try? feeds.record([signal])
            }
        }
        social.gists = { batch in
            guard MLXGate.allowsBackgroundWork, let model = (try? deps.summaries(store)) ?? nil else { return [:] }
            let context = ProfilePreferences.load(from: store)
            let owner = OwnerProfile.load(from: store)?.name
            return await Task.detached {
                await SocialGists.write(store: store, model: model, context: context, now: now(), items: batch, owner: owner)
            }.value
        }
    }

    /// For you, model-ranked: after a fetch, up to 24 unscored items of the last week (unread non-favourites first,
    /// newest first) go to the assistant model in batches of eight, low priority, never on the render path. The list
    /// is read again when scores arrive. Nothing happens without a model; cancelled with the app.
    func rankFeeds() async {
        guard MLXGate.allowsBackgroundWork else { return }
        let store = store, deps = deps, now = deps.now, values = config.values
        guard let model = (try? deps.summaries(store)) ?? nil else { return }
        let social = shell.social
        let picks = FeedRelevanceRun.candidates(social.items, favourites: social.favourites, now: now())
        guard !picks.isEmpty else { return }
        let interests = values.readerContext(ProfilePreferences.load(from: store)).interests
        let learning = social.learning
        let activity = shell.activity
        social.setRanking(true)
        activity.set(.social, "rank", ActivityText.choosingForYou)
        defer { social.setRanking(false); activity.set(.social, "rank", nil) }
        let task = Task.detached(priority: .utility) { () -> Int in
            let knowledge = try? RuntimeStore(store).knowledgeContext()
            let profile = FeedRelevanceRun.profile(interests: interests, knowledge: knowledge, learning: learning)
            return await FeedRelevanceRun.score(picks, store: store, model: model, profile: profile, now: now)
        }
        let n = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        if n > 0, !Task.isCancelled { await social.refresh() }
    }

    /// Sources that post a lot (7 December 2026): after the relevance pass, the new posts of each busy source are
    /// compared with a few posts you read from it and a few you dismissed, by the assistant model, at most four calls,
    /// low priority, never on the render path. Each post is asked about once. Nothing happens without a model, without
    /// a busy source or without enough examples, so a fresh install makes no call.
    func judgeBusyFeeds() async {
        guard MLXGate.allowsBackgroundWork else { return }
        let store = store, deps = deps, now = deps.now
        let social = shell.social
        let learning = social.learning
        guard !learning.busy.isEmpty, let model = (try? deps.summaries(store)) ?? nil else { return }
        let items = social.items, signals = social.signals
        let jobs = await Task.detached(priority: .utility) {
            FeedWithinRun.jobs(items, signals: signals, learning: learning, now: now())
        }.value
        guard !Task.isCancelled, !jobs.isEmpty else { return }
        let activity = shell.activity
        social.setRanking(true)
        activity.set(.social, "rank", ActivityText.choosingForYou)
        defer { social.setRanking(false); activity.set(.social, "rank", nil) }
        let task = Task.detached(priority: .utility) { () -> Int in
            let feeds = FeedStore(store.db)
            let engine = FeedWithinEngine(model: model, database: store.db, now: now)
            return await FeedWithinRun.judge(jobs, judge: engine) { try? feeds.setWithin($0, model: model.route.model, now: now()) }
        }
        let n = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        if n > 0, !Task.isCancelled { await social.refresh() }
    }

    /// The knowledge index for Feeds' "For you" reasons. Empty when nothing is known yet.
    nonisolated static func feedLifts(_ items: [SocialItem], store: CounterphaseStore) -> [SocialItem] {
        guard let context = try? RuntimeStore(store).knowledgeContext() else { return items }
        return FeedLifts.apply(items, index: context.index)
    }
}

/// Starring and unstarring in the favourites store. Pure, so it is tested.
public enum FeedFavouriteEdits {
    /// On: an entry matching the name is switched on, or a manual one is added. Off: a manual entry is removed; one
    /// Counterphase noticed (or the file listed) is switched off, so a refresh does not bring it back.
    public static func apply(_ f: Favourites, match: String, name: String, on: Bool) -> Favourites {
        var f = f
        let key = FeedFavourites.fold(match)
        let hits = f.creators.indices.filter { n in
            FeedFavourites.fold(f.creators[n].match) == key || f.creators[n].name.map(FeedFavourites.fold) == key
        }
        if on {
            if hits.isEmpty { f.creators.append(Creator(match: match, name: name, source: "manual", on: true)) }
            for n in hits { f.creators[n].on = true }
        } else {
            for n in hits.reversed() {
                if f.creators[n].source == "manual" { f.creators.remove(at: n) } else { f.creators[n].on = false }
            }
        }
        return f
    }
}
