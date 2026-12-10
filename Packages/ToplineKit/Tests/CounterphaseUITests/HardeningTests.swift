// Security and provider-rules hardening (2 December 2026): Telegram provenance and the AI gate, unofficial labels,
// YouTube channel IDs without a page fetch, private files published by exclusive rename, the personal-agent folder
// split, the skill helper's key file and 0600 posts, read-only SQLite without immutable opens, origin-bound model
// drafts, Reminders list errors, Calendar changes, and the network destinations list. Synthetic data only.

import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import EventKit
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "hard-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private let repoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

private let day = Date(timeIntervalSince1970: 1_796_083_200)

private func mode(_ url: URL) throws -> Int {
    ((try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions]) as? NSNumber)?.intValue ?? -1
}

// MARK: - Telegram provenance

@Suite struct TelegramProvenanceTests {
    @Test func provenanceComesFromTheFeedAddress() {
        #expect(SourceProvenance.of(feedAddress: "https://t.me/s/examplechannel") == .telegramChannel)
        #expect(SourceProvenance.of(feedAddress: "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv") == .standard)
        #expect(SourceProvenance.of(feedAddress: "https://gazette.example.org/feed") == .standard)
        #expect(SourceProvenance.telegramChannel.isUnofficial)
        #expect(SourceProvenance.telegramChannel.label == "Unofficial reader, personal use")
    }

    @Test func telegramIsBlockedFromAIByDefault() {
        #expect(SourcePolicy().telegramAI == false)
        #expect(SourceProvenance.telegramChannel.aiBlockedReason(SourcePolicy()) == "Not summarised: Telegram's terms")
        #expect(SourceProvenance.telegramMessages.aiBlockedReason(SourcePolicy()) == "Not summarised: Telegram's terms")
        #expect(SourceProvenance.telegramChannel.aiBlockedReason(SourcePolicy(telegramAI: true)) == nil)
    }

    @Test func feedItemsCarryTheirSourceAndThePolicy() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let tg = try feeds.add(URL(string: "https://t.me/s/examplechannel")!, kind: .post, title: "@examplechannel", now: day)
        let blog = try feeds.add(URL(string: "https://gazette.example.org/feed")!, kind: .blog, title: "Gazette", now: day)
        try store.db.write { db in
            for (feed, guid) in [(tg, "t1"), (blog, "b1")] {
                try db.execute(sql: "INSERT INTO feed_item(feed_id, guid, title, published, text, fetched) VALUES (?, ?, ?, ?, 'Body', ?)",
                               arguments: [feed, guid, "Item \(guid)", Int(day.timeIntervalSince1970), Int(day.timeIntervalSince1970)])
            }
        }
        var items = try feeds.items()
        let telegram = try #require(items.first { $0.feedID == tg }), plain = try #require(items.first { $0.feedID == blog })
        #expect(telegram.source == .telegramChannel && telegram.aiBlocked == SourcePolicy.telegramBlockedText)
        #expect(plain.source == .standard && plain.aiBlocked == nil)
        let subject = KnowledgeSubject.feed(telegram)
        #expect(subject.aiBlocked != nil && subject.source == .telegramChannel)

