// Find a podcast by name and a show's page (8 December 2026) on the runtime: the finder in Feeds → Podcasts (shows and
// episodes from Apple's directory; only the words typed are sent), following a show through the feed-add path, and
// the show page's services (the feed read on demand, Feeds' ids for its episodes, the player, Listen later).

import Foundation
import CounterphaseStore

extension CounterphaseRuntime {
    func configurePodcastFind() {
        let store = store, now = deps.now, fetcher = feedFetcher
        let social = shell.social, player = shell.podcast, list = shell.readingList
        let directory = PodcastDirectoryClient(http: URLSessionConnectionHTTP())

        let finder = PodcastFinder()
        finder.searchesEpisodes = true
        finder.now = now
        finder.isFollowing = { FeedStore(store.db).follows($0) }
        finder.add = { [weak self] show in self?.followPodcast(PodcastShowInfo(show)) != nil }
        finder.playEpisode = { [weak player] in player?.play($0) }
        finder.saveEpisode = { [weak list] in list?.save($0) ?? "" }
        finder.openShow = { [weak social] in social?.openShow($0) }
        social.podcastFinder = finder
        social.makePodcastImport = { [weak self, weak social] in
            PodcastImportModel(
                resolver: PodcastImportResolver(http: URLSessionConnectionHTTP(maxBytes: URLSessionConnectionHTTP.untrustedMaxBytes, redirects: .publicHosts)),
                followed: { PodcastImportRow.followed(in: store) },
                add: { rows in
                    let n = await PodcastImportRow.followInBackground(rows, in: store, now: now())
                    if n > 0 {
                        self?.sourcesChanged(.feeds(adding: n == 1 ? rows.first?.title : nil))
                        social?.say("Following \(n) imported \(n == 1 ? "show" : "shows"). Their latest episodes arrive in a moment.")
                    }
                    return n
                })
        }

        social.showInfo = { FeedStore(store.db).showInfo(feedID: $0) }
        social.makeShowPage = { [weak self, weak social, weak player, weak list] info in
            let services = PodcastShowServices(
                fetchFeed: { url in
                    let r = try await fetcher.fetch(url, etag: nil, lastModified: nil, limit: URLSessionFeedFetcher.podcastMaxBytes)
                    guard let data = r.data else { throw FeedParseError.notAFeed }
                    return data
                },
                directory: directory,
                storedIDs: { FeedStore(store.db).itemIDs(feedID: $0) },
                play: { player?.play($0) },
                listenLater: { list?.save($0) ?? "" },
                isSaved: { list?.isSaved(ref: $0) ?? false },
                follow: { self?.followPodcast($0) },
                openInFeeds: { id in
                    guard let social, social.items.contains(where: { $0.id == id }) else { return false }
                    social.showPage = nil
                    social.reveal(id)
                    return true
                },
                now: now)
            return PodcastShowPage(show: info, services: services)
        }
    }

    /// Follows a show found by name, link or on its page: its latest episodes arrive with the fetch that follows.
    func followPodcast(_ info: PodcastShowInfo) -> Int64? {
        do {
            let id = try FeedStore.addPodcast(feedURL: info.feedURL, name: info.name, in: store, now: deps.now())
            sourcesChanged(.feeds(adding: info.name))
            shell.social.say("Added \(info.name). Its latest episodes arrive in a moment.")
            return id
        } catch {
            shell.social.say("That show could not be added.")
            return nil
        }
    }
}
