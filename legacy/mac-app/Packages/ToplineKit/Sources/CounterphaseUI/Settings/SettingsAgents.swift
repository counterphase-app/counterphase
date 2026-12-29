// Settings → Agents as one list of agents (docs/proposals/2026-12-03-agent-setup.md, slice 1). Each row is an
// `AgentConnection`; its actions go to the records underneath: Send to agent's connections (Connect saves and checks),
// pairing for updates, the activity folder (asked for only on "Show activity…"), the roster of agents added with no
// record. Existing grants, keys and connections are read as they are.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
import CounterphaseAgentKit

/// T3 Code → Allow replies (agent questions, slice 5).
public struct T3RepliesState: Sendable, Hashable {
    /// A key is in the Keychain.
    public var on = false
    /// The paste field is open.
    public var pasting = false
    /// What is in the paste field. Cleared as soon as it is saved or the field closes.
    public var draft = ""
    /// The key is being checked with T3 Code.
    public var checking = false
    /// One plain line under the row.
    public var line: String?
}

public struct AgentsSettingsState: Sendable, Hashable {
    /// The steps of "Add an agent…" (one sheet): which agent, its details (an assistant's address, or an address and
    /// key), then `finish` with the row that was just saved.
    public enum Adding: Sendable, Hashable { case choose, remote, assistant, finish(String) }
    /// What "Which agent?" offers.
    public enum AddChoice: Sendable, Hashable { case known(KnownAgent), hermes, assistant, another, folder }

    public var roster = AgentRoster()
    public var detected: [KnownAgent] = []
    /// Known agents this Mac could not be checked for (`AgentDetection.unchecked`); empty when the folders can be seen.
    public var unchecked: [KnownAgent] = []
    /// "Add an agent…" is open, and at which step.
    public var adding: Adding?
    /// The tile chosen under "Which agent?".
    public var choice: AddChoice?
    /// Why the step's main button did nothing ("Enter the address it writes from."), shown in the sheet.
    public var addProblem: String?
    /// The row whose Connect form is open.
    public var connecting: String?
    /// The row asking "Disconnect …?".
    public var confirmingDisconnect: String?
    /// The row whose Edit is open: its address, key, senders and hooks.
    public var editing: String?
    /// A plain line under a row after an action ("Activity is available. …"). Never a waiting state: those are read
    /// from the saved records (`AgentConnection.setupState`), so they are still there when Settings opens again.
    public var notes: [String: String] = [:]
    /// What the finish step's last action said ("Copied. Paste it into Muse."); cleared when the step closes.
    public var finishNote: String?
    /// T3 Code's Allow replies.
    public var t3Replies = T3RepliesState()
    /// The row whose push setup (the one-line request, Copy, Set up for me) is open.
    public var settingUpPush: String?
    /// The row whose email setup (where updates go, Set up for me, Copy request) is open: agents on another computer.
    public var settingUpEmail: String?
    /// The account updates go to (its id); nil is the first.
    public var emailAccount: String?
    /// The row whose Set up for me is sending.
    public var sendingEmailSetup: String?
    /// "An assistant that emails you": which, its name, and the address it writes from.
    public var assistantKind: MailAssistantKind = .chatgptDots
    public var assistantName = ""
    public var assistantSender = ""
    /// The address a signed agent will send from (optional; recommended: one of its own).
    public var emailFrom = ""
    /// A public key the owner pastes back after Copy request.
    public var pastedKey = ""
    /// The row whose public key Counterphase is reading from its reply.
    public var readingKey: String?
    /// Bumped when a per-agent mode changes so rows re-read the saved mode.
    public var modeVersion = 0
    public init() {}
}

extension SettingsServices {
    /// An open panel for an agent's folder, hidden folders shown.
    static func openPanel(_ message: String, _ start: URL) -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.showsHiddenFiles = true
        panel.canCreateDirectories = false
        panel.prompt = "Allow reading"
        panel.message = message
        panel.directoryURL = start
        return FilePanels.runModal(panel)   // gives focus back to Settings afterwards
    }

    /// "Set up for me": the same panel, asking to write the agent's hooks or skill into its folder.
    static func setupPanel(_ message: String, _ start: URL) -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.showsHiddenFiles = true
        panel.canCreateDirectories = false
        panel.prompt = "Set up"
        panel.message = message
        panel.directoryURL = start
        return FilePanels.runModal(panel)
    }
}

extension SettingsModel {
    func reloadAgents() {
        agentsState.roster = AgentRoster.load(from: store)
        agentsState.detected = services.agentDetection?.detected() ?? []
        agentsState.unchecked = services.agentDetection?.unchecked() ?? []
        agentsState.t3Replies.on = ((try? services.secrets.get(T3ReplyKey.account)) ?? nil).map { !$0.isEmpty } ?? false
    }

    // MARK: Rows

    public var agentRows: [AgentConnection] {
        let detection = services.agentDetection
        let detected = agentsState.detected, unchecked = agentsState.unchecked
        return AgentConnections.rows(roster: agentsState.roster, dispatch: services.dispatch?.connections ?? [], personal: personal.agents,
                                     sources: agentSources, pushing: services.push?.allowedRowKeys ?? [],
                                     asking: services.push?.askingRowKeys ?? [],
                                     mail: services.push.map { Array($0.email.pairings.values) } ?? [], mainAddresses: mainAddresses,
                                     linkedAddresses: linkedAgentAddresses, now: services.now(),
                                     onThisMac: { detection == nil || detected.contains($0) || unchecked.contains($0) },
                                     installed: { detection?.installed($0) ?? false })
    }

