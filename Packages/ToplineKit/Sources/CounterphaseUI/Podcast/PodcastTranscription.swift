// Podcast episode transcripts & opt-in on-device transcription (7 December 2026):
// - Feed transcripts (`<podcast:transcript>`): fetched on demand via the ephemeral cookie-free client (`PodcastFetch`),
//   parsed (WebVTT, SRT, JSON, plain text / HTML), and cached in SQLite (`episode_text`).
// - On-device transcription ("Transcribe on this Mac"): NEVER runs automatically in the background. Only starts when
//   the user clicks the button. Downloads the episode audio to a temporary file, transcribes off the main actor using
//   Apple's Speech framework (`SpeechAnalyzer` + `SpeechTranscriber` on macOS 26+, `SFSpeechRecognizer` with
//   `requiresOnDeviceRecognition = true` fallback on macOS 15), saves the timestamped transcript to SQLite, and
//   deletes the temporary audio file immediately (including on cancel or error).

import AVFoundation
import CoreMedia
import CounterphaseCore
import CounterphaseStore
import Foundation
import Observation
import Speech

/// Live status of loading or transcribing one episode's transcript.
public enum PodcastTranscriptionPhase: Sendable, Equatable {
    case idle
    case loadingFeed
    case downloading(Double?)
    case preparingModel
    case transcribing(Double?)
    case failed(String)

    public var isWorking: Bool {
        switch self {
        case .loadingFeed, .downloading, .preparingModel, .transcribing: true
        case .idle, .failed: false
        }
    }

    public var progress: Double? {
        switch self {
        case .downloading(let p), .transcribing(let p): p
        default: nil
        }
    }

    public var statusText: String {
        switch self {
        case .idle: ""
        case .loadingFeed: "Loading feed transcript…"
        case .downloading(let p):
            if let p { "Downloading audio… \(Int((min(1, max(0, p)) * 100).rounded()))%" } else { "Downloading audio…" }
        case .preparingModel: "Preparing on-device speech model…"
        case .transcribing(let p):
            if let p { "Transcribing on this Mac… \(Int((min(1, max(0, p)) * 100).rounded()))%" } else { "Transcribing on this Mac…" }
        case .failed(let message): message
        }
    }
}

/// Calm, honest errors for feed transcript loading and on-device transcription.
public enum PodcastTranscriptionError: Error, Sendable, Equatable {
    case noAudio
    case noFeedTranscript
    case networkFailed
    case speechUnavailable(String)
    case speechPermissionDenied
    case modelDownloadFailed
    case emptyTranscript
    case cancelled

    public var userMessage: String {
        switch self {
        case .noAudio:
            "This episode has no audio address to transcribe."
        case .noFeedTranscript:
            "Couldn't read a transcript from this feed."
        case .networkFailed:
            "Couldn't download the episode audio from the show's server."
        case .speechUnavailable(let detail):
            detail
        case .speechPermissionDenied:
            "Speech recognition permission is off. Allow Counterphase in System Settings → Privacy & Security → Speech Recognition to transcribe on this Mac."
        case .modelDownloadFailed:
            "The on-device speech model couldn't be downloaded right now. Check your connection and try again."
        case .emptyTranscript:
            "No speech could be recognised in this episode's audio."
        case .cancelled:
            "Transcription cancelled."
        }
    }
}

// MARK: - Injectable download & transcription protocols

/// Downloads an episode's audio to a temporary file on disk. Caller owns deleting the returned file URL.
public protocol PodcastAudioDownloader: Sendable {
    func download(episode: EpisodeMedia, progress: @escaping @Sendable (Double?) -> Void) async throws -> URL
}

/// Runs on-device speech-to-text over a local audio file off the main actor.
public protocol PodcastSpeechTranscriber: Sendable {
    func transcribe(fileURL: URL, locale: Locale,
                    onPreparingModel: @escaping @Sendable () -> Void,
                    onProgress: @escaping @Sendable (Double?) -> Void) async throws -> [EpisodeTranscriptSegment]
}

