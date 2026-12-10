// The website's screenshots (site/img/, refreshed for 0.1.0 on 8 December 2026): the Brief, Mail with Ask about this
// item open in the reader, Feeds with Favourites lifted, a podcast episode with its transcript, the Reading list,
// Agents and the Agenda, light, as a 1320 × 888 window with a title bar; and Settings (Accounts) in its own
// 1080 × 760 window.
// Synthetic fixtures only. Always checks that the views render; writes PNGs only when COUNTERPHASE_SITE_SNAPSHOTS
// names a folder. scripts/site-screenshots.sh turns them into site/img/*.webp (docs/distribution.md → Website).
//
// ImageRenderer centres a scroll view's content when it is taller than the frame, so each page is drawn tall (where
// everything fits and starts at the top) and the window is cut from it: its top, plus the bottom of the menu (Settings)
// and the status bar from the tall drawing's foot.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

/// The window buttons and the title-bar strip the app has above its content.
private struct SiteWindow<Content: View>: View {
    static var titleBar: CGFloat { 28 }
    @ViewBuilder var content: Content
    var body: some View {
        content
            .safeAreaPadding(.top, Self.titleBar)
            .overlay(alignment: .topLeading) {
                HStack(spacing: 8) {
                    ForEach([Color(red: 1, green: 0.373, blue: 0.341), Color(red: 0.996, green: 0.737, blue: 0.180),
                             Color(red: 0.157, green: 0.784, blue: 0.251)], id: \.self) { c in
                        Circle().fill(c).overlay(Circle().strokeBorder(.black.opacity(0.12), lineWidth: 0.5)).frame(width: 12, height: 12)
                    }
                }
                .padding(.leading, 14).padding(.top, 10)
            }
    }
}

@MainActor @Suite struct SiteSnapshotTests {
    static let window = CGSize(width: 1320, height: 888)
    /// Tall enough for every page's content to fit.
    static let tall: CGFloat = 2200
    static let scale: CGFloat = 2
    /// The menu's foot (Settings and the sync line) and the status bar under the panes, taken from the tall drawing.
    static let menuWidth: CGFloat = 185
    static let menuFoot: CGFloat = 72
    static let statusBar: CGFloat = APLayout.barHeight + 1
    static let corner: CGFloat = 10

    /// `tall: false` for a page whose panes do not scroll (the Agenda's columns fill the window).
    func render(_ name: String, _ shell: ShellModel, tall: Bool = true) throws {
        try render(name, ShellView(model: shell), tall: tall)
    }