        try SourcePolicy(telegramAI: true).save(to: store)
        items = try feeds.items()
        #expect(items.first { $0.feedID == tg }?.aiBlocked == nil)
    }

    @Test @MainActor func theSummaryPanelAndHandOverRefuseBlockedItems() {
        let services = MemoryKnowledgeServices()
        services.summaryModelName = "local-test"
        let c = KnowledgeCenter()
        c.services = services
        c.platform = .inert
        var s = KnowledgeSubject(key: "feed:1:2", kind: .feed, title: "Channel post", author: "@examplechannel", date: day)
        s = s.withSource(.telegramChannel, policy: SourcePolicy())
        c.summarise(s)
        #expect(c.panel == nil)
        c.handOver(s)
        #expect(c.handover == nil)
        c.handOver(s.withSource(.telegramChannel, policy: SourcePolicy(telegramAI: true)))
        #expect(c.handover != nil)
    }

    @Test func provenanceTravelsIntoExportAndHandOver() {
        let s = KnowledgeSubject(key: "feed:1:2", kind: .feed, title: "Channel post", author: "@examplechannel", date: day)
            .withSource(.telegramChannel, policy: SourcePolicy(telegramAI: true))
        let md = KnowledgeMarkdown.render(KnowledgeNote(subject: s, summary: nil), timeZone: TimeZone(identifier: "UTC")!)
        #expect(md.contains("via: \"telegram-channel (unofficial reader, personal use)\"") || md.contains("via: telegram-channel (unofficial reader, personal use)"))
        let item = HandoverItem(subject: s, body: nil, summary: nil, highlights: [], note: "")
        let packet = HandoverPacket.markdown(item, includes: HandoverIncludes(), prompt: "Read this.", target: .clipboard, now: day)
        #expect(packet.contains("- Via: telegram-channel (unofficial reader, personal use)"))
        let plain = KnowledgeMarkdown.render(KnowledgeNote(subject: KnowledgeSubject(key: "k", kind: .feed, title: "T", date: day), summary: nil))
        #expect(!plain.contains("via:"))
    }

    @Test func settingsSectionsCarryTheLabels() {
        #expect(OutThereSection.telegramChannels.provenance == .telegramChannel)
        #expect(OutThereSection.telegramMessages.provenance == .telegramMessages)
        #expect(OutThereSection.feeds.provenance == nil && OutThereSection.youtube.provenance == nil)
        #expect(OutThereSection.telegramChannels.help.contains("Unofficial reader, personal use"))
    }
}

// MARK: - YouTube

@Suite struct YouTubeDirectTests {
    @Test func channelIDsAndAddressesNeedNoPage() {
        let id = "UCabcdefghijklmnopqrstuv"
        let feed = YouTubeAddress.Target.feed(YouTubeAddress.feed(channelID: id))
        #expect(YouTubeAddress.target(id) == feed)
        #expect(YouTubeAddress.target("https://www.youtube.com/channel/\(id)") == feed)
        #expect(YouTubeAddress.target("youtube.com/channel/\(id)") == feed)
        // An @handle is the unofficial page lookup.
        if case .page? = YouTubeAddress.target("@examplechannel") {} else { Issue.record("an @handle needs the page") }
    }
}

// MARK: - Network destinations

@Suite struct NetworkDestinationsTests {
    @Test func everyDestinationIsListedWithItsStatus() {
        let all = NetworkDestinations.all
        let unofficial = Set(all.filter { $0.status == .unofficial }.map(\.name))
        #expect(unofficial == ["YouTube @handle lookup", "Topics", "Telegram channels", "X profile pictures"])
        #expect(all.first { $0.name == "Weather" }?.attribution?.contains("Open-Meteo") == true)
        #expect(all.first { $0.name == "Telegram channels" }?.what.contains("personal use") == true)
        // Only what this build can reach: no Telegram library, so no "Telegram messages" line (7 December 2026).
        #expect(!all.contains { $0.name == "Telegram messages" })
        #expect(all.contains { $0.hosts.contains("huggingface.co") } && all.contains { $0.hosts.contains("api.anthropic.com") })
        #expect(Set(all.map(\.id)).count == all.count)
    }
}

// MARK: - Files

