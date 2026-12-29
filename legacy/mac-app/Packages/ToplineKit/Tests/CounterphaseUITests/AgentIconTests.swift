// Agent icons (Agents/AgentIcons.swift): custom, then the agent's app, then a monogram with a stable colour; an
// uninstalled app falls back to the monogram. Synthetic names and fake app paths only.

import AppKit
import Foundation
import Testing
@testable import CounterphaseUI
import CounterphaseDispatch
import CounterphaseStore

@MainActor
@Suite struct AgentIconTests {
    static let claudeApp = URL(fileURLWithPath: "/Applications/Claude.app")
    static let ghostty = URL(fileURLWithPath: "/Applications/Ghostty.app")
    static let claudeCode = AgentIconSpec(key: "claudecode", name: "Claude Code", apps: [.claude], host: "com.mitchellh.ghostty")
    static let muse = AgentIconSpec(key: "muse", name: "Muse", reach: .email)

    func resolve(_ spec: AgentIconSpec, custom: AgentIconChoice? = nil, images: Set<String> = [],
                 apps: [AgentApp: URL] = [:], hosts: [String: URL] = [:]) -> AgentIconSource {
        AgentIconResolver.resolve(spec, custom: custom,
                                  image: { images.contains($0) ? URL(fileURLWithPath: "/tmp/icons/\($0)") : nil },
                                  app: { apps[$0] }, host: { hosts[$0] })
    }

    @Test func customThenAppThenMonogram() {
        let apps: [AgentApp: URL] = [.claude: Self.claudeApp]
        #expect(resolve(Self.claudeCode, custom: .emoji("🦊"), apps: apps) == .emoji("🦊"))
        #expect(resolve(Self.claudeCode, custom: .image("cc.png"), images: ["cc.png"], apps: apps) == .image(URL(fileURLWithPath: "/tmp/icons/cc.png")))
        #expect(resolve(Self.claudeCode, custom: .image("gone.png"), apps: apps) == .app(Self.claudeApp), "a missing image falls through")
        #expect(resolve(Self.claudeCode, apps: apps) == .app(Self.claudeApp))
        #expect(resolve(Self.muse) == .monogram(initials: "M", hue: AgentIconResolver.hue("Muse"), reach: .email))
        #expect(resolve(Self.muse, custom: .emoji("  ")) == AgentIconResolver.monogram(Self.muse), "an empty emoji is Automatic")
    }

    @Test func claudeCodeWithoutClaudeWearsItsHostThenItsInitials() {
        #expect(resolve(Self.claudeCode, hosts: ["com.mitchellh.ghostty": Self.ghostty]) == .app(Self.ghostty))
        #expect(resolve(Self.claudeCode) == .monogram(initials: "CC", hue: AgentIconResolver.hue("Claude Code"), reach: nil))
        // Only Claude Code borrows its host's icon.
        let codex = AgentIconSpec(key: "codex", name: "Codex", apps: [.codex], host: "com.mitchellh.ghostty")
        #expect(resolve(codex, hosts: ["com.mitchellh.ghostty": Self.ghostty]) == AgentIconResolver.monogram(codex))
    }

    @Test func antigravityWearsItsAppThenItsTerminalThenItsInitials() {
        let agy = AgentIconSpec(key: "antigravitycli", name: "Antigravity CLI", apps: [.antigravity], host: "com.mitchellh.ghostty")
        let app = URL(fileURLWithPath: "/Applications/Antigravity.app")
        #expect(resolve(agy, apps: [.antigravity: app], hosts: ["com.mitchellh.ghostty": Self.ghostty]) == .app(app))
        #expect(resolve(agy, hosts: ["com.mitchellh.ghostty": Self.ghostty]) == .app(Self.ghostty))
        #expect(resolve(agy) == AgentIconResolver.monogram(agy))
        #expect(AgentApp.antigravity.pick([(app, "Antigravity")]) == app)
        #expect(AgentApp.antigravity.pick([(URL(fileURLWithPath: "/Applications/Gemini.app"), "Gemini")]) == nil)
    }

    @Test func theColourIsStablePerAgent() {
        #expect(AgentIconResolver.hue("Muse") == AgentIconResolver.hue("Muse"))
        #expect(AgentIconResolver.hue("Muse") == AgentIconResolver.hue(" muse "), "case and spacing don't change it")
        #expect(AgentIconResolver.hue("Hermes") != AgentIconResolver.hue("Muse"))
        #expect((0..<360).contains(AgentIconResolver.hue("A very long agent name, with punctuation!")))
    }

