// Podcast player, slices 4 and 6: the player on the shell. One `PodcastPlayer` for the app, so it keeps going on
// every tab; the Reading list is its queue; listening teaches Feeds; the keys.
//
// Keys (docs/proposals/2026-12-07-podcast-player-fable.md §4, with one change): P plays or pauses outside a text
// field — except in Mail and on a Brief mail card, where P already pins; ⇧P plays or pauses everywhere. On the
// episode's page: Space play/pause, ← → back 15 / forward 30, ⇧← ⇧→ previous / next chapter, [ ] slower / faster.

import CounterphaseCore
import CounterphaseStore
import Foundation

extension ShellModel {
    func wirePodcast() {
        let player = podcast
        let list = readingList
        player.upNext = { [weak list] ref in list?.upNextEpisode(after: ref) }
        player.finishedEpisode = { [weak list] ep in list?.episodeFinished(ep.ref) }
        player.openEpisode = { [weak self] ep in self?.openEpisode(ep) }
        // Listening teaches Feeds with the kinds it already has (§7): Play → opened, half or 20 min → read, the end →
        // read deeply. Only items still in Feeds; nothing about speed or skips.
        player.signal = { [weak self] ep, s in
            let kind: FeedSignalKind
            switch s {
            case .opened: kind = .opened
            case .read: kind = .read
            case .readDeeply: kind = .readDeeply
            case .bounced: kind = .bounced
            }
            self?.social.noteUse(key: ep.ref, kind)
        }
    }

    /// The mini-player's title: the episode's page where it lives (the Reading list when saved, else Feeds).
    public func openEpisode(_ ep: PodcastEpisodeRef) {
        if let saved = readingList.saved.first(where: { $0.ref == ep.ref }) {
            select(.saved)
            readingList.select(saved.id)
            return
        }
        if let id = ep.feedItemID, social.items.contains(where: { $0.id == id }) {
            select(.social)
            social.reveal(id)
            return
        }
        if let matched = social.items.first(where: { PodcastEpisodeRef.feed($0)?.ref == ep.ref || $0.episode?.audio == ep.episode.audio }) {
            select(.social)
            social.reveal(matched.id)
            return
        }
        // Archived or aged out of Feeds: open the episode directly in the Feeds reader so chapters, notes & transcript stay reachable.
        var detached = SocialItem(id: ep.feedItemID ?? -1, feedID: ep.feedID ?? -1, creator: ep.show, title: ep.title,
                                  link: ep.link, published: social.now(), text: ep.notes, kind: .podcast, seen: true)
        detached.sourceTitle = ep.show
        detached.image = ep.image
        detached.episode = ep.episode
        detached.duration = ep.duration.map { Int($0.rounded()) }
        select(.social)
        social.openDetached(detached)
    }

    /// The episode whose page is open on this tab (Feeds' or the Reading list's reader), if it can play here.
    var openEpisodePage: PodcastEpisodeRef? {
        switch tab {
        case .social:
            guard social.reading || social.layout != .single else { return nil }
            return social.openItem.flatMap(PodcastEpisodeRef.feed)
        case .saved:
            return readingList.selected.flatMap { PodcastEpisodeRef.saved($0, duration: podcast.progress(for: $0.ref)?.duration) }
        default: return nil
        }
    }

    /// The episode P acts on: the selected or open one on this tab, else the loaded one.
    var episodeForP: PodcastEpisodeRef? {
        switch tab {
        case .social:
            if let ep = social.current.flatMap(PodcastEpisodeRef.feed) { return ep }
        case .saved:
            if let s = readingList.selected, let ep = PodcastEpisodeRef.saved(s) { return ep }
        case .brief:
            if let item = brief.selectedFeedPick?.item, let ep = PodcastEpisodeRef.feed(item) { return ep }
            if let id = brief.hoveredFeedID, let item = social.items.first(where: { $0.id == id }), let ep = PodcastEpisodeRef.feed(item) { return ep }
        default: break
        }
        return nil
    }

    /// Plays the episode P names: the selected one when it is not the loaded one, else play or pause what is loaded.
    func playOrPause() -> Bool {
        if let ep = episodeForP, !podcast.isLoaded(ep.ref) {
            podcast.play(ep)
            return true
        }
        guard podcast.episode != nil else { return false }
        podcast.toggle()
        return true
    }

    /// The player's keys. False when the key is not the player's here, so the tab can use it.
    func handlePodcastKey(_ key: ShellKey) -> Bool {
        switch key {
        case .char("P"):
            return playOrPause()
        case .char("p"):
            // P pins in Mail and on a Brief mail card (Pin came first); ⇧P plays there.
            if tab == .mail { return false }
            if tab == .brief, brief.selected?.mail != nil { return false }
            return playOrPause()
        default: break
        }
        guard let page = openEpisodePage else { return false }
        let loaded = podcast.isLoaded(page.ref)
        switch key {
        case .char(" "):
            if loaded { podcast.toggle() } else { podcast.play(page) }
        case .left where loaded: podcast.skipBack()
        case .right where loaded: podcast.skipForward()
        case .char("["): if loaded { podcast.slower() } else { return false }
        case .char("]"): if loaded { podcast.faster() } else { return false }
        default: return false
        }
        return true
    }

    /// ⇧← and ⇧→ on the episode's page: previous and next chapter.
    func handlePodcastShiftArrow(_ key: ShellKey) -> Bool {
        guard let page = openEpisodePage, podcast.isLoaded(page.ref) else { return false }
        switch key {
        case .left: podcast.previousChapter()
        case .right: podcast.nextChapter()
        default: return false
        }
        return true
    }
}
