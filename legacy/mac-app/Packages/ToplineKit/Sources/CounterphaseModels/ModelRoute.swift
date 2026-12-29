// The "Summaries and drafts" model (brief §2, setup question 2): one route, either on this Mac or with an API key.
// A loopback endpoint (llama.cpp, Ollama, LM Studio), Apple's on-device model and the built-in model are local. Everything else, a LAN
// address included, sends mail text off the Mac and cannot be built without the user's `CloudConsent` for its host.
// API keys live in the Keychain and are read per request, never stored here.

import CounterphaseCore
import CounterphaseStore
import Foundation
import ToplineAI
import ToplineCore
import ToplineSecrets

public struct ModelRoute: Sendable, Hashable, Codable {
    public enum Kind: String, Sendable, Hashable, Codable, CaseIterable {
        /// Any OpenAI-compatible server: llama.cpp, Ollama, LM Studio. Local only on a loopback address.
        case openAICompatible
        /// Apple Intelligence's on-device model, with the built-in model answering whenever Apple's is not ready or
        /// fails (OnDeviceProvider). The zero-setup default on a Mac that has or will have Apple Intelligence.
        case appleOnDevice
        /// Counterphase's own model, downloaded in the app and run with MLX (BuiltInModel).
        case builtIn
        case anthropic
        case openAI
        /// Gemini through Google's OpenAI-compatible endpoint.
        case google
        case openRouter
        /// Grok through xAI's OpenAI-compatible API (https://api.x.ai/v1).
        case xai
    }

    public var kind: Kind
    public var model: String
    /// The base URL requests go to. Apple's on-device route has none.
    public var endpoint: URL?
    /// A second key for the same provider (the backup model's "backup" slot): the route reads its key from its own
    /// Keychain account. Nil for the assistant model, whose account is unchanged. Older saved routes decode as nil.
    public var keySlot: String?

    public init(kind: Kind, model: String, endpoint: URL? = nil, keySlot: String? = nil) {
        self.kind = kind
        self.model = model
        self.endpoint = endpoint ?? Self.defaultEndpoint(kind)
        self.keySlot = keySlot
    }

    /// The same route reading its key from `slot`'s Keychain account.
    public func withKeySlot(_ slot: String?) -> ModelRoute {
        var r = self
        r.keySlot = slot
        return r
    }

    public static func local(_ endpoint: URL, model: String) -> ModelRoute { ModelRoute(kind: .openAICompatible, model: model, endpoint: endpoint) }
    public static func llamaCpp(model: String, port: Int = 8080) -> ModelRoute { local(URL(string: "http://127.0.0.1:\(port)/v1")!, model: model) }
    public static func ollama(model: String) -> ModelRoute { local(URL(string: "http://localhost:11434/v1")!, model: model) }
    public static func lmStudio(model: String) -> ModelRoute { local(URL(string: "http://localhost:1234/v1")!, model: model) }
    public static let appleOnDevice = ModelRoute(kind: .appleOnDevice, model: AppleFoundationProvider.modelName)
    public static let builtIn = ModelRoute(kind: .builtIn, model: BuiltInModel.modelName)
    public static func anthropic(model: String = "claude-haiku-5-5") -> ModelRoute { ModelRoute(kind: .anthropic, model: model) }
    public static func openAI(model: String = "gpt-6-luna") -> ModelRoute { ModelRoute(kind: .openAI, model: model) }
    public static func google(model: String) -> ModelRoute { ModelRoute(kind: .google, model: model) }
    public static func openRouter(model: String) -> ModelRoute { ModelRoute(kind: .openRouter, model: model) }
    public static func xai(model: String = "grok-4.3") -> ModelRoute { ModelRoute(kind: .xai, model: model) }

    static func defaultEndpoint(_ kind: Kind) -> URL? {
        switch kind {
        case .openAICompatible, .appleOnDevice, .builtIn: nil
        case .anthropic: URL(string: "https://api.anthropic.com")
        case .openAI: URL(string: "https://api.openai.com/v1")
        // Google's OpenAI compatibility layer and OpenRouter's API, from their public documentation; unverified live.
        case .google: URL(string: "https://generativelanguage.googleapis.com/v1beta/openai")
        case .openRouter: URL(string: "https://openrouter.ai/api/v1")
        // xAI's documented base URL for OpenAI SDKs (docs.x.ai, read 2 December 2026); unverified live.
        case .xai: URL(string: "https://api.x.ai/v1")
        }
    }

