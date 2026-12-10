// Software updates (Sparkle 2, docs/distribution.md → Updates): Settings → General's two switches and "Check Now", and
// the app menu's "Check for Updates…". Sparkle itself lives only in the app target (CounterphaseApp/SoftwareUpdater
// .swift), behind `UpdateDriving`, so this package and its tests never link it. Release builds with a public key get
// a driver; Debug builds and builds without a key get none, and the pane says why.

import SwiftUI
import CounterphaseCore

/// What Settings needs from the updater. Sparkle keeps the choices in the app's own defaults.
@MainActor public protocol UpdateDriving: AnyObject {
    var automaticallyChecksForUpdates: Bool { get set }
    var automaticallyDownloadsUpdates: Bool { get set }
    /// False while a check or an install is already under way.
    var canCheckForUpdates: Bool { get }
    var lastUpdateCheckDate: Date? { get }
    func checkForUpdates()
}

/// The updater as SwiftUI sees it: the switches, whether "Check Now" can run, when it last looked.
@MainActor @Observable public final class SoftwareUpdates {
    @ObservationIgnored private let driver: any UpdateDriving
    public private(set) var checksAutomatically: Bool
    public private(set) var downloadsAutomatically: Bool
    public private(set) var canCheck: Bool
    public private(set) var lastCheck: Date?

    public init(driver: any UpdateDriving) {
        self.driver = driver
        checksAutomatically = driver.automaticallyChecksForUpdates
        downloadsAutomatically = driver.automaticallyDownloadsUpdates
        canCheck = driver.canCheckForUpdates
        lastCheck = driver.lastUpdateCheckDate
    }

    /// "Check for updates automatically". Off also stops automatic installs, which need the daily check.
    public func setChecksAutomatically(_ on: Bool) {
        driver.automaticallyChecksForUpdates = on
        if !on, driver.automaticallyDownloadsUpdates { driver.automaticallyDownloadsUpdates = false }
        refresh()
    }

    /// "Download and install automatically": also turns the daily check on, since it depends on it.
    public func setDownloadsAutomatically(_ on: Bool) {
        if on, !driver.automaticallyChecksForUpdates { driver.automaticallyChecksForUpdates = true }
        driver.automaticallyDownloadsUpdates = on
        refresh()
    }

    public func checkNow() {
        guard driver.canCheckForUpdates else { return }
        driver.checkForUpdates()
        refresh()
    }

    /// Reads the driver again (Sparkle changes `canCheckForUpdates` and the last check by itself).
    public func refresh() {
        checksAutomatically = driver.automaticallyChecksForUpdates
        downloadsAutomatically = driver.automaticallyDownloadsUpdates
        canCheck = driver.canCheckForUpdates
        lastCheck = driver.lastUpdateCheckDate
    }

    /// "Last checked 2 hours ago" / "Not checked yet".
    public func lastCheckText(now: Date) -> String {
        guard let lastCheck else { return "Not checked yet" }
        if now.timeIntervalSince(lastCheck) < 60 { return "Last checked just now" }
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return "Last checked " + f.localizedString(for: lastCheck, relativeTo: now)
    }
}

/// The version people see and the build, from the app's Info.plist ("0.1.0 (1234)").
public enum AppVersion {
    public static func text(_ info: [String: Any]? = Bundle.main.infoDictionary) -> String {
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        guard let build = info?["CFBundleVersion"] as? String, !build.isEmpty else { return short }
        return "\(short) (\(build))"
    }
}

/// "Check for Updates…" in the app menu, greyed while a check is under way.
public struct CheckForUpdatesButton: View {
    var updates: SoftwareUpdates
    public init(updates: SoftwareUpdates) { self.updates = updates }
    public var body: some View {
        Button("Check for Updates…") { updates.checkNow() }
            .disabled(!updates.canCheck)
    }
}

// MARK: - Settings → General

struct GeneralPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    /// Report a Problem…, opened from the About card on this window.
    @State private var report: ReportProblemModel?

    var body: some View {
        GuidedTitle(symbol: "gearshape", title: "General",
                    subtitle: "Updates, how links open, and the version of \(Brand.name) on this Mac.", tint: tint).settingAnchor("pane.general")
        if let updates = model.services.updates {
            UpdatesCard(updates: updates, tint: tint, now: model.services.now).settingAnchor("general.updates")
        } else {
            GuidedCard {
                InfoHeading("Updates", info: "Release builds look for a new version once a day and ask before installing, unless you let them install by themselves.", tint: tint)
                GuidedNote(model.services.updatesOffReason)
            }
            .settingAnchor("general.updates")
        }
        ReadingLinksCard(tint: tint).settingAnchor("general.openLinks")
        AboutCard(tint: tint, report: model.services.reportProblem) { report = $0 }
            .reportProblemSheet($report)
    }
}

/// Settings → General → About: the version, the beta line and Report a Problem… (owner, 4 December 2026).
private struct AboutCard: View {
    @Environment(\.apPalette) private var p
    var tint: Color
    var report: @MainActor () -> ReportProblemModel?
    var open: (ReportProblemModel) -> Void