    /// The pill on a row: what the saved records say, and the check of its address while Settings asks it.
    public func setupState(_ row: AgentConnection) -> AgentSetupState {
        if !row.asking, let c = row.dispatch.first, let dispatch = services.dispatch {
            if dispatch.testing.contains(c.id) { return .checking }
            if let problem = dispatch.testProblems[c.id] { return .needsAttention(problem.hasSuffix(".") ? problem : problem + ".") }
        }
        return row.setupState
    }

    /// Allow on a row that waits for you: the same answer as the card at the top.
    public func allowAgent(_ row: AgentConnection) {
        guard let id = pendingRequest(row)?.id, let push = services.push else { return }
        Task { [weak self] in
            await push.allow(id)
            self?.say(row, push.notice ?? "\(row.name) can send you updates.")
            self?.services.agentsChanged()
        }
    }

    /// Reads the per-agent hand-over mode for Settings → Agents.
    public func handoverMode(for target: SendTarget) -> HandoverMode {
        _ = agentsState.modeVersion
        if let dispatch = services.dispatch { return dispatch.mode(for: target) }
        switch target {
        case .agent(let id):
            return DispatchConnections.load(from: store).first { $0.id == id }?.mode ?? .default
        case .coding(let t):
            return StoreKnowledgeServices.loadSettings(store).mode(for: t)
        case .email:
            return .default
        }
    }

    /// Persists the per-agent hand-over mode from Settings → Agents.
    public func setHandoverMode(_ mode: HandoverMode, for target: SendTarget) {
        if let dispatch = services.dispatch {
            dispatch.setMode(mode, for: target)
        } else {
            switch target {
            case .agent(let id):
                var list = DispatchConnections.load(from: store)
                if let i = list.firstIndex(where: { $0.id == id }) {
                    list[i].mode = mode
                    try? DispatchConnections.save(list, to: store)
                }
            case .coding(let t):
                var s = StoreKnowledgeServices.loadSettings(store)
                s.setMode(mode, for: t)
                StoreKnowledgeServices.saveSettings(store, s)
            case .email:
                break
            }
        }
        if let center = services.handover, case .coding(let t) = target {
            var s = center.services.settings
            s.setMode(mode, for: t)
            center.services.settings = s
        }
        agentsState.modeVersion += 1
    }

    /// Edit on a row: its address, key, senders and hooks open under it; Done closes them.
    public func toggleEditing(_ row: AgentConnection) {
        if agentsState.editing == row.key {
            agentsState.editing = nil
            if agentsState.settingUpEmail == row.key { agentsState.settingUpEmail = nil }
            if agentsState.connecting == row.key { closeConnect() }
        } else {
            agentsState.editing = row.key
            agentsState.pastedKey = ""
        }
    }

    /// Found on this Mac and not yet listed: first in "Add an agent…".
    public var offeredAgents: [KnownAgent] { AgentConnections.offered(detected: agentsState.detected, rows: agentRows) }

    /// Coding agents this Mac could not be checked for: offered after the found ones, saying so.
    public var uncheckedAgents: [KnownAgent] { AgentConnections.offeredUnchecked(agentsState.unchecked, rows: agentRows) }

    /// The row a record would merge into, when two rows look like one agent.
    public func sameAgentCandidate(_ row: AgentConnection) -> AgentConnection? {
        AgentConnections.ambiguous(agentRows).first { $0.merge.key == row.key }?.keep
    }

    private func saveRoster(_ change: (inout AgentRoster) -> Void) -> Bool {
        var r = agentsState.roster
        change(&r)
        do { try r.save(to: store) } catch { notice = "That could not be saved."; return false }
        agentsState.roster = r
        return true
    }

    // MARK: Add an agent…

    /// Opens the set-up at "Which agent?". From Settings' Add an agent… and from the Agents page's.
    public func startAddingAgent() {
        reloadAgents()
        agentsState.adding = .choose
        agentsState.choice = nil
        agentsState.addProblem = nil
        agentsState.finishNote = nil
        agentsState.connecting = nil
        services.dispatch?.cancelEdit()
    }

    /// Cancel, or Done on the finish step: the set-up closes. Whatever was saved stays saved.
    public func cancelAddingAgent() {
        agentsState.adding = nil
        agentsState.choice = nil
        agentsState.addProblem = nil
        agentsState.finishNote = nil
        services.dispatch?.cancelEdit()
    }

    /// A plain line after an action on a row: under the row, and on the finish step while it shows that row.
    func say(_ row: AgentConnection, _ text: String) {
        agentsState.notes[row.key] = text
        if agentsState.adding == .finish(row.key) { agentsState.finishNote = text }
    }

    /// The step's main button could not go on: said in the sheet (and in Settings' notice line).
    func addProblem(_ text: String) {
        agentsState.addProblem = text
        notice = text
    }

