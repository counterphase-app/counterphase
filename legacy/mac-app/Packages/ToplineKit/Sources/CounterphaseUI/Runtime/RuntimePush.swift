// Push-first agents on the runtime (docs/proposals/2026-12-03-agent-setup.md, slice 3). The inbox lives in the home
// folder (~/.counterphase, CounterphaseAgentKit/AgentInbox.swift says why); tokens are in the Keychain. On start the
// folders are made, ~/.counterphase/bin/counterphase-agent is pointed at this app's helper and what waits is
// imported; from then on FolderEvents posts `.pushed` for each envelope and `ItemArrivals` drains the inbox about a
// quarter of a second later. After a pass the Agents tab's rows and the personal posts are read again from the store
// (no folder is read), and the on-Mac model writes the Brief line of each new post.

import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

public struct PushSetup: Sendable {
    public var home: AgentHome
    public var token: @Sendable (String) -> String?
    /// Saves or (nil) deletes an agent's key; throws when the Keychain refuses, so Allow and Disconnect fail closed.
    public var setToken: @Sendable (String, String?) throws -> Void
    /// The bundled helper (Contents/Helpers/counterphase-agent), linked from ~/.counterphase/bin.
    public var helper: URL?

    public init(home: AgentHome, token: @escaping @Sendable (String) -> String?, setToken: @escaping @Sendable (String, String?) throws -> Void,
                helper: URL? = nil) {
        self.home = home; self.token = token; self.setToken = setToken; self.helper = helper
    }

    /// The real home folder and the Keychain.
    public static func live() -> PushSetup {
        let keychain = KeychainStore.counterphase
        return PushSetup(home: AgentHome(home: DefaultFolders.realHome()),
                         token: { id in (try? keychain.get(PushInboxEngine.tokenAccount(id))) ?? nil },
                         setToken: { id, t in
                             if let t { try keychain.set(t, for: PushInboxEngine.tokenAccount(id)) }
                             else { try keychain.delete(PushInboxEngine.tokenAccount(id)) }
                         },
                         helper: Bundle.main.bundleURL.appending(path: "Contents/Helpers/\(AgentCLI.name)"))
    }
}

extension CounterphaseRuntime {
    func configurePush() {
        guard let setup = deps.push else { return }
        let engine = PushInboxEngine(home: setup.home, store: store, token: setup.token, setToken: setup.setToken, now: deps.now,
                                     calendar: deps.calendar)
        let model = PushAgentsModel(engine: engine)
        model.changed = { [weak self] report, agentsChanged in await self?.pushChanged(report, agentsChanged: agentsChanged) }
        model.rerun = { [weak self] in self?.track { [weak self] in await self?.reload() } }
        shell.agents.push = model
        // An assistant trusted by its address has no API: Hand to agent copies a request for it (Handover.swift).
        shell.knowledge.pasteAgents = { [weak model] in model?.email.pairings.values.contains { $0.trust == .sender } ?? false }
    }

    func startPush() {
        guard let setup = deps.push, let push = shell.agents.push, let engine = push.engine else { return }
        engine.prepare()
        if let helper = setup.helper { engine.linkHelper(helper) }
        track { [weak self] in
            self?.shell.agents.setPushed(await push.statuses())
            await push.drain()
        }
    }

    /// A pass imported something, or the owner allowed, declined or disconnected an agent.
    func pushChanged(_ report: PushDrainReport, agentsChanged: Bool) async {
        guard let push = shell.agents.push else { return }
        shell.agents.setPushed(await push.statuses())
        // A push names a session; its granted folder gives the name, question and log.
        if report.statusesChanged { await shell.agents.refresh() }
        if report.imported > 0 || report.held > 0 || agentsChanged { await shell.agents.personal?.reloadFromStore() }
        if agentsChanged {
            updateAgentsConnected()
            if folderEvents != nil { watchAgentFolders() }     // agents that now push are no longer watched
        }
        if !report.posts.isEmpty { judgePushed(report.posts) }
    }

    /// The one line-writer for agent updates (AgentPushBrief.swift): pushed posts and requests, updates by email and
    /// Runs API results all go through it. Nil when no model may be asked: AI off, or a hosted assistant (agents' text
    /// never leaves this Mac; AgentPushEngine refuses a hosted route). The route is read on each call, so a change in
    /// Settings applies to the next update.
    var agentLineWriter: @Sendable (AgentPushInput) async -> AgentPushJudgement? {
        let summaries = deps.summaries, store = self.store, now = deps.now
        return { input in
            guard MLXGate.allowsBackgroundWork,
                  let model = (try? summaries(store)) ?? nil,
                  let judge = try? AgentPushEngine(model: model, database: store.db, now: now) else { return nil }
            return await judge.judge(input)
        }
    }

    /// The on-Mac model writes each new post's and request's short line and says whether it belongs on the Brief.
    /// Without a model the rules decide, with the agent's own title trimmed.
    func judgePushed(_ posts: [PushedPost]) {
        guard MLXGate.allowsBackgroundWork,
              let push = shell.agents.push, let engine = push.engine, ((try? deps.summaries(store)) ?? nil) != nil else { return }
        let write = agentLineWriter
        let activity = shell.activity
        let personal = shell.agents.personal
        push.writingLines.formUnion(posts.map(\.key))
        personal?.writingLines.formUnion(posts.map(\.key))
        track { [weak self] in
            activity.set(.agents, "push", ActivityText.sortingAgentUpdates)
            defer { activity.set(.agents, "push", nil) }
            let task = Task.detached(priority: .utility) { () -> Int in
                var n = 0
                for p in posts {
                    if Task.isCancelled { break }
                    if let j = await write(p.input) { engine.record(j, for: p.key); n += 1 }
                }
                return n
            }
            let n = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
            push.writingLines.subtract(posts.map(\.key))
            personal?.writingLines.subtract(posts.map(\.key))
            guard let self else { return }
            if n > 0 {
                await self.shell.agents.personal?.reloadFromStore()
                self.shell.agents.setPushed(await push.statuses())
            }
        }
    }
}
