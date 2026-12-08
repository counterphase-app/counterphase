// How the phone and the Mac reach each other (owner, 4 December 2026): iCloud (the default, always there; also the
// backup and outbox when the two cannot see each other), Direct (the local network or the owner's own Tailscale tailnet,
// instant when reachable), or Both (direct when reachable, iCloud otherwise). Both paths carry the same sealed records
// with the same ids, and the Mac applies each intent once by its idempotency id, so running both is safe.

import Foundation

/// Settings → iPhone → Connection.
public enum CompanionConnection: String, Codable, Sendable, CaseIterable, Identifiable {
    case iCloud, direct, both

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .iCloud: "iCloud"
        case .direct: "Direct (same network or Tailscale)"
        case .both: "Both: direct when reachable, iCloud otherwise"
        }
    }

    /// The hover text.
    public var help: String {
        switch self {
        case .iCloud: "Through your own iCloud, sealed with a key only your devices have. Works anywhere; a little slower."
        case .direct: "Straight from your iPhone to this Mac, on the same Wi-Fi or across your own Tailscale. Instant, but only while the Mac is reachable."
        case .both: "Direct whenever the Mac is reachable, iCloud the rest of the time. Nothing is applied twice."
        }
    }

    public static let `default` = CompanionConnection.iCloud
}

/// Which direct route answered, for the status line.
public enum DirectRoute: String, Codable, Sendable, Equatable {
    /// Found with Bonjour on the same network.
    case localNetwork
    /// A tailnet address (100.64.0.0/10 or a `.ts.net` MagicDNS name).
    case tailscale
    /// A host the owner typed in.
    case manualHost

    public var phrase: String {
        switch self {
        case .localNetwork: "on this network"
        case .tailscale: "via Tailscale"
        case .manualHost: "to the host you entered"
        }
    }

    /// A typed host is Tailscale when it is a MagicDNS name or in Tailscale's address range.
    public static func forHost(_ host: String) -> DirectRoute {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        if h.hasSuffix(".ts.net") { return .tailscale }
        let parts = h.split(separator: ".").compactMap { Int($0) }
        if parts.count == 4, parts[0] == 100, (64...127).contains(parts[1]) { return .tailscale }
        return .manualHost
    }
}

/// A transport that can say whether it can be reached right now. The direct transport is one; iCloud counts as always
/// reachable (CloudKit queues while offline).
public protocol ReachableTransport: SyncTransport {
    func reachableRoute() async -> DirectRoute?
}

/// The plain status line under Settings → iPhone.
public enum ConnectionStatus: Sendable, Equatable {
    case direct(DirectRoute)
    case cloud(name: String)
    case waiting(String)

    public var line: String {
        switch self {
        case .direct(let r): "Connected directly \(r.phrase)"
        case .cloud(let name): "Using \(name)"
        case .waiting(let why): why
        }
    }
}

