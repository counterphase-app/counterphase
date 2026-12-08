// Send to agent wiring (Agents/Dispatch; docs/briefs/counterphase-agent-dispatch.md). The outbox is reconciled on
// launch, on wake and on Sync Now; Hand to agent (⇧A) opens the composer in the item's own slot; the log's status checks
// run while the Agents tab shows it. Tokens are read per request from the Keychain account bound to each address and
// never logged: the log gets only "dispatch <agent> <id prefix> <event>".

import Foundation
import AppKit
import os
import CounterphaseDispatch
import CounterphaseModels
import ToplineSecrets

extension CounterphaseRuntime {
    func configureDispatch() {
        let keychain = KeychainStore.counterphase
        let logger = Logger(subsystem: "dev.mpuricelli.counterphase", category: "dispatch")
        let make: DispatchEngine.ConnectorFactory = { c in
            switch c.kind {
            case .hermes:
                let account = c.keyAccount
                return try HermesConnector(connection: c, token: { try keychain.get(account) })
            }
        }
        let engine = DispatchEngine(store: store, now: deps.now, log: { logger.info("\($0, privacy: .public)") }, make: make)
        let model = AgentSendModel(store: store, engine: engine, secrets: keychain, make: make, now: deps.now)
        model.knowledge = shell.knowledge
        model.writeLine = agentLineWriter
        model.rankSuggestions = suggestionRanker
        model.openSettings = { [weak self] in self?.showSettings(.agents) }
        model.connectionsChanged = { [weak self] in self?.updateAgentsConnected() }
        // A request in flight: dots beside Agents; View opens Agents at the request (Agents/Dispatch/AgentRequestCues.swift).
        model.activityChanged = { [weak self] line in self?.shell.activity.set(.agents, "dispatch", line) }
        model.showRequest = { [weak self] id in
            guard let self else { return }
            shell.showAnswer(requestID: id)          // Agents, that agent selected, the answer open in Latest
            NSApp.activate()
        }
        model.watches = true
        shell.attachHandover(model)
        // A connected personal agent, or anything sent before, keeps Hand to agent shown without an agent app.
        shell.knowledge.agentSignals = { [weak model] in (connected: !(model?.connections.isEmpty ?? true), sent: !(model?.log.isEmpty ?? true)) }
        model.reconcile()
        updateAgentsConnected()
        dispatchWakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil,
                                                                                 queue: .main) { [weak model] _ in
            Task { @MainActor in model?.reconcile() }
        }
    }

    /// The on-Mac model may reorder the composer's suggested requests. It is told the item's kind, the chips on offer
    /// and yes/no facts, never the item's words, and may answer only with their ids. Nil without a model on this Mac.
    var suggestionRanker: @Sendable (HandoverSuggestionQuery) async -> [String]? {
        let summaries = deps.summaries, store = self.store, now = deps.now
        return { query in
            var q = query
            q.ids = query.ids.filter { !$0.hasPrefix("recent:") }
            guard q.ids.count > 1, MLXGate.allowsBackgroundWork,
                  let model = (try? summaries(store)) ?? nil,
                  let local = try? LocalShortAnswer(model: model, database: store.db, now: now),
                  let text = await local.answer(system: HandoverSuggestionPrompt.system, user: HandoverSuggestionPrompt.user(q),
                                                schemaJSON: HandoverSuggestionPrompt.schemaJSON) else { return nil }
            return HandoverSuggestionPrompt.parse(text)
        }
    }

    /// Settings → Agents added, connected or disconnected an agent: the Agents tab follows, and Agents reads again.
    public func agentsChanged() {
        updateAgentsConnected()
        configureT3Replies()
        track { [weak self] in await self?.shell.agents.refresh() }
    }

    /// Agent questions: T3 Code replies while Settings → Agents → T3 Code → Allow replies holds a key and T3 Code's
    /// folder is granted. The key stays in the Keychain and is read at each send.
    func configureT3Replies() {
        let keychain = KeychainStore.counterphase
        let key: @Sendable () -> String? = { ((try? keychain.get(T3ReplyKey.account)) ?? nil).flatMap { $0.isEmpty ? nil : $0 } }
        if let grant = AgentSourceSettings.load(from: store).t3, key() != nil {
            shell.agents.t3Replier = .live(grant: grant, token: key)
        } else {
            shell.agents.t3Replier = nil
        }
    }

    /// No Agents tab until something is connected (docs/proposals/2026-12-03-agent-setup.md).
    func updateAgentsConnected() {
        shell.agentsConnected = AgentConnections.anyConnected(
            roster: AgentRoster.load(from: store), dispatch: DispatchConnections.load(from: store),
            personal: (try? store.personalAgents()) ?? [], sources: AgentSourceSettings.load(from: store),
            pushing: PushRegistry.load(from: store).allowed, assistants: MailAssistantBook.load(from: store).assistants.count
                + EmailPairingBook.load(from: store).pairings.count)
        shell.knowledge.refreshAvailability()
    }

    /// The menu's Ask an Agent… (⇧⌘K): Agents, with the agent used last selected and its bar ready for typing.
    /// Hidden with Hand to agent (HandoverAvailability).
    public func openSendToAgent() {
        guard showsSendToAgent else { return }
        shell.askAnAgent()
        NSApp.activate()
    }

    /// Ask an Agent… is in the menu while any agent is connected (messaging with the user's own text works even when
    /// Hand to agent is off) or while Hand to agent is turned on.
    public var showsSendToAgent: Bool { shell.agentsConnected || shell.knowledge.showsHandOver }
}
