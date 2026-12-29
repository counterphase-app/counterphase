// Sparkle 2 updates (docs/distribution.md → Updates). The only file that imports Sparkle; Settings → General and the
// menu talk to it through CounterphaseUI's `SoftwareUpdates`.
//
// Sandboxed: Sparkle's Installer XPC service does the install (SUEnableInstallerLauncherService in
// Config/Counterphase-Info.plist; the -spks/-spki mach-lookup exceptions in Counterphase.entitlements). Downloads use the
// app's own network entitlement, so the Downloader service stays off.
//
// Release builds with an update key check once a day (SUScheduledCheckInterval). Debug builds never start Sparkle, and
// nor does a build without SUPublicEDKey or SUFeedURL: Sparkle would refuse every update and show an error at launch.

import Foundation
import Combine
import Sparkle
import CounterphaseUI

@MainActor final class SparkleUpdater: UpdateDriving {
    private let controller: SPUStandardUpdaterController
    private var observations: [AnyCancellable] = []
    /// Told when Sparkle changes what Settings shows (a check starts or ends).
    var changed: (@MainActor () -> Void)?

    private init() {
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
        let updater = controller.updater
        observations = [
            updater.publisher(for: \.canCheckForUpdates).receive(on: DispatchQueue.main).sink { [weak self] _ in
                MainActor.assumeIsolated { self?.changed?() }
            },
            updater.publisher(for: \.lastUpdateCheckDate).receive(on: DispatchQueue.main).sink { [weak self] _ in
                MainActor.assumeIsolated { self?.changed?() }
            },
        ]
    }

    var automaticallyChecksForUpdates: Bool {
        get { controller.updater.automaticallyChecksForUpdates }
        set { controller.updater.automaticallyChecksForUpdates = newValue }
    }

    var automaticallyDownloadsUpdates: Bool {
        get { controller.updater.automaticallyDownloadsUpdates }
        set { controller.updater.automaticallyDownloadsUpdates = newValue }
    }

    var canCheckForUpdates: Bool { controller.updater.canCheckForUpdates }
    var lastUpdateCheckDate: Date? { controller.updater.lastUpdateCheckDate }
    func checkForUpdates() { controller.checkForUpdates(nil) }

    /// The app's updater, or nil with the reason Settings → General shows.
    static func make(info: [String: Any]? = Bundle.main.infoDictionary) -> (SoftwareUpdates?, String) {
        #if DEBUG
        return (nil, "This is a development build, so it does not check for updates. Release builds look once a day.")
        #else
        let key = (info?["SUPublicEDKey"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        let feed = (info?["SUFeedURL"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        guard !key.isEmpty, URL(string: feed)?.scheme == "https" else {
            return (nil, "This build has no update key, so it does not check for updates. Download new versions from the website.")
        }
        let driver = SparkleUpdater()
        let updates = SoftwareUpdates(driver: driver)
        driver.changed = { [weak updates] in updates?.refresh() }
        return (updates, "")
        #endif
    }
}
