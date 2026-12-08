// The base URL rule for agent connections: the hosted-model rule (https anywhere, plain http only to loopback), plus
// no credentials, query or fragment in the address. The token's Keychain account is bound to the normalised URL.

import Foundation
import CounterphaseModels

public enum DispatchEndpoint {
    public enum Problem: Error, Sendable, Hashable {
        case empty
        case unreadable
        /// Not http or https.
        case scheme
        /// Plain http to something other than this Mac.
        case insecure(host: String)
        /// user:password@ in the address.
        case credentials
        case queryOrFragment
    }

    /// "https://Hermes.example.ts.net:443/p/home/" → "https://hermes.example.ts.net/p/home".
    public static func normalise(_ text: String) -> Result<URL, Problem> {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return .failure(.empty) }
        guard let url = URL(string: t), let scheme = url.scheme?.lowercased() else { return .failure(.unreadable) }
        guard scheme == "https" || scheme == "http" else { return .failure(.scheme) }
        guard let origin = Origin(url) else { return .failure(.unreadable) }
        if url.user != nil || url.password != nil { return .failure(.credentials) }
        if url.query != nil || url.fragment != nil { return .failure(.queryOrFragment) }
        guard Origin.allowsEndpoint(url) else { return .failure(.insecure(host: origin.host)) }
        var path = url.path(percentEncoded: true)
        while path.hasSuffix("/") { path.removeLast() }
        guard let out = URL(string: origin.description + path) else { return .failure(.unreadable) }
        return .success(out)
    }

    public static func keychainAccount(id: String, base: URL) -> String { "agent-dispatch.\(id)@\(base.absoluteString)" }

    public static func message(_ p: Problem) -> String {
        switch p {
        case .empty: "Enter the agent's address."
        case .unreadable: "That address could not be read."
        case .scheme: "Use an https address."
        case .insecure(let host): "Plain http only works on this Mac. Use https for \(host), for example through tailscale serve."
        case .credentials: "Leave the user name and password out of the address; the key goes in its own field."
        case .queryOrFragment: "Leave out anything after ? or # in the address."
        }
    }
}
