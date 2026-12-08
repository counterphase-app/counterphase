// Hosted model consent bound to the exact origin: pinned ephemeral sessions refuse cross-origin redirects, plain http
// off this Mac is refused, and a consent or API key never carries to another origin. A fake URLProtocol answers every
// request; nothing reaches the network. Synthetic hosts only.

import CounterphaseCore
import Foundation
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseModels

/// Answers requests from a table keyed by host; logs every URL it was asked for.
final class FakeHTTP: URLProtocol, @unchecked Sendable {
    enum Reply { case redirect(to: URL, status: Int), ok(Data) }
    private static let lock = NSLock()
    nonisolated(unsafe) private static var replies: [String: Reply] = [:]
    nonisolated(unsafe) private static var seen: [URL] = []

    static func on(_ host: String, _ reply: Reply) { lock.withLock { replies[host] = reply } }
    static func requested(host: String) -> Bool { lock.withLock { seen.contains { $0.host() == host } } }

    static func configuration() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [FakeHTTP.self]
        return c
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        let reply = Self.lock.withLock { () -> Reply? in
            Self.seen.append(url)
            return Self.replies[url.host() ?? ""]
        }
        switch reply {
        case .redirect(let to, let status)?:
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Location": to.absoluteString])!
            var next = request
            next.url = to
            client?.urlProtocol(self, wasRedirectedTo: next, redirectResponse: response)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data())
            client?.urlProtocolDidFinishLoading(self)
        case .ok(let data)?:
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        case nil:
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
        }
    }
}

private struct Secrets: SecretReading {
    var values: [String: String] = [:]
    func get(_ account: String) throws -> String? { values[account] }
}

private func consent(_ provider: String, _ endpoint: String) -> CloudConsent {
    CloudConsent(provider: provider, endpoint: URL(string: endpoint)!, acceptedStatement: CloudConsent.statement(for: provider))!
}

