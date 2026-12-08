// Trust boundaries before the private beta (final review, 3 December 2026: Astra #1, #2, #3 and #9; Fable S1, S5, S6,
// S7): pushed agent posts are judged only on this Mac; pairing and disconnecting fail closed and leave no half state;
// the inbox is read within bounds, unsigned envelopes are refused even while a grant waits, and every link the app
// opens passes one allow-list; remote mail pictures wait for the owner's choice and every redirect is checked; Delete
// everything removes what it lists. Temporary folders, an in-memory store, tokens in memory and fake models only: no
// Keychain, no network, no windows. Every agent, address and line here is invented.

import Testing
import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseModels
import ToplineAI
import ToplineCore
@testable import CounterphaseMail
@testable import CounterphaseUI

private let now = MailFixtures.now

/// Tokens in memory that can refuse to save or forget what they were given, as a failing Keychain would.
private final class FlakyTokens: @unchecked Sendable {
    struct Refused: Error {}
    private let lock = NSLock()
    private var tokens: [String: String] = [:]
    var refuseWrites = false
    var refuseDeletes = false
    var dropWrites = false
    func get(_ id: String) -> String? { lock.withLock { tokens[id] } }
    func set(_ id: String, _ t: String?) throws {
        try lock.withLock {
            if t == nil, refuseDeletes { throw Refused() }
            if t != nil, refuseWrites { throw Refused() }
            if t != nil, dropWrites { return }
            tokens[id] = t
        }
    }
}

private struct Trust {
    let h: PushHarness
    let tokens = FlakyTokens()
    var clock: Date = now

    init() throws { h = try PushHarness() }

    var engine: PushInboxEngine {
        let tokens = tokens, t = clock
        return PushInboxEngine(home: h.agentHome, store: h.store, token: { tokens.get($0) }, setToken: { try tokens.set($0, $1) },
                               now: { t }, calendar: MailFixtures.clock.calendar)
    }

    func request(_ agent: String) -> String? { PushRegistry.load(from: h.store).agents[agent]?.request }
    func record(_ agent: String) -> PushAgentRecord? { PushRegistry.load(from: h.store).agents[agent] }
    func grantExists(_ agent: String) -> Bool {
        request(agent).map { FileManager.default.fileExists(atPath: h.agentHome.grant($0).path) } ?? false
    }
    func paired(_ agent: String) -> PersonalAgent? { ((try? h.store.personalAgents()) ?? []).first { $0.id == agent } }

    /// An agent asking, with one update held.
    func asking(_ agent: String) {
        h.helper("post", "--agent", agent, "--title", "Compost rota updated", "--kind", "update")
        engine.drain()
    }

    func write(_ name: String, _ data: Data) throws {
        try FileManager.default.createDirectory(at: h.agentHome.inbox, withIntermediateDirectories: true)
        try data.write(to: h.agentHome.inbox.appending(path: name))
    }
}

// MARK: - Astra #1: pushed posts are judged on this Mac only

private actor CallCount {
    var n = 0
    func add() { n += 1 }
}

private struct CountingModel: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities: ProviderCapabilities
    let calls = CallCount()
    init(local: Bool) { capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: local) }
    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        await calls.add()
        return ModelResponse(text: #"{"title":"Rota updated","show":"quiet","why":"routine"}"#, stopReason: .endTurn,
                             usage: TokenUsage(inputTokens: 40, outputTokens: 10), model: "fake")
    }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

private let openAIConsent = CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI.")!

@Suite struct PushJudgedOnThisMacTests {
    @Test func aHostedRouteIsRefusedAndNeverAsked() async throws {
        let hosted = CountingModel(local: false)
        let model = try ConfiguredModel(route: .openAI(), provider: hosted, consent: openAIConsent)
        #expect(!model.isLocal)
        #expect(throws: AgentPushEngine.NotOnThisMac.self) { try AgentPushEngine(model: model, database: nil) }
        let n = await hosted.calls.n
        #expect(n == 0)
    }