/// Default ephemeral, cookie-free audio downloader for on-device transcription.
/// Enforces public-host checks (including redirects) and a 500 MiB download ceiling.
public struct URLSessionPodcastAudioDownloader: PodcastAudioDownloader, Sendable {
    public static let maxAudioBytes: Int64 = 500 * 1024 * 1024

    public init() {}

    public func download(episode: EpisodeMedia, progress: @escaping @Sendable (Double?) -> Void) async throws -> URL {
        guard let primary = episode.playURL else { throw PodcastTranscriptionError.noAudio }
        do {
            return try await downloadURL(primary, progress: progress)
        } catch is CancellationError {
            throw CancellationError()
        } catch let err as URLError where err.code == .dataLengthExceedsMaximum || err.code == .unsupportedURL {
            // Terminal policy / size failure: never retry over plain HTTP.
            throw PodcastTranscriptionError.networkFailed
        } catch {
            if let fallback = episode.plainURL {
                return try await downloadURL(fallback, progress: progress)
            }
            throw PodcastTranscriptionError.networkFailed
        }
    }

    private func downloadURL(_ url: URL, progress: @escaping @Sendable (Double?) -> Void) async throws -> URL {
        guard let host = url.host(), EpisodeMedia.isPublicHost(host) else {
            throw URLError(.unsupportedURL)
        }
        var request = URLRequest(url: url)
        request.setValue("Counterphase", forHTTPHeaderField: "User-Agent")

        let ext = url.pathExtension.isEmpty ? "mp3" : url.pathExtension
        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("counterphase-podcast-\(UUID().uuidString).\(ext)")
        FileManager.default.createFile(atPath: tempURL.path, contents: nil, attributes: [.posixPermissions: 0o600])

        let delegate = PodcastAudioStreamDelegate(
            tempURL: tempURL,
            maxBytes: Self.maxAudioBytes,
            progress: progress
        )
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 1_800
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        let dataTask = session.dataTask(with: request)

        do {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, any Error>) in
                    delegate.start(continuation: cont, task: dataTask)
                }
            } onCancel: {
                dataTask.cancel()
            }
            session.finishTasksAndInvalidate()
            return tempURL
        } catch {
            session.invalidateAndCancel()
            try? FileManager.default.removeItem(at: tempURL)
            throw error
        }
    }
}

