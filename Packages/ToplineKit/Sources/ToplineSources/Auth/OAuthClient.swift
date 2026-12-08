import CryptoKit
import Foundation
import Security
import ToplineCore
import ToplineSecrets

public struct OAuthConfiguration: Sendable {
    public let clientID: String
    public let clientSecret: String?
    public let authorizationEndpoint: URL
    public let tokenEndpoint: URL
    public let scopes: [String]
    /// For a loopback redirect, omit the port to bind an available port at sign-in.
    public let redirectURI: URL
    public let authorizationParameters: [String: String]

    public init(clientID: String, clientSecret: String? = nil, authorizationEndpoint: URL,
                tokenEndpoint: URL, scopes: [String], redirectURI: URL,
                authorizationParameters: [String: String] = [:]) {
        self.clientID = clientID
        self.clientSecret = clientSecret
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.scopes = scopes
        self.redirectURI = redirectURI
        self.authorizationParameters = authorizationParameters
    }
}

/// Supplies authenticated HTTP for one provider/account. Share this instance across service clients
/// so they also share token refreshes. The web authorizer binds any ephemeral redirect before
/// asking for the authorization URL, then returns the redirect URI and the callback it received.
public actor OAuthClient {
    public typealias AuthorizationURL = @Sendable (URL) throws -> URL
    public typealias WebAuth = @MainActor @Sendable (
        _ configuredRedirect: URL, _ authorizationURL: @escaping AuthorizationURL
    ) async throws -> (redirect: URL, callback: URL)

    public nonisolated let configuration: OAuthConfiguration
    private let accountKey: String
    private let keychain: KeychainStore
    private let session: URLSession
    private let now: @Sendable () -> Date
    private var refreshTask: Task<Tokens, Error>?
    private var signingIn = false

    public init(configuration: OAuthConfiguration, provider: String, account: String,
                keychain: KeychainStore = .init(), session: URLSession? = nil,
                now: @escaping @Sendable () -> Date = { .now }) {
        self.configuration = configuration
        self.now = now
        accountKey = Self.keychainAccount(provider: provider, account: account)
        self.keychain = keychain
        self.session = session ?? URLSession(configuration: .ephemeral, delegate: OAuthNoRedirects(), delegateQueue: nil)
    }

    public static func keychainAccount(provider: String, account: String) -> String {
        "oauth.\(provider).\(account)"
    }

    public func hasStoredTokens() throws -> Bool {
        try storedTokens() != nil
    }

    /// The scopes the provider reported for the stored grant (the token response's `scope`), else
    /// the scopes the sign-in asked for. Nil for credentials saved before scopes were recorded.
    public func grantedScopes() throws -> Set<String>? {
        try storedTokens()?.scopes.map(Set.init)
    }

    public func signIn(using webAuth: WebAuth) async throws {
        try await signIn(using: webAuth, scopes: configuration.scopes, parameters: [:])
    }

    /// Incremental consent: sign in asking for `scopes` instead of the configured ones, with extra
    /// authorization parameters such as `login_hint`. Google adds `include_granted_scopes=true`, so
    /// the new grant also carries the scopes the account already allowed.
    public func signIn(using webAuth: WebAuth, scopes: [String], parameters: [String: String]) async throws {
        guard !signingIn, refreshTask == nil else {
            throw SourceError.transient("An OAuth operation is already in progress.")
        }
        signingIn = true
        defer { signingIn = false }
        let verifier = try Self.randomValue()
        let state = try Self.randomValue()
        let config = configuration
        let (redirect, callback) = try await webAuth(config.redirectURI) { redirect in
            try Self.authorizationURL(configuration: config, scopes: scopes, extra: parameters, redirect: redirect,
                                      state: state, verifier: verifier)
        }
        try Task.checkCancellation()
        let code = try Self.code(from: callback, redirect: redirect, state: state)
        let tokens = try await exchange([
            "grant_type": "authorization_code", "code": code, "redirect_uri": redirect.absoluteString,
            "code_verifier": verifier,
        ], previousRefreshToken: nil, requested: scopes)
        try Task.checkCancellation()
        try save(tokens)
    }

    public func signOut() throws {
        guard !signingIn, refreshTask == nil else {
            throw SourceError.transient("An OAuth operation is already in progress.")
        }
        try keychain.delete(accountKey)
    }

    /// A current access token, refreshed first when it expires within a minute. Prefer
    /// `data(for:)`, which also retries a 401 once; this serves clients with their own transport.
    public func accessToken() async throws -> String {
        guard !signingIn else { throw SourceError.transient("OAuth sign-in is in progress.") }
        guard let tokens = try storedTokens() else {
            throw SourceError.unauthorised("Sign in to this account to continue.")
        }
        return try await current(tokens).accessToken
    }

    /// Sets the bearer token and retries a 401 once. All other HTTP statuses are returned to the
    /// caller for provider-specific handling. Use only with the intended provider's HTTPS API.
    public func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard !signingIn else { throw SourceError.transient("OAuth sign-in is in progress.") }
        guard let tokens = try storedTokens() else {
            throw SourceError.unauthorised("Sign in to this account to continue.")
        }
        let token = try await current(tokens).accessToken
        let first = try await authorized(request, token: token)
        guard first.1.statusCode == 401 else { return first }

        try Task.checkCancellation()
        let replacement = try await refreshed(rejecting: token)
        try Task.checkCancellation()
        let second = try await authorized(request, token: replacement.accessToken)
        guard second.1.statusCode != 401 else {
            throw SourceError.unauthorised("The provider rejected the refreshed credential.")
        }
        return second
    }

    /// A new access token after a server refused `rejectedToken` (IMAP `NO [AUTHENTICATIONFAILED]` to XOAUTH2).
    /// Concurrent callers share one refresh; a token already replaced is returned as is.
    public func refreshAccessToken(rejecting rejectedToken: String) async throws -> String {
        try await refreshed(rejecting: rejectedToken).accessToken
    }

    /// Refreshes ahead of expiry when the provider reported a lifetime and issued a refresh token.
    private func current(_ tokens: Tokens) async throws -> Tokens {
        guard let expiry = tokens.expiresAt, tokens.refreshToken != nil,
              expiry.timeIntervalSince(now()) < 60 else { return tokens }
        try Task.checkCancellation()
        return try await refreshed(rejecting: tokens.accessToken)
    }

    private func refreshed(rejecting rejectedToken: String) async throws -> Tokens {
        guard !signingIn else { throw SourceError.transient("OAuth sign-in is in progress.") }
        if let refreshTask { return try await refreshTask.value }
        guard let current = try storedTokens() else {
            throw SourceError.unauthorised("Sign in to this account to continue.")
        }
        if current.accessToken != rejectedToken { return current }
        guard let token = current.refreshToken else {
            throw SourceError.unauthorised("Sign in again to refresh this account.")
        }
        let task = Task {
            let tokens = try await exchange(["grant_type": "refresh_token", "refresh_token": token],
                                            previousRefreshToken: token, requested: current.scopes)
            try save(tokens)
            return tokens
        }
        refreshTask = task
        defer { refreshTask = nil }
        return try await task.value
    }

    private func authorized(_ request: URLRequest, token: String) async throws -> (Data, HTTPURLResponse) {
        var request = request
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return try await http(request)
    }

    private func exchange(_ parameters: [String: String], previousRefreshToken: String?,
                          requested: [String]?) async throws -> Tokens {
        var fields = parameters
        fields["client_id"] = configuration.clientID
        fields["client_secret"] = configuration.clientSecret
        var request = URLRequest(url: configuration.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(fields.sorted(by: { $0.key < $1.key }).map {
            Self.formEncode($0.key) + "=" + Self.formEncode($0.value)
        }.joined(separator: "&").utf8)
        let (data, response) = try await http(request)
        switch response.statusCode {
        case 200...299:
            guard let result = try? JSONDecoder().decode(TokenResponse.self, from: data),
                  !result.accessToken.isEmpty,
                  !result.accessToken.unicodeScalars.contains(where: CharacterSet.whitespacesAndNewlines.contains),
                  !result.accessToken.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
                  (result.tokenType?.lowercased() ?? "bearer") == "bearer" else {
                throw SourceError.invalidResponse("The provider returned an invalid OAuth token response.")
            }
            let expiresAt = result.expiresIn.flatMap { $0 > 0 ? now().addingTimeInterval(Double($0)) : nil }
            let granted = result.scope.map { $0.split(separator: " ").map(String.init) } ?? requested
            return Tokens(accessToken: result.accessToken, refreshToken: result.refreshToken ?? previousRefreshToken,
                          expiresAt: expiresAt, scopes: granted)
        case 400, 401, 403:
            let detail = Self.oauthErrorDetail(from: data)
            throw SourceError.unauthorised(detail.map { "The provider rejected the OAuth grant (\($0))." } ?? "The provider rejected the OAuth grant.")
        default:
            throw SourceError.transient("The OAuth token endpoint returned HTTP \(response.statusCode).")
        }
    }

    private func http(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard request.url?.scheme == "https", request.url?.host != nil else {
            throw SourceError.invalidResponse("OAuth credential requests require HTTPS.")
        }
        try Task.checkCancellation()
        let result: (Data, URLResponse)
        do {
            result = try await session.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw OAuthResource.unreachable
        }
        guard let response = result.1 as? HTTPURLResponse else {
            throw SourceError.invalidResponse("The provider did not return an HTTP response.")
        }
        return (result.0, response)
    }

    private func storedTokens() throws -> Tokens? {
        do {
            guard let value = try keychain.get(accountKey) else { return nil }
            return try JSONDecoder().decode(Tokens.self, from: Data(value.utf8))
        } catch {
            throw SourceError.unauthorised("Could not read the OAuth credential from Keychain.")
        }
    }

    private func save(_ tokens: Tokens) throws {
        do {
            let data = try JSONEncoder().encode(tokens)
            try keychain.set(String(decoding: data, as: UTF8.self), for: accountKey)
        } catch {
            throw SourceError.unauthorised("Could not save the OAuth credential to Keychain.")
        }
    }

    static func challenge(for verifier: String) -> String {
        Data(SHA256.hash(data: Data(verifier.utf8))).oauthBase64URL
    }

    private static func randomValue() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw SourceError.transient("Could not generate secure OAuth credentials.")
        }
        return Data(bytes).oauthBase64URL
    }

    private static func authorizationURL(configuration: OAuthConfiguration, scopes: [String], extra: [String: String],
                                         redirect: URL, state: String, verifier: String) throws -> URL {
        guard var url = URLComponents(url: configuration.authorizationEndpoint, resolvingAgainstBaseURL: false),
              url.scheme == "https", url.host != nil else {
            throw SourceError.invalidResponse("The OAuth authorization endpoint requires HTTPS.")
        }
        var fields = configuration.authorizationParameters.merging(extra) { _, new in new }
        fields.merge([
            "client_id": configuration.clientID, "redirect_uri": redirect.absoluteString,
            "response_type": "code", "scope": scopes.joined(separator: " "),
            "state": state, "code_challenge": challenge(for: verifier), "code_challenge_method": "S256",
        ], uniquingKeysWith: { _, required in required })
        url.queryItems = (url.queryItems ?? []).filter { fields[$0.name] == nil }
            + fields.sorted(by: { $0.key < $1.key }).map { URLQueryItem(name: $0.key, value: $0.value) }
        url.percentEncodedQuery = url.percentEncodedQuery?.replacing("+", with: "%2B")
        guard let result = url.url else { throw SourceError.invalidResponse("Invalid OAuth authorization URL.") }
        return result
    }

    private static func oauthErrorDetail(from data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let code = (obj["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let desc = (obj["error_description"] as? String)?
            .split(whereSeparator: \.isNewline).first
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        if !code.isEmpty && !desc.isEmpty { return "\(code): \(String(desc.prefix(160)))" }
        if !code.isEmpty { return code }
        if !desc.isEmpty { return String(desc.prefix(160)) }
        return nil
    }

    private static func code(from callback: URL, redirect: URL, state: String) throws -> String {
        guard let url = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              let expected = URLComponents(url: redirect, resolvingAgainstBaseURL: false),
              url.scheme?.lowercased() == expected.scheme?.lowercased(),
              url.host?.lowercased() == expected.host?.lowercased(),
              url.port == expected.port,
              url.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                  == expected.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
              url.user == nil, url.password == nil,
              (url.fragment ?? "").isEmpty else {
            throw SourceError.unauthorised("The OAuth callback did not match the redirect URI.")
        }
        let query = url.queryItems ?? []
        guard query.filter({ $0.name == "state" }).map(\.value) == [state] else {
            throw SourceError.unauthorised("The OAuth callback state did not match.")
        }
        if query.contains(where: { $0.name == "error" && $0.value == "access_denied" }) {
            throw CancellationError()
        }
        let codes = query.filter { $0.name == "code" }
        guard !query.contains(where: { $0.name == "error" }), codes.count == 1,
              let code = codes.first?.value, !code.isEmpty else {
            throw SourceError.unauthorised("The provider did not issue an OAuth authorization code.")
        }
        return code
    }

    private static func formEncode(_ value: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    private struct Tokens: Codable, Sendable {
        let accessToken: String
        let refreshToken: String?
        /// Absent in credentials saved before expiry tracking; those refresh on the first 401.
        var expiresAt: Date?
        /// Absent in credentials saved before scopes were recorded.
        var scopes: [String]?
    }

    private struct TokenResponse: Decodable {
        let accessToken: String
        let refreshToken: String?
        let tokenType: String?
        let expiresIn: Int?
        let scope: String?

        enum CodingKeys: String, CodingKey {
            case accessToken = "access_token", refreshToken = "refresh_token", tokenType = "token_type"
            case expiresIn = "expires_in", scope
        }
    }
}

private final class OAuthNoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

extension Data {
    var oauthBase64URL: String {
        base64EncodedString().replacing("+", with: "-")
            .replacing("/", with: "_").replacing("=", with: "")
    }

    init?(oauthBase64URL value: String) {
        let base64 = value.replacing("-", with: "+").replacing("_", with: "/")
        self.init(base64Encoded: base64 + String(repeating: "=", count: (4 - base64.utf8.count % 4) % 4))
    }
}
