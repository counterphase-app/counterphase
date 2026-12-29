// R3-A screenshots: the Agents tab (Recent collapsed and open), the Brief's agents panel, Settings → Agents with the
// Codex and Claude Code folders and hooks. Always checks rendering; writes PNGs only when COUNTERPHASE_R3A_SNAPSHOTS
// names a folder. Fixtures are invented.

import Testing
import SwiftUI
import AppKit
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct R3ASnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_R3A_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r3a-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func agentsAndBrief(_ scheme: ColorScheme) throws {
        let size = CGSize(width: 1320, height: 1000)
        let shell = ShellModel.fixtures(tab: .agents)
        try render("agents", scheme: scheme, size: size, ShellView(model: shell))
        shell.agents.recentExpanded = true
        shell.agents.selectedID = "claude:s1"
        try render("agents-recent-open", scheme: scheme, size: CGSize(width: 1320, height: 1250), ShellView(model: shell))
        let brief = ShellModel.fixtures(tab: .brief)
        try render("brief-agents", scheme: scheme, size: CGSize(width: 1320, height: 1900), ShellView(model: brief))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settingsAgents(_ scheme: ColorScheme) async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        try AgentSourceSettings(t3: GrantedPath(path: "/Users/reader/.t3/userdata"), codex: GrantedPath(path: "/Users/reader/.codex"),
                                dropFolder: GrantedPath(path: "/Users/reader/Agents/status"),
                                repos: [GrantedPath(path: "/Users/reader/Code/garden-planner")])
            .save(to: h.store)
        let m = h.model
        m.reload()
        m.pane = .agents
        try render("settings-agents", scheme: scheme, size: CGSize(width: 900, height: 1500), CounterphaseSettingsView(model: m))
    }
}
