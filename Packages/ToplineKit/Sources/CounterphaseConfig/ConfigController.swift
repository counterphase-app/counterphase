// The config folder at run time: a starter counterphase.toml when there is none, the generated files beside it, a
// directory watcher with a short debounce (editors and agents save atomically, so the file is replaced rather than
// written), parsing off the main thread, and one immutable snapshot swapped in only when the whole file passes.

import Foundation

/// Watches one directory and calls `onChange` once things settle (`debounce` after the last event).
public final class DirectoryWatcher: @unchecked Sendable {
    private let url: URL
    private let debounce: TimeInterval
    private let queue: DispatchQueue
    private let onChange: @Sendable () -> Void
    private var source: DispatchSourceFileSystemObject?
    private var pending: DispatchWorkItem?

    public init(directory: URL, debounce: TimeInterval = 0.3, queue: DispatchQueue, onChange: @escaping @Sendable () -> Void) {
        url = directory; self.debounce = debounce; self.queue = queue; self.onChange = onChange
    }

    deinit { source?.cancel() }

    /// Starts watching; false when the directory cannot be opened.
    @discardableResult
    public func start() -> Bool {
        let fd = open(url.path, O_EVTONLY)
        guard fd >= 0 else { return false }
        let src = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .rename, .delete, .extend, .attrib, .link],
                                                            queue: queue)
        src.setEventHandler { [weak self] in self?.poke() }
        src.setCancelHandler { close(fd) }
        source = src
        src.resume()
        return true
    }

    public func stop() {
        queue.async { [self] in pending?.cancel(); pending = nil }
        source?.cancel()
        source = nil
    }

    /// Restarts the debounce. Runs on `queue`.
    func poke() {
        pending?.cancel()
        let item = DispatchWorkItem { [onChange] in onChange() }
        pending = item
        queue.asyncAfter(deadline: .now() + debounce, execute: item)
    }
}

/// The current state: the snapshot in use and the last check's outcome.
public struct ConfigState: Sendable, Equatable {
    public var snapshot: ConfigSnapshot
    public var status: ConfigStatus
    public var folder: URL?
}

/// Owns one config folder. Thread-safe: all work happens on its private queue; `onUpdate` is called from there.
public final class ConfigController: @unchecked Sendable {
    public let folder: URL
    private let palettes: PaletteDefaults
    private let now: @Sendable () -> Date
    private let onUpdate: @Sendable (ConfigState) -> Void
    private let queue = DispatchQueue(label: "counterphase.config", qos: .utility)
    private var watcher: DirectoryWatcher?
    private var lastGood = ConfigSnapshot.defaults
    private var lastStatus: ConfigStatus?
    private let debounce: TimeInterval

    public init(folder: URL, palettes: PaletteDefaults, debounce: TimeInterval = 0.3, now: @escaping @Sendable () -> Date = { Date() },
                onUpdate: @escaping @Sendable (ConfigState) -> Void) {
        self.folder = folder; self.palettes = palettes; self.debounce = debounce; self.now = now; self.onUpdate = onUpdate
    }

    var configURL: URL { folder.appendingPathComponent(ConfigFiles.config) }

    /// Writes the starter and generated files, loads once (synchronously, so the first paint uses the file), then watches.
    @discardableResult
    public func start() -> ConfigState {
        queue.sync {
            prepareFolder()
            let state = load()
            let w = DirectoryWatcher(directory: folder, debounce: debounce, queue: queue) { [weak self] in self?.changed() }
            w.start()
            watcher = w
            return state
        }
    }

    public func stop() { watcher?.stop(); watcher = nil }

    /// Reads the file again now (for "Reload" and tests).
    public func reload() { queue.async { [self] in changed() } }

    /// The state now.
    public var state: ConfigState {
        queue.sync { ConfigState(snapshot: lastGood, status: lastStatus ?? Self.initialStatus(now()), folder: folder) }
    }

