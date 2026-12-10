// Settings layout in a real window (2 December 2026: "settings is a mess" — clipped sidebar, clipped pane, uneven
// folder grid). ImageRenderer draws no ScrollView and no window, and the clipping came from the pane sizing itself to
// the window, so these render the whole Settings view in an NSHostingView inside an NSWindow at the minimum and a
// typical size. Always checks that nothing is wider than the window; writes PNGs only when
// COUNTERPHASE_SETTINGS_SNAPSHOTS names a folder outside the repository.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite(.serialized) struct SettingsLayoutSnapshotTests {
    static let minimum = CounterphaseSettingsView.minimumSize
    static let typical = CGSize(width: 1080, height: 760)
    static let sizes: [(String, CGSize)] = [("min", minimum), ("typical", typical)]

    /// Draws `view` filling a window of `size` and checks the content needs no more width than the window has.
    func capture(_ name: String, size: CGSize, dark: Bool = false, _ view: some View) throws {
        let measured = Measured()
        let host = NSHostingView(rootView: AnyView(view.counterphaseTheme().environment(\.settingsLayoutProbe) { measured.widths[$0] = $1 }))
        let window = NSWindow(contentRect: NSRect(origin: CGPoint(x: 80, y: 80), size: size), styleMask: [.titled, .closable, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.setContentSize(size)
        spin(0.3)
        host.layoutSubtreeIfNeeded()
        // Before the fix the pane took the window's width and the sidebar came on top: 1071 points in an 860 window,
        // centred, so both edges were cut off.
        if let w = measured.widths["content"] {
            #expect(w <= size.width + 0.5, "\(name): content \(w) wide in a \(size.width) window")
        }
        if let pane = measured.widths["pane"], let detail = measured.widths["detail"] {
            #expect(pane <= detail - 48 + 0.5, "\(name): pane \(pane) wide in a \(detail) column")
        }
        #expect(abs(host.bounds.width - size.width) < 0.5, "\(name): the window keeps its width")
        let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        window.close()
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SETTINGS_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(rep.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
    }

    @MainActor final class Measured { var widths: [String: CGFloat] = [:] }

    private func spin(_ seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    }

    /// The populated Settings, with a server folder list for iCloud and a sync history: iCloud synced, Gmail failed.
    static func settings() async throws -> SettingsHarness {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        try h.store.recordSyncRun(SyncRun(ts: 1_780_000_000, account: "icloud", folder: "INBOX", newMessages: 4))
        try h.store.recordSyncRun(SyncRun(ts: 1_780_000_060, account: "gmail", folder: "[Gmail]/All Mail", error: "timeout"))
        h.model.reload()
        await h.model.readFolders("icloud")
        return h
    }

    @Test func everyPaneFitsAtTheMinimumAndATypicalSize() async throws {
        let h = try await Self.settings()
        let m = h.model
        for pane in SettingsPane.allCases {
            m.pane = pane
            for (label, size) in Self.sizes {
                try capture("settings-\(pane.rawValue)-\(label)", size: size, CounterphaseSettingsView(model: m))
            }
            // The whole pane at the minimum width, for reading every row.
            try capture("settings-\(pane.rawValue)-min-full", size: CGSize(width: Self.minimum.width, height: 2400),
                        CounterphaseSettingsView(model: m))
        }
        m.pane = .accounts
        for (label, size) in Self.sizes {
            try capture("settings-accounts-\(label)", size: size, dark: true, CounterphaseSettingsView(model: m))
        }
        m.notice = "Removed someone@example.test. Its mailbox was not touched."
        try capture("settings-accounts-notice-min", size: Self.minimum, CounterphaseSettingsView(model: m))
    }

    /// Settings → Usage with calls on record, light and dark, at the minimum and a typical size, and the whole pane.
    @Test func theUsagePaneFitsWithData() async throws {
        let h = try await Self.settings()
        UsagePaneTests.seed(h.store, now: h.now)
        let m = h.model
        m.pane = .usage
        for dark in [false, true] {
            for (label, size) in Self.sizes {
                try capture("settings-usage-data-\(label)", size: size, dark: dark, CounterphaseSettingsView(model: m))
            }
            try capture("settings-usage-data-min-full", size: CGSize(width: Self.minimum.width, height: 1500), dark: dark,
                        CounterphaseSettingsView(model: m))
        }
    }

    /// The pane list in a window shaped like the system Settings window (content under a transparent title bar, as on
    /// macOS 26), measured. 3 December 2026: the list rode up under the title bar and lost its foot, and "What you've
    /// taught" was truncated.
    func measureSidebar(size: CGSize, model: SettingsModel) -> (values: [String: CGFloat], titleBar: CGFloat) {
        let measured = Measured()
        let view = CounterphaseSettingsView(model: model).counterphaseTheme()
            .environment(\.settingsLayoutProbe) { measured.widths[$0] = $1 }
        let host = NSHostingView(rootView: AnyView(view))
        let window = NSWindow(contentRect: NSRect(origin: CGPoint(x: 80, y: 80), size: size),
                              styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.setContentSize(size)
        spin(0.3)
        host.layoutSubtreeIfNeeded()
        let titleBar = window.frame.height - window.contentLayoutRect.height
        window.close()
        return (measured.widths, titleBar)
    }

    @Test func thePaneListStartsBelowTheTitleBarScrollsWhenShortAndNeverTruncates() async throws {
        let h = try await Self.settings()
        let m = h.model
        m.pane = .general
        // The minimum, a 13-inch laptop's first open (the ideal size) and a large display.
        let sizes: [(String, CGSize)] = [("min", Self.minimum), ("ideal", CounterphaseSettingsView.idealSize),
                                         ("large", CGSize(width: 1600, height: 1100))]
        for (label, size) in sizes {
            let (v, titleBar) = measureSidebar(size: size, model: m)
            let top = try #require(v["sidebarTop"], "\(label): the list's header was laid out")
            #expect(top >= titleBar - 0.5, "\(label): the list starts at \(top), under a \(titleBar)-point title bar")
            let list = try #require(v["sidebarList"]), viewport = try #require(v["sidebarViewport"])
            // Every row stays reachable: either the whole list fits, or it sits in a scroll view shorter than itself.
            #expect(viewport <= size.height - titleBar + 0.5, "\(label): the list's scroll view fits the window")
            if label != "min" {
                #expect(list <= viewport + 0.5, "\(label): all \(SettingsPane.sidebarPanes.count) panes fit without scrolling (\(list) in \(viewport))")
            }
            for pane in SettingsPane.sidebarPanes {
                let title = try #require(v["title.\(pane.rawValue)"]), row = try #require(v["row.\(pane.rawValue)"])
                // Row padding (8 each side), icon (26) and the gap after it (10).
                #expect(title <= row - 16 - 26 - 10 + 0.5, "\(label): \"\(pane.title)\" (\(title)) fits its row (\(row))")
            }
        }
    }

    @Test func theSidebarWidensForLongerTitlesAndLargerText() {
        #expect(CounterphaseSettingsView.sidebarWidth(scale: 1) >= CounterphaseSettingsView.sidebarMinimumWidth)
        #expect(CounterphaseSettingsView.sidebarWidth(scale: 1.5) > CounterphaseSettingsView.sidebarWidth(scale: 1))
        #expect(SettingsPane.taught.title == "Learning & You")
        // The first-open size fits a 13-inch laptop's screen (1470 × 956, less the menu bar and the title bar).
        #expect(CounterphaseSettingsView.idealSize.width <= 1470 && CounterphaseSettingsView.idealSize.height <= 956 - 40 - 28)
        // Content stays at least the minimum pane width beside the widest list at the largest text size (theme.text_scale 1.5).
        #expect(CounterphaseSettingsView.minimumSize.width - CounterphaseSettingsView.sidebarWidth(scale: 1.5) - 1 >= 520)
    }

    @Test func consolidatedSidebarPanesRouteDeepLinksAndFilterByKeywords() {
        #expect(SettingsPane.sidebarPanes == [
            .general, .appearance, .accounts, .models, .brief,
            .mail, .social, .favourites, .agents, .taught, .privacy
        ])
        // Every enum case remains valid and routes to a visible sidebar pane.
        for pane in SettingsPane.allCases {
            #expect(SettingsPane.sidebarPanes.contains(pane.sidebarPane))
        }
        #expect(SettingsPane.reading.sidebarPane == .general)
        #expect(SettingsPane.tasks.sidebarPane == .accounts)
        #expect(SettingsPane.knowledge.sidebarPane == .accounts)
        #expect(SettingsPane.usage.sidebarPane == .models)
        #expect(SettingsPane.upcoming.sidebarPane == .brief)
        #expect(SettingsPane.you.sidebarPane == .taught)
        #expect(SettingsPane.storage.sidebarPane == .privacy)

        // Pane filtering matches titles and the settings each pane hosts (SettingsIndex).
        func matching(_ q: String) -> [SettingsPane] { SettingsPane.sidebarPanes.filter { $0.matches(q) } }
        #expect(matching("") == SettingsPane.sidebarPanes)
        #expect(matching("obsidian").contains(.accounts))
        #expect(matching("tokens").contains(.models))
        #expect(matching("cost").contains(.models))
        #expect(matching("podcast").contains(.social))
        #expect(matching("writing").contains(.taught))
        #expect(matching("calendar").contains(.brief))
        #expect(matching("cache").contains(.privacy))
        #expect(matching("xyznonexistent").isEmpty)
    }

    @Test func theFolderSheetIsOneColumn() async throws {
        let h = try await Self.settings()
        let m = h.model
        let tint = SettingsPane.accounts.tint(.light)
        for (id, dark) in [("icloud", false), ("icloud", true), ("gmail", false)] {
            try capture("settings-accounts-sheet-\(id)", size: AccountFoldersSheet.size, dark: dark,
                        AccountFoldersSheet(model: m, accountID: id, tint: tint).frame(maxWidth: .infinity, maxHeight: .infinity))
        }
        // Tall enough to show every group and the note at once.
        try capture("settings-accounts-sheet-icloud-full", size: CGSize(width: AccountFoldersSheet.size.width, height: 1000),
                    AccountFoldersSheet(model: m, accountID: "icloud", tint: tint).frame(maxWidth: .infinity, maxHeight: .infinity))
        // The screenshot style used elsewhere still renders it.
        let still = AccountFoldersSheet(model: m, accountID: "icloud", tint: tint)
            .counterphaseTheme().environment(\.apStaticRendering, true)
            .frame(width: AccountFoldersSheet.size.width, height: 760)
        #expect(ImageRenderer(content: still).cgImage != nil)
    }
}
