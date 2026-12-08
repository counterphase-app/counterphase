// Task apps on the runtime (docs/task-apps.md): Todoist with the token read per request from the Keychain account
// bound to https://api.todoist.com (never logged), Things through its URL scheme and AppleScript. Proposals use the
// "Summaries and drafts" route (deps.summaries), so a hosted model is only used with the reader's consent and a failed
// local model never falls back to the cloud. Due tasks are read on the Brief's refresh and on Sync Now.

import Foundation
import AppKit
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

/// The summaries route, built when needed (a route changed in Settings applies at once).
struct LiveTaskProposer: TaskProposing {
    let model: @Sendable () -> ConfiguredModel?
    let database: any DatabaseWriter
    let calendar: Calendar
    let now: @Sendable () -> Date

    func modelName() async -> String? { model()?.route.model }

    func propose(_ item: TaskSourceItem, today: TaskDay) async -> TaskProposalResult {
        guard let m = model() else { return .unavailable }
        let engine = TaskProposalEngine(model: m, database: database, calendar: calendar, now: now)
        return await Task.detached { await engine.propose(item, today: today) }.value
    }
}

extension CounterphaseRuntime {
    func configureTaskApps() {
        let keychain = KeychainStore.counterphase
        let store = store, deps = deps
        let things = LiveThingsBridge()
        // The desktop app, if any app on this Mac opens todoist:// links; else Open goes to the web app.
        let todoistApp: @Sendable () -> Bool = { NSWorkspace.shared.urlForApplication(toOpen: TodoistAPI.appTodayURL) != nil }
        let model = TaskAppsModel(
            store: store, secrets: keychain,
            proposer: LiveTaskProposer(model: { (try? deps.summaries(store)) ?? nil }, database: store.db, calendar: deps.calendar, now: deps.now),
            thingsInstalled: { things.isInstalled() }, calendar: deps.calendar, now: deps.now,
            factory: { kind in
                switch kind {
                case .todoist: TodoistConnector(token: { try keychain.get(TodoistAPI.keychainAccount) }, hasApp: todoistApp)
                case .things: ThingsConnector(bridge: things)
                }
            })
        model.body = { [weak knowledge = shell.knowledge] subject in await knowledge?.body(for: subject) }
        model.open = { SafeOpen.open($0, provenance: .appBuilt) }
        model.notice = { [weak self] line in self?.shell.brief.status = line }
        shell.tasks = model
        shell.brief.tasks = model
    }
}
