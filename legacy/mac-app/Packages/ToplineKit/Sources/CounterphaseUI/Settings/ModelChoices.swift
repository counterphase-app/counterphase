// The two model questions as editable drafts, shared by onboarding and Settings → Models. A draft becomes a saved
// setting only when it is complete; every route that sends items off the Mac needs its "Items are sent to <provider>."
// box ticked, and the consent is created from exactly that sentence. Keys go to the Keychain, never the store.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

/// Writes and removes secrets. `KeychainStore` is the app's; tests pass a dictionary.
public protocol SecretWriting: SecretReading {
    func set(_ value: String, for account: String) throws
    func delete(_ account: String) throws
}

extension KeychainStore: SecretWriting {}

public enum ModelChoiceError: Error, Equatable, Sendable {
    /// A cloud route without the ticked statement.
    case consentRequired(String)
    case incomplete(String)
}

// MARK: - Classifier

public struct ClassifierDraft: Sendable, Hashable {
    public enum Place: String, Sendable, Hashable { case onThisMac, withAPIKey }

    public var place: Place = .onThisMac
    /// On this Mac: GLiNER (recommended) or rules only.
    public var local: ClassifierSetting.Choice = .gliner
    public var hosted: ClassifierSetting.Choice = .openAIDecisions
    public var apiKey = ""
    /// A key for `hosted` is already in the Keychain (Settings shows "saved"; the field may stay empty).
    public var keySaved = false
    public var consentTicked = false
    public var shadow: ClassifierSetting.Choice?
    /// Consent already given for the shadow's host (kept when the shadow does not change).
    public var shadowConsentTicked = false

    public init() {}

    public init(_ setting: ClassifierSetting, keySaved: (ClassifierSetting.Choice) -> Bool = { _ in false }) {
        if setting.primary.isLocal {
            place = .onThisMac; local = setting.primary
        } else {
            place = .withAPIKey; hosted = setting.primary
            consentTicked = setting.consent(for: setting.primary) != nil
        }
        self.keySaved = keySaved(hosted)
        shadow = setting.shadow
        shadowConsentTicked = setting.shadow.map { setting.consent(for: $0) != nil } ?? false
    }

    public var primary: ClassifierSetting.Choice { place == .onThisMac ? local : hosted }

    /// The sentence the box shows for the hosted choice.
    public var statement: String? { primary.hosted.map { CloudConsent.statement(for: $0.displayName) } }
    public var shadowStatement: String? { shadow?.hosted.map { CloudConsent.statement(for: $0.displayName) } }

    /// What is still missing, in words, or nil when the draft can be saved.
    public var missing: String? {
        if primary.hosted != nil {
            if apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !keySaved { return "Paste the API key." }
            if !consentTicked { return "Tick the box to accept that items are sent to \(primary.hosted!.displayName)." }
        }
        if let s = shadow, s != primary, s.hosted != nil, !shadowConsentTicked {
            return "Tick the box to accept that items are sent to \(s.hosted!.displayName) for the comparison."
        }
        return nil
    }

    public var canSave: Bool { missing == nil }

    /// The setting this draft saves, with a consent for every hosted choice in use. Throws when one is not accepted.
    public func setting(at date: Date = Date()) throws -> ClassifierSetting {
        if let m = missing { throw m.hasPrefix("Tick") ? ModelChoiceError.consentRequired(m) : ModelChoiceError.incomplete(m) }
        var consents: [CloudConsent] = []
        for (choice, ticked) in [(primary, consentTicked), (shadow, shadowConsentTicked)] {
            guard let choice, let provider = choice.hosted else { continue }
            guard ticked, let c = CloudConsent(provider: provider.displayName, endpoint: provider.endpoint,
                                               acceptedStatement: CloudConsent.statement(for: provider.displayName), at: date)
            else { throw ModelChoiceError.consentRequired(provider.displayName) }
            if !consents.contains(where: { $0.sameOrigin(as: c) }) { consents.append(c) }
        }
        let shadow = self.shadow == primary ? nil : self.shadow
        return ClassifierSetting(primary: primary, shadow: shadow, consents: consents)
    }

    /// Saves the setting and, when one was typed, the hosted key.
    public func save(to store: CounterphaseStore, secrets: any SecretWriting, at date: Date = Date()) throws {
        let setting = try setting(at: date)
        let key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if !key.isEmpty, let account = primary.keychainAccount { try secrets.set(key, for: account) }
        try setting.save(to: store)
    }
}

// MARK: - Summaries and drafts

public struct SummaryDraft: Sendable, Hashable {
    public enum Place: String, Sendable, Hashable { case onThisMac, withAPIKey, notNow }
    public enum Local: Sendable, Hashable {
        /// An OpenAI-compatible server at this address (found or typed).
        case server
        /// Apple Intelligence, with the built-in model whenever Apple's is not ready (the `.appleOnDevice` route).
        case apple
        /// Counterphase's own model, downloaded in the app.
        case builtIn
    }

