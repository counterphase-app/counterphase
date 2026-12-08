// Parakeet inside Counterphase for voice dictation (8 December 2026). `SpeechModelManager` knows which copy of the
// model to use (Counterphase's own download, a folder the owner chose, or one another app left on this Mac;
// SpeechModelDiscovery), downloads Counterphase's copy on request with live progress, cancels it, and removes it.
// `InAppDictation` records like the local-server engine and hands the recording to the shared `ParakeetRuntime`,
// which loads the weights on first use and drops them after three quiet minutes.

import CounterphaseModels
import CounterphaseSpeech
import Foundation
import Observation

/// Keeps a chosen model folder across launches (a security-scoped bookmark in the sandboxed app).
@MainActor public protocol SpeechModelBookmarks: AnyObject {
    /// The folder, with access started; nil when none was chosen or it has gone.
    func resolve() -> URL?
    func save(_ url: URL) -> Bool
    func clear()
}

/// The real one: an app-scoped, read-only bookmark in UserDefaults. Access starts once and lasts while the app runs.
@MainActor public final class DefaultsSpeechModelBookmarks: SpeechModelBookmarks {
    private let defaults: UserDefaults
    private var accessed: URL?

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func resolve() -> URL? {
        if let accessed { return accessed }
        guard let data = defaults.data(forKey: VoiceDictationSettings.modelFolderBookmarkKey) else { return nil }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope, .withoutUI], relativeTo: nil,
                                 bookmarkDataIsStale: &stale) else { return nil }
        _ = url.startAccessingSecurityScopedResource()
        if stale, let fresh = Self.bookmark(url) { defaults.set(fresh, forKey: VoiceDictationSettings.modelFolderBookmarkKey) }
        accessed = url
        return url
    }

    public func save(_ url: URL) -> Bool {
        guard let data = Self.bookmark(url) else { return false }
        clear()
        defaults.set(data, forKey: VoiceDictationSettings.modelFolderBookmarkKey)
        return resolve() != nil
    }

    public func clear() {
        accessed?.stopAccessingSecurityScopedResource()
        accessed = nil
        defaults.removeObject(forKey: VoiceDictationSettings.modelFolderBookmarkKey)
    }

    private static func bookmark(_ url: URL) -> Data? {
        try? url.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess], includingResourceValuesForKeys: nil, relativeTo: nil)
    }
}

@MainActor @Observable
public final class SpeechModelManager {
    /// The download's state. Which copy is in use is `active`.
    public enum Phase: Equatable, Sendable {
        case idle
        case downloading(done: Int64, total: Int64)
        case failed(String)

        public var isDownloading: Bool { if case .downloading = self { true } else { false } }
    }

    /// The app's one manager: Settings and the microphone button see the same state.
    public static let shared = SpeechModelManager.live()

    public private(set) var phase: Phase = .idle
    /// Every complete copy found, best first. Counterphase's own copy counts only once its files are verified.
    public private(set) var found: [SpeechModelLocation] = []
    /// Whether the Mac has been looked at since launch.
    public private(set) var hasChecked = false
    /// A folder the owner pointed at that holds no Parakeet copy.
    public private(set) var folderProblem: String?

    /// The copy dictation uses.
    public var active: SpeechModelLocation? { found.first }
    public var downloadSize: Int64 { installer?.totalBytes ?? ParakeetModel.downloadSize }
    public var isSupported: Bool { installer != nil && supported }

    @ObservationIgnored private let installer: (any SpeechModelInstalling)?
    @ObservationIgnored private let discover: @Sendable (URL?) -> [SpeechModelLocation]
    @ObservationIgnored private let bookmarks: any SpeechModelBookmarks
    @ObservationIgnored private let unloadModel: @Sendable () async -> Void
    @ObservationIgnored private let supported: Bool
    @ObservationIgnored private var download: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    public init(installer: (any SpeechModelInstalling)?, discover: @escaping @Sendable (URL?) -> [SpeechModelLocation],
                bookmarks: any SpeechModelBookmarks, unloadModel: @escaping @Sendable () async -> Void = {},
                supported: Bool = ParakeetModel.isSupported) {
        self.installer = installer
        self.discover = discover
        self.bookmarks = bookmarks
        self.unloadModel = unloadModel
        self.supported = supported
    }

    static func live() -> SpeechModelManager {
        let installer = try? ParakeetInstaller.applicationSupport()
        return SpeechModelManager(
            installer: installer,
            discover: { chosen in
                guard let discovery = SpeechModelDiscovery.system(chosenFolder: chosen) else { return [] }
                let ownVerified = installer?.isInstalled ?? false
                return discovery.find().filter { !$0.isOwn || ownVerified }
            },
            bookmarks: DefaultsSpeechModelBookmarks(),
            unloadModel: { await ParakeetRuntime.shared.unload() })
    }

    // MARK: Looking

    /// Looks at the Mac again (off the main thread: a few folder reads and sizes).
    public func refresh() async {
        let chosen = bookmarks.resolve()
        let discover = self.discover
        let result = await Task.detached(priority: .userInitiated) { discover(chosen) }.value
        found = result
        hasChecked = true
    }

    /// The folder for the next dictation, looking first when nothing has been looked at yet.
    public func activeDirectory() async -> URL? {
        if !hasChecked { await refresh() }
        return active?.directory
    }

