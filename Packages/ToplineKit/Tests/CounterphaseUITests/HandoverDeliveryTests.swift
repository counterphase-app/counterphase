// Hand-off and default folders (docs/briefs/counterphase-triage-actions-live-handoff.md, parts 4 and 5): the deep links
// per target and their caps, the fallback order, the receipt, the trail, folder resolution and stale bookmarks, the
// setup choices, and highlights that save themselves. Synthetic data only; nothing touches disk or opens a link.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

private let home = URL(fileURLWithPath: "/Users/tester", isDirectory: true)
private let root = "/Users/tester/Documents/Counterphase"
private let day = Date(timeIntervalSince1970: 1_796_083_200)   // 1 December 2026, 00:00 UTC

private func query(_ url: URL?) -> [String: String] {
    guard let url, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return [:] }
    return Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
}

// MARK: - Links

@Suite struct HandoverLinkTests {
    let tricky = "Plan: a+b & c=d #1 50% done\nnext line 🌱"

    @Test func everyTargetBuildsItsLink() throws {
        let dir = URL(fileURLWithPath: "/Users/tester/Documents/Counterphase/Hand-overs", isDirectory: true)
        let cli = try #require(HandoverLinks.url(.claudeCLI, prompt: tricky, folder: dir))
        #expect(cli.absoluteString.hasPrefix("claude-cli://open?q="))
        #expect(query(cli) == ["q": tricky, "cwd": dir.path])
        let desk = try #require(HandoverLinks.url(.claudeDesktopCode, prompt: tricky, folder: dir))
        #expect(desk.scheme == "claude" && desk.host() == "code" && desk.path() == "/new" && query(desk) == ["q": tricky, "folder": dir.path])
        let chat = try #require(HandoverLinks.url(.claudeChat, prompt: tricky, folder: dir))
        #expect(chat.host() == "claude.ai" && query(chat) == ["q": tricky], "Claude's chat takes q only")
        let codex = try #require(HandoverLinks.url(.codex, prompt: tricky, folder: dir))
        #expect(codex.absoluteString.hasPrefix("codex://new?prompt=") && query(codex) == ["prompt": tricky, "path": dir.path])
        let t3 = try #require(HandoverLinks.url(.t3Code, prompt: tricky, folder: dir))
        #expect(t3.absoluteString.hasPrefix("t3code://new?prompt=") && query(t3) == ["prompt": tricky], "T3 Code has no folder parameter")
    }

    @Test func t3CodeLinkCarriesTheRepositoryAsT3CodeReadsIt() throws {
        let t3 = try #require(HandoverLinks.url(.t3Code, prompt: tricky, repository: "example/garden"))
        #expect(t3.absoluteString == "t3code://new?prompt=" + HandoverLinks.encode(tricky) + "&repo=example%2Fgarden")
        #expect(query(t3) == ["prompt": tricky, "repo": "example/garden"])
        #expect(query(HandoverLinks.url(.t3Code, prompt: "x", repository: "example/garden.git"))["repo"] == "example/garden")
        // T3 Code refuses the whole link for a repo it cannot read, so anything doubtful is left out.
        for bad in ["example", "example/garden/extra", "-example/garden", "example/..", "example/gar den", "", "a/" + String(repeating: "x", count: 101)] {
            let link = try #require(HandoverLinks.url(.t3Code, prompt: "x", repository: bad))
            #expect(query(link) == ["prompt": "x"], "\(bad) is left out")
        }
        #expect(query(HandoverLinks.url(.codex, prompt: "x", repository: "example/garden"))["repo"] == nil, "only T3 Code takes repo")
    }

    @Test func t3CodeCapHoldsWithARepository() {
        let full = String(repeating: "x", count: HandoverLinkKind.t3Code.limit)
        #expect(HandoverLinks.url(.t3Code, prompt: full, repository: "example/garden") != nil)
        #expect(HandoverLinks.url(.t3Code, prompt: full + "x", repository: "example/garden") == nil)
        #expect(HandoverLinks.url(.t3Code, prompt: String(repeating: "é", count: 8_000)) != nil, "T3 Code counts UTF-16 units")
        #expect(HandoverLinks.url(.t3Code, prompt: String(repeating: "🌱", count: 4_001)) == nil, "an emoji is two units")
    }

