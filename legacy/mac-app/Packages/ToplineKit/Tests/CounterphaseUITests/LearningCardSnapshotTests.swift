// The Learning card on Settings → What Counterphase learnt (7 December 2026), light and dark: every area in use, a mix
// of listening and nothing yet, and nothing at all. Always checks that rendering works; writes PNGs only when
// COUNTERPHASE_SNAPSHOTS names a folder. Synthetic counts only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct LearningCardSnapshotTests {
    enum Theme: String, CaseIterable { case light, dark }

    func write(_ name: String, _ counts: LearningCounts, theme: Theme, width: CGFloat = 620) throws {
        let content = LearningCard(counts: counts)
            .padding(20)
            .counterphaseTheme()
            .environment(\.colorScheme, theme == .light ? .light : .dark)
            .environment(\.apDarkStyle, .black)
            .environment(\.apStaticRendering, true)
            .frame(width: width)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("learning-\(name)-\(theme.rawValue).png"))
    }

    static var inUse: LearningCounts {
        var c = LearningCounts()
        c.rules = [.mail: 6, .brief: 5]; c.used = [.mail: 143, .brief: 17]; c.usedThisMonth = [.mail: 140, .brief: 11]
        c.topRule = [.mail: "Source 1 shows in Worth reading.", .brief: "Event 1 shows on the Brief only on Wednesdays."]
        c.feedSignals = 318; c.feedNoticed = 9; c.feedOften = ["Topic 1", "Source 2"]; c.feedSkips = ["Topic 3"]
        c.busySources = ["Source 4"]
        c.thumbs = 4; c.keptQuiet = ["Agent One's digests"]
        c.replies = 14; c.styleCard = true; c.styleFrom = 14
        c.ask = AskLearning(counts: [.mailLookup: 9, .emailDraft: 3], remembered: 3, preferences: 1)
        return c
    }

    static var mixed: LearningCounts {
        var c = LearningCounts()
        c.rules = [.mail: 2]; c.feedSignals = 6; c.thumbs = 1; c.replies = 3
        c.ask = AskLearning(counts: [.mailLookup: 2])
        return c
    }

    @Test(arguments: Theme.allCases)
    func everyAreaInUse(_ theme: Theme) throws {
        #expect(LearningCopy.lines(Self.inUse).allSatisfy { $0.state == .inUse })
        try write("in-use", Self.inUse, theme: theme)
        try write("in-use-narrow", Self.inUse, theme: theme, width: 420)
    }

    @Test(arguments: Theme.allCases)
    func listeningAndNothingYet(_ theme: Theme) throws {
        let states = LearningCopy.lines(Self.mixed).map(\.state)
        #expect(states == [.listening, .listening, .notStarted, .listening, .listening, .listening])
        try write("mixed", Self.mixed, theme: theme)
    }

    @Test(arguments: Theme.allCases)
    func nothingYet(_ theme: Theme) throws {
        try write("empty", LearningCounts(), theme: theme)
    }
}
