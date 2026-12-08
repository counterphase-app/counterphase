// Sources changed on the runtime (3 December 2026): what fetching and rebuilding mean per kind, for `SourceSync`.
//
//   kind            fetched at once                                   rebuilt (debounced, from the store and models)
//   mail            a full sync (the new account or folders)          Mail and the Brief from the store
//   feeds           feeds due (new ones always), built-in             Out there read again, then the Brief
//                   connections due, Grok topics due
//   agents          the agent sources and the posts folder            the Brief
//   personalAgents  the posts folder with the latest pairing          the Brief
//   dispatch        nothing (the connections are already in memory)   the Brief
//   reminders       Reminders read, and followed once allowed         the Brief
//   calendar        today's and tomorrow's events (never asks)        the Brief, and Upcoming
//   taskApps        today's and overdue to-dos                        the Brief
//
// Nothing here forces a fetch that is not new or due; the Brief's own two-minute re-pick and the mail scheduler's
// 15-minute cycle (feeds every 30 minutes) carry on as before.

import Foundation
import AppKit
import CounterphaseMail

extension CounterphaseRuntime {
    func configureSources() {
        let sync = sources
        sync.fetch = { [weak self] kind in await self?.fetchSource(kind) }
        sync.rebuild = { [weak self] kinds in await self?.rebuildBrief(kinds) }
        shell.brief.sources = sync
        // Reminders read after a change made in Reminders reach the Brief at once, not at its next two-minute pick.
        // Upcoming keeps its own hook.
        let upcoming = shell.reminders.onItemsChanged
        shell.reminders.onItemsChanged = { [weak self] in
            upcoming?()
            self?.remindersRead()
        }
        shell.tasks?.sourcesChanged = { [weak sync] in sync?.post($0) }
        shell.dispatch?.sourcesChanged = { [weak sync] in sync?.post($0) }
    }

    /// Settings or onboarding changed a source. Mail accounts are read again first, so the scheduler's sessions follow.
    public func sourcesChanged(_ change: SourceChange) {
        if change.kind == .feeds { refreshGrokAvailability() }
        if change.kind == .mail { accountsChanged(adding: change.adding) } else { sources.post(change) }
    }

    /// Activation and wake: everything the Brief reads, when the last refresh is stale.
    func observeSourceRefresh() {
        guard sourceObservers.isEmpty else { return }
        func on(_ centre: NotificationCenter, _ name: Notification.Name) {
            let token = centre.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { _ = self?.sources.refreshIfStale() }
            }
            sourceObservers.append((centre, token))
        }
        on(NotificationCenter.default, NSApplication.didBecomeActiveNotification)
        on(NSWorkspace.shared.notificationCenter, NSWorkspace.didWakeNotification)
        observeFeedActivity()       // RuntimeRetention.swift
    }

    // MARK: Fetch

    func fetchSource(_ kind: SourceKind) async {
        switch kind {
        case .mail:
            // The cycle syncs the new account or folders, then rebuilds Mail and the Brief itself.
            refresh()
            guard cycle != nil else { return }
            while let c = cycle { await c.value }
            mailFreshFromCycle = true
        case .feeds:
            async let feeds: Void = fetchFeeds()
            async let connections: Void = fetchConnections()
            _ = await (feeds, connections)
            refreshGrok()
        case .agents:
            if folderEvents != nil { watchAgentFolders() }     // watch the folders as Settings now has them
            shell.activity.set(.agents, "posts", ActivityText.readingAgentPosts)
            await shell.agents.refresh()            // the posts folder too
            shell.activity.set(.agents, "posts", nil)
        case .personalAgents:
            if folderEvents != nil { watchAgentFolders() }
            await rescanPersonalAgents()
        case .dispatch:
            break
        case .reminders:
            shell.activity.set(.reminders, "refresh", ActivityText.checkingReminders)
            await shell.reminders.follow()
            shell.activity.set(.reminders, "refresh", nil)
        case .calendar:
            await readCalendar(await deps.events.permission())
            await shell.upcoming.calendarChanged()
        case .taskApps:
            guard let tasks = shell.tasks else { return }
            tasks.refreshDue(force: true)
            await tasks.pending?.value
        }
    }

    // MARK: Rebuild

    /// The Brief again for these kinds: Mail and the Brief from the store when mail sources changed (unless the cycle has
    /// just done it), Out there when feeds did, otherwise only the Brief's inputs, which are already in memory.
    func rebuildBrief(_ kinds: Set<SourceKind>) async {
        if kinds.contains(.feeds) { await shell.social.refresh() }
        if kinds.contains(.mail) {
            if mailFreshFromCycle { mailFreshFromCycle = false } else { await reload(); return }   // reload ends with the Brief
        }
        shell.brief.update(await briefInputs(fetchCalendar: false))
    }

    /// Reminders were read again (a change in Reminders, an action, access allowed): the Brief takes them now.
    func remindersRead() {
        scheduleTimeReload()
        track { [weak self] in
            guard let self else { return }
            self.shell.brief.update(await self.briefInputs(fetchCalendar: false))
        }
    }
}

/// One pass of some work at a time. A request while a pass runs makes exactly one more pass, and returns when that pass
/// is done, so whoever asked sees its request served.
@MainActor final class CoalescedPass {
    private var task: Task<Void, Never>?
    private var again = false

    func run(_ body: @escaping @MainActor () async -> Void) async {
        again = true
        if let task { await task.value; return }
        let t = Task { [weak self] in
            while let self, self.again {
                self.again = false
                await body()
            }
            self?.task = nil
        }
        task = t
        await t.value
    }

    var isRunning: Bool { task != nil }
}