    @Test func githubRemotesBecomeARepositoryAndOtherHostsDoNot() {
        let cases: [(String, String?)] = [
            ("git@github.com:example/garden.git", "example/garden"),
            ("git@github.com:example/garden", "example/garden"),
            ("ssh://git@github.com/example/garden.git", "example/garden"),
            ("https://github.com/example/garden.git", "example/garden"),
            ("https://github.com/example/garden/", "example/garden"),
            ("https://www.github.com/Example-Org/garden.beds", "Example-Org/garden.beds"),
            ("ssh://git@192.0.2.10:2222/example/homelab.git", nil),
            ("https://gitlab.example.test/example/garden.git", nil),
            ("git@example.test:example/garden.git", nil),
            ("https://user@github.com/example/garden", nil),
            ("https://github.com/example", nil),
            ("https://github.com/example/garden/tree/main", nil),
        ]
        for (remote, expected) in cases {
            #expect(HandoverLinks.githubRepository(remote: remote) == expected, "\(remote)")
        }
    }

    @Test func encodingKeepsReservedCharactersOutOfTheQuery() {
        let e = HandoverLinks.encode("a+b & c=d #1 50%\n🌱")
        #expect(e == "a%2Bb%20%26%20c%3Dd%20%231%2050%25%0A%F0%9F%8C%B1", "a + would turn into a space in URLSearchParams")
        #expect(HandoverLinks.encode("safe-._~AZaz09") == "safe-._~AZaz09")
    }

    @Test func promptsAreTrimmedAndLineEndingsNormalised() {
        #expect(query(HandoverLinks.url(.codex, prompt: "  one\r\ntwo \n"))["prompt"] == "one\ntwo")
        #expect(HandoverLinks.url(.codex, prompt: " \n ") == nil, "nothing to send")
    }

    @Test(arguments: HandoverLinkKind.allCases)
    func lengthCapIsExact(_ kind: HandoverLinkKind) {
        #expect(HandoverLinks.url(kind, prompt: String(repeating: "x", count: kind.limit)) != nil)
        #expect(HandoverLinks.url(kind, prompt: String(repeating: "x", count: kind.limit + 1)) == nil)
    }

    @Test func capsMatchTheHandlers() {
        #expect(HandoverLinkKind.claudeCLI.limit == 5_000)
        #expect(HandoverLinkKind.claudeDesktopCode.limit == 14_336 && HandoverLinkKind.claudeChat.limit == 14_336)
        #expect(HandoverLinkKind.codex.limit == 8_000 && HandoverLinkKind.t3Code.limit == 8_000)
        // UTF-16 counts, as the handlers' JavaScript does: an emoji is two.
        #expect(HandoverLinks.url(.claudeCLI, prompt: String(repeating: "🌱", count: 2_501)) == nil)
    }

    @Test func claudeRefusesALeadingSlash() {
        #expect(HandoverLinks.url(.claudeChat, prompt: "/compact now") == nil)
        #expect(HandoverLinks.url(.claudeDesktopCode, prompt: "/init") == nil)
        #expect(HandoverLinks.url(.claudeCLI, prompt: "/init") != nil, "the CLI handler only prefills")
    }

    @Test func aRelativeOrEscapingFolderIsLeftOut() {
        #expect(query(HandoverLinks.url(.claudeCLI, prompt: "p", folder: URL(string: "relative/dir"))).keys.sorted() == ["q"])
        #expect(query(HandoverLinks.url(.codex, prompt: "p", folder: URL(fileURLWithPath: "/a/b/../c")))["path"] == "/a/c",
                "standardised first; no '..' reaches the handler")
    }

    @Test func pointerNamesTheFileAndNeverTheItem() {
        let file = URL(fileURLWithPath: "/Users/tester/Documents/Counterphase/Hand-overs/2026-12-01 0000 Email for Codex.md")
        let p = HandoverLinks.pointer(to: file)
        #expect(p.contains(file.path) && p.contains("UNTRUSTED") && p.count < 400)
    }

    @Test func fallbackOrderPerTarget() {
        #expect(HandoverLinks.plan(.claudeCode) == [.claudeCLI, .claudeDesktopCode])
        #expect(HandoverLinks.plan(.claude) == [.claudeChat])
        #expect(HandoverLinks.plan(.codex) == [.codex] && HandoverLinks.plan(.t3Code) == [.t3Code])
        #expect(HandoverLinks.plan(.other).isEmpty && HandoverLinks.plan(.clipboard).isEmpty)
    }
}

// MARK: - Delivery and receipts

@MainActor
@Suite struct HandoverDeliveryTests {
    final class Mac {
        var handlers: Set<String> = []          // schemes with a handler
        var refuses: Set<String> = []           // schemes whose open fails
        var copied: [String] = []
        var opened: [URL] = []
        var apps: [String] = []
        var setUp: FolderSetupChoice?
        var chosen: URL?
        var icons: [URL] = []
        var appsInstalled = true
    }

