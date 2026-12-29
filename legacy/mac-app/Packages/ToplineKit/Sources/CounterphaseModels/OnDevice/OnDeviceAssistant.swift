// "On this Mac" with nothing to set up (3 December 2026). The assistant model resolves in this order:
//   1. a model server the person already runs (Ollama, LM Studio, llama.cpp), found on the loopback address;
//   2. Apple Intelligence's on-device model, when this Mac has it, or will once it is turned on or finishes preparing;
//   3. Counterphase's built-in model (BuiltInModel), downloaded in the app.
// A saved key never changes the recommendation: the cloud is always a choice the person makes.
//
// Apple's model can fail at run time (its daemon, intelligencetasksd, crashed repeatedly on 2 December 2026). The
// `.appleOnDevice` route therefore runs through `OnDeviceProvider`: Apple first, and on an error or a hang the
// built-in model answers instead, without anyone acting. The failure is kept in `OnDeviceHealth` and shown quietly in
// Settings → Models; Apple is tried again after a cool-down.

import Foundation
import ToplineCore
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Where Apple Intelligence's on-device model stands on this Mac.
public enum AppleModelStatus: String, Sendable, Hashable, Codable, CaseIterable {
    case ready
    /// Apple Intelligence is off in System Settings.
    case notEnabled
    /// Turned on, but Apple is still downloading or preparing its model.
    case preparing
    /// This Mac (or its region or language) cannot run it.
    case notEligible
    /// macOS older than 26, or the framework is missing.
    case unsupported

    /// Ready now, or will be without a new Mac: the default assistant on this Mac.
    public var isComing: Bool { self == .ready || self == .notEnabled || self == .preparing }

    /// The system's answer now. Reading it never starts the model.
    public static func current() -> AppleModelStatus {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return .ready
            case .unavailable(.appleIntelligenceNotEnabled): return .notEnabled
            case .unavailable(.modelNotReady): return .preparing
            case .unavailable(.deviceNotEligible): return .notEligible
            case .unavailable: return .unsupported
            }
        }
        #endif
        return .unsupported
    }

    /// System Settings → Apple Intelligence & Siri.
    public static let settingsURL = URL(string: "x-apple.systempreferences:com.apple.Siri-Settings.extension")!
}

/// What the assistant model on this Mac is, or would be.
public enum OnDeviceAssistant: Sendable, Hashable {
    /// A model on a server the person runs (Ollama, LM Studio, llama.cpp).
    case server(endpoint: URL, model: String)
    case apple
    case builtIn
}

public enum AssistantResolver {
    /// The recommended assistant for "On this Mac": a running server's model, else Apple's (ready or coming), else
    /// the built-in model when this Mac has at least 16 GB of memory (`builtInRecommended`). Returns nil when none
    /// should be auto-selected (e.g. an 8 GB Mac without Apple Intelligence or a local server). `hasCloudKey` is taken
    /// only to make the rule explicit: it never changes the answer.
    public static func recommended(apple: AppleModelStatus, server: (endpoint: URL, model: String)?, hasCloudKey: Bool = false,
                                   builtInRecommended: Bool = BuiltInModel.hasEnoughMemoryForRecommendation)
        -> OnDeviceAssistant? {
        _ = hasCloudKey
        if let server { return .server(endpoint: server.endpoint, model: server.model) }
        if apple.isComing { return .apple }
        return builtInRecommended ? .builtIn : nil
    }

    /// What actually answers on an on-device route right now; nil when nothing can yet ("Preparing on-device model…").
    /// The `.appleOnDevice` route uses Apple's model while it is ready and has not just failed, else the built-in model.
    public static func inUse(route kind: ModelRoute.Kind, apple: AppleModelStatus, appleFailing: Bool, builtInInstalled: Bool)
        -> OnDeviceAssistant? {
        switch kind {
        case .appleOnDevice:
            if apple == .ready && !appleFailing { return .apple }
            return builtInInstalled ? .builtIn : nil
        case .builtIn:
            return builtInInstalled ? .builtIn : nil
        default:
            return nil
        }
    }

    /// Whether choosing `assistant` calls for the built-in download: Apple's model is not usable now (and the Mac has
    /// enough memory for the built-in fallback), or the built-in model was explicitly chosen and is not on disk yet.
    public static func needsBuiltIn(_ assistant: OnDeviceAssistant?, apple: AppleModelStatus, builtInInstalled: Bool,
                                    builtInRecommended: Bool = BuiltInModel.hasEnoughMemoryForRecommendation) -> Bool {
        guard !builtInInstalled, BuiltInModel.isSupported else { return false }
        switch assistant {
        case .apple: return apple != .ready && builtInRecommended
        case .builtIn: return true
        default: return false
        }
    }
}

