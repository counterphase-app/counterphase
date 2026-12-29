// Backup models (docs/proposals/2026-12-07-backup-models.md): the saved backup choices and how a failed model call is
// classified. A hosted backup is built only with the consent saved beside it; its key lives in the Keychain under its
// own account (`ModelRoute.keySlot`), never here.

import CounterphaseStore
import Foundation
import ToplineCore

/// The on-device model used when the cloud models are not answering.
public enum LocalFallback: String, Sendable, Hashable, Codable, CaseIterable {
    /// Apple Intelligence, with the built-in model behind it whenever Apple's is not ready (the `.appleOnDevice` route).
    case appleOnDevice
    /// Counterphase's own model, downloaded in the app.
    case builtIn

    public var route: ModelRoute {
        switch self {
        case .appleOnDevice: .appleOnDevice
        case .builtIn: .builtIn
        }
    }

    /// How the screens name it.
    public var title: String { route.onDeviceTitle ?? route.model }
}

/// The saved backups for the assistant model. Used only while the assistant model is a hosted route.
public struct ModelFallbackSetting: Sendable, Hashable, Codable {
    public static let key = "models.fallback"
    /// The Keychain slot the backup's key is kept in, so it never overwrites the assistant model's key.
    public static let backupKeySlot = "backup"

    /// A hosted route; always carries `backupKeySlot`.
    public var backup: ModelRoute?
    /// The consent for the backup's exact origin. Without it the backup is never built.
    public var backupConsent: CloudConsent?
    public var local: LocalFallback?

    public init(backup: ModelRoute? = nil, backupConsent: CloudConsent? = nil, local: LocalFallback? = nil) {
        self.backup = backup?.withKeySlot(Self.backupKeySlot)
        self.backupConsent = backupConsent
        self.local = local
    }

    public var isEmpty: Bool { backup == nil && local == nil }

    /// Only the hosted backup, when its saved consent covers its exact origin.
    public var consentedBackup: ModelRoute? {
        guard let backup, !backup.isLocal, let endpoint = backup.endpoint, let backupConsent, backupConsent.covers(endpoint) else { return nil }
        return backup
    }

    public static func load(from store: CounterphaseStore) -> ModelFallbackSetting? {
        (try? store.setting(key, as: Self.self)) ?? nil
    }

    /// Saves the setting; an empty one is removed.
    public func save(to store: CounterphaseStore) throws {
        if isEmpty { try store.setSetting(Self.key, nil) } else { try store.setSetting(Self.key, json: self) }
    }
}

/// Where a model sits in the chain.
public enum ModelChainRole: String, Sendable, Hashable, Codable {
    case primary, backup, local
}

/// Why a model call failed, and what the chain does about it (the proposal's classification table).
public enum ModelFailureKind: String, Sendable, Hashable, Codable, CaseIterable {
    case rateLimited, outOfUsage, auth, outage, timeout, network, unavailable
    case refusal, badRequest, cancelled

    /// The next model in the chain is tried.
    public var failsOver: Bool {
        switch self {
        case .rateLimited, .outOfUsage, .auth, .outage, .timeout, .network, .unavailable: true
        case .refusal, .badRequest, .cancelled: false
        }
    }

    /// The words after "primary" in the status line: "primary out of usage".
    public var reason: String {
        switch self {
        case .rateLimited: "rate-limited"
        case .outOfUsage: "out of usage"
        case .auth: "key refused"
        case .outage, .timeout: "not answering"
        case .network: "offline"
        case .unavailable: "not ready"
        case .refusal: "declined"
        case .badRequest: "request refused"
        case .cancelled: "stopped"
        }
    }
}

public enum ModelFailure {
    /// Sorts an error from a model call into the table's classes.
    public static func classify(_ error: any Error) -> ModelFailureKind {
        if error is CancellationError { return .cancelled }
        switch error {
        case let e as ModelError:
            switch e {
            case .rateLimited: return .rateLimited
            case .missingAPIKey: return .auth
            case .refused: return .refusal
            case .decoding, .unsupported: return .badRequest
            case .transport: return .network
            case .http(let status, let message): return classify(status: status, message: message)
            }
        case let e as URLError:
            switch e.code {
            case .cancelled: return .cancelled
            case .timedOut: return .timeout
            case .badURL, .unsupportedURL: return .badRequest
            default: return .network         // offline, no host, connection lost, DNS, TLS
            }
        case let e as ModelRouteError:
            switch e {
            case .unavailable: return .unavailable
            case .consentRequired, .missingEndpoint, .insecureEndpoint: return .badRequest
            }
        case let e as OnDeviceError:
            switch e { case .timedOut: return .timeout }
        default:
            return .badRequest
        }
    }

    static func classify(status: Int, message: String) -> ModelFailureKind {
        switch status {
        case 402: return .outOfUsage
        case 429: return .outOfUsage        // a rate limit arrives as `.rateLimited`; a 429 left as HTTP is an empty balance
        case 401: return .auth
        case 403: return mentionsUsage(message) ? .outOfUsage : .auth
        case 408: return .timeout
        case 500...599: return .outage
        case 400: return mentionsUsage(message) ? .outOfUsage : .badRequest
        default: return .badRequest
        }
    }

    /// Anthropic reports an empty balance as HTTP 400 "Your credit balance is too low…"; others say quota or billing.
    static func mentionsUsage(_ message: String) -> Bool {
        let m = message.lowercased()
        return ["credit balance", "insufficient_quota", "insufficient quota", "exceeded your current quota", "quota exceeded",
                "billing", "out of credits", "credit_balance"].contains { m.contains($0) }
    }
}