    @Test func anUninstalledAppFallsBackToTheMonogram() {
        let icons = AgentIcons()
        var installed = true
        icons.findApp = { $0 == .claude && installed ? Self.claudeApp : nil }
        icons.findHost = { _ in nil }
        #expect(icons.source(Self.claudeCode) == .app(Self.claudeApp))
        installed = false
        #expect(icons.source(Self.claudeCode) == .app(Self.claudeApp), "cached until the apps are looked up again")
        icons.refreshApps()
        #expect(icons.source(Self.claudeCode) == AgentIconResolver.monogram(Self.claudeCode))
    }

    @Test func chatGPTIsPickedByNameNeverCodex() {
        let codex = (url: URL(fileURLWithPath: "/Applications/Codex.app"), name: "Codex")
        let chat = (url: URL(fileURLWithPath: "/Applications/ChatGPT.app"), name: "ChatGPT")
        #expect(AgentApp.chatGPT.pick([codex, chat]) == chat.url)
        #expect(AgentApp.chatGPT.pick([codex]) == nil)
        #expect(AgentApp.codex.pick([chat]) == nil, "ChatGPT.app answering com.openai.codex is not Codex: monogram")
        #expect(AgentApp.codex.pick([chat, codex]) == codex.url)
        let t3 = (url: URL(fileURLWithPath: "/Applications/T3 Code (Beta).app"), name: "T3 Code (Beta)")
        #expect(AgentApp.t3Code.pick([t3]) == t3.url)
        let helper = (url: URL(fileURLWithPath: "/Applications/Claude Code Helper.app"), name: "Claude Code Helper")
        #expect(AgentApp.claude.pick([helper]) == nil, "a helper named otherwise is not the Claude app")
        let claude = (url: Self.claudeApp, name: "Claude")
        #expect(AgentApp.claude.pick([helper, claude]) == claude.url)
    }

    @Test func specsSayHowEachAgentReachesYou() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let hermes = AgentConnection(key: "hermes", name: "Hermes", known: .hermes,
                                     dispatch: [DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.test")!, created: now)])
        #expect(hermes.iconSpec.apps.isEmpty && hermes.iconSpec.reach == .runs)
        let codex = AgentConnection(key: "codex", name: "Codex", known: .codex)
        #expect(codex.iconSpec.apps == [.codex] && codex.iconSpec.reach == nil)
        let dots = MailAssistant(id: "a1", kind: .chatgptDots, name: "Dots", senders: ["dots@example.test"], created: now)
        #expect(dots.iconSpec.apps == [.chatGPT])
        #expect(AgentIconSpec.apps(known: .t3Code) == [.t3Code])
        #expect(AgentIconSpec.apps(known: .antigravity) == [.antigravity])
        #expect(AgentIconSpec.plain(key: "muse", name: "Muse", reach: .email).apps.isEmpty)
    }

    @Test func choicesAreSavedAndImagesKeptSmall() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "agent-icons-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let store = try CounterphaseStore(url: root.appending(path: "test.sqlite"))
        let icons = AgentIcons(folder: root.appending(path: "AgentIcons"))
        icons.findApp = { _ in nil }
        icons.load(from: store)
        #expect(icons.set("muse", .emoji("🦉")) == nil)
        let again = AgentIcons()
        again.load(from: store)
        #expect(again.choice("muse") == .emoji("🦉"), "kept in the settings, so it travels with them")

        // A 300 × 200 picture becomes a 128 px square in the icons folder.
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 300, pixelsHigh: 200, bitsPerSample: 8, samplesPerPixel: 4,
                                   hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let source = root.appending(path: "picture.png")
        try rep.representation(using: .png, properties: [:])!.write(to: source)
        #expect(icons.setImage("muse", from: source) == nil)
        guard case .image(let file)? = icons.choice("muse") else { Issue.record("no image chosen"); return }
        let saved = root.appending(path: "AgentIcons/\(file)")
        let img = try #require(NSBitmapImageRep(data: try Data(contentsOf: saved)))
        #expect(img.pixelsWide == 128 && img.pixelsHigh == 128)
        #expect(icons.source(Self.muse) == .image(saved))
        // Back to Automatic: the copy goes.
        icons.set("muse", nil)
        #expect(!FileManager.default.fileExists(atPath: saved.path))
        #expect(icons.source(Self.muse) == AgentIconResolver.monogram(Self.muse))
        // Not an image.
        let text = root.appending(path: "note.txt")
        try Data("hello".utf8).write(to: text)
        #expect(icons.setImage("muse", from: text) != nil)
    }

    @Test func emojiTakesOneEmojiOnly() {
        #expect(AgentIconResolver.emoji(" 🦊 fox") == "🦊")
        #expect(AgentIconResolver.emoji("👩‍💻") == "👩‍💻")
        #expect(AgentIconResolver.emoji("A") == nil)
        #expect(AgentIconResolver.emoji("1") == nil)
        #expect(AgentIconResolver.emoji("") == nil)
    }
}
