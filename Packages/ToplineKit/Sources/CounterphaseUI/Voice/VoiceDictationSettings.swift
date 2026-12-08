// Voice dictation settings (8 December 2026): Settings → AI & Usage → Voice dictation. Plain UserDefaults, read when
// a dictation starts, so a change applies to the next click without a restart.

import Foundation

/// Which speech-to-text engine a click on the microphone uses. All three run on this Mac.
public enum VoiceDictationEngine: String, CaseIterable, Sendable, Identifiable {
    /// Apple's on-device speech model: built into macOS, nothing to download from Counterphase.
    case apple
    /// Parakeet TDT 0.6B v3 inside Counterphase (FluidAudio, Core ML): downloaded once, or a copy already on the Mac.
    case inApp
    /// A Whisper or Parakeet server the owner runs on this Mac (OpenAI-compatible `/v1/audio/transcriptions`).
    case localServer

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .apple: "Apple Speech"
        case .inApp: "Parakeet in Counterphase"
        case .localServer: "Local speech server"
        }
    }

    /// The picker's line in Settings → AI & Usage → Voice dictation.
    public var pickerLabel: String {
        switch self {
        case .apple: "Apple Speech · built in · on this Mac"
        case .inApp: "Parakeet · runs inside Counterphase"
        case .localServer: "Local speech server · your own server on this Mac"
        }
    }
}

/// A model name to send to a local server, offered as a quick pick. Any other name can be typed.
public struct LocalDictationModelPreset: Sendable, Hashable, Identifiable {
    public let title: String
    public let model: String
    public let help: String
    public var id: String { model }

    public static let all: [LocalDictationModelPreset] = [
        LocalDictationModelPreset(title: "Parakeet TDT 0.6B v3", model: "mlx-community/parakeet-tdt-0.6b-v3",
                                  help: "NVIDIA Parakeet through mlx-audio: fast on Apple silicon, English and 24 other European languages."),
        LocalDictationModelPreset(title: "Whisper large v3 turbo", model: "mlx-community/whisper-large-v3-turbo",
                                  help: "OpenAI Whisper through mlx-audio: many languages, a little slower."),
        LocalDictationModelPreset(title: "Whisper small", model: "Systran/faster-whisper-small",
                                  help: "Whisper small through speaches: light and quick, fine for short dictation."),
    ]
}

public enum VoiceDictationSettings {
    public static let showButtonKey = "counterphase.dictation.showButton"
    public static let engineKey = "counterphase.dictation.engine"
    public static let cleanupKey = "counterphase.dictation.cleanup"
    public static let polishEmailsKey = "counterphase.dictation.polishEmails"
    public static let languageKey = "counterphase.dictation.language"
    public static let serverURLKey = "counterphase.dictation.serverURL"
    public static let serverModelKey = "counterphase.dictation.serverModel"
    /// A security-scoped bookmark to a Parakeet folder the owner chose ("Use existing folder…").
    public static let modelFolderBookmarkKey = "counterphase.dictation.modelFolderBookmark"

    public static let defaultServerURL = "http://127.0.0.1:8000"
    public static let defaultServerModel = LocalDictationModelPreset.all[0].model

    /// Languages offered besides "Same as this Mac". Apple's model and the servers both accept these.
    public static let languages: [(code: String, title: String)] = [
        ("", "Same as this Mac"), ("en-GB", "English (UK)"), ("en-US", "English (US)"), ("fr-FR", "French"),
        ("de-DE", "German"), ("es-ES", "Spanish"), ("it-IT", "Italian"), ("pt-PT", "Portuguese"), ("nl-NL", "Dutch"),
    ]

    public static func showsButton(_ d: UserDefaults = .standard) -> Bool { bool(d, showButtonKey, default: true) }
    public static func engine(_ d: UserDefaults = .standard) -> VoiceDictationEngine {
        VoiceDictationEngine(rawValue: d.string(forKey: engineKey) ?? "") ?? .apple
    }
    public static func cleansUp(_ d: UserDefaults = .standard) -> Bool { bool(d, cleanupKey, default: true) }
    public static func polishesEmails(_ d: UserDefaults = .standard) -> Bool { bool(d, polishEmailsKey, default: false) }

    /// The language to listen for: the one chosen, else this Mac's.
    public static func locale(_ d: UserDefaults = .standard) -> Locale {
        let code = d.string(forKey: languageKey) ?? ""
        return code.isEmpty ? .current : Locale(identifier: code)
    }

    public static func server(_ d: UserDefaults = .standard) -> LocalDictationServer {
        let url = d.string(forKey: serverURLKey).flatMap { $0.isEmpty ? nil : $0 } ?? defaultServerURL
        let model = d.string(forKey: serverModelKey).flatMap { $0.isEmpty ? nil : $0 } ?? defaultServerModel
        return LocalDictationServer(baseURL: url, model: model)
    }

    private static func bool(_ d: UserDefaults, _ key: String, default value: Bool) -> Bool {
        d.object(forKey: key) == nil ? value : d.bool(forKey: key)
    }
}
