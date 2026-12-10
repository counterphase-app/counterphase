// Bluesky sign-in with an app password (9 December 2026). Reading stays public (follows, threads); signing in is only
// for replying. The handle and an app password go once to Bluesky's entryway (`com.atproto.server.createSession`);
// the password itself is never kept. The session's access and refresh tokens live in the Keychain only, and every
// later request goes to the account's own PDS (from the DID document the session returns). An expired access token is
// refreshed once (`refreshSession`); only a refresh refused as `ExpiredToken`/`InvalidToken` means signed out (the
// tokens and the stored connection go). A busy or failing server (429, 5xx, no answer) keeps the session for a retry. Sign out deletes the session on the server
// when it can and always here.
//
// Accounts on a self-hosted PDS sign in through their own host only when it is the entryway; that is left for later.

import Foundation
import CounterphaseStore

/// Who is signed in to Bluesky, without any secret: kept in the store.
public struct BlueskyConnection: Codable, Sendable, Equatable {
    public var handle: String
    public var did: String
    /// The account's PDS host, where writes go ("morel.us-east.host.bsky.network").
    public var pds: String
    public var signedInAt: Date
    /// How many follows Counterphase has added through this sign-in.
    public var imported: Int

    public init(handle: String, did: String, pds: String, signedInAt: Date, imported: Int = 0) {
        self.handle = handle; self.did = did; self.pds = pds; self.signedInAt = signedInAt; self.imported = imported
    }

    /// "@ada.bsky.social".
    public var at: String { "@" + handle }

    public var line: String {
        "Signed in as \(at)" + (imported > 0 ? " · \(imported) \(imported == 1 ? "follow" : "follows") imported" : "")
    }

    static let settingKey = "social.bluesky.connection"

    public static func load(from store: CounterphaseStore) -> BlueskyConnection? {
        try? store.setting(settingKey, as: BlueskyConnection.self)
    }

    public static func save(_ c: BlueskyConnection?, to store: CounterphaseStore) throws {
        if let c { try store.setSetting(settingKey, json: c) } else { try store.setSetting(settingKey, nil) }
    }

    public static func recordImported(_ n: Int, account handle: String, in store: CounterphaseStore) {
        guard n > 0, var c = load(from: store), c.at == handle else { return }
        c.imported += n
        try? save(c, to: store)
    }
}

/// A session's tokens. Secret: kept in the Keychain only.
public struct BlueskyTokens: Codable, Sendable, Equatable {
    public var access: String
    public var refresh: String
    public init(access: String, refresh: String) { self.access = access; self.refresh = refresh }
}

public enum BlueskySignInError: Error, Equatable, Sendable, CustomStringConvertible {
    case wrongPassword
    case notAnAppPassword
    case refused(status: Int)
    case signedOut(String)
    case keychain

    public var description: String {
        switch self {
        case .wrongPassword: "Bluesky did not accept that handle and app password. Check both and try again."
        case .notAnAppPassword: "Use an app password (Bluesky → Settings → Privacy and security → App passwords), not your account password."
        case .refused(let status): "Bluesky did not answer (HTTP \(status)). Try again in a moment."
        case .signedOut(let who): "\(who)'s Bluesky session ended. Sign in again to reply."
        case .keychain: "The sign-in could not be kept in the Keychain."
        }
    }
}

// MARK: - The protocol, pure

public enum BlueskyAuth {
    /// Where sessions start; the account's own PDS answers everything after.
    public static let entryway = "bsky.social"

    static func xrpc(_ host: String, _ method: String) -> URL { URL(string: "https://\(host)/xrpc/\(method)")! }