    @Test func onThisMacTheModelIsAsked() async throws {
        let local = CountingModel(local: true)
        let engine = try AgentPushEngine(model: try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: local, consent: nil), database: nil)
        let j = await engine.judge(AgentPushInput(agent: "Garden bot", kind: "update", priority: "", title: "Compost rota", body: "", hasLink: false))
        let n = await local.calls.n
        #expect(j?.title == "Rota updated" && n == 1)
    }

    @MainActor @Test func theRuntimeSendsNothingToAHostedAssistant() async throws {
        for (local, expected) in [(false, 0), (true, 1)] {
            let h = try PushHarness()
            let provider = CountingModel(local: local)
            let route: ModelRoute = local ? .llamaCpp(model: "fake") : .openAI()
            let consent: CloudConsent? = local ? nil : openAIConsent
            let rt = runtime(h, summaries: { _ in try ConfiguredModel(route: route, provider: provider, consent: consent) })
            await rt.start()
            await rt.waitUntilIdle()
            h.helper("install", "hermes")
            rt.arrivals.post(.pushed)
            await rt.waitUntilIdle()
            await rt.shell.agents.push?.allow("hermes")
            await rt.waitUntilIdle()
            h.helper("post", "--agent", "hermes", "--kind", "update", "--title", "Weekly backup check", "--body", "All three disks are fine.")
            rt.arrivals.post(.pushed)
            await rt.waitUntilIdle()
            #expect(h.posts("hermes").count == 1)
            let n = await provider.calls.n
            #expect(n == expected, local ? "the on-Mac model writes the line" : "a hosted assistant is never sent an agent's post")
            rt.stop()
        }
    }

    @MainActor func runtime(_ h: PushHarness, summaries: @escaping @Sendable (CounterphaseStore) throws -> ConfiguredModel?) -> CounterphaseRuntime {
        let tz = MailFixtures.clock.calendar.timeZone
        let deps = RuntimeDependencies(
            store: h.store, sync: TrustQuietSync(), mailActions: PreviewMailActions(),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(), timeZone: tz, clock: { now }),
            events: EventsSource(store: InMemoryEventStore([]), timeZone: tz, clock: { now }),
            classifiers: { ClassifierSet(primary: ClassifierSet.rules($0), name: "rules") },
            summaries: summaries, now: { now }, calendar: MailFixtures.clock.calendar, interval: .seconds(3600), push: h.setup)
        return CounterphaseRuntime(deps)
    }
}

private struct TrustQuietSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
    func syncInbox(accounts: Set<String>?) async -> [AccountSyncReport] { [] }
}

// MARK: - Astra #2: pairing fails closed and recovers; revocation removes the grant and the key

@Suite struct PushPairingTrustTests {
    @Test func aKeychainThatRefusesLeavesTheAgentWaitingAndAllowCanBeRetried() throws {
        let t = try Trust()
        t.asking("garden-bot")
        t.tokens.refuseWrites = true
        let failed = t.engine.allow("garden-bot")
        #expect(failed.failure?.contains("Keychain") == true && failed.imported == 0)
        #expect(t.record("garden-bot")?.state == .pending && !t.grantExists("garden-bot") && t.paired("garden-bot") == nil)
        #expect(t.h.heldCount("garden-bot") == 2, "what it sent (its hello and the update) still waits")

        t.tokens.refuseWrites = false
        let ok = t.engine.allow("garden-bot")
        #expect(ok.failure == nil && ok.imported == 1 && t.record("garden-bot")?.state == .allowed && t.grantExists("garden-bot"))
    }

    @Test func aKeychainThatDoesNotKeepTheKeyIsAFailure() throws {
        let t = try Trust()
        t.asking("garden-bot")
        t.tokens.dropWrites = true
        #expect(t.engine.allow("garden-bot").failure?.contains("didn't keep") == true)
        #expect(t.record("garden-bot")?.state == .pending && !t.grantExists("garden-bot"))
    }

