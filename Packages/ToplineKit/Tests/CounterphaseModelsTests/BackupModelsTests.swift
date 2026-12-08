// Backup models (docs/proposals/2026-12-07-backup-models.md): failure classes, retry hints, failover order, cooldowns on
// a controlled clock (nothing sleeps), consent gating, the local fallback and usage attribution. Fake providers only;
// no test reaches the network.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Synchronization
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseModels

// MARK: Fakes

private final class FailoverClock: Sendable {
    private let date = Mutex(Date(timeIntervalSince1970: 1_796_000_000))
    var now: Date { date.withLock { $0 } }
    func advance(_ seconds: TimeInterval) { date.withLock { $0 = $0.addingTimeInterval(seconds) } }
}

/// A provider whose every answer is scripted; counts its calls and keeps the requests it saw.
private final class ScriptedProvider: ModelProvider, Sendable {
    enum Step: Sendable {
        case answer(String, TokenUsage = TokenUsage(inputTokens: 10, outputTokens: 5))
        case fail(any Error)
        /// Streams one delta and then fails.
        case failAfterFirstToken(any Error)
    }

    let id: ProviderID = "scripted"
    let displayName: String
    let capabilities: ProviderCapabilities
    private let steps: Mutex<[Step]>
    private let fallback: Step
    private let seen = Mutex<[ModelRequest]>([])

    init(_ name: String, local: Bool = false, streaming: Bool = false, embeddings: Bool = false, steps: [Step] = [],
         otherwise: Step = .answer("ok")) {
        displayName = name
        capabilities = ProviderCapabilities(streaming: streaming, embeddings: embeddings, structuredOutput: true, isLocal: local)
        self.steps = Mutex(steps)
        fallback = otherwise
    }

    var calls: Int { seen.withLock { $0.count } }
    var requests: [ModelRequest] { seen.withLock { $0 } }

    private func next(_ request: ModelRequest) -> Step {
        seen.withLock { $0.append(request) }
        return steps.withLock { $0.isEmpty ? fallback : $0.removeFirst() }
    }

    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        switch next(request) {
        case .answer(let text, let usage): return ModelResponse(text: text, stopReason: .endTurn, usage: usage, model: request.model ?? displayName)
        case .fail(let e), .failAfterFirstToken(let e): throw e
        }
    }

    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        let step = next(request)
        return AsyncThrowingStream { c in
            switch step {
            case .answer(let text, let usage):
                c.yield(.textDelta(text))
                c.yield(.completed(ModelResponse(text: text, stopReason: .endTurn, usage: usage, model: request.model ?? "")))
                c.finish()
            case .fail(let e): c.finish(throwing: e)
            case .failAfterFirstToken(let e):
                c.yield(.textDelta("partial"))
                c.finish(throwing: e)
            }
        }
    }

    func embed(_ texts: [String]) async throws -> [[Float]] {
        switch next(ModelRequest(tier: .fast, messages: [])) {
        case .answer: return texts.map { _ in [1, 0] }
        case .fail(let e), .failAfterFirstToken(let e): throw e
        }
    }
}

private let anthropicConsent = CloudConsent(provider: "Anthropic", host: "api.anthropic.com", acceptedStatement: "Items are sent to Anthropic.")!
private let openAIConsent = CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI.")!
private let googleConsent = CloudConsent(provider: "Google", endpoint: URL(string: "https://generativelanguage.googleapis.com/v1beta/openai")!,
                                         acceptedStatement: "Items are sent to Google.")!

private let primaryRoute = ModelRoute.anthropic(model: "claude-haiku-5-5")
private let backupRoute = ModelRoute.openAI(model: "gpt-6-luna").withKeySlot(ModelFallbackSetting.backupKeySlot)

private func request(_ text: String = "Summarise this.", format: ResponseFormat = .text) -> ModelRequest {
    ModelRequest(tier: .fast, model: primaryRoute.model, system: "Be brief.", messages: [ChatMessage(.user, text)], maxTokens: 400, format: format)
}

