// Renders the Tracking panel to PNG with ImageRenderer, light and dark, from synthetic fixtures: the window with
// several trackers, the empty state, the panel close up with a card's actions and the Delivered group open, and the
// narrow window with the panel over the content. Writes files only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct TrackingSnapshotTests {
    func write(_ name: String, _ view: some View, width: CGFloat, height: CGFloat, scheme: ColorScheme) throws {
        let framed = view.counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func tracking(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        try write("tracking-window-\(s)", ShellView(model: TrackingFixtures.shell()), width: 1320, height: 900, scheme: scheme)
        try write("tracking-empty-\(s)", ShellView(model: TrackingFixtures.shell([])), width: 1320, height: 900, scheme: scheme)

        // close up: keyboard focus on a card shows its actions; Delivered open; an Undo; one tracker being checked
        let m = TrackingFixtures.model()
        m.referee = TrackingReferee(classify: { _ in nil })
        m.deliveredOpen = true
        m.focusIn()
        m.select(m.cards.first { $0.tracker.msgId == 3 }?.id)
        m.markReceived(m.cards.first { $0.tracker.msgId == 6 }!.tracker)
        try write("tracking-panel-\(s)", TrackingPanel(model: m), width: 300, height: 1000, scheme: scheme)

        let empty = TrackingFixtures.model(trackers: [])
        try write("tracking-panel-empty-\(s)", TrackingPanel(model: empty), width: 300, height: 420, scheme: scheme)

        let narrow = TrackingFixtures.shell()
        narrow.narrow = true
        narrow.peek = true
        try write("tracking-narrow-\(s)", ShellView(model: narrow), width: 1000, height: 760, scheme: scheme)
    }
}