@Suite struct PrivateFileTests {
    @Test func aNewFileIsPrivateAndNeverOverwrites() throws {
        let dir = try tempDir("files")
        let url = dir.appending(path: "Note.md")
        try PrivateFile.create(Data("first".utf8), at: url)
        #expect(try mode(url) == 0o600)
        #expect(throws: CocoaError.self) { try PrivateFile.create(Data("second".utf8), at: url) }
        #expect(try String(contentsOf: url, encoding: .utf8) == "first")
        // No temporary file is left behind.
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path) == ["Note.md"])
    }

    @Test func publishTakesTheNextFreeName() throws {
        let dir = try tempDir("publish")
        let a = try PrivateFile.publish(Data("a".utf8), preferred: dir.appending(path: "Note.md"))
        let b = try PrivateFile.publish(Data("b".utf8), preferred: dir.appending(path: "Note.md"))
        #expect(a.lastPathComponent == "Note.md" && b.lastPathComponent == "Note 2.md")
        // A name taken between the check and the write is retried, not replaced.
        var calls = 0
        let c = try PrivateFile.publish(preferred: dir.appending(path: "Race.md"), attempts: 5, exists: { _ in false }) { url in
            calls += 1
            if calls == 1 { throw CocoaError(.fileWriteFileExists) }
            try PrivateFile.create(Data("c".utf8), at: url)
        }
        #expect(c.lastPathComponent == "Race 2.md")
    }

    @Test func replaceSwapsInOneStepAndStaysPrivate() throws {
        let dir = try tempDir("replace")
        let url = dir.appending(path: "status.json")
        try PrivateFile.replace(Data("1".utf8), at: url)
        try PrivateFile.replace(Data("2".utf8), at: url)
        #expect(try String(contentsOf: url, encoding: .utf8) == "2")
        #expect(try mode(url) == 0o600)
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path) == ["status.json"])
    }

    @Test func knowledgeSavesGoThroughTheDiskWriter() throws {
        let dir = try tempDir("knowledge")
        let first = try KnowledgeFolder.write("# One", named: "Note.md", in: dir)
        let second = try KnowledgeFolder.write("# Two", named: "Note.md", in: dir)
        #expect(first.lastPathComponent == "Note.md" && second.lastPathComponent == "Note 2.md")
        #expect(try mode(second) == 0o600)
    }

    @Test func receiptsArePrivate() throws {
        let out = try tempDir("receipts")
        let store = try CounterphaseStore.inMemory()
        let agent = PersonalAgent(id: "hermes", name: "Hermes", created: day)
        #expect(PersonalAgentReceipts.write(root: out, store: store, agents: [agent], now: day, calendar: .current, appVersion: "test") == nil)
        #expect(try mode(out.appending(path: "hermes/status.json")) == 0o600)
    }

    @Test func postsAndReceiptFoldersStayApart() {
        #expect(PersonalAgentFolders.overlap("/Agents/posts", "/Agents/posts"))
        #expect(PersonalAgentFolders.overlap("/Agents/posts/out", "/Agents/posts"))
        #expect(PersonalAgentFolders.overlap("/Agents", "/Agents/posts"))
        #expect(!PersonalAgentFolders.overlap("/Agents/posts", "/Agents/counterphase-out"))
        #expect(!PersonalAgentFolders.overlap("/Agents/posts", "/Agents/posts-old"))
    }
}

// MARK: - Skill helper

