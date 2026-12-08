// "Sign in with Mastodon" (2 December 2026). Mastodon has no central app registry: Counterphase registers itself on
// the reader's own server at run time (`POST /api/v1/apps`), keeps that server's client id and secret in the
// Keychain, and signs in through the system's browser sheet (ASWebAuthenticationSession) with PKCE (S256; Mastodon
// 4.3 checks it, older servers ignore it). The access token lives only in the Keychain: never in UserDefaults, the
// database, logs or error text. With it Counterphase reads the account (`verify_credentials`) and who it follows,
// which works even when the list is hidden from the public. Sign out revokes the token on the server when it can and
// always deletes it here.
//
// Scopes: `read:accounts` (verify_credentials) and `read:follows` (the following list). Nothing that writes.
//
// The redirect is a custom scheme the browser sheet catches itself, as Outlook's sign-in does, so the app does not
// register it in Info.plist: a registered scheme would make macOS send stray links to an app with nothing to handle
// them.

import Foundation
import CryptoKit
import Security
import CounterphaseStore

/// Opens `authorize` in the system's sign-in sheet and returns the callback URL it was sent to (whose scheme is
/// `callbackScheme`). Cancelling throws `CancellationError`.
public typealias MastodonWebAuth = @MainActor @Sendable (_ authorize: URL, _ callbackScheme: String) async throws -> URL

/// Counterphase's registration on one Mastodon server. Secret: kept in the Keychain only.
public struct MastodonApp: Codable, Sendable, Equatable {
    public var clientID: String
    public var clientSecret: String
    public var redirectURI: String
    public init(clientID: String, clientSecret: String, redirectURI: String) {
        self.clientID = clientID; self.clientSecret = clientSecret; self.redirectURI = redirectURI
    }
}

/// Who is signed in, without any secret: kept in the store so Settings and an onboarding replay show it.
public struct MastodonConnection: Codable, Sendable, Equatable {
    public var user: String
    public var instance: String
    public var accountID: String
    public var displayName: String
    /// How many accounts they follow, as the server said at the last read.
    public var followingCount: Int
    /// How many of them Counterphase has followed through this sign-in, added up over imports.
    public var imported: Int
    public var signedInAt: Date

    public init(user: String, instance: String, accountID: String, displayName: String = "", followingCount: Int = 0,
                imported: Int = 0, signedInAt: Date) {
        self.user = user; self.instance = instance; self.accountID = accountID; self.displayName = displayName
        self.followingCount = followingCount; self.imported = imported; self.signedInAt = signedInAt
    }

    public var handle: String { "@\(user)@\(instance)" }

    /// "Signed in as @ada@social.example · 142 follows imported".
    public var line: String {
        "Signed in as \(handle)" + (imported > 0 ? " · \(imported) \(imported == 1 ? "follow" : "follows") imported" : "")
    }

    static let settingKey = "social.mastodon.connection"

    public static func load(from store: CounterphaseStore) -> MastodonConnection? {
        try? store.setting(settingKey, as: MastodonConnection.self)
    }

    public static func save(_ c: MastodonConnection?, to store: CounterphaseStore) throws {
        if let c { try store.setSetting(settingKey, json: c) } else { try store.setSetting(settingKey, nil) }
    }

    /// Adds `n` to the imported count of the connection signed in as `handle` (nothing if another account is signed in now).
    public static func recordImported(_ n: Int, account handle: String, in store: CounterphaseStore) {
        guard n > 0, var c = load(from: store), c.handle == handle else { return }
        c.imported += n
        try? save(c, to: store)
    }
}

public enum MastodonSignInError: Error, Equatable, Sendable, CustomStringConvertible {
    /// The server did not answer as Mastodon (no app registration endpoint).
    case notMastodon(String)
    case refused(host: String, status: Int)
    /// The reader chose Deny on the server's page.
    case denied
    /// The callback did not belong to this sign-in.
    case mismatch
    /// This build cannot open the browser sheet (tests, previews).
    case unavailable
    case keychain

