// Renders the Brief to PNG with ImageRenderer, light and dark, from synthetic fixtures. Always checks that
// rendering works; writes files only when COUNTERPHASE_SNAPSHOTS names a folder, e.g. /private/tmp/claude-501/counterphase-m8.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct BriefSnapshotTests {
    static let width: CGFloat = 1320

    func render(_ name: String, scheme: ColorScheme, height: CGFloat = 1900, _ configure: (ShellModel) -> Void = { _ in }) throws {
        let model = ShellModel.fixtures()
        configure(model)
        let view = ShellView(model: model)
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: Self.width, height: height)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(Self.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let rep = NSBitmapImageRep(cgImage: image)
        let data = try #require(rep.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func brief(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        try render("brief-\(s)", scheme: scheme)
        try render("brief-window-\(s)", scheme: scheme, height: 900)
        try render("brief-tune-\(s)", scheme: scheme) { m in
            m.brief.select("m:4")
            m.brief.tune()
        }
        try render("brief-weather-sidepanel-off-\(s)", scheme: scheme, height: 900) { m in
            m.sideOpen = false
            m.brief.settings.weather = BriefWeather(place: "London", temperature: 7, sky: "Partly cloudy")
            m.brief.select("r:rem-1")
        }
        // A quiet day: nothing new, nothing timed. Sections collapse; nothing is backfilled from older mail.
        try render("brief-quiet-\(s)", scheme: scheme, height: 900) { m in
            m.brief.settings = BriefSettings()
            m.brief.update(BriefInputs(mail: MailFixtures.items.filter { $0.tier != .new }.map { var i = $0; i.todo = false; return i },
                                       calendar: .events([]), trackerMail: BriefFixtures.trackerMail))
        }
    }
}