    /// Nothing leaves this Mac: Apple's model, the built-in model, or an OpenAI-compatible server on a loopback address.
    public var isLocal: Bool {
        switch kind {
        case .appleOnDevice, .builtIn: true
        case .openAICompatible: endpoint.map(Endpoint.isLoopback) ?? false
        default: false
        }
    }

    /// Where mail text goes on a cloud route; the host a consent must cover.
    public var host: String? { endpoint?.host(percentEncoded: false)?.lowercased() }

    /// The name in "Items are sent to <provider>."
    public var providerName: String {
        switch kind {
        case .openAICompatible: host ?? "this server"
        case .appleOnDevice: "Apple"
        case .builtIn: "this Mac"
        case .anthropic: "Anthropic"
        case .openAI: "OpenAI"
        case .google: "Google"
        case .openRouter: "OpenRouter"
        case .xai: "xAI"
        }
    }

    /// The statement the user accepts before a cloud route is built; nil for a local route.
    public var consentStatement: String? { isLocal ? nil : CloudConsent.statement(for: providerName) }

    /// The origin requests go to (scheme, host, port); nil for Apple's on-device model.
    public var origin: Origin? { endpoint.flatMap(Origin.init) }

    /// The Keychain account holding this route's API key, bound to the route's origin: a provider's default endpoint
    /// keeps the account name it always had; any other origin (a custom server or base URL) gets its own account,
    /// so a key is never sent to an origin it was not entered for. A local server usually needs none.
    public var keychainAccount: String {
        let slot = keySlot.map { "#\($0)" } ?? ""
        let base = SecretAccount.apiKey(provider: "counterphase.\(kind.rawValue)")
        guard let origin else { return base + slot }
        if let d = Self.defaultEndpoint(kind).flatMap(Origin.init), d == origin { return base + slot }
        return "\(base)@\(origin)\(slot)"
    }

    var needsAPIKey: Bool { kind != .openAICompatible && kind != .appleOnDevice && kind != .builtIn }

    /// Apple's model or the built-in one: runs in the app, needs no server and no key.
    public var isOnDevice: Bool { kind == .appleOnDevice || kind == .builtIn }

    /// The name a person reads for an on-device route ("Apple Intelligence", "Built-in model"); nil otherwise.
    public var onDeviceTitle: String? {
        switch kind {
        case .appleOnDevice: "Apple Intelligence"
        case .builtIn: BuiltInModel.displayName
        default: nil
        }
    }
}

public enum ModelRouteError: Error, Equatable, Sendable {
    /// A cloud route without the user's consent for its host.
    case consentRequired(host: String)
    /// Apple's on-device model is not ready on this Mac (older macOS, Apple Intelligence off, not downloaded).
    case unavailable(String)
    case missingEndpoint
    /// Plain http to an address that is not this Mac. Only a loopback server may skip TLS.
    case insecureEndpoint(host: String)
}

/// Reads an API key. `KeychainStore` is the app's; tests pass a dictionary.
public protocol SecretReading: Sendable {
    func get(_ account: String) throws -> String?
}

extension KeychainStore: SecretReading {}

/// A provider built from a route, with the consent check behind it. The engines take only this, so no request can
/// reach a cloud provider the user has not accepted.
public struct ConfiguredModel: Sendable {
    public let route: ModelRoute
    let provider: any ModelProvider

    /// Any provider for `route`. A cloud route, or a provider that is not local, needs consent covering the route's
    /// host. Tests pass fake providers here.
    public init(route: ModelRoute, provider: any ModelProvider, consent: CloudConsent?) throws {
        if !(route.isLocal && provider.capabilities.isLocal) {
            let host = route.host ?? provider.displayName
            if let endpoint = route.endpoint {
                guard Endpoint.isAllowed(endpoint) else { throw ModelRouteError.insecureEndpoint(host: host) }
                guard let consent, consent.covers(endpoint) else { throw ModelRouteError.consentRequired(host: host) }
            } else {
                guard let consent, consent.host == host.lowercased() else { throw ModelRouteError.consentRequired(host: host) }
            }
        }
        self.route = route
        self.provider = provider
    }

    /// A chain whose members were each built through `build` with their own consent (ModelChain.build). The route is
    /// the primary's, which is hosted, so the chain is never local.
    init(chain route: ModelRoute, provider: FailoverProvider) {
        self.route = route
        self.provider = provider
    }

    /// Both the route and the provider behind it stay on this Mac.
    public var isLocal: Bool { route.isLocal && provider.capabilities.isLocal }