    public var description: String {
        switch self {
        case .notMastodon(let host): "\(host) did not answer as a Mastodon server. Check the part after the second @."
        case .refused(let host, let status): "\(host) did not accept the sign-in (HTTP \(status)). Try again in a moment."
        case .denied: "The sign-in was not approved. Nothing was read."
        case .mismatch: "That sign-in answer did not belong to this request. Try again."
        case .unavailable: "Signing in is not available in this build. Use your public follows or a file instead."
        case .keychain: "The sign-in could not be kept in the Keychain."
        }
    }
}

// MARK: - The protocol, pure

public enum MastodonOAuth {
    public static let callbackScheme = "dev.mpuricelli.counterphase.mastodon"
    public static let redirectURI = "\(callbackScheme)://oauth"
    public static let scopes = ["read:accounts", "read:follows"]
    public static let clientName = "Counterphase"
    public static let website = "https://counterphase.app"

    static func url(_ instance: String, _ path: String) -> URL { URL(string: "https://\(instance)\(path)")! }

    /// `POST /api/v1/apps`: registers Counterphase on `instance` for reading accounts and follows.
    public static func registrationRequest(instance: String) -> ConnectionHTTPRequest {
        .form(url(instance, "/api/v1/apps"), [
            ("client_name", clientName), ("redirect_uris", redirectURI),
            ("scopes", scopes.joined(separator: " ")), ("website", website),
        ])
    }

    public static func app(from data: Data) throws -> MastodonApp {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = o["client_id"] as? String, !id.isEmpty, let secret = o["client_secret"] as? String, !secret.isEmpty else {
            throw SourceImportError.unreadable("no client id")
        }
        return MastodonApp(clientID: id, clientSecret: secret, redirectURI: (o["redirect_uri"] as? String) ?? redirectURI)
    }

    /// The PKCE pair and the request's state, fresh for each sign-in.
    public struct PKCE: Sendable, Equatable {
        public var verifier: String
        public var state: String
        public var challenge: String { MastodonOAuth.challenge(for: verifier) }

        public init(verifier: String, state: String) { self.verifier = verifier; self.state = state }

        public static func make() throws -> PKCE { PKCE(verifier: try random(), state: try random()) }
    }

