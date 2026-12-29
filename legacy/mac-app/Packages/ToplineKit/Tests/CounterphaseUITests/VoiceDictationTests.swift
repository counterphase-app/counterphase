// Voice dictation (8 December 2026): the controller's start/stop lifecycle with a fake engine (no microphone, no
// permission prompt), appending to text already in a field, the clean-up and polish settings, engine switching,
// failures and cancelling, and the local Whisper/Parakeet server's request and answer with a stubbed URL loader.
// Made-up sentences only.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseModels
@testable import CounterphaseUI

/// Stands in for Apple Speech or a local server. Records what the controller asked of it.
final class FakeDictationBackend: VoiceDictationBackend, @unchecked Sendable {
    private let lock = NSLock()
    var startError: VoiceDictationError?
    var finishError: VoiceDictationError?
    var finalText = ""
    var streams = true
    private(set) var startCalls = 0
    private(set) var finishCalls = 0
    private(set) var cancelCalls = 0
    private(set) var micOpen = false
    private(set) var locale: Locale?
    private var callbacks: DictationCallbacks?

    var streamsPartials: Bool { streams }

    func start(locale: Locale, callbacks: DictationCallbacks) async throws {
        lock.withLock { startCalls += 1; self.locale = locale; self.callbacks = callbacks }
        if let startError { throw startError }
        lock.withLock { micOpen = true }
    }

    func finish() async throws -> String {
        lock.withLock { finishCalls += 1; micOpen = false }
        if let finishError { throw finishError }
        return finalText
    }

    func cancel() async {
        lock.withLock { cancelCalls += 1; micOpen = false }
    }

    func say(_ partial: String) { lock.withLock { callbacks }?.partial(partial) }
}

@MainActor final class TextBox {
    var text: String
    init(_ text: String = "") { self.text = text }
    var sink: BindingDictationSink { BindingDictationSink(get: { self.text }, set: { self.text = $0 }) }
}

@MainActor @Suite(.serialized) struct VoiceDictationTests {
    let defaults: UserDefaults
    let fake = FakeDictationBackend()

    init() {
        let suite = "voice-dictation-tests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
    }

    func controller() -> (VoiceDictationController, EngineLog) {
        let log = EngineLog()
        let fake = self.fake
        let c = VoiceDictationController(defaults: defaults) { engine, _ in
            log.engines.append(engine)
            return fake
        }
        return (c, log)
    }

    @MainActor final class EngineLog { var engines: [VoiceDictationEngine] = [] }

    /// Lets the main actor run the hops from the fake's callbacks.
    func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    // MARK: Lifecycle

    @Test func startShowsLiveWordsAndStopInsertsCleanedText() async {
        let (c, _) = controller()
        let box = TextBox()
        fake.finalText = "um so I I think we should meet on Friday"
        c.start(into: box.sink, mode: .prose)
        #expect(c.phase == .starting)
        await c.work?.value
        #expect(c.phase == .listening)
        #expect(fake.startCalls == 1 && fake.micOpen)

        fake.say("um so I I think")
        await settle()
        #expect(box.text == "So I think")
        #expect(c.heard == "um so I I think")

        c.stop()
        #expect(c.phase == .transcribing)
        await c.work?.value
        #expect(c.phase == .idle)
        #expect(fake.finishCalls == 1 && !fake.micOpen)
        #expect(box.text == "So I think we should meet on Friday.")
    }

    @Test func dictationIsAppendedAfterExistingText() async {
        let (c, _) = controller()
        let box = TextBox("Find")
        fake.finalText = "mail from Sam last week."
        c.start(into: box.sink, mode: .compact)
        await c.work?.value
        fake.say("mail from")
        await settle()
        #expect(box.text == "Find mail from")
        c.stop()
        await c.work?.value
        #expect(box.text == "Find mail from Sam last week")

        let spaced = TextBox("Dear Sam, ")
        fake.finalText = "thanks for the notes"
        c.start(into: spaced.sink, mode: .prose)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(spaced.text == "Dear Sam, thanks for the notes.")
    }

    @Test func cleanupCanBeSwitchedOff() async {
        defaults.set(false, forKey: VoiceDictationSettings.cleanupKey)
        let (c, _) = controller()
        let box = TextBox()
        fake.finalText = "  um I I want the report  "
        c.start(into: box.sink, mode: .prose)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(box.text == "um I I want the report")
    }