    @Test func aGrantThatCannotBeWrittenUndoesTheKey() throws {
        let t = try Trust()
        t.asking("garden-bot")
        let grants = t.h.agentHome.grants
        t.engine.prepare()
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: grants.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: grants.path) }
        let r = t.engine.allow("garden-bot")
        #expect(r.failure != nil && t.tokens.get("garden-bot") == nil && t.record("garden-bot")?.state == .pending)
    }

    @Test func allowAnswersTheRequestTheOwnerSaw() throws {
        let t = try Trust()
        t.asking("garden-bot")
        let seen = try #require(t.request("garden-bot"))
        // The agent's config is made again: a new request, so a new question; what the old one held goes.
        try FileManager.default.removeItem(at: AgentInstaller(home: t.h.agentHome).configURL(agent: "garden-bot"))
        t.h.helper("post", "--agent", "garden-bot", "--title", "Seed order placed", "--kind", "done")
        let r = t.engine.drain()
        #expect(r.asking == ["garden-bot"] && t.request("garden-bot") != seen)
        #expect(t.engine.allow("garden-bot", reviewed: seen).failure?.contains("asked again") == true)
        #expect(t.record("garden-bot")?.state == .pending && t.tokens.get("garden-bot") == nil)
        let allowed = t.engine.allow("garden-bot", reviewed: t.request("garden-bot"))
        #expect(allowed.failure == nil && allowed.posts.map(\.input.title) == ["Seed order placed"], "only the new request's posts")
    }

    @Test func unsignedIsRefusedEvenWhileTheGrantWaits() throws {
        let t = try Trust()
        t.asking("garden-bot")
        t.engine.allow("garden-bot")
        #expect(t.grantExists("garden-bot") && t.record("garden-bot")?.verified == nil)
        let unsigned = AgentEnvelope(agent: "garden-bot", event: .post, ts: AgentEnvelopeDates.iso(now), request: t.request("garden-bot"),
                                     post: AgentEnvelopePost(kind: .update, title: "Unsigned while the key waits"))
        try AgentFiles.deliver(unsigned, home: t.h.agentHome, now: now)
        let r = t.engine.drain()
        #expect(r.rejected == 1 && r.imported == 0 && r.reasons.contains { $0.contains("signature missing") })
        // The helper collects the key and signs: proof it holds it.
        t.h.helper("post", "--agent", "garden-bot", "--title", "Signed now", "--kind", "update")
        let next = t.engine.drain()
        #expect(next.imported == 1 && t.record("garden-bot")?.verified != nil && !t.grantExists("garden-bot"))
    }

    @Test func disconnectRemovesTheKeyTheGrantAndThePairing() throws {
        let t = try Trust()
        t.asking("garden-bot")
        t.engine.allow("garden-bot")
        #expect(t.grantExists("garden-bot") && t.tokens.get("garden-bot") != nil)
        let request = try #require(t.request("garden-bot"))
        #expect(t.engine.disconnect("garden-bot") == nil)
        #expect(t.tokens.get("garden-bot") == nil && !FileManager.default.fileExists(atPath: t.h.agentHome.grant(request).path))
        #expect(t.record("garden-bot")?.state == .declined && t.paired("garden-bot")?.active == false)
    }

    @Test func aDisconnectTheKeychainRefusesStillStopsTheAgentAndSaysSo() throws {
        let t = try Trust()
        t.asking("garden-bot")
        t.engine.allow("garden-bot")
        t.h.helper("status", "idle", "--agent", "garden-bot")       // collects the key
        t.engine.drain()
        t.tokens.refuseDeletes = true
        let why = t.engine.disconnect("garden-bot")
        #expect(why?.contains("Keychain") == true && t.record("garden-bot")?.state == .declined)
        t.h.helper("post", "--agent", "garden-bot", "--title", "Still signed", "--kind", "update")
        let r = t.engine.drain()
        #expect(r.imported == 0 && r.ignored == 1, "ignored although its key could not be removed yet")
        t.tokens.refuseDeletes = false
        #expect(t.engine.disconnect("garden-bot") == nil && t.tokens.get("garden-bot") == nil, "Disconnect again finishes it")
    }

    @Test func requestsNobodyAnswersAndKeysNobodyCollectsExpire() throws {
        var t = try Trust()
        t.asking("garden-bot")
        t.asking("pond-bot")
        t.engine.allow("pond-bot")
        t.clock = now.addingTimeInterval(PushInboxEngine.pendingExpiry + 3600)
        t.engine.drain()
        #expect(t.record("garden-bot") == nil && t.h.heldCount("garden-bot") == 0, "forgotten; its next envelope asks again")
        #expect(t.record("pond-bot") == nil && t.tokens.get("pond-bot") == nil && t.paired("pond-bot")?.active == false,
                "a key never collected is revoked")
    }
}

// MARK: - Astra #3, Fable S5: bounded reads

@Suite struct PushInboxBoundsTests {
    @Test func anOversizedFileIsRefusedBeforeItIsParsed() throws {
        let t = try Trust()
        try t.write("20261203T000000000-big-1.json", Data(repeating: 0x20, count: AgentEnvelopeLimits.maxBytes + 1))
        let r = t.engine.drain()
        #expect(r.rejected == 1 && r.reasons.first?.contains("larger than 64 KB") == true && t.h.inboxCount() == 0)
    }