    /// RFC 7636 S256: base64url(SHA-256(verifier)) without padding.
    public static func challenge(for verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    /// `GET /oauth/authorize` with the code flow and PKCE.
    public static func authorizeURL(instance: String, app: MastodonApp, pkce: PKCE) -> URL {
        var c = URLComponents(url: url(instance, "/oauth/authorize"), resolvingAgainstBaseURL: false)!
        c.queryItems = [
            URLQueryItem(name: "client_id", value: app.clientID),
            URLQueryItem(name: "redirect_uri", value: app.redirectURI),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: scopes.joined(separator: " ")),
            URLQueryItem(name: "state", value: pkce.state),
            URLQueryItem(name: "code_challenge", value: pkce.challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url!
    }

    /// The code in the callback, after checking it came back to our redirect with our state.
    public static func code(from callback: URL, state: String) throws -> String {
        guard let c = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              let expected = URLComponents(string: redirectURI),
              c.scheme?.lowercased() == expected.scheme, c.host == expected.host else { throw MastodonSignInError.mismatch }
        let q = c.queryItems ?? []
        guard q.filter({ $0.name == "state" }).map(\.value) == [state] else { throw MastodonSignInError.mismatch }
        if q.contains(where: { $0.name == "error" }) { throw MastodonSignInError.denied }
        guard let code = q.first(where: { $0.name == "code" })?.value, !code.isEmpty else { throw MastodonSignInError.mismatch }
        return code
    }

    /// `POST /oauth/token`: the code for a token. The verifier is sent too; servers before 4.3 ignore it.
    public static func tokenRequest(instance: String, app: MastodonApp, code: String, verifier: String) -> ConnectionHTTPRequest {
        .form(url(instance, "/oauth/token"), [
            ("grant_type", "authorization_code"), ("code", code), ("client_id", app.clientID),
            ("client_secret", app.clientSecret), ("redirect_uri", app.redirectURI), ("code_verifier", verifier),
            ("scope", scopes.joined(separator: " ")),
        ])
    }

    public static func accessToken(from data: Data) throws -> String {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = o["access_token"] as? String, !token.isEmpty,
              !token.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0) }),
              ((o["token_type"] as? String)?.lowercased() ?? "bearer") == "bearer" else {
            throw SourceImportError.unreadable("no access token")
        }
        return token
    }

    /// `POST /oauth/revoke`.
    public static func revokeRequest(instance: String, app: MastodonApp, token: String) -> ConnectionHTTPRequest {
        .form(url(instance, "/oauth/revoke"), [("client_id", app.clientID), ("client_secret", app.clientSecret), ("token", token)])
    }

    public static func verifyCredentialsURL(instance: String) -> URL { url(instance, "/api/v1/accounts/verify_credentials") }

    public static func authorised(_ token: String) -> [String: String] {
        ["Accept": "application/json", "Authorization": "Bearer \(token)"]
    }

    /// The signed-in account from `verify_credentials`.
    public static func connection(from data: Data, instance: String, now: Date) throws -> MastodonConnection {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = (o["id"] as? String) ?? (o["id"] as? NSNumber)?.stringValue,
              let user = (o["username"] as? String) ?? (o["acct"] as? String)?.split(separator: "@").first.map(String.init),
              MastodonAddress.valid(user: user) else {
            throw SourceImportError.unreadable("no account")
        }
        let name = ((o["display_name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return MastodonConnection(user: user, instance: instance, accountID: id, displayName: name,
                                  followingCount: (o["following_count"] as? NSNumber)?.intValue ?? 0, signedInAt: now)
    }

    static func random() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw MastodonSignInError.keychain }
        return base64URL(Data(bytes))
    }

    static func base64URL(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

// MARK: - The Keychain

/// Mastodon's secrets in the app's Keychain service: each server's registration and the signed-in account's token.
/// Item names are listed in Settings → Your data; values never leave this type except to the request that needs them.
public struct MastodonKeychain: Sendable {
    public let secrets: any SecretWriting
    public init(secrets: any SecretWriting) { self.secrets = secrets }

    public static func appAccount(instance: String) -> String { "mastodon.app.\(instance)" }
    public static func tokenAccount(_ c: MastodonConnection) -> String { "oauth.mastodon.\(c.user)@\(c.instance)" }

    public func app(instance: String) -> MastodonApp? {
        guard let s = (try? secrets.get(Self.appAccount(instance: instance))) ?? nil else { return nil }
        return try? JSONDecoder().decode(MastodonApp.self, from: Data(s.utf8))
    }

    public func save(_ app: MastodonApp, instance: String) throws {
        guard let data = try? JSONEncoder().encode(app) else { throw MastodonSignInError.keychain }
        do { try secrets.set(String(decoding: data, as: UTF8.self), for: Self.appAccount(instance: instance)) } catch { throw MastodonSignInError.keychain }
    }

    public func forgetApp(instance: String) { try? secrets.delete(Self.appAccount(instance: instance)) }

    public func token(_ c: MastodonConnection) -> String? {
        ((try? secrets.get(Self.tokenAccount(c))) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
    }

    public func save(token: String, for c: MastodonConnection) throws {
        do { try secrets.set(token, for: Self.tokenAccount(c)) } catch { throw MastodonSignInError.keychain }
    }

    public func deleteToken(_ c: MastodonConnection) { try? secrets.delete(Self.tokenAccount(c)) }
}

// MARK: - Signing in and reading

public struct MastodonSignIn: Sendable {
    public var http: any ConnectionHTTP
    public var keychain: MastodonKeychain
    public var webAuth: MastodonWebAuth?
    public var now: @Sendable () -> Date

    public init(http: any ConnectionHTTP, keychain: MastodonKeychain, webAuth: MastodonWebAuth?, now: @escaping @Sendable () -> Date = { Date() }) {
        self.http = http; self.keychain = keychain; self.webAuth = webAuth; self.now = now
    }

    /// This server's registration: from the Keychain, or registered now and kept.
    func app(_ instance: String) async throws -> MastodonApp {
        if let app = keychain.app(instance: instance), app.redirectURI == MastodonOAuth.redirectURI { return app }
        let r = try await http.send(MastodonOAuth.registrationRequest(instance: instance))
        if r.status == 404 || r.status == 405 { throw MastodonSignInError.notMastodon(instance) }
        guard (200..<300).contains(r.status) else { throw MastodonSignInError.refused(host: instance, status: r.status) }
        let app: MastodonApp
        do { app = try MastodonOAuth.app(from: r.data) } catch { throw MastodonSignInError.notMastodon(instance) }
        try keychain.save(app, instance: instance)
        return app
    }

    /// Registers if needed, opens the server's sign-in page, exchanges the code and keeps the token. Returns who
    /// signed in (which may be another account than the one typed: the server decides).
    public func signIn(_ account: MastodonAddress.Account) async throws -> MastodonConnection {
        guard let webAuth else { throw MastodonSignInError.unavailable }
        let instance = account.instance
        let app = try await app(instance)
        let pkce = try MastodonOAuth.PKCE.make()
        let callback = try await webAuth(MastodonOAuth.authorizeURL(instance: instance, app: app, pkce: pkce), MastodonOAuth.callbackScheme)
        try Task.checkCancellation()
        let code = try MastodonOAuth.code(from: callback, state: pkce.state)
        let r = try await http.send(MastodonOAuth.tokenRequest(instance: instance, app: app, code: code, verifier: pkce.verifier))
        if r.status == 401 || r.status == 400 {
            // The server no longer knows this registration (or the code went stale): register afresh next time.
            keychain.forgetApp(instance: instance)
            throw MastodonSignInError.refused(host: instance, status: r.status)
        }
        guard (200..<300).contains(r.status) else { throw MastodonSignInError.refused(host: instance, status: r.status) }
        let token = try MastodonOAuth.accessToken(from: r.data)
        let connection: MastodonConnection
        do {
            connection = try await verify(instance: instance, token: token)
        } catch {
            _ = try? await http.send(MastodonOAuth.revokeRequest(instance: instance, app: app, token: token))
            throw error
        }
        try keychain.save(token: token, for: connection)
        return connection
    }

    func verify(instance: String, token: String) async throws -> MastodonConnection {
        let r = try await http.get(MastodonOAuth.verifyCredentialsURL(instance: instance), headers: MastodonOAuth.authorised(token))
        if r.status == 401 || r.status == 403 { throw SourceImportError.signedOut("@…@\(instance)") }
        guard (200..<300).contains(r.status) else { throw SourceImportError.refused(host: instance, status: r.status) }
        return try MastodonOAuth.connection(from: r.data, instance: instance, now: now())
    }

    /// Who the signed-in account follows, read with its token (private lists included), and the account as it is now.
    public func following(_ c: MastodonConnection) async throws -> (connection: MastodonConnection, follows: [SourceCandidate]) {
        guard let token = keychain.token(c) else { throw SourceImportError.signedOut(c.handle) }
        var fresh: MastodonConnection
        do { fresh = try await verify(instance: c.instance, token: token) } catch SourceImportError.signedOut { throw SourceImportError.signedOut(c.handle) }
        fresh.imported = c.imported
        fresh.signedInAt = c.signedInAt
        let list = try await MastodonFollowing.pages(instance: c.instance, id: fresh.accountID, handle: c.handle,
                                                     followingCount: fresh.followingCount, headers: MastodonOAuth.authorised(token), http: http)
        return (fresh, list)
    }

    /// Revokes the token on the server when it can (best effort), then always deletes it here.
    public func signOut(_ c: MastodonConnection) async {
        if let token = keychain.token(c), let app = keychain.app(instance: c.instance) {
            _ = try? await http.send(MastodonOAuth.revokeRequest(instance: c.instance, app: app, token: token))
        }
        keychain.deleteToken(c)
    }
}