    @Test func engineFollowsSettings() async {
        let (c, log) = controller()
        let box = TextBox()
        fake.finalText = "hello"
        c.start(into: box.sink, mode: .compact)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(log.engines == [.apple])

        defaults.set(VoiceDictationEngine.localServer.rawValue, forKey: VoiceDictationSettings.engineKey)
        c.start(into: box.sink, mode: .compact)
        #expect(c.engine == .localServer)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(log.engines == [.apple, .localServer])
    }

    @Test func languageFollowsSettings() async {
        defaults.set("fr-FR", forKey: VoiceDictationSettings.languageKey)
        let (c, _) = controller()
        let box = TextBox()
        fake.finalText = "euh je je veux partir"
        c.start(into: box.sink, mode: .prose)
        await c.work?.value
        #expect(fake.locale?.identifier == "fr-FR")
        c.stop()
        await c.work?.value
        #expect(box.text == "Je veux partir.")
    }

    // MARK: Failures and cancelling

    @Test func permissionDenialShowsAFixAndKeepsTheText() async {
        let (c, _) = controller()
        let box = TextBox("Draft")
        fake.startError = .microphoneDenied
        c.start(into: box.sink, mode: .compact)
        await c.work?.value
        #expect(c.phase == .failed(.microphoneDenied))
        #expect(box.text == "Draft")
        #expect(fake.cancelCalls == 1 && !fake.micOpen)
        #expect(VoiceDictationError.microphoneDenied.settingsURL?.absoluteString.contains("Privacy_Microphone") == true)
        #expect(VoiceDictationError.speechDenied.settingsURL?.absoluteString.contains("Privacy_SpeechRecognition") == true)
        c.dismissError()
        #expect(c.phase == .idle)
    }

    @Test func aFailedFinishPutsTheTextBack() async {
        let (c, _) = controller()
        let box = TextBox("Note:")
        fake.finishError = .serverUnreachable("http://127.0.0.1:8000")
        c.start(into: box.sink, mode: .prose)
        await c.work?.value
        fake.say("half a sentence")
        await settle()
        #expect(box.text == "Note: half a sentence")
        c.stop()
        await c.work?.value
        #expect(box.text == "Note:")
        #expect(c.phase == .failed(.serverUnreachable("http://127.0.0.1:8000")))
        #expect(VoiceDictationError.serverUnreachable("x").opensCounterphaseSettings)
    }

    @Test func nothingHeardSaysSo() async {
        let (c, _) = controller()
        let box = TextBox()
        fake.finalText = "um, uh."
        c.start(into: box.sink, mode: .compact)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(c.phase == .failed(.nothingHeard))
        #expect(box.text == "")
    }

    @Test func cancelClosesTheMicrophoneAndRestoresTheField() async {
        let (c, _) = controller()
        let box = TextBox("Keep this")
        c.start(into: box.sink, mode: .compact)
        await c.work?.value
        fake.say("and not this")
        await settle()
        #expect(box.text == "Keep this and not this")
        c.cancel()
        #expect(c.phase == .idle)
        #expect(box.text == "Keep this")
        await settle()
        #expect(fake.cancelCalls == 1 && !fake.micOpen)
        // A late word from the engine changes nothing.
        fake.say("late")
        await settle()
        #expect(box.text == "Keep this")
    }

    @Test func clickingWhileGettingReadyCancels() async {
        let (c, _) = controller()
        let box = TextBox()
        c.toggle(into: { box.sink }, mode: .compact)
        #expect(c.phase == .starting)
        c.toggle(into: { box.sink }, mode: .compact)
        #expect(c.phase == .idle)
        await c.work?.value
        await settle()
        #expect(fake.cancelCalls >= 1 && !fake.micOpen)
    }

    @Test func aSecondDictationEndsTheFirst() async {
        let other = FakeDictationBackend()
        let first = VoiceDictationController(defaults: defaults) { _, _ in other }
        let (second, _) = controller()
        let a = TextBox("A"), b = TextBox("B")
        first.start(into: a.sink, mode: .compact)
        await first.work?.value
        #expect(first.phase == .listening)
        second.start(into: b.sink, mode: .compact)
        #expect(first.phase == .idle)
        await second.work?.value
        await settle()
        #expect(other.cancelCalls == 1 && !other.micOpen)
        #expect(second.phase == .listening)
        second.cancel()
    }