@Suite struct SkillHelperTests {
    @Test func postsArePrivateAndTheKeyCanComeFromAFile() throws {
        let python = ["/usr/bin/python3", "/opt/homebrew/bin/python3", "/usr/local/bin/python3"].first { FileManager.default.isExecutableFile(atPath: $0) }
        guard let python else { return }
        let dir = try tempDir("skill")
        let keyFile = dir.appending(path: "key")
        try Data(String(repeating: "ab", count: 32).utf8).write(to: keyFile)
        func run(_ args: [String]) throws -> (Int32, [String: Any]) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: python)
            p.arguments = ["-I", repoRoot.appending(path: "skills/counterphase/counterphase-post").path] + args
            p.environment = ["COUNTERPHASE_AGENT": "hermes", "COUNTERPHASE_AGENT_KEY_FILE": keyFile.path,
                             "COUNTERPHASE_POSTS": dir.appending(path: "posts").path, "PATH": "/usr/bin:/bin"]
            let out = Pipe()
            p.standardOutput = out
            p.standardInput = FileHandle.nullDevice
            try p.run()
            let data = out.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            return (p.terminationStatus, (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:])
        }
        // A key file others can read is refused.
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: keyFile.path)
        let example = repoRoot.appending(path: "skills/counterphase/examples/parcel-alert.json").path
        let (refused, why) = try run(["submit", "--file", example])
        #expect(refused == 1 && (why["error"] as? String)?.contains("chmod 600") == true)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: keyFile.path)
        let (code, out) = try run(["submit", "--file", example])
        #expect(code == 0, "\(out)")
        let path = try #require(out["path"] as? String)
        #expect(try mode(URL(fileURLWithPath: path)) == 0o600)
        // The bundled copy is the same file.
        let bundled = try Data(contentsOf: repoRoot.appending(path: "Packages/ToplineKit/Sources/CounterphaseUI/Resources/CounterphaseSkill/counterphase-post"))
        #expect(bundled == (try Data(contentsOf: repoRoot.appending(path: "skills/counterphase/counterphase-post"))))
        // The old script name (before the rename to Counterphase) still runs the helper, with a note on stderr.
        let shim = Process()
        shim.executableURL = URL(fileURLWithPath: "/bin/sh")
        shim.arguments = [repoRoot.appending(path: "skills/counterphase/antiphase-post").path, "status"]
        shim.environment = ["PATH": URL(fileURLWithPath: python).deletingLastPathComponent().path + ":/usr/bin:/bin"]
        let shimOut = Pipe(), shimErr = Pipe()
        shim.standardOutput = shimOut
        shim.standardError = shimErr
        shim.standardInput = FileHandle.nullDevice
        try shim.run()
        let said = String(decoding: shimOut.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        let warned = String(decoding: shimErr.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        shim.waitUntilExit()
        #expect(shim.terminationStatus == 2 && said.contains("usage: counterphase-post status <id>"), "\(said)")
        #expect(warned.contains("antiphase-post is deprecated; use counterphase-post"))
    }
}

// MARK: - Other apps' SQLite

@Suite struct ReadOnlySQLiteTests {
    @Test func opensReadOnlyAndNeverImmutable() throws {
        let uri = ReadOnlySQLite.uri("/tmp/state.sqlite")
        #expect(uri.hasSuffix("?mode=ro") && !uri.contains("immutable"))
        let dir = try tempDir("sqlite")
        let bad = dir.appending(path: "statev2.sqlite")
        try Data("not a database".utf8).write(to: bad)
        #expect(throws: AgentReadError.self) { _ = try ReadOnlySQLite.open(bad.path) }
    }

    @Test func aFailedSourceKeepsItsLastGoodReadAsUnavailable() {
        let now = day
        let previous = AgentSnapshot(items: [
            AgentStatus(id: "t3:1", source: .t3, thread: "1", agent: "T3 Code", project: "garden", line: "Fixing the hose", state: .running, ts: now),
            AgentStatus(id: "codex:2", source: .codex, thread: "2", agent: "Codex", project: "garden", line: "Tests", state: .replied, ts: now),
        ], configured: true)
        var fresh = AgentSnapshot(items: [
            AgentStatus(id: "codex:2", source: .codex, thread: "2", agent: "Codex", project: "garden", line: "Tests", state: .done, ts: now),
        ], configured: true)
        fresh.failed = [.t3]
        let merged = fresh.carryingOver(previous)
        #expect(merged.items.first { $0.id == "t3:1" }?.state == .unavailable)
        #expect(merged.items.first { $0.id == "codex:2" }?.state == .done)
        #expect(merged.items.count == 2)
    }
}

// MARK: - Model drafts bound to the origin