    /// The finish step for the row just saved.
    func finishAdding(_ rowKey: String) {
        agentsState.finishNote = nil
        agentsState.addProblem = nil
        agentsState.adding = .finish(rowKey)
    }

    /// One tile under "Which agent?".
    public struct AddChoiceTile: Sendable, Hashable, Identifiable {
        public var choice: AgentsSettingsState.AddChoice
        public var symbol: String
        public var title: String
        /// One short line: "Found on this Mac".
        public var detail: String
        public var help: String
        public var id: AgentsSettingsState.AddChoice { choice }
    }

    /// "Which agent?": the agents found on this Mac first, then Hermes on another computer, an assistant that emails,
    /// another agent with an address, and a folder.
    public var addChoices: [AddChoiceTile] {
        let rows = agentRows
        var out = offeredAgents.map { a in
            AddChoiceTile(choice: .known(a), symbol: a.symbol, title: a.title, detail: "Found on this Mac",
                          help: a.handoff != nil ? "Hand to agent (⇧A) opens it with your prompt, or run it right here from Agents → +."
                              : "Run it right here from Agents → +, in a project folder you approve.")
        }
        out += uncheckedAgents.map { a in
            AddChoiceTile(choice: .known(a), symbol: a.symbol, title: a.title, detail: "Couldn't check this Mac for it",
                          help: "Counterphase could not look for \(a.title)'s folder, so it cannot say whether it is installed. Add it if you use it here.")
        }
        if services.dispatch != nil, !rows.contains(where: { $0.known == .hermes && !$0.dispatch.isEmpty }) {
            out.append(AddChoiceTile(choice: .hermes, symbol: KnownAgent.hermes.symbol, title: KnownAgent.hermes.title, detail: "On another computer",
                                     help: "Its address and key. Counterphase sends to its API over your network, for example Tailscale. Nothing listens on this Mac."))
        }
        out.append(AddChoiceTile(choice: .assistant, symbol: "envelope.badge", title: "An assistant that emails you",
                                 detail: "ChatGPT dots, Claude Duet, Meta Muse or another",
                                 help: "For assistants that can't keep a key: Counterphase trusts the address it writes from, checked by your mail provider."))
        if services.dispatch != nil {
            out.append(AddChoiceTile(choice: .another, symbol: "point.3.connected.trianglepath.dotted", title: "Another agent",
                                     detail: "Hermes or a custom agent (address & key)",
                                     help: "Any agent with an API like Hermes's: its address and key."))
        }
        if agentSources.dropFolder == nil {
            out.append(AddChoiceTile(choice: .folder, symbol: "tray.and.arrow.down", title: "A folder",
                                     detail: "Local script or CLI writing status files",
                                     help: "Choose the folder your agent appends status lines to. Counterphase only reads it."))
        }
        return out
    }

    public func chooseAdd(_ choice: AgentsSettingsState.AddChoice) {
        agentsState.choice = choice
        agentsState.addProblem = nil
    }

    /// The one coloured button of the step: Add saves an agent on this Mac or an assistant that emails; Connect saves
    /// and checks an address and key; Choose folder… asks for the folder; Next goes to the details. Nil on the finish
    /// step, which has its own buttons (`agentFinish`).
    public var addButton: (title: String, enabled: Bool)? {
        switch agentsState.adding {
        case .choose?:
            switch agentsState.choice {
            case nil: ("Next", false)
            case .known?: ("Add", true)
            case .folder?: ("Choose folder…", true)
            case .hermes?, .assistant?, .another?: ("Next", true)
            }
        case .assistant?: ("Add", true)
        case .remote?: ("Connect", true)
        case .finish?, nil: nil
        }
    }

    /// The step's main button.
    public func confirmAdd() {
        agentsState.addProblem = nil
        switch agentsState.adding {
        case .choose?:
            switch agentsState.choice {
            case .known(let agent)?: addKnownAgent(agent)
            case .hermes?: addRemoteHermes()
            case .assistant?: startAddingAssistant()
            case .another?: addAnotherAgent()
            case .folder?: addOtherForActivity()
            case nil: break
            }
        case .assistant?: addEmailingAssistant()
        case .remote?: connectAgent()
        case .finish?, nil: break
        }
    }

    /// Back, on a details step: to "Which agent?", with the choice kept.
    public var canGoBackAdding: Bool { agentsState.adding == .assistant || agentsState.adding == .remote }

    public func backAddingAgent() {
        guard canGoBackAdding else { return }
        services.dispatch?.cancelEdit()
        agentsState.addProblem = nil
        agentsState.adding = .choose
    }

    /// "Hermes on another computer": the address and key, named Hermes.
    public func addRemoteHermes() {
        guard let dispatch = services.dispatch else { addProblem("Sending requests is not available in this build."); return }
        dispatch.cancelEdit()
        dispatch.form.name = KnownAgent.hermes.title
        agentsState.choice = .hermes
        agentsState.adding = .remote
    }

    /// "Another agent": its name, address and key.
    public func addAnotherAgent() {
        guard let dispatch = services.dispatch else { addProblem("Sending requests is not available in this build."); return }
        dispatch.cancelEdit()
        dispatch.form.name = ""
        agentsState.choice = .another
        agentsState.adding = .remote
    }

