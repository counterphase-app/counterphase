// R2-D screenshots: the sidebar foot with the model chip, Agents, Out there, Settings → Agents / Out there, and
// Compare's side-by-side result. Always checks rendering; writes PNGs only when COUNTERPHASE_R2D_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct R2DSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_R2D_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r2d-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    static let shellSize = CGSize(width: 1320, height: 900)

    func shell(_ tab: ShellTab, chip: ModelChip) -> ShellModel {
        let m = ShellModel.fixtures(tab: tab)
        m.modelChip = chip
        m.syncLine = "synced 14:05"
        m.downloadClassifier = {}
        return m
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func shellTabs(_ scheme: ColorScheme) throws {
        let missing = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: false,
                                     summaries: ModelRouteSetting(route: .appleOnDevice))
        let ready = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: true,
                                   summaries: ModelRouteSetting(route: .appleOnDevice))
        try render("agents", scheme: scheme, size: Self.shellSize, ShellView(model: shell(.agents, chip: missing)))
        try render("social", scheme: scheme, size: CGSize(width: 1320, height: 1150), ShellView(model: shell(.social, chip: ready)))
        try render("brief-sidebar", scheme: scheme, size: Self.shellSize, ShellView(model: shell(.brief, chip: ready)))
        var downloading = missing
        downloading.state = .downloading(0.42)
        try render("mail-sidebar-downloading", scheme: scheme, size: Self.shellSize, ShellView(model: shell(.mail, chip: downloading)))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settingsPanes(_ scheme: ColorScheme) async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        let store = h.store
        try AgentSourceSettings(t3: GrantedPath(path: "/Users/reader/.t3/userdata"), dropFolder: GrantedPath(path: "/Users/reader/Agents/status"),
                                repos: [GrantedPath(path: "/Users/reader/Code/garden-planner"), GrantedPath(path: "/Users/reader/Code/recipe-site")])
            .save(to: store)
        let feeds = FeedStore(store.db)
        let when = Date(timeIntervalSince1970: 1_780_000_000)
        try feeds.add(URL(string: "https://fernwood.example.org/feed")!, kind: .blog, title: "Fernwood Notes", now: when)
        try feeds.add(URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=UCexample")!, kind: .video, title: "Local History Channel", now: when)
        let muted = try feeds.add(URL(string: "https://social.example.net/@jo.rss")!, kind: .post, title: "Jo", now: when)
        try feeds.setMuted(muted, true)
        for host in ["fernwood.example.org", "www.youtube.com", "social.example.net"] { try FeedStore.allow(host, in: store) }
        let m = h.model
        m.reload()
        m.feedDraft = "https://bsky.app/profile/writer.example.com"
        m.pane = .agents
        try render("settings-agents", scheme: scheme, size: CGSize(width: 900, height: 820), CounterphaseSettingsView(model: m))
        m.pane = .social
        try render("settings-social", scheme: scheme, size: CGSize(width: 900, height: 900), CounterphaseSettingsView(model: m))
        m.pane = .privacy
        try render("settings-privacy", scheme: scheme, size: CGSize(width: 900, height: 1100), CounterphaseSettingsView(model: m))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func compareResult(_ scheme: ColorScheme) async throws {
        let mails = [
            CompareMail(id: 1, from: "Riverside School", subject: "Trip consent form", a: CompareSide(gist: "", why: "From a school", tier: .held, ms: 70)),
            CompareMail(id: 2, from: "Ana Lopes", subject: "Lunch next week?", a: CompareSide(gist: "", why: "Waiting for your reply", tier: .new, ms: 65)),
            CompareMail(id: 3, from: "Parcel Service", subject: "Your parcel is on its way", a: CompareSide(gist: "", why: "", tier: .recent, ms: 61)),
        ]
        let option = CompareOption(target: .classifier(.openAIDecisions), title: "OpenAI Decisions")
        let session = CompareSession(services: CompareServices(
            mails: { _, _ in mails },
            options: { _ in [option, CompareOption(target: .classifier(.rules), title: "Rules only")] },
            run: { _, _, _, _ in [
                1: CompareSide(gist: "", why: "Asks you to act: sign the consent form by Friday", tier: .new, ms: 1900),
                2: CompareSide(gist: "", why: "Waiting for your reply", tier: .new, ms: 1800),
                3: CompareSide(gist: "", why: "", tier: .held, ms: 2100),
            ] },
            judge: { _, _ in }, adopt: { _, _ in }, currentName: { _ in "GLiNER on this Mac" },
            now: { Date(timeIntervalSince1970: 1_780_000_000) }))
        session.kind = .classification
        await session.loadOptions()
        session.option = option
        session.refreshCount()
        session.consentTicked = true
        session.run()
        await session.wait()
        session.judge(session.visibleRows[0], pick: "b")
        let view = GuidedScroll { VStack(alignment: .leading, spacing: 16) { RerunCompareView(session: session, tint: APPalette.light.voice) }.padding(24) }
            .background(scheme == .dark ? APPalette.dark.background : APPalette.light.background)
        try render("compare", scheme: scheme, size: CGSize(width: 860, height: 1000), view)
    }
}