    func render(_ name: String, _ page: some View, tall: Bool = true) throws {
        let content = SiteWindow { page }
            .counterphaseTheme().environment(\.colorScheme, .light)
            .environment(\.apStaticRendering, true)
            .frame(width: Self.window.width, height: tall ? Self.tall : Self.window.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = Self.scale
        let tall = try #require(renderer.cgImage, "render \(name)")
        #expect(tall.width == Int(Self.window.width * Self.scale))
        let image = try #require(Self.cut(tall))
        #expect(image.height == Int(Self.window.height * Self.scale))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SITE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    /// The window from the tall drawing: its top, with the menu's foot and the status bar moved up to the bottom edge,
    /// and rounded corners. CoreGraphics' origin is bottom-left; CGImage cropping is top-left.
    static func cut(_ tall: CGImage) -> CGImage? {
        let s = scale, w = Int(window.width * s), h = Int(window.height * s), th = CGFloat(tall.height)
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let r = corner * s
        ctx.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: w, height: h), cornerWidth: r, cornerHeight: r, transform: nil))
        ctx.clip()
        func paste(_ crop: CGRect) {
            guard let part = tall.cropping(to: crop) else { return }
            ctx.draw(part, in: CGRect(x: crop.minX, y: 0, width: crop.width, height: crop.height))
        }
        if let top = tall.cropping(to: CGRect(x: 0, y: 0, width: w, height: h)) {
            ctx.draw(top, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        let bar = statusBar * s, foot = menuFoot * s, menu = menuWidth * s
        paste(CGRect(x: menu, y: th - bar, width: CGFloat(w) - menu, height: bar))       // the status bar
        paste(CGRect(x: 0, y: th - foot, width: menu, height: foot))                     // the menu's foot
        return ctx.makeImage()
    }

    /// Canned answers for the reader's Ask panel: nothing reaches a model.
    static func cannedAsk(_ center: ItemAskCenter) {
        center.services.loadSource = { _ in nil }
        center.services.inspect = { _, _ in InjectionAssessment(score: 0, level: .none, signals: [], hiddenCharacters: 0) }
        center.services.ask = { req in
            let answer = req.question.hasSuffix("or say it asks nothing.")
                ? "Nothing needs a reply. Note the new training times, Tuesday and Thursday at 17:30 from 8 December, and enter the gala by 5 January if your child is swimming."
                : "Training moves to Tuesday and Thursday at 17:30 from 8 December. The gala is on 17 January."
            return AsyncThrowingStream { c in
                c.yield(answer)
                c.finish()
            }
        }
    }

    @Test func brief() async throws {
        // One agent waiting (not three), plus an AT A GLANCE overview referencing the fixture items so both the
        // executive summary (with source chips) and the mail that needs you show in the window.
        let base = ShellModel.fixtures()
        let m = ShellModel(tab: .brief, sideOpen: true, mail: base.mail, reminders: base.reminders, brief: base.brief,
                           agents: AgentsPolishTests.longModel(), social: base.social, upcoming: base.upcoming)
        let summary = "T3 Code is waiting on you for the planting calendar export, and Design review: winter release is underway now. Reply to Grace Okafor about Friday's class trip, clear the overdue Pay the window cleaner reminder, and School pickup is at 15:15."
        m.brief.overview.debounce = .zero
        m.brief.overview.services.route = { .init(isLocal: false) { _ in summary } }
        m.brief.overview.update(m.brief.overviewInput())
        m.brief.overview.refresh()
        for _ in 0..<40 where m.brief.overview.text == nil {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(m.brief.overview.shows)
        try render("brief", m)
    }

    /// Renders a full 1320 × 888 window in a real offscreen `NSWindow` so real AppKit controls (`ScrollView`,
    /// `TextField`, `Menu`) draw identically to the live app without `ImageRenderer` placeholders.
    func renderWindow(_ name: String, _ shell: ShellModel, size: CGSize = Self.window) throws {
        let root = SiteWindow { ShellView(model: shell) }
            .counterphaseTheme().environment(\.colorScheme, .light)
            .frame(width: size.width, height: size.height)
        let host = NSHostingView(rootView: AnyView(root))
        let window = NSWindow(contentRect: NSRect(origin: CGPoint(x: 80, y: 80), size: size), styleMask: [.borderless],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.setContentSize(size)
        Self.spin(0.5)
        host.layoutSubtreeIfNeeded()
        let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        window.close()
        #expect(rep.pixelsWide > 0)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SITE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(rep.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test func mailWithAsk() async throws {
        let m = ShellModel.fixtures(tab: .mail)
        m.sideOpen = false
        m.mail.setLayout(.split)
        let item = try #require(MailFixtures.items.first { $0.tier == .new && $0.from.lowercased().contains("swim") }
                                ?? MailFixtures.items.first { $0.tier == .new })
        Self.cannedAsk(m.itemAsk)
        m.mail.activate("i:\(item.id)")
        let subject = KnowledgeSubject.mail(item)
        m.itemAsk.open(subject, focus: false)
        m.itemAsk.ask(subject, starter: .whatToDo)
        await m.itemAsk.settle(subject.key)
        try renderWindow("mail", m)
    }

    /// Trending cards and Favourites (lifted) over For you and More, a favourite selected (as DesignLiftSnapshotTests).
    @Test func feeds() async throws {
        let gists: [Int64: String] = [
            3: "Four hours on a charge, less with the brightness up.",
            4: "Tried one in a shop: the picture is lovely, the weight is not.",
            11: "No trains on the coast line until Thursday at the earliest.",
            12: "Buses are full by seven; the council asks people to work from home.",
            13: "Ports are holding containers, and supermarkets expect gaps by the weekend.",
            21: "Beds dug and the first garlic in before the frost.", 22: "A cold frame from two old windows, for almost nothing.",
            23: "Leeks lifted and the last of the chard picked.", 24: "Mulching the rhubarb with leaf mould.",
            25: "Seed catalogues, and next year's plan on one page.",
            31: "Proof it cold overnight for a lighter crumb and a darker crust.",
            32: "A canal dug halfway in the 1830s, then left when the railway came.",
            33: "Two of the ten ran hot; the cheapest one did best.",
        ]
        var items = FI.social(FI.all)
        for n in items.indices {
            items[n].sourceTitle = items[n].creator
            if items[n].gist.isEmpty { items[n].gist = gists[items[n].id] ?? "" }
            if items[n].id == 1 {
                items[n].text = """
                    The Orrery X2 has the sharpest screen we have tried in a headset this year. Text is crisp at the edges, \
                    and films look better than on most televisions.

                    It is also heavy. After an hour the strap presses on the forehead, and the battery at the back does \
                    not balance it out. Setup is quick, and the controllers are good.

                    Buy it for films and short sessions. For long work days, wait for a lighter model.
                    """
            }
            if [12, 31, 21].contains(items[n].id) { items[n].relevance = 3; items[n].relevanceWhy = "Close to what you read" }
        }
        let social = SocialModel(items: items, feeds: 12, now: { FI.now })
        let insights = social.insights
        insights.now = { FI.now }
        insights.debounce = .seconds(3600)
        insights.services = FeedInsightServices(nameTopics: { clusters, _ in
            Dictionary(uniqueKeysWithValues: clusters.map { c in
                (c.id, c.label.contains("Orrery") ? FeedTrendNaming(name: "Orrery X2 reviews", why: "Four sites reviewed the headset on the same day.")
                                                  : FeedTrendNaming(name: "Tidewater rail strike", why: "Day three, and freight is now hit too."))
            })
        })
        insights.itemsChanged(social.items)
        await insights.recompute()
        let base = ShellModel.fixtures()
        let m = ShellModel(tab: .social, sideOpen: false, mail: base.mail, reminders: base.reminders, brief: base.brief,
                           agents: base.agents, social: social, upcoming: base.upcoming)
        social.teach = { _ in }
        social.gists = { _ in [:] }
        social.favourites = FeedFavourites(["Gadget Bench", "Coastal Times"])   // after the shell, which loads the stored ones
        social.select("i:1")
        try render("feeds", m)
    }

    @Test func agents() throws {
        let base = ShellModel.fixtures(tab: .agents)
        let agents = AgentsPolishTests.longModel()
        agents.selectAgent("hermes")
        let m = ShellModel(tab: .agents, sideOpen: false, mail: base.mail, reminders: base.reminders, brief: base.brief,
                           agents: agents, social: base.social, upcoming: base.upcoming)
        // Three panes (Coding feed │ Session detail │ Personal rail) need ~1480 pt at the same 1320:888 aspect ratio.
        try renderWindow("agents", m, size: CGSize(width: 1480, height: 995))
    }

    @Test func agenda() async throws {
        let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        let base = ShellModel.fixtures(tab: .reminders, reminders: reminders)
        let upcoming = UpcomingModel.fixtures(reminders: reminders)
        let m = ShellModel(tab: .reminders, sideOpen: false, mail: base.mail, reminders: reminders, brief: base.brief,
                           agents: base.agents, social: base.social, upcoming: upcoming)
        await reminders.refresh(requestAccess: true)
        await upcoming.start()
        await upcoming.settle()
        upcoming.setFocus(0)
        await upcoming.settle()
        upcoming.select(upcoming.rows.first { $0.title == "Lunch with Noor" }?.id)
        try render("agenda", m, tall: false)
    }

    /// A podcast episode open in Feeds, playing, with a transcript stored (as if loaded from the feed or made on this Mac).
    @Test func podcast() throws {
        let ep = PodcastShellFixture.episodeItem(501, title: "The patient pour")
        let (shell, made) = PodcastShellFixture.shell(items: [ep])
        shell.sideOpen = false
        let lines = [
            (0.0, "Host", "Welcome back to Slow Coffee Radio. Today we are testing three pour speeds side by side."),
            (42.0, "Guest", "We kept the grind, the water and the dose the same, and changed only how fast we poured."),
            (118.0, "Host", "The slow pour tasted sweeter, but it took almost a minute longer."),
            (205.0, "Guest", "The fast pour was thin. You could taste the water before the coffee."),
            (300.0, "Host", "So, the grinder. This is where most people go wrong at home."),
            (388.0, "Guest", "A cheap burr grinder beats an expensive blade one every time."),
            (472.0, "Host", "And the water: soft, filtered, just off the boil."),
            (560.0, "Guest", "Then the letters. Someone asked whether a metal filter changes the taste."),
        ]
        let transcript = EpisodeTranscript(segments: lines.map { EpisodeTranscriptSegment(start: $0.0, text: $0.2, speaker: $0.1) },
                                           source: .local, language: "en")
        try shell.readingList.store.setEpisodeTranscript(ref: "feed:9:501", transcript, now: Date(timeIntervalSince1970: 1_796_137_200))
        shell.social.select("i:501")
        shell.podcast.play(try #require(shell.openEpisodePage))
        made.audios.last?.onEvent?(.ready(duration: 2880))
        shell.podcast.seek(to: 130)
        try render("podcast", ShellView(model: shell).environment(\.episodeStartTab, .transcript))
    }

    /// The Reading list with podcasts, a video, articles, a newsletter and a mail, one article open.
    @Test func reading() throws {
        let shell = try ReadingListSnapshotTests().shell()
        shell.sideOpen = false
        let list = shell.readingList
        list.select(list.saved.first { $0.title.hasPrefix("A field guide") }?.id)
        try render("reading", shell)
    }

    /// Lets AppKit lay out and draw a hosted view (a sync helper: RunLoop.run is unavailable from async code).
    static func spin(_ seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    }

    /// Settings in a real window (ImageRenderer draws no Settings scroll view): the 10 panes, Accounts open.
    @Test func settings() async throws {
        let h = try await SettingsLayoutSnapshotTests.settings()
        h.model.pane = .accounts
        let size = CGSize(width: 1080, height: 760)
        let host = NSHostingView(rootView: AnyView(CounterphaseSettingsView(model: h.model).counterphaseTheme()))
        let window = NSWindow(contentRect: NSRect(origin: CGPoint(x: 80, y: 80), size: size), styleMask: [.titled, .closable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.setContentSize(size)
        Self.spin(0.4)
        host.layoutSubtreeIfNeeded()
        let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        window.close()
        #expect(rep.pixelsWide > 0)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SITE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(rep.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("settings.png"))
    }
}
