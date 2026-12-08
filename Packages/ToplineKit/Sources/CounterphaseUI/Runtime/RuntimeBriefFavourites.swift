// From your favourites on the runtime (8 December 2026): the Brief's section reads favourite people from the store,
// keeps its per-person answers in the `setting` table (`brief.favourites.cache`), and asks the assistant model
// (`deps.summaries`: the "Summaries and drafts" model with its backups, a hosted one only with the reader's consent)
// once per person whose items changed. Each item's longer text comes from Ask's content loader (a mail's stored body,
// a newsletter's article, a feed item's full text); nothing is fetched from a mail server for this. X reads the Grok
// digests Feeds already holds: no xAI call. A model on this Mac runs only when MLXGate allows background work.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

extension CounterphaseRuntime {
    func configureBriefFavourites() {
        let store = store, deps = deps, now = deps.now
        let fav = shell.brief.favourites
        fav.services.people = { (try? FavouritePeopleStore(store.db).all()) ?? [] }
        // Mail's star (Share/FavouriteSenders.swift): the same table; a change re-sorts Mail (a favourite's mail is not
        // held back), the Brief regrouped already.
        shell.favouriteSenders.attach(FavouritePeopleStore(store.db))
        shell.favouritesChanged = { [weak self] in self?.track { [weak self] in await self?.reload() } }
        fav.services.loadCache = { FavouriteBriefCache.decode((try? store.setting(FavouriteBriefCache.settingKey)) ?? nil) }
        fav.services.saveCache = { cache in
            guard let json = cache.encoded() else { return }
            Task.detached(priority: .utility) { try? store.setSetting(FavouriteBriefCache.settingKey, json) }
        }
        fav.services.allowsLocalWork = { MLXGate.allowsBackgroundWork }
        let loader = AskContentLoader(store: store)
        fav.services.route = {
            guard let model = (try? deps.summaries(store)) ?? nil else { return nil }
            let engine = FavouriteBriefEngine(model: model, database: store.db, now: now)
            return BriefFavouritesServices.Route(isLocal: model.isLocal || model.route.isLocal, label: engine.routeLabel) { group in
                let texts = await BriefFavouriteTexts.load(group, loader: loader)
                return await engine.summarise(FavouriteBriefInput(group: group, texts: texts, now: now()))
            }
        }
    }
}

enum BriefFavouriteTexts {
    /// The longer text for each item, by candidate id, with sign-in codes redacted. Mail is read from the store only.
    static func load(_ group: FavouriteBriefGroup, loader: AskContentLoader) async -> [String: String] {
        var out: [String: String] = [:]
        let mail = group.items.compactMap { c in
            c.mailID.map { (c.id, AskItem(id: MailAsk.itemID($0), area: .mail, source: c.author, title: c.title)) }
        }
        if !mail.isEmpty {
            let texts = await loader.load(for: mail.map(\.1))
            for (key, item) in mail { if let t = texts[item.id] { out[key] = SignInCodes.redact(t) } }
        }
        let feeds = group.items.filter { $0.source != .x }.compactMap(\.feedID)
        if !feeds.isEmpty {
            let texts = await loader.loadFeedItems(feeds)
            for (id, t) in texts { out["f:\(id)"] = SignInCodes.redact(t) }
        }
        return out
    }
}
