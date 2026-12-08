// Feeds like Mail: the two panes in light and dark, a search, and one column on a narrow window. Always checks that
// the views render; writes PNGs only when COUNTERPHASE_FEEDS_SNAPSHOTS names a folder. Fixture feeds only.

import Testing
import SwiftUI
import AppKit
@testable import CounterphaseUI

@MainActor @Suite struct FeedsSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_FEEDS_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("feeds-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    func shell() -> ShellModel {
        let m = ShellModel.fixtures(tab: .social)
        m.social.teach = { _ in }
        m.social.gists = { _ in [:] }
        return m
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func twoPanes(_ scheme: ColorScheme) throws {
        try render("split", scheme: scheme, size: CGSize(width: 1400, height: 1000), ShellView(model: shell()))
        let m = shell()
        m.social.select("i:8")
        try render("split-lift", scheme: scheme, size: CGSize(width: 1400, height: 1000), ShellView(model: m))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func searchAndNarrow(_ scheme: ColorScheme) throws {
        let m = shell()
        m.social.setSearch("garden")
        try render("search", scheme: scheme, size: CGSize(width: 1400, height: 800), ShellView(model: m))
        let narrow = shell()
        try render("narrow", scheme: scheme, size: CGSize(width: 860, height: 900), SocialTab(model: narrow.social))
    }

    /// A calmer list: favourites capped with a run folded, For you, then group rows (one open), by source and by type;
    /// and the chat card with two turns beside the reader.
    @Test(arguments: [ColorScheme.light, .dark])
    func calmList(_ scheme: ColorScheme) async throws {
        let at = Date(timeIntervalSince1970: 1_780_000_000)
        let h = { (x: Double) in at.addingTimeInterval(-x * 3600) }
        func make(_ id: Int64, _ source: String, _ title: String, hours: Double, kind: FeedURL.Kind = .blog, gist: String = "") -> SocialItem {
            var i = SocialItem(id: id, feedID: id, creator: source, title: title, link: URL(string: "https://example.org/\(id)"), published: h(hours),
                               text: "", kind: kind, gist: gist)
            i.sourceTitle = source
            return i
        }
        var items = [
            make(1, "Harbour Weekly", "The new ferry timetable, explained", hours: 1, gist: "Fewer sailings on Sundays from March; the early boat stays."),
            make(2, "Harbour Weekly", "Tide tables for spring", hours: 2, gist: "Spring tides peak on the 12th; the causeway closes twice."),
            make(3, "Quiet Press", "A field guide to quiet software", hours: 3, gist: "Calm tools stay out of the way and show only what changed."),
            make(4, "Harbour Weekly", "Lighthouse open days", hours: 4), make(5, "Harbour Weekly", "Harbour wall repairs begin", hours: 5),
            make(6, "Harbour Weekly", "Ferry fares rise", hours: 6),
            make(7, "Garden Post", "Leek rust is early this year", hours: 4, gist: "Wider spacing and dry leaves keep rust down."),
            make(8, "Local History Channel", "The canal that never opened", hours: 3, kind: .video),
            make(9, "Local History Channel", "Milestones of the old turnpike", hours: 9, kind: .video),
            make(10, "Tech Desk", "Ten chargers we tested", hours: 5), make(11, "Tech Desk", "The quiet keyboard", hours: 7),
            make(12, "Tech Desk", "Monitors for small desks", hours: 30),
            make(13, "The Potting Shed", "Episode 88: compost myths", hours: 8, kind: .podcast),
        ]
        items[6].interest = "gardening"
        items[2].lift = FeedLift(text: "Mentions Rowan Vale", name: "Rowan Vale", score: 21)
        items[7].image = URL(string: "https://video.example.org/canal.jpg")

        let shell = shell()
        let m = shell.social
        m.show(items, feeds: 6)
        m.favourites = FeedFavourites(["Harbour Weekly"])
        m.toggle("source:tech desk")
        m.select("i:1")
        try render("calm", scheme: scheme, size: CGSize(width: 1400, height: 1100), ShellView(model: shell))
        m.setGrouping(.type)
        try render("calm-by-type", scheme: scheme, size: CGSize(width: 1400, height: 1100), ShellView(model: shell))

        let insights = m.insights
        insights.now = { at }
        insights.debounce = .seconds(3600)
        insights.services = FeedInsightServices(ask: { turn in
            AsyncThrowingStream { c in
                let refs = turn.items.map(\.ref)
                c.yield(turn.history.isEmpty ? "Harbour Weekly says Sunday sailings drop from March [\(refs[0])], and fares rise too [\(refs.count > 1 ? refs[1] : refs[0])]."
                                             : "The second piece says fares rise by about a tenth [\(refs[0])].")
                c.finish()
            }
        })
        insights.itemsChanged(m.items)
        await insights.ask("What's changing with the ferry?")
        await insights.ask("Tell me more about the second one")
        try render("chat", scheme: scheme, size: CGSize(width: 1400, height: 1100), ShellView(model: shell))
        insights.setExpanded(true)
        try render("chat-expanded", scheme: scheme, size: CGSize(width: 1400, height: 1100), ShellView(model: shell))
    }
}