    /// Add on an agent found on this Mac: it joins the list with no folder or key, and the finish step says so. Coding
    /// agents can take hand-overs at once.
    public func addKnownAgent(_ agent: KnownAgent) {
        guard saveRoster({ $0.add(agent) }) else { return }
        finishAdding(agent.key)
        services.agentsChanged()
    }

    /// "Another agent" with no address: it saves its updates as files, so it is given a key (shown once) instead.
    public func addOtherForUpdates() {
        let name = (services.dispatch?.form.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { addProblem("Give the agent a name first."); return }
        personal.newName = name
        addPersonalAgent()
        cancelAddingAgent()
        services.agentsChanged()
    }

    /// "A folder": the drop folder an agent appends status lines to.
    public func addOtherForActivity() {
        let start = DefaultFolders.realHome()
        guard let url = services.chooseAgentFolder("Choose the folder your agent appends status lines to. Counterphase only reads it.", start) else { return }
        grantDropFolder(.grant(url))
        if agentsState.adding != nil { finishAdding(AgentConnections.dropFolderKey) }
        services.agentsChanged()
    }

    // MARK: Connect (requests)

    /// A row's Connect: the address and key form under it.
    public func openConnect(_ row: AgentConnection) {
        guard let dispatch = services.dispatch else { notice = "Sending requests is not available in this build."; return }
        dispatch.cancelEdit()
        if let c = row.dispatch.first { dispatch.edit(c.id) } else { dispatch.form.name = row.name }
        agentsState.connecting = row.key
        agentsState.adding = nil
    }

    public func closeConnect() {
        agentsState.connecting = nil
        services.dispatch?.cancelEdit()
    }

    /// Connect: saves, checks and reports in plain words. The form stays open when the address or key is refused.
    /// From "Add an agent…" it moves to the finish step, which shows the check as it comes in.
    public func connectAgent() {
        guard let dispatch = services.dispatch else { return }
        let name = dispatch.form.name.trimmingCharacters(in: .whitespacesAndNewlines)
        dispatch.connect()
        guard dispatch.form.problem == nil else { return }
        if KnownAgent(key: AgentConnections.key(name)) == .hermes { _ = saveRoster { $0.add(.hermes) } }
        agentsState.connecting = nil
        if agentsState.adding != nil {
            let saved = dispatch.lastConnected
            finishAdding(agentRows.first { r in r.dispatch.contains { $0.id == saved } }?.key ?? AgentConnections.key(name))
        }
        services.agentsChanged()
    }

    /// Check: the saved connection asked again.
    public func checkAgent(_ row: AgentConnection) {
        guard let c = row.dispatch.first else { return }
        services.dispatch?.test(c.id)
    }

    /// The words under a row's requests line: Connect's result, else the last check.
    public func requestsReport(_ row: AgentConnection) -> (text: String, ok: Bool)? {
        guard let dispatch = services.dispatch, let c = row.dispatch.first else { return nil }
        if dispatch.testing.contains(c.id) { return ("Checking…", true) }
        if let problem = dispatch.testProblems[c.id] { return (problem, false) }
        if c.lastTest?.capabilities.runs == true { return (ConnectReport.ready, true) }
        return nil
    }

    // MARK: Set up (updates)

    /// An agent that can push: the setup request opens under its row. Others are paired with a key. An agent on another
    /// computer sends updates by email instead: never a Mac command.
    public func setUpUpdatesOrPush(_ row: AgentConnection) {
        if row.remote { setUpEmail(row); return }
        guard let id = row.pushID, let push = services.push else { setUpUpdates(row); return }
        push.setUpAgain(id)
        agentsState.settingUpPush = row.key
    }

    /// The one line the owner gives the agent. Never for an agent on another computer: the path is this Mac's.
    public func setupRequest(_ row: AgentConnection) -> String? {
        guard !row.remote, let id = row.pushID, let home = services.push?.engine?.home else { return nil }
        return PushAgentsModel.setupRequest(agentID: id, home: home)
    }

    public func copySetupRequest(_ row: AgentConnection) {
        guard let line = setupRequest(row) else { return }
        copyToPasteboard(line, notice: "Copied. Give it to \(row.name); Counterphase asks you to allow it once it runs.")
        agentsState.notes[row.key] = "Copied. Give it to \(row.name); Counterphase asks you to allow it once it runs."
    }

    /// "Set up for me": the owner grants the agent's folder, Counterphase writes the hooks or skill there itself.
    public func setUpPushForMe(_ row: AgentConnection) {
        guard let known = row.known, let push = services.push else { return }
        let start = DefaultFolders.realHome().appending(path: known.homeFolder.split(separator: "/").first.map(String.init) ?? known.homeFolder,
                                                         directoryHint: .isDirectory)
        guard let url = services.chooseAgentSetupFolder("Choose \(known.title)'s folder (~/\(start.lastPathComponent)). Counterphase adds its hooks there and changes nothing else.", start) else { return }
        say(row, push.setUpForMe(known, folder: url))
        agentsState.settingUpPush = nil
    }

    /// Pairs the agent under the row's name and shows its key once.
    public func setUpUpdates(_ row: AgentConnection) {
        personal.newName = row.name
        addPersonalAgent()
        services.agentsChanged()
    }

    // MARK: Updates by email (agents on another computer)

    /// The owner's addresses updates can go to: one per connected account with an address, plus-addressed where the
    /// provider delivers that to the same inbox.
    public var updateAddresses: [(account: String, address: String)] {
        accounts.compactMap { a in
            let user = a.username.trimmingCharacters(in: .whitespaces)
            guard user.contains("@") else { return nil }
            return (a.id, AgentMailSetup.address(user, plusAddressing: AgentMailSetup.plusAddressing(a.provider)))
        }
    }

    /// The chosen address, else the first.
    public var updateAddress: (account: String, address: String)? {
        let all = updateAddresses
        return all.first { $0.account == agentsState.emailAccount } ?? all.first
    }

    /// The id its envelopes carry: the known agent's ("hermes"), the one it was paired with, or its name as a slug.
    public func emailAgentID(_ row: AgentConnection) -> String {
        if let id = row.pushID ?? row.mail?.agent { return id }
        let slug = PersonalAgent.slug(row.name)
        return AgentEnvelopeCheck.isAgentID(slug) ? slug : "agent"
    }

    /// "Set up" on an agent on another computer: where its updates go, then Set up for me or Copy request.
    public func setUpEmail(_ row: AgentConnection) {
        agentsState.settingUpPush = nil
        agentsState.settingUpEmail = row.key
        if updateAddress == nil { agentsState.notes[row.key] = "Add a mail account first: \(row.name) emails its updates to you." }
    }

    /// Set up for me sends the instructions through the agent's Runs API.
    public func canSendEmailSetup(_ row: AgentConnection) -> Bool { !row.dispatch.isEmpty && services.dispatch != nil }

    /// The owner's connected account addresses: an agent should not send from one of them.
    public var mainAddresses: Set<String> {
        Set(accounts.map { $0.username.trimmingCharacters(in: .whitespaces).lowercased() }.filter { $0.contains("@") })
    }

    /// Agent id → addresses of the accounts shared with it (Folders & use): sending from those is expected.
    var linkedAgentAddresses: [String: Set<String>] {
        var out: [String: Set<String>] = [:]
        for a in accounts where a.usage != .me {
            let address = a.username.trimmingCharacters(in: .whitespaces).lowercased()
            for agent in a.agents { out[agent.id, default: []].insert(address) }
        }
        return out
    }

    /// The sending address typed in the set-up, if it looks like one.
    var emailFromAddress: String? {
        let a = MailAssistants.address(agentsState.emailFrom)
        return a.contains("@") && !a.contains(" ") ? a : nil
    }

    func isHermes(_ row: AgentConnection) -> Bool { row.known == .hermes || row.dispatch.first?.kind == .hermes }

    /// Set up for me: the instructions through the authenticated Runs API (Send to agent's outbox, idempotent). Nothing
    /// secret goes: the agent makes its own key pair and its run's reply carries the public key, which is pinned here.
    public func sendEmailSetup(_ row: AgentConnection) {
        guard agentsState.sendingEmailSetup == nil else { return }
        guard let c = row.dispatch.first, let dispatch = services.dispatch else {
            say(row, "Connect \(row.name) to send requests first, or copy the request.")
            return
        }
        guard let push = services.push, let to = updateAddress else {
            say(row, "Add a mail account first: \(row.name) emails its updates to you.")
            return
        }
        let id = emailAgentID(row), name = row.name, from = emailFromAddress
        guard push.pairEmail(agent: id, name: name, address: to.address, account: to.account, via: .runsAPI, from: from) else {
            say(row, push.notice ?? "Couldn't set up \(name).")
            return
        }
        let request = AgentMailSetup.request(name: name, address: to.address, hermes: isHermes(row), from: from,
                                             correspondence: correspondence(agentID: id, account: to.account))
        agentsState.sendingEmailSetup = row.key
        agentsState.notes[row.key] = nil
        Task { [weak self] in
            let (outcome, send) = await dispatch.sendSetup(to: c.id, prompt: request)
            guard let self else { return }
            switch outcome.kind {
            case .sent, .waiting:
                if let send { push.noteSetupSend(id, send: send) }
                agentsState.sendingEmailSetup = nil
                agentsState.settingUpEmail = nil
                say(row, outcome.kind == .sent
                    ? "Sent to \(name). Counterphase reads its public key from its reply."
                    : "\(name) didn't answer yet; Counterphase keeps trying for 15 minutes. Check reads its key once it replies.")
                services.agentsChanged()
                if outcome.kind == .sent, let send { await readKey(row, agent: id, send: send, tries: 24) }
            default:
                agentsState.sendingEmailSetup = nil
                push.cancelEmail(id)
                say(row, outcome.message)
                services.agentsChanged()
            }
        }
    }

    /// Reads the agent's public key from its run's reply: one status check every five seconds, at most `tries`, with
    /// the working dots on its row. The key is pinned only when its fingerprint agrees.
    func readKey(_ row: AgentConnection, agent: String, send: String, tries: Int) async {
        guard let dispatch = services.dispatch, let push = services.push else { return }
        agentsState.readingKey = row.key
        defer { agentsState.readingKey = nil }
        for attempt in 0..<max(1, tries) {
            if attempt > 0 { try? await Task.sleep(for: .seconds(5)) }
            guard let reply = await dispatch.setupReply(send) else { continue }
            switch push.pinKey(agent, from: reply) {
            case .success(let fp):
                say(row, "\(row.name)'s key is pinned (fingerprint \(fp)). Its first update completes the set-up.")
            case .failure(let e):
                say(row, "\(row.name) replied without a usable key (\(e.reason)). Copy the request, or paste its key.")
                agentsState.settingUpEmail = row.key
            }
            services.agentsChanged()
            return
        }
        say(row, "\(row.name) is still working on it. Check reads its key once it replies.")
    }

    /// Save (by hand): Counterphase now expects this agent's signed emails. Nothing is copied or sent; the paste field
    /// for its public key stays open, with Copy request beside it.
    @discardableResult
    public func saveEmailSetup(_ row: AgentConnection) -> Bool {
        guard let push = services.push, let to = updateAddress else {
            agentsState.notes[row.key] = "Add a mail account first: \(row.name) emails its updates to you."
            return false
        }
        let id = emailAgentID(row), from = emailFromAddress
        guard push.pairEmail(agent: id, name: row.name, address: to.address, account: to.account, via: .copied, from: from) else {
            agentsState.notes[row.key] = push.notice ?? "Couldn't set up \(row.name)."
            return false
        }
        agentsState.pastedKey = ""
        agentsState.settingUpEmail = row.key
        agentsState.notes[row.key] = nil
        notice = "\(row.name) is saved. Copy the request, give it to \(row.name), then paste the key it replies with."
        services.agentsChanged()
        return true
    }

    /// The instructions a saved agent is given: the signed request, or the short one for an assistant known by its
    /// address. Nil until it is saved.
    public func emailRequest(_ row: AgentConnection) -> String? {
        guard var p = services.push?.emailPairing(rowKey: row.key) else { return nil }
        if p.address.isEmpty { p.address = updateAddress?.address ?? "" }
        let isDots = (agentsState.adding == .finish(row.key) && agentsState.assistantKind == .chatgptDots)
            || row.name.lowercased().contains("chatgpt")
        let ownAddresses = Set(accounts.filter { $0.usage == .me }.map { $0.username.trimmingCharacters(in: .whitespaces).lowercased() })
        let canReadMail = !(isDots || (p.trust == .sender && p.senders.allSatisfy { ownAddresses.contains($0.lowercased()) }))
        return AgentSetupMail.text(for: p, accounts: accounts, hermes: isHermes(row), from: emailFromAddress, canReadMail: canReadMail)
    }

    /// The agent's plus-address for mail it sends for the owner (7 December 2026): on an account it is listed on
    /// (Settings → Accounts → Folders & use), else on the account its updates go to.
    func correspondence(agentID: String, account: String?) -> (agentID: String, plusAddress: String)? {
        AgentSetupMail.correspondence(agentID: agentID, account: account, accounts: accounts)
    }

    /// Copy request: the saved agent's instructions on the clipboard, and nothing else. It never saves: Save, Add and
    /// Set up for me do that. Nothing secret in them; a signed agent replies with its public key.
    public func copyEmailSetup(_ row: AgentConnection) {
        guard let p = services.push?.emailPairing(rowKey: row.key), let request = emailRequest(row) else {
            agentsState.notes[row.key] = "Save \(row.name) first, then copy the request."
            return
        }
        let said = p.trust == .sender
            ? "Copied. Paste it into \(row.name); there is no key in it."
            : "Copied. Give it to \(row.name), then paste the key it replies with. There is no secret in it."
        copyToPasteboard(request, notice: said)
        if agentsState.adding == .finish(row.key) { agentsState.finishNote = said }
    }

    /// Pins the public key the owner pasted from the agent's reply.
    public func pinPastedKey(_ row: AgentConnection) {
        guard let push = services.push, let m = row.mail else { return }
        switch push.pinKey(m.agent, from: agentsState.pastedKey) {
        case .success(let fp):
            agentsState.pastedKey = ""
            agentsState.settingUpEmail = nil
            agentsState.notes[row.key] = "\(row.name)'s key is pinned (fingerprint \(fp)). Its first update completes the set-up."
            services.agentsChanged()
        case .failure(let e):
            agentsState.notes[row.key] = "That isn't \(row.name)'s key: \(e.reason). Paste the line starting \(AgentMailSetup.keyLine)"
        }
    }

    // MARK: Assistants that cannot keep a key (ChatGPT dots, Claude Duet…)

    /// "An assistant that emails you": its kind, name and the address it writes from (the owner's own first, since a
    /// dot sends from the owner's connected Gmail).
    public func startAddingAssistant() {
        agentsState.adding = .assistant
        agentsState.choice = .assistant
        agentsState.addProblem = nil
        agentsState.assistantKind = .chatgptDots
        agentsState.assistantName = MailAssistantKind.chatgptDots.defaultName
        agentsState.assistantSender = accounts.first(where: { $0.username.contains("@") })?.username.lowercased() ?? ""
    }

    public func chooseAssistantKind(_ kind: MailAssistantKind) {
        let wasDefault = MailAssistantKind.allCases.contains { $0.defaultName == agentsState.assistantName } || agentsState.assistantName.isEmpty
        agentsState.assistantKind = kind
        if wasDefault { agentsState.assistantName = kind.defaultName }
    }

    /// Add (no key): the assistant is trusted by the address it writes from, which the owner confirms here. This saves
    /// it and moves to the finish step; nothing is copied until Copy request. Its first email asks "Allow … to send
    /// you updates?".
    public func addEmailingAssistant() {
        let name = agentsState.assistantName.trimmingCharacters(in: .whitespacesAndNewlines)
        let sender = MailAssistants.address(agentsState.assistantSender)
        guard !name.isEmpty else { addProblem("Give the assistant a name first."); return }
        guard sender.contains("@"), !sender.contains(" ") else { addProblem("Enter the address it writes from."); return }
        guard let push = services.push, let to = updateAddress else { addProblem("Add a mail account first: the assistant emails its updates to you."); return }
        let slug = PersonalAgent.slug(name)
        let id = AgentEnvelopeCheck.isAgentID(slug) ? slug : "assistant"
        guard push.pairSender(agent: id, name: name, address: to.address, account: to.account, sender: sender) else {
            addProblem(push.notice ?? "Couldn't set up \(name).")
            return
        }
        let key = agentRows.first { $0.mail?.agent == id }?.key ?? AgentConnections.key(name)
        finishAdding(key)
        // An assistant that reads its mail gets its instructions by email at once; a ChatGPT dot (it writes from your
        // own account and reads no mail) keeps Copy request.
        if agentsState.assistantKind != .chatgptDots, let row = agentRows.first(where: { $0.key == key }) { mailEmailSetup(row) }
        services.agentsChanged()
    }

    /// Updates the address a sender-trusted assistant (like ChatGPT dots) writes from — any email address is allowed,
    /// even one not connected as a main mail account.
    public func updateAssistantSender(_ row: AgentConnection, sender raw: String) {
        guard let m = row.mail, m.trust == .sender else { return }
        let sender = MailAssistants.address(raw)
        guard sender.contains("@"), !sender.contains(" ") else {
            agentsState.notes[row.key] = "Enter a valid email address."
            return
        }
        guard let push = services.push, let to = updateAddress else { return }
        guard push.pairSender(agent: m.agent, name: row.name, address: to.address, account: to.account, sender: sender) else {
            agentsState.notes[row.key] = push.notice ?? "Couldn't update \(row.name)."
            return
        }
        agentsState.notes[row.key] = "Now watching updates from \(sender)."
        services.agentsChanged()
    }

    /// Copy request again for an assistant trusted by its address.
    public func copySenderSetup(_ row: AgentConnection) { copyEmailSetup(row) }

    /// Check: what Counterphase expects, and what last arrived. A pairing still waiting reopens its set-up.
    public func checkEmail(_ row: AgentConnection) {
        guard let m = row.mail else { setUpEmail(row); return }
        // A signed agent still waiting for its key: read its reply again, else reopen the paste field.
        if m.trust == .signed, m.fingerprint == nil {
            if let send = m.setupSend, agentsState.readingKey == nil {
                agentsState.notes[row.key] = nil
                Task { [weak self] in await self?.readKey(row, agent: m.agent, send: send, tries: 1) }
            } else {
                agentsState.settingUpEmail = row.key
                agentsState.notes[row.key] = "Paste the line \(row.name) replied with, starting \(AgentMailSetup.keyLine)"
            }
            return
        }
        let now = services.now()
        var line = m.trust == .sender
            ? "Counterphase expects emails from \(m.senders.joined(separator: ", ")) to \(m.address) with subjects starting [Counterphase] and a status line."
            : "Counterphase expects emails to \(m.address) with subjects starting [Counterphase] and a signed block."
        if let last = m.last {
            line += " Last update \(AgentConnection.ago(last, now: now))."
        } else {
            line += " Asked \(AgentConnection.ago(m.requested, now: now)); nothing has arrived yet. Set it up again if it never comes."
            agentsState.settingUpEmail = row.key
        }
        if let note = m.note { line += " " + note }
        agentsState.notes[row.key] = line
    }

    // MARK: Show activity…

    /// The folder panel at the agent's hidden folder, then one read to say whether activity works.
    public func showActivity(_ row: AgentConnection) {
        guard let agent = row.known, let watched = agent.watched else { return }
        let start = DefaultFolders.realHome().appending(path: agent.homeFolder, directoryHint: .isDirectory)
        guard let url = services.chooseAgentFolder("Choose \(agent.title)'s folder to see when it's working or waiting.", start) else { return }
        let path = GrantedPath.grant(url)
        saveSources({ $0[watched] = path }, notice: "\(agent.title)'s activity is read from \(path.name), read-only.")
        services.agentsChanged()
        Task { await checkActivity(agent, path) }
    }

    /// One read of the granted folder: the note under the row says what came of it.
    func checkActivity(_ agent: KnownAgent, _ path: GrantedPath) async {
        guard let watched = agent.watched else { return }
        var only = AgentSourceSettings()
        only[watched] = path
        let source: AgentStatus.Source = switch watched {
        case .claudeCode: .claude
        case .codex: .codex
        case .t3Code: .t3
        case .dropFolder: .drop
        }
        let now = services.now()
        let snap = await Task.detached { AgentSnapshot.read(only, now: now, calendar: .current) }.value
        agentsState.notes[agent.key] = Self.activityNote(agent, snapshot: snap, source: source)
    }

    nonisolated static func activityNote(_ agent: KnownAgent, snapshot: AgentSnapshot, source: AgentStatus.Source) -> String {
        if snapshot.failed.contains(source) {
            return "Counterphase couldn't read that folder. Choose \(agent.title)'s folder (~/\(agent.homeFolder))."
        }
        let n = snapshot.items.filter { $0.source == source }.count
        if n == 0 { return "Activity is available. Your next session will appear here." }
        return "Activity is on: \(n) session\(n == 1 ? "" : "s") found."
    }

    public func hideActivity(_ row: AgentConnection) {
        guard let watched = row.known?.watched else { return }
        saveSources({ $0[watched] = nil }, notice: "\(row.name)'s activity is no longer read.")
        if watched == .t3Code { forgetT3ReplyKey() }
        agentsState.notes[row.key] = nil
        services.agentsChanged()
    }

    // MARK: Same agent, Disconnect

    /// "These are the same agent": the second row's records join the first.
    public func mergeAgents(keep: AgentConnection, merge: AgentConnection) {
        _ = saveRoster { r in
            for c in merge.dispatch { r.aliases["dispatch:\(c.id)"] = keep.key }
            for p in merge.personal { r.aliases["personal:\(p.id)"] = keep.key }
        }
        notice = "\(merge.name) is now shown as \(keep.name)."
    }

    /// Disconnect: everything under the row. Keys leave the Keychain; paired agents are revoked, so their posts stop.
    public func disconnectAgent(_ row: AgentConnection) {
        agentsState.confirmingDisconnect = nil
        if row.isDropFolder {
            removeDropFolder()
        } else {
            for c in row.dispatch { services.dispatch?.removeConnection(c.id) }
            if row.pushing || row.mail != nil {
                for id in Set([row.pushID, row.mail?.agent].compactMap { $0 } + row.personal.map(\.id)) { services.push?.disconnect(id) }
            }
            for p in row.activePersonal { revokePersonalAgent(p.id) }
            if let watched = row.known?.watched, agentSources[watched] != nil { saveSources({ $0[watched] = nil }, notice: "") }
            if row.known == .t3Code { forgetT3ReplyKey() }
            if let known = row.known { _ = saveRoster { $0.remove(known) } }
            _ = saveRoster { r in r.aliases = r.aliases.filter { $0.value != row.key } }
        }
        agentsState.notes[row.key] = nil
        if agentsState.editing == row.key { agentsState.editing = nil }
        notice = "\(row.name) is disconnected."
        services.agentsChanged()
    }
}

// MARK: - T3 Code → Allow replies

extension SettingsModel {
    /// Allow replies switched on: the paste field opens. Off: the key is deleted from the Keychain at once.
    public func setT3Replies(_ on: Bool) {
        if on {
            agentsState.t3Replies.pasting = true
            agentsState.t3Replies.line = nil
        } else {
            forgetT3ReplyKey()
            agentsState.t3Replies.line = "Replies are off. Questions still show in full, with Open."
        }
    }