/// Chunked `URLSessionDataDelegate` that streams OS-sized audio buffers straight to a `0600` temp file,
/// enforcing public-host redirects and the 500 MiB size cap without per-byte iteration.
private final class PodcastAudioStreamDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let tempURL: URL
    private let maxBytes: Int64
    private let progress: @Sendable (Double?) -> Void
    private let lock = NSLock()
    private var handle: FileHandle?
    private var expected: Int64 = -1
    private var received: Int64 = 0
    private var continuation: CheckedContinuation<Void, any Error>?
    private var failure: (any Error)?

    init(tempURL: URL, maxBytes: Int64, progress: @escaping @Sendable (Double?) -> Void) {
        self.tempURL = tempURL
        self.maxBytes = maxBytes
        self.progress = progress
    }

    func start(continuation: CheckedContinuation<Void, any Error>, task: URLSessionDataTask) {
        lock.lock()
        self.continuation = continuation
        do {
            self.handle = try FileHandle(forWritingTo: tempURL)
        } catch {
            let cont = self.continuation
            self.continuation = nil
            lock.unlock()
            cont?.resume(throwing: error)
            return
        }
        lock.unlock()
        task.resume()
    }

    private func finish(with result: Result<Void, any Error>) {
        lock.lock()
        let h = handle
        handle = nil
        let cont = continuation
        continuation = nil
        lock.unlock()
        try? h?.close()
        cont?.resume(with: result)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url,
              let scheme = url.scheme?.lowercased(), (scheme == "https" || scheme == "http"),
              let host = url.host(), EpisodeMedia.isPublicHost(host) else {
            lock.lock()
            failure = URLError(.unsupportedURL)
            lock.unlock()
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            lock.lock()
            failure = PodcastTranscriptionError.networkFailed
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        if response.expectedContentLength > maxBytes {
            lock.lock()
            failure = URLError(.dataLengthExceedsMaximum)
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        lock.lock()
        expected = response.expectedContentLength
        lock.unlock()
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        guard let h = handle, failure == nil else {
            lock.unlock()
            dataTask.cancel()
            return
        }
        received += Int64(data.count)
        if received > maxBytes {
            failure = URLError(.dataLengthExceedsMaximum)
            lock.unlock()
            dataTask.cancel()
            return
        }
        let exp = expected
        let rec = received
        do {
            try h.write(contentsOf: data)
        } catch {
            failure = error
            lock.unlock()
            dataTask.cancel()
            return
        }
        lock.unlock()
        if exp > 0 { progress(Double(rec) / Double(exp)) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        lock.lock()
        let recordedFailure = failure
        lock.unlock()
        if let recordedFailure {
            finish(with: .failure(recordedFailure))
        } else if let urlErr = error as? URLError, urlErr.code == .cancelled {
            finish(with: .failure(CancellationError()))
        } else if let error {
            finish(with: .failure(error))
        } else {
            finish(with: .success(()))
        }
    }
}

/// On-device Apple Speech transcriber (`SpeechAnalyzer` + `SpeechTranscriber` on macOS 26+, `SFSpeechRecognizer` fallback on macOS 15).
public struct ApplePodcastSpeechTranscriber: PodcastSpeechTranscriber, Sendable {
    public init() {}

    public func transcribe(fileURL: URL, locale: Locale,
                           onPreparingModel: @escaping @Sendable () -> Void,
                           onProgress: @escaping @Sendable (Double?) -> Void) async throws -> [EpisodeTranscriptSegment] {
        if #available(macOS 26.0, *) {
            return try await transcribeModern(fileURL: fileURL, locale: locale,
                                              onPreparingModel: onPreparingModel, onProgress: onProgress)
        } else {
            return try await transcribeLegacy(fileURL: fileURL, locale: locale, onProgress: onProgress)
        }
    }

    @available(macOS 26.0, *)
    private func transcribeModern(fileURL: URL, locale: Locale,
                                  onPreparingModel: @escaping @Sendable () -> Void,
                                  onProgress: @escaping @Sendable (Double?) -> Void) async throws -> [EpisodeTranscriptSegment] {
        var targetLocale = await SpeechTranscriber.supportedLocale(equivalentTo: locale)
        if targetLocale == nil {
            targetLocale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
        }
        guard let targetLocale else {
            throw PodcastTranscriptionError.speechUnavailable("On-device speech recognition isn't available for this Mac's language.")
        }

        let transcriber = SpeechTranscriber(locale: targetLocale,
                                            transcriptionOptions: [],
                                            reportingOptions: [],
                                            attributeOptions: [.audioTimeRange])
        let status = await AssetInventory.status(forModules: [transcriber])
        switch status {
        case .unsupported:
            throw PodcastTranscriptionError.speechUnavailable("On-device speech recognition isn't supported on this Mac.")
        case .supported, .downloading:
            onPreparingModel()
            do {
                if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                    try await request.downloadAndInstall()
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw PodcastTranscriptionError.modelDownloadFailed
            }
        case .installed:
            break
        @unknown default:
            break
        }

        try Task.checkCancellation()
        let audioFile = try AVAudioFile(forReading: fileURL)
        let sampleRate = max(1, audioFile.processingFormat.sampleRate)
        let totalDuration = Double(audioFile.length) / sampleRate
        let analyzer = SpeechAnalyzer(modules: [transcriber])

        let collector = Task<[EpisodeTranscriptSegment], Error> {
            var segments: [EpisodeTranscriptSegment] = []
            for try await result in transcriber.results {
                try Task.checkCancellation()
                let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { continue }
                let startSec = CMTimeGetSeconds(result.range.start)
                let durSec = CMTimeGetSeconds(result.range.duration)
                let start = startSec.isFinite && startSec >= 0 ? startSec : 0
                let end = (durSec.isFinite && durSec > 0) ? start + durSec : nil
                segments.append(EpisodeTranscriptSegment(start: start, end: end, text: text))
                if totalDuration > 0 {
                    onProgress(min(1, max(0, (end ?? start) / totalDuration)))
                }
            }
            return segments
        }

        return try await withTaskCancellationHandler {
            do {
                _ = try await analyzer.analyzeSequence(from: audioFile)
                try await analyzer.finalizeAndFinishThroughEndOfInput()
                let segments = try await collector.value
                guard !segments.isEmpty else { throw PodcastTranscriptionError.emptyTranscript }
                return segments
            } catch is CancellationError {
                collector.cancel()
                await analyzer.cancelAndFinishNow()
                throw CancellationError()
            } catch {
                collector.cancel()
                await analyzer.cancelAndFinishNow()
                throw error
            }
        } onCancel: {
            collector.cancel()
            Task { await analyzer.cancelAndFinishNow() }
        }
    }

    private func transcribeLegacy(fileURL: URL, locale: Locale,
                                  onProgress: @escaping @Sendable (Double?) -> Void) async throws -> [EpisodeTranscriptSegment] {
        let auth = await withCheckedContinuation { cont in
            SFSpeechRecognizer.requestAuthorization { status in cont.resume(returning: status) }
        }
        guard auth == .authorized else {
            throw PodcastTranscriptionError.speechPermissionDenied
        }
        guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
            throw PodcastTranscriptionError.speechUnavailable("On-device speech recognition isn't available for this language on this Mac.")
        }

        let request = SFSpeechURLRecognitionRequest(url: fileURL)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.addsPunctuation = true

        let box = LegacyTaskBox()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { cont in
                let lock = NSLock()
                var resumed = false
                func finish(_ result: Result<[EpisodeTranscriptSegment], Error>) {
                    lock.lock()
                    defer { lock.unlock() }
                    guard !resumed else { return }
                    resumed = true
                    cont.resume(with: result)
                }
                let task = recognizer.recognitionTask(with: request) { result, error in
                    if let error {
                        finish(.failure(error))
                        return
                    }
                    guard let result, result.isFinal else { return }
                    onProgress(1.0)
                    let segments = Self.groupLegacySegments(result.bestTranscription.segments)
                    if segments.isEmpty {
                        finish(.failure(PodcastTranscriptionError.emptyTranscript))
                    } else {
                        finish(.success(segments))
                    }
                }
                box.set(task)
            }
        } onCancel: {
            box.cancel()
        }
    }

    private static func groupLegacySegments(_ raw: [SFTranscriptionSegment]) -> [EpisodeTranscriptSegment] {
        var out: [EpisodeTranscriptSegment] = []
        var currentStart: TimeInterval?
        var currentEnd: TimeInterval?
        var words: [String] = []

        func flush() {
            guard let start = currentStart, !words.isEmpty else { return }
            out.append(EpisodeTranscriptSegment(start: start, end: currentEnd, text: words.joined(separator: " ")))
            currentStart = nil
            currentEnd = nil
            words.removeAll(keepingCapacity: true)
        }

        for seg in raw {
            let word = seg.substring.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !word.isEmpty else { continue }
            if currentStart == nil { currentStart = seg.timestamp }
            words.append(word)
            currentEnd = seg.timestamp + seg.duration
            let elapsed = (currentEnd ?? seg.timestamp) - (currentStart ?? seg.timestamp)
            if word.hasSuffix(".") || word.hasSuffix("?") || word.hasSuffix("!") || elapsed >= 15 {
                flush()
            }
        }
        flush()
        return out
    }
}

