// Settings → General's updates card and the app menu's Check for Updates…, on a fake updater: Sparkle is only in the app
// target, so nothing here checks, downloads or opens a window. Renders go through ImageRenderer, off screen.

import Testing
import Foundation
import SwiftUI
@testable import CounterphaseUI

@MainActor private final class FakeUpdater: UpdateDriving {
    var automaticallyChecksForUpdates = true
    var automaticallyDownloadsUpdates = false
    var canCheckForUpdates = true
    var lastUpdateCheckDate: Date?
    var checks = 0
    func checkForUpdates() { checks += 1; canCheckForUpdates = false }
}

@MainActor @Suite struct UpdatesSettingsTests {
    @Test func startsFromWhatTheUpdaterHas() {
        let d = FakeUpdater()
        d.automaticallyDownloadsUpdates = true
        let u = SoftwareUpdates(driver: d)
        #expect(u.checksAutomatically && u.downloadsAutomatically && u.canCheck)
        #expect(u.lastCheck == nil)
    }

    @Test func automaticInstallsNeedTheDailyCheck() {
        let d = FakeUpdater()
        d.automaticallyChecksForUpdates = false
        let u = SoftwareUpdates(driver: d)
        u.setDownloadsAutomatically(true)
        #expect(d.automaticallyChecksForUpdates && d.automaticallyDownloadsUpdates)
        #expect(u.checksAutomatically && u.downloadsAutomatically)
        u.setChecksAutomatically(false)
        #expect(!d.automaticallyChecksForUpdates && !d.automaticallyDownloadsUpdates)
        #expect(!u.checksAutomatically && !u.downloadsAutomatically)
        u.setChecksAutomatically(true)
        #expect(d.automaticallyChecksForUpdates && !d.automaticallyDownloadsUpdates)
        u.setDownloadsAutomatically(false)
        #expect(d.automaticallyChecksForUpdates)
    }

    @Test func checkNowOnlyWhenTheUpdaterCan() {
        let d = FakeUpdater()
        let u = SoftwareUpdates(driver: d)
        u.checkNow()
        #expect(d.checks == 1)
        #expect(!u.canCheck)
        u.checkNow()
        #expect(d.checks == 1)
        d.canCheckForUpdates = true
        d.lastUpdateCheckDate = Date(timeIntervalSince1970: 1_796_320_000)
        u.refresh()
        #expect(u.canCheck)
        #expect(u.lastCheck == d.lastUpdateCheckDate)
    }

    @Test func saysWhenItLastLooked() {
        let d = FakeUpdater()
        let u = SoftwareUpdates(driver: d)
        let now = Date(timeIntervalSince1970: 1_796_320_800)
        #expect(u.lastCheckText(now: now) == "Not checked yet")
        d.lastUpdateCheckDate = now.addingTimeInterval(-20)
        u.refresh()
        #expect(u.lastCheckText(now: now) == "Last checked just now")
        d.lastUpdateCheckDate = now.addingTimeInterval(-2 * 3600)
        u.refresh()
        #expect(u.lastCheckText(now: now).hasPrefix("Last checked "))
        #expect(u.lastCheckText(now: now).contains("2"))
    }

    @Test func versionTextShowsVersionAndBuild() {
        #expect(AppVersion.text(["CFBundleShortVersionString": "0.2.0", "CFBundleVersion": "1234"]) == "0.2.0 (1234)")
        #expect(AppVersion.text(["CFBundleShortVersionString": "0.2.0"]) == "0.2.0")
        #expect(AppVersion.text(nil) == "?")
    }

    @Test func generalIsAPaneAndRendersWithAndWithoutAnUpdater() throws {
        #expect(SettingsPane.allCases.first == .general)
        #expect(SettingsPane.general.title == "General")
        let h = try SettingsHarness()
        #expect(h.model.services.updates == nil)
        h.model.pane = .general
        let without = CounterphaseSettingsView(model: h.model).counterphaseTheme().frame(width: 1040, height: 720)
        #expect(ImageRenderer(content: without).cgImage != nil)

        var services = h.services
        services.updates = SoftwareUpdates(driver: FakeUpdater())
        services.updatesOffReason = "This is a development build."
        let m = SettingsModel(services: services)
        m.pane = .general
        let with = CounterphaseSettingsView(model: m).counterphaseTheme().frame(width: 1040, height: 720)
        #expect(ImageRenderer(content: with).cgImage != nil)
        #expect(ImageRenderer(content: CheckForUpdatesButton(updates: services.updates!)).cgImage != nil)
    }
}