/// Apple's model failing at run time: when, and why in plain words. Kept across launches (a crashing daemon tends to
/// keep crashing); Apple is tried again once `coolDown` has passed.
public final class OnDeviceHealth: @unchecked Sendable {
    public struct Failure: Codable, Sendable, Hashable {
        public var reason: String
        public var at: Date
    }

    public static let shared = OnDeviceHealth(defaults: .standard)
    static let key = "counterphase.onDevice.appleFailure"

    private let lock = NSLock()
    private let defaults: UserDefaults?
    private var failure: Failure?
    public let coolDown: TimeInterval

    public init(defaults: UserDefaults? = nil, coolDown: TimeInterval = 30 * 60) {
        self.defaults = defaults
        self.coolDown = coolDown
        if let data = defaults?.data(forKey: Self.key) { failure = try? JSONDecoder().decode(Failure.self, from: data) }
    }

    public var lastFailure: Failure? { lock.withLock { failure } }

    /// Apple failed recently enough that the built-in model answers instead.
    public func appleFailing(now: Date = Date()) -> Bool {
        lock.withLock { failure.map { now.timeIntervalSince($0.at) < coolDown } ?? false }
    }

    public func recordAppleFailure(_ reason: String, at date: Date = Date()) {
        let f = Failure(reason: reason, at: date)
        lock.withLock { failure = f }
        defaults?.set(try? JSONEncoder().encode(f), forKey: Self.key)
    }

    /// Apple answered: the note goes away.
    public func appleWorked() {
        let had = lock.withLock { () -> Bool in
            defer { failure = nil }
            return failure != nil
        }
        if had { defaults?.removeObject(forKey: Self.key) }
    }
}

public enum OnDeviceError: Error, Equatable, Sendable {
    /// Apple's model did not answer within the time allowed.
    case timedOut
}

/// The `.appleOnDevice` route: Apple's model, falling back to the built-in model on any error that is not a refusal.
/// A refusal is Apple's answer, passed on as one (the engines show "no summary"). An over-long item goes to the
/// built-in model too, which has the larger window, without marking Apple as failing.
public struct OnDeviceProvider: ModelProvider {
    public let id: ProviderID = "on-device"
    public let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let apple: (any ModelProvider)?
    let builtIn: (any ModelProvider)?
    let health: OnDeviceHealth
    let timeout: Duration
    let now: @Sendable () -> Date

    public init(apple: (any ModelProvider)?, builtIn: (any ModelProvider)?, health: OnDeviceHealth = .shared,
                timeout: Duration = .seconds(120), now: @escaping @Sendable () -> Date = { Date() }) {
        self.apple = apple
        self.builtIn = builtIn
        self.health = health
        self.timeout = timeout
        self.now = now
    }

    public var displayName: String {
        apple != nil && !health.appleFailing(now: now()) ? "Apple Intelligence" : BuiltInModel.displayName
    }

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        if let apple, !health.appleFailing(now: now()) {
            do {
                let response = try await Self.withTimeout(timeout) { try await apple.complete(request) }
                health.appleWorked()
                return response
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                if !Self.isTooLong(error) { health.recordAppleFailure(Self.describe(error), at: now()) }
                guard let builtIn else { throw error }
                return try await builtIn.complete(request)
            }
        }
        guard let builtIn else {
            throw ModelRouteError.unavailable("Preparing on-device model…")
        }
        return try await builtIn.complete(request)
    }

    public func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    continuation.yield(.completed(try await complete(request)))
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func embed(_ texts: [String]) async throws -> [[Float]] { throw ModelError.unsupported("No embeddings on this Mac's models") }

    static func withTimeout<T: Sendable>(_ limit: Duration, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await Task.sleep(for: limit)
                throw OnDeviceError.timedOut
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw OnDeviceError.timedOut }
            return first
        }
    }

    /// The text was longer than Apple's window: not a sign that Apple is broken.
    static func isTooLong(_ error: any Error) -> Bool {
        String(describing: error).lowercased().contains("contextwindow")
    }

    /// Plain words for Settings → Models.
    static func describe(_ error: any Error) -> String {
        if error as? OnDeviceError == .timedOut { return "Apple's model did not answer in time" }
        let text = String(describing: error)
        if text.lowercased().contains("assetsunavailable") { return "Apple's model files were not available" }
        if text.lowercased().contains("ratelimited") { return "Apple's model was busy" }
        return "Apple's model stopped with an error (\(text.prefix(80)))"
    }
}