private final class LegacyTaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var task: SFSpeechRecognitionTask?
    private var cancelled = false

    func set(_ task: SFSpeechRecognitionTask) {
        lock.lock()
        let wasCancelled = cancelled
        self.task = task
        lock.unlock()
        if wasCancelled { task.cancel() }
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let t = task
        lock.unlock()
        t?.cancel()
    }
}

// MARK: - Coordinator

/// Manages per-episode transcripts (cached in SQLite, loaded from feeds on demand, or transcribed locally on this Mac
/// strictly on user click). Never runs automatically in the background.
@MainActor @Observable
public final class PodcastTranscriptCoordinator {
    public private(set) var transcripts: [String: EpisodeTranscript] = [:]
    public private(set) var phases: [String: PodcastTranscriptionPhase] = [:]

    @ObservationIgnored public var store: CounterphaseStore?
    @ObservationIgnored public var fetch: @Sendable (URL) async throws -> Data
    @ObservationIgnored public var downloader: any PodcastAudioDownloader
    @ObservationIgnored public var transcriber: any PodcastSpeechTranscriber
    @ObservationIgnored public var clock: any PodcastClock
    @ObservationIgnored public var defaults: UserDefaults
    @ObservationIgnored public var onTranscriptUpdated: (@MainActor (String, EpisodeTranscript) -> Void)?
    @ObservationIgnored private var activeTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var taskGenerations: [String: UInt64] = [:]
    @ObservationIgnored private var nextGenerationCounter: UInt64 = 0

