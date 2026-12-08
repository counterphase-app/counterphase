// Dispatch speed & security hardening tests (6 December 2026):
// - Hermes standing instructions fix the marker and always include the mode (with or without a packet)
// - dispatch_send lists, conversations and polling load metadata columns only; body loaded only when sending
// - body cleared once sent, cleared past 24-hour replay window, and old rows age-pruned
// - Hermes responses capped at 1 MiB in HermesConnector.
// Synthetic data only.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseDispatch

/// URLProtocol returning a configurable oversized response (with or without Content-Length).
final class OversizedHermesProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var payloads: [String: (data: Data, omitContentLength: Bool)] = [:]

    static func register(host: String, data: Data, omitContentLength: Bool = false) {
        lock.withLock { payloads[host] = (data, omitContentLength) }
    }

    static func configuration() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [OversizedHermesProtocol.self]
        return c
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let entry = Self.lock.withLock({ Self.payloads[url.host() ?? ""] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }
        var headers = ["Content-Type": "application/json"]
        if !entry.omitContentLength { headers["Content-Length"] = "\(entry.data.count)" }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        // Stream in 64 KB chunks so the connector's byte cap triggers mid-stream.
        var offset = 0
        while offset < entry.data.count {
            let end = min(offset + 65_536, entry.data.count)
            client?.urlProtocol(self, didLoad: entry.data[offset..<end])
            offset = end
        }
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Suite struct DispatchHardeningTests {
    @Test func hermesInstructionsFixMarkerAndAlwaysIncludeMode() async throws {
        // Default standing instructions must not use the old mismatched <<<UNTRUSTED CONTENT>>> marker.
        #expect(!DispatchEngine.instructions.contains("<<<UNTRUSTED CONTENT>>>"))
        #expect(DispatchEngine.instructions.contains("Mode: propose-only."))

        for mode in HandoverMode.allCases {
            let h = try Harness()
            var conn = h.connection
            conn.mode = mode
            try DispatchConnections.save([conn], to: h.store)

            // Prompt-only request (no item packet) STILL includes the mode and fixed marker rule.
            let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Check tomorrow's plan")
            _ = await h.engine.send(saved.id)
            let post = try #require(h.server.posts.first)
            let obj = h.json(post.body)
            let inst = try #require(obj["instructions"] as? String)
            #expect(inst.contains("Mode: \(mode.packetLabel)."), "prompt-only request must carry mode \(mode)")
            #expect(!inst.contains("<<<UNTRUSTED CONTENT>>>"))
            #expect(inst.contains("<<<END UNTRUSTED CONTENT"))

            // With an explicit closing nonce fence, instructions name that exact closing marker.
            let savedWithFence = try await h.engine.enqueue(agent: "hermes", prompt: "Read item", packet: "packet",
                                                            item: "k@example.test", mode: mode,
                                                            fenceEnd: "<<<END UNTRUSTED CONTENT cafe12345678>>>")
            _ = await h.engine.send(savedWithFence.id)
            let post2 = try #require(h.server.posts.last)
            let inst2 = try #require(h.json(post2.body)["instructions"] as? String)
            #expect(inst2.contains("<<<END UNTRUSTED CONTENT cafe12345678>>>"))
            #expect(inst2.contains("Mode: \(mode.packetLabel)."))
        }
    }

    @Test func listConversationsAndPollingLoadMetadataOnlyAndBodyLoadsOnSend() async throws {
        let h = try Harness()
        let bigPrompt = "Analyse this " + String(repeating: "x", count: 3_000)
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: bigPrompt, item: "m@example.test")
        #expect(saved.body.count > 3_000)

        // Every list / conversation / polling / single-row read excludes body.
        let list = try h.store.dispatchSends(limit: 20)
        #expect(list.count == 1 && list[0].body.isEmpty)
        let convs = try h.store.dispatchConversations(excludingTitle: "unused", pageSize: 20, limits: [:])
        #expect(convs["hermes"]?.first?.body.isEmpty == true)
        let queued = try h.store.dispatchQueued()
        #expect(queued.count == 1 && queued[0].body.isEmpty)
        let single = try #require(try h.store.dispatchSend(saved.id))
        #expect(single.body.isEmpty)

        // Stored body is intact on disk and loaded only when sending.
        let onDisk = try #require(try h.store.dispatchBody(saved.id))
        #expect(onDisk == saved.body)

        let sent = try #require(await h.engine.send(saved.id))
        #expect(sent.status == .sent)
        #expect(h.server.posts.first?.body == saved.body, "exact stored body bytes were loaded and delivered")

        // Immediately once sent, the stored body is cleared on disk.
        let afterSend = try #require(try h.store.dispatchBody(saved.id))
        #expect(afterSend.isEmpty, "body must be cleared once sent")
    }

    @Test func bodyClearedPast24HoursAndOldRowsAgePruned() async throws {
        let h = try Harness()
        // 1. A held/check row inside the 24-hour window keeps its body.
        h.server.offline = true
        let recent = try await h.engine.enqueue(agent: "hermes", prompt: "Recent unsent")
        _ = await h.engine.send(recent.id)
        h.clock.advance(20 * 60) // 20 min → held, still < 24h
        await h.engine.reconcile()
        #expect(try h.store.dispatchSend(recent.id)?.status == .held)
        #expect(try h.store.dispatchBody(recent.id)?.isEmpty == false, "within 24h: body kept for retry")

        // 2. Past the 24-hour replay window: body is cleared on reconcile/prune, row stays for history.
        h.clock.advance(25 * 3600)
        await h.engine.reconcile()
        #expect(try h.store.dispatchSend(recent.id) != nil, "row kept inside retention window")
        #expect(try h.store.dispatchBody(recent.id)?.isEmpty == true, "past 24h replay window: body must be cleared")

        // 3. Past the 30-day retention window: old row is deleted while a fresh row stays.
        h.clock.advance(31 * 86_400)
        h.server.offline = false
        let fresh = try await h.engine.enqueue(agent: "hermes", prompt: "Fresh today")
        await h.engine.reconcile()
        #expect(try h.store.dispatchSend(recent.id) == nil, "row older than 30 days must be age-pruned")
        #expect(try h.store.dispatchSend(fresh.id) != nil, "fresh row stays")
    }

    @Test func hermesConnectorCapsResponsesAtOneMegabyte() async throws {
        // 1. Advertised Content-Length > 1 MiB
        let hostA = "oversized-a-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        let big = Data(repeating: UInt8(ascii: "a"), count: HermesConnector.maxResponseBytes + 1024)
        OversizedHermesProtocol.register(host: hostA, data: big, omitContentLength: false)
        let baseA = try DispatchEndpoint.normalise("https://\(hostA)").get()
        let connA = DispatchConnection(id: "hermes-a", name: "Hermes", baseURL: baseA, created: Date())
        let connectorA = try HermesConnector(connection: connA,
                                             session: ModelSessions.make(for: baseA, configuration: OversizedHermesProtocol.configuration()),
                                             token: { "synthetic-token" })
        await #expect(throws: ConnectorError.unreadable) {
            _ = try await connectorA.status(runID: "run_big")
        }

        // 2. Streamed without Content-Length > 1 MiB
        let hostB = "oversized-b-\(UUID().uuidString.prefix(6).lowercased()).example.ts.net"
        OversizedHermesProtocol.register(host: hostB, data: big, omitContentLength: true)
        let baseB = try DispatchEndpoint.normalise("https://\(hostB)").get()
        let connB = DispatchConnection(id: "hermes-b", name: "Hermes", baseURL: baseB, created: Date())
        let connectorB = try HermesConnector(connection: connB,
                                             session: ModelSessions.make(for: baseB, configuration: OversizedHermesProtocol.configuration()),
                                             token: { "synthetic-token" })
        await #expect(throws: ConnectorError.unreadable) {
            _ = try await connectorB.status(runID: "run_stream_big")
        }
    }
}
