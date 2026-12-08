// Voice dictation against Apple's real on-device speech model (8 December 2026). Off by default: it may fetch Apple's
// model for the language once, which needs a connection. Run it with COUNTERPHASE_SPEECH_E2E=1. The audio is a
// made-up sentence spoken by macOS's own `say`, fed through the same streaming path as the microphone.

import AVFoundation
import Foundation
import Speech
import Testing
import CounterphaseCore
import CounterphaseSpeech
@testable import CounterphaseUI

/// Plays an audio file into a dictation in microphone-sized buffers, on a background thread.
final class FileAudioSource: DictationAudioSource, @unchecked Sendable {
    private let url: URL
    private let lock = NSLock()
    private var stopped = false
    private(set) var delivered = false

    init(url: URL) { self.url = url }

    var needsMicrophonePermission: Bool { false }

    func start(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> AVAudioFormat {
        let file = try AVAudioFile(forReading: url)
        let format = file.processingFormat
        let thread = Thread { [self] in
            while !lock.withLock({ stopped }) {
                guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4_096) else { break }
                do { try file.read(into: buffer) } catch { break }
                if buffer.frameLength == 0 { break }
                onBuffer(buffer)
                Thread.sleep(forTimeInterval: 0.01)
            }
            lock.withLock { delivered = true }
        }
        thread.start()
        return format
    }

    func stop() { lock.withLock { stopped = true } }
    var isDelivered: Bool { lock.withLock { delivered } }
}

@Suite(.enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_SPEECH_E2E"] == "1"))
struct VoiceDictationLiveTests {
    static func spoken(_ sentence: String) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: "dictation-\(UUID().uuidString).aiff")
        let say = Process()
        say.executableURL = URL(fileURLWithPath: "/usr/bin/say")
        say.arguments = ["-v", "Daniel", "-o", url.path, sentence]
        try say.run()
        say.waitUntilExit()
        return url
    }

    @Test func appleSpeechTranscribesAStream() async throws {
        let url = try Self.spoken("Please book the meeting room for Friday afternoon.")
        defer { try? FileManager.default.removeItem(at: url) }
        let source = FileAudioSource(url: url)
        let backend = AppleSpeechDictation(source: { source })
        let partials = PartialLog()
        try await backend.start(locale: Locale(identifier: "en-GB"), callbacks: DictationCallbacks(partial: { partials.add($0) }))
        while !source.isDelivered { try await Task.sleep(for: .milliseconds(100)) }
        let text = try await backend.finish()
        let cleaned = DictationCleaner.clean(text, mode: .prose, language: "en-GB")
        print("Apple Speech heard: \(text) → \(cleaned) (\(partials.count) live updates)")
        #expect(cleaned.lowercased().contains("meeting room"))
        #expect(cleaned.lowercased().contains("friday"))
        #expect(partials.count > 0)
    }

    /// The local-server engine over real loopback HTTP: a stand-in server (Python's standard library, no model) checks
    /// the multipart WAV and answers like an OpenAI-compatible transcription endpoint.
    @Test func localServerUploadsTheRecording() async throws {
        let url = try Self.spoken("Testing the local server.")
        defer { try? FileManager.default.removeItem(at: url) }
        let port = Int.random(in: 41_000..<49_000)
        let script = """
        import http.server, json, sys
        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers['Content-Length']))
                ok = self.path == '/v1/audio/transcriptions' and b'RIFF' in body and b'WAVEfmt ' in body and b'name="model"' in body
                out = json.dumps({'text': 'um the the server heard %d bytes' % len(body) if ok else 'bad'}).encode()
                self.send_response(200 if ok else 400); self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(out))); self.end_headers(); self.wfile.write(out)
            def log_message(self, *a): pass
        http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), H).handle_request()
        """
        let server = Process()
        server.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        server.arguments = ["-I", "-c", script, String(port)]
        try server.run()
        defer { server.terminate() }
        try await Task.sleep(for: .milliseconds(800))

        let source = FileAudioSource(url: url)
        let backend = LocalServerDictation(server: LocalDictationServer(baseURL: "http://127.0.0.1:\(port)", model: "test-model"), source: source)
        try await backend.start(locale: Locale(identifier: "en-GB"), callbacks: DictationCallbacks())
        while !source.isDelivered { try await Task.sleep(for: .milliseconds(100)) }
        let text = try await backend.finish()
        print("Local server answered: \(text)")
        #expect(text.hasPrefix("um the the server heard"))
        #expect(DictationCleaner.clean(text, mode: .compact).hasPrefix("The server heard"))
    }
}