    public static let providers: [ModelRoute.Kind] = [.anthropic, .openAI, .google, .openRouter, .xai]

    /// A sensible first model per provider; the field stays editable.
    public static func defaultModel(_ kind: ModelRoute.Kind) -> String {
        switch kind {
        case .anthropic: "claude-haiku-5-5"
        case .openAI: "gpt-6-luna"
        case .google: "gemini-3.5-flash-lite"
        case .openRouter: "anthropic/claude-haiku-5-5"
        case .xai: "grok-4.3"
        default: ""
        }
    }

    /// Suggested models for each hosted provider, shown as one-click chips under the Model box (which stays editable).
    public static func suggestedModels(_ kind: ModelRoute.Kind) -> [String] {
        switch kind {
        case .anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]
        case .openAI: ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]
        case .google: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"]
        case .openRouter: ["anthropic/claude-haiku-5-5", "google/gemini-3.5-flash-lite", "openai/gpt-6-luna"]
        case .xai: ["grok-4.3", "grok-4.7"]
        default: []
        }
    }

    public var place: Place = .onThisMac
    public var local: Local = .server
    /// Changing the server's origin (scheme, host or port) clears the tick: a consent never carries to another origin.
    public var serverURL = "http://127.0.0.1:8080/v1" {
        didSet {
            let o = { (s: String) in URL(string: s.trimmingCharacters(in: .whitespaces)).flatMap(Origin.init) }
            if o(oldValue) != o(serverURL) { consentTicked = false }
        }
    }
    public var serverModel = ""
    public var provider: ModelRoute.Kind = .anthropic
    public var providerModel = SummaryDraft.defaultModel(.anthropic)
    public var apiKey = ""
    public var keySaved = false
    public var consentTicked = false

    public init() {}

    public init(_ saved: ModelRouteSetting?, keySaved: (ModelRoute) -> Bool = { _ in false }) {
        guard let saved else { place = .notNow; return }
        let r = saved.route
        switch r.kind {
        case .appleOnDevice:
            place = .onThisMac; local = .apple
        case .builtIn:
            place = .onThisMac; local = .builtIn
        case .openAICompatible:
            place = .onThisMac; local = .server
            serverURL = r.endpoint?.absoluteString ?? serverURL
            serverModel = r.model
        default:
            place = .withAPIKey; provider = r.kind; providerModel = r.model
        }
        consentTicked = saved.consent != nil
        self.keySaved = keySaved(r)
    }

    /// Picks a found server and one of its models.
    public mutating func use(_ server: DetectedServer, model: String? = nil) {
        place = .onThisMac
        local = .server
        serverURL = server.endpoint.absoluteString
        serverModel = model ?? server.models.first ?? serverModel
    }

    public mutating func choose(provider kind: ModelRoute.Kind) {
        guard kind != provider else { return }
        provider = kind
        providerModel = Self.defaultModel(kind)
        consentTicked = false
        keySaved = false
    }

    /// The route, or nil for "Not now" or an unreadable address.
    public var route: ModelRoute? {
        switch place {
        case .notNow: return nil
        case .onThisMac:
            if local == .apple { return .appleOnDevice }
            if local == .builtIn { return .builtIn }
            guard let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil, url.host() != nil else { return nil }
            return .local(url, model: serverModel.trimmingCharacters(in: .whitespaces))
        case .withAPIKey:
            return ModelRoute(kind: provider, model: providerModel.trimmingCharacters(in: .whitespaces))
        }
    }

    /// Shown beside the box. A typed server that is not on this Mac counts as a cloud route and gets one too.
    public var statement: String? { route?.consentStatement }

    public var missing: String? {
        if place == .notNow { return nil }
        guard let route else { return "Type the server's address, for example http://127.0.0.1:8080/v1." }
        if !route.isOnDevice && route.model.isEmpty { return "Name the model." }
        if let e = route.endpoint, let o = Origin(e), o.scheme != "https", !o.isLoopback {
            return "Use https:// for a server that is not on this Mac; plain http is only for 127.0.0.1 or localhost."
        }
        if place == .withAPIKey && apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !keySaved { return "Paste the API key." }
        if route.consentStatement != nil && !consentTicked { return "Tick the box to accept that items are sent to \(route.providerName)." }
        return nil
    }

    public var canSave: Bool { missing == nil }

    /// The saved choice: nil for "Not now"; a cloud route always carries its consent.
    public func setting(at date: Date = Date()) throws -> ModelRouteSetting? {
        if let m = missing { throw m.hasPrefix("Tick") ? ModelChoiceError.consentRequired(m) : ModelChoiceError.incomplete(m) }
        guard let route else { return nil }
        var consent: CloudConsent?
        if let statement = route.consentStatement {
            guard consentTicked, let endpoint = route.endpoint,
                  let c = CloudConsent(provider: route.providerName, endpoint: endpoint, acceptedStatement: statement, at: date)
            else { throw ModelChoiceError.consentRequired(route.providerName) }
            consent = c
        }
        return ModelRouteSetting(route: route, consent: consent)
    }

    public func save(to store: CounterphaseStore, secrets: any SecretWriting, at date: Date = Date()) throws {
        let saved = try setting(at: date)
        if let saved {
            let key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if place == .withAPIKey, !key.isEmpty { try secrets.set(key, for: saved.route.keychainAccount) }
            try saved.save(to: store)
        } else {
            try store.setSetting(ModelRouteSetting.key, nil)
        }
    }
}

