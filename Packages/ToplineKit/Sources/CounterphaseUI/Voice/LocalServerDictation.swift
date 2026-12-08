// Whisper or NVIDIA Parakeet on this Mac for voice dictation (8 December 2026), through a speech server the owner
// runs themselves (mlx-audio, speaches, whisper.cpp's server or any other OpenAI-compatible
// `POST /v1/audio/transcriptions`). Counterphase records 16 kHz mono audio in memory while the button is on, closes
// the microphone, and sends one WAV to the server. Only loopback addresses are accepted, so audio never leaves the
// Mac, and nothing is written to disk. Parakeet can also run inside Counterphase itself (InAppDictation); this route
// stays for owners who already run a server, or want Whisper.

import AVFoundation
import Foundation

/// Where the local speech server listens and which model it should use.
public struct LocalDictationServer: Sendable, Equatable {
    public var baseURL: String
    public var model: String

    public init(baseURL: String, model: String) {
        self.baseURL = baseURL
        self.model = model
    }

    /// The server's root, or nil when it is not an http(s) address on this Mac.
    public var root: URL? {
        var text = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "http://" + text }
        while text.hasSuffix("/") { text.removeLast() }
        // "…/v1" or "…/v1/audio/transcriptions" pasted in full both mean the same server.
        for suffix in ["/v1/audio/transcriptions", "/v1"] where text.lowercased().hasSuffix(suffix) {
            text.removeLast(suffix.count)
        }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host(percentEncoded: false), Self.isLoopback(host) else { return nil }
        return url
    }

    public var transcriptionsURL: URL? { root?.appending(path: "v1/audio/transcriptions") }
    public var modelsURL: URL? { root?.appending(path: "v1/models") }

    /// localhost, 127.0.0.0/8 and ::1 only.
    public static func isLoopback(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if h == "localhost" || h == "::1" || h == "0:0:0:0:0:0:0:1" { return true }
        let parts = h.split(separator: ".")
        return parts.count == 4 && parts[0] == "127" && parts.allSatisfy { UInt8($0) != nil }
    }

    /// The multipart request for one recording. `language` is a two-letter code; nil lets the model detect it.
    public func request(wav: Data, language: String?, boundary: String = "counterphase-\(UUID().uuidString)") throws -> URLRequest {
        guard let url = transcriptionsURL else { throw VoiceDictationError.serverNotLocal }
        var request = URLRequest(url: url, timeoutInterval: 120)
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
        }
        let model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        if !model.isEmpty { field("model", model) }
        field("response_format", "json")
        if let language, !language.isEmpty { field("language", language) }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"dictation.wav\"\r\nContent-Type: audio/wav\r\n\r\n".utf8))
        body.append(wav)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        request.httpBody = body
        return request
    }

    /// The text of a transcription answer: `{"text": …}` JSON, or plain text from a server that ignores the format.
    public static func text(from data: Data) -> String? {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let text = obj["text"] as? String { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
            return nil
        }
        guard let s = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !s.isEmpty, !s.hasPrefix("{"), !s.hasPrefix("<") else { return nil }
        return s
    }

    /// Sends one recording and returns what the model heard.
    public func transcribe(wav: Data, language: String?, session: URLSession) async throws -> String {
        let request = try request(wav: wav, language: language)
        let data: Data, response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw VoiceDictationError.serverUnreachable(root?.absoluteString ?? baseURL)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw VoiceDictationError.serverFailed(Self.errorDetail(data) ?? "it answered with HTTP \(status).")
        }
        guard let text = Self.text(from: data) else { throw VoiceDictationError.serverFailed("its answer had no text.") }
        return text
    }

    static func errorDetail(_ data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let message = (obj["error"] as? [String: Any])?["message"] as? String ?? obj["detail"] as? String ?? obj["error"] as? String
        return message.map { String($0.prefix(160)) }
    }

    /// What "Check server" found.
    public enum CheckResult: Sendable, Equatable {
        case notLocal
        case unreachable
        /// The server answered; the model names it listed, when it lists any.
        case reachable(models: [String])
    }

    /// Asks the server for its models (`GET /v1/models`). Any HTTP answer means it is running; a whisper.cpp server
    /// has no model list and still counts.
    public func check(session: URLSession) async -> CheckResult {
        guard let url = modelsURL else { return .notLocal }
        do {
            let (data, response) = try await session.data(for: URLRequest(url: url, timeoutInterval: 5))
            guard response is HTTPURLResponse else { return .unreachable }
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            let ids = (obj?["data"] as? [[String: Any]])?.compactMap { $0["id"] as? String } ?? []
            return .reachable(models: ids)
        } catch {
            return .unreachable
        }
    }

    /// An ephemeral session: no cookies, no cache, nothing kept.
    public static func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 120
        return URLSession(configuration: config)
    }
}

