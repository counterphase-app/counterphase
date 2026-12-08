// R3-C screenshots: Out there with the Messages section and Telegram and other feed items, the Brief's "Waiting on you",
// Settings → Out there with the Telegram cards (before and after sign-in). Always checks rendering; writes
// PNGs only when COUNTERPHASE_R3C_SNAPSHOTS names a folder. Invented data only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct R3CSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_R3C_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r3c-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    static func socialItems(now: Date) -> [SocialItem] {
        let h = { (x: Double) in now.addingTimeInterval(-x * 3600) }
        return [
            SocialItem(id: 1, feedID: 1, creator: "Garden Bulletin", title: "Seed swap moves to the library on Saturday.",
                       link: URL(string: "https://t.me/gardenbulletin/101"), published: h(2),
                       text: "Seed swap moves to the library on Saturday. Bring envelopes & labels.", kind: .post,
                       gist: "The seed swap is now at the library on Saturday; bring envelopes and labels.",
                       why: "Touches on gardening, one of your interests"),
            SocialItem(id: 2, feedID: 2, creator: "Fernwood Garden Club", title: "Raised beds after three winters: what rotted and what didn't",
                       link: URL(string: "https://social.example.org/@gardenclub/1"), published: h(7), text: "", kind: .post,
                       gist: "Untreated pine lasted two winters; larch and oak still sound after three.",
                       why: "New post from Fernwood Garden Club, an account you follow"),
            SocialItem(id: 3, feedID: 3, creator: "Local History Channel", title: "The canal that never opened",
                       link: URL(string: "https://video.example.org/watch/canal"), published: h(20), text: "", kind: .video,
                       why: "New video from Local History Channel, a channel you follow"),
        ]
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func outThereAndBrief(_ scheme: ColorScheme) throws {
        let shell = ShellModel.fixtures(tab: .social)
        let now = shell.social.now()
        shell.social.show(Self.socialItems(now: now), feeds: 3)
        let tg = TelegramConnection.fixture(now: now)
        shell.social.messages = tg
        try render("out-there-messages", scheme: scheme, size: CGSize(width: 1320, height: 1250), ShellView(model: shell))

        let brief = ShellModel.fixtures(tab: .brief)
        brief.brief.messagesWaiting = TelegramFixtures.snapshot(now: brief.brief.now()).waiting
        try render("brief-waiting", scheme: scheme, size: CGSize(width: 1320, height: 1500), ShellView(model: brief))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settings(_ scheme: ColorScheme) async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        let when = Date(timeIntervalSince1970: 1_780_000_000)
        let feeds = FeedStore(h.store.db)
        try feeds.add(URL(string: "https://fernwood.example.org/feed")!, kind: .blog, title: "Fernwood Notes", now: when)
        try feeds.add(ConnectionAddress.url(.telegramChannel, name: "gardenbulletin"), kind: .post, title: "Garden Bulletin", now: when)
        for host in ["fernwood.example.org", "t.me"] { try FeedStore.allow(host, in: h.store) }

        // Before: credentials to enter.
        let fresh = TelegramConnection(client: InMemoryTelegramClient(), secrets: InMemoryTelegramSecrets(), store: h.store, now: { when })
        fresh.apiIDDraft = "1234567"
        var s1 = h.services
        s1.telegram = fresh
        let m1 = SettingsModel(services: s1)
        m1.reload()
        m1.pane = .social
        try render("settings-out-there", scheme: scheme, size: CGSize(width: 900, height: 1250), CounterphaseSettingsView(model: m1))

        // After: signed in, read-only.
        var s2 = h.services
        s2.telegram = TelegramConnection.fixture(now: when)
        let m2 = SettingsModel(services: s2)
        m2.reload()
        m2.pane = .social
        try render("settings-out-there-signed-in", scheme: scheme, size: CGSize(width: 900, height: 1150), CounterphaseSettingsView(model: m2))
    }
}
