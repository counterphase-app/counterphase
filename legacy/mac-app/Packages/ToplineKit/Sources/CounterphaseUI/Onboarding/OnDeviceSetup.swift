// The on-device assistant's state, shared by onboarding's "Your models" and Settings → Models: where Apple
// Intelligence stands, the built-in model's download (size, progress, pause, cancel, resume, remove), and the last time
// Apple's model failed at run time. One instance in the app (`shared`), so a download started in onboarding shows its
// progress in Settings too.

import Foundation
import Observation
import CounterphaseModels

@MainActor @Observable
public final class OnDeviceSetup {
    /// What it reaches outside itself. `live()` is the app; tests use `fixed(…)` and their own closures.
    public struct Services: Sendable {
        public var appleStatus: @Sendable () -> AppleModelStatus
        /// MLX needs Apple silicon; elsewhere the built-in model is never offered.
        public var builtInSupported: Bool
        /// True when this Mac has at least 16 GB of memory; below that, the built-in model is never recommended or auto-selected.
        public var builtInRecommended: Bool
        public var builtInBytes: Int64
        public var builtInInstalled: @Sendable () -> Bool
        /// Bytes already downloaded (finished and partial files), so a paused download shows where it stopped.
        public var builtInOnDisk: @Sendable () -> Int64
        public var installBuiltIn: @Sendable (_ progress: @escaping @Sendable (Int64, Int64) -> Void) async throws -> Void
        /// Cancel: forget the partial files.
        public var discardBuiltIn: @Sendable () -> Void
        /// Remove model: the whole folder.
        public var removeBuiltIn: @Sendable () throws -> Void
        public var openAppleSettings: @MainActor @Sendable () -> Void
        public var appleFailure: @Sendable () -> OnDeviceHealth.Failure?
        /// How often the Apple status is read again while someone is turning it on or Apple is preparing.
        public var pollInterval: Duration

        public init(appleStatus: @escaping @Sendable () -> AppleModelStatus, builtInSupported: Bool, builtInRecommended: Bool = true,
                    builtInBytes: Int64,
                    builtInInstalled: @escaping @Sendable () -> Bool, builtInOnDisk: @escaping @Sendable () -> Int64 = { 0 },
                    installBuiltIn: @escaping @Sendable (@escaping @Sendable (Int64, Int64) -> Void) async throws -> Void,
                    discardBuiltIn: @escaping @Sendable () -> Void = {}, removeBuiltIn: @escaping @Sendable () throws -> Void = {},
                    openAppleSettings: @escaping @MainActor @Sendable () -> Void = {},
                    appleFailure: @escaping @Sendable () -> OnDeviceHealth.Failure? = { nil }, pollInterval: Duration = .seconds(3)) {
            self.appleStatus = appleStatus; self.builtInSupported = builtInSupported; self.builtInRecommended = builtInRecommended
            self.builtInBytes = builtInBytes
            self.builtInInstalled = builtInInstalled; self.builtInOnDisk = builtInOnDisk; self.installBuiltIn = installBuiltIn
            self.discardBuiltIn = discardBuiltIn; self.removeBuiltIn = removeBuiltIn; self.openAppleSettings = openAppleSettings
            self.appleFailure = appleFailure; self.pollInterval = pollInterval
        }

        /// A fixed Mac for tests and previews: nothing downloads unless the test says so.
        public static func fixed(apple: @escaping @Sendable () -> AppleModelStatus, builtInInstalled: Bool = false,
                                 supported: Bool = true, recommended: Bool = true) -> Services {
            Services(appleStatus: apple, builtInSupported: supported, builtInRecommended: recommended,
                     builtInBytes: BuiltInModel.spec.totalBytes,
                     builtInInstalled: { builtInInstalled }, installBuiltIn: { _ in })
        }

