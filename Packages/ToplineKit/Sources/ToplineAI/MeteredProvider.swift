import Foundation
import Synchronization
import ToplineCore

/// Shared by every metered provider: where records go, the prices in force (bundled table plus the
/// user's overrides) and whether the monthly budget has paused AI.
public final class UsageMeter: Sendable {
    public static let pausedMessage = "AI is paused because this month's budget is reached. Change it in Settings → AI & Usage."

    private struct State {
        var pricing: ModelPricing
        var paused = false
    }

    let recorder: any UsageRecording
    let now: @Sendable () -> Date
    private let state: Mutex<State>

    public init(recorder: any UsageRecording, pricing: ModelPricing = .bundled, now: @escaping @Sendable () -> Date = { .now }) {
        self.recorder = recorder
        self.now = now
        state = Mutex(State(pricing: pricing))
    }

    public var pricing: ModelPricing { state.withLock { $0.pricing } }
    public var isPaused: Bool { state.withLock { $0.paused } }

    public func update(pricing: ModelPricing) { state.withLock { $0.pricing = pricing } }
    public func setPaused(_ paused: Bool) { state.withLock { $0.paused = paused } }

    func record(feature: UsageFeature, provider: String, model: String, usage: TokenUsage, isLocal: Bool,
                succeeded: Bool, purpose: AIPurpose?, instructionsApplied: Bool = false) async {
        let cost = pricing.cost(usage, model: model, isLocal: isLocal)
        await recorder.record(UsageRecord(date: now(), feature: feature, provider: provider, model: model,
                                          usage: usage, cost: cost, succeeded: succeeded, purpose: purpose,
                                          instructionsApplied: instructionsApplied))
    }
}

/// A provider that carries its routing purpose's privacy gate (R1). Engines and the chat toolbox
/// read it with `PrivacyGate.of(_:)` before they build model input.
public protocol PrivacyScoped: ModelProvider {
    var privacy: PrivacyGate { get }
}

extension PrivacyGate {
    /// The gate travelling with `provider`. A provider built outside the app's routing (evals and
    /// tests) has none: on this Mac it is local, otherwise unrestricted. The app builds every provider
    /// through `SettingsStore`, which always scopes it.
    public static func of(_ provider: any ModelProvider) -> PrivacyGate {
        if let scoped = provider as? any PrivacyScoped { return scoped.privacy }
        return provider.capabilities.isLocal ? .local(nil) : .unrestricted
    }
}

/// Wraps the configured provider for one feature and writes a ledger row for every model call: the
/// tokens the provider reported (cache counts included), the estimated cost and success or error.
/// Prompt and response text never reach the ledger. Being the provider every engine receives, it
/// covers every model call without changes to the engines. It also
/// carries the purpose's privacy gate (R1). Without a meter it records nothing.
public struct MeteredProvider: ModelProvider, PrivacyScoped {
    let base: any ModelProvider
    public let feature: UsageFeature
    /// The configured provider (`RuntimeSettings.Provider` raw value), for the ledger.
    public let providerName: String
    /// The configured model per tier, recorded when a failed call names no model.
    let models: [ModelTier: String]
    let meter: UsageMeter?
    public let privacy: PrivacyGate

    public init(_ base: any ModelProvider, feature: UsageFeature, providerName: String, models: [ModelTier: String],
                meter: UsageMeter?, privacy: PrivacyGate? = nil) {
        self.base = (base as? MeteredProvider)?.base ?? base
        self.feature = feature
        self.providerName = providerName
        self.models = models
        self.meter = meter
        self.privacy = privacy ?? PrivacyGate.of(base)
    }

    /// The same provider and gate, recorded under another feature.
    public func metered(as feature: UsageFeature) -> MeteredProvider {
        MeteredProvider(base, feature: feature, providerName: providerName, models: models, meter: meter, privacy: privacy)
    }

    private var isPaused: Bool { meter?.isPaused ?? false }

    public var id: ProviderID { base.id }
    public var displayName: String { base.displayName }
    public var capabilities: ProviderCapabilities { base.capabilities }

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        guard !isPaused else { throw ModelError.unsupported(UsageMeter.pausedMessage) }
        do {
            let response = try await base.complete(request)
            await record(response.usage, model: response.model, tier: request.tier, explicit: request.model, succeeded: true,
                         instructed: UserInstructions.isApplied(in: request.system))
            return response
        } catch {
            if !(error is CancellationError) {
                await record(TokenUsage(), model: "", tier: request.tier, explicit: request.model, succeeded: false,
                             instructed: UserInstructions.isApplied(in: request.system))
            }
            throw error
        }
    }

    public func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        guard !isPaused else { return Self.paused() }
        return relay(base.stream(request), tier: request.tier, explicit: request.model,
                     instructed: UserInstructions.isApplied(in: request.system)) { event in
            if case .completed(let response) = event { return (response.usage, response.model) }
            return nil
        }
    }

    public func embed(_ texts: [String]) async throws -> [[Float]] {
        guard !isPaused else { throw ModelError.unsupported(UsageMeter.pausedMessage) }
        return try await base.embed(texts)
    }

    // MARK: Helpers

    func record(_ usage: TokenUsage, model: String, tier: ModelTier, explicit: String?, succeeded: Bool,
                instructed: Bool) async {
        guard let meter else { return }
        let name = model.isEmpty ? (explicit ?? models[tier] ?? "") : model
        await meter.record(feature: feature, provider: providerName, model: name, usage: usage,
                           isLocal: capabilities.isLocal, succeeded: succeeded, purpose: privacy.purpose,
                           instructionsApplied: instructed)
    }

    static func paused<Event: Sendable>() -> AsyncThrowingStream<Event, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported(UsageMeter.pausedMessage)) }
    }

    /// Passes every event through; records the completed one, or a failure when the stream throws.
    /// Cancellation (Stop) records nothing: the provider reported no usage.
    func relay<Event: Sendable>(_ upstream: AsyncThrowingStream<Event, any Error>, tier: ModelTier, explicit: String?,
                                instructed: Bool, completed: @escaping @Sendable (Event) -> (TokenUsage, String)?)
        -> AsyncThrowingStream<Event, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await event in upstream {
                        continuation.yield(event)
                        if let (usage, model) = completed(event) {
                            await record(usage, model: model, tier: tier, explicit: explicit, succeeded: true,
                                         instructed: instructed)
                        }
                    }
                    continuation.finish()
                } catch {
                    if !(error is CancellationError), !Task.isCancelled {
                        await record(TokenUsage(), model: "", tier: tier, explicit: explicit, succeeded: false,
                                     instructed: instructed)
                    }
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
