// Renders the side panel to PNG with ImageRenderer, light and dark, from synthetic fixtures: all well (the quiet
// "Everything's connected" line, unfolded), and something needs a hand (a refused mail password, an assistant out of
// credit, rules sorting while the model is missing), each as the panel alone and in the window, plus the window with
// the panel closed and the coral dot. Writes files only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct ExtrasSnapshotTests {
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

    /// The fixture shell with parcels, orders, someday reminders and two notes.
    func shell(needsHand: Bool) async -> ShellModel {
        let s = TrackingFixtures.shell()
        await s.reminders.refresh()
        let now = MailFixtures.now
        let e = s.extras
        e.orders = [
            SpendingOrder(msgId: 1, merchant: "Parcel Express", subject: "Order PX-55120 confirmed", ts: Timestamp(now.timeIntervalSince1970 - 3 * 86_400),
                          amount: OrderAmount(minor: 4599, currency: "GBP")),
            SpendingOrder(msgId: 6, merchant: "Tea Rooms", subject: "Thank you for your order TR-1102", ts: Timestamp(now.timeIntervalSince1970 - 5 * 3600),
                          amount: OrderAmount(minor: 1250, currency: "GBP")),
            SpendingOrder(msgId: 9, merchant: "Libraire du Coin", subject: "Commande confirmée", ts: Timestamp(now.timeIntervalSince1970 - 3600),
                          amount: OrderAmount(minor: 2400, currency: "EUR")),
        ]
        e.spendingOpen = .week
        e.draft = ""
        e.useNotes(MemoryQuickNotes([
            QuickNote(id: "n1", text: "Ask about the venue for the spring workshop", created: now.addingTimeInterval(-1800)),
            QuickNote(id: "n2", text: "Read https://example.com/long-read on soil", created: now.addingTimeInterval(-86_400)),
        ]))
        e.toggleList("Shopping")                // one list folded
        var h = RuntimeHealth()
        h.assistant = "Anthropic"
        h.feeds = 38
        h.calendar = .granted
        h.mail = [MailAccountHealth(id: "icloud", name: "iCloud", lastSynced: now.addingTimeInterval(-600))]
        if needsHand {
            h.mail[0].failures = 1
            h.mail[0].failingSince = now.addingTimeInterval(-300)
            h.mail[0].lastError = "unauthorised(\"IMAP authentication failed.\")"
            h.summaryError = "last request failed: http(status: 429, message: \"insufficient_quota\")"
            h.assistantFailure = .noCredit
            s.modelChip = ModelChip(classifier: "GLiNER", summaries: "Anthropic", state: .needsDownload)
        } else {
            s.modelChip = ModelChip(classifier: "GLiNER", summaries: "Anthropic", state: .ready)
            e.connectionsOpen = true
        }
        e.runtimeHealth = h
        return s
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func panel(_ scheme: ColorScheme) async throws {
        let mode = scheme == .dark ? "dark" : "light"
        let well = await shell(needsHand: false)
        #expect(well.extras.report.issues.isEmpty)
        try write("extras-panel-allwell-\(mode)", ExtrasPanel(shell: well), width: 300, height: 1900, scheme: scheme)
        try write("extras-window-allwell-\(mode)", ShellView(model: well), width: 1320, height: 900, scheme: scheme)

        let broken = await shell(needsHand: true)
        #expect(broken.extras.report.issues.map(\.id) == ["mail.login:icloud", "assistant.credit"])
        try write("extras-panel-needsahand-\(mode)", ExtrasPanel(shell: broken), width: 300, height: 2100, scheme: scheme)
        try write("extras-window-needsahand-\(mode)", ShellView(model: broken), width: 1320, height: 900, scheme: scheme)
        broken.sideOpen = false
        #expect(broken.showsNeedsHandDot)
        try write("extras-window-closed-dot-\(mode)", ShellView(model: broken), width: 1100, height: 700, scheme: scheme)
    }
}