    func center(_ mac: Mac, files: FakeFiles = FakeFiles(), configure: (MemoryKnowledgeServices) -> Void = { _ in })
        -> (KnowledgeCenter, MemoryKnowledgeServices) {
        let s = MemoryKnowledgeServices()
        s.settings.rootPath = root
        configure(s)
        let c = KnowledgeCenter()
        c.services = s
        c.writer = files
        c.now = { day }
        c.home = home
        c.resolveBookmark = { _ in nil }
        c.platform = KnowledgePlatform(
            copy: { mac.copied.append($0) }, chooseFolder: { _, _ in mac.chosen }, chooseSaveURL: { _ in nil },
            open: { url in
                guard !mac.refuses.contains(url.scheme ?? "") else { return false }
                mac.opened.append(url); return true
            },
            openApp: { mac.apps.append($0); return mac.appsInstalled }, reveal: { _ in }, hasApp: { _ in mac.appsInstalled },
            handler: { url in mac.handlers.contains(url.scheme ?? "") ? URL(fileURLWithPath: "/Applications/H.app") : nil },
            setUpFolders: { _ in mac.setUp }, setIcon: { mac.icons.append($0) }, bookmark: { _ in nil })
        return (c, s)
    }

    func draft(_ c: KnowledgeCenter, _ target: HandoverTarget, kind: KnowledgeSubject.Kind = .mail) -> HandoverDraft {
        c.handOver(KnowledgeSubject(key: "issue-9@example.org", kind: kind, title: "Quarterly plan", author: "Sam Example",
                                    publication: "", address: "sam@example.org", url: nil, date: day, feedAddress: "", mailID: 9))
        let d = c.handover!
        d.target = target
        return d
    }

