import Foundation
import Synchronization
import Testing
import ToplineCore
import ToplineSecrets
@testable import ToplineSources

@Suite struct OAuthClientTests {
    @Test func pkceMatchesRFC7636Vector() {
        #expect(OAuthClient.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
                == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func exchangesCodeAndReloadsTokensFromKeychain() async throws {
        let fixture = OAuthFixture { request in
            if request.url?.path == "/token" { return .init(OAuthFixture.tokens) }
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic-access")
            return .init()
        }
        defer { fixture.cleanup() }
        let client = fixture.client
        #expect(try await !client.hasStoredTokens())
        try await client.signIn { redirect, authorize in
            let url = try authorize(redirect)
            let query = URLRequest(url: url).oauthQuery
            #expect(query["response_type"] == "code")
            #expect(query["client_id"] == "synthetic-id")
            #expect(query["scope"] == "scope-a scope-b")
            #expect(query["redirect_uri"] == redirect.absoluteString)
            #expect(query["code_challenge_method"] == "S256")
            #expect(query["prompt"] == "consent")
            #expect(query["state"]?.count == 43)
            #expect(query["code_challenge"]?.count == 43)
            return (redirect, try OAuthFixture.callback(redirect, state: #require(query["state"])))
        }
        let request = try #require(fixture.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
        #expect(request.form["grant_type"] == "authorization_code")
        #expect(request.form["code"] == "synthetic +/code")
        #expect(request.form["redirect_uri"] == fixture.configuration.redirectURI.absoluteString)
        #expect(request.form["client_secret"] == "synthetic-secret+&")
        #expect(request.form["code_verifier"]?.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil)

        let restarted = fixture.newClient()
        #expect(try await restarted.hasStoredTokens())
        _ = try await restarted.data(for: OAuthFixture.resource)
        try await restarted.signOut()
        #expect(try await !client.hasStoredTokens())
    }

    @Test func bindsVerifierToTheCodeExchangeAndUsesTheActualLoopbackPort() async throws {
        let fixture = OAuthFixture(redirect: URL(string: "http://127.0.0.1/oauth")!) { _ in .init(OAuthFixture.tokens) }
        defer { fixture.cleanup() }
        let recorder = OAuthChallengeRecorder()
        try await fixture.client.signIn { configured, authorize in
            #expect(configured.port == nil)
            let bound = URL(string: "http://127.0.0.1:49152/oauth")!
            let query = URLRequest(url: try authorize(bound)).oauthQuery
            await recorder.set(try #require(query["code_challenge"]))
            return (bound, try OAuthFixture.callback(bound, state: #require(query["state"])))
        }
        let request = try #require(fixture.requests.first)
        let verifier = try #require(request.form["code_verifier"])
        #expect(await recorder.value == OAuthClient.challenge(for: verifier))
        #expect(request.form["redirect_uri"] == "http://127.0.0.1:49152/oauth")
    }

    @Test func rejectsWrongStateAndWrongCallbackWithoutExchangingCode() async {
        let fixture = OAuthFixture { _ in .init(status: 500) }
        defer { fixture.cleanup() }
        await #expect(throws: SourceError.unauthorised("The OAuth callback state did not match.")) {
            try await fixture.client.signIn { redirect, _ in
                (redirect, try OAuthFixture.callback(redirect, state: "unrelated"))
            }
        }
        await #expect(throws: SourceError.unauthorised("The OAuth callback did not match the redirect URI.")) {
            try await fixture.client.signIn { redirect, _ in
                (redirect, URL(string: "topline-test://wrong/path?state=unrelated")!)
            }
        }
        #expect(fixture.requests.isEmpty)
    }

    @Test func cancellationAndUserDenialLeaveKeychainEmpty() async throws {
        let fixture = OAuthFixture { _ in .init(status: 500) }
        defer { fixture.cleanup() }
        await #expect(throws: CancellationError.self) {
            try await fixture.client.signIn { _, _ in throw CancellationError() }
        }
        await #expect(throws: CancellationError.self) {
            try await fixture.client.signIn { redirect, authorize in
                let query = URLRequest(url: try authorize(redirect)).oauthQuery
                let callback = try OAuthFixture.callback(redirect, state: #require(query["state"]), denied: true)
                return (redirect, callback)
            }
        }
        #expect(try await !fixture.client.hasStoredTokens())
        #expect(fixture.requests.isEmpty)
    }

    @Test func refreshesOn401AndKeepsThePreviousRefreshTokenIfOmitted() async throws {
        let fixture = OAuthFixture { request in
            if request.url?.path == "/token" {
                if request.form["grant_type"] == "refresh_token" {
                    #expect(request.form["refresh_token"] == "synthetic-refresh")
                    return .init(#"{"access_token":"synthetic-renewed","token_type":"Bearer"}"#)
                }
                return .init(OAuthFixture.tokens)
            }
            let renewed = request.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic-renewed"
            return .init(status: renewed ? 200 : 401)
        }
        defer { fixture.cleanup() }
        try await fixture.signIn()
        let (_, response) = try await fixture.client.data(for: OAuthFixture.resource)
        #expect(response.statusCode == 200)
        _ = try await fixture.newClient().data(for: OAuthFixture.resource)
        #expect(fixture.requests.map { $0.url?.path } == ["/token", "/resource", "/token", "/resource", "/resource"])
        let credentials = try #require(try fixture.keychain.get(fixture.accountKey))
        #expect(credentials.contains("synthetic-refresh"))
    }

    @Test func aSecond401BecomesUnauthorised() async throws {
        let fixture = OAuthFixture { request in
            if request.url?.path == "/token" { return .init(OAuthFixture.tokens) }
            return .init(status: 401)
        }
        defer { fixture.cleanup() }
        try await fixture.signIn()
        await #expect(throws: SourceError.unauthorised("The provider rejected the refreshed credential.")) {
            _ = try await fixture.client.data(for: OAuthFixture.resource)
        }
        #expect(fixture.requests.map { $0.url?.path } == ["/token", "/resource", "/token", "/resource"])
    }


    /// IMAP XOAUTH2: the server answered NO [AUTHENTICATIONFAILED] to a token that had not expired yet. The client
    /// refreshes once for that token; a caller holding an already replaced token gets the new one without a second call.
    @Test func refreshesATokenTheServerRejected() async throws {
        let fixture = OAuthFixture { request in
            if request.form["grant_type"] == "refresh_token" {
                #expect(request.form["refresh_token"] == "synthetic-refresh")
                return .init(#"{"access_token":"synthetic-renewed","expires_in":3600}"#)
            }
            return .init(#"{"access_token":"synthetic-access","refresh_token":"synthetic-refresh","expires_in":3600}"#)
        }
        defer { fixture.cleanup() }
        try await fixture.signIn()
        #expect(try await fixture.client.accessToken() == "synthetic-access")
        #expect(try await fixture.client.refreshAccessToken(rejecting: "synthetic-access") == "synthetic-renewed")
        #expect(try await fixture.client.refreshAccessToken(rejecting: "synthetic-access") == "synthetic-renewed")
        #expect(fixture.requests.filter { $0.form["grant_type"] == "refresh_token" }.count == 1)
        #expect(try await fixture.client.accessToken() == "synthetic-renewed")
    }

    @Test func expiredTokenWithoutRefreshTokenIsSentAndA401BecomesUnauthorised() async throws {
        let fixture = OAuthFixture(now: { Date(timeIntervalSince1970: 0) }) { request in
            if request.url?.path == "/token" { return .init(#"{"access_token":"synthetic-access","expires_in":1}"#) }
            return .init(status: 401)
        }
        defer { fixture.cleanup() }
        try await fixture.signIn()
        #expect(try await fixture.client.accessToken() == "synthetic-access")
        await #expect(throws: SourceError.unauthorised("Sign in again to refresh this account.")) {
            _ = try await fixture.client.data(for: OAuthFixture.resource)
        }
    }

    @Test func googleQuotaErrorsReportedAs403AreRetried() async throws {
        let attempts = Mutex(0)
        let fixture = OAuthFixture { request in
            if request.url?.path == "/token" { return .init(OAuthFixture.tokens) }
            if attempts.withLock({ $0 += 1; return $0 }) == 1 {
                return .init(#"{"error":{"code":403,"errors":[{"reason":"userRateLimitExceeded"}]}}"#, status: 403)
            }
            return .init(#"{"ok":true}"#)
        }
        defer { fixture.cleanup() }
        try await fixture.signIn()
        let api = OAuthResource(client: fixture.client, baseURL: URL(string: "https://oauth.example.test")!,
                                sleep: { _ in })
        #expect(try await api.request(["resource"]) == Data(#"{"ok":true}"#.utf8))
        let denied = OAuthResource(client: fixture.newClient(), baseURL: URL(string: "https://oauth.example.test")!,
                                   sleep: { _ in })
        attempts.withLock { $0 = 0 }
        do {
            _ = try await denied.request(["resource"], retry: .none)
            Issue.record("A quota error without retries must be rejected.")
        } catch let rejection as OAuthResource.Rejection {
            #expect(rejection.status == 429)
            #expect(rejection.sourceError == .transient("The provider returned HTTP 429."))
        }
    }
}

private actor OAuthChallengeRecorder {
    private(set) var value: String?
    func set(_ value: String) { self.value = value }
}

struct OAuthFixture: Sendable {
    static let tokens = #"{"access_token":"synthetic-access","refresh_token":"synthetic-refresh","token_type":"Bearer"}"#
    static let resource = URLRequest(url: URL(string: "https://oauth.example.test/resource")!)
    let configuration: OAuthConfiguration
    let keychain = KeychainStore(service: "app.topline.oauth.tests.\(UUID().uuidString)")
    let client: OAuthClient
    let session: URLSession
    private let key: String

    var accountKey: String { OAuthClient.keychainAccount(provider: "test", account: "fixture") }
    var requests: [URLRequest] { OAuthStubURLProtocol.requests(key) }

    private let now: @Sendable () -> Date

    init(redirect: URL = URL(string: "topline-test://callback/path")!,
         now: @escaping @Sendable () -> Date = { .now },
         handler: @escaping @Sendable (URLRequest) -> OAuthStubURLProtocol.Stub) {
        (session, key) = OAuthStubURLProtocol.session(handler)
        configuration = OAuthConfiguration(clientID: "synthetic-id", clientSecret: "synthetic-secret+&",
                                            authorizationEndpoint: URL(string: "https://oauth.example.test/authorize")!,
                                            tokenEndpoint: URL(string: "https://oauth.example.test/token")!,
                                            scopes: ["scope-a", "scope-b"], redirectURI: redirect,
                                            authorizationParameters: ["prompt": "consent"])
        self.now = now
        client = OAuthClient(configuration: configuration, provider: "test", account: "fixture",
                             keychain: keychain, session: session, now: now)
    }

    func newClient() -> OAuthClient {
        OAuthClient(configuration: configuration, provider: "test", account: "fixture", keychain: keychain,
                    session: session, now: now)
    }

    func signIn() async throws {
        try await client.signIn { redirect, authorize in
            let query = URLRequest(url: try authorize(redirect)).oauthQuery
            return (redirect, try Self.callback(redirect, state: #require(query["state"])))
        }
    }

    func cleanup() {
        session.invalidateAndCancel()
        OAuthStubURLProtocol.remove(key)
        try? keychain.delete(accountKey)
    }

    static func callback(_ redirect: URL, state: String, denied: Bool = false) throws -> URL {
        var components = try #require(URLComponents(url: redirect, resolvingAgainstBaseURL: false))
        components.queryItems = [
            URLQueryItem(name: "state", value: state),
            denied ? URLQueryItem(name: "error", value: "access_denied")
                : URLQueryItem(name: "code", value: "synthetic +/code"),
        ]
        return try #require(components.url)
    }
}

private extension URLRequest {
    var form: [String: String] {
        guard let httpBody else { return [:] }
        var components = URLComponents()
        components.percentEncodedQuery = String(decoding: httpBody, as: UTF8.self)
        return Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
    }
}