    // MARK: Download

    /// Downloads Counterphase's own copy. Ignored while one is under way or a copy is already in use.
    public func startDownload() {
        guard let installer, supported, !phase.isDownloading else { return }
        generation += 1
        let gen = generation
        let total = installer.totalBytes
        phase = .downloading(done: 0, total: total)
        folderProblem = nil
        // Held strongly until the download ends: the manager lives as long as the app.
        let manager = self
        download = Task {
            do {
                try await installer.install { done, total in
                    Task { @MainActor in manager.progressed(done: done, total: total, generation: gen) }
                }
                guard manager.generation == gen else { return }
                manager.phase = .idle
                await manager.refresh()
            } catch {
                guard manager.generation == gen else { return }
                if error is CancellationError { manager.phase = .idle; return }
                manager.phase = .failed(Self.message(for: error))
            }
        }
    }

    private func progressed(done: Int64, total: Int64, generation gen: Int) {
        guard generation == gen, phase.isDownloading else { return }
        phase = .downloading(done: done, total: total)
    }

    /// Stops the download and forgets what arrived of unfinished files.
    public func cancelDownload() {
        guard phase.isDownloading else { return }
        generation += 1
        download?.cancel()
        download = nil
        installer?.discardPartials()
        phase = .idle
    }

    /// Waits for a running download (tests).
    func waitForDownload() async { await download?.value }

    public func dismissFailure() {
        if case .failed = phase { phase = .idle }
    }

    // MARK: Remove and choose

    /// Deletes Counterphase's own copy (never another app's) and drops the model from memory.
    public func removeOwnCopy() async {
        guard let installer else { return }
        await unloadModel()
        do { try installer.remove() } catch { phase = .failed("The model couldn't be removed: \(error.localizedDescription)") }
        await refresh()
    }

    /// Uses a folder the owner picked. Returns false, with `folderProblem` set, when it holds no complete copy.
    @discardableResult
    public func useFolder(_ url: URL) async -> Bool {
        let candidates = [url, url.appending(path: ParakeetModel.folderName, directoryHint: .isDirectory)]
        let complete = await Task.detached { candidates.contains { SpeechModelDiscovery.isComplete($0) } }.value
        guard complete else {
            folderProblem = "That folder doesn't hold a complete \(ParakeetModel.title) copy (Core ML, from FluidAudio). Choose the folder named \(ParakeetModel.folderName)."
            return false
        }
        guard bookmarks.save(url) else {
            folderProblem = "Counterphase couldn't keep access to that folder. Try choosing it again."
            return false
        }
        folderProblem = nil
        await unloadModel()
        await refresh()
        return true
    }

    /// Stops using the chosen folder. Its files stay where they are.
    public func forgetChosenFolder() async {
        bookmarks.clear()
        await unloadModel()
        await refresh()
    }

    static func message(for error: any Error) -> String {
        if let e = error as? ModelDownloadError { return e.message }
        return "The download stopped: \(error.localizedDescription)"
    }
}

/// Parakeet inside Counterphase: record, then transcribe with the shared runtime.
final class InAppDictation: RecordedDictation, @unchecked Sendable {
    init(directory: @escaping @Sendable () async -> URL?, transcriber: any SpeechTranscribing = ParakeetRuntime.shared,
         source: any DictationAudioSource = MicrophoneCapture()) {
        let box = DirectoryBox()
        super.init(preflight: {
            guard ParakeetModel.isSupported else {
                throw VoiceDictationError.speechUnavailable("Parakeet needs a Mac with Apple silicon. Choose Apple Speech in Settings → AI & Usage → Voice dictation.")
            }
            guard let dir = await directory() else { throw VoiceDictationError.modelNotInstalled }
            box.set(dir)
            // Load while the owner speaks; the stop then only transcribes.
            Task.detached(priority: .userInitiated) { await transcriber.prepare(directory: dir) }
        }, transcribe: { samples, language in
            guard let dir = box.get() else { throw VoiceDictationError.modelNotInstalled }
            do {
                return try await transcriber.transcribe(samples: samples, directory: dir, language: language)
            } catch is CancellationError {
                throw CancellationError()
            } catch let error as VoiceDictationError {
                throw error
            } catch ParakeetRuntimeError.cannotLoad(let detail) {
                throw VoiceDictationError.modelFailed("the model couldn't be loaded (\(detail)). Download it again, or choose another folder.")
            } catch ParakeetRuntimeError.unsupportedMac {
                throw VoiceDictationError.speechUnavailable("Parakeet needs a Mac with Apple silicon.")
            } catch ParakeetRuntimeError.failed(let detail) {
                throw VoiceDictationError.modelFailed(detail)
            } catch {
                throw VoiceDictationError.modelFailed(error.localizedDescription)
            }
        }, source: source)
    }

    @MainActor convenience init(models: SpeechModelManager) {
        self.init(directory: { await models.activeDirectory() })
    }
}

/// The folder chosen at start, read at stop.
private final class DirectoryBox: @unchecked Sendable {
    private let lock = NSLock()
    private var url: URL?
    func set(_ url: URL) { lock.withLock { self.url = url } }
    func get() -> URL? { lock.withLock { url } }
}