// MARK: - WAV

enum WAVEncoder {
    /// 16-bit PCM mono WAV from float samples in -1…1.
    static func wav(samples: [Float], sampleRate: Int) -> Data {
        var data = Data()
        data.reserveCapacity(44 + samples.count * 2)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        data.append(Data("RIFF".utf8)); u32(36 + bytes); data.append(Data("WAVE".utf8))
        data.append(Data("fmt ".utf8)); u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate * 2)); u16(2); u16(16)
        data.append(Data("data".utf8)); u32(bytes)
        for s in samples {
            let v = Int16(max(-1, min(1, s)) * Float(Int16.max))
            withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) }
        }
        return data
    }
}

// MARK: - Backend

/// Records 16 kHz mono in memory while the button is on, closes the microphone, then hands the whole recording to
/// `transcribe` (a local server, or Parakeet inside Counterphase). Words appear only after the stop.
class RecordedDictation: VoiceDictationBackend, @unchecked Sendable {
    typealias Transcribe = @Sendable (_ samples: [Float], _ language: String?) async throws -> String

    static let sampleRate = 16_000
    /// Fifteen minutes; anything longer is not dictation.
    static let maxSamples = sampleRate * 60 * 15

    /// Checked before the microphone opens: a bad server address or a missing model fails at once.
    private let preflight: @Sendable () async throws -> Void
    private let transcribe: Transcribe
    private let mic: any DictationAudioSource
    private let lock = NSLock()
    private var samples: [Float] = []
    private var language: String?
    private var upload: Task<String, Error>?
    private var cancelled = false

    init(preflight: @escaping @Sendable () async throws -> Void, transcribe: @escaping Transcribe, source: any DictationAudioSource) {
        self.preflight = preflight
        self.transcribe = transcribe
        self.mic = source
    }

    var streamsPartials: Bool { false }

    func start(locale: Locale, callbacks: DictationCallbacks) async throws {
        try await preflight()
        try await mic.requestPermission()
        guard let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Self.sampleRate), channels: 1, interleaved: false) else {
            throw VoiceDictationError.noMicrophone
        }
        lock.withLock {
            samples.removeAll(keepingCapacity: true)
            language = locale.language.languageCode?.identifier
        }
        let converter = AudioBufferConverter(to: target)
        _ = try mic.start { [weak self] buffer in
            guard let self, let converted = converter.convert(buffer), let channel = converted.floatChannelData?[0] else { return }
            let chunk = UnsafeBufferPointer(start: channel, count: Int(converted.frameLength))
            self.lock.withLock {
                guard self.samples.count < Self.maxSamples else { return }
                self.samples.append(contentsOf: chunk)
            }
        }
    }

    func finish() async throws -> String {
        mic.stop()
        let (recorded, language, wasCancelled) = lock.withLock { (samples, self.language, cancelled) }
        if wasCancelled { throw CancellationError() }
        // Under a quarter of a second is a click, not speech.
        guard recorded.count > Self.sampleRate / 4 else { throw VoiceDictationError.nothingHeard }
        lock.withLock { samples.removeAll() }
        let transcribe = transcribe
        let upload = Task { try await transcribe(recorded, language) }
        lock.withLock { self.upload = upload }
        return try await withTaskCancellationHandler {
            try await upload.value
        } onCancel: {
            upload.cancel()
        }
    }

    func cancel() async {
        mic.stop()
        let upload = lock.withLock {
            cancelled = true
            samples.removeAll()
            return self.upload
        }
        upload?.cancel()
    }
}

/// The owner's own speech server: one WAV per dictation, posted to a loopback address.
final class LocalServerDictation: RecordedDictation, @unchecked Sendable {
    init(server: LocalDictationServer, session: URLSession = LocalDictationServer.makeSession(),
         source: any DictationAudioSource = MicrophoneCapture()) {
        super.init(preflight: {
            guard server.transcriptionsURL != nil else { throw VoiceDictationError.serverNotLocal }
        }, transcribe: { samples, language in
            let wav = WAVEncoder.wav(samples: samples, sampleRate: RecordedDictation.sampleRate)
            return try await server.transcribe(wav: wav, language: language, session: session)
        }, source: source)
    }
}
