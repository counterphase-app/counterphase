// The speech-to-text engines behind the microphone button (8 December 2026). One backend object per dictation: it
// asks for permission (only ever after a click), opens the microphone, reports words as they come, and on finish
// closes the microphone before it returns, so macOS's orange microphone dot goes out at once. Tests use a fake.

import Foundation

/// What a backend reports while it listens. Called from any thread.
public struct DictationCallbacks: Sendable {
    /// Everything heard so far (not just the newest words).
    public var partial: @Sendable (String) -> Void
    /// The engine is fetching or preparing its speech model (Apple's, once per language).
    public var preparingModel: @Sendable () -> Void

    public init(partial: @escaping @Sendable (String) -> Void = { _ in }, preparingModel: @escaping @Sendable () -> Void = {}) {
        self.partial = partial
        self.preparingModel = preparingModel
    }
}

public protocol VoiceDictationBackend: AnyObject, Sendable {
    /// Whether words appear while you speak (Apple's model) or only after you stop (a local server).
    var streamsPartials: Bool { get }
    /// Asks for permission where needed and starts listening. Throws `VoiceDictationError` when it cannot.
    func start(locale: Locale, callbacks: DictationCallbacks) async throws
    /// Closes the microphone, then returns the whole transcript.
    func finish() async throws -> String
    /// Closes the microphone at once and drops what was heard. Safe to call more than once.
    func cancel() async
}

/// Calm, honest reasons a dictation could not run.
public enum VoiceDictationError: Error, Sendable, Equatable {
    case microphoneDenied
    case speechDenied
    case noMicrophone
    case speechUnavailable(String)
    case modelDownloadFailed
    case serverNotLocal
    case serverUnreachable(String)
    case serverFailed(String)
    case nothingHeard
    /// Parakeet was chosen but no copy is on this Mac yet.
    case modelNotInstalled
    /// Parakeet could not load or transcribe.
    case modelFailed(String)
    case failed(String)

    public var message: String {
        switch self {
        case .microphoneDenied:
            "Counterphase can't use the microphone. Allow it in System Settings → Privacy & Security → Microphone."
        case .speechDenied:
            "Speech recognition is off for Counterphase. Allow it in System Settings → Privacy & Security → Speech Recognition."
        case .noMicrophone:
            "No microphone is available. Connect one, or choose it in System Settings → Sound → Input."
        case .speechUnavailable(let detail):
            detail
        case .modelDownloadFailed:
            "Apple's speech model for this language couldn't be downloaded right now. Check your connection and try again."
        case .serverNotLocal:
            "The dictation server must run on this Mac (localhost or 127.0.0.1), so audio never leaves it."
        case .serverUnreachable(let address):
            "No dictation server answered at \(address). Start it, or choose Apple Speech in Settings → AI & Usage → Voice dictation."
        case .serverFailed(let detail):
            "The dictation server couldn't transcribe that: \(detail)"
        case .nothingHeard:
            "Nothing was heard. Check the microphone and try again."
        case .modelNotInstalled:
            "Parakeet isn't on this Mac yet. Download it in Settings → AI & Usage → Voice dictation, or choose Apple Speech there."
        case .modelFailed(let detail):
            "Parakeet couldn't transcribe that: \(detail)"
        case .failed(let detail):
            detail
        }
    }

    /// The System Settings pane that fixes it, when there is one.
    public var settingsURL: URL? {
        switch self {
        case .microphoneDenied: URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        case .speechDenied: URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition")
        case .noMicrophone: URL(string: "x-apple.systempreferences:com.apple.Sound-Settings.extension")
        default: nil
        }
    }

    /// Whether the owner fixes it in Counterphase's own Settings (the engine or the server address).
    public var opensCounterphaseSettings: Bool {
        switch self {
        case .serverNotLocal, .serverUnreachable, .serverFailed, .modelNotInstalled, .modelFailed: true
        default: false
        }
    }
}

/// Builds the backend for the engine chosen in Settings.
public enum VoiceDictationBackends {
    @MainActor public static func make(_ engine: VoiceDictationEngine, defaults: UserDefaults = .standard) -> any VoiceDictationBackend {
        switch engine {
        case .apple: AppleSpeechDictation()
        case .inApp: InAppDictation(models: SpeechModelManager.shared)
        case .localServer: LocalServerDictation(server: VoiceDictationSettings.server(defaults))
        }
    }
}
