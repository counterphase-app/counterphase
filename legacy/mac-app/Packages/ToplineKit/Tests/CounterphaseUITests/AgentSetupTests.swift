// Agent setup, slices 1 and 2 (docs/proposals/2026-12-03-agent-setup.md): one row per agent, Connect's words for what
// actually happened, hand-over with no folder grant, the Agents tab and other empty surfaces hidden until something is
// connected, and existing connections loading as they are. Synthetic data and fakes only.

import CounterphaseCore
import CounterphaseModels
import CounterphaseDispatch
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

/// A fake Hermes: /health answers; /v1/capabilities needs the right key; hosts under "down-" fail to connect.
final class ConnectStubHermes: URLProtocol, @unchecked Sendable {
    static let goodKey = "synthetic-good-key"

    static func configuration() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [ConnectStubHermes.self]
        return c
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let host = url.host() ?? ""
        if host.hasPrefix("down-") || host == "127.0.0.1" {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        var status = 200
        var body = #"{"status":"ok"}"#
        if url.path().hasSuffix("/v1/capabilities") {
            if request.value(forHTTPHeaderField: "Authorization") != "Bearer \(Self.goodKey)" {
                status = 401
                body = #"{"error":"unauthorized"}"#
            } else {
                body = host.hasPrefix("noruns-") ? #"{"features":{}}"# : #"{"version":"0.9","features":{"run_submission":true,"run_status":true}}"#
            }
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
@Suite struct AgentSetupTests {
    let now = Date(timeIntervalSince1970: 1_780_000_000)

    func sendModel(_ store: CounterphaseStore, secrets: MemorySecrets = MemorySecrets()) -> AgentSendModel {
        let make: DispatchEngine.ConnectorFactory = { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: ConnectStubHermes.configuration()),
                                token: { try secrets.get(c.keyAccount) })
        }
        return AgentSendModel(store: store, engine: DispatchEngine(store: store, make: make), secrets: secrets, make: make)
    }

    func settings(_ h: SettingsHarness, dispatch: AgentSendModel? = nil, detection: AgentDetection? = nil,
                  folder: URL? = nil) -> SettingsModel {
        var s = h.services
        s.dispatch = dispatch
        s.agentDetection = detection
        s.chooseAgentFolder = { _, _ in folder }
        return SettingsModel(services: s)
    }

    func waitForChecks(_ m: AgentSendModel) async {
        for _ in 0..<300 where !m.testing.isEmpty { try? await Task.sleep(for: .milliseconds(10)) }
    }

    // MARK: One row per agent

    @Test func recordsOfOneAgentMergeIntoOneRow() {
        let hermes = DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!, created: now)
        let paired = PersonalAgent(id: "hermes", name: "hermes", created: now)
        let rows = AgentConnections.rows(roster: AgentRoster(added: [.claudeCode]), dispatch: [hermes], personal: [paired],
                                         sources: AgentSourceSettings(codex: GrantedPath(path: "/Users/example/.codex")),
                                         installed: { $0 == .claudeCode })
        #expect(rows.map(\.name) == ["Claude Code", "Codex", "Hermes"], "known agents in their order, one row each")
        let h = rows[2]
        #expect(h.known == .hermes && h.dispatch.map(\.id) == ["hermes"] && h.personal.map(\.id) == ["hermes"])
        #expect(h.capabilities.map(\.title) == ["You can send requests", "It sends you updates"])
        let claude = rows[0]
        #expect(claude.added && claude.installed && claude.capabilities.map(\.kind) == [.requests, .updates, .activity])
        #expect(claude.capabilities.first?.detail == "Hand to agent (⇧A) opens Claude Code")
        #expect(claude.capabilities.last?.action == "Show activity…", "activity is offered, never asked for up front")
        #expect(rows[1].activity?.path == "/Users/example/.codex" && rows[1].capabilities.last?.action == nil)
        #expect(!rows[1].installed && rows[1].capabilities.first?.state == .problem)
    }

