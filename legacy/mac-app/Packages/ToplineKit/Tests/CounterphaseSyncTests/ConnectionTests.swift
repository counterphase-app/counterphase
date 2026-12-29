// Settings → iPhone → Connection (4 December 2026): iCloud, Direct, or Both. The composite transport prefers a reachable
// direct path and falls back to iCloud; both paths carry the same records with the same ids, so an action that travels
// both ways is applied once. The direct transport is a loopback here; the real one (CounterphaseSyncDirect) is a stub.

import Testing
import Foundation
import CryptoKit
import Network
@testable import CounterphaseSync
@testable import CounterphaseSyncDirect

@Suite struct ConnectionTests {
    @Test func iCloudIsTheDefaultAndEachModeSaysWhatItDoes() {
        #expect(CompanionConnection.default == .iCloud)
        #expect(CompanionConnection.allCases.map(\.title) == ["iCloud", "Direct (same network or Tailscale)",
                                                              "Both: direct when reachable, iCloud otherwise"])
        #expect(CompanionConnection.allCases.allSatisfy { !$0.help.isEmpty })
    }

    @Test func tailscaleHostsAreRecognised() {
        #expect(DirectRoute.forHost("macbook.tail1234.ts.net") == .tailscale)
        #expect(DirectRoute.forHost("MacBook.Tail1234.TS.net.") == .tailscale)
        #expect(DirectRoute.forHost("100.101.2.3") == .tailscale)
        #expect(DirectRoute.forHost("100.128.0.1") == .manualHost)      // outside 100.64.0.0/10
        #expect(DirectRoute.forHost("192.168.1.20") == .manualHost)
        #expect(DirectRoute.forHost("studio.local") == .manualHost)
    }

    @Test func theStatusLineIsPlain() async {
        let lan = LoopbackDirectTransport(route: .localNetwork)
        let cloud = MemorySyncTransport()
        #expect(await CompositeSyncTransport(mode: .both, direct: lan, cloud: cloud).status().line == "Connected directly on this network")
        await lan.setRoute(.tailscale)
        #expect(await CompositeSyncTransport(mode: .direct, direct: lan, cloud: cloud).status().line == "Connected directly via Tailscale")
        #expect(await CompositeSyncTransport(mode: .iCloud, direct: lan, cloud: cloud).status().line == "Using iCloud")
        await lan.setRoute(nil)
        #expect(await CompositeSyncTransport(mode: .both, direct: lan, cloud: cloud).status().line == "Using iCloud")
        #expect(await CompositeSyncTransport(mode: .direct, direct: lan, cloud: cloud).status().line
                == "Not connected: no direct connection right now")
    }

    @Test func bothPrefersDirectAndFallsBackToICloud() async throws {
        let ring = SyncKeyring.generate()
        let lan = LoopbackDirectTransport(route: .localNetwork)
        let cloud = MemorySyncTransport()
        let both = CompositeSyncTransport(mode: .both, direct: lan, cloud: cloud)
        let a = intent(.archive), b = intent(.show)
        try await both.publish(a, ring: ring)
        #expect(await both.lastPath == .direct(.localNetwork))
        #expect(try await lan.store.list(.actionIntent).map(\.recordID) == [a.recordID])
        #expect(try await cloud.list(.actionIntent).isEmpty)

        await lan.setRoute(nil)                                     // the Mac went out of reach
        try await both.publish(b, ring: ring)
        #expect(await both.lastPath == .cloud(name: "iCloud"))
        #expect(try await cloud.list(.actionIntent).map(\.recordID) == [b.recordID])
    }

    @Test func iCloudModeNeverUsesDirectAndDirectModeNeverUsesICloud() async throws {
        let ring = SyncKeyring.generate()
        let lan = LoopbackDirectTransport(route: .tailscale)
        let cloud = MemorySyncTransport()
        try await CompositeSyncTransport(mode: .iCloud, direct: lan, cloud: cloud).publish(intent(.archive), ring: ring)
        #expect(try await lan.store.list(.actionIntent).isEmpty)
        #expect(try await cloud.list(.actionIntent).count == 1)

        let directOnly = CompositeSyncTransport(mode: .direct, direct: lan, cloud: cloud)
        try await directOnly.publish(intent(.show), ring: ring)
        #expect(try await lan.store.list(.actionIntent).count == 1)
        #expect(try await cloud.list(.actionIntent).count == 1)       // unchanged
        await lan.setRoute(nil)
        await #expect(throws: TransportError.self) { try await directOnly.publish(intent(.holdBack), ring: ring) }
        await #expect(throws: TransportError.self) { try await directOnly.list(.actionIntent) }
    }

    @Test func anActionThatArrivesBothWaysIsAppliedOnce() async throws {
        let ring = SyncKeyring.generate()
        let lan = LoopbackDirectTransport(route: .localNetwork)
        let cloud = MemorySyncTransport()
        let a = intent(.archive)
        // The phone sent it directly, then (unsure it arrived) through iCloud as well.
        try await lan.publish(a, ring: ring, at: t0)
        try await cloud.publish(a, ring: ring, at: t0.addingTimeInterval(2))
        let mac = CompositeSyncTransport(mode: .both, direct: lan, cloud: cloud)
        #expect(try await mac.list(.actionIntent).count == 1)       // one record, the later copy
        let handler = CountingHandler()
        let report = try await IntentProcessor(transport: mac, handler: handler).drain(ring: ring, now: t0)
        #expect(report.acks.map(\.outcome) == [.applied])
        #expect(handler.applied.map(\.id) == [a.id])
        // Cleared from both paths.
        #expect(try await lan.store.list(.actionIntent).isEmpty)
        #expect(try await cloud.list(.actionIntent).isEmpty)
    }

    @Test func aCopyThatTurnsUpLaterOnTheOtherPathIsADuplicate() async throws {
        let ring = SyncKeyring.generate()
        let lan = LoopbackDirectTransport(route: .tailscale)
        let cloud = MemorySyncTransport()
        let mac = CompositeSyncTransport(mode: .both, direct: lan, cloud: cloud)
        let handler = CountingHandler()
        let processor = IntentProcessor(transport: mac, handler: handler)
        let a = intent(.later(until: t0.addingTimeInterval(3600)))
        try await lan.publish(a, ring: ring)
        _ = try await processor.drain(ring: ring, now: t0)
        // iCloud delivers the phone's fallback copy minutes later, with the direct path gone.
        await lan.setRoute(nil)
        try await cloud.publish(a, ring: ring)
        let late = try await processor.drain(ring: ring, now: t0.addingTimeInterval(300))
        #expect(late.acks.map(\.outcome) == [.duplicate])
        #expect(handler.applied.count == 1)
    }

    @Test func theNewerSnapshotWinsAcrossPaths() async throws {
        let ring = SyncKeyring.generate()
        let lan = LoopbackDirectTransport(route: .localNetwork)
        let cloud = MemorySyncTransport()
        try await cloud.publish(sampleBrief(at: t0, greeting: "Older"), ring: ring, at: t0)
        try await lan.publish(sampleBrief(at: t0.addingTimeInterval(60), greeting: "Newer"), ring: ring, at: t0.addingTimeInterval(60))
        let phone = CompositeSyncTransport(mode: .both, direct: lan, cloud: cloud)
        #expect(try await phone.read(BriefSnapshot.self, id: "current", ring: ring)?.greeting == "Newer")
        // And the Mac will not overwrite it with an older compose, whichever path it writes to.
        #expect(try await SnapshotRule.publish(sampleBrief(at: t0.addingTimeInterval(30)), to: phone, ring: ring) == false)
    }
}

