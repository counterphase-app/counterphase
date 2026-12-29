// R2-A screenshots with ImageRenderer: always checks that rendering works; writes PNGs only when COUNTERPHASE_SNAPSHOTS
// names a folder. Popovers cannot be captured by ImageRenderer, so their content is rendered on its own.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct R2ASnapshotTests {
    static let size = CGSize(width: 1320, height: 900)

    func write<V: View>(_ name: String, _ view: V, width: CGFloat, height: CGFloat?, scheme: ColorScheme = .light) throws {
        let content = view
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("r2a-\(name).png"))
    }

    /// The fixtures plus a second update from the first sender a minute earlier, so the first card groups.
    static var groupedItems: [MailItem] {
        var items = MailFixtures.items
        if var twin = items.first(where: { $0.id == 1 }) {
            twin.id = 101
            twin.ts -= 60
            twin.subject = "Re: " + twin.subject
            items.append(twin)
        }
        return items
    }

    func shell(_ items: [MailItem] = groupedItems) -> ShellModel {
        let actions = PreviewMailActions()
        return ShellModel(tab: .mail, sideOpen: false,
                          mail: MailViewModel(items: items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) }),
                          brief: BriefFixtures.model(mailActions: actions))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func mailFeed(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        let m = shell()
        m.mail.toggleGroup(MailFeed.threadKey(1))
        m.mail.select("i:1")
        m.mail.giveFeedback(.up)
        try write("mail-feed-\(s)", ShellView(model: m), width: Self.size.width, height: 1500, scheme: scheme)
        m.mail.dismissFeedbackPrompt()
    }

    @Test func recentRowSelectedWhileReading() throws {
        let m = shell()
        m.mail.select("i:2")
        m.mail.activate()
        try write("reader-recent-selected", ShellView(model: m), width: Self.size.width, height: Self.size.height)
    }

    @Test func heldBack() throws {
        let m = shell()
        m.mail.toggleGroup("newsletter")
        m.mail.select("i:newsletter:\(m.mail.rows.first { $0.id.hasPrefix("i:newsletter:") }?.item?.id ?? 0)")
        m.mail.giveFeedback(.up)
        try write("held-back-should-have-shown", ShellView(model: m), width: Self.size.width, height: 1700)
        m.mail.dismissFeedbackPrompt()
    }

    @Test func search() async throws {
        let m = shell()
        m.mail.beginSearch()
        await m.mail.pending?.value
        try write("search-everything", ShellView(model: m), width: Self.size.width, height: Self.size.height)
        m.mail.setSearch("from:riverside")
        await m.mail.pending?.value
        try write("search-from", ShellView(model: m), width: Self.size.width, height: Self.size.height)
    }

    @Test func whyPopover() throws {
        let m = shell()
        var item = try #require(m.mail.items.first { $0.id == 1 })
        item.needs = .reply
        m.mail.showWhy(item)
        try write("why-popover", WhyPopover(item: item, feedback: MailRowFeedback(model: m.mail)), width: 320, height: nil)
    }

    @Test func briefNextUp() async throws {
        let cal = BriefFixtures.calendar
        let tomorrow = BriefFixtures.nowStamp + 23 * 3600
        let events = [
            BriefEvent(id: "t1:\(tomorrow)", title: "Planning with the team", start: tomorrow, end: tomorrow + 3600, location: "Room 2",
                       calendar: "Work", url: "https://meet.example.org/abc", color: "#5B9CF0"),
            BriefEvent(id: "t2:\(tomorrow + 7200)", title: "Dentist", start: tomorrow + 7200, end: tomorrow + 9000,
                       location: "Harbour Dental", calendar: "Family", color: "#3FB27F"),
        ]
        let brief = BriefFixtures.model(inputs: BriefInputs(mail: MailFixtures.items, calendar: .events(events)))
        let m = ShellModel(tab: .brief, sideOpen: false, mail: MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(),
                                                                               clock: MailFixtures.clock), brief: brief)
        try write("brief-next-up", ShellView(model: m), width: Self.size.width, height: Self.size.height)
        brief.handoffs = PreviewEventHandoffs()
        brief.beginRemind(events[0])
        await brief.pending?.value
        try write("remind-popover", RemindPopover(model: brief, event: events[0]), width: 340, height: nil)
        _ = cal
    }
}