final class PartialLog: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String] = []
    func add(_ s: String) { lock.withLock { items.append(s) } }
    var count: Int { lock.withLock { items.count } }
}

/// Parakeet inside Counterphase for real: downloads the pinned files (about 480 MB, resumable) into
/// `COUNTERPHASE_PARAKEET_ROOT`, finds them as Counterphase's own copy, and transcribes a `say` recording through
/// FluidAudio, then unloads. Off unless that variable is set.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_PARAKEET_ROOT"] != nil))
struct ParakeetLiveTests {
    @Test func downloadsFindsAndTranscribes() async throws {
        let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["COUNTERPHASE_PARAKEET_ROOT"]), directoryHint: .isDirectory)
        let installer = ParakeetInstaller(root: root)
        if !installer.isInstalled {
            try await installer.install { done, total in
                if done == total || done % 50_000_000 < 200_000 { print("Parakeet download: \(done) of \(total)") }
            }
        }
        #expect(installer.isInstalled)
        let discovery = SpeechModelDiscovery(home: root.appending(path: "no-home"), appSupport: root.appending(path: "no-support"),
                                             ownDirectory: installer.directory)
        let found = discovery.find()
        #expect(found.first?.source == .counterphase)
        #expect((found.first?.bytes ?? 0) >= ParakeetModel.downloadSize)

        let url = try VoiceDictationLiveTests.spoken("Please book the meeting room for Friday afternoon.")
        defer { try? FileManager.default.removeItem(at: url) }
        let source = FileAudioSource(url: url)
        let runtime = ParakeetRuntime(idleAfter: .seconds(2))
        let backend = InAppDictation(directory: { installer.directory }, transcriber: runtime, source: source)
        try await backend.start(locale: Locale(identifier: "en-GB"), callbacks: DictationCallbacks())
        while !source.isDelivered { try await Task.sleep(for: .milliseconds(100)) }
        let started = Date()
        let text = try await backend.finish()
        print("Parakeet heard: \(text) in \(String(format: "%.2f", Date().timeIntervalSince(started))) s (load included)")
        #expect(text.lowercased().contains("meeting room"))
        #expect(text.lowercased().contains("friday"))
        #expect(await runtime.isLoaded)
        try await Task.sleep(for: .seconds(3))
        #expect(await !runtime.isLoaded, "unloaded after the quiet spell")
    }
}

/// A Parakeet copy another app already keeps on this Mac (`COUNTERPHASE_PARAKEET_EXISTING`, for instance FluidAudio's
/// own cache), found as it is and used read-only: no download.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_PARAKEET_EXISTING"] != nil))
struct ParakeetExistingCopyLiveTests {
    @Test func usesTheCopyWithoutDownloading() async throws {
        let dir = URL(filePath: try #require(ProcessInfo.processInfo.environment["COUNTERPHASE_PARAKEET_EXISTING"]), directoryHint: .isDirectory)
        #expect(SpeechModelDiscovery.isComplete(dir))
        let url = try VoiceDictationLiveTests.spoken("Remind me to call the plumber tomorrow morning.")
        defer { try? FileManager.default.removeItem(at: url) }
        let source = FileAudioSource(url: url)
        let backend = InAppDictation(directory: { dir }, transcriber: ParakeetRuntime(idleAfter: .seconds(30)), source: source)
        try await backend.start(locale: Locale(identifier: "en-GB"), callbacks: DictationCallbacks())
        while !source.isDelivered { try await Task.sleep(for: .milliseconds(100)) }
        let text = try await backend.finish()
        print("Parakeet (existing copy, joint \(SpeechModelDiscovery.joint(in: dir) ?? "none")) heard: \(text)")
        #expect(text.lowercased().contains("plumber"))
        #expect(text.lowercased().contains("tomorrow"))
    }
}
