// R3-B screenshots: Out there with the digest, "also in", already covered and budgets; Settings → Out there with a
// file feed, sites waiting for an OK, an OPML preview, newsletters and mutes. Always checks rendering; writes PNGs
// only when COUNTERPHASE_R3B_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseConfig
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct R3BSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_R3B_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r3b-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func outThere(_ scheme: ColorScheme) throws {
        let shell = ShellModel.fixtures(tab: .social)
        shell.syncLine = "synced 14:05"
        shell.social.expanded = ["budget"]
        try render("social", scheme: scheme, size: CGSize(width: 1320, height: 1500), ShellView(model: shell))
        let brief = ShellModel.fixtures(tab: .brief)
        brief.brief.worldNote = SocialModel.fixtures().briefLine
        try render("brief-world", scheme: scheme, size: CGSize(width: 1320, height: 1300), ShellView(model: brief))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settings(_ scheme: ColorScheme) async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        let store = h.store
        try await store.db.write { db in
            for (n, (list, name)) in [("Weekly Allotment <weekly.allotment.example.org>", "Weekly Allotment"),
                                      ("Town Notes <notes.town.example.net>", "Town Notes")].enumerated() {
                try db.execute(sql: "INSERT INTO message(mid, account, ts, from_name, from_addr, subject, list_id) VALUES (?, 'acct', 1779990000, ?, ?, 'Issue', ?)",
                               arguments: ["n\(n)@example.org", name, "hello@\(n).example.org", list])
                try db.execute(sql: """
                    INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid)
                    VALUES (last_insert_rowid(), 'acct', 'INBOX', 'inbox', 1, ?)
                    """, arguments: [n + 1])
            }
        }
        let feeds = FeedStore(store.db)
        let when = Date(timeIntervalSince1970: 1_780_000_000)
        try feeds.add(URL(string: "https://fernwood.example.org/feed")!, kind: .blog, title: "Fernwood Notes", now: when)
        try feeds.add(NewsletterMail.url(listID: "Weekly Allotment <weekly.allotment.example.org>"), kind: .newsletter, title: "Weekly Allotment", now: when)
        try feeds.syncFile([
            FeedSpec(url: "https://fernwood.example.org/feed", mode: .live, budgetPerWeek: 5),
            FeedSpec(url: "news.ycombinator.com", title: "Hacker News", minPoints: 300),
            FeedSpec(url: "https://shed.example.net/podcast.xml", title: "The Potting Shed", kind: "podcast", label: "Gardening"),
        ], now: when)
        try FeedStore.allow("fernwood.example.org", in: store)
        try feeds.mute(.domain, "loud.example.com", now: when)
        try feeds.mute(.keyword, "giveaway", now: when)
        let m = h.model
        m.reload()
        m.previewOPML(OPMLTests.sample)
        m.pane = .social
        try render("settings-social", scheme: scheme, size: CGSize(width: 900, height: 2100), CounterphaseSettingsView(model: m))
    }
}
