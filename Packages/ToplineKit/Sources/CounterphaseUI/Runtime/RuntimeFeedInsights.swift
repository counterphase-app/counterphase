// Trending in your feed and Ask about your feed on the runtime (3 December 2026): both use the "Summaries and drafts"
// route, read when each call starts so a model changed in Settings applies at once; topic names are cached in the
// `setting` table, as are the term history and rotation (`FeedTrendState`, pruned with "Keep items for"); "Find new"
// uses the same route; web notes go through Grok research with the reader's xAI key and OK. Kept apart from the shared
// runtime files so the Feeds rework merges cleanly.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

extension CounterphaseRuntime {
    nonisolated static let trendStateQueue = DispatchQueue(label: "counterphase.feeds.trending.state", qos: .utility)

    func configureFeedInsights() {
        let store = store, deps = deps, http = grokHTTP, file = config.values.grok
        let social = shell.social
        let insights = social.insights
        insights.now = deps.now
        let model: @Sendable () -> ConfiguredModel? = { (try? deps.summaries(store)) ?? nil }
        insights.services = FeedInsightServices(
            nameTopics: { clusters, items in
                guard let m = model() else { return nil }
                return await FeedTrendEngine(model: m, database: store.db, now: deps.now).name(clusters, items: items)
            },
            ask: { turn in
                guard let m = model() else { return nil }
                return FeedAskEngine(model: m, database: store.db, now: deps.now).answer(turn)
            },
            web: { query in
                await GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).lookup(query, now: deps.now())
            },
            findNew: { items, shown in
                guard let m = model() else { return nil }
                return await FeedTrendEngine(model: m, database: store.db, now: deps.now).emerging(items, shown: shown)
            },
            loadCache: { (try? store.setting(FeedTrendCache.key, as: FeedTrendCache.self)) ?? nil },
            saveCache: { try? store.setSetting(FeedTrendCache.key, json: $0) },
            loadState: { (try? store.setting(FeedTrendState.key, as: FeedTrendState.self)) ?? nil },
            // A week of term counts: written off the main thread, in order.
            saveState: { state in Self.trendStateQueue.async { try? store.setSetting(FeedTrendState.key, json: state) } },
            keepDays: { FeedRetention.days(store) },
            x: { question in
                await GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).searchX(question, now: deps.now())
            })
        // Refresh now on a Favourite people on X item (RuntimeGrok.swift).
        social.refreshGrokFavourites = { [weak self] in
            guard let self else { return "" }
            return await self.refreshGrokFavourites().message
        }
        social.setGrokFavouritesLayout = { [weak self] layout in await self?.setGrokFavouritesLayout(layout) }
        // The Refresh X bar and the never-seen line in Feeds (9 December 2026): read from the store, no request.
        social.loadXStatus = {
            await Task.detached(priority: .utility) {
                let status = GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).xStatus(now: deps.now())
                return status.active ? status : nil
            }.value
        }
        social.acknowledgeXQuiet = { handle in
            GrokResearchRunner(store: store, http: http, secrets: KeychainStore.counterphase, file: file).acknowledgeQuiet(handle)
        }
        // Thread & replies in the reader (Social/SocialThreads.swift): public reads on demand, replies only on Send.
        social.threads = SocialThreadClient(http: URLSessionConnectionHTTP.untrusted, secrets: KeychainStore.counterphase, store: store, now: deps.now)
    }
}
