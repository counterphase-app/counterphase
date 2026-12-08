// Renders the Reading list tab to PNG with ImageRenderer, light and dark: the tidied list with an item open (and the
// let-go line), a video selected while playing (drawn as a still placeholder), and the empty list. Always checks that
// rendering works; writes files only when COUNTERPHASE_SNAPSHOTS names a folder (outside the repository).
// Synthetic data; no web view is created and nothing plays.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReadingListSnapshotTests {
    static let size = CGSize(width: 1320, height: 860)

    func shell() throws -> ShellModel {
        let shell = ShellModel.fixtures(tab: .saved)
        let list = shell.readingList
        let now = shell.mail.clock.now
        func saved(_ ref: String, _ kind: SavedKind, _ title: String, _ source: String, days: Double, gist: String, minutes: Int? = nil,
                   url: String? = nil, text: String = "") -> SavedItem {
            SavedItem(ref: ref, kind: kind, title: title, source: source, url: url.flatMap(URL.init(string:)), feedID: 1, feedItemID: 1,
                      text: text, saved: now.addingTimeInterval(-days * 86_400), gist: gist, minutes: minutes)
        }
        let items = [
            saved("feed:1:1", .article, "A field guide to quiet software", "Longread Weekly", days: 0.2,
                  gist: "Small tools, fewer alerts: how calm software earns trust.", minutes: 9, url: "https://longread.example.com/quiet",
                  text: "Quiet software does its job and gets out of the way. It does not ask for attention it has not earned.\n\nThe best tools feel like a well-kept shed: everything where you left it."),
            saved("feed:1:2", .video, "The canal that never opened", "Local History Channel", days: 1,
                  gist: "A walk along the dry cut of a Victorian canal abandoned before it carried a boat.", minutes: 18,
                  url: "https://www.youtube.com/watch?v=canal01"),
            saved("mail:42", .mail, "Autumn timetable and ferry notes", "Ada Fernwood", days: 1.5,
                  gist: "Updated crossings for October and which pier to use.", minutes: 3),
            saved("<weekly-41@example.test>", .newsletter, "Issue 41: on patience", "The Slow Letter", days: 2,
                  gist: "Why slow habits stick, and three small ones to try.", minutes: 6),
            saved("feed:1:4", .post, "Seed swap at the library on Saturday", "@jo@social.example.net", days: 4,
                  gist: "Bring envelopes and labels; tomatoes and beans wanted.", minutes: 1),
            saved("feed:1:5", .podcast, "Episode 88: compost myths", "The Potting Shed", days: 6,
                  gist: "", minutes: 42, url: "https://pod.example.test/88"),
            saved("feed:1:6", .article, "Ten more chargers we tested", "Daily Gadget", days: 24, gist: "Round-up of USB-C chargers.", minutes: 12),
        ]
        for i in items { _ = try list.store.saveForLater(i, now: i.saved) }
        list.reload()
        if let done = list.saved.first(where: { $0.kind == .post }) { list.toggleDone(done.id); list.dismissUndo() }
        if let top = list.saved.first(where: { $0.title.hasPrefix("A field guide") }) {
            try list.store.applySavedTidy(ReadingTidyResult(tags: [top.id: ReadingTidyTag(tier: .top, why: "Short, and about what you follow")]),
                                          looked: [top.id])
        }
        list.reload()
        return shell
    }

    func render(_ name: String, scheme: ColorScheme, _ model: ShellModel) throws {
        let view = ShellView(model: model)
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: Self.size.width, height: Self.size.height)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(Self.size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let rep = NSBitmapImageRep(cgImage: image)
        let data = try #require(rep.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func readingList(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        let shell = try shell()
        shell.sideOpen = false
        let list = shell.readingList
        list.select(list.saved.first { $0.title.hasPrefix("A field guide") }?.id)
        #expect(!list.letGo.isEmpty && list.sections.count >= 3)
        try render("reading-list-\(s)", scheme: scheme, shell)

        list.videoOpening = { .inApp }
        if let video = list.saved.first(where: { $0.kind == .video }) { list.open(video.id) }
        #expect(list.playingID != nil)
        try render("reading-list-video-\(s)", scheme: scheme, shell)
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func empty(_ scheme: ColorScheme) throws {
        let shell = ShellModel.fixtures(tab: .saved)
        shell.sideOpen = false
        try render("reading-list-empty-\(scheme == .dark ? "dark" : "light")", scheme: scheme, shell)
    }
}