    @Test func linksAndPipesAreNeverFollowedOrRead() throws {
        let t = try Trust()
        let outside = FileManager.default.temporaryDirectory.appending(path: "outside-\(UUID().uuidString).json")
        let hello = try AgentEnvelope(agent: "garden-bot", name: "Garden bot", event: .hello, ts: AgentEnvelopeDates.iso(now), request: "req-1").encoded()
        try hello.write(to: outside)
        defer { try? FileManager.default.removeItem(at: outside) }
        try FileManager.default.createDirectory(at: t.h.agentHome.inbox, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: t.h.agentHome.inbox.appending(path: "a-link.json"), withDestinationURL: outside)
        #expect(mkfifo(t.h.agentHome.inbox.appending(path: "b-pipe.json").path, 0o600) == 0)
        let r = t.engine.drain()
        #expect(r.rejected == 2 && r.asking.isEmpty && r.reasons.allSatisfy { $0.contains("not a regular file") })
        #expect(FileManager.default.fileExists(atPath: outside.path), "the link's target is untouched")
        #expect(t.h.inboxCount() == 0)
    }

    @Test func onlyAFewAgentsMayWaitAtOnce() throws {
        let t = try Trust()
        for i in 0...PushInboxEngine.maxPending { t.h.helper("status", "working", "--agent", "bot-\(i)") }
        let r = t.engine.drain()
        #expect(r.asking.count == PushInboxEngine.maxPending && r.rejected == 2, "the ninth agent's hello and status")
        #expect(PushRegistry.load(from: t.h.store).pending.count == PushInboxEngine.maxPending)
    }

    @Test func aFullInboxDrainsInBoundedPasses() throws {
        let t = try Trust()
        t.asking("garden-bot")
        t.engine.allow("garden-bot")
        t.h.helper("status", "idle", "--agent", "garden-bot")
        t.engine.drain()
        for i in 0..<(PushInboxEngine.maxFiles + 20) {
            t.h.helper("status", "working", "--agent", "garden-bot", "--session", "s\(i % 3)", at: now.addingTimeInterval(Double(i)))
        }
        let first = t.engine.drain()
        #expect(first.more && t.h.inboxCount() == 20)
        let second = t.engine.drain()
        #expect(!second.more && t.h.inboxCount() == 0)
    }

    @Test func anEnvelopeWithoutAPairingRequestCannotAsk() throws {
        let t = try Trust()
        try t.write("20261203T000000000-x-1.json", try AgentEnvelope(agent: "garden-bot", event: .hello, ts: AgentEnvelopeDates.iso(now)).encoded())
        let r = t.engine.drain()
        #expect(r.asking.isEmpty && r.rejected == 1 && r.reasons.first?.contains("no pairing request") == true)
    }

    @Test func aFolderThatIsALinkIsNotRead() throws {
        let t = try Trust()
        let elsewhere = FileManager.default.temporaryDirectory.appending(path: "elsewhere-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: elsewhere, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: elsewhere) }
        try FileManager.default.createDirectory(at: t.h.agentHome.root, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: t.h.agentHome.inbox, withDestinationURL: elsewhere)
        #expect(t.engine.drain().failure?.contains("not a plain folder") == true)
    }
}

// MARK: - Fable S7: one allow-list for every link the app opens

@Suite struct ExternalLinksTests {
    @Test func theAllowListOpensWebMailAndTheAppsInUseOnly() {
        for ok in ["https://example.org/a", "http://example.org", "mailto:someone@example.org", "t3code://app", "vscode://file/x",
                   "obsidian://open?vault=v", "things:///show?id=1", "todoist://today", "tg://openmessage?user_id=1",
                   "x-apple-reminderkit://", "x-apple.systempreferences:com.apple.preference.security", "file:///System/Applications/Calendar.app"] {
            #expect(ExternalLinks.allows(URL(string: ok)!), "\(ok)")
        }
        for bad in ["javascript:alert(1)", "file:///Users/example/evil.command", "file:///System/Applications/Utilities/Terminal.app",
                    "ssh://host", "smb://host/share", "x-man-page://ls", "https://bank.example@evil.example/", "https:///nohost",
                    "mailto:", "itms-services://?action=download-manifest", "data:text/html,hi"] {
            #expect(!ExternalLinks.allows(URL(string: bad)!), "\(bad)")
        }
    }

    @Test func agentLinkListsAreNarrowerThanTheAppsList() {
        #expect(AgentPostLinks.schemes.isSubset(of: ExternalLinks.schemes))
        #expect(AgentEnvelopeLimits.linkSchemes.isSubset(of: ExternalLinks.schemes))
    }