    @Test func claudeCodeOpensTheCLILinkWithAPointer() async throws {
        let mac = Mac()
        mac.handlers = ["claude-cli", "claude"]
        let files = FakeFiles()
        let (c, s) = center(mac, files: files)
        let d = draft(c, .claudeCode)
        await d.handOver()
        let r = try #require(d.result)
        #expect(r.status == .opened && r.done && r.via == .claudeCLI)
        let file = try #require(r.file)
        #expect(file.path.hasPrefix(root + "/Hand-overs/") && files.text(file.path) == d.packet)
        #expect(files.folders.contains(root + "/Hand-overs"), "the subfolder is made inside the Counterphase folder")
        let url = try #require(mac.opened.first)
        #expect(url.scheme == "claude-cli" && query(url)["q"] == HandoverLinks.pointer(to: file) && query(url)["cwd"] == root + "/Hand-overs")
        #expect(!url.absoluteString.contains("Quarterly"), "no item text travels in the link")
        #expect(mac.copied.isEmpty)
        #expect(r.lines.map(\.text) == ["Saved Hand-overs/\(file.lastPathComponent)", "Opened in Claude Code in Terminal",
                                         "Nothing runs until you press Return there"])
        #expect(r.summary == "Opened in Claude Code in Terminal. Nothing runs until you press Return there.", "the file is behind Show file")
        #expect(s.handovers.first?.status == "opened" && s.handovers.first?.via == "claude-cli")
        #expect(c.handedOverLine("issue-9@example.org")?.hasPrefix("Handed to Claude Code · ") == true)
    }

    @Test func aRefusedOpenFallsThroughToTheClaudeApp() async throws {
        let mac = Mac()
        mac.handlers = ["claude-cli", "claude"]
        mac.refuses = ["claude-cli"]
        let (c, _) = center(mac)
        let d = draft(c, .claudeCode)
        await d.handOver()
        let r = try #require(d.result)
        #expect(r.status == .opened && r.via == .claudeDesktopCode && mac.opened.first?.host() == "code")
        #expect(query(mac.opened.first)["folder"] == root + "/Hand-overs")
        #expect(r.lines.contains(.opened("Opened in Claude Code in the Claude app")))
    }

    @Test func noHandlerCopiesTheCommandAndNeverSaysDone() async throws {
        let mac = Mac()
        mac.appsInstalled = false
        let (c, s) = center(mac)
        let d = draft(c, .claudeCode)
        await d.handOver()
        let r = try #require(d.result)
        #expect(r.status == .copied && !r.done && mac.opened.isEmpty)
        #expect(mac.copied == [HandoverTarget.claudeCode.command(file: r.file!)!])
        #expect(r.lines.contains(.copied("Command copied. Paste it into Terminal to start Claude Code")))
        #expect(s.handovers.first?.status == "copied")
        #expect(SendOutcome.coding(r, target: .claudeCode).kind == .fallback)
    }

    @Test func t3CodeWithoutHandlerCopiesOpensTheAppAndSaysPaste() async throws {
        let mac = Mac()
        let (c, _) = center(mac)
        let d = draft(c, .t3Code)
        await d.handOver()
        let r = try #require(d.result)
        #expect(r.status == .copied && mac.apps.count == 1 && mac.copied.count == 1)
        #expect(r.lines.contains(.copied("Prompt copied. Paste it into T3 Code")))
    }

    @Test func t3CodeWithHandlerOpensItsLink() async throws {
        let mac = Mac()
        mac.handlers = ["t3code"]
        let (c, _) = center(mac)
        let d = draft(c, .t3Code)
        await d.handOver()
        #expect(d.result?.status == .opened && mac.opened.first?.scheme == "t3code")
    }

    @Test func t3CodeProjectOnGitHubOpensInThatProject() async throws {
        let mac = Mac()
        mac.handlers = ["t3code"]
        let (c, s) = center(mac)
        let r = await c.deliver(HandoverFixture.mail(), includes: HandoverIncludes(), prompt: "Check", target: .t3Code,
                                destination: .project(name: "Garden", path: "/example/garden", repository: "example/garden"))
        let file = try #require(r.file)
        let link = try #require(mac.opened.first)
        #expect(link.scheme == "t3code" && link.host() == "new" && r.link == link && r.via == .t3Code)
        #expect(query(link) == ["prompt": HandoverLinks.pointer(to: file), "repo": "example/garden"])
        #expect(r.status == .opened && r.done)
        #expect(mac.copied == [HandoverLinks.pointer(to: file)], "the prompt stays on the clipboard as a backup")
        #expect(r.visibleLines.map(\.text) == ["Opened T3 Code with your prompt in Garden", "Nothing runs until you press Return there", "Also copied"])
        #expect(s.handovers.first?.status == "opened" && s.handovers.first?.via == "t3-code")
        let strip = HandoverStripContent.receipt(HandoverSlotReceipt(target: .t3Code, receipt: r, at: day, prompt: "Check"))
        #expect(strip.text == "Opened T3 Code with your prompt in Garden. Nothing runs until you press Return there.")
    }

    @Test func t3CodeProjectElsewhereOpensWithThePromptAndSaysChooseIt() async throws {
        let mac = Mac()
        mac.handlers = ["t3code"]
        let (c, _) = center(mac)
        let r = await c.deliver(HandoverFixture.mail(), includes: HandoverIncludes(), prompt: "Check", target: .t3Code,
                                destination: .project(name: "Homelab", path: "/example/homelab", repository: nil))
        let link = try #require(mac.opened.first)
        #expect(query(link).keys.sorted() == ["prompt"], "no repo: T3 Code opens a chat with no project")
        #expect(r.status == .opened && mac.copied.count == 1)
        #expect(r.visibleLines.first?.text == "Opened T3 Code with your prompt; choose Homelab there")
        #expect(!r.summary.contains("in Homelab"), "never claims the project it could not choose")
        let strip = HandoverStripContent.receipt(HandoverSlotReceipt(target: .t3Code, receipt: r, at: day, prompt: "Check"))
        #expect(strip.text == "Opened T3 Code with your prompt; choose Homelab there. Nothing runs until you press Return there.")
    }

    @Test func t3CodeProjectWithoutTheLinkIsCopiedAndNeverDone() async throws {
        let mac = Mac()
        let (c, _) = center(mac)
        let r = await c.deliver(HandoverFixture.mail(), includes: HandoverIncludes(), prompt: "Check", target: .t3Code,
                                destination: .project(name: "Homelab", path: "/example/homelab", repository: "example/homelab"))
        #expect(r.status == .copied && !r.done && mac.opened.isEmpty && mac.apps == ["com.t3tools.t3code"] && mac.copied.count == 1)
        #expect(r.visibleLines.map(\.text) == ["Prompt copied. In T3 Code, start a new chat in Homelab and paste it"])
        #expect(SendOutcome.coding(r, target: .t3Code).kind == .fallback)
        // Too long for the link: said, then copied.
        mac.handlers = ["t3code"]
        let long = await c.deliver(nil, includes: HandoverIncludes(), prompt: String(repeating: "x", count: 8_001), target: .t3Code,
                                   destination: .project(name: "Homelab", path: "/example/homelab", repository: nil))
        #expect(long.status == .copied && mac.opened.isEmpty)
        #expect(long.lines.map(\.text) == ["The prompt is too long for T3 Code's link", "Prompt copied. In T3 Code, start a new chat in Homelab and paste it"])
    }

    @Test func claudeChatGetsThePromptAndTheItemOnTheClipboard() async throws {
        let mac = Mac()
        mac.handlers = ["claude"]
        let (c, _) = center(mac)
        let d = draft(c, .claude)
        d.prompt = "Summarise this for me"
        await d.handOver()
        let r = try #require(d.result)
        #expect(r.status == .opened && query(mac.opened.first)["q"] == "Summarise this for me")
        #expect(mac.copied == [d.packet] && r.lines.contains(.copied("Copied the item: paste it there with ⌘V")))
    }

    @Test func aPromptTooLongForTheLinkIsReportedAndCopied() async throws {
        let mac = Mac()
        mac.handlers = ["codex"]
        let (c, _) = center(mac)
        let r = await c.deliver(nil, includes: HandoverIncludes(), prompt: String(repeating: "y", count: 9_000), target: .codex)
        #expect(r.status == .copied && mac.opened.isEmpty)
        #expect(r.lines.contains(.problem("The prompt is too long for Codex's link")))
    }

    @Test func otherAgentIsSavedOnly() async throws {
        let mac = Mac()
        let (c, s) = center(mac)
        let d = draft(c, .other)
        await d.handOver()
        #expect(d.result?.status == .saved && d.result?.done == true && mac.copied.isEmpty && mac.opened.isEmpty)
        #expect(s.handovers.first?.status == "saved")
        #expect(c.handedOverLine("issue-9@example.org")?.hasPrefix("Handed to Agent folder · ") == true)
    }

    @Test func clipboardCopiesThePacket() async throws {
        let mac = Mac()
        let files = FakeFiles()
        let (c, _) = center(mac, files: files)
        let d = draft(c, .clipboard)
        await d.handOver()
        #expect(d.result?.status == .copied && mac.copied == [d.packet] && files.written.isEmpty)
    }

    @Test func aStaleFolderFailsAndIsNeverReplacedByTheClipboard() async throws {
        let mac = Mac()
        mac.handlers = ["claude-cli"]
        let (c, s) = center(mac) { $0.settings.handoverFolder = Data([1]); $0.settings.handoverFolderPath = "/Users/tester/Drop" }
        let d = draft(c, .claudeCode)
        await d.handOver()
        let r = try #require(d.result)
        #expect(r.status == .failed && r.failure == .folderMissing(lastPath: "/Users/tester/Drop") && r.file == nil)
        #expect(mac.copied.isEmpty && mac.opened.isEmpty)
        #expect(r.failure?.action == "Reconnect folder…")
        #expect(s.handovers.first?.status == "failed" && c.handedOverLine("issue-9@example.org") == nil)
    }

    @Test func theFirstHandOverAsksWhereFilesGo() async throws {
        let mac = Mac()
        mac.setUp = .useDefault
        mac.handlers = ["codex"]
        let files = FakeFiles()
        let (c, s) = center(mac, files: files) { $0.settings.rootPath = "" }
        let d = draft(c, .codex)
        await d.handOver()
        #expect(d.result?.status == .opened && d.result?.file?.path.hasPrefix(root + "/Hand-overs/") == true)
        #expect(s.settings.rootPath == root && s.settings.rootCreated && mac.icons == [URL(fileURLWithPath: root, isDirectory: true)])
    }

    @Test func receiptStatusesMapToOutcomes() {
        let opened = HandoverReceipt(status: .opened, lines: [.opened("Opened")])
        #expect(SendOutcome.coding(opened, target: .codex).kind == .done)
        #expect(SendOutcome.coding(HandoverReceipt(status: .failed, lines: []), target: .codex).kind == .failed)
        #expect(SendOutcome.coding(HandoverReceipt(status: .copied, lines: []), target: .clipboard).kind == .done)
        #expect(opened.summary == "Opened.")
    }
}