    private func bumpGeneration(for key: String) -> UInt64 {
        nextGenerationCounter &+= 1
        taskGenerations[key] = nextGenerationCounter
        return nextGenerationCounter
    }

    public init(store: CounterphaseStore? = nil,
                fetch: @escaping @Sendable (URL) async throws -> Data = PodcastFetch.data,
                downloader: any PodcastAudioDownloader = URLSessionPodcastAudioDownloader(),
                transcriber: any PodcastSpeechTranscriber = ApplePodcastSpeechTranscriber(),
                clock: any PodcastClock = SystemPodcastClock(),
                defaults: UserDefaults = .standard) {
        self.store = store
        self.fetch = fetch
        self.downloader = downloader
        self.transcriber = transcriber
        self.clock = clock
        self.defaults = defaults
    }

    /// Reads a cached transcript from memory or SQLite. Never touches the network or Speech framework.
    public func transcript(for ref: String) -> EpisodeTranscript? {
        if let cached = transcripts[ref] { return cached }
        if let stored = try? store?.episodeTranscript(ref: ref), !stored.isEmpty {
            transcripts[ref] = stored
            return stored
        }
        return nil
    }

    public func phase(for ref: String) -> PodcastTranscriptionPhase {
        phases[ref] ?? .idle
    }

    /// Cancels any in-flight transcript jobs and drops in-memory transcripts and phases (e.g. after clearing storage).
    public func clearCache() {
        for task in activeTasks.values { task.cancel() }
        activeTasks.removeAll()
        taskGenerations.removeAll()
        transcripts.removeAll()
        phases.removeAll()
    }

    public var localTranscriptionEnabled: Bool {
        PodcastSettings.localTranscriptionEnabled(defaults)
    }

    /// Fetches and parses the feed's `<podcast:transcript>` on demand (never in the background).
    @discardableResult
    public func loadFeedTranscript(for ref: PodcastEpisodeRef) -> Task<Void, Never> {
        cancel(ref: ref.ref)
        let key = ref.ref
        let links = PodcastTranscriptParser.preferredLinks(ref.episode.transcripts)
        guard !links.isEmpty else {
            phases[key] = .failed(PodcastTranscriptionError.noFeedTranscript.userMessage)
            return Task {}
        }
        phases[key] = .loadingFeed
        let gen = bumpGeneration(for: key)
        let fetch = self.fetch
        let task = Task { [weak self] in
            var parsed: EpisodeTranscript?
            for link in links {
                if Task.isCancelled { break }
                guard let url = EpisodeMedia.webURL(link.url) else { continue }
                if let data = try? await fetch(url),
                   let t = PodcastTranscriptParser.parse(data: data, mimeType: link.type, url: url, language: link.language) {
                    parsed = t
                    break
                }
            }
            guard let self, self.taskGenerations[key] == gen else { return }
            self.activeTasks[key] = nil
            if Task.isCancelled {
                self.phases[key] = .idle
                return
            }
            if let parsed {
                try? self.store?.setEpisodeTranscript(ref: key, parsed, now: self.clock.now)
                self.transcripts[key] = parsed
                self.phases[key] = .idle
                self.onTranscriptUpdated?(key, parsed)
            } else {
                self.phases[key] = .failed(PodcastTranscriptionError.noFeedTranscript.userMessage)
            }
        }
        activeTasks[key] = task
        return task
    }