    /// The real provider for `route`. Throws before anything is built when consent is missing, does not cover the
    /// route's exact origin, or the endpoint is plain http off this Mac. The key is read from `secrets` on each
    /// request, so a key changed in Settings applies at once. Requests use a pinned ephemeral session
    /// (`ModelSessions`): no cookies or cache, and no redirect to another origin.
    public static func build(_ route: ModelRoute, consent: CloudConsent?, secrets: any SecretReading = KeychainStore.counterphase,
                             session: URLSession? = nil) throws -> ConfiguredModel {
        if let endpoint = route.endpoint, !Endpoint.isAllowed(endpoint) {
            throw ModelRouteError.insecureEndpoint(host: route.host ?? endpoint.absoluteString)
        }
        if !route.isLocal {
            let host = route.host ?? route.providerName
            guard let endpoint = route.endpoint, let consent, consent.covers(endpoint) else { throw ModelRouteError.consentRequired(host: host) }
        }
        let session = session ?? route.endpoint.map(ModelSessions.session(for:)) ?? ModelSessions.make(origin: nil)
        let account = route.keychainAccount, required = route.needsAPIKey
        let apiKey: @Sendable () throws -> String? = {
            let key = try secrets.get(account)
            if required, key?.isEmpty ?? true { throw ModelError.missingAPIKey }
            return key
        }
        let provider: any ModelProvider
        switch route.kind {
        case .appleOnDevice, .builtIn:
            provider = try OnDeviceModels.provider(for: route.kind)
        case .anthropic:
            guard let endpoint = route.endpoint else { throw ModelRouteError.missingEndpoint }
            let config = AnthropicProvider.Configuration(baseURL: endpoint, models: [.fast: route.model, .smart: route.model],
                                                         effort: [.fast: "low", .smart: "low"])
            provider = AnthropicProvider(configuration: config, session: session, apiKey: apiKey)
        case .openAICompatible, .openAI, .google, .openRouter, .xai:
            guard let endpoint = route.endpoint else { throw ModelRouteError.missingEndpoint }
            // OpenAI's current models take `max_completion_tokens`; local servers, Google's compatibility layer,
            // OpenRouter and xAI take `max_tokens`.
            let config = OpenAICompatibleProvider.Configuration(
                baseURL: endpoint, models: [.fast: route.model, .smart: route.model], isLocal: route.isLocal,
                tokenLimitParameter: route.kind == .openAI ? "max_completion_tokens" : "max_tokens",
                reasoningEffort: route.kind == .openAI ? [.fast: "low", .smart: "low"] : [:])
            provider = OpenAICompatibleProvider(displayName: route.isLocal ? "Local model" : route.providerName,
                                                configuration: config, session: session, apiKey: apiKey)
        }
        return try ConfiguredModel(route: route, provider: provider, consent: consent)
    }
}

/// The saved choice for "Summaries and drafts": the route and, for a cloud route, the consent the user gave. Stored
/// in the `setting` table; no key or mail text is ever part of it.
public struct ModelRouteSetting: Sendable, Hashable, Codable {
    public static let key = "models.summaries"
    public var route: ModelRoute
    public var consent: CloudConsent?

    public init(route: ModelRoute, consent: CloudConsent? = nil) {
        self.route = route
        self.consent = consent
    }

    public static func load(from store: CounterphaseStore) throws -> ModelRouteSetting? { try store.setting(key, as: Self.self) }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    public func build(secrets: any SecretReading = KeychainStore.counterphase) throws -> ConfiguredModel {
        try ConfiguredModel.build(route, consent: consent, secrets: secrets)
    }
}

/// Builds the provider behind an on-device route from what this Mac has now. Tests pass the pieces.
public enum OnDeviceModels {
    public static func provider(for kind: ModelRoute.Kind,
                                apple: () -> (any ModelProvider)? = { AppleFoundationProvider.systemModel() },
                                builtIn: () -> (any ModelProvider)? = { BuiltInModel.installedProvider() },
                                health: OnDeviceHealth = .shared) throws -> any ModelProvider {
        let local = builtIn()
        switch kind {
        case .appleOnDevice:
            let a = apple()
            if a == nil && local == nil { throw ModelRouteError.unavailable("Preparing on-device model…") }
            return OnDeviceProvider(apple: a, builtIn: local, health: health)
        case .builtIn:
            guard let local else { throw ModelRouteError.unavailable("Preparing on-device model…") }
            return local
        default:
            throw ModelRouteError.unavailable("Not an on-device route.")
        }
    }
}