/// A chain of fakes: primary (Anthropic), backup (OpenAI) and, when given, Apple's on-device model.
private func chain(_ primary: ScriptedProvider, backup: ScriptedProvider?, local: ScriptedProvider? = nil,
                   health: ModelHealth) throws -> ConfiguredModel {
    var members = [FailoverProvider.Member(role: .primary, model: try ConfiguredModel(route: primaryRoute, provider: primary, consent: anthropicConsent))]
    if let backup { members.append(.init(role: .backup, model: try ConfiguredModel(route: backupRoute, provider: backup, consent: openAIConsent))) }
    if let local { members.append(.init(role: .local, model: try ConfiguredModel(route: .appleOnDevice, provider: local, consent: nil))) }
    return ConfiguredModel(chain: primaryRoute, provider: FailoverProvider(members: members, health: health))
}

private func health(_ clock: FailoverClock) -> ModelHealth { ModelHealth(now: { clock.now }, notify: false) }

private let rateLimited = ModelError.rateLimited(retryAfter: nil)
private let noCredit = ModelError.http(status: 400, message: "Your credit balance is too low to access the Anthropic API.")

// MARK: Classification

@Suite struct ModelFailureTests {
    @Test func everyRowOfTheTable() {
        let cases: [(any Error, ModelFailureKind)] = [
            (ModelError.rateLimited(retryAfter: 3), .rateLimited),
            (ModelError.http(status: 429, message: "You exceeded your current quota"), .outOfUsage),
            (ModelError.http(status: 402, message: "Payment required"), .outOfUsage),
            (noCredit, .outOfUsage),
            (ModelError.http(status: 403, message: "Billing hard limit reached"), .outOfUsage),
            (ModelError.http(status: 401, message: "invalid x-api-key"), .auth),
            (ModelError.http(status: 403, message: "Forbidden"), .auth),
            (ModelError.missingAPIKey, .auth),
            (ModelError.http(status: 500, message: "Internal"), .outage),
            (ModelError.http(status: 503, message: "Unavailable"), .outage),
            (ModelError.http(status: 529, message: "Overloaded"), .outage),
            (ModelError.http(status: 408, message: "Timeout"), .timeout),
            (URLError(.timedOut), .timeout),
            (OnDeviceError.timedOut, .timeout),
            (URLError(.notConnectedToInternet), .network),
            (URLError(.cannotFindHost), .network),
            (URLError(.networkConnectionLost), .network),
            (ModelError.transport("Not an HTTP response"), .network),
            (ModelRouteError.unavailable("Preparing on-device model…"), .unavailable),
            (ModelError.refused(category: nil), .refusal),
            (ModelError.http(status: 400, message: "max_tokens: field required"), .badRequest),
            (ModelError.http(status: 404, message: "model not found"), .badRequest),
            (ModelError.http(status: 413, message: "Too large"), .badRequest),
            (ModelError.http(status: 422, message: "Unprocessable"), .badRequest),
            (ModelError.decoding("not JSON"), .badRequest),
            (ModelRouteError.consentRequired(host: "api.openai.com"), .badRequest),
            (CancellationError(), .cancelled),
            (URLError(.cancelled), .cancelled),
        ]
        for (error, kind) in cases {
            #expect(ModelFailure.classify(error) == kind, "\(error)")
        }
    }

    @Test func onlyTheRightClassesFailOver() {
        #expect(ModelFailureKind.allCases.filter(\.failsOver) == [.rateLimited, .outOfUsage, .auth, .outage, .timeout, .network, .unavailable])
    }
}

// MARK: Retry hints

@Suite struct RetryHintTests {
    let now = Date(timeIntervalSince1970: 1_796_000_000)

    @Test func retryAfterSeconds() {
        #expect(RetryHint.seconds(["Retry-After": "42"], now: now) == 42)
    }

    @Test func retryAfterHTTPDate() {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "GMT"); f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        let later = f.string(from: now.addingTimeInterval(90))
        #expect(RetryHint.seconds(["retry-after": later], now: now) == 90)
    }

    @Test func anthropicResetTimes() {
        let iso = ISO8601DateFormatter()
        let headers: [AnyHashable: Any] = ["anthropic-ratelimit-requests-reset": iso.string(from: now.addingTimeInterval(20)),
                                           "anthropic-ratelimit-tokens-reset": iso.string(from: now.addingTimeInterval(65))]
        #expect(RetryHint.seconds(headers, now: now) == 65)
    }

    @Test func openAIDurations() {
        #expect(RetryHint.duration("1s") == 1)
        #expect(RetryHint.duration("6m0s") == 360)
        #expect(RetryHint.duration("1h2m3.5s") == 3723.5)
        #expect(RetryHint.duration("20ms") == 0.02)
        #expect(RetryHint.duration("soon") == nil)
        #expect(RetryHint.seconds(["x-ratelimit-reset-requests": "2m30s", "x-ratelimit-reset-tokens": "12s"], now: now) == 150)
    }

    @Test func nothingReadableIsNil() {
        #expect(RetryHint.seconds([:], now: now) == nil)
        #expect(RetryHint.seconds(["retry-after": "whenever"], now: now) == nil)
        #expect(RetryHint.seconds(["anthropic-ratelimit-requests-reset": "2000-01-01T00:00:00Z"], now: now) == nil)   // already past
    }
}

