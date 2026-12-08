// Renders the Reminders tab to PNG with ImageRenderer. Always checks that rendering works; writes files only
// when COUNTERPHASE_SNAPSHOTS names a folder (outside the repository), e.g. /private/tmp/claude-501/counterphase-m7.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct RemindersSnapshotTests {
    static let size = CGSize(width: 1320, height: 900)

    func render(_ name: String, scheme: ColorScheme, height: CGFloat = size.height, permission: EventKitPermission = .granted,
                _ configure: (RemindersViewModel) async -> Void = { _ in }) async throws {
        let model = ShellModel.fixtures(tab: .reminders, reminders: .fixtures(permission: permission))
        await model.reminders.refresh(requestAccess: true)
        await configure(model.reminders)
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

    @Test(arguments: [ColorScheme.light, .dark])
    func remindersTab(_ scheme: ColorScheme) async throws {
        let s = scheme == .dark ? "dark" : "light"
        try await render("reminders-\(s)", scheme: scheme, height: 1250)
        try await render("reminders-open-\(s)", scheme: scheme, height: 1500) { m in
            m.toggleGroup(RemindersFeed.earlierCat, open: true)
            m.toggleGroup(RemindersFeed.laterCat, open: true)
            m.select("r:R-DENTIST")
        }
        try await render("reminders-denied-\(s)", scheme: scheme, permission: .denied)
    }
}
