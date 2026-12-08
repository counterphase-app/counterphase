// The assistant model with its backups (docs/proposals/2026-12-07-backup-models.md). `ModelChain` builds the members:
// the primary hosted route, the backup (only with a consent covering its exact origin) and the model on this Mac (only
// when one is picked and ready). `FailoverProvider` tries them in order, skips members cooling down after a failure,
// and moves on only for the failure classes that call for it (ModelFailure). Every engine already takes a
// `ConfiguredModel`, so none of them changes.

import CounterphaseStore
import Foundation
import ToplineCore
import ToplineSecrets

/// Where the chain says which member answered, for the usage ledger. Task-local, so concurrent calls never mix.
public final class AnsweringRoute: @unchecked Sendable {
    @TaskLocal public static var current: AnsweringRoute?

    private let lock = NSLock()
    private var stored: ModelRoute?

    public init() {}

    public var route: ModelRoute? { lock.withLock { stored } }

    func set(_ route: ModelRoute) { lock.withLock { stored = route } }

    /// Runs `work` and returns the route that answered, if a chain said so.
    static func capture<T>(_ work: () async throws -> T) async rethrows -> (T, ModelRoute?) {
        let probe = AnsweringRoute()
        let value = try await $current.withValue(probe) { try await work() }
        return (value, probe.route)
    }
}

public struct FailoverProvider: ModelProvider {
    public struct Member: Sendable {
        public let role: ModelChainRole
        public let model: ConfiguredModel

        public init(role: ModelChainRole, model: ConfiguredModel) {
            self.role = role
            self.model = model
        }

        var key: ModelHealth.MemberKey { ModelHealth.MemberKey(role: role, route: model.route) }
        /// "OpenAI", "Apple Intelligence".
        var name: String { model.route.onDeviceTitle ?? model.route.providerName }
    }

    /// Primary first.
    public let members: [Member]
    let health: ModelHealth

    public init(members: [Member], health: ModelHealth) {
        precondition(!members.isEmpty, "A chain needs its primary")
        self.members = members
        self.health = health
    }

    var primary: Member { members[0] }

    public var id: ProviderID { primary.model.provider.id }
    public var displayName: String { primary.model.provider.displayName }
    public var capabilities: ProviderCapabilities {
        let p = primary.model.provider.capabilities
        return ProviderCapabilities(streaming: p.streaming, embeddings: p.embeddings, structuredOutput: p.structuredOutput,
                                    isLocal: members.allSatisfy { $0.model.isLocal })
    }