// MARK: Order

@Suite struct FailoverOrderTests {
    @Test func thePrimaryAnswersAlone() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary"), b = ScriptedProvider("backup"), l = ScriptedProvider("local", local: true)
        let model = try chain(p, backup: b, local: l, health: health(clock))
        let r = try await model.provider.complete(request())
        #expect(r.text == "ok")
        #expect((p.calls, b.calls, l.calls) == (1, 0, 0))
    }

    @Test func aRateLimitedPrimaryHandsToTheBackup() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(rateLimited)]), b = ScriptedProvider("backup", otherwise: .answer("from backup"))
        let l = ScriptedProvider("local", local: true)
        let r = try await chain(p, backup: b, local: l, health: h).provider.complete(request())
        #expect(r.text == "from backup")
        #expect((p.calls, b.calls, l.calls) == (1, 1, 0))
        #expect(h.status?.active == .backup)
        #expect(h.status?.primaryReason == .rateLimited)
    }

    @Test func bothCloudModelsFailingLeaveItToThisMac() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(noCredit)])
        let b = ScriptedProvider("backup", steps: [.fail(ModelError.http(status: 503, message: "Unavailable"))])
        let l = ScriptedProvider("local", local: true, otherwise: .answer("from this Mac"))
        let r = try await chain(p, backup: b, local: l, health: h).provider.complete(request())
        #expect(r.text == "from this Mac")
        #expect((p.calls, b.calls, l.calls) == (1, 1, 1))
        #expect(h.status?.active == .local)
        #expect(h.status?.activeName == "Apple Intelligence")
        #expect(h.status?.primaryReason == .outOfUsage)
    }

    @Test func aRefusalIsNotPassedOn() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", steps: [.fail(ModelError.refused(category: "safety"))]), b = ScriptedProvider("backup")
        await #expect(throws: ModelError.refused(category: "safety")) { try await chain(p, backup: b, health: health(clock)).provider.complete(request()) }
        #expect(b.calls == 0)
    }

    @Test func aBadRequestIsNotPassedOn() async throws {
        let clock = FailoverClock()
        let bad = ModelError.http(status: 400, message: "messages: field required")
        let p = ScriptedProvider("primary", steps: [.fail(bad)]), b = ScriptedProvider("backup"), l = ScriptedProvider("local", local: true)
        await #expect(throws: bad) { try await chain(p, backup: b, local: l, health: health(clock)).provider.complete(request()) }
        #expect((b.calls, l.calls) == (0, 0))
    }

    @Test func cancellationStopsAtOnce() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", steps: [.fail(CancellationError())]), b = ScriptedProvider("backup")
        await #expect(throws: CancellationError.self) { try await chain(p, backup: b, health: health(clock)).provider.complete(request()) }
        #expect(b.calls == 0)
    }

    @Test func whenNothingAnswersThePrimarysErrorIsThrown() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(noCredit)])
        let b = ScriptedProvider("backup", steps: [.fail(URLError(.notConnectedToInternet))])
        await #expect(throws: noCredit) { try await chain(p, backup: b, health: h).provider.complete(request()) }
        #expect(h.status?.allFailed == true)
    }

    @Test func eachMemberAsksForItsOwnModel() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", steps: [.fail(rateLimited)]), b = ScriptedProvider("backup")
        _ = try await chain(p, backup: b, health: health(clock)).provider.complete(request())
        #expect(p.requests.first?.model == "claude-haiku-5-5")
        #expect(b.requests.first?.model == "gpt-6-luna")
        #expect(b.requests.first?.messages == request().messages)
    }

    @Test func anAnthropicBackupGetsASchemaWithoutMaxItems() throws {
        let schema = Data(#"{"type":"object","properties":{"items":{"type":"array","maxItems":3,"items":{"type":"string"}}}}"#.utf8)
        let openAIPrimary = try ConfiguredModel(route: .openAI(), provider: ScriptedProvider("p"), consent: openAIConsent)
        let anthropicBackup = try ConfiguredModel(route: ModelRoute.anthropic().withKeySlot("backup"), provider: ScriptedProvider("b"), consent: anthropicConsent)
        let r = FailoverProvider.request(request(format: .jsonSchema(schema)), for: .init(role: .backup, model: anthropicBackup),
                                         primary: .init(role: .primary, model: openAIPrimary))
        guard case .jsonSchema(let data) = r?.format else { Issue.record("no schema"); return }
        #expect(!String(decoding: data, as: UTF8.self).contains("maxItems"))
        #expect(String(decoding: data, as: UTF8.self).contains("\"array\""))
    }

    @Test func aTaskTooBigForThisMacIsLeftToTheEnginesFloor() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", steps: [.fail(noCredit)]), l = ScriptedProvider("local", local: true)
        let huge = String(repeating: "word ", count: 10_000)        // 50,000 characters: over Apple's limit
        await #expect(throws: noCredit) { try await chain(p, backup: nil, local: l, health: health(clock)).provider.complete(request(huge)) }
        #expect(l.calls == 0)
    }

    @Test func embeddingsSkipMembersWithout() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", embeddings: true, steps: [.fail(rateLimited)]), b = ScriptedProvider("backup", embeddings: false)
        let l = ScriptedProvider("local", local: true, embeddings: true)
        let vectors = try await chain(p, backup: b, local: l, health: health(clock)).provider.embed(["a"])
        #expect(vectors.count == 1)
        #expect((b.calls, l.calls) == (0, 1))
    }
}