    @Test func sameAgentIsOfferedOnlyWhenTheNamesAreAmbiguous() {
        let hermes = DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!, created: now)
        let vm = PersonalAgent(id: "hermes-vm", name: "Hermes VM", created: now)
        let helper = PersonalAgent(id: "helper", name: "Helper", created: now)
        var roster = AgentRoster()
        var rows = AgentConnections.rows(roster: roster, dispatch: [hermes], personal: [vm, helper], sources: AgentSourceSettings(),
                                         installed: { _ in false })
        #expect(rows.map(\.name) == ["Hermes", "Helper", "Hermes VM"])
        let pairs = AgentConnections.ambiguous(rows)
        #expect(pairs.count == 1 && pairs[0].keep.name == "Hermes" && pairs[0].merge.name == "Hermes VM")
        roster.aliases["personal:hermes-vm"] = pairs[0].keep.key
        rows = AgentConnections.rows(roster: roster, dispatch: [hermes], personal: [vm, helper], sources: AgentSourceSettings(),
                                     installed: { _ in false })
        #expect(rows.map(\.name) == ["Hermes", "Helper"] && rows[0].personal.map(\.id) == ["hermes-vm"])
        #expect(AgentConnections.ambiguous(rows).isEmpty)
    }

    @Test func friendlyKindNames() {
        #expect(AgentPostKind.allCases.map(\.title) == ["Digests", "Alerts", "Results", "Questions", "Notes"])
    }

    @Test func theSetupLineCarriesNoMacOnlyPaths() throws {
        let h = try SettingsHarness()
        let m = settings(h)
        m.choosePostsFolder(GrantedPath(path: "/Users/example/Sync/posts"))
        m.personal.newName = "Hermes"
        m.addPersonalAgent()
        let r = try #require(m.personal.revealed)
        let line = m.envLine(r)
        #expect(line.hasPrefix("export COUNTERPHASE_AGENT=hermes COUNTERPHASE_AGENT_KEY="))
        #expect(line.contains(#"COUNTERPHASE_POSTS="<posts folder>""#) && line.contains(#"COUNTERPHASE_OUT="<receipts folder>""#))
        #expect(!line.contains("/Users/"), "a remote agent never gets this Mac's paths")
        #expect(m.envNote.hasPrefix("Use the paths as your agent sees them.") && m.envNote.contains("/Users/example/Sync/posts"))
    }

    // MARK: Connect

    @Test func connectReportsWhatWasObserved() {
        let tailnet = URL(string: "https://hermes.example.ts.net")!
        let local = URL(string: "http://127.0.0.1:8642")!
        let web = URL(string: "https://agents.example.test")!
        func m(_ e: ConnectorError, _ u: URL = tailnet) -> String? { ConnectReport.message(e, health: nil, name: "Hermes", address: u) }
        #expect(m(.unauthorized) == "Hermes needs a different key")
        #expect(m(.transport(code: URLError.cannotConnectToHost.rawValue, maybeDelivered: false)) == "Can't reach this address. Check your Tailscale connection.")
        #expect(m(.transport(code: URLError.timedOut.rawValue, maybeDelivered: false), URL(string: "https://100.101.102.103")!)
                == "Can't reach this address. Check your Tailscale connection.", "a Tailscale address by number too")
        #expect(m(.transport(code: URLError.cannotConnectToHost.rawValue, maybeDelivered: false), local) == "Nothing answered on this Mac. Check that Hermes is running.")
        #expect(m(.transport(code: URLError.cannotFindHost.rawValue, maybeDelivered: false), web) == "Can't find this address. Check it for typos.")
        #expect(m(.transport(code: URLError.notConnectedToInternet.rawValue, maybeDelivered: false)) == "This Mac is offline. Connect to the internet and try again.")
        #expect(m(.transport(code: URLError.serverCertificateUntrusted.rawValue, maybeDelivered: false))?.contains("certificate") == true)
        #expect(m(.notFound)?.contains("Check the address and port") == true)
        let ready = ConnectorHealth(ok: true, capabilities: ConnectorCapabilities(runs: true), checked: now)
        let noRuns = ConnectorHealth(ok: true, capabilities: ConnectorCapabilities(), checked: now)
        #expect(ConnectReport.message(nil, health: ready, name: "Hermes", address: tailnet) == nil)
        #expect(ConnectReport.message(nil, health: noRuns, name: "Hermes", address: tailnet) == "Hermes answered, but doesn't take requests at this address.")
    }

    @Test func connectSavesChecksAndSaysSoInPlainWords() async throws {
        let h = try SettingsHarness()
        let dispatch = sendModel(h.store)
        let m = settings(h, dispatch: dispatch)
        m.startAddingAgent()
        m.addRemoteHermes()
        #expect(m.agentsState.adding == .remote && dispatch.form.name == "Hermes")
        let host = "hermes-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        dispatch.form.url = "https://\(host)"
        dispatch.form.token = "synthetic-wrong-key"
        m.connectAgent()
        await waitForChecks(dispatch)
        let row = try #require(m.agentRows.first { $0.known == .hermes })
        #expect(m.requestsReport(row)?.text == "Hermes needs a different key" && m.requestsReport(row)?.ok == false)
        #expect(m.agentsState.adding == .finish(row.key) && m.agentsState.roster.added == [.hermes], "saved, and the finish step says so")
        m.finishAction(.done)
        #expect(m.agentsState.adding == nil)

        m.openConnect(row)
        dispatch.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await waitForChecks(dispatch)
        let ready = try #require(m.agentRows.first { $0.known == .hermes })
        #expect(m.requestsReport(ready)?.text == "Ready to send requests" && m.requestsReport(ready)?.ok == true)
        #expect(ready.dispatch.count == 1, "Connect again edits the same connection")

        let down = "down-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        m.startAddingAgent()
        m.addAnotherAgent()
        dispatch.form.name = "Helper"
        dispatch.form.url = "https://\(down)"
        dispatch.form.token = ConnectStubHermes.goodKey
        m.connectAgent()
        await waitForChecks(dispatch)
        let helper = try #require(m.agentRows.first { $0.name == "Helper" })
        #expect(m.requestsReport(helper)?.text == "Can't reach this address. Check your Tailscale connection.")

        dispatch.form = ConnectionForm()
        dispatch.form.name = "Other"
        dispatch.form.url = "ftp://agents.example.test"
        dispatch.form.token = "k"
        m.connectAgent()
        #expect(dispatch.form.problem != nil, "a refused address keeps the form open with the reason")
    }

    // MARK: Add an agent…, activity

    @Test func addAnAgentOffersDetectedOnesFirstAndConnectsWithNoFolder() throws {
        let h = try SettingsHarness()
        let detection = AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                       exists: { $0 == "/Users/example/.codex" }, hasApp: { $0.scheme == "claude-cli" })
        let m = settings(h, detection: detection)
        #expect(m.agentRows.isEmpty)
        m.startAddingAgent()
        #expect(m.offeredAgents == [.claudeCode, .codex])
        m.addKnownAgent(.codex)
        #expect(m.agentRows.map(\.name) == ["Codex"] && m.offeredAgents == [.claudeCode])
        #expect(m.agentSources.codex == nil, "no folder is granted to connect")
        #expect(m.agentsState.adding == .finish(KnownAgent.codex.key))
        #expect(m.agentFinish(try #require(m.finishingRow)).title == "Codex is added.", "its app is not on this Mac, so no hand-over is promised")
        #expect(AgentRoster.load(from: h.store).added == [.codex])
    }

    @Test func addAnAgentSaysSoWhenThisMacCouldNotBeChecked() throws {
        let h = try SettingsHarness()
        // The folders cannot be seen; Codex's app still answers its link.
        let detection = AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                       exists: { _ in false }, hasApp: { $0.absoluteString == "codex://new" }, canSee: { false })
        let m = settings(h, detection: detection)
        m.startAddingAgent()
        #expect(m.offeredAgents == [.codex], "found by its app")
        #expect(m.uncheckedAgents == [.claudeCode, .t3Code], "offered with \"couldn't check\"; Hermes keeps its own option")
        m.addKnownAgent(.claudeCode)
        #expect(m.agentRows.map(\.name) == ["Claude Code"] && m.uncheckedAgents == [.t3Code])
        #expect(m.agentRows.first?.remote == false)

        // With the folders in view, an agent that is not there is simply not offered.
        let seeing = settings(try SettingsHarness(), detection: AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                                                              exists: { _ in false }, hasApp: { _ in false }))
        seeing.startAddingAgent()
        #expect(seeing.offeredAgents.isEmpty && seeing.uncheckedAgents.isEmpty)
    }

    @Test func showActivityAsksAtTheAgentsHiddenFolderAndReportsAnEmptyRead() async throws {
        let h = try SettingsHarness()
        var asked: (String, URL)?
        var s = h.services
        s.chooseAgentFolder = { message, start in asked = (message, start); return URL(fileURLWithPath: "/Users/example/.codex") }
        let m = SettingsModel(services: s)
        m.addKnownAgent(.codex)
        let row = try #require(m.agentRows.first)
        m.showActivity(row)
        #expect(asked?.0 == "Choose Codex's folder to see when it's working or waiting.")
        #expect(asked?.1.path.hasSuffix("/.codex") == true && !(asked?.1.path.contains("Containers") ?? true), "the real home, not the sandbox's")
        #expect(m.agentSources.codex?.path == "/Users/example/.codex")
        let empty = AgentSnapshot(configured: true)
        #expect(SettingsModel.activityNote(.codex, snapshot: empty, source: .codex) == "Activity is available. Your next session will appear here.")
        var failed = AgentSnapshot(configured: true)
        failed.failed = [.codex]
        #expect(SettingsModel.activityNote(.codex, snapshot: failed, source: .codex).hasPrefix("Counterphase couldn't read that folder."))
        m.hideActivity(try #require(m.agentRows.first))
        #expect(m.agentSources.codex == nil && m.agentRows.map(\.name) == ["Codex"], "the agent stays; only activity stops")
    }

    @Test func disconnectRemovesEverythingUnderTheRow() async throws {
        let h = try SettingsHarness()
        let secrets = MemorySecrets()
        let dispatch = sendModel(h.store, secrets: secrets)
        dispatch.form.url = "https://hermes.example.ts.net"
        dispatch.form.token = "k"
        dispatch.saveConnection()
        let m = settings(h, dispatch: dispatch)
        m.personal.newName = "Hermes"
        m.addPersonalAgent()
        m.dismissRevealedKey()
        let row = try #require(m.agentRows.first)
        #expect(m.agentRows.count == 1 && !row.dispatch.isEmpty && !row.activePersonal.isEmpty)
        m.disconnectAgent(row)
        #expect(dispatch.connections.isEmpty && m.personal.agents.allSatisfy { !$0.active })
        #expect(secrets.all.isEmpty, "the keys leave the Keychain")
    }

    // MARK: Empty surfaces

    @Test func emptySurfacesStayHiddenUntilSomethingIsConnected() throws {
        #expect(!AgentConnections.anyConnected(roster: AgentRoster(), dispatch: [], personal: [], sources: AgentSourceSettings()))
        #expect(AgentConnections.anyConnected(roster: AgentRoster(added: [.codex]), dispatch: [], personal: [], sources: AgentSourceSettings()))
        let revoked = PersonalAgent(id: "old", name: "Old", created: now, revoked: now)
        #expect(!AgentConnections.anyConnected(roster: AgentRoster(), dispatch: [], personal: [revoked], sources: AgentSourceSettings()))

        let shell = ShellModel.fixtures()
        shell.agentsConnected = false
        #expect(!shell.tabs.contains(.agents) && shell.tabs.count == ShellTab.allCases.count - 1)
        shell.select(.agents)
        #expect(shell.tab == .brief, "no Agents tab to go to")
        shell.handle(.char("4"))
        #expect(shell.tab == .social, "the number keys follow the menu as shown: Feeds is fourth without Agents")
        shell.select(.brief)
        shell.agentsConnected = true
        shell.select(.agents)
        #expect(shell.tab == .agents)
        shell.agentsConnected = false
        #expect(shell.tab == .brief, "disconnecting the last agent leaves the tab")

        #expect(!BriefExtras().showsAgents, "no empty Your agents section in the Brief")

        let h = try SettingsHarness()
        let m = settings(h)
        #expect(m.agentRows.isEmpty && AgentsPane.emptyLine == "If you use an agent, you can bring its work here.")
        #expect(AgentsPane.subtitle.hasPrefix("Choose the agents you use and what they can share with Counterphase.") && AgentsPane.subtitle.contains("its own app"))
    }

    // MARK: Existing setups

    @Test func oldConnectionsGrantsAndKeysStillLoad() throws {
        let store = try CounterphaseStore.inMemory()
        let secrets = MemorySecrets()
        let c = DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!, created: now)
        try DispatchConnections.save([c], to: store)
        try secrets.set("synthetic-key", for: c.keyAccount)
        try store.savePersonalAgent(PersonalAgent(id: "hermes", name: "Hermes", created: now))
        try AgentSourceSettings(codex: GrantedPath(path: "/Users/example/.codex"), claude: GrantedPath(path: "/Users/example/.claude"),
                                dropFolder: GrantedPath(path: "/Users/example/Agents")).save(to: store)
        #expect(((try? store.setting(AgentRoster.key)) ?? nil) == nil, "an existing setup has no roster")

        let dispatch = sendModel(store, secrets: secrets)
        #expect(dispatch.connections.map(\.id) == ["hermes"])
        let h = try SettingsHarness(store: store, secrets: secrets)
        let m = settings(h, dispatch: dispatch)
        #expect(m.agentRows.map(\.name) == ["Claude Code", "Codex", "Hermes", "Drop folder"])
        #expect(m.agentRows[2].dispatch.count == 1 && m.agentRows[2].personal.count == 1)
        #expect(m.agentRows[0].activity?.path == "/Users/example/.claude" && m.agentRows[3].isDropFolder)
        #expect(AgentConnections.anyConnected(roster: AgentRoster.load(from: store), dispatch: dispatch.connections,
                                              personal: (try? store.personalAgents()) ?? [], sources: AgentSourceSettings.load(from: store)))
        #expect(secrets.all[c.keyAccount] == "synthetic-key", "the key is untouched")
    }

    // MARK: Hand-over first

    @Test func onlyInstalledAgentsAreOfferedThenTheFolderAndClipboard() {
        #expect(HandoverAvailability.sheetTargets(installed: [.codex, .t3Code]) == [.codex, .t3Code, .other, .clipboard])
        #expect(HandoverAvailability.sheetTargets(installed: HandoverTarget.allCases) == HandoverTarget.allCases.filter { $0 != .chatgpt })
        #expect(HandoverAvailability.sheetTargets(installed: [], paste: true) == [.chatgpt, .other, .clipboard], "a dot only when one is set up")
    }

    @Test func handOverWorksWithNoFolderGrant() async throws {
        let mac = HandoverDeliveryTests.Mac()
        mac.handlers = ["codex"]
        let files = FakeFiles()
        let (c, s) = HandoverDeliveryTests().center(mac, files: files) { s in s.settings.rootPath = "" }
        #expect(c.folders.display(.handovers) == nil, "nothing set up yet")
        let subject = KnowledgeSubject(key: "issue-9@example.org", kind: .mail, title: "Quarterly plan", author: "Sam Example",
                                       publication: "", address: "sam@example.org", url: nil, date: Date(timeIntervalSince1970: 1_796_083_200),
                                       feedAddress: "", mailID: 9)
        let r = await c.deliver(HandoverItem(subject: subject), includes: HandoverIncludes(), prompt: "Draft a reply", target: .codex)
        #expect(r.status == .opened && r.summary == "Opened in Codex. Nothing runs until you press Return there.")
        let file = try #require(r.file)
        #expect(file.path.hasPrefix("/Users/tester/Documents/Counterphase/Hand-overs/"), "the default folder, made without asking")
        #expect(s.settings.rootPath == "/Users/tester/Documents/Counterphase", "and remembered")
        #expect(mac.opened.first?.scheme == "codex")
    }

    @Test func aFallbackSaysPromptCopied() async throws {
        let mac = HandoverDeliveryTests.Mac()
        mac.handlers = ["codex"]
        mac.refuses = ["codex"]
        let (c, _) = HandoverDeliveryTests().center(mac)
        let r = await c.deliver(nil, includes: HandoverIncludes(), prompt: "Tidy the notes", target: .codex)
        #expect(r.status == .copied && r.summary.hasSuffix("Prompt copied. Paste it into Codex."))
        #expect(mac.copied == ["Tidy the notes"])
    }
}