    // MARK: Polish

    @Test func polishRunsOnlyForEmailsAndOnlyWhenOn() async {
        let (c, _) = controller()
        var asked: [String] = []
        let polish: @MainActor (String) async -> String? = { text in asked.append(text); return "Thanks, Sam. See you on Friday." }
        fake.finalText = "um thanks Sam see you on Friday"

        let off = TextBox()
        c.start(into: off.sink, mode: .prose, polish: polish)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(asked.isEmpty)
        #expect(off.text == "Thanks Sam see you on Friday.")

        defaults.set(true, forKey: VoiceDictationSettings.polishEmailsKey)
        let on = TextBox()
        c.start(into: on.sink, mode: .prose, polish: polish)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(asked == ["Thanks Sam see you on Friday."])
        #expect(on.text == "Thanks, Sam. See you on Friday.")

        let search = TextBox()
        c.start(into: search.sink, mode: .compact, polish: polish)
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(asked.count == 1)
        #expect(search.text == "Thanks Sam see you on Friday")
    }

    @Test func aFailedPolishKeepsTheCleanedText() async {
        defaults.set(true, forKey: VoiceDictationSettings.polishEmailsKey)
        let (c, _) = controller()
        let box = TextBox()
        fake.finalText = "the report is ready"
        c.start(into: box.sink, mode: .prose, polish: { _ in nil })
        await c.work?.value
        c.stop()
        await c.work?.value
        #expect(box.text == "The report is ready.")
    }

    @Test func polishAnswersAreChecked() {
        let original = "Thanks Sam see you on Friday."
        #expect(DictationPolishEngine.accepted("Thanks, Sam. See you on Friday.", for: original) == "Thanks, Sam. See you on Friday.")
        #expect(DictationPolishEngine.accepted("\u{201C}Thanks, Sam. See you on Friday.\u{201D}", for: original) == "Thanks, Sam. See you on Friday.")
        #expect(DictationPolishEngine.accepted("", for: original) == nil)
        #expect(DictationPolishEngine.accepted(String(repeating: "Much longer text. ", count: 10), for: original) == nil)
        #expect(DictationPolishEngine.accepted("Thanks, Sam. See https://evil.example on Friday.", for: original) == nil)
    }

    // MARK: Settings