// MARK: Streaming

@Suite struct FailoverStreamingTests {
    private func collect(_ s: AsyncThrowingStream<ModelStreamEvent, any Error>) async throws -> String {
        var text = ""
        for try await e in s { if case .textDelta(let d) = e { text += d } }
        return text
    }

    @Test func failsOverBeforeTheFirstToken() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", streaming: true, steps: [.fail(rateLimited)])
        let b = ScriptedProvider("backup", streaming: true, otherwise: .answer("streamed by backup"))
        let text = try await collect(try chain(p, backup: b, health: health(clock)).provider.stream(request()))
        #expect(text == "streamed by backup")
    }

    @Test func aFailureAfterTheFirstTokenEndsTheAnswer() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", streaming: true, steps: [.failAfterFirstToken(URLError(.networkConnectionLost))])
        let b = ScriptedProvider("backup", streaming: true)
        await #expect(throws: URLError.self) { _ = try await collect(try chain(p, backup: b, health: health(clock)).provider.stream(request())) }
        #expect(b.calls == 0)
    }

    @Test func aMemberThatDoesNotStreamStillAnswersAStream() async throws {
        let clock = FailoverClock()
        let p = ScriptedProvider("primary", streaming: true, steps: [.fail(rateLimited)])
        let l = ScriptedProvider("local", local: true, streaming: false, otherwise: .answer("whole answer"))
        let text = try await collect(try chain(p, backup: nil, local: l, health: health(clock)).provider.stream(request()))
        #expect(text == "whole answer")
    }
}

// MARK: Cooldown