// MARK: - Backups for the assistant model

/// Settings → Models → Backups (docs/proposals/2026-12-07-backup-models.md): a second hosted model and a model on this
/// Mac, used only while the assistant model is a cloud route. The backup keeps its own key (the `backup` Keychain slot),
/// so the same provider as the assistant model can be the backup with a second key.
public struct FallbackDraft: Sendable, Hashable {
    /// The backup's provider; nil is None. One of `SummaryDraft.providers`.
    public var provider: ModelRoute.Kind?
    public var model = ""
    public var apiKey = ""
    /// A key for the backup is already in the Keychain (Settings shows "saved"; the field may stay empty).
    public var keySaved = false
    public var consentTicked = false
    public var local: LocalFallback?

    public init() {}

    public init(_ saved: ModelFallbackSetting?, keySaved: (ModelRoute) -> Bool = { _ in false }) {
        local = saved?.local
        guard let saved, let backup = saved.backup else { return }
        provider = backup.kind
        model = backup.model
        consentTicked = saved.backupConsent != nil
        self.keySaved = keySaved(backup.withKeySlot(ModelFallbackSetting.backupKeySlot))
    }

    /// A new provider starts with its first model, an unticked box and no saved key.
    public mutating func choose(provider kind: ModelRoute.Kind?) {
        guard kind != provider else { return }
        provider = kind
        model = kind.map(SummaryDraft.defaultModel) ?? ""
        consentTicked = false
        keySaved = false
    }

    /// The backup route, reading its key from the backup slot; nil for None.
    public var backupRoute: ModelRoute? {
        provider.map { ModelRoute(kind: $0, model: model.trimmingCharacters(in: .whitespaces), keySlot: ModelFallbackSetting.backupKeySlot) }
    }

    /// The sentence beside the backup's box.
    public var statement: String? { backupRoute?.consentStatement }

    public var missing: String? {
        guard let route = backupRoute else { return nil }
        if route.model.isEmpty { return "Name the backup model." }
        if apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !keySaved { return "Paste the backup's API key." }
        if route.consentStatement != nil && !consentTicked { return "Tick the box to accept that items are sent to \(route.providerName)." }
        return nil
    }

    public var canSave: Bool { missing == nil }

    /// The saved backups; a hosted backup always carries its consent, created from exactly the statement shown.
    public func setting(at date: Date = Date()) throws -> ModelFallbackSetting {
        if let m = missing { throw m.hasPrefix("Tick") ? ModelChoiceError.consentRequired(m) : ModelChoiceError.incomplete(m) }
        var consent: CloudConsent?
        if let route = backupRoute {
            guard consentTicked, let statement = route.consentStatement, let endpoint = route.endpoint,
                  let c = CloudConsent(provider: route.providerName, endpoint: endpoint, acceptedStatement: statement, at: date)
            else { throw ModelChoiceError.consentRequired(route.providerName) }
            consent = c
        }
        return ModelFallbackSetting(backup: backupRoute, backupConsent: consent, local: local)
    }

    /// The draft as it would be saved, complete or not, for telling whether it changed.
    var unchecked: ModelFallbackSetting {
        let route = backupRoute
        let consent = route.flatMap { r -> CloudConsent? in
            guard consentTicked, let statement = r.consentStatement, let endpoint = r.endpoint else { return nil }
            return CloudConsent(provider: r.providerName, endpoint: endpoint, acceptedStatement: statement, at: Date(timeIntervalSince1970: 0))
        }
        return ModelFallbackSetting(backup: route, backupConsent: consent, local: local)
    }

    /// Saves the backups and, when one was typed, the backup's key under its own Keychain account.
    public func save(to store: CounterphaseStore, secrets: any SecretWriting, at date: Date = Date()) throws {
        let saved = try setting(at: date)
        let key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if let route = saved.backup, !key.isEmpty { try secrets.set(key, for: route.keychainAccount) }
        try saved.save(to: store)
    }
}
