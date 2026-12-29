// Renders the shell to PNG with ImageRenderer. Always checks that rendering works; writes files only when
// COUNTERPHASE_SNAPSHOTS names a folder (outside the repository), e.g. /private/tmp/claude-501/counterphase-m5.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct SnapshotTests {
    static let size = CGSize(width: 1320, height: 900)

    func render(_ name: String, scheme: ColorScheme, height: CGFloat = size.height, _ configure: (ShellModel) -> Void = { _ in }) throws {
        let model = ShellModel.fixtures(tab: .mail)
        configure(model)
        let view = ShellView(model: model)
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: Self.size.width, height: height)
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

    /// The fixtures as the prototype's JSON, so the same mail can be shown in tools/nc/ui for comparison.
    @Test func fixturesEncodeAsPrototypeJSON() throws {
        let data = try JSONEncoder().encode(MailFixtures.items)
        let back = try JSONDecoder().decode([MailItem].self, from: data)
        #expect(back == MailFixtures.items)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("fixtures.json"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func mailTab(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        try render("mail-\(s)", scheme: scheme)
        try render("mail-full-\(s)", scheme: scheme, height: 1700) { m in
            m.mail.toggleGroup("newsletter", open: true)
            m.mail.select("i:5")
        }
        try render("reader-\(s)", scheme: scheme) { m in
            m.mail.activate("i:1")
        }
        try render("reader-unsummarised-\(s)", scheme: scheme) { m in
            m.mail.activate("i:7")
        }
        try render("reader-reply-\(s)", scheme: scheme) { m in
            m.mail.activate("i:1")
            m.mail.startReply(m.mail.openItem!)
            m.mail.compose?.text = "Thanks, Thursday works for me."
        }
        try render("reader-reply-saved-\(s)", scheme: scheme) { m in
            m.mail.activate("i:1")
            m.mail.startReply(m.mail.openItem!)
            m.mail.compose?.phase = .saved(openInMail: URL(string: "message://%3Cx%40example.test%3E"))
        }
    }
}