    var body: some View {
        GuidedCard {
            InfoHeading("About", info: BetaNotice.detail, tint: tint)
            GuidedNote("Version \(AppVersion.text())")
            BetaNoticeLine()
            HStack(spacing: 12) {
                QuietButton(title: "Report a Problem…", color: tint) { if let m = report() { open(m) } }
                    .help("Write to the person who makes \(Brand.name). You see exactly what is sent; diagnostics are off unless you turn them on. Also in the Help menu.")
                    .settingAnchor("general.reportProblem")
                Spacer(minLength: 0)
                Button { SafeOpen.open(BetaNotice.supportURL, provenance: .appBuilt) } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "cup.and.saucer")
                            .font(.system(size: 11))
                        Text("Buy me a coffee")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(p.dim)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Counterphase is free and open source. Optional tip jar if you enjoy using it.")
            }
            Divider().opacity(0.45).padding(.top, 2)
            HStack(spacing: 6) {
                Text("Built by Marc Puricelli with")
                    .font(.system(size: 11.5)).foregroundStyle(p.faint)
                ClaudeMark().frame(width: 12, height: 12).foregroundStyle(p.faint).help("Claude")
                AntigravityMark().frame(width: 12, height: 12).foregroundStyle(p.faint).help("Antigravity")
                CodexMark().frame(width: 12, height: 12).foregroundStyle(p.faint).help("Codex")
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Built by Marc Puricelli with Claude, Antigravity, and Codex")
        }
        .settingAnchor("general.about")
    }
}

/// Subtle monochrome Claude starburst mark.
private struct ClaudeMark: Shape {
    func path(in rect: CGRect) -> Path {
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let r = min(rect.width, rect.height) * 0.48
        let inner = r * 0.22
        var path = Path()
        for i in 0..<8 {
            let a = CGFloat(i) * (.pi / 4)
            let p1 = CGPoint(x: c.x + cos(a) * inner, y: c.y + sin(a) * inner)
            let p2 = CGPoint(x: c.x + cos(a) * r, y: c.y + sin(a) * r)
            path.move(to: p1)
            path.addLine(to: p2)
        }
        return path.strokedPath(StrokeStyle(lineWidth: max(1.2, rect.width * 0.13), lineCap: .round))
    }
}

/// Subtle monochrome Antigravity curved-A apex mark.
private struct AntigravityMark: Shape {
    func path(in rect: CGRect) -> Path {
        let w = rect.width, h = rect.height
        var path = Path()
        path.move(to: CGPoint(x: w * 0.16, y: h * 0.86))
        path.addQuadCurve(to: CGPoint(x: w * 0.50, y: h * 0.12), control: CGPoint(x: w * 0.34, y: h * 0.34))
        path.addQuadCurve(to: CGPoint(x: w * 0.84, y: h * 0.86), control: CGPoint(x: w * 0.66, y: h * 0.34))
        path.move(to: CGPoint(x: w * 0.28, y: h * 0.66))
        path.addQuadCurve(to: CGPoint(x: w * 0.72, y: h * 0.66), control: CGPoint(x: w * 0.50, y: h * 0.52))
        return path.strokedPath(StrokeStyle(lineWidth: max(1.3, w * 0.14), lineCap: .round, lineJoin: .round))
    }
}

/// Subtle monochrome Codex (OpenAI) six-petal knot mark.
private struct CodexMark: Shape {
    func path(in rect: CGRect) -> Path {
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let r = min(rect.width, rect.height) * 0.34
        let orbit = r * 0.58
        var path = Path()
        for i in 0..<6 {
            let a = CGFloat(i) * (.pi / 3) - .pi / 6
            let center = CGPoint(x: c.x + cos(a) * orbit, y: c.y + sin(a) * orbit)
            path.addEllipse(in: CGRect(x: center.x - r * 0.62, y: center.y - r * 0.62, width: r * 1.24, height: r * 1.24))
        }
        return path.strokedPath(StrokeStyle(lineWidth: max(0.95, rect.width * 0.095)))
    }
}

private struct UpdatesCard: View {
    @Environment(\.apPalette) private var p
    var updates: SoftwareUpdates
    var tint: Color
    var now: @Sendable () -> Date

    var body: some View {
        GuidedCard {
            InfoHeading("Updates", info: "\(Brand.name) looks for a new version once a day, from its own website. Each update is signed, and checked against that signature before it is installed.", tint: tint)
            GuidedSwitchRow("Check for updates automatically",
                            on: Binding(get: { updates.checksAutomatically }, set: { updates.setChecksAutomatically($0) }))
                .settingAnchor("general.checkUpdates")
                .help("Once a day. Off: only when you choose Check for Updates.")
            GuidedSwitchRow("Download and install automatically",
                            on: Binding(get: { updates.downloadsAutomatically }, set: { updates.setDownloadsAutomatically($0) }))
                .padding(.leading, 18)
                .settingAnchor("general.installUpdates")
                .disabled(!updates.checksAutomatically)
                .help("New versions download in the background and install when you quit. Off: \(Brand.name) asks first.")
            HStack(spacing: 12) {
                QuietButton(title: "Check Now") { updates.checkNow() }
                    .disabled(!updates.canCheck)
                GuidedNote(updates.lastCheckText(now: now()))
                Spacer(minLength: 0)
            }
        }
        .onAppear { updates.refresh() }
    }
}