@Suite struct DirectStubTests {
    @Test func thePreSharedKeyIsDerivedNotReused() {
        let ring = SyncKeyring.generate()
        let psk = DirectSyncTransport.pskData(ring.current)
        #expect(psk.count == 32)
        #expect(psk == DirectSyncTransport.pskData(ring.current))
        #expect(psk != ring.current.key.withUnsafeBytes { Data($0) })
        let next = ring.rotated()
        #expect(DirectSyncTransport.pskData(next.current) != psk)
        #expect(String(decoding: DirectSyncTransport.pskIdentity(next.current), as: UTF8.self) == "counterphase-v2")
    }

    @Test func endpointsNameTheirRoute() {
        #expect(DirectSyncTransport.Endpoint.discovered.route == .localNetwork)
        #expect(DirectSyncTransport.Endpoint.host("macbook.tail1234.ts.net").route == .tailscale)
        #expect(DirectSyncTransport.Endpoint.host("192.168.1.20").route == .manualHost)
        #expect(DirectSyncTransport.bonjourType == "_counterphase._tcp")
    }

    @Test func theStubIsNeverReachableSoBothFallsBack() async throws {
        let ring = SyncKeyring.generate()
        let stub = DirectSyncTransport(endpoint: .discovered, ring: ring)
        #expect(throws: TransportError.unavailable("Direct sync requires TLS 1.3 ECDHE-PSK")) {
            _ = try DirectSyncTransport.parameters(for: ring.current)
        }
        #expect(await stub.reachableRoute() == nil)
        let cloud = MemorySyncTransport()
        let both = CompositeSyncTransport(mode: .both, direct: stub, cloud: cloud)
        try await both.publish(intent(.archive), ring: ring)
        #expect(await both.lastPath == .cloud(name: "iCloud"))
    }
}
