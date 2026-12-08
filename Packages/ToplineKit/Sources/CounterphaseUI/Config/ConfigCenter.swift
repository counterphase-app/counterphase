// The app's side of counterphase.toml: the folder the user picked (kept as a security-scoped bookmark in the store),
// the controller that watches it, and the snapshot in use, published on the main actor. Hold ⌥ at launch to start
// on the built-in settings.

import Foundation
import AppKit
import Observation
import CounterphaseConfig
import CounterphaseStore

@MainActor @Observable
public final class ConfigCenter {
    public private(set) var snapshot: ConfigSnapshot = .defaults
    public private(set) var status: ConfigStatus?
    public private(set) var folder: URL?
    /// Started without the file because ⌥ was held at launch.
    public private(set) var skippedAtLaunch = false
    /// Why the folder could not be used (bookmark stale, no access).
    public private(set) var folderProblem: String?

    public var values: ConfigValues { snapshot.values }

    /// Called with the old and new snapshot whenever the one in use changes.
    @ObservationIgnored public var onChange: (@MainActor (ConfigSnapshot, ConfigSnapshot) -> Void)?
    @ObservationIgnored private let store: CounterphaseStore?
    @ObservationIgnored private var controller: ConfigController?
    @ObservationIgnored private var scoped: URL?

    public static let bookmarkKey = "config.folder"

    public init(store: CounterphaseStore?) { self.store = store }

    /// The suggested folder: ~/.config/counterphase in the user's real home (not the sandbox container), or
    /// ~/.config/antiphase from before the rename when only that one exists (choosing it migrates the file inside).
    public static var suggestedFolder: URL {
        let home = getpwuid(getuid()).flatMap { $0.pointee.pw_dir.map { String(cString: $0) } } ?? NSHomeDirectory()
        return suggestedFolder(home: URL(fileURLWithPath: home))
    }

    nonisolated static func suggestedFolder(home: URL, fileManager fm: FileManager = .default) -> URL {
        let new = home.appendingPathComponent(".config/counterphase", isDirectory: true)
        let old = home.appendingPathComponent(".config/antiphase", isDirectory: true)
        return !fm.fileExists(atPath: new.path) && fm.fileExists(atPath: old.path) ? old : new
    }

    /// Resumes the saved folder, if any.
    public func start(skip: Bool = NSEvent.modifierFlags.contains(.option)) {
        guard controller == nil, let store else { return }
        if skip { skippedAtLaunch = true; return }
        guard let encoded = try? store.setting(Self.bookmarkKey), let data = Data(base64Encoded: encoded) else { return }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope], relativeTo: nil, bookmarkDataIsStale: &stale) else {
            folderProblem = "The config folder could not be found. Choose it again."
            return
        }
        if stale, let fresh = try? url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil) {
            try? store.setSetting(Self.bookmarkKey, fresh.base64EncodedString())
        }
        open(url)
    }

    /// Uses `url` from now on and remembers it.
    public func use(folder url: URL) {
        let data = try? url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
        try? store?.setSetting(Self.bookmarkKey, data?.base64EncodedString())
        stop()
        skippedAtLaunch = false
        open(url)
    }

    /// Stops reading the file; the built-in settings apply again.
    public func forget() {
        try? store?.setSetting(Self.bookmarkKey, nil)
        stop()
        folder = nil
        status = nil
        publish(.defaults)
    }

    public func reload() { controller?.reload() }

    public func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = "Use This Folder"
        panel.message = "Choose a folder for counterphase.toml. ~/.config/counterphase works well, and can live in a dotfiles repository."
        let suggested = Self.suggestedFolder
        try? FileManager.default.createDirectory(at: suggested, withIntermediateDirectories: true)   // allowed only outside the sandbox
        panel.directoryURL = folder ?? (FileManager.default.fileExists(atPath: suggested.path) ? suggested : suggested.deletingLastPathComponent())
        // A sheet on the window it was asked from (Settings), so focus comes back there.
        FilePanels.present(panel, preferSettings: false) { [weak self] url in if let url { self?.use(folder: url) } }
    }

    public func reveal() {
        guard let folder else { return }
        NSWorkspace.shared.activateFileViewerSelecting([folder.appendingPathComponent(ConfigFiles.config)])
    }

    // MARK: -

    private func open(_ url: URL) {
        folderProblem = nil
        if url.startAccessingSecurityScopedResource() { scoped = url }
        folder = url
        let c = ConfigController(folder: url, palettes: APPalette.configDefaults()) { [weak self] state in
            Task { @MainActor in self?.apply(state) }
        }
        controller = c
        apply(c.start())
    }

    private func stop() {
        controller?.stop()
        controller = nil
        scoped?.stopAccessingSecurityScopedResource()
        scoped = nil
    }

    func apply(_ state: ConfigState) {
        status = state.status
        publish(state.snapshot)
    }

    private func publish(_ new: ConfigSnapshot) {
        guard new != snapshot else { return }
        let old = snapshot
        snapshot = new
        onChange?(old, new)
    }

    /// One line for Settings: what is in use and whether the last save was taken.
    public var summary: String {
        if skippedAtLaunch { return "Started on the built-in settings (⌥ held at launch)." }
        if let folderProblem { return folderProblem }
        guard folder != nil, let status else { return "No config folder chosen. Counterphase uses Settings and its built-in values." }
        if !status.ok, let e = status.errors.first {
            let end = e.message.hasSuffix(".") || e.message.hasSuffix("?") ? "" : "."
            return "The last save was not applied: line \(e.line), column \(e.column): \(e.message)\(end) Still using the previous version."
        }
        let n = snapshot.setKeys.subtracting(["schema"]).count
        let warn = status.warnings.isEmpty ? "" : " · \(status.warnings.count) \(status.warnings.count == 1 ? "warning" : "warnings")"
        return (n == 0 ? "In use, nothing overridden" : "In use, \(n) \(n == 1 ? "setting" : "settings") overridden") + warn + "."
    }
}