    @MainActor @Test func refusedLinksAreDiscardedByViews() {
        #expect(!SafeOpen.open(URL(string: "javascript:alert(1)")!))
    }
}

// MARK: - Astra #9: remote mail pictures

@Suite struct RemoteImageTrustTests {
    @Test func picturesWaitUntilTheOwnerChooses() throws {
        #expect(MailPreferences().effectiveRemoteImages == .ask, "a new install asks first")
        var chosen = MailPreferences()
        chosen.remoteImages = .load
        chosen.remoteImagesChosen = true
        #expect(chosen.effectiveRemoteImages == .load)
        // A record saved before the question existed holds an explicit choice: kept.
        let old = try JSONDecoder().decode(MailPreferences.self, from: Data(#"{"remoteImages":"load"}"#.utf8))
        #expect(old.remoteImagesChosen && old.effectiveRemoteImages == .load)
        let none = try JSONDecoder().decode(MailPreferences.self, from: Data(#"{"signature":"x"}"#.utf8))
        #expect(!none.remoteImagesChosen && none.effectiveRemoteImages == .ask)
        let round = try JSONDecoder().decode(MailPreferences.self, from: JSONEncoder().encode(MailPreferences()))
        #expect(!round.remoteImagesChosen, "saving another mail setting does not answer the question")
    }

    @Test func everyDestinationIsCheckedIncludingRedirects() {
        for ok in ["https://images.example.com/a.png", "https://cdn.example.org:443/x.jpg", "https://[2606:4700::1111]/p.png"] {
            #expect(RemoteImageDestination.allows(URL(string: ok)), "\(ok)")
        }
        for bad in ["http://images.example.com/a.png", "https://localhost/a.png", "https://127.0.0.1/a.png", "https://10.0.0.8/a.png",
                    "https://192.168.1.20/a.png", "https://172.20.0.1/a.png", "https://169.254.169.254/latest", "https://printer.local/a.png",
                    "https://[::1]/a.png", "https://[fe80::1]/a.png", "https://[fd00::1]/a.png", "https://[::ffff:127.0.0.1]/a.png",
                    "https://example.com:8080/a.png", "https://user:pw@example.com/a.png", "https://intranet/a.png"] {
            #expect(!RemoteImageDestination.allows(URL(string: bad)), "\(bad)")
        }
        #expect(!RemoteImageDestination.allows(nil), "a destination that cannot be read is refused")
    }

    @MainActor @Test func aRedirectOutsideThePolicyIsNotFollowed() async throws {
        let redirects = RemoteImageRedirects()
        let session = URLSession(configuration: .ephemeral)
        let task = session.dataTask(with: URL(string: "https://images.example.com/a.png")!)
        let response = HTTPURLResponse(url: URL(string: "https://images.example.com/a.png")!, statusCode: 302, httpVersion: nil, headerFields: nil)!
        func follow(_ to: String) async -> URLRequest? {
            await withCheckedContinuation { c in
                redirects.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: URLRequest(url: URL(string: to)!)) {
                    c.resume(returning: $0)
                }
            }
        }
        #expect(await follow("https://169.254.169.254/latest") == nil)
        #expect(await follow("http://images.example.com/b.png") == nil)
        let ok = await follow("https://cdn.example.com/b.png")
        #expect(ok?.url?.host() == "cdn.example.com" && ok?.value(forHTTPHeaderField: "Referer") == nil)
        for _ in 0..<RemoteImageDestination.maxRedirects { _ = await follow("https://cdn.example.com/c.png") }
        #expect(await follow("https://cdn.example.com/d.png") == nil, "too many redirects")
        task.cancel()
    }

    @Test func theReaderFailsClosedToPlainText() {
        let doc = #"<html><head><style>p{}</style></head><body><p>Dinner <b>Friday</b> &amp; <img src="https://t.example.com/p.gif"></p><script>x()</script></body></html>"#
        let plain = MessageBodyPolicy.plainFallback(doc)
        #expect(plain.contains("default-src 'none'") && plain.contains("Dinner") && plain.contains("Friday"))
        #expect(!plain.contains("<img") && !plain.contains("t.example.com") && !plain.contains("<script") && !plain.contains("<b>"))
    }
}

// MARK: - Fable S1: Delete everything deletes what it lists

private struct NoSecrets: SecretWiping { func deleteAll() throws {} }

@Suite struct DeleteEverythingTests {
    @Test func storeFilesInboxAndPreferencesGo() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "wipe-\(UUID().uuidString)", directoryHint: .isDirectory)
        let fm = FileManager.default
        defer { try? fm.removeItem(at: root) }
        let dbURL = root.appending(path: "db/counterphase.sqlite")
        try fm.createDirectory(at: dbURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let store = try CounterphaseStore(url: dbURL)
        let marker = "unmistakable-wipe-marker-\(UUID().uuidString)"
        try store.setSetting("test.marker", json: [marker: String(repeating: marker, count: 200)])
        // Files Counterphase wrote.
        let caches = root.appending(path: "Caches/FocusImages", directoryHint: .isDirectory)
        let model = root.appending(path: "Models/builtin", directoryHint: .isDirectory)
        let tmp = root.appending(path: "tmp", directoryHint: .isDirectory)
        for d in [caches, model, tmp.appending(path: "counterphase-attachments/1-0")] { try fm.createDirectory(at: d, withIntermediateDirectories: true) }
        try Data("x".utf8).write(to: caches.appending(path: "a.png"))
        try Data("x".utf8).write(to: model.appending(path: "weights.bin"))
        try Data("x".utf8).write(to: tmp.appending(path: "counterphase-attachments/1-0/report.pdf"))
        try Data("x".utf8).write(to: tmp.appending(path: "counterphase-invite-7.ics"))
        try Data("x".utf8).write(to: tmp.appending(path: "someone-elses.txt"))
        let home = AgentHome(home: root.appending(path: "home", directoryHint: .isDirectory))
        for d in [home.inbox, home.held, home.grants, home.bin] { try fm.createDirectory(at: d, withIntermediateDirectories: true) }
        try Data("{}".utf8).write(to: home.inbox.appending(path: "e.json"))
        try Data("{}".utf8).write(to: home.grants.appending(path: "req-1.json"))
        try fm.createSymbolicLink(at: home.helperLink, withDestinationURL: URL(fileURLWithPath: "/usr/bin/true"))
        let defaultsGone = LockedFlag()

        let files = WipeFiles(folders: [caches, model], temporary: tmp, agentHome: home, defaultsDomain: "test.counterphase",
                              removeDefaults: { if $0 == "test.counterphase" { defaultsGone.set() } })
        let outcome = try DataWiper.wipe(store, secrets: NoSecrets(), models: nil, files: files)
        #expect(outcome.leftovers.isEmpty)

        #expect(try store.setting("test.marker", as: [String: String].self) == nil)
        for f in [caches, model, tmp.appending(path: "counterphase-attachments"), tmp.appending(path: "counterphase-invite-7.ics"),
                  home.inbox, home.held, home.grants, home.root] {
            #expect(!fm.fileExists(atPath: f.path), "\(f.lastPathComponent) is gone")
        }
        #expect(fm.fileExists(atPath: tmp.appending(path: "someone-elses.txt").path), "only Counterphase's own temporary files")
        #expect(defaultsGone.value)
        // Deleted rows do not linger in the file or its log.
        let wal = URL(fileURLWithPath: dbURL.path + "-wal")
        for url in [dbURL, wal] where fm.fileExists(atPath: url.path) {
            let bytes = try Data(contentsOf: url)
            #expect(bytes.range(of: Data(marker.utf8)) == nil, "\(url.lastPathComponent) holds no trace of the deleted row")
        }
        if fm.fileExists(atPath: wal.path) { #expect(((try? fm.attributesOfItem(atPath: wal.path)[.size] as? Int) ?? 0) == 0) }
    }

    @Test func otherFilesInTheAgentFolderStay() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "wipe-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: root) }
        let home = AgentHome(home: root)
        try FileManager.default.createDirectory(at: home.inbox, withIntermediateDirectories: true)
        try Data("mine".utf8).write(to: home.root.appending(path: "notes.txt"))
        try DataWiper.wipe(try CounterphaseStore.inMemory(), secrets: NoSecrets(), models: nil, files: WipeFiles(agentHome: home))
        #expect(!FileManager.default.fileExists(atPath: home.inbox.path))
        #expect(FileManager.default.fileExists(atPath: home.root.appending(path: "notes.txt").path), "not Counterphase's, so kept")
    }

    @Test func theConfirmationListsWhatGoes() {
        let all = DataWiper.removes.joined(separator: " ")
        for word in ["Keychain", "models", "caches", "Attachments", "~/.counterphase", "preferences", "compacted"] {
            #expect(all.contains(word), "\(word)")
        }
    }
}

private final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var on = false
    func set() { lock.withLock { on = true } }
    var value: Bool { lock.withLock { on } }
}