@Suite struct ModelHealthTests {
    @Test func retryAfterIsHonouredThenThePrimaryIsTriedAgain() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(ModelError.rateLimited(retryAfter: 120))], otherwise: .answer("primary back"))
        let b = ScriptedProvider("backup", otherwise: .answer("backup"))
        let model = try chain(p, backup: b, health: h)
        #expect(try await model.provider.complete(request()).text == "backup")
        clock.advance(119)
        #expect(try await model.provider.complete(request()).text == "backup")
        #expect(p.calls == 1)                                       // still cooling down: not asked
        clock.advance(2)
        #expect(try await model.provider.complete(request()).text == "primary back")
        #expect(p.calls == 2)
        #expect(h.status == nil)                                    // back on the primary: no line
    }

    @Test func backoffDoublesAndStopsAtItsCap() {
        #expect(ModelHealth.cooldown(.rateLimited, failures: 1, retryAfter: nil) == 30)
        #expect(ModelHealth.cooldown(.rateLimited, failures: 2, retryAfter: nil) == 60)
        #expect(ModelHealth.cooldown(.rateLimited, failures: 10, retryAfter: nil) == 600)
        #expect(ModelHealth.cooldown(.outOfUsage, failures: 1, retryAfter: nil) == 900)
        #expect(ModelHealth.cooldown(.outOfUsage, failures: 3, retryAfter: nil) == 3600)
        #expect(ModelHealth.cooldown(.outOfUsage, failures: 30, retryAfter: nil) == 21_600)
        #expect(ModelHealth.cooldown(.auth, failures: 5, retryAfter: nil) == 1800)
        #expect(ModelHealth.cooldown(.outage, failures: 1, retryAfter: nil) == 30)
        #expect(ModelHealth.cooldown(.network, failures: 4, retryAfter: nil) == 120)
        #expect(ModelHealth.cooldown(.refusal, failures: 1, retryAfter: nil) == nil)
        #expect(ModelHealth.cooldown(.badRequest, failures: 1, retryAfter: nil) == nil)
        #expect(ModelHealth.cooldown(.unavailable, failures: 1, retryAfter: nil) == nil)
    }

    @Test func retryAfterIsClamped() {
        #expect(ModelHealth.cooldown(.rateLimited, failures: 1, retryAfter: 0.01) == 1)
        #expect(ModelHealth.cooldown(.rateLimited, failures: 1, retryAfter: 9_999_999) == 86_400)
        #expect(ModelHealth.cooldown(.outOfUsage, failures: 1, retryAfter: 300) == 300)
    }

    @Test func consecutiveFailuresLengthenTheWaitAndASuccessClearsIt() {
        let clock = FailoverClock(), h = health(clock)
        let key = ModelHealth.MemberKey(role: .primary, route: primaryRoute)
        h.recordFailure(key, kind: .outOfUsage)
        #expect(h.coolingUntil(key) == clock.now.addingTimeInterval(900))
        clock.advance(901)
        #expect(h.isAvailable(key))
        h.recordFailure(key, kind: .outOfUsage)
        #expect(h.coolingUntil(key) == clock.now.addingTimeInterval(1800))
        h.recordSuccess(key, name: "Anthropic")
        #expect(h.isAvailable(key))
        h.recordFailure(key, kind: .outOfUsage)
        #expect(h.coolingUntil(key) == clock.now.addingTimeInterval(900))   // the count started again
    }

    @Test func whenEverythingIsCoolingDownItFailsAtOnceWithThePrimarysCause() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(noCredit)]), b = ScriptedProvider("backup", steps: [.fail(ModelError.http(status: 401, message: "bad key"))])
        let model = try chain(p, backup: b, health: h)
        await #expect(throws: noCredit) { try await model.provider.complete(request()) }
        clock.advance(60)
        await #expect(throws: noCredit) { try await model.provider.complete(request()) }
        #expect((p.calls, b.calls) == (1, 1))                       // neither asked the second time
    }

    @Test func theStatusLineSaysWhoAndSinceWhen() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(noCredit), .fail(noCredit)])
        let b = ScriptedProvider("backup", steps: [.answer("a"), .fail(URLError(.notConnectedToInternet))])
        let l = ScriptedProvider("local", local: true)
        let model = try chain(p, backup: b, local: l, health: h)
        let started = clock.now
        _ = try await model.provider.complete(request())
        let gmt = TimeZone(identifier: "GMT")!
        let hhmm: (Date) -> String = { d in
            let f = DateFormatter(); f.locale = Locale(identifier: "en_GB"); f.timeZone = gmt; f.dateFormat = "HH:mm"; return f.string(from: d)
        }
        #expect(h.status?.line(timeZone: gmt) == "Using backup: OpenAI since \(hhmm(started)) — primary out of usage")
        clock.advance(16 * 60)                                       // the primary's 15 minutes are over
        _ = try await model.provider.complete(request())             // primary and backup fail: this Mac answers
        #expect(h.status?.line(timeZone: gmt) == "Using Apple Intelligence on this Mac since \(hhmm(started)) — primary out of usage")
    }

    @Test func resetForgetsCooldownsAndStatus() async throws {
        let clock = FailoverClock(), h = health(clock)
        let p = ScriptedProvider("primary", steps: [.fail(rateLimited)]), b = ScriptedProvider("backup")
        let model = try chain(p, backup: b, health: h)
        _ = try await model.provider.complete(request())
        #expect(h.status != nil)
        h.reset()
        #expect(h.status == nil)
        #expect(h.isAvailable(.init(role: .primary, route: primaryRoute)))
    }
}

// MARK: Building the chain