/// The transport the bridge and the phone use: direct first when the mode allows and it is reachable, iCloud otherwise.
/// Lists merge both paths and drop duplicates by kind and id (the later `sealedAt` wins); deletes go to both, so an
/// intent that travelled both ways is cleared from both once acknowledged.
public actor CompositeSyncTransport: ObservableTransport, ConditionalTransport {
    public nonisolated let mode: CompanionConnection
    let direct: (any ReachableTransport)?
    let cloud: (any SyncTransport)?
    /// What the status line calls the cloud path: "iCloud", or in phase 0 the developer folder that stands in for it.
    let cloudName: String
    /// Where the last write went (tests, Settings).
    public private(set) var lastPath: ConnectionStatus?

    public init(mode: CompanionConnection, direct: (any ReachableTransport)?, cloud: (any SyncTransport)?, cloudName: String = "iCloud") {
        self.mode = mode
        self.direct = mode == .iCloud ? nil : direct
        self.cloud = mode == .direct ? nil : cloud
        self.cloudName = cloudName
    }

    /// The direct transport when it may be used and answers.
    func reachableDirect() async -> (any ReachableTransport, DirectRoute)? {
        guard let direct, let route = await direct.reachableRoute() else { return nil }
        return (direct, route)
    }

    public func status() async -> ConnectionStatus {
        if let (_, route) = await reachableDirect() { return .direct(route) }
        if cloud != nil { return .cloud(name: cloudName) }
        return .waiting(mode == .direct ? "Not connected: no direct connection right now" : "Not set up yet")
    }

    public func put(_ envelope: Envelope) async throws {
        if let (d, route) = await reachableDirect() {
            do {
                try await d.put(envelope)
                lastPath = .direct(route)
                return
            } catch {
                guard cloud != nil else { throw error }       // Direct only: say so; Both: fall back below
            }
        }
        guard let cloud else { throw TransportError.unavailable("Your Mac is not reachable directly") }
        try await cloud.put(envelope)
        lastPath = .cloud(name: cloudName)
    }

    public func list(_ kind: RecordKind) async throws -> [Envelope] {
        var byID: [String: Envelope] = [:]
        var reached = false
        if let (d, _) = await reachableDirect(), let found = try? await d.list(kind) {
            reached = true
            for e in found { byID[e.recordID] = e }
        }
        if let cloud {
            let found: [Envelope]
            if reached { found = (try? await cloud.list(kind)) ?? [] } else { found = try await cloud.list(kind) }
            for e in found where (byID[e.recordID]?.sealedAt ?? .distantPast) < e.sealedAt { byID[e.recordID] = e }
        } else if !reached {
            throw TransportError.unavailable("Your Mac is not reachable directly")
        }
        return byID.values.sorted { ($0.sealedAt, $0.recordID) < ($1.sealedAt, $1.recordID) }
    }

    public func get(_ kind: RecordKind, id: String) async throws -> Envelope? {
        try await list(kind).first { $0.recordID == id }
    }

    public func delete(_ kind: RecordKind, id: String) async throws {
        var failure: (any Error)?
        if let (d, _) = await reachableDirect() {
            do { try await d.delete(kind, id: id) } catch { failure = error }
        }
        if let cloud {
            do { try await cloud.delete(kind, id: id) } catch { failure = error }
        }
        if let failure, cloud == nil || direct == nil { throw failure }
    }

    /// The claim and the withdrawal go to the cloud path, the one place both devices can always reach; the direct path
    /// has no conditional save until slice 12.
    public func transition(_ id: String, to state: IntentState, by device: String) async throws -> IntentStamp {
        if let cloud = cloud as? any ConditionalTransport { return try await cloud.transition(id, to: state, by: device) }
        if let (d, _) = await reachableDirect(), let direct = d as? any ConditionalTransport {
            return try await direct.transition(id, to: state, by: device)
        }
        throw TransportError.unavailable("This connection cannot confirm a claim")
    }

    /// Changes from the cloud path (the direct path reports none yet).
    public func changes() async -> AsyncStream<Set<RecordKind>> {
        if let cloud = cloud as? any ObservableTransport { return await cloud.changes() }
        return AsyncStream { $0.finish() }
    }
}

/// A direct transport for tests and previews: a memory transport with a switch for reachability.
public actor LoopbackDirectTransport: ReachableTransport {
    public let store = MemorySyncTransport()
    public var route: DirectRoute?

    public init(route: DirectRoute? = .localNetwork) { self.route = route }

    public func setRoute(_ r: DirectRoute?) { route = r }
    public func reachableRoute() async -> DirectRoute? { route }

    func ready() throws { guard route != nil else { throw TransportError.unavailable("Not reachable") } }
    public func put(_ envelope: Envelope) async throws { try ready(); try await store.put(envelope) }
    public func list(_ kind: RecordKind) async throws -> [Envelope] { try ready(); return try await store.list(kind) }
    public func get(_ kind: RecordKind, id: String) async throws -> Envelope? { try ready(); return try await store.get(kind, id: id) }
    public func delete(_ kind: RecordKind, id: String) async throws { try ready(); try await store.delete(kind, id: id) }
}