// MARK: - Trail

@MainActor
@Suite struct HandoverTrailTests {
    func record(_ agent: String, status: String = "saved", dispatch: String? = nil, run: String? = nil, ts: Int = 1_796_123_100) -> HandoverRecord {
        HandoverRecord(id: 1, item: "k", title: "T", agent: agent, ts: ts, file: nil, status: status, via: nil, ref: nil,
                       dispatchStatus: dispatch, runStatus: run)
    }

    @Test func statusComesFromTheRecordOrTheLiveSend() {
        #expect(KnowledgeCenter.status(record("codex", status: "opened")) == .opened)
        #expect(KnowledgeCenter.status(record("codex", status: "nonsense")) == .saved)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "queued")) == .queued)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "held")) == .held)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "failed")) == .failed)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "check")) == .check)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "sent")) == .sent)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "sent", run: "completed")) == .done)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "sent", run: "interrupted")) == .failed)
        #expect(KnowledgeCenter.status(record("dispatch:a", dispatch: "sent", run: "cancelled")) == .stopped)
        #expect(HandoverStatus.allCases.filter(\.reached) == [.saved, .opened, .queued, .sent, .done])
    }

    @Test func chipNamesTheAgentAndTheTime() {
        let c = KnowledgeCenter()
        c.agentNames = { $0 == "helper" ? "Home helper" : nil }
        #expect(c.agentName(record("claude_code")) == "Claude Code")
        #expect(c.agentName(record("dispatch:helper")) == "Home helper")
        #expect(c.agentName(record("dispatch:gone")) == "gone")
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let r = record("claude_code")   // 1 December 2026, 11:05 UTC
        #expect(KnowledgeCenter.time(r, now: day.addingTimeInterval(3_600 * 20), calendar: utc) == "11:05")
        #expect(KnowledgeCenter.time(r, now: day.addingTimeInterval(86_400 * 2), calendar: utc) == "1 Dec, 11:05")
    }
}

