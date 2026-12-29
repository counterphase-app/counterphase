// Items arrived on the runtime (3 December 2026): what a pass of `ItemArrivals` does per kind, and the folders watched.
//
//   kind            posted by                                          the pass
//   feeds           every change to the Feeds model's items            the Brief re-picks From your feeds (memory only)
//   personalAgents  a post file in the posts folder (FolderEvents)     the posts folder rescanned (imports new posts)
//   agents          hook lines, T3 Code / Codex databases, Claude      the agent sources read again (posts folder too),
//                   Code sessions (FolderEvents)                       at most every `agentsGap` (three minutes): a
//                                                                      fallback for agents not set up to push
//   pushed          an envelope in ~/.counterphase/inbox (FolderEvents) the inbox drained (PushInbox.swift); agents that
//                                                                      push are never read or watched otherwise
//
// The Brief's agent sections read the agents' models, so a rescan shows there without anything else. Folder watching
// starts with the live app (never in tests) and follows Settings → Agents through the sources signal.

import Foundation
import CounterphaseStore

extension CounterphaseRuntime {
    func configureArrivals() {
        let arrivals = arrivals
        arrivals.apply = { [weak self] kinds in await self?.itemsArrived(kinds) }
        shell.social.itemsChanged = { [weak arrivals] in arrivals?.post(.feeds) }
    }

    func itemsArrived(_ kinds: Set<ArrivalKind>) async {
        if kinds.contains(.pushed) { await shell.agents.push?.drain() }     // envelopes from agents that push
        if kinds.contains(.feeds) { shell.brief.repickFeeds() }
        if kinds.contains(.agents) {
            await readAgentsForArrival()                            // the posts folder too
        } else if kinds.contains(.personalAgents), let personal = shell.agents.personal {
            await personal.refresh()
        }
    }

    /// Agents that are working write all the time: read them now, or once when the gap since the last read is over.
    private func readAgentsForArrival() async {
        let clock = ContinuousClock()
        // While a question waits, every 5 seconds: an answer given in the agent's own app clears the card promptly.
        let gap = shell.agents.waitingOnYou ? min(agentsGap, .seconds(5)) : agentsGap
        if let last = agentsReadAt, clock.now - last < gap {
            guard agentsDeferred == nil else { return }
            let wait = gap - (clock.now - last)
            agentsDeferred = Task { [weak self] in
                try? await Task.sleep(for: wait)
                guard let self, !Task.isCancelled else { return }
                agentsDeferred = nil
                arrivals.post(.agents)
            }
            return
        }
        agentsReadAt = clock.now
        await shell.agents.refresh()
    }

    /// Watches the granted agent folders for new posts and state changes (live app). Called again when Settings →
    /// Agents changes them.
    func watchAgentFolders() {
        let events = folderEvents ?? FolderEvents { [weak self] kind in self?.arrivals.post(kind) }
        folderEvents = events
        var folders: [WatchedFolder] = []
        var scopes: [URL] = []
        let list = ArrivalFolders.list(agents: AgentSourceSettings.load(from: store), personal: PersonalAgentFolders.load(from: store),
                                       pushing: PushRegistry.load(from: store).allowed, inbox: deps.push?.home.inbox)
        for entry in list {
            let (url, scoped) = entry.grant.openScope()
            var isDir: ObjCBool = false
            let target = entry.sub.map { url.appending(path: $0) } ?? url
            guard FileManager.default.fileExists(atPath: target.path, isDirectory: &isDir), isDir.boolValue else {
                // A file grant (an old T3 Code grant) or a missing folder: the periodic reads still cover it.
                if scoped { url.stopAccessingSecurityScopedResource() }
                continue
            }
            folders.append(WatchedFolder(path: target.path, kind: entry.kind, matches: entry.matches))
            if scoped { scopes.append(url) }
        }
        events.watch(folders, scopes: scopes)
    }
}
