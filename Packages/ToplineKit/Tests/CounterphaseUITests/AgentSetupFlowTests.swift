// The rebuilt agent set-up (owner, 5 December 2026: "there's no OK or save or anything to indicate set up is done or
// saved"): Add and Connect save, Copy request only copies, the finish step says what was saved, each row carries a
// lasting status read from the saved records, and the Agents page's Add opens the set-up. Synthetic data and fakes
// only; nothing touches the real clipboard.

import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

/// Settings on an in-memory store, with a mail account, the push model on the same store and a clipboard that records.
@MainActor final class AgentFlowHarness {
    let h: SettingsHarness
    let home: URL
    let tokens = MemoryTokens()
    var copied: [String] = []
    var dispatch: AgentSendModel?
    var detection: AgentDetection?
    var setupFolder: URL?
    var agentEmail: AgentEmailOutbox?

    init(account: String? = "ada@example.test") throws {
        h = try SettingsHarness()
        home = FileManager.default.temporaryDirectory.appending(path: "agent-flow-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        if let account {
            try MailAccounts.save([MailAccount(id: "acct", provider: .other, host: "imap.example.test", username: account, folders: [])], to: h.store)
        }
    }

    var engine: PushInboxEngine {
        let tokens = tokens, now = h.now
        return PushInboxEngine(home: AgentHome(home: home), store: h.store, token: { tokens.get($0) }, setToken: { tokens.set($0, $1) },
                               now: { now }, calendar: MailFixtures.clock.calendar)
    }

    /// A Settings model, as when the window opens: everything read from the store again.
    func settings() -> SettingsModel {
        var s = h.services
        s.push = PushAgentsModel(engine: engine)
        s.dispatch = dispatch
        s.agentEmail = agentEmail
        s.agentDetection = detection
        s.copy = { [unowned self] in self.copied.append($0) }
        s.chooseAgentFolder = { [unowned self] _, _ in self.setupFolder }
        s.chooseAgentSetupFolder = { [unowned self] _, _ in self.setupFolder }
        return SettingsModel(services: s)
    }

