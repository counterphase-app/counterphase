// Apple Speech for voice dictation (8 December 2026): built into macOS, nothing for Counterphase to download.
// - macOS 26 and later: `SpeechAnalyzer` + `SpeechTranscriber` with volatile results, so words appear while you speak.
//   The language's model comes from Apple once (`AssetInventory`), as for podcast transcripts (PodcastTranscription).
// - macOS 15, or a Mac where `SpeechTranscriber` is not available: `SFSpeechRecognizer` with
//   `requiresOnDeviceRecognition = true`, so audio never goes to Apple's servers.
// The microphone is closed before `finish()` returns and on `cancel()`.

import AVFoundation
import CoreMedia
import Foundation
import Speech

/// Picks the right Apple engine when a dictation starts.
final class AppleSpeechDictation: VoiceDictationBackend, @unchecked Sendable {
    private let lock = NSLock()
    private var inner: (any VoiceDictationBackend)?
    private let makeSource: @Sendable () -> any DictationAudioSource

    init(source: @escaping @Sendable () -> any DictationAudioSource = { MicrophoneCapture() }) {
        self.makeSource = source
    }

    var streamsPartials: Bool { true }

    func start(locale: Locale, callbacks: DictationCallbacks) async throws {
        let backend: any VoiceDictationBackend
        if #available(macOS 26.0, *), SpeechTranscriber.isAvailable {
            backend = SpeechAnalyzerDictation(source: makeSource())
        } else {
            backend = LegacySpeechDictation(source: makeSource())
        }
        lock.withLock { inner = backend }
        try await backend.start(locale: locale, callbacks: callbacks)
    }

    func finish() async throws -> String {
        guard let inner = lock.withLock({ inner }) else { return "" }
        return try await inner.finish()
    }

    func cancel() async {
        await lock.withLock({ inner })?.cancel()
    }
}

// MARK: - macOS 26: SpeechAnalyzer

/// What has been heard: the settled words and the guess for the words still being spoken.
final class TranscriptBuffer: @unchecked Sendable {
    private let lock = NSLock()
    private var settled = ""
    private var volatile = ""

    func settle(_ text: String) -> String {
        lock.withLock {
            settled = Self.append(settled, text)
            volatile = ""
            return Self.append(settled, volatile)
        }
    }

    func guess(_ text: String) -> String {
        lock.withLock {
            volatile = text
            return Self.append(settled, volatile)
        }
    }

    var text: String { lock.withLock { Self.append(settled, volatile) } }

    static func append(_ a: String, _ b: String) -> String {
        let b = b.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !b.isEmpty else { return a }
        return a.isEmpty ? b : a + " " + b
    }
}

@available(macOS 26.0, *)
final class SpeechAnalyzerDictation: VoiceDictationBackend, @unchecked Sendable {
    private let lock = NSLock()
    private let mic: any DictationAudioSource
    private let transcript = TranscriptBuffer()
    private var analyzer: SpeechAnalyzer?
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var collector: Task<Void, Error>?
    private var cancelled = false

    init(source: any DictationAudioSource = MicrophoneCapture()) { self.mic = source }

    var streamsPartials: Bool { true }

