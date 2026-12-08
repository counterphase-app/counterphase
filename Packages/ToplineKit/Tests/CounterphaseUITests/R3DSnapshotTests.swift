// R3-D screenshots of Settings → Out there as Sources, in all four themes (Light, Graphite, Black, Mocha): the card
// grid with a site waiting for an OK, the Feeds section with an OPML preview and batch consent, Mastodon with a
// following import, and Topics. Always checks rendering; writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseConfig
@testable import CounterphaseUI

@MainActor @Suite struct R3DSnapshotTests {
    func write<V: View>(_ name: String, _ view: V, theme: MailPolishSnapshotTests.Theme, height: CGFloat) throws {
        let content = view
            .counterphaseTheme()
            .environment(\.colorScheme, theme == .light ? .light : .dark)
            .environment(\.apDarkStyle, theme == .graphite ? .graphite : theme == .mocha ? .mocha : .black)
            .environment(\.apStaticRendering, true)
            .frame(width: 900, height: height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == 1800)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("sources-\(name)-\(theme.rawValue).png"))
    }

    func model() throws -> SettingsModel {
        let h = try SettingsHarness()
        let feeds = FeedStore(h.store.db)
        try feeds.add(URL(string: "https://fernwood.example.org/feed")!, kind: .blog, title: "Fernwood Notes", now: h.now)
        try feeds.add(URL(string: "https://social.example/@ada.rss")!, kind: .post, title: "@ada@social.example", now: h.now)
        try feeds.add(URL(string: "https://news.google.com/rss/search?q=heat%20pumps&hl=en-GB&gl=GB&ceid=GB:en")!, kind: .topic, title: "heat pumps", now: h.now)
        try feeds.add(HackerNews.topStories, kind: .hackernews, title: "Hacker News", now: h.now)
        try FeedStore.allow(hosts: ["fernwood.example.org", "news.google.com", HackerNews.host], in: h.store)
        let m = h.model
        m.reload()
        m.pane = .social
        return m
    }

    @Test(arguments: MailPolishSnapshotTests.Theme.allCases)
    func sources(_ theme: MailPolishSnapshotTests.Theme) throws {
        let m = try model()
        try write("grid", CounterphaseSettingsView(model: m), theme: theme, height: 1100)

        m.previewOPML(Data(R3DOPMLTests.feedly.utf8), name: "feedly.opml")
        m.updateImport { $0.hostsTicked = ["shed.example.net"] }
        try write("feeds-import", CounterphaseSettingsView(model: m), theme: theme, height: 1400)

        m.openSection(.mastodon)
        m.social.mastodonDraft = "@ada@social.example"
        m.outThere.pendingImport = .following(
            [SourceCandidate(url: URL(string: "https://remote.example/@bee.rss"), kind: .post, title: "Bee Example", detail: "@bee@remote.example"),
             SourceCandidate(url: nil, kind: .post, title: "Cy", detail: "@cy@threads.example", problem: "Their server offers no public feed")],
            existing: m.feeds, section: .mastodon, heading: "Who @ada@social.example follows")
        m.updateImport { $0.setAll(true) }
        try write("mastodon", CounterphaseSettingsView(model: m), theme: theme, height: 1300)

        m.openSection(.topics)
        m.outThere.topicDraft = "district heating"
        try write("topics", CounterphaseSettingsView(model: m), theme: theme, height: 1100)
    }
}