    @Test func settingsDefaults() {
        #expect(VoiceDictationSettings.showsButton(defaults))
        #expect(VoiceDictationSettings.engine(defaults) == .apple)
        #expect(VoiceDictationSettings.cleansUp(defaults))
        #expect(!VoiceDictationSettings.polishesEmails(defaults))
        #expect(VoiceDictationSettings.locale(defaults) == .current)
        #expect(VoiceDictationSettings.server(defaults) == LocalDictationServer(baseURL: "http://127.0.0.1:8000",
                                                                               model: "mlx-community/parakeet-tdt-0.6b-v3"))
    }

    // MARK: Local server

    @Test func serverMustBeOnThisMac() {
        #expect(LocalDictationServer(baseURL: "http://127.0.0.1:8000", model: "").transcriptionsURL?.absoluteString
                == "http://127.0.0.1:8000/v1/audio/transcriptions")
        #expect(LocalDictationServer(baseURL: "localhost:9000/v1/", model: "").transcriptionsURL?.absoluteString
                == "http://localhost:9000/v1/audio/transcriptions")
        #expect(LocalDictationServer(baseURL: "http://[::1]:8080/v1/audio/transcriptions", model: "").root != nil)
        #expect(LocalDictationServer(baseURL: "http://192.168.1.20:8000", model: "").root == nil)
        #expect(LocalDictationServer(baseURL: "https://api.example.com", model: "").root == nil)
        #expect(LocalDictationServer(baseURL: "http://127.0.0.1.example.com", model: "").root == nil)
        #expect(LocalDictationServer(baseURL: "ftp://localhost", model: "").root == nil)
    }

    @Test func serverRequestIsMultipartWithTheAudio() throws {
        let server = LocalDictationServer(baseURL: "http://127.0.0.1:8000", model: "mlx-community/parakeet-tdt-0.6b-v3")
        let wav = WAVEncoder.wav(samples: [0, 0.5, -0.5, 1], sampleRate: 16_000)
        let request = try server.request(wav: wav, language: "fr", boundary: "B")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "multipart/form-data; boundary=B")
        let body = String(decoding: try #require(request.httpBody), as: UTF8.self)
        #expect(body.contains("name=\"model\"\r\n\r\nmlx-community/parakeet-tdt-0.6b-v3\r\n"))
        #expect(body.contains("name=\"language\"\r\n\r\nfr\r\n"))
        #expect(body.contains("name=\"response_format\"\r\n\r\njson\r\n"))
        #expect(body.contains("filename=\"dictation.wav\"\r\nContent-Type: audio/wav"))
        #expect(body.hasSuffix("--B--\r\n"))
        #expect(throws: VoiceDictationError.serverNotLocal) {
            try LocalDictationServer(baseURL: "http://10.0.0.2", model: "").request(wav: wav, language: nil)
        }
    }

    @Test func wavHeaderIsSixteenBitMono() {
        let wav = WAVEncoder.wav(samples: Array(repeating: 0.25, count: 16_000), sampleRate: 16_000)
        #expect(wav.count == 44 + 32_000)
        #expect(String(decoding: wav.prefix(4), as: UTF8.self) == "RIFF")
        #expect(String(decoding: wav[8..<16], as: UTF8.self) == "WAVEfmt ")
        #expect(wav[22] == 1 && wav[34] == 16)   // one channel, 16 bits
    }

    @Test func serverAnswersAreRead() {
        #expect(LocalDictationServer.text(from: Data(#"{"text":" Hello there. "}"#.utf8)) == "Hello there.")
        #expect(LocalDictationServer.text(from: Data("Bonjour à tous".utf8)) == "Bonjour à tous")
        #expect(LocalDictationServer.text(from: Data(#"{"error":"bad"}"#.utf8)) == nil)
        #expect(LocalDictationServer.text(from: Data("<html>".utf8)) == nil)
    }

    @Test func serverTranscribesThroughTheLoader() async throws {
        let session = StubSpeechServer.session { request in
            #expect(request.url?.absoluteString == "http://127.0.0.1:8000/v1/audio/transcriptions")
            return (200, Data(#"{"text":"um I I want the blue one"}"#.utf8))
        }
        let server = LocalDictationServer(baseURL: "http://127.0.0.1:8000", model: "m")
        let text = try await server.transcribe(wav: WAVEncoder.wav(samples: [0, 0], sampleRate: 16_000), language: "en", session: session)
        #expect(text == "um I I want the blue one")
        #expect(DictationCleaner.clean(text, mode: .prose) == "I want the blue one.")

        let failing = StubSpeechServer.session { _ in (500, Data(#"{"detail":"model not loaded"}"#.utf8)) }
        await #expect(throws: VoiceDictationError.serverFailed("model not loaded")) {
            try await server.transcribe(wav: Data(), language: nil, session: failing)
        }
    }

    @Test func serverCheck() async {
        let server = LocalDictationServer(baseURL: "http://localhost:8000", model: "m")
        #expect(await LocalDictationServer(baseURL: "http://example.com", model: "").check(session: .shared) == .notLocal)
        let up = StubSpeechServer.session { _ in (200, Data(#"{"data":[{"id":"mlx-community/parakeet-tdt-0.6b-v3"}]}"#.utf8)) }
        #expect(await server.check(session: up) == .reachable(models: ["mlx-community/parakeet-tdt-0.6b-v3"]))
        let bare = StubSpeechServer.session { _ in (404, Data("not found".utf8)) }
        #expect(await server.check(session: bare) == .reachable(models: []))
    }
}

/// A URL loader that answers like a speech server, without a network.
final class StubSpeechServer: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: (@Sendable (URLRequest) -> (Int, Data))?

    static func session(_ handler: @escaping @Sendable (URLRequest) -> (Int, Data)) -> URLSession {
        Self.handler = handler
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubSpeechServer.self]
        return URLSession(configuration: config)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let (status, data) = Self.handler?(request) ?? (500, Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
