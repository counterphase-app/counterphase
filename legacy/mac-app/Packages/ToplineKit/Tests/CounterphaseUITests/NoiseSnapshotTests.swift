// Noise cancellation screenshots: an agent's card with "Quiet updates" open, the Feeds Messages section with the
// held count, and Settings → Feeds → Telegram messages as this build shows it (cannot connect; priority contacts).
// Always checks rendering; writes PNGs only when COUNTERPHASE_NOISE_SNAPSHOTS names a folder. Fixtures are invented.

import Testing
import SwiftUI
import AppKit
@testable import CounterphaseUI

@MainActor @Suite struct NoiseSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.padding(24).frame(width: size.width, height: size.height, alignment: .top)
            .background(scheme == .dark ? Color.black : Color.white)
            .counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_NOISE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("noise-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func agentDetail(_ scheme: ColorScheme) throws {
        let model = PersonalAgentsModel.fixtures()
        model.expanded = ["hermes:quiet"]
        let hermes = try #require(model.activeAgents.first { $0.id == "hermes" })
        #expect(model.quiet(of: "hermes").count == 2)
        try render("agent-detail", scheme: scheme, size: CGSize(width: 760, height: 560), PersonalAgentCard(model: model, agent: hermes))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func telegramSettings(_ scheme: ColorScheme) throws {
        let unavailable = TelegramConnection(client: UnavailableTelegramClient(), secrets: InMemoryTelegramSecrets(), store: nil)
        unavailable.alwaysShow(userID: 101, name: "Noor Halloway")
        unavailable.alwaysShow(userID: 102, name: "Tomas Reyna")
        try render("telegram-settings", scheme: scheme, size: CGSize(width: 760, height: 380),
                   TelegramSettingsCard(connection: unavailable, tint: .blue))
        try render("telegram-messages", scheme: scheme, size: CGSize(width: 900, height: 900),
                   TelegramMessagesSection(connection: TelegramConnection.fixture(), now: Date(timeIntervalSince1970: 1_780_000_000)))
    }
}