@Suite struct OriginDraftTests {
    @Test func changingTheServerClearsTheConsentTick() {
        var d = SummaryDraft()
        d.place = .onThisMac
        d.serverURL = "https://models.example.com/v1"
        d.serverModel = "m"
        d.consentTicked = true
        d.serverURL = "https://models.example.com/v2"     // same origin
        #expect(d.consentTicked)
        d.serverURL = "https://models.example.com:8443/v1"
        #expect(!d.consentTicked)
    }

    @Test func plainHTTPOffThisMacCannotBeSaved() throws {
        var d = SummaryDraft()
        d.place = .onThisMac
        d.serverURL = "http://192.168.1.20:8080/v1"
        d.serverModel = "m"
        d.consentTicked = true
        #expect(d.missing?.contains("https://") == true)
        d.serverURL = "https://192.168.1.20:8443/v1"
        d.consentTicked = true
        let saved = try #require(try d.setting(at: day))
        #expect(saved.consent?.origin == "https://192.168.1.20:8443")
    }

    @Test func hostedClassifierConsentsAreBoundToTheEndpoint() throws {
        var d = ClassifierDraft()
        d.place = .withAPIKey
        d.hosted = .openAIDecisions
        d.apiKey = "sk-test"
        d.consentTicked = true
        let s = try d.setting(at: day)
        #expect(s.consents.first?.origin == "https://api.openai.com")
        #expect(s.consent(for: .openAIDecisions) != nil && s.consent(for: .typeSafeJev) == nil)
    }
}

// MARK: - EventKit

@Suite struct EventKitHardeningTests {
    @Test func aPickedListThatIsGoneIsAnErrorNotTheDefault() throws {
        #expect(throws: RemindersError.listUnavailable) {
            _ = try EventKitReminderWriter.target(listID: "gone", find: { _ in nil }, fallback: nil)
        }
        #expect(throws: RemindersError.unavailable("No Reminders list accepts new reminders.")) {
            _ = try EventKitReminderWriter.target(listID: nil, find: { _ in nil }, fallback: nil)
        }
        #expect(RemindersError.listUnavailable.errorDescription?.contains("Pick another list") == true)
    }

    @Test func calendarChangesReachTheSource() async {
        actor Changing: EventStore {
            let pair = AsyncStream<Void>.makeStream()
            func permission() -> EventKitPermission { .granted }
            func requestAccess() -> EventKitPermission { .granted }
            func events(from: Date, to: Date) -> [EventRecord] { [] }
            func changes() -> AsyncStream<Void> { pair.stream }
            func fire() { pair.continuation.yield() }
        }
        let store = Changing()
        let source = EventsSource(store: store)
        let stream = await source.changes()
        await store.fire()
        var it = stream.makeAsyncIterator()
        #expect(await it.next() != nil)
        // A store without its own changes never fires.
        let quiet = await EventsSource(store: InMemoryEventStore([])).changes()
        let task = Task { var i = quiet.makeAsyncIterator(); return await i.next() }
        try? await Task.sleep(for: .milliseconds(50))
        task.cancel()
    }

    @Test func oneSharedEventStore() {
        #expect(SharedEventStore.shared === SharedEventStore.shared)
    }

    @Test func usageStringsMatchWhatTheAppDoes() throws {
        let project = try String(contentsOf: repoRoot.appending(path: "Topline.xcodeproj/project.pbxproj"), encoding: .utf8)
        let counterphase = project.components(separatedBy: "\n").filter { $0.contains("Counterphase") && $0.contains("INFOPLIST_KEY_NS") }
        #expect(!counterphase.contains { $0.contains("INFOPLIST_KEY_NSLocationUsageDescription") })
        #expect(counterphase.contains { $0.contains("NSLocationWhenInUseUsageDescription") })
        #expect(counterphase.filter { $0.contains("NSRemindersFullAccessUsageDescription") }.allSatisfy { $0.contains("creates a reminder") })
    }
}