@Suite struct ModelChainTests {
    /// Builds every member from fakes, through the consent-checking initialiser the app's members use.
    final class Made: Sendable {
        let routes = Mutex<[ModelRoute]>([])
        var all: [ModelRoute] { routes.withLock { $0 } }
    }

    private func factory(local available: Bool = true, made: Made = Made()) -> ModelChain.Factory {
        { route, consent in
            made.routes.withLock { $0.append(route) }
            if route.isOnDevice {
                guard available else { throw ModelRouteError.unavailable("Preparing on-device model…") }
                return try ConfiguredModel(route: route, provider: ScriptedProvider("local", local: true), consent: nil)
            }
            return try ConfiguredModel(route: route, provider: ScriptedProvider(route.providerName), consent: consent)
        }
    }

    private let primary = ModelRouteSetting(route: primaryRoute, consent: anthropicConsent)

    @Test func withoutBackupsThePrimaryIsAsBefore() throws {
        let model = try ModelChain.build(primary, fallback: nil, health: ModelHealth(notify: false), factory: factory())
        #expect(!(model.provider is FailoverProvider))
        let empty = try ModelChain.build(primary, fallback: ModelFallbackSetting(), health: ModelHealth(notify: false), factory: factory())
        #expect(!(empty.provider is FailoverProvider))
    }

    @Test func aConsentedBackupAndTheLocalModelJoinInOrder() throws {
        let fallback = ModelFallbackSetting(backup: .openAI(), backupConsent: openAIConsent, local: .appleOnDevice)
        let model = try ModelChain.build(primary, fallback: fallback, health: ModelHealth(notify: false), factory: factory())
        #expect(model.chainMembers.map(\.role) == [.primary, .backup, .local])
        #expect(model.chainMembers[1].model.route.keySlot == "backup")
        #expect(!model.isLocal)
        #expect(model.route == primaryRoute)
    }

    @Test func aBackupWithoutConsentIsNeverBuilt() throws {
        let made = Made()
        let fallback = ModelFallbackSetting(backup: .openAI(), backupConsent: nil, local: nil)
        let model = try ModelChain.build(primary, fallback: fallback, health: ModelHealth(notify: false), factory: factory(made: made))
        #expect(model.chainMembers.map(\.role) == [.primary])
        #expect(!made.all.contains { $0.kind == .openAI })
    }

    @Test func aConsentForAnotherOriginDoesNotCount() throws {
        let fallback = ModelFallbackSetting(backup: .openAI(), backupConsent: googleConsent, local: .builtIn)
        let model = try ModelChain.build(primary, fallback: fallback, health: ModelHealth(notify: false), factory: factory())
        #expect(model.chainMembers.map(\.role) == [.primary, .local])
    }

    @Test func aLocalPrimaryNeverGainsAHostedBackup() throws {
        let local = ModelRouteSetting(route: .builtIn)
        let fallback = ModelFallbackSetting(backup: .openAI(), backupConsent: openAIConsent, local: .appleOnDevice)
        let model = try ModelChain.build(local, fallback: fallback, health: ModelHealth(notify: false), factory: factory())
        #expect(model.chainMembers.map(\.role) == [.primary])
        #expect(model.isLocal)
    }

    @Test func aLocalModelThatIsNotReadyIsLeftOut() throws {
        let fallback = ModelFallbackSetting(backup: nil, backupConsent: nil, local: .builtIn)
        let model = try ModelChain.build(primary, fallback: fallback, health: ModelHealth(notify: false), factory: factory(local: false))
        #expect(model.chainMembers.map(\.role) == [.primary])
    }

