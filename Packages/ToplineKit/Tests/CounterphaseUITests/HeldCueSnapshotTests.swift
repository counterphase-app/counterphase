// The held-back cue in pictures (owner, 4 December 2026): Mail's title row with "● N held back", Held back opened from
// it with "· N new" and the dots, and the Brief's line in To process, in the all-clear state and at a narrow width.
// Always checks that rendering works; writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder. Synthetic data only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct HeldCueSnapshotTests {
    enum Theme: String, CaseIterable { case light, black }

    func write<V: View>(_ name: String, _ view: V, width: CGFloat, height: CGFloat, theme: Theme) throws {
        let content = view
            .counterphaseTheme()
            .environment(\.colorScheme, theme == .light ? .light : .dark)
            .environment(\.apDarkStyle, .black)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("heldcue-\(name)-\(theme.rawValue).png"))
    }

    /// The fixtures' mail with the watermark eight hours back, so some held mail is new.
    func shell(items: [MailItem] = MailFixtures.items) -> ShellModel {
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        mail.heldCue.now = { MailFixtures.now }
        mail.heldCue.reset(to: MailFixtures.now.addingTimeInterval(-8 * 3600))
        let brief = BriefFixtures.model(mailActions: actions, inputs: BriefInputs(mail: items, reminders: BriefFixtures.reminders,
                                                                                    calendar: .events(BriefFixtures.events)))
        return ShellModel(tab: .mail, sideOpen: false, mail: mail, brief: brief)
    }

    @Test(arguments: Theme.allCases)
    func mailTitleRow(_ theme: Theme) throws {
        let m = shell()
        #expect(m.mail.heldCue.cue.shows)
        try write("mail", MailTab(model: m.mail), width: 640, height: 520, theme: theme)
        try write("mail-beside", MailTab(model: m.mail), width: 1320, height: 520, theme: theme)
    }

    @Test(arguments: Theme.allCases)
    func heldBackOpenedFromTheCue(_ theme: Theme) throws {
        let m = shell()
        m.mail.showHeldBack()
        #expect(!m.mail.heldCue.marked.isEmpty)
        #expect(!m.mail.heldCue.cue.shows)                    // looked: the cue goes, the marks stay
        try write("held-open", MailTab(model: m.mail), width: 980, height: 3200, theme: theme)
    }

    @Test(arguments: Theme.allCases)
    func briefLine(_ theme: Theme) throws {
        let m = shell()
        #expect(m.brief.heldCue?.cue.shows == true)
        try write("brief", BriefView(model: m.brief), width: 900, height: 2200, theme: theme)
        try write("brief-narrow", BriefView(model: m.brief), width: 460, height: 2600, theme: theme)
    }

    @Test(arguments: Theme.allCases)
    func briefAllClear(_ theme: Theme) throws {
        // Only held-back mail: nothing needs you, and the line says what was held back.
        let held = MailFixtures.items.filter { $0.tier == .held && !$0.matters }
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: held, actions: actions, clock: MailFixtures.clock)
        mail.heldCue.now = { MailFixtures.now }
        mail.heldCue.reset(to: MailFixtures.now.addingTimeInterval(-8 * 3600))
        let brief = BriefFixtures.model(mailActions: actions, inputs: BriefInputs(mail: held))
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: brief)
        #expect(shell.brief.isAllClear)
        #expect(mail.heldCue.cue.shows)
        try write("brief-clear", BriefView(model: shell.brief), width: 900, height: 900, theme: theme)
    }
}
