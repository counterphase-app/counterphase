// Renders the Upcoming tab to PNG with ImageRenderer, light and dark: today (with the reference-list card), a crowded
// Friday, an empty weekend and a month boundary. Always checks that rendering works; writes files only when
// COUNTERPHASE_SNAPSHOTS names a folder (outside the repository).

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct UpcomingSnapshotTests {
    static let size = CGSize(width: 1320, height: 900)

    func render(_ name: String, scheme: ColorScheme, focus: Int, roles: MemoryListRoles = MemoryListRoles(),
                _ configure: (UpcomingModel) -> Void = { _ in }) async throws {
        let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        let shell = ShellModel.fixtures(tab: .reminders, reminders: reminders)
        let upcoming = UpcomingModel.fixtures(reminders: reminders, roles: roles)
        let model = ShellModel(tab: .reminders, sideOpen: false, mail: shell.mail, reminders: reminders, brief: shell.brief,
                               agents: shell.agents, social: shell.social, upcoming: upcoming)
        await reminders.refresh(requestAccess: true)
        await upcoming.start()
        await upcoming.settle()
        upcoming.setFocus(focus)
        await upcoming.settle()
        configure(upcoming)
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
    func upcoming(_ scheme: ColorScheme) async throws {
        let s = scheme == .dark ? "dark" : "light"
        let answered = MemoryListRoles(["Bucket List": .reference, "Hikes": .reference, "Films to watch": .reference], suggestionDone: true)
        try await render("upcoming-today-\(s)", scheme: scheme, focus: 0) { m in
            m.select(m.rows.first { $0.title == "Lunch with Noor" }?.id)
        }
        try await render("upcoming-crowded-friday-\(s)", scheme: scheme, focus: 3, roles: answered) { m in
            m.select(m.rows.first { $0.title == "Supplier call" }?.id)
        }
        try await render("upcoming-empty-weekend-\(s)", scheme: scheme, focus: 4, roles: answered)
        try await render("upcoming-month-boundary-\(s)", scheme: scheme, focus: 29, roles: answered)
    }

    /// Show completed, Both: struck-through reminders in place (today, under "Still due", Thursday), today's ended
    /// stand-up dimmed, and the Completed section under the runway.
    @Test(arguments: [ColorScheme.light, .dark])
    func showCompleted(_ scheme: ColorScheme) async throws {
        let s = scheme == .dark ? "dark" : "light"
        func roles() -> MemoryListRoles {
            let r = MemoryListRoles(["Bucket List": .reference, "Hikes": .reference, "Films to watch": .reference], suggestionDone: true)
            r.showCompleted = true
            return r
        }
        try await render("upcoming-completed-today-\(s)", scheme: scheme, focus: 0, roles: roles()) { m in
            #expect(m.showCompleted && m.rows.contains { $0.isDone } && !m.completedSection.isEmpty)
            m.select(m.rows.first { $0.title == "Pick up the dry cleaning" }?.id)
        }
        try await render("upcoming-completed-thursday-\(s)", scheme: scheme, focus: 2, roles: roles())
    }
}