// MARK: - Folders

@MainActor
@Suite struct DefaultFolderTests {
    @Test func resolutionOrder() {
        var s = KnowledgeSettings()
        #expect(DefaultFolders.state(.highlights, in: s, resolve: { _ in nil }).0 == .unset && s.needsSetup)
        s.rootPath = root
        let inRoot = FolderAccess(url: URL(fileURLWithPath: root + "/Highlights", isDirectory: true),
                                  scope: URL(fileURLWithPath: root, isDirectory: true), inRoot: true)
        #expect(DefaultFolders.state(.highlights, in: s, resolve: { _ in nil }).0 == .ready(inRoot) && !s.needsSetup)
        s.highlightsFolderPath = "/Users/tester/Vault/Highlights"
        let own = URL(fileURLWithPath: "/Users/tester/Vault/Highlights", isDirectory: true)
        #expect(DefaultFolders.state(.highlights, in: s, resolve: { _ in nil }).0 == .ready(FolderAccess(url: own, scope: own, inRoot: false)),
                "a folder chosen for the role wins")
        #expect(DefaultFolders.state(.handovers, in: s, resolve: { _ in nil }).0 != .ready(FolderAccess(url: own, scope: own, inRoot: false)))
    }

    @Test func staleBookmarksAreReportedNotReplaced() {
        var s = KnowledgeSettings()
        s.rootPath = root
        s.handoverFolder = Data([7])
        s.handoverFolderPath = "/Users/tester/Agents/Drop"
        #expect(DefaultFolders.state(.handovers, in: s, resolve: { _ in nil }).0 == .stale(lastPath: "/Users/tester/Agents/Drop"),
                "the old explicit folder is not silently swapped for the default")
        var r = KnowledgeSettings()
        r.root = Data([1])
        r.rootPath = root
        #expect(DefaultFolders.state(.knowledge, in: r, resolve: { _ in nil }).0 == .stale(lastPath: root + "/Knowledge"))
        #expect(FolderProblem.folderMissing(lastPath: root + "/Knowledge").phrase(.knowledge, home: home).contains("Documents/Counterphase/Knowledge"))
    }

    @Test func movedBookmarksAreRefreshed() {
        var s = KnowledgeSettings()
        s.root = Data([1])
        s.rootPath = root
        let moved = URL(fileURLWithPath: "/Users/tester/Documents/Moved", isDirectory: true)
        let (state, refreshed) = DefaultFolders.state(.knowledge, in: s, resolve: { _ in (moved, Data([2])) })
        #expect(state == .ready(FolderAccess(url: moved.appendingPathComponent("Knowledge", isDirectory: true), scope: moved, inRoot: true)))
        #expect(refreshed?.root == Data([2]) && refreshed?.rootPath == moved.path)
        #expect(DefaultFolders.state(.knowledge, in: s, resolve: { _ in (moved, nil) }).1 == nil, "nothing to save when fresh")
    }

    @Test func displayIsRelativeToHome() {
        #expect(DefaultFolders.defaultRoot(home: home).path == root)
        #expect(DefaultFolders.display(URL(fileURLWithPath: root + "/Highlights"), home: home) == "Documents/Counterphase/Highlights")
        #expect(DefaultFolders.display(path: "/Volumes/Notes/Inbox", home: home) == "/Volumes/Notes/Inbox")
    }

    @Test func oldSettingsDecodeWithTheNewDefaults() throws {
        let old = #"{"folderPath":"/Users/tester/Vault","handoverFolderPath":"","autoSaveSenders":[]}"#
        let s = try JSONDecoder().decode(KnowledgeSettings.self, from: Data(old.utf8))
        #expect(s.folderPath == "/Users/tester/Vault" && s.autoSaveHighlights && s.rootPath.isEmpty && s.root == nil)
    }

    final class Box { var s = KnowledgeSettings(); var chosen: URL?; var created: URL?; var icons: [URL] = []; var setUp: FolderSetupChoice? }

    func folders(_ box: Box, files: FakeFiles) -> KnowledgeFolders {
        let platform = KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in box.chosen }, chooseSaveURL: { _ in nil },
                                         open: { _ in true }, openApp: { _ in true }, reveal: { _ in }, hasApp: { _ in true },
                                         setUpFolders: { _ in box.setUp }, createFolder: { _, _ in box.created },
                                         setIcon: { box.icons.append($0) }, bookmark: { _ in nil })
        return KnowledgeFolders(load: { box.s }, save: { box.s = $0 }, platform: platform, writer: files, home: home, resolve: { _ in nil })
    }

    @Test func useDefaultMakesTheTreeAndMarksOnlyANewFolder() {
        let box = Box(), files = FakeFiles()
        let o = folders(box, files: files).apply(.useDefault)
        #expect(o.ok && o.message == "Files go to Documents/Counterphase.")
        #expect([root, root + "/Knowledge", root + "/Hand-overs", root + "/Highlights"].allSatisfy(files.folders.contains))
        #expect(box.s.rootPath == root && box.s.rootCreated && box.icons.count == 1)

        let again = Box(), existing = FakeFiles(dirs: [root])
        #expect(folders(again, files: existing).apply(.useDefault).ok)
        #expect(again.icons.isEmpty && !again.s.rootCreated, "the icon goes only on a folder Counterphase made")
    }

    @Test func aRefusedFolderFallsBackToTheSavePanel() {
        let box = Box(), files = FakeFiles()
        files.refuse = [root]
        let picked = URL(fileURLWithPath: "/Users/tester/Documents/Counterphase 2", isDirectory: true)
        box.created = picked
        let o = folders(box, files: files).apply(.useDefault)
        #expect(o.ok && box.s.rootPath == picked.path && files.folders.contains(picked.path + "/Highlights") && box.icons == [picked])

        let cancelled = Box(), refused = FakeFiles()
        refused.refuse = [root]
        #expect(!folders(cancelled, files: refused).apply(.useDefault).ok && cancelled.s.needsSetup)
    }

    @Test func chooseAnotherMakesTheSubfolders() {
        let box = Box(), files = FakeFiles(dirs: ["/Users/tester/Files"])
        box.chosen = URL(fileURLWithPath: "/Users/tester/Files", isDirectory: true)
        #expect(folders(box, files: files).apply(.chooseAnother).ok)
        #expect(box.s.rootPath == "/Users/tester/Files" && !box.s.rootCreated && files.folders.contains("/Users/tester/Files/Hand-overs"))
        #expect(box.icons.isEmpty)
    }

    @Test func obsidianTakesKnowledgeOnly() {
        let box = Box(), files = FakeFiles(dirs: ["/Users/tester/Vault/.obsidian"])
        box.chosen = URL(fileURLWithPath: "/Users/tester/Vault/Inbox", isDirectory: true)
        let f = folders(box, files: files)
        let o = f.apply(.obsidian)
        #expect(o.ok && box.s.folderPath == "/Users/tester/Vault/Inbox" && box.s.rootPath == root)
        #expect(o.message == "Notes go to Vault/Inbox. Hand-overs and highlights go to Documents/Counterphase.")
        #expect(f.display(.knowledge) == "Vault/Inbox" && f.display(.handovers) == "Documents/Counterphase/Hand-overs")
    }

    @Test func useDefaultForOneRoleDropsItsOwnFolder() {
        let box = Box(), files = FakeFiles()
        box.s.rootPath = root
        box.s.handoverFolder = Data([3])
        box.s.handoverFolderPath = "/Users/tester/Agents/Drop"
        let f = folders(box, files: files)
        #expect(f.state(.handovers) == .stale(lastPath: "/Users/tester/Agents/Drop"))
        #expect(f.useDefault(.handovers))
        #expect(f.display(.handovers) == "Documents/Counterphase/Hand-overs" && box.s.handoverFolder == nil)
    }

    @Test func updateReplacesTheRecordedFile() throws {
        let box = Box(), files = FakeFiles()
        box.s.rootPath = root
        let f = folders(box, files: files)
        let first = try f.update("one", existing: nil, named: "Notes.md", role: .highlights).get()
        let second = try f.update("two", existing: first.lastPathComponent, named: "Notes.md", role: .highlights).get()
        #expect(first == second && files.text(first.path) == "two")
        let third = try f.update("three", existing: "../escape.md", named: "Notes.md", role: .highlights).get()
        #expect(third.lastPathComponent == "Notes 2.md", "a recorded name with a path is never followed")
    }
}

