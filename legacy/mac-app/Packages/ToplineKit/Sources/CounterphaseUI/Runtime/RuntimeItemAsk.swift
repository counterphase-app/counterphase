// Ask about this item on the runtime (8 December 2026): the shared Ask route (`deps.summaries`, the "Summaries and
// drafts" model with its backups; a hosted model only with the reader's consent), read when each question starts so a
// model changed in Settings applies at once, with usage recorded as for every call (`ItemAskEngine`). The item's text
// comes from the same readers as Ask and hand-overs: the Knowledge services give the body, a mail's earlier messages
// and extra details; Ask's content loader gives the longer text (a newsletter's HTML article, a feed item's full
// article or saved copy, an archived mail read once from the server). Sign-in codes are redacted on the way out.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import GRDB

extension CounterphaseRuntime {
    func configureItemAsk() {
        let store = store, deps = deps
        let ask = shell.itemAsk
        ask.now = deps.now
        ask.services.ask = { request in
            guard let m = (try? deps.summaries(store)) ?? nil else { return nil }
            return ItemAskEngine(model: m, database: store.db, now: deps.now).answer(request)
        }
        let liveFetch: (@Sendable (Int64, String) async throws -> Data?)?
        if let sync = deps.sync as? MailSync {
            liveFetch = { id, accountID in try await sync.readStoredMessage(id: id, accountID: accountID) }
        } else {
            liveFetch = nil
        }
        let loader = AskContentLoader(store: store, liveFetch: liveFetch)
        ask.services.loadSource = { [weak self] subject in
            guard let self else { return nil }
            var source = await self.shell.itemAskSource(subject)
            let longer: String?
            switch subject.kind {
            case .mail:
                guard let id = subject.mailID else { longer = nil; break }
                let item = AskItem(id: MailAsk.itemID(id), area: .mail, source: subject.author, title: subject.title)
                let cached = self.bodies[id].map { [id: $0] } ?? [:]
                longer = await loader.load(for: [item], cachedHTML: cached)[item.id]
            case .feed:
                guard let ids = StoreKnowledgeServices.feedIDs(subject.key) else { longer = nil; break }
                longer = await loader.loadFeedItems([ids.item])[ids.item]
            case .event, .reminder, .agent:
                longer = nil
            }
            if let longer, longer.count > source.text.count { source.text = longer }
            // A feed item goes labelled: its kind, feed and link, and X via Grok's posts rebuilt from the stored digest
            // (who wrote each, replies and quotes). The source policy is read now, so a switch just turned off applies.
            if subject.kind == .feed, let ids = StoreKnowledgeServices.feedIDs(subject.key) {
                let cachedTranscript = self.shell.podcast.transcripts.transcript(for: subject.key)
                let cachedChapters = self.shell.podcast.isLoaded(subject.key) ? self.shell.podcast.chapters : []
                let facts = await Task.detached { Self.itemAskFeedFacts(ids, key: subject.key, store: store) }.value
                    ?? self.shell.itemAskFeedItem(subject).map { ItemAskFeedFacts($0, transcript: cachedTranscript, chapters: cachedChapters) }
                if var facts {
                    if facts.transcript == nil, let cachedTranscript { facts.transcript = cachedTranscript }
                    if facts.chapters.isEmpty, !cachedChapters.isEmpty { facts.chapters = cachedChapters }
                    ItemAskFeedText.apply(facts, to: &source, author: subject.author, calendar: deps.calendar)
                }
            }
            source.text = SignInCodes.redact(source.text)
            return source
        }
    }

    /// The feed item's kind, feed, link, podcast transcript/chapters and X via Grok payload, as stored, with the reader's source policy applied.
    nonisolated static func itemAskFeedFacts(_ ids: (feed: Int64, item: Int64), key: String? = nil, store: CounterphaseStore) -> ItemAskFeedFacts? {
        guard let feed = (try? FeedStore(store.db).feeds())?.first(where: { $0.id == ids.feed }),
              let row = try? store.db.read({ db in
                  try Row.fetchOne(db, sql: "SELECT link, payload, video_id, author, episode FROM feed_item WHERE id = ? AND feed_id = ?",
                                   arguments: [ids.item, ids.feed])
              }) else { return nil }
        let source = SourceProvenance.of(feedURL: feed.url)
        let link = (row["link"] as String?).flatMap(URL.init(string:))
        let hasEpisode = EpisodeMedia.decode(row["episode"]) != nil
        let kind: FeedURL.Kind = hasEpisode ? .podcast : feed.effectiveKind
        let x = source == .grokResearch ? XFeedPayload.decode(row["payload"]) : nil
        let video = kind == .video || (row["video_id"] as String?) != nil || link.flatMap(FeedVideo.parse) != nil
        let refKey = key ?? "feed:\(ids.feed):\(ids.item)"
        let episodeText = kind == .podcast ? (try? store.episodeText(ref: refKey)) : nil
        return ItemAskFeedFacts(kind: kind, source: source, feedTitle: feed.displayTitle, link: link, x: x,
                                isGrokFavourites: feed.url == GrokFavouritesFeed.url || x?.person != nil || x?.post != nil,
                                video: video, aiBlocked: source.aiBlockedReason(SourcePolicy.load(from: store)),
                                linked: (video || kind == .podcast) ? nil : (LinkedFeedItems.pointer(itemID: ids.item, store: store) ?? LinkedFeedItems.socialPostPointer(itemID: ids.item, store: store))?.pointer,
                                transcript: episodeText?.transcript,
                                chapters: episodeText?.chapters ?? [])
    }
}