        /// The app: the real Apple status, the built-in model in Application Support, System Settings.
        public static func live() -> Services {
            Services(
                appleStatus: { AppleModelStatus.current() },
                builtInSupported: BuiltInModel.isSupported,
                builtInRecommended: BuiltInModel.hasEnoughMemoryForRecommendation,
                builtInBytes: BuiltInModel.spec.totalBytes,
                builtInInstalled: { BuiltInModel.isInstalled },
                builtInOnDisk: { (try? BuiltInModel.downloader().bytesOnDisk) ?? 0 },
                installBuiltIn: { progress in try await BuiltInModel.downloader().install(progress: progress) },
                discardBuiltIn: { (try? BuiltInModel.downloader())?.discardPartials() },
                removeBuiltIn: { try BuiltInModel.downloader().remove() },
                openAppleSettings: { OnDeviceSetup.openSettings?(AppleModelStatus.settingsURL) },
                appleFailure: { OnDeviceHealth.shared.lastFailure })
        }
    }

    public enum BuiltIn: Sendable, Hashable {
        case unsupported
        /// Not downloaded; `onDisk` bytes are there from an earlier, unfinished download.
        case absent(onDisk: Int64)
        case downloading(done: Int64, total: Int64)
        case paused(done: Int64, total: Int64)
        case failed(String)
        case installed
    }

    /// The app sets this to NSWorkspace's `open`; nil in tests.
    public static var openSettings: (@MainActor (URL) -> Void)?

    /// The app's one instance.
    public static let shared = OnDeviceSetup(services: .live())

    public private(set) var apple: AppleModelStatus
    public private(set) var builtIn: BuiltIn
    public private(set) var appleFailure: OnDeviceHealth.Failure?
    /// Re-checking Apple's status after "Turn on Apple Intelligence".
    public private(set) var watchingApple = false
    /// The runtime rebuilds the assistant when the built-in model arrives or goes, or Apple becomes ready.
    public var changed: @MainActor () -> Void = {}

    @ObservationIgnored let services: Services
    @ObservationIgnored private var download: Task<Void, Never>?
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored private var stopping: Stop?
    private enum Stop { case pause, cancel, restart }

    public init(services: Services) {
        self.services = services
        apple = services.appleStatus()
        builtIn = .unsupported
        refresh()
    }

    public var builtInBytes: Int64 { services.builtInBytes }
    public var builtInSupported: Bool { services.builtInSupported }
    public var builtInRecommended: Bool { services.builtInRecommended }
    public var builtInReady: Bool { builtIn == .installed }
    public var isDownloading: Bool { if case .downloading = builtIn { return true } else { return false } }

    /// 0…1 while downloading or paused.
    public var progress: Double? {
        switch builtIn {
        case .downloading(let d, let t), .paused(let d, let t): t > 0 ? Double(d) / Double(t) : 0
        default: nil
        }
    }

    /// Reads Apple's status and the disk again (on appearing, on returning to the app, after a change).
    public func refresh() {
        let before = apple
        apple = services.appleStatus()
        appleFailure = services.appleFailure()
        if !services.builtInSupported { builtIn = .unsupported }
        else if services.builtInInstalled() { builtIn = .installed }
        else {
            switch builtIn {
            case .downloading, .paused, .failed: break
            default: builtIn = .absent(onDisk: services.builtInOnDisk())
            }
        }
        if before != .ready && apple == .ready { changed() }
        if !apple.needsWatching { stopWatching() }
    }

    // MARK: Apple Intelligence

    /// "Turn on Apple Intelligence": opens System Settings at its pane and re-checks every few seconds until it is on.
    public func openAppleSettings() {
        services.openAppleSettings()
        watchApple()
    }

    /// Re-checks while Apple is off or preparing (at most ten minutes), and once more on every return to the app.
    public func watchApple() {
        guard apple.needsWatching, watcher == nil else { return }
        watchingApple = true
        let interval = services.pollInterval
        watcher = Task { [weak self] in
            for _ in 0..<200 {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled, let self else { return }
                self.refresh()
                if !self.apple.needsWatching { break }
            }
            self?.stopWatching()
        }
    }

    private func stopWatching() {
        watcher?.cancel()
        watcher = nil
        watchingApple = false
    }

    // MARK: The built-in model

