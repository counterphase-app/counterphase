// The Brief's overview on the runtime (8 December 2026): the last overview, its fingerprint and the one × hid live in
// the `setting` table (`brief.overview.v1`); the writer is the assistant model (`deps.summaries`: "Summaries and
// drafts" with its backups, a hosted one only with the reader's consent). No new network destination; usage counts as
// "Brief overview". A model on this Mac runs only when MLXGate allows background work.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

extension CounterphaseRuntime {
    func configureBriefOverview() {
        let store = store, deps = deps, now = deps.now
        let overview = shell.brief.overview
        overview.services.loadCache = { BriefOverviewCache.decode((try? store.setting(BriefOverviewCache.settingKey)) ?? nil) }
        overview.services.saveCache = { cache in
            guard let json = cache.encoded() else { return }
            Task.detached(priority: .utility) { try? store.setSetting(BriefOverviewCache.settingKey, json) }
        }
        overview.services.allowsLocalWork = { MLXGate.allowsBackgroundWork }
        overview.services.route = {
            guard let model = (try? deps.summaries(store)) ?? nil else { return nil }
            let engine = BriefOverviewEngine(model: model, database: store.db, now: now)
            return BriefOverviewServices.Route(isLocal: model.isLocal || model.route.isLocal) { input in
                await engine.write(input)
            }
        }
    }
}