private let chatOK = Data(#"{"id":"x","model":"m","choices":[{"index":0,"message":{"role":"assistant","content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}"#.utf8)

@Suite struct OriginBindingTests {
    // MARK: Redirects

    @Test func aRedirectToAnotherOriginIsRefused() async throws {
        let api = "api-\(UUID().uuidString.prefix(8).lowercased()).example.com", evil = "evil-\(UUID().uuidString.prefix(8).lowercased()).example.net"
        FakeHTTP.on(api, .redirect(to: URL(string: "https://\(evil)/steal")!, status: 307))
        FakeHTTP.on(evil, .ok(Data("{}".utf8)))
        let session = ModelSessions.make(for: URL(string: "https://\(api)/v1")!, configuration: FakeHTTP.configuration())
        let (_, response) = try await session.data(for: URLRequest(url: URL(string: "https://\(api)/v1/chat/completions")!))
        #expect((response as? HTTPURLResponse)?.statusCode == 307)
        #expect(!FakeHTTP.requested(host: evil))
    }

    @Test func redirectRuleIsSchemeHostAndPort() {
        let o = Origin(URL(string: "https://api.example.com/v1")!)
        #expect(SameOriginRedirects.allows(from: o, to: URL(string: "https://api.example.com/v2/x")))
        #expect(SameOriginRedirects.allows(from: o, to: URL(string: "https://API.example.com:443/x")))
        #expect(!SameOriginRedirects.allows(from: o, to: URL(string: "http://api.example.com/x")))
        #expect(!SameOriginRedirects.allows(from: o, to: URL(string: "https://api.example.com:8443/x")))
        #expect(!SameOriginRedirects.allows(from: o, to: URL(string: "https://cdn.example.com/x")))
        #expect(!SameOriginRedirects.allows(from: nil, to: URL(string: "https://api.example.com/x")))
    }

    @Test func pinnedSessionsKeepNoCookiesCacheOrCredentials() {
        let c = ModelSessions.session(for: URL(string: "https://api.example.org/v1")!).configuration
        #expect(c.httpCookieStorage == nil && !c.httpShouldSetCookies && c.urlCache == nil && c.urlCredentialStorage == nil)
        #expect(ModelSessions.session(for: URL(string: "https://api.example.org/other")!) === ModelSessions.session(for: URL(string: "https://api.example.org/v1")!))
    }

    @Test func aBuiltModelNeverFollowsTheRedirect() async throws {
        let api = "llm-\(UUID().uuidString.prefix(8).lowercased()).example.com", evil = "grab-\(UUID().uuidString.prefix(8).lowercased()).example.net"
        FakeHTTP.on(api, .redirect(to: URL(string: "https://\(evil)/v1/chat/completions")!, status: 302))
        FakeHTTP.on(evil, .ok(chatOK))
        let endpoint = URL(string: "https://\(api)/v1")!
        let route = ModelRoute.local(endpoint, model: "m")
        let model = try ConfiguredModel.build(route, consent: consent(api, endpoint.absoluteString), secrets: Secrets(),
                                              session: ModelSessions.make(for: endpoint, configuration: FakeHTTP.configuration()))
        await #expect(throws: (any Error).self) {
            _ = try await model.provider.complete(ModelRequest(tier: .fast, messages: [ChatMessage(.user, "hello")], maxTokens: 5))
        }
        #expect(FakeHTTP.requested(host: api))
        #expect(!FakeHTTP.requested(host: evil))
    }

    @Test func theSameOriginStillWorks() async throws {
        let api = "ok-\(UUID().uuidString.prefix(8).lowercased()).example.com"
        FakeHTTP.on(api, .ok(chatOK))
        let endpoint = URL(string: "https://\(api)/v1")!
        let model = try ConfiguredModel.build(.local(endpoint, model: "m"), consent: consent(api, endpoint.absoluteString), secrets: Secrets(),
                                              session: ModelSessions.make(for: endpoint, configuration: FakeHTTP.configuration()))
        let r = try await model.provider.complete(ModelRequest(tier: .fast, messages: [ChatMessage(.user, "hello")], maxTokens: 5))
        #expect(r.text == "hi")
    }

    @Test func aDecisionClassifierRefusesTheRedirectToo() async throws {
        let evil = "dec-\(UUID().uuidString.prefix(8).lowercased()).example.net"
        let provider = DecisionProvider(kind: .openAIDecisions, displayName: "Test", endpoint: URL(string: "https://decide-\(UUID().uuidString.prefix(6).lowercased()).example.com/v1/decisions")!,
                                        model: "m", verified: true)
        FakeHTTP.on(provider.endpoint.host()!, .redirect(to: URL(string: "https://\(evil)/v1/decisions")!, status: 308))
        let transport = URLSessionTransport(session: ModelSessions.make(for: provider.endpoint, configuration: FakeHTTP.configuration()))
        let c = try HostedDecisionClassifier(provider: provider, consent: consent("Test", provider.endpoint.absoluteString), transport: transport,
                                             apiKey: { "sk-test" })
        await #expect(throws: ClassifierError.self) {
            _ = try await c.classify(ClassifierInput(id: 1, from: "a@example.com", subject: "s", text: "t"), .v1)
        }
        #expect(!FakeHTTP.requested(host: evil))
    }

    // MARK: HTTPS

    @Test func plainHTTPIsOnlyForThisMac() throws {
        #expect(throws: ModelRouteError.insecureEndpoint(host: "10.0.0.5")) {
            try ConfiguredModel.build(.local(URL(string: "http://10.0.0.5:11434/v1")!, model: "q"),
                                      consent: consent("10.0.0.5", "http://10.0.0.5:11434/v1"), secrets: Secrets())
        }
        #expect(throws: ModelRouteError.insecureEndpoint(host: "models.example.com")) {
            try ConfiguredModel.build(ModelRoute(kind: .openAI, model: "m", endpoint: URL(string: "http://models.example.com/v1")!),
                                      consent: consent("OpenAI", "http://models.example.com/v1"), secrets: Secrets(values: ["x": "y"]))
        }
        _ = try ConfiguredModel.build(.local(URL(string: "http://127.0.0.1:8080/v1")!, model: "q"), consent: nil, secrets: Secrets())
        _ = try ConfiguredModel.build(.local(URL(string: "http://localhost:11434/v1")!, model: "q"), consent: nil, secrets: Secrets())
        #expect(throws: ClassifierError.insecureEndpoint("192.168.1.4")) {
            try LLMClassifier(endpoint: URL(string: "http://192.168.1.4:8080/v1")!, model: "q", consent: consent("x", "http://192.168.1.4:8080"))
        }
        _ = try LLMClassifier(endpoint: URL(string: "http://127.0.0.1:18085/v1")!, model: "q")
    }

    // MARK: Consent and keys per origin

    @Test func aConsentCoversOneOriginOnly() throws {
        let c = consent("Example", "https://api.example.com/v1")
        #expect(c.origin == "https://api.example.com")
        #expect(c.covers(URL(string: "https://api.example.com/v1/chat")!))
        #expect(!c.covers(URL(string: "https://api.example.com:8443/v1")!))
        #expect(!c.covers(URL(string: "http://api.example.com/v1")!))
        #expect(!c.covers(URL(string: "https://other.example.com/v1")!))
        // Changing the base URL needs a fresh consent.
        #expect(throws: ModelRouteError.consentRequired(host: "api.example.com")) {
            try ConfiguredModel.build(.local(URL(string: "https://api.example.com:8443/v1")!, model: "m"), consent: c, secrets: Secrets())
        }
        _ = try ConfiguredModel.build(.local(URL(string: "https://api.example.com/v1")!, model: "m"), consent: c, secrets: Secrets())
    }

    @Test func aConsentSavedBeforeOriginsCoversHTTPSOn443Only() throws {
        let json = #"{"provider":"OpenAI","host":"api.openai.com","acceptedAt":0}"#
        let legacy = try JSONDecoder().decode(CloudConsent.self, from: Data(json.utf8))
        #expect(legacy.origin == nil)
        #expect(legacy.covers(URL(string: "https://api.openai.com/v1")!))
        #expect(!legacy.covers(URL(string: "https://api.openai.com:444/v1")!))
        #expect(!legacy.covers(URL(string: "http://api.openai.com/v1")!))
    }

    @Test func keysAreBoundToTheOrigin() async throws {
        // A provider's default endpoint keeps its account name, so saved keys still work.
        #expect(ModelRoute.anthropic().keychainAccount == "apikey.counterphase.anthropic")
        #expect(ModelRoute.openAI().keychainAccount == "apikey.counterphase.openAI")
        // Another base URL is another account: the key has to be entered again.
        let moved = ModelRoute(kind: .openAI, model: "m", endpoint: URL(string: "https://proxy.example.com/v1")!)
        #expect(moved.keychainAccount == "apikey.counterphase.openAI@https://proxy.example.com")
        let a = ModelRoute.local(URL(string: "https://a.example.com/v1")!, model: "m"), b = ModelRoute.local(URL(string: "https://a.example.com:8443/v1")!, model: "m")
        #expect(a.keychainAccount != b.keychainAccount)

        // The default endpoint's key is not sent to the moved route.
        let host = "proxy-\(UUID().uuidString.prefix(8).lowercased()).example.com"
        let endpoint = URL(string: "https://\(host)/v1")!
        FakeHTTP.on(host, .ok(chatOK))
        let route = ModelRoute(kind: .openAI, model: "m", endpoint: endpoint)
        let model = try ConfiguredModel.build(route, consent: consent("OpenAI", endpoint.absoluteString),
                                              secrets: Secrets(values: [ModelRoute.openAI().keychainAccount: "sk-default"]),
                                              session: ModelSessions.make(for: endpoint, configuration: FakeHTTP.configuration()))
        await #expect(throws: ModelError.missingAPIKey) {
            _ = try await model.provider.complete(ModelRequest(tier: .fast, messages: [ChatMessage(.user, "hello")], maxTokens: 5))
        }
        #expect(!FakeHTTP.requested(host: host))
    }

    @Test func decisionProvidersAreHTTPSAndVerifiedWhereDocumented() {
        for p in [DecisionProvider.openAIDecisions, .typeSafeJev, .geminiDecision1] { #expect(p.endpoint.scheme == "https") }
        #expect(DecisionProvider.openAIDecisions.verified && DecisionProvider.typeSafeJev.verified)
        #expect(!DecisionProvider.geminiDecision1.verified)
        #expect(DecisionProvider.geminiDecision1.endpoint.path == "/v1beta/decisions")
    }
}
