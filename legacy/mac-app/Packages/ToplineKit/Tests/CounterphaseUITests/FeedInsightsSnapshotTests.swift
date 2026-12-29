// Trending and Ask at the top of Feeds, rendered in light and dark: topic cards, the topic filter banner with a web
// note, and an answer with citations. Always checks rendering; writes PNGs only when COUNTERPHASE_FEED_SNAPSHOTS names
// a folder. Synthetic items and a fake model.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct FeedInsightsSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_FEED_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("feed-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func trendingAndAsk(_ scheme: ColorScheme) async throws {
        let social = SocialModel(items: FI.social(FI.all), feeds: 12, now: { FI.now })
        let insights = social.insights
        insights.now = { FI.now }
        insights.debounce = .seconds(3600)
        insights.services = FeedInsightServices(
            nameTopics: { clusters, _ in
                Dictionary(uniqueKeysWithValues: clusters.map { c in
                    (c.id, c.label.contains("Orrery") ? FeedTrendNaming(name: "Orrery X2 reviews", why: "Four sites reviewed the headset on the same day.")
                                                      : FeedTrendNaming(name: "Tidewater rail strike", why: "Day three, and freight is now hit too."))
                })
            },
            ask: { _ in
                AsyncThrowingStream { c in
                    c.yield("Reviewers like the sharp screen but find it heavy [1]. The battery lasts about four hours [3].")
                    c.finish()
                }
            },
            web: { _ in .note(FeedWebNote(summary: "The Orrery X2 is the maker's second headset; the first sold poorly.",
                                          points: ["Launched this week", "Lighter model expected next year"],
                                          links: [FeedWebLink(title: "maker.example.com", url: URL(string: "https://maker.example.com/x2")!)])) })
        insights.itemsChanged(social.items)
        await insights.recompute()
        try render("trending", scheme: scheme, size: CGSize(width: 860, height: 300),
                   FeedInsightsBar(model: insights).padding(20).background(Color.gray.opacity(0.04)))

        let topic = try #require(insights.topics.first)
        insights.select(topic)
        insights.moreContext(topic)
        for _ in 0..<50 where insights.context[topic.id] == .working { try await Task.sleep(for: .milliseconds(5)) }
        await insights.ask("What are reviewers saying about the Orrery X2?")
        try render("tab", scheme: scheme, size: CGSize(width: 900, height: 1300), SocialTab(model: social))
    }
}