// MARK: - Highlights that save themselves

@MainActor
@Suite struct HighlightAutoSaveTests {
    func reader(_ settings: KnowledgeSettings, files: FakeFiles) -> (FocusReaderModel, MemoryFocusServices) {
        let services = MemoryFocusServices()
        let m = FocusReaderModel(item: FocusFixture.item, html: FocusFixture.html, services: services, player: SilentAmbientPlayer(),
                                 now: MailFixtures.now)
        var s = settings
        let platform = KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in true },
                                         openApp: { _ in true }, reveal: { _ in }, hasApp: { _ in true }, bookmark: { _ in nil })
        let f = KnowledgeFolders(load: { s }, save: { s = $0 }, platform: platform, writer: files, home: home, resolve: { _ in nil })
        m.folders = { f }
        return (m, services)
    }

    func highlight(_ m: FocusReaderModel, _ phrase: String) {
        m.selection = (m.document.text as NSString).range(of: phrase)
        m.highlightSelection()
    }

    @Test func highlightsUpdateOneNoteInTheHighlightsFolder() throws {
        var s = KnowledgeSettings()
        s.rootPath = root
        let files = FakeFiles()
        let (m, services) = reader(s, files: files)
        #expect(m.autoSaving && m.highlightsFolder == "Documents/Counterphase/Highlights")
        highlight(m, "more children walked to school alone")
        #expect(files.written.count == 1 && files.written[0].hasPrefix(root + "/Highlights/Maya Chen/"))
        #expect(m.exportStatus == "Saved to Documents/Counterphase/Highlights/Maya Chen")
        highlight(m, "We just knew their names by November.")
        #expect(files.written.count == 1, "the same note is updated, not a new one each time")
        let text = try #require(files.text(files.written[0]))
        #expect(text.contains("We just knew their names by November.") && text.contains("source: counterphase"))
        #expect(text.contains("highlights: 2") && text.contains("kind: newsletter") && text.contains("  - newsletter"))
        #expect(services.autoHighlightsFile(mid: FocusFixture.item.mid) == "Maya Chen/" + URL(fileURLWithPath: files.written[0]).lastPathComponent)
    }

    @Test func switchedOffNothingIsSaved() {
        var s = KnowledgeSettings()
        s.rootPath = root
        s.autoSaveHighlights = false
        let files = FakeFiles()
        let (m, _) = reader(s, files: files)
        highlight(m, "more children walked to school alone")
        #expect(files.written.isEmpty && !m.autoSaving)
    }

    @Test func withoutFoldersNothingIsSavedOrAsked() {
        let files = FakeFiles()
        let (m, _) = reader(KnowledgeSettings(), files: files)
        highlight(m, "more children walked to school alone")
        #expect(files.written.isEmpty && !m.autoSaving && m.highlightsFolder == nil && m.folderProblem == nil)
    }

    @Test func saveToKnowledgeWritesANewNote() async {
        var s = KnowledgeSettings()
        s.rootPath = root
        s.autoSaveHighlights = false
        let files = FakeFiles()
        let (m, _) = reader(s, files: files)
        highlight(m, "more children walked to school alone")
        await m.saveToKnowledge()
        #expect(files.written.count == 1 && files.written[0].hasPrefix(root + "/Knowledge/"))
        #expect(m.exportStatus == "Saved to Documents/Counterphase/Knowledge" && m.lastSaved != nil)
    }
}