    /// "xxxx-xxxx-xxxx-xxxx", as Bluesky's app passwords are.
    public static func looksLikeAppPassword(_ s: String) -> Bool {
        s.trimmingCharacters(in: .whitespaces).range(of: #"^[a-z0-9]{4}(-[a-z0-9]{4}){3}$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    public static func createSessionRequest(identifier: String, password: String) -> ConnectionHTTPRequest {
        .json(xrpc(entryway, "com.atproto.server.createSession"), ["identifier": identifier, "password": password])
    }

    public static func refreshRequest(pds: String, refresh: String) -> ConnectionHTTPRequest {
        ConnectionHTTPRequest(method: "POST", url: xrpc(pds, "com.atproto.server.refreshSession"), headers: bearer(refresh))
    }

    public static func deleteSessionRequest(pds: String, refresh: String) -> ConnectionHTTPRequest {
        ConnectionHTTPRequest(method: "POST", url: xrpc(pds, "com.atproto.server.deleteSession"), headers: bearer(refresh))
    }

    public static func bearer(_ token: String) -> [String: String] {
        ["Accept": "application/json", "Authorization": "Bearer \(token)"]
    }

    /// The account and tokens of a createSession or refreshSession answer.
    public static func session(from data: Data, now: Date, fallbackPDS: String = entryway) throws -> (BlueskyConnection, BlueskyTokens) {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let access = o["accessJwt"] as? String, !access.isEmpty, let refresh = o["refreshJwt"] as? String, !refresh.isEmpty,
              let did = o["did"] as? String, did.hasPrefix("did:"), let handle = o["handle"] as? String else {
            throw SourceImportError.unreadable("no Bluesky session")
        }
        let pds = (o["didDoc"] as? [String: Any]).flatMap(pdsHost) ?? fallbackPDS
        return (BlueskyConnection(handle: handle, did: did, pds: pds, signedInAt: now), BlueskyTokens(access: access, refresh: refresh))
    }

    /// The `#atproto_pds` service host of a DID document, https only.
    public static func pdsHost(_ doc: [String: Any]) -> String? {
        guard let services = doc["service"] as? [[String: Any]] else { return nil }
        for s in services where (s["id"] as? String).map({ $0 == "#atproto_pds" || $0.hasSuffix("#atproto_pds") }) == true {
            if let e = s["serviceEndpoint"] as? String, let u = URL(string: e), u.scheme == "https", let host = u.host(percentEncoded: false) {
                return host.lowercased()
            }
        }
        return nil
    }

    /// An XRPC error name ("ExpiredToken"), when the body has one.
    public static func errorName(_ data: Data) -> String? {
        (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
    }

    static func expired(_ r: ConnectionHTTPResponse) -> Bool {
        r.status == 401 || (r.status == 400 && ["ExpiredToken", "InvalidToken"].contains(errorName(r.data) ?? ""))
    }

    /// A refresh the server refused for good: the refresh token itself is expired or invalid.
    static func sessionEnded(_ r: ConnectionHTTPResponse) -> Bool {
        (r.status == 400 || r.status == 401) && ["ExpiredToken", "InvalidToken"].contains(errorName(r.data) ?? "")
    }
}

extension ConnectionHTTPRequest {
    /// A POST of a JSON object.
    public static func json(_ url: URL, _ object: [String: Any], headers: [String: String] = [:]) -> ConnectionHTTPRequest {
        var h = headers
        h["Content-Type"] = "application/json"
        h["Accept"] = h["Accept"] ?? "application/json"
        let body = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
        return ConnectionHTTPRequest(method: "POST", url: url, headers: h, body: body)
    }

    /// The JSON body, decoded (tests).
    public var jsonBody: [String: Any]? { body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
}

// MARK: - The Keychain

public struct BlueskyKeychain: Sendable {
    public let secrets: any SecretWriting
    public init(secrets: any SecretWriting) { self.secrets = secrets }

    public static func account(_ c: BlueskyConnection) -> String { "bluesky.session.\(c.did)" }

    public func tokens(_ c: BlueskyConnection) -> BlueskyTokens? {
        guard let s = (try? secrets.get(Self.account(c))) ?? nil else { return nil }
        return try? JSONDecoder().decode(BlueskyTokens.self, from: Data(s.utf8))
    }

    public func save(_ t: BlueskyTokens, for c: BlueskyConnection) throws {
        guard let data = try? JSONEncoder().encode(t) else { throw BlueskySignInError.keychain }
        do { try secrets.set(String(decoding: data, as: UTF8.self), for: Self.account(c)) } catch { throw BlueskySignInError.keychain }
    }

    public func delete(_ c: BlueskyConnection) { try? secrets.delete(Self.account(c)) }
}

// MARK: - Signing in and authorised requests

public struct BlueskySignIn: Sendable {
    public var http: any ConnectionHTTP
    public var keychain: BlueskyKeychain
    public var now: @Sendable () -> Date
    /// Where the connection is kept, cleared when the session ends for good (nil: the caller clears it).
    public var store: CounterphaseStore?

    public init(http: any ConnectionHTTP, keychain: BlueskyKeychain, now: @escaping @Sendable () -> Date = { Date() },
                store: CounterphaseStore? = nil) {
        self.http = http; self.keychain = keychain; self.now = now; self.store = store
    }

    /// Starts a session with the handle and an app password; keeps the tokens, never the password.
    public func signIn(handle: String, appPassword: String) async throws -> BlueskyConnection {
        let password = appPassword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard BlueskyAuth.looksLikeAppPassword(password) else { throw BlueskySignInError.notAnAppPassword }
        let r = try await http.send(BlueskyAuth.createSessionRequest(identifier: handle, password: password))
        if r.status == 401 || (r.status == 400 && BlueskyAuth.errorName(r.data) == "AuthenticationRequired") { throw BlueskySignInError.wrongPassword }
        guard (200..<300).contains(r.status) else { throw BlueskySignInError.refused(status: r.status) }
        let (c, tokens) = try BlueskyAuth.session(from: r.data, now: now())
        try keychain.save(tokens, for: c)
        return c
    }

    /// Sends `make(access token)` to the account's PDS; refreshes once when the token expired. A refresh refused as
    /// expired or invalid signs out (tokens and stored connection); any other failure throws `.refused` and keeps both.
    public func send(_ c: BlueskyConnection, _ make: @Sendable (String) -> ConnectionHTTPRequest) async throws -> ConnectionHTTPResponse {
        guard let tokens = keychain.tokens(c) else { throw BlueskySignInError.signedOut(c.at) }
        let first = try await http.send(make(tokens.access))
        guard BlueskyAuth.expired(first) else { return first }
        let refreshed = try await http.send(BlueskyAuth.refreshRequest(pds: c.pds, refresh: tokens.refresh))
        if BlueskyAuth.sessionEnded(refreshed) {
            keychain.delete(c)
            if let store, BlueskyConnection.load(from: store)?.did == c.did { try? BlueskyConnection.save(nil, to: store) }
            throw BlueskySignInError.signedOut(c.at)
        }
        guard (200..<300).contains(refreshed.status),
              let fresh = (try? BlueskyAuth.session(from: refreshed.data, now: now(), fallbackPDS: c.pds))?.1 else {
            throw BlueskySignInError.refused(status: refreshed.status)
        }
        try keychain.save(fresh, for: c)
        let second = try await http.send(make(fresh.access))
        if BlueskyAuth.expired(second) { throw BlueskySignInError.signedOut(c.at) }
        return second
    }

    /// Ends the session on the server when it can (best effort), then always deletes it here.
    public func signOut(_ c: BlueskyConnection) async {
        if let t = keychain.tokens(c) { _ = try? await http.send(BlueskyAuth.deleteSessionRequest(pds: c.pds, refresh: t.refresh)) }
        keychain.delete(c)
    }
}