    @Test func thePrimaryWithoutConsentStillFailsToBuild() {
        let unconsented = ModelRouteSetting(route: primaryRoute, consent: nil)
        let fallback = ModelFallbackSetting(backup: .openAI(), backupConsent: openAIConsent, local: .appleOnDevice)
        #expect(throws: ModelRouteError.consentRequired(host: "api.anthropic.com")) {
            try ModelChain.build(unconsented, fallback: fallback, health: ModelHealth(notify: false), factory: factory())
        }
    }

    @Test func theSameProviderAsBackupKeepsItsOwnKey() throws {
        let fallback = ModelFallbackSetting(backup: .anthropic(model: "claude-sonnet-5-5"), backupConsent: anthropicConsent)
        let backup = try #require(fallback.backup)
        #expect(backup.keychainAccount != primaryRoute.keychainAccount)
        #expect(backup.keychainAccount == primaryRoute.keychainAccount + "#backup")
        let model = try ModelChain.build(primary, fallback: fallback, health: ModelHealth(notify: false), factory: factory())
        #expect(model.chainMembers.map(\.role) == [.primary, .backup])
    }

    @Test func theRealBuildReadsTheBackupKeyFromItsOwnAccount() async throws {
        struct Secrets: SecretReading {
            func get(_ account: String) throws -> String? { account.hasSuffix("#backup") ? "backup-key" : "primary-key" }
        }
        let fallback = ModelFallbackSetting(backup: .anthropic(model: "claude-sonnet-5-5"), backupConsent: anthropicConsent)
        let model = try ModelChain.build(primary, fallback: fallback, health: ModelHealth(notify: false), secrets: Secrets())
        #expect(model.chainMembers.count == 2)
        #expect(model.chainMembers[1].model.route.keychainAccount.hasSuffix("#backup"))
    }

    @Test func savedRoutesWithoutAKeySlotStillDecode() throws {
        let old = Data(#"{"kind":"anthropic","model":"claude-haiku-5-5","endpoint":"https://api.anthropic.com"}"#.utf8)
        let route = try JSONDecoder().decode(ModelRoute.self, from: old)
        #expect(route.keySlot == nil)
        #expect(route.keychainAccount == ModelRoute.anthropic().keychainAccount)
        let encoded = String(decoding: try JSONEncoder().encode(ModelRoute.anthropic()), as: UTF8.self)
        #expect(!encoded.contains("keySlot"))
    }

    @Test func theSettingRoundTripsThroughTheStore() throws {
        let store = try CounterphaseStore.inMemory()
        let fallback = ModelFallbackSetting(backup: .openAI(), backupConsent: openAIConsent, local: .builtIn)
        try fallback.save(to: store)
        #expect(ModelFallbackSetting.load(from: store) == fallback)
        try ModelFallbackSetting().save(to: store)
        #expect(ModelFallbackSetting.load(from: store) == nil)
    }
}

// MARK: Usage

@Suite struct BackupUsageTests {
    @Test func aBackupAnswerIsCountedUnderTheBackupsProvider() async throws {
        let clock = FailoverClock()
        let ledger = UsageLedger(try CounterphaseSchema.open())
        let p = ScriptedProvider("primary", steps: [.fail(rateLimited)]), b = ScriptedProvider("backup")
        _ = try await chain(p, backup: b, health: health(clock)).complete(request(), purpose: .summary, ledger: ledger)
        let rows = try ledger.rows()
        #expect(rows.count == 1)
        #expect(rows.first?.provider == "openAI")
        #expect(rows.first?.model == "gpt-6-luna")
        #expect(rows.first?.isLocal == false)
    }

    @Test func aLocalAnswerIsCountedAsLocalAndFree() async throws {
        let clock = FailoverClock()
        let ledger = UsageLedger(try CounterphaseSchema.open())
        let p = ScriptedProvider("primary", steps: [.fail(noCredit)]), l = ScriptedProvider("local", local: true)
        _ = try await chain(p, backup: nil, local: l, health: health(clock)).complete(request(), purpose: .summary, ledger: ledger)
        let row = try #require(try ledger.rows().first)
        #expect(row.provider == "appleOnDevice")
        #expect(row.isLocal)
        #expect(row.costMicros == 0)
    }

    @Test func thePrimarysAnswerIsCountedAsBefore() async throws {
        let clock = FailoverClock()
        let ledger = UsageLedger(try CounterphaseSchema.open())
        _ = try await chain(ScriptedProvider("primary"), backup: ScriptedProvider("backup"), health: health(clock))
            .complete(request(), purpose: .summary, ledger: ledger)
        #expect(try ledger.rows().map(\.provider) == ["anthropic"])
    }

    @Test func askStreamingRecordsTheMemberThatAnswered() async throws {
        let clock = FailoverClock()
        let ledger = UsageLedger(try CounterphaseSchema.open())
        let p = ScriptedProvider("primary", streaming: true, steps: [.fail(rateLimited)]), b = ScriptedProvider("backup", streaming: true)
        for try await _ in AskEngine.stream(request(), model: try chain(p, backup: b, health: health(clock)), ledger: ledger) {}
        #expect(try ledger.rows().map(\.provider) == ["openAI"])
    }
}
