// R4 screenshots: the Agents tab's Personal agents group, the Brief with agent posts (a question, a digest, a merged
// mail, an alert), Settings → Agents → Personal agents with a key shown once and a waiting folder. Always checks
// rendering; writes PNGs only when COUNTERPHASE_R4_SNAPSHOTS names a folder. Fixtures are invented.

import Testing
import SwiftUI
import AppKit
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct R4PersonalSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_R4_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r4-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func agentsAndBrief(_ scheme: ColorScheme) throws {
        let shell = ShellModel.fixtures(tab: .agents)
        let personal = PersonalAgentsModel.fixtures()
        personal.expanded = ["hermes:morning-messages"]
        shell.agents.personal = personal
        try render("agents", scheme: scheme, size: CGSize(width: 1320, height: 1900), ShellView(model: shell))
        let brief = ShellModel.fixtures(tab: .brief)
        let personal2 = PersonalAgentsModel.fixtures(now: brief.brief.now())
        personal2.expanded = ["hermes:morning-messages"]
        brief.agents.personal = personal2
        brief.brief.personal = personal2
        try render("brief", scheme: scheme, size: CGSize(width: 1320, height: 2300), ShellView(model: brief))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settings(_ scheme: ColorScheme) async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        let root = FileManager.default.temporaryDirectory.appending(path: "r4-snap-\(UUID().uuidString)/posts")
        try FileManager.default.createDirectory(at: root.appending(path: "muse"), withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: root.appending(path: "muse/a.json"))
        try PersonalAgentFolders(posts: GrantedPath(path: root.path), out: GrantedPath(path: "/Users/reader/Agents/counterphase-out")).save(to: h.store)
        let m = h.model
        m.reload()
        m.pane = .agents
        m.personal.newName = "Hermes"
        m.addPersonalAgent()
        try h.store.saveAgentSeries(AgentSeriesSetting(agent: "hermes", series: "morning-messages", expected: "08:00"))
        m.reload()
        try render("settings", scheme: scheme, size: CGSize(width: 900, height: 1500), CounterphaseSettingsView(model: m))
    }
}
