// ⚠️ STUB. NOT ENABLED. The Mac listening on the network needs the owner's decision and the `network.server`
// entitlement (the Mac has no listener today; docs/proposals/2026-12-03-agent-setup.md). ⚠️
//
// The direct path between the iPhone and the Mac: Network.framework over the local network or the owner's own Tailscale
// tailnet (never an embedded Tailscale). The Mac listens and advertises `_counterphase._tcp` with Bonjour; the phone
// browses for it, or connects to a host the owner typed (a MagicDNS name such as `macbook.tail1234.ts.net`).
// Direct TLS parameters stay disabled until TLS 1.3 ECDHE-PSK is available. Records will still be sealed as on every
// other path. The endpoint and PSK derivation are ready; there is no listener, browser or framing yet.
// docs/ios-companion.md → Connection.

import Foundation
import CryptoKit
import Network
import CounterphaseSync

public actor DirectSyncTransport: ReachableTransport {
    public static let bonjourType = "_counterphase._tcp"
    public static let defaultPort: UInt16 = 47_310

    /// Where to find the Mac.
    public enum Endpoint: Sendable, Equatable {
        /// Bonjour on the same network.
        case discovered
        /// A host the owner typed: an address or a MagicDNS name.
        case host(String, port: UInt16 = DirectSyncTransport.defaultPort)

        public var route: DirectRoute {
            switch self {
            case .discovered: .localNetwork
            case .host(let h, _): DirectRoute.forHost(h)
            }
        }
    }

    public let endpoint: Endpoint
    let ring: SyncKeyring

    public init(endpoint: Endpoint, ring: SyncKeyring) {
        self.endpoint = endpoint
        self.ring = ring
    }

    // MARK: Keys and TLS

    /// The TLS pre-shared key for a key version: HKDF-SHA256 of the sealing key with a fixed label.
    public static func pskData(_ key: SyncKey) -> Data {
        let derived = HKDF<SHA256>.deriveKey(inputKeyMaterial: key.key, salt: Data("counterphase-direct".utf8),
                                             info: Data("tls-psk v\(key.version)".utf8), outputByteCount: 32)
        return derived.withUnsafeBytes { Data($0) }
    }

    /// The PSK identity names the key version, so either side can pick the matching key after a rotation.
    public static func pskIdentity(_ key: SyncKey) -> Data { Data("counterphase-v\(key.version)".utf8) }

    /// Fail closed for both listener and client until the transport can negotiate TLS 1.3 ECDHE-PSK.
    public static func parameters(for _: SyncKey) throws -> NWParameters {
        throw TransportError.unavailable("Direct sync requires TLS 1.3 ECDHE-PSK")
    }

    // MARK: ReachableTransport (stub)

    public func reachableRoute() async -> DirectRoute? { nil }

    static let notYet = TransportError.unavailable("The direct connection is not built yet")
    public func put(_ envelope: Envelope) async throws { throw Self.notYet }
    public func list(_ kind: RecordKind) async throws -> [Envelope] { throw Self.notYet }
    public func get(_ kind: RecordKind, id: String) async throws -> Envelope? { throw Self.notYet }
    public func delete(_ kind: RecordKind, id: String) async throws { throw Self.notYet }
}
