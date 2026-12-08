// Opt-in Signed-in sites (0.1.1): by default Counterphase's in-app reader web views use an ephemeral
// non-persistent WKWebsiteDataStore (zero cookies kept). When the user explicitly enables "Keep signed in" for a
// subscribed site (e.g. ft.com, economist.com, substack.com), that site gets its own isolated persistent
// WKWebsiteDataStore (keyed by a stable UUID derived from the site's registrable host), so cookies are never shared
// across sites and can be cleared per site with one click.

import Foundation
import CryptoKit
#if os(macOS)
import AppKit
import WebKit
#endif

@MainActor @Observable
public final class SignedInSitesStore {
    public static let shared = SignedInSitesStore()

    private let defaults: UserDefaults
    static let key = "counterphase.signedInSites.v1"

    /// Registrable hosts (lower-cased) the user opted into keeping signed in.
    public private(set) var hosts: [String]

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let saved = defaults.stringArray(forKey: Self.key) ?? []
        self.hosts = Array(Set(saved.map(Self.normalise))).filter { !$0.isEmpty }.sorted()
    }

    /// Normalises a URL or raw host string to a clean lower-case host without leading `www.`.
    public static func normalise(_ raw: String) -> String {
        var h = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let url = URL(string: h), let parsed = url.host(percentEncoded: false) {
            h = parsed.lowercased()
        }
        if h.hasPrefix("www.") { h = String(h.dropFirst(4)) }
        return h
    }

    public static func host(for url: URL) -> String? {
        guard let h = url.host(percentEncoded: false), !h.isEmpty else { return nil }
        return normalise(h)
    }

    public func isEnabled(for url: URL) -> Bool {
        guard let host = Self.host(for: url) else { return false }
        return hosts.contains(host)
    }

    public func isEnabled(host: String) -> Bool {
        hosts.contains(Self.normalise(host))
    }

    public func enable(for url: URL) {
        guard let host = Self.host(for: url) else { return }
        enable(host: host)
    }

    public func enable(host raw: String) {
        let host = Self.normalise(raw)
        guard !host.isEmpty, !hosts.contains(host) else { return }
        hosts.append(host)
        hosts.sort()
        persist()
    }

    public func disable(for url: URL) {
        guard let host = Self.host(for: url) else { return }
        disable(host: host)
    }

    public func disable(host raw: String) {
        let host = Self.normalise(raw)
        guard let idx = hosts.firstIndex(of: host) else { return }
        hosts.remove(at: idx)
        persist()
        #if os(macOS)
        if NSApp != nil {
            let id = Self.storeIdentifier(for: host)
            Task {
                try? await WKWebsiteDataStore.remove(forIdentifier: id)
            }
        }
        #endif
    }

    private func persist() {
        defaults.set(hosts, forKey: Self.key)
    }

    /// Deterministic UUIDv5-style identifier per host so each signed-in site gets its own isolated WKWebsiteDataStore.
    public static func storeIdentifier(for rawHost: String) -> UUID {
        let host = normalise(rawHost)
        let digest = SHA256.hash(data: Data(("counterphase.site:" + host).utf8))
        var bytes = Array(digest.prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    #if os(macOS)
    /// Returns an isolated persistent data store when the site is opted in, otherwise `.nonPersistent()`.
    public func dataStore(for url: URL) -> WKWebsiteDataStore {
        guard let host = Self.host(for: url), hosts.contains(host) else {
            return .nonPersistent()
        }
        return WKWebsiteDataStore(forIdentifier: Self.storeIdentifier(for: host))
    }
    #endif
}