    /// Download, or resume a paused or failed download.
    public func downloadBuiltIn() {
        guard services.builtInSupported, download == nil, builtIn != .installed else { return }
        let total = services.builtInBytes
        builtIn = .downloading(done: services.builtInOnDisk(), total: total)
        stopping = nil
        let install = services.installBuiltIn
        let update: @MainActor @Sendable (Int64, Int64) -> Void = { [weak self] done, total in
            // A download being stopped (pause, cancel, Re-download) no longer moves the bar.
            guard let self, self.stopping == nil, case .downloading = self.builtIn else { return }
            self.builtIn = .downloading(done: done, total: total)
        }
        download = Task { [weak self] in
            do {
                try await install { done, total in Task { @MainActor in update(done, total) } }
                try Task.checkCancellation()
                self?.finished(nil)
            } catch {
                self?.finished(error)
            }
        }
    }

    private func finished(_ error: (any Error)?) {
        download = nil
        let stop = stopping
        stopping = nil
        if error == nil {
            builtIn = .installed
            changed()
            return
        }
        let done: Int64 = { if case .downloading(let d, _) = builtIn { return d } else { return services.builtInOnDisk() } }()
        switch stop {
        case .pause:
            builtIn = .paused(done: max(done, services.builtInOnDisk()), total: services.builtInBytes)
        case .cancel:
            services.discardBuiltIn()
            builtIn = .absent(onDisk: services.builtInOnDisk())
        case .restart:
            // Re-download pressed while this one ran: it has let go of its files, so they go and a new one starts.
            removeBuiltIn()
            downloadBuiltIn()
        case nil:
            if error is CancellationError { builtIn = .paused(done: done, total: services.builtInBytes); return }
            builtIn = .failed((error as? ModelDownloadError)?.message
                              ?? "The download stopped. Try again; it picks up where it left off.")
        }
    }

    public func pause() {
        guard download != nil else { return }
        stopping = .pause
        download?.cancel()
    }

    /// Stops and forgets what arrived. Also clears a paused download.
    public func cancel() {
        if download != nil {
            stopping = .cancel
            download?.cancel()
        } else {
            services.discardBuiltIn()
            if builtIn != .installed && builtIn != .unsupported { builtIn = .absent(onDisk: services.builtInOnDisk()) }
        }
    }

    /// Remove model: frees the disk. The assistant falls back to Apple's model, or waits.
    public func removeBuiltIn() {
        cancel()
        do { try services.removeBuiltIn() } catch {}
        builtIn = services.builtInSupported ? .absent(onDisk: 0) : .unsupported
        changed()
    }

    /// Re-download: remove, then download again (a damaged or doubted copy). While a download runs it is stopped
    /// first and the new one starts when it has ended; removing the files under it used to leave nothing downloading.
    public func redownload() {
        guard download != nil else {
            removeBuiltIn()
            downloadBuiltIn()
            return
        }
        stopping = .restart
        download?.cancel()
        builtIn = .downloading(done: 0, total: services.builtInBytes)
    }

    /// With an on-device assistant chosen and nothing to run: what it waits for from the person. Nil while it is on
    /// its way by itself (downloading, Apple preparing its model) or about to be picked up. Needs a hand shows it.
    public var waitsOn: OnDeviceWait? {
        if apple == .ready || apple == .preparing { return nil }
        switch builtIn {
        case .installed, .downloading: return nil
        case .paused: return .paused
        case .failed(let why): return .failed(why)
        case .absent(let onDisk): return onDisk > 0 ? .paused : .notDownloaded
        case .unsupported: return apple == .notEnabled ? .appleOff : nil
        }
    }
}

extension AppleModelStatus {
    /// Off or preparing: worth checking again soon.
    var needsWatching: Bool { self == .notEnabled || self == .preparing }

    /// The guidance line for each state, in plain words.
    public var guidance: (title: String, detail: String) {
        switch self {
        case .ready: ("Apple Intelligence is ready", "Apple's model on this Mac writes summaries and replies. Nothing leaves this Mac.")
        case .notEnabled: ("Turn on Apple Intelligence", "It is off in System Settings. Turn it on there and Counterphase notices by itself.")
        case .preparing: ("Apple is still preparing its model", "macOS is downloading it. Counterphase checks again every few seconds.")
        case .notEligible: ("Apple Intelligence is not available on this Mac", "Counterphase's built-in model does the same work instead.")
        case .unsupported: ("Apple Intelligence needs macOS 26", "Counterphase's built-in model does the same work instead.")
        }
    }
}