    func sendModel() -> AgentSendModel {
        let secrets = h.secrets
        let make: DispatchEngine.ConnectorFactory = { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: ConnectStubHermes.configuration()),
                                token: { try secrets.get(c.keyAccount) })
        }
        return AgentSendModel(store: h.store, engine: DispatchEngine(store: h.store, make: make), secrets: secrets, make: make)
    }

    func waitForChecks() async {
        guard let dispatch else { return }
        for _ in 0..<300 where !dispatch.testing.isEmpty { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

@MainActor
@Suite struct AgentSetupFlowTests {
    let now = Date(timeIntervalSince1970: 1_780_000_000)

    // MARK: Step 1: saving is not copying

    @Test func addSavesAnAssistantAndCopiesNothing() throws {
        let f = try AgentFlowHarness()
        let m = f.settings()
        m.startAddingAgent()
        m.startAddingAssistant()
        m.chooseAssistantKind(.metaMuse)
        #expect(m.agentsState.assistantName == "Muse")
        m.agentsState.assistantSender = "muse@example.test"
        m.addEmailingAssistant()

        let row = try #require(m.agentRows.first { $0.name == "Muse" })
        #expect(row.mail?.trust == .sender && row.mail?.senders == ["muse@example.test"], "Add saved it")
        #expect(EmailPairingBook.load(from: f.h.store).pairings["muse"] != nil, "in the store, not only on screen")
        #expect(f.copied.isEmpty, "Add copies nothing")
        #expect(m.agentsState.adding == .finish(row.key), "and the finish step shows")

        let finish = m.agentFinish(row)
        #expect(finish.title == "Muse is saved.")
        #expect(finish.line == "Paste this into Muse. Its first email asks you to allow it.")
        #expect(finish.primary?.title == "Copy request" && finish.secondary.title == "Done")
        #expect(finish.request?.contains("muse@example.test") == true, "the request is shown, so \"this\" is not a mystery")
    }

    @Test func copyRequestOnlyCopies() throws {
        let f = try AgentFlowHarness()
        let m = f.settings()
        m.startAddingAssistant()
        m.agentsState.assistantSender = "dots@example.test"
        m.addEmailingAssistant()
        let before = EmailPairingBook.load(from: f.h.store)
        m.finishAction(.copyRequest)
        #expect(f.copied.count == 1 && f.copied[0].hasPrefix(AgentMailSetup.title))
        #expect(EmailPairingBook.load(from: f.h.store) == before, "copying changes nothing that is saved")
        #expect(m.agentFinish(try #require(m.finishingRow)).note == "Copied. Paste it into ChatGPT dots; there is no key in it.")
        #expect(m.agentsState.adding != nil, "the step stays until Done")
        m.finishAction(.done)
        #expect(m.agentsState.adding == nil && m.agentsState.finishNote == nil)
        #expect(m.agentRows.contains { $0.name == "ChatGPT dots" }, "Done closes; the assistant stays")
    }

    @Test func anAssistantWithoutAnAddressIsNotSaved() throws {
        let f = try AgentFlowHarness()
        let m = f.settings()
        m.startAddingAssistant()
        m.agentsState.assistantSender = "  "
        m.addEmailingAssistant()
        #expect(m.notice == "Enter the address it writes from." && m.agentRows.isEmpty && m.agentsState.adding == .assistant)
        #expect(f.copied.isEmpty)
    }

    @Test func aSignedAgentIsSavedBySaveAndCopiedByCopy() async throws {
        let f = try AgentFlowHarness()
        f.dispatch = f.sendModel()
        let m = f.settings()
        m.startAddingAgent()
        m.addRemoteHermes()
        f.dispatch?.form.url = "https://hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        f.dispatch?.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await f.waitForChecks()
        m.finishAction(.done)
        var row = try #require(m.agentRows.first { $0.known == .hermes })
        #expect(row.remote && row.mail == nil)

        m.copyEmailSetup(row)
        #expect(f.copied.isEmpty && EmailPairingBook.load(from: f.h.store).pairings.isEmpty, "Copy request never saves")
        #expect(m.agentsState.notes[row.key] == "Save Hermes first, then copy the request.")

        #expect(m.saveEmailSetup(row))
        #expect(f.copied.isEmpty, "Save copies nothing")
        row = try #require(m.agentRows.first { $0.known == .hermes })
        #expect(row.mail?.trust == .signed && row.mail?.fingerprint == nil && m.agentsState.settingUpEmail == row.key)
        m.copyEmailSetup(row)
        #expect(f.copied.count == 1 && f.copied[0].contains("ada@example.test"))
    }

    @Test func connectSavesChecksAndFinishes() async throws {
        let f = try AgentFlowHarness()
        f.dispatch = f.sendModel()
        let m = f.settings()
        m.startAddingAgent()
        m.addRemoteHermes()
        f.dispatch?.form.url = "https://hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        f.dispatch?.form.token = "synthetic-wrong-key"
        m.connectAgent()
        let key = KnownAgent.hermes.key
        #expect(m.agentsState.adding == .finish(key) && f.dispatch?.connections.count == 1, "Connect saved it")
        var finish = m.agentFinish(try #require(m.finishingRow))
        #expect(finish.title == "Hermes is saved." && finish.working == "Checking that it answers" && finish.primary == nil)
        await f.waitForChecks()
        finish = m.agentFinish(try #require(m.finishingRow))
        #expect(finish.title == "Hermes is saved, but the check failed." && finish.line == "Hermes needs a different key." && finish.problem)
        #expect(finish.primary?.title == "Edit")

        m.finishAction(.edit)
        #expect(m.agentsState.adding == .remote && f.dispatch?.form.editing != nil, "Edit goes back to the saved connection")
        f.dispatch?.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await f.waitForChecks()
        finish = m.agentFinish(try #require(m.finishingRow))
        #expect(f.dispatch?.connections.count == 1, "the same connection, edited")
        #expect(finish.title == "Hermes is connected." && finish.line == "Let it email you updates?")
        #expect(finish.primary?.title == "Set up for me" && finish.primary?.action == .setUpEmail && finish.secondary.title == "Not now")
        m.finishAction(.done)
        #expect(m.agentsState.adding == nil && m.agentRows.first?.known == .hermes)
    }

    @Test func aConnectedAgentWithNoMailAccountIsToldPlainly() async throws {
        let f = try AgentFlowHarness(account: nil)
        f.dispatch = f.sendModel()
        let m = f.settings()
        m.startAddingAgent()
        m.addRemoteHermes()
        f.dispatch?.form.url = "https://hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        f.dispatch?.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await f.waitForChecks()
        let finish = m.agentFinish(try #require(m.finishingRow))
        #expect(finish.title == "Hermes is connected." && finish.line == "Add a mail account to let it email you updates." && finish.primary == nil)
    }

    @Test func aCodingAgentIsAddedThenOfferedItsHooks() throws {
        let f = try AgentFlowHarness()
        f.detection = AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                     exists: { $0 == "/Users/example/.claude" }, hasApp: { $0.scheme == "claude-cli" })
        let m = f.settings()
        m.startAddingAgent()
        m.addKnownAgent(.claudeCode)
        #expect(AgentRoster.load(from: f.h.store).added == [.claudeCode], "Add saved it")
        #expect(m.agentsState.adding == .finish(KnownAgent.claudeCode.key) && f.copied.isEmpty)
        let finish = m.agentFinish(try #require(m.finishingRow))
        #expect(finish.title == "Claude Code is added. Hand to agent (⇧A) opens it.")
        #expect(finish.line == "Let it tell you when it needs you?")
        #expect(finish.primary?.title == "Set up for me" && finish.primary?.action == .setUpPush && finish.secondary.title == "Done")

        // Set up for me with the folder panel cancelled changes nothing; Done closes.
        m.finishAction(.setUpPush)
        #expect(m.agentsState.adding == .finish(KnownAgent.claudeCode.key) && m.agentsState.finishNote == nil)
        m.finishAction(.done)
        #expect(m.agentsState.adding == nil && m.agentRows.map(\.name) == ["Claude Code"])
    }

    @Test func setUpForMeOnTheFinishStepWritesTheHooksAndAsksToAllow() async throws {
        let f = try AgentFlowHarness()
        let folder = f.home.appending(path: ".claude", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        f.setupFolder = folder
        f.detection = AgentDetection(home: f.home, exists: { _ in true }, hasApp: { $0.scheme == "claude-cli" })
        let m = f.settings()
        m.addKnownAgent(.claudeCode)
        m.finishAction(.setUpPush)
        #expect(m.agentsState.finishNote == "Set up. Allow Claude Code when it asks.")
        await m.services.push?.drain()
        let finish = m.agentFinish(try #require(m.finishingRow))
        #expect(finish.line == "Claude Code asks to send you updates." && finish.primary?.title == "Allow")
    }

    @Test func aFolderIsAddedByChoosingIt() throws {
        let f = try AgentFlowHarness()
        f.setupFolder = URL(fileURLWithPath: "/Users/example/Agents", isDirectory: true)
        let m = f.settings()
        m.startAddingAgent()
        m.addOtherForActivity()
        #expect(m.agentsState.adding == .finish(AgentConnections.dropFolderKey))
        #expect(m.agentFinish(try #require(m.finishingRow)).title == "The folder is added.")
        m.finishAction(.done)
        #expect(m.agentRows.map(\.name) == ["Drop folder"])
    }

    // MARK: Step 2: a lasting status on each row

    func rows(roster: AgentRoster = AgentRoster(), dispatch: [DispatchConnection] = [], personal: [PersonalAgent] = [],
              sources: AgentSourceSettings = AgentSourceSettings(), pushing: Set<String> = [], asking: Set<String> = [],
              mail: [EmailPairing] = [], installed: Set<KnownAgent> = []) -> [AgentConnection] {
        AgentConnections.rows(roster: roster, dispatch: dispatch, personal: personal, sources: sources, pushing: pushing, asking: asking,
                              mail: mail, now: now, localNames: [], installed: { installed.contains($0) })
    }

    @Test func theStatusOfEachKindOfRow() throws {
        // Connected: a coding agent whose app is here; one that pushes; a folder that is read; the drop folder.
        #expect(rows(roster: AgentRoster(added: [.codex]), installed: [.codex])[0].setupState == .connected)
        #expect(rows(roster: AgentRoster(added: [.claudeCode]), pushing: ["claudecode"])[0].setupState == .connected)
        #expect(rows(sources: AgentSourceSettings(codex: GrantedPath(path: "/Users/example/.codex")))[0].setupState == .connected)
        #expect(rows(sources: AgentSourceSettings(dropFolder: GrantedPath(path: "/Users/example/Agents")))[0].setupState == .connected)

        // Waiting for first email: an assistant known by its address, saved, nothing arrived yet.
        var muse = EmailPairing(agent: "muse", name: "Muse", address: "ada@example.test", via: .copied, trust: .sender,
                                senders: ["muse@example.test"], requested: now)
        #expect(rows(mail: [muse])[0].setupState == .waitingForFirstEmail)
        #expect(AgentSetupState.waitingForFirstEmail.title == "Waiting for first email")
        #expect(AgentSetupState.waitingForFirstEmail.help(name: "Muse") == "Saved. Nothing shows until its first email arrives and you allow it.")

        // Waiting for you: its first email arrived and asks to be allowed. Allow comes before anything else.
        let asking = rows(asking: ["muse"], mail: [muse])[0]
        #expect(asking.setupState == .waitingForYou && asking.setupState.title == "Waiting for you")
        #expect(rows(roster: AgentRoster(added: [.claudeCode]), asking: ["claudecode"], installed: [.claudeCode])[0].setupState == .waitingForYou)

        // Connected once an update has arrived and nothing waits.
        muse.lastUpdate = now
        #expect(rows(mail: [muse])[0].setupState == .connected)

        // Waiting for its key: a signed agent that has not replied with its public key; then its first email.
        var hermes = EmailPairing(agent: "hermes", name: "Hermes", address: "ada@example.test", via: .runsAPI, requested: now)
        #expect(rows(mail: [hermes])[0].setupState == .waitingForKey)
        #expect(AgentSetupState.waitingForKey.title == "Waiting for its key" && AgentSetupState.waitingForKey.awaitsAgent)
        hermes.fingerprint = "65b6 0673 d6ed 884b"
        #expect(rows(mail: [hermes])[0].setupState == .waitingForFirstEmail)

        // Needs attention: an address that never answered, or answers without taking requests; an app that is not here.
        var c = DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!, created: now)
        guard case .needsAttention(let never) = rows(dispatch: [c])[0].setupState else { Issue.record("an unanswered address needs attention"); return }
        #expect(never == "Hermes hasn't answered at its address yet. Check asks it again.")
        c.lastTest = ConnectorHealth(ok: true, capabilities: ConnectorCapabilities(), checked: now)
        #expect(rows(dispatch: [c])[0].setupState == .needsAttention("Hermes answered, but doesn't take requests at this address."))
        c.lastTest = ConnectorHealth(ok: true, capabilities: ConnectorCapabilities(runs: true), checked: now)
        #expect(rows(dispatch: [c])[0].setupState == .connected)
        #expect(rows(dispatch: [c], mail: [hermes])[0].setupState == .waitingForFirstEmail, "connected for requests, still waiting for its updates")
        #expect(rows(roster: AgentRoster(added: [.codex]))[0].setupState
                == .needsAttention("Codex isn't installed on this Mac, so Hand to agent can't open it."))
        #expect(AgentSetupState.needsAttention("x").title == "Needs attention" && AgentSetupState.needsAttention("x").tone == .problem)
        #expect(AgentSetupState.connected.tone == .good && AgentSetupState.waitingForYou.tone == .waiting)
    }

    @Test func aWaitingStateSurvivesSettingsOpeningAgain() throws {
        let f = try AgentFlowHarness()
        let m = f.settings()
        m.startAddingAssistant()
        m.chooseAssistantKind(.metaMuse)
        m.agentsState.assistantSender = "muse@example.test"
        m.addEmailingAssistant()
        m.finishAction(.done)
        let row = try #require(m.agentRows.first { $0.name == "Muse" })
        #expect(m.setupState(row) == .waitingForFirstEmail)
        #expect(m.agentsState.notes[row.key] == nil, "the waiting state is not an in-memory note")

        // Settings closes and opens again: a new model, a new push model, the same store.
        let again = f.settings()
        let reopened = try #require(again.agentRows.first { $0.name == "Muse" })
        #expect(again.agentsState.notes.isEmpty)
        #expect(again.setupState(reopened) == .waitingForFirstEmail && reopened.setupState.awaitsAgent)

        // Copy request sits on the waiting row, and only copies.
        again.copyEmailSetup(reopened)
        #expect(f.copied.count == 1 && f.copied[0].contains("muse@example.test"))
        #expect(again.setupState(try #require(again.agentRows.first)) == .waitingForFirstEmail)
    }

    @Test func aRowThatWaitsForYouIsAllowedFromTheRow() async throws {
        let f = try AgentFlowHarness()
        let folder = f.home.appending(path: ".claude", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        f.setupFolder = folder
        f.detection = AgentDetection(home: f.home, exists: { _ in true }, hasApp: { $0.scheme == "claude-cli" })
        let m = f.settings()
        m.addKnownAgent(.claudeCode)
        m.finishAction(.setUpPush)
        m.finishAction(.done)
        await m.services.push?.drain()
        var row = try #require(m.agentRows.first)
        #expect(m.setupState(row) == .waitingForYou)
        #expect(f.settings().agentRows.first?.setupState == .waitingForYou, "and still after Settings opens again")

        let push = try #require(m.services.push)
        await push.allow(try #require(m.pendingRequest(row)).id)
        row = try #require(m.agentRows.first)
        #expect(m.setupState(row) == .connected && row.pushing)
    }

    @Test func theCheckShowsOnTheRowWhileItRuns() async throws {
        let f = try AgentFlowHarness()
        f.dispatch = f.sendModel()
        let m = f.settings()
        m.startAddingAgent()
        m.addRemoteHermes()
        f.dispatch?.form.url = "https://hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        f.dispatch?.form.token = "synthetic-wrong-key"
        m.connectAgent()
        #expect(m.setupState(try #require(m.agentRows.first)) == .checking)
        await f.waitForChecks()
        #expect(m.setupState(try #require(m.agentRows.first)) == .needsAttention("Hermes needs a different key."))
    }

    @Test func editOpensOneRowAtATimeAndDisconnectClosesIt() throws {
        let f = try AgentFlowHarness()
        let m = f.settings()
        m.addKnownAgent(.claudeCode)
        m.addKnownAgent(.codex)
        m.finishAction(.done)
        let claude = m.agentRows[0], codex = m.agentRows[1]
        m.toggleEditing(claude)
        #expect(m.agentsState.editing == claude.key)
        m.toggleEditing(codex)
        #expect(m.agentsState.editing == codex.key, "one row's details at a time")
        m.toggleEditing(codex)
        #expect(m.agentsState.editing == nil)
        m.toggleEditing(claude)
        m.disconnectAgent(claude)
        #expect(m.agentsState.editing == nil && m.agentRows.map(\.name) == ["Codex"])
    }

    // MARK: Step 3: three sections; the hooks live on their agents' rows

    @Test func thePaneHasThreeSections() {
        #expect(AgentsPane.sections == ["Your agents", "Display", "Advanced"])
    }

    @Test func theHooksToPasteByHandAreOnTheirAgentsRows() throws {
        typealias Snippet = AgentRowCard.AttentionSnippet
        #expect(Snippet.of(.claudeCode).map(\.title) == ["Copy Claude Code hooks"])
        #expect(Snippet.of(.codex).map(\.title) == ["Copy Codex hooks", "Copy Codex notify"])
        #expect(Snippet.of(.t3Code).isEmpty && Snippet.of(.hermes).isEmpty)

        let f = try AgentFlowHarness()
        let m = f.settings()
        for s in Snippet.of(.claudeCode) + Snippet.of(.codex) { s.copy(m) }
        #expect(f.copied == [AttentionHooks.snippet(.claudeCode), AttentionHooks.snippet(.codex), AttentionHooks.codexNotify])
    }

    // MARK: Step 4: one sheet, Choose → Details → Finish

    @Test func whichAgentOffersShortTilesAndOneButton() throws {
        let f = try AgentFlowHarness()
        f.dispatch = f.sendModel()
        f.detection = AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                     exists: { $0 == "/Users/example/.claude" }, hasApp: { $0.scheme == "claude-cli" })
        let m = f.settings()
        m.startAddingAgent()
        #expect(m.agentsState.adding == .choose && m.agentsState.choice == nil)
        #expect(m.addChoices.map(\.title) == ["Claude Code", "Hermes", "An assistant that emails you", "Another agent", "A folder"])
        #expect(m.addChoices.map(\.detail) == ["Found on this Mac", "On another computer", "ChatGPT dots, Claude Duet, Meta Muse or another",
                                               "Hermes or a custom agent (address & key)", "Local script or CLI writing status files"])
        #expect(m.addChoices.allSatisfy { $0.title.count <= 30 && $0.detail.count <= 50 }, "short lines: nothing wraps")
        #expect(MailAssistantKind.allCases.map(\.shortTitle) == ["ChatGPT dots", "Claude Duet", "Meta Muse", "Other"])

        // One coloured button, named for what it does. Nothing is chosen yet, so it waits.
        #expect(m.addButton?.title == "Next" && m.addButton?.enabled == false)
        m.confirmAdd()
        #expect(m.agentsState.adding == .choose && m.agentRows.isEmpty, "nothing happens until something is chosen")
        m.chooseAdd(.known(.claudeCode))
        #expect(m.addButton?.title == "Add" && m.addButton?.enabled == true)
        m.chooseAdd(.folder)
        #expect(m.addButton?.title == "Choose folder…")
        m.chooseAdd(.hermes)
        #expect(m.addButton?.title == "Next" && !m.canGoBackAdding)
        #expect(m.agentRows.isEmpty, "choosing saves nothing")

        // Details: Connect for an address and key; Back keeps the choice.
        m.confirmAdd()
        #expect(m.agentsState.adding == .remote && f.dispatch?.form.name == "Hermes" && m.addButton?.title == "Connect" && m.canGoBackAdding)
        m.backAddingAgent()
        #expect(m.agentsState.adding == .choose && m.agentsState.choice == .hermes)
        m.chooseAdd(.assistant)
        m.confirmAdd()
        #expect(m.agentsState.adding == .assistant && m.addButton?.title == "Add")
        m.chooseAdd(.another)
        m.backAddingAgent()
        m.confirmAdd()
        #expect(m.agentsState.adding == .remote && f.dispatch?.form.name == "", "another agent is named by you")

        // Cancel closes it and saves nothing.
        m.cancelAddingAgent()
        #expect(m.agentsState.adding == nil && m.agentsState.choice == nil && m.agentRows.isEmpty && m.addButton == nil)
    }

    @Test func theSheetGoesFromChooseToFinishForEachKind() async throws {
        let f = try AgentFlowHarness()
        f.dispatch = f.sendModel()
        f.setupFolder = URL(fileURLWithPath: "/Users/example/Agents", isDirectory: true)
        f.detection = AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                     exists: { $0 == "/Users/example/.codex" }, hasApp: { $0.absoluteString == "codex://new" })
        let m = f.settings()

        // A coding agent on this Mac: Add.
        m.startAddingAgent()
        m.chooseAdd(.known(.codex))
        m.confirmAdd()
        #expect(m.agentsState.adding == .finish(KnownAgent.codex.key) && m.addButton == nil)
        #expect(m.agentFinish(try #require(m.finishingRow)).title == "Codex is added. Hand to agent (⇧A) opens it.")
        m.finishAction(.done)

        // An assistant that emails: Next, then Add. A missing address is said in the sheet and saves nothing.
        m.startAddingAgent()
        #expect(!m.addChoices.contains { $0.choice == .known(.codex) }, "an agent already added is not offered again")
        m.chooseAdd(.assistant)
        m.confirmAdd()
        m.chooseAssistantKind(.claudeDuet)
        m.agentsState.assistantSender = ""
        m.confirmAdd()
        #expect(m.agentsState.addProblem == "Enter the address it writes from." && m.agentsState.adding == .assistant)
        m.agentsState.assistantSender = "duet@example.test"
        m.confirmAdd()
        #expect(m.agentsState.addProblem == nil)
        #expect(m.agentFinish(try #require(m.finishingRow)).title == "Claude Duet is saved.")
        m.finishAction(.done)

        // Hermes on another computer: Next, then Connect.
        m.startAddingAgent()
        m.chooseAdd(.hermes)
        m.confirmAdd()
        f.dispatch?.form.url = "https://hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        f.dispatch?.form.token = ConnectStubHermes.goodKey
        m.confirmAdd()
        await f.waitForChecks()
        #expect(m.agentFinish(try #require(m.finishingRow)).title == "Hermes is connected.")
        m.finishAction(.done)
        m.startAddingAgent()
        #expect(!m.addChoices.contains { $0.choice == .hermes }, "Hermes is connected: not offered again")

        // A folder: Choose folder…
        m.chooseAdd(.folder)
        m.confirmAdd()
        #expect(m.agentFinish(try #require(m.finishingRow)).title == "The folder is added.")
        m.finishAction(.done)
        #expect(m.agentRows.map(\.name) == ["Codex", "Hermes", "Claude Duet", "Drop folder"])
        m.startAddingAgent()
        #expect(!m.addChoices.contains { $0.choice == .folder })
    }

    @Test func anAgentWithNoAddressIsGivenAKeyInstead() throws {
        let f = try AgentFlowHarness()
        f.dispatch = f.sendModel()
        let m = f.settings()
        m.startAddingAgent()
        m.chooseAdd(.another)
        m.confirmAdd()
        m.addOtherForUpdates()
        #expect(m.agentsState.addProblem == "Give the agent a name first." && m.agentsState.adding == .remote)
        f.dispatch?.form.name = "Errand bot"
        m.addOtherForUpdates()
        #expect(m.agentsState.adding == nil && m.personal.revealed?.name == "Errand bot", "the sheet closes; its key shows once")
        #expect(m.agentRows.map(\.name) == ["Errand bot"])
    }

    @Test func theAgentsPageAddOpensTheSheet() throws {
        // The Agents page's "Add an agent…" asks for the set-up, not just the Settings pane.
        let agents = AgentsModel()
        var opened = 0, asked = 0
        agents.openSettings = { opened += 1 }
        #expect(agents.canAddAgent)
        agents.startAddingAgent()
        #expect(opened == 1, "with nothing better, Settings opens")
        agents.addAgent = { asked += 1 }
        agents.startAddingAgent()
        #expect(asked == 1 && opened == 1)

        // The runtime remembers the request and shows Settings → Agents.
        let tz = MailFixtures.clock.calendar.timeZone, t = now
        let f = try AgentFlowHarness()
        let deps = RuntimeDependencies(
            store: f.h.store, sync: FlowQuietSync(), mailActions: PreviewMailActions(),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(), timeZone: tz, clock: { t }),
            events: EventsSource(store: InMemoryEventStore([]), timeZone: tz, clock: { t }),
            classifiers: { ClassifierSet(primary: ClassifierSet.rules($0), name: "rules") },
            summaries: { _ in nil }, now: { t }, calendar: MailFixtures.clock.calendar, interval: .seconds(3600))
        let runtime = CounterphaseRuntime(deps)
        var windows = 0
        runtime.openSettings = { windows += 1 }
        runtime.shell.agents.startAddingAgent()
        #expect(runtime.addAgentRequested && runtime.settingsPane == .agents && windows == 1)
        runtime.stop()

        // Settings appears: the sheet is up at "Which agent?", on a model that existed or a new one.
        let fresh = CounterphaseSettingsScene.opened(nil, pane: runtime.settingsPane, addAgent: runtime.addAgentRequested, remember: { _ in }) { f.settings() }
        #expect(fresh.pane == .agents && fresh.agentsState.adding == .choose)
        fresh.cancelAddingAgent()
        let again = CounterphaseSettingsScene.opened(fresh, pane: .agents, addAgent: true, remember: { _ in }) { f.settings() }
        #expect(again === fresh && again.agentsState.adding == .choose)
        // Opening Settings any other way shows no sheet.
        again.cancelAddingAgent()
        #expect(CounterphaseSettingsScene.opened(again, pane: .agents, remember: { _ in }) { f.settings() }.agentsState.adding == nil)
    }
}

private struct FlowQuietSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
    func syncInbox(accounts: Set<String>?) async -> [AccountSyncReport] { [] }
}

// MARK: - Layout

extension AgentFlowHarness {
    /// Settings → Agents with a row in every state: waiting for you, connected, waiting for its key, waiting for its
    /// first email and needing attention.
    func populated() async throws -> SettingsModel {
        let folder = home.appending(path: ".claude", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        setupFolder = folder
        detection = AgentDetection(home: home, exists: { _ in true }, hasApp: { _ in true })
        dispatch = sendModel()
        let m = settings()
        m.addKnownAgent(.claudeCode)
        m.finishAction(.setUpPush)
        m.addKnownAgent(.codex)
        m.startAddingAssistant()
        m.chooseAssistantKind(.chatgptDots)
        m.agentsState.assistantSender = "dots@example.test"
        m.addEmailingAssistant()
        m.startAddingAgent()
        m.addRemoteHermes()
        dispatch?.form.url = "https://hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        dispatch?.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await waitForChecks()
        m.saveEmailSetup(try #require(m.agentRows.first { $0.known == .hermes }))
        m.agentsState.settingUpEmail = nil
        m.startAddingAgent()
        m.addAnotherAgent()
        dispatch?.form.name = "Helper"
        dispatch?.form.url = "https://down-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        dispatch?.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await waitForChecks()
        m.cancelAddingAgent()
        await m.services.push?.drain()
        m.notice = nil
        return m
    }
}

extension SettingsLayoutSnapshotTests {
    @Test func theAgentsPaneFitsWithARowInEveryState() async throws {
        let f = try AgentFlowHarness()
        let m = try await f.populated()
        #expect(m.agentRows.map { m.setupState($0).title }
                == ["Waiting for you", "Connected", "Waiting for its key", "Waiting for first email", "Needs attention"])
        m.pane = .agents
        for (label, size) in Self.sizes {
            try capture("agents-states-\(label)", size: CGSize(width: size.width, height: 1100), CounterphaseSettingsView(model: m))
        }
        try capture("agents-states-min", size: CGSize(width: Self.minimum.width, height: 1100), dark: true, CounterphaseSettingsView(model: m))
        // Edit open on the two rows with the most under it.
        for name in ["Hermes", "Claude Code"] {
            m.agentsState.editing = m.agentRows.first { $0.name == name }?.key
            try capture("agents-edit-\(name.lowercased().replacingOccurrences(of: " ", with: "-"))", size: CGSize(width: Self.minimum.width, height: 1300),
                        CounterphaseSettingsView(model: m))
        }
    }
}

extension SettingsLayoutSnapshotTests {
    /// The set-up sheet at each step, at its own width, beside rows that already exist. Static rendering: the offscreen
    /// capture cannot draw the tinted glass button, and draws nothing at all when one is on screen.
    @Test func theAddAgentSheetFitsAtEachStep() async throws {
        let f = try AgentFlowHarness()
        let m = try await f.populated()
        let tint = SettingsPane.agents.tint(.light)
        func sheet(_ name: String, dark: Bool = false) throws {
            try capture("agents-sheet-\(name)", size: CGSize(width: AddAgentSheet.width, height: 560), dark: dark,
                        AddAgentSheet(model: m, tint: tint).environment(\.apStaticRendering, true)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top))
        }
        m.startAddingAgent()
        m.chooseAdd(.assistant)
        try sheet("choose")
        try sheet("choose", dark: true)
        m.confirmAdd()
        m.chooseAssistantKind(.metaMuse)
        try sheet("assistant")
        m.agentsState.assistantSender = "muse@example.test"
        m.confirmAdd()
        try sheet("finish")
        m.finishAction(.done)
        m.startAddingAgent()
        m.chooseAdd(.another)
        m.confirmAdd()
        try sheet("address")
        m.cancelAddingAgent()
    }
}