    static func initialStatus(_ at: Date) -> ConfigStatus {
        ConfigStatus(ok: true, revision: "missing", loadedRevision: "defaults", checkedAt: at, errors: [], warnings: [])
    }

    // MARK: On the queue

    /// Tells the owner only when the snapshot or the outcome changed (our own status writes also wake the watcher).
    private func changed() {
        let before = (lastGood.revision, lastStatus)
        let state = load()
        if before.0 == state.snapshot.revision, let old = before.1, old.sameOutcome(as: state.status) { return }
        onUpdate(state)
    }

    private func prepareFolder() {
        let fm = FileManager.default
        try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
        Self.migrateLegacyConfig(in: folder)
        if !fm.fileExists(atPath: configURL.path) {
            try? Data(ConfigGenerator.starter.utf8).write(to: configURL, options: .withoutOverwriting)
        }
        writeIfChanged(ConfigFiles.defaults, ConfigGenerator.defaultsTOML(palettes: palettes))
        writeIfChanged(ConfigFiles.schema, ConfigGenerator.schemaJSON())
        writeIfChanged(ConfigFiles.agents, ConfigGenerator.agentsMarkdown())
    }

    /// A folder from before the rename holds `antiphase.toml`. When there is no `counterphase.toml` yet, the old file
    /// becomes the new one (same settings; its `./antiphase.schema.json` reference now names the new schema file) and
    /// the old generated schema file is removed. When both exist, the new file is used and nothing is touched.
    /// Returns true when it migrated.
    @discardableResult
    public static func migrateLegacyConfig(in folder: URL, fileManager fm: FileManager = .default) -> Bool {
        let new = folder.appendingPathComponent(ConfigFiles.config)
        let old = folder.appendingPathComponent(ConfigFiles.legacyConfig)
        guard !fm.fileExists(atPath: new.path), let data = try? Data(contentsOf: old) else { return false }
        var bytes = data
        if let text = String(data: data, encoding: .utf8) {
            bytes = Data(text.replacingOccurrences(of: ConfigFiles.legacySchema, with: ConfigFiles.schema).utf8)
        }
        do { try bytes.write(to: new, options: .withoutOverwriting) } catch { return false }
        try? fm.removeItem(at: old)
        try? fm.removeItem(at: folder.appendingPathComponent(ConfigFiles.legacySchema))
        return true
    }

    /// Generated files are rewritten only when their content changes, so our own writes settle the watcher.
    private func writeIfChanged(_ name: String, _ text: String) {
        let url = folder.appendingPathComponent(name)
        let data = Data(text.utf8)
        if (try? Data(contentsOf: url)) == data { return }
        try? data.write(to: url, options: .atomic)
    }

    private func load() -> ConfigState {
        let at = now()
        let status: ConfigStatus
        if let data = try? Data(contentsOf: configURL) {
            let ev = ConfigValidator.evaluate(data: data, loadedAt: at)
            if let snap = ev.snapshot {
                if snap.revision != lastGood.revision { lastGood = snap }
            }
            status = ConfigStatus(ok: ev.ok, revision: ev.revision, loadedRevision: lastGood.revision, checkedAt: at,
                                  errors: ev.errors, warnings: ev.warnings)
        } else {
            // No file (deleted or not yet saved): the built-in settings.
            lastGood = .defaults
            status = ConfigStatus(ok: true, revision: "missing", loadedRevision: "defaults", checkedAt: at, errors: [],
                                  warnings: [ConfigIssue(.warning, "counterphase.toml is missing; using the built-in settings",
                                                         at: TOMLPosition(line: 1, column: 1))])
        }
        if lastStatus.map({ !$0.sameOutcome(as: status) }) ?? true {
            lastStatus = status
            writeIfChanged(ConfigFiles.status, ConfigGenerator.statusJSON(status))
        }
        return ConfigState(snapshot: lastGood, status: lastStatus!, folder: folder)
    }
}