    /// Opt-in on-device transcription: downloads the episode audio to a temp file, runs Speech transcription off the
    /// main actor, caches the result in SQLite, and deletes the temp file immediately (including on cancel or error).
    @discardableResult
    public func transcribeOnThisMac(for ref: PodcastEpisodeRef, locale: Locale = .current) -> Task<Void, Never> {
        cancel(ref: ref.ref)
        let key = ref.ref
        let episode = ref.episode
        let downloader = self.downloader
        let transcriber = self.transcriber

        phases[key] = .downloading(nil)
        let gen = bumpGeneration(for: key)
        let updatePhase: @Sendable (PodcastTranscriptionPhase) -> Void = { [weak self] next in
            Task { @MainActor in
                guard let self, self.taskGenerations[key] == gen else { return }
                if case .downloading = next {
                    guard case .downloading = self.phases[key] else { return }
                }
                self.phases[key] = next
            }
        }
        let task = Task { [weak self] in
            let work = Task.detached(priority: .utility) { () async throws -> [EpisodeTranscriptSegment] in
                let tempURL = try await downloader.download(episode: episode) { p in
                    updatePhase(.downloading(p))
                }
                defer { try? FileManager.default.removeItem(at: tempURL) }
                try Task.checkCancellation()

                updatePhase(.transcribing(nil))

                let segments = try await transcriber.transcribe(
                    fileURL: tempURL,
                    locale: locale,
                    onPreparingModel: {
                        updatePhase(.preparingModel)
                    },
                    onProgress: { p in
                        updatePhase(.transcribing(p))
                    }
                )
                try Task.checkCancellation()
                return segments
            }

            do {
                let segments = try await withTaskCancellationHandler {
                    try await work.value
                } onCancel: {
                    work.cancel()
                }
                guard let self, self.taskGenerations[key] == gen else { return }
                self.activeTasks[key] = nil
                if Task.isCancelled {
                    self.phases[key] = .idle
                    return
                }
                let transcript = EpisodeTranscript(segments: segments, source: .local, language: locale.identifier)
                try? self.store?.setEpisodeTranscript(ref: key, transcript, now: self.clock.now)
                self.transcripts[key] = transcript
                self.phases[key] = .idle
                self.onTranscriptUpdated?(key, transcript)
            } catch is CancellationError {
                guard let self, self.taskGenerations[key] == gen else { return }
                self.activeTasks[key] = nil
                self.phases[key] = .idle
            } catch let err as PodcastTranscriptionError {
                guard let self, self.taskGenerations[key] == gen else { return }
                self.activeTasks[key] = nil
                self.phases[key] = err == .cancelled ? .idle : .failed(err.userMessage)
            } catch {
                guard let self, self.taskGenerations[key] == gen else { return }
                self.activeTasks[key] = nil
                self.phases[key] = .failed("Transcription didn't finish: \(error.localizedDescription)")
            }
        }
        activeTasks[key] = task
        return task
    }

    public func cancel(ref: String) {
        activeTasks[ref]?.cancel()
        activeTasks[ref] = nil
        if phases[ref]?.isWorking == true {
            phases[ref] = .idle
        }
    }
}