    func start(locale: Locale, callbacks: DictationCallbacks) async throws {
        try await mic.requestPermission()

        var chosen = await SpeechTranscriber.supportedLocale(equivalentTo: locale)
        if chosen == nil { chosen = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-GB")) }
        guard let chosen else {
            throw VoiceDictationError.speechUnavailable("Apple's on-device speech model doesn't support this language on this Mac.")
        }
        let transcriber = SpeechTranscriber(locale: chosen, transcriptionOptions: [], reportingOptions: [.volatileResults],
                                            attributeOptions: [])
        switch await AssetInventory.status(forModules: [transcriber]) {
        case .unsupported:
            throw VoiceDictationError.speechUnavailable("Apple's on-device speech model isn't supported on this Mac.")
        case .supported, .downloading:
            callbacks.preparingModel()
            do {
                if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                    try await request.downloadAndInstall()
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw VoiceDictationError.modelDownloadFailed
            }
        case .installed:
            break
        @unknown default:
            break
        }
        try Task.checkCancellation()
        if lock.withLock({ cancelled }) { throw CancellationError() }

        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self, bufferingPolicy: .unbounded)
        let transcript = self.transcript
        let collector = Task {
            for try await result in transcriber.results {
                let text = String(result.text.characters)
                let all = result.isFinal ? transcript.settle(text) : transcript.guess(text)
                callbacks.partial(all)
            }
        }
        lock.withLock {
            self.analyzer = analyzer
            self.input = continuation
            self.collector = collector
        }

        do {
            guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
                throw VoiceDictationError.speechUnavailable("Apple's on-device speech model can't take audio on this Mac.")
            }
            try await analyzer.prepareToAnalyze(in: target)
            try await analyzer.start(inputSequence: stream)
            if lock.withLock({ cancelled }) { throw CancellationError() }
            let converter = AudioBufferConverter(to: target)
            _ = try mic.start { buffer in
                guard let converted = converter.convert(buffer) else { return }
                continuation.yield(AnalyzerInput(buffer: converted))
            }
        } catch {
            await cancel()
            if error is CancellationError { throw error }
            if let error = error as? VoiceDictationError { throw error }
            throw VoiceDictationError.speechUnavailable("Apple's speech model couldn't start: \(error.localizedDescription)")
        }
    }

    func finish() async throws -> String {
        mic.stop()
        let (analyzer, input, collector) = lock.withLock { (self.analyzer, self.input, self.collector) }
        input?.finish()
        do {
            try await analyzer?.finalizeAndFinishThroughEndOfInput()
            try await collector?.value
        } catch {
            // What was settled before the error is still the owner's words.
            if transcript.text.isEmpty { throw VoiceDictationError.failed("Apple's speech model stopped: \(error.localizedDescription)") }
        }
        return transcript.text
    }

    func cancel() async {
        mic.stop()
        let (analyzer, input, collector) = lock.withLock {
            cancelled = true
            return (self.analyzer, self.input, self.collector)
        }
        input?.finish()
        collector?.cancel()
        await analyzer?.cancelAndFinishNow()
    }
}

// MARK: - macOS 15: SFSpeechRecognizer, on device only

final class LegacySpeechDictation: VoiceDictationBackend, @unchecked Sendable {
    private let lock = NSLock()
    private let mic: any DictationAudioSource
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var latest = ""
    private var done = false
    private var waiter: CheckedContinuation<Void, Never>?

    init(source: any DictationAudioSource = MicrophoneCapture()) { self.mic = source }

    var streamsPartials: Bool { true }

    func start(locale: Locale, callbacks: DictationCallbacks) async throws {
        let status: SFSpeechRecognizerAuthorizationStatus
        switch SFSpeechRecognizer.authorizationStatus() {
        case .notDetermined:
            status = await withCheckedContinuation { cont in
                SFSpeechRecognizer.requestAuthorization { @Sendable s in cont.resume(returning: s) }
            }
        case let s:
            status = s
        }
        guard status == .authorized else { throw VoiceDictationError.speechDenied }
        try await mic.requestPermission()

        guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-GB")),
              recognizer.isAvailable else {
            throw VoiceDictationError.speechUnavailable("Speech recognition isn't available for this language right now.")
        }
        guard recognizer.supportsOnDeviceRecognition else {
            throw VoiceDictationError.speechUnavailable("On-device speech recognition isn't available for this language on this Mac, so Counterphase won't send your voice anywhere. Choose another language in Settings → AI & Usage → Voice dictation.")
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation

        let task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            if let result {
                let text = result.bestTranscription.formattedString
                self.lock.withLock { self.latest = text }
                callbacks.partial(text)
                if result.isFinal { self.markDone() }
            }
            if error != nil { self.markDone() }
        }
        lock.withLock {
            self.request = request
            self.task = task
        }
        do {
            _ = try mic.start { [weak self] buffer in self?.append(buffer) }
        } catch {
            await cancel()
            throw error
        }
    }

    /// On Core Audio's thread: the request is set before the microphone opens and cleared after it closes.
    private func append(_ buffer: AVAudioPCMBuffer) {
        lock.withLock { request }?.append(buffer)
    }

    private func markDone() {
        let waiter: CheckedContinuation<Void, Never>? = lock.withLock {
            done = true
            defer { self.waiter = nil }
            return self.waiter
        }
        waiter?.resume()
    }

    func finish() async throws -> String {
        mic.stop()
        let request = lock.withLock { self.request }
        request?.endAudio()
        // The final result usually comes within a second; never wait more than four.
        let timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            self?.markDone()
        }
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let resumeNow: Bool = lock.withLock {
                if done { return true }
                waiter = cont
                return false
            }
            if resumeNow { cont.resume() }
        }
        timeout.cancel()
        lock.withLock { task = nil; self.request = nil }
        return lock.withLock { latest }
    }

    func cancel() async {
        mic.stop()
        let (task, request) = lock.withLock { (self.task, self.request) }
        request?.endAudio()
        task?.cancel()
        markDone()
        lock.withLock { self.task = nil; self.request = nil }
    }
}