    // MARK: Requests

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        var primaryError: (any Error)?
        var lastError: (any Error)?
        for member in members {
            guard health.isAvailable(member.key), let req = Self.request(request, for: member, primary: primary) else { continue }
            do {
                let response = try await member.model.provider.complete(req)
                answered(by: member)
                return response
            } catch {
                let kind = ModelFailure.classify(error)
                if kind == .cancelled || Task.isCancelled { throw error }
                health.recordFailure(member.key, kind: kind, retryAfter: Self.retryAfter(error), error: error)
                if member.role == .primary { primaryError = error }
                lastError = error
                if !kind.failsOver { throw error }
            }
        }
        throw exhausted(primaryError: primaryError, lastError: lastError)
    }

    /// Fails over only before the first event: once text has been shown, a failure ends the answer as it always did.
    public func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                var primaryError: (any Error)?
                var lastError: (any Error)?
                for member in members {
                    guard health.isAvailable(member.key), let req = Self.request(request, for: member, primary: primary) else { continue }
                    var started = false
                    do {
                        let provider = member.model.provider
                        if provider.capabilities.streaming {
                            for try await event in provider.stream(req) {
                                if !started { started = true; AnsweringRoute.current?.set(member.model.route) }
                                continuation.yield(event)
                            }
                        } else {
                            let response = try await provider.complete(req)
                            started = true
                            AnsweringRoute.current?.set(member.model.route)
                            if !response.text.isEmpty { continuation.yield(.textDelta(response.text)) }
                            continuation.yield(.completed(response))
                        }
                        answered(by: member)
                        continuation.finish()
                        return
                    } catch {
                        let kind = ModelFailure.classify(error)
                        if kind == .cancelled || Task.isCancelled { continuation.finish(throwing: error); return }
                        health.recordFailure(member.key, kind: kind, retryAfter: Self.retryAfter(error), error: error)
                        if started || !kind.failsOver { continuation.finish(throwing: error); return }
                        if member.role == .primary { primaryError = error }
                        lastError = error
                    }
                }
                continuation.finish(throwing: exhausted(primaryError: primaryError, lastError: lastError))
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func embed(_ texts: [String]) async throws -> [[Float]] {
        var primaryError: (any Error)?
        var lastError: (any Error)?
        for member in members where member.model.provider.capabilities.embeddings {
            guard health.isAvailable(member.key) else { continue }
            do {
                let vectors = try await member.model.provider.embed(texts)
                answered(by: member)
                return vectors
            } catch {
                let kind = ModelFailure.classify(error)
                if kind == .cancelled || Task.isCancelled { throw error }
                health.recordFailure(member.key, kind: kind, retryAfter: Self.retryAfter(error), error: error)
                if member.role == .primary { primaryError = error }
                lastError = error
                if !kind.failsOver { throw error }
            }
        }
        if primaryError == nil, lastError == nil, !members.contains(where: { $0.model.provider.capabilities.embeddings }) {
            throw ModelError.unsupported("No embeddings on this model")
        }
        throw exhausted(primaryError: primaryError, lastError: lastError)
    }

    // MARK: Helpers

    private func answered(by member: Member) {
        AnsweringRoute.current?.set(member.model.route)
        health.recordSuccess(member.key, name: member.name)
    }

    /// Nothing answered: the primary's error when it was tried, else the one it failed with last (it was cooling
    /// down), else the last error seen. The existing reader lines and Needs a hand cards then name the real cause.
    private func exhausted(primaryError: (any Error)?, lastError: (any Error)?) -> any Error {
        health.recordAllFailed(primaryName: primary.name)
        if let primaryError { return primaryError }
        if let remembered = health.lastError(primary.key) { return remembered }
        if let lastError { return lastError }
        let wait = health.coolingUntil(primary.key).map { $0.timeIntervalSince(health.now()) }
        return ModelError.rateLimited(retryAfter: wait)
    }

    static func retryAfter(_ error: any Error) -> TimeInterval? {
        if case ModelError.rateLimited(let seconds) = error { return seconds }
        return nil
    }

    /// Characters a model on this Mac takes before the chain leaves the task to the engine's own floor: about three
    /// windows (Apple: a 4,096-token window; built-in: 24,000 characters a request). The providers cut anything
    /// shorter to fit themselves.
    static func localLimit(_ kind: ModelRoute.Kind) -> Int {
        switch kind {
        case .appleOnDevice: 24_000
        case .builtIn: 72_000
        default: .max
        }
    }

    /// The request as `member` takes it, or nil when the member should not be asked (too long for this Mac).
    static func request(_ request: ModelRequest, for member: Member, primary: Member) -> ModelRequest? {
        guard member.role != .primary else { return request }
        var r = request
        let route = member.model.route
        r.model = route.model
        if route.isOnDevice, UsageEstimate.characters(in: request) > localLimit(route.kind) { return nil }
        if route.kind == .anthropic, primary.model.route.kind != .anthropic, case .jsonSchema(let data) = request.format {
            r.format = .jsonSchema(stripMaxItems(data))
        }
        return r
    }

    /// The schema without `maxItems`, which Anthropic's structured output refuses.
    static func stripMaxItems(_ data: Data) -> Data {
        func walk(_ v: Any) -> Any {
            if let d = v as? [String: Any] {
                var out: [String: Any] = [:]
                for (k, x) in d where k != "maxItems" { out[k] = walk(x) }
                return out
            }
            if let a = v as? [Any] { return a.map(walk) }
            return v
        }
        guard let object = try? JSONSerialization.jsonObject(with: data),
              let stripped = try? JSONSerialization.data(withJSONObject: walk(object), options: [.sortedKeys]) else { return data }
        return stripped
    }
}

/// Builds the assistant model with its backups.
public enum ModelChain {
    /// Makes one member: the real `ConfiguredModel.build` in the app; tests pass fake providers.
    public typealias Factory = @Sendable (ModelRoute, CloudConsent?) throws -> ConfiguredModel

    /// The primary alone when there is nothing to fall back to, or when it is not hosted (a model on this Mac never
    /// gains a hosted backup). Throws only when the primary itself cannot be built, as before. A backup without a
    /// consent covering its exact origin, or one that cannot be built, is left out; so is a local model that is not
    /// ready.
    public static func build(_ primary: ModelRouteSetting, fallback: ModelFallbackSetting?, health: ModelHealth = .shared,
                             factory: Factory) throws -> ConfiguredModel {
        let first = try factory(primary.route, primary.consent)
        guard let fallback, !fallback.isEmpty, !first.route.isLocal, !first.isLocal else { return first }
        var members = [FailoverProvider.Member(role: .primary, model: first)]
        if let backup = fallback.consentedBackup, backup != primary.route,
           let built = try? factory(backup, fallback.backupConsent), !built.isLocal {
            members.append(.init(role: .backup, model: built))
        }
        if let local = fallback.local, let built = try? factory(local.route, nil), built.isLocal {
            members.append(.init(role: .local, model: built))
        }
        guard members.count > 1 else { return first }
        return ConfiguredModel(chain: first.route, provider: FailoverProvider(members: members, health: health))
    }

    public static func build(_ primary: ModelRouteSetting, fallback: ModelFallbackSetting?, health: ModelHealth = .shared,
                             secrets: any SecretReading = KeychainStore.counterphase) throws -> ConfiguredModel {
        try build(primary, fallback: fallback, health: health) { route, consent in
            try ConfiguredModel.build(route, consent: consent, secrets: secrets)
        }
    }

    /// The app's assistant model from the saved settings; nil when none is chosen.
    public static func live(_ store: CounterphaseStore) throws -> ConfiguredModel? {
        guard let primary = try ModelRouteSetting.load(from: store) else { return nil }
        return try build(primary, fallback: ModelFallbackSetting.load(from: store))
    }
}

extension ConfiguredModel {
    /// The members behind this model, primary first; one for a model without backups.
    public var chainMembers: [FailoverProvider.Member] {
        (provider as? FailoverProvider)?.members ?? [FailoverProvider.Member(role: .primary, model: self)]
    }
}