    /// Copies the command that issues a key (T3 Code's own command line, run in Terminal).
    public func copyT3ReplyCommand() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(T3ReplyKey.issueCommand, forType: .string)
        agentsState.t3Replies.line = "Copied. Run it in Terminal, then paste the key here."
    }

    /// Checks the pasted key with T3 Code (no message is sent), then keeps it in the Keychain. The key is never shown
    /// again or written anywhere else.
    public func saveT3ReplyKey() async {
        guard let key = T3ReplyKey.clean(agentsState.t3Replies.draft) else {
            agentsState.t3Replies.line = "That doesn't look like a key. Paste the line the command printed."
            return
        }
        agentsState.t3Replies.checking = true
        let outcome: T3ReplyOutcome = if let check = services.checkT3ReplyKey, let grant = agentSources.t3 {
            await check(grant, key)
        } else { .accepted }
        agentsState.t3Replies.checking = false
        switch outcome {
        case .accepted, .notRunning:
            do { try services.secrets.set(key, for: T3ReplyKey.account) } catch {
                agentsState.t3Replies.line = "Couldn't save the key in the Keychain."
                return
            }
            agentsState.t3Replies = T3RepliesState(on: true, line: outcome == .notRunning
                ? "Replies are on. T3 Code isn't running, so the key is checked at your first Send."
                : "Replies are on. Send answers T3 Code's questions; nothing goes without Send.")
            services.agentsChanged()
        case .unauthorised:
            agentsState.t3Replies.line = "T3 Code didn't accept that key. Run the command again and paste the new key."
        case .gone, .unclear, .refused:
            agentsState.t3Replies.line = "T3 Code didn't answer. Try again in a moment."
        }
    }

    public func cancelT3ReplyKey() {
        agentsState.t3Replies.pasting = false
        agentsState.t3Replies.draft = ""
    }

    /// Deletes the key. Used by Allow replies off, Stop reading T3 Code and Disconnect.
    func forgetT3ReplyKey() {
        try? services.secrets.delete(T3ReplyKey.account)
        agentsState.t3Replies = T3RepliesState()
        services.agentsChanged()
    }
}
