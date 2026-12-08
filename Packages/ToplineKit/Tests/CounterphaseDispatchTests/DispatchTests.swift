// Send-only agent dispatch against a fake Hermes (stubbed URLProtocol). Synthetic hosts, tokens and requests only.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseDispatch

final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var t: Date
    init(_ t: Date = Date(timeIntervalSince1970: 1_800_000_000)) { self.t = t }
    var now: Date { lock.withLock { t } }
    func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
}

final class LogLines: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []
    func add(_ l: String) { lock.withLock { lines.append(l) } }
    var all: [String] { lock.withLock { lines } }
}

/// A store with one Hermes connection on `host`, an engine over the fake server, its clock and log.
struct Harness {
    let store: CounterphaseStore
    let server: FakeHermes
    let clock = TestClock()
    let log = LogLines()
    let engine: DispatchEngine
    let connection: DispatchConnection

    init(host: String = "hermes-\(UUID().uuidString.prefix(8).lowercased()).example.ts.net", path: String = "", token: String? = nil) throws {
        store = try CounterphaseStore.inMemory()
        server = FakeHermes(host: host)
        let base = try DispatchEndpoint.normalise("https://\(host)\(path)").get()
        connection = DispatchConnection(id: "hermes", name: "Hermes", baseURL: base, sessionID: "counterphase-test-session", created: clock.now)
        try DispatchConnections.save([connection], to: store)
        let secret = token ?? server.token
        let clock = clock, log = log
        engine = DispatchEngine(store: store, now: { clock.now }, log: { log.add($0) }) { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: FakeHermes.configuration()),
                                token: { secret })
        }
    }

    func json(_ data: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:] }
}

@Suite struct DispatchTests {
    @Test func migrationIsAppendedLast() throws {
        // Later migrations (r6-handled) are appended after it.
        let ids = CounterphaseSchema.migrator.migrations
        #expect(ids.firstIndex(of: "r5-agent-dispatch")! < ids.firstIndex(of: "r6-handled")!)
        let store = try CounterphaseStore.inMemory()
        #expect(try store.db.read { try $0.tableExists("dispatch_send") })
    }

    @Test func promptOnlySend() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Book me a table on Friday at 8\nSomewhere quiet")
        // Persisted before any network call.
        #expect(h.server.received.isEmpty)
        #expect(try h.store.dispatchSend(saved.id)?.status == .queued)
        #expect(saved.title == "Book me a table on Friday at 8")
        #expect(saved.origin == h.connection.originLabel)

        let sent = try #require(await h.engine.send(saved.id))
        #expect(sent.status == .sent)
        #expect(sent.runID == "run_1")
        #expect(sent.statusLabel == "Sent")
        let post = try #require(h.server.posts.first)
        #expect(post.path == "/v1/runs")
        #expect(post.headers["Idempotency-Key"] == saved.id)
        #expect(post.headers["Authorization"] == "Bearer " + h.server.token)
        #expect(post.body == saved.body)
        let body = h.json(post.body)
        #expect(body["input"] as? String == "Book me a table on Friday at 8\nSomewhere quiet")
        #expect(body["session_id"] as? String == "counterphase-test-session")
        #expect((body["instructions"] as? String)?.contains("UNTRUSTED") == true)
        #expect(Set(body.keys) == ["input", "instructions", "session_id"])

        // One status GET; the final text is kept as plain text.
        h.server.finish("run_1", status: "completed", output: "<b>Booked</b> a table for Friday at 20:00.\u{200B}")
        let checked = try #require(await h.engine.checkStatus(saved.id))
        #expect(checked.runStatus == "completed")
        #expect(checked.reply == "Booked a table for Friday at 20:00.")
        #expect(checked.statusLabel == "Done")
    }

    @Test func idempotentRetryAfterDroppedAcknowledgement() async throws {
        let h = try Harness()
        h.server.dropNextAcknowledgement = true
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Order the usual groceries for Saturday")
        let first = try #require(await h.engine.send(saved.id))
        // The run was created but the answer was lost: still queued, possibly delivered, retry later.
        #expect(first.status == .queued)
        #expect(first.firstSent != nil)
        #expect(first.runID == nil)
        #expect(h.server.runCount == 1)

        // Not before its backoff.
        await h.engine.pump()
        #expect(h.server.posts.count == 1)

        h.clock.advance(10)
        await h.engine.pump()
        let after = try #require(try h.store.dispatchSend(saved.id))
        #expect(after.status == .sent)
        #expect(after.runID == "run_1")
        #expect(after.attempts == 2)
        #expect(h.server.runCount == 1, "the replay returned the original run")
        let posts = h.server.posts
        #expect(posts.count == 2)
        #expect(posts[0].body == posts[1].body, "identical bytes")
        #expect(posts[0].headers["Idempotency-Key"] == posts[1].headers["Idempotency-Key"])
        #expect(h.log.all.contains { $0.hasSuffix("sent (replayed)") })
    }

    @Test func interruptedAttemptCountsAsPossiblyDeliveredOnRelaunch() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Renew the parking permit")
        var row = saved
        row.inFlight = true
        row.attempts = 1
        row.lastAttempt = h.clock.now
        try h.store.updateDispatch(row)
        // A new engine on the same store, as after a relaunch.
        let clock = h.clock, token = h.server.token
        let relaunched = DispatchEngine(store: h.store, now: { clock.now }) { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: FakeHermes.configuration()), token: { token })
        }
        await relaunched.reconcile()
        // It may have arrived: never resent without a click, and the key is kept.
        let after = try #require(try h.store.dispatchSend(saved.id))
        #expect(after.status == .check)
        #expect(after.firstSent == row.lastAttempt)
        #expect(!after.inFlight)
        #expect(h.server.posts.isEmpty)
        #expect(after.action(now: h.clock.now) == "Retry")
        // The click replays the same key and bytes.
        let clicked = try #require(try await relaunched.retry(saved.id))
        #expect(clicked.status == .sent)
        #expect(h.server.posts.first?.headers["Idempotency-Key"] == saved.id)
    }

    @Test func expiredQueuedSendStaysUnsentUntilClicked() async throws {
        let h = try Harness()
        h.server.offline = true
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Book the restaurant for tonight")
        let offline = try #require(await h.engine.send(saved.id))
        #expect(offline.status == .queued)
        #expect(offline.firstSent == nil, "an offline failure never left the Mac")

        // The Mac sleeps past the window and wakes online.
        h.clock.advance(16 * 60)
        h.server.offline = false
        await h.engine.reconcile()
        let held = try #require(try h.store.dispatchSend(saved.id))
        #expect(held.status == .held)
        #expect(held.statusLabel == "Not sent")
        #expect(held.action(now: h.clock.now) == "Send now")
        #expect(h.server.posts.isEmpty, "nothing was sent without a click")
        await h.engine.pump()
        #expect(h.server.posts.isEmpty)

        // The click sends it, with the bytes written at the time.
        let clicked = try #require(try await h.engine.retry(saved.id))
        #expect(clicked.status == .sent)
        #expect(h.server.posts.count == 1)
        #expect(h.server.posts[0].body == saved.body)
    }

    @Test func noReplayMoreThanADayAfterItMayHaveArrived() async throws {
        let h = try Harness()
        h.server.dropNextAcknowledgement = true
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Pay the window cleaner")
        _ = await h.engine.send(saved.id)
        h.clock.advance(20 * 60)
        await h.engine.pump()
        let check = try #require(try h.store.dispatchSend(saved.id))
        #expect(check.status == .check)
        #expect(h.server.posts.count == 1)
        h.clock.advance(25 * 3600)
        #expect(check.action(now: h.clock.now) == "Send again")
        await #expect(throws: DispatchError.replayExpired) { try await h.engine.retry(saved.id) }
        #expect(h.server.posts.count == 1)
    }

    @Test func badOriginsAreRefused() throws {
        func problem(_ s: String) -> DispatchEndpoint.Problem? {
            if case .failure(let p) = DispatchEndpoint.normalise(s) { return p }
            return nil
        }
        #expect(problem("http://192.168.1.20:8642") == .insecure(host: "192.168.1.20"))
        #expect(problem("http://hermes.example.ts.net") == .insecure(host: "hermes.example.ts.net"))
        #expect(problem("ftp://hermes.example.ts.net") == .scheme)
        #expect(problem("https://user:pw@hermes.example.ts.net") == .credentials)
        #expect(problem("https://hermes.example.ts.net/?key=1") == .queryOrFragment)
        #expect(problem("") == .empty)
        #expect(try DispatchEndpoint.normalise("http://127.0.0.1:8642/").get().absoluteString == "http://127.0.0.1:8642")
        #expect(try DispatchEndpoint.normalise(" https://Hermes.Example.ts.net:443/p/home/ ").get().absoluteString
                == "https://hermes.example.ts.net/p/home")

        // The token's Keychain account is bound to the exact address.
        let a = DispatchEndpoint.keychainAccount(id: "hermes", base: URL(string: "https://hermes.example.ts.net")!)
        let b = DispatchEndpoint.keychainAccount(id: "hermes", base: URL(string: "https://hermes.example.ts.net/p/home")!)
        let c = DispatchEndpoint.keychainAccount(id: "hermes", base: URL(string: "https://other.example.ts.net")!)
        #expect(Set([a, b, c]).count == 3)

        // A connector cannot be built on a plain-http LAN address even if one was saved.
        let lan = DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "http://10.0.0.5:8642")!, created: Date())
        #expect(throws: ConnectorError.insecureEndpoint) { try HermesConnector(connection: lan, token: { "x" }) }
    }

    @Test func crossOriginRedirectIsNotFollowed() async throws {
        let h = try Harness()
        let elsewhere = FakeHermes(host: "elsewhere-\(UUID().uuidString.prefix(6).lowercased()).example.com")
        h.server.redirectTo = URL(string: "https://\(elsewhere.host)/v1/runs")!
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Summarise my week")
        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .failed)
        #expect(r.error?.contains("redirected") == true)
        #expect(elsewhere.received.isEmpty, "the request and its key never reached the other origin")
    }

    @Test func tokenNeverInLogsOrRows() async throws {
        let wrong = "synthetic-wrong-token-41d2"
        let h = try Harness(token: wrong)
        h.server.dropNextAcknowledgement = false
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Check the train times for Sunday")
        let refused = try #require(await h.engine.send(saved.id))
        #expect(refused.status == .held)
        #expect(refused.error == ConnectorError.unauthorized.message)
        // The token did travel, only as the Authorization header to the right origin.
        #expect(h.server.received.last?.headers["Authorization"] == "Bearer " + wrong)
        let rows = try h.store.dispatchSends()
        let text = h.log.all.joined(separator: "\n") + rows.map { "\($0)" }.joined()
            + String(decoding: try #require(try h.store.setting(DispatchConnections.key)).utf8, as: UTF8.self)
        #expect(!text.contains(wrong))
        #expect(!text.contains(h.server.token))
        #expect(!h.log.all.contains { $0.contains("Check the train") }, "the request text is not logged either")
        let connector = try HermesConnector(connection: h.connection, token: { wrong })
        #expect(!String(reflecting: connector).contains(wrong))
        for e in [ConnectorError.unauthorized, .missingToken, .transport(code: -1005, maybeDelivered: true)] {
            #expect(!e.message.contains(wrong))
        }
    }

    @Test func missingTokenHoldsWithoutSending() async throws {
        let h = try Harness(token: "")
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Water the plants reminder")
        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .held)
        #expect(r.error == ConnectorError.missingToken.message)
        #expect(h.server.posts.isEmpty)
    }

    @Test func probeReadsHealthAndCapabilities() async throws {
        let h = try Harness(path: "/p/home")
        let connector = try HermesConnector(connection: h.connection,
                                            session: ModelSessions.make(for: h.connection.baseURL, configuration: FakeHermes.configuration()),
                                            token: { h.server.token })
        let health = try await connector.probe()
        #expect(health.ok)
        #expect(health.version == "0.0-test")
        #expect(health.capabilities == ConnectorCapabilities(runs: true, status: true, events: true, stop: true))
        #expect(health.summary.contains("runs, status"))
        #expect(h.server.received.map(\.path) == ["/p/home/health", "/p/home/v1/capabilities"])
        #expect(h.server.received.first?.headers["Authorization"] == nil, "/health is asked without the key")
    }

    @Test func changedAddressDoesNotSendToTheNewOne() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Book the dentist")
        var moved = h.connection
        moved.baseURL = URL(string: "https://moved.example.ts.net")!
        try DispatchConnections.save([moved], to: h.store)
        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .held)
        #expect(r.destinationChanged(moved))
        #expect(h.server.posts.isEmpty)
    }

    // MARK: Full-address binding

    /// Same host, different path (another Hermes profile): the packet is held, not sent to the new path.
    @Test func pathOnlyEditHoldsThePacket() async throws {
        let h = try Harness(path: "/p/home")
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Pay the window cleaner")
        #expect(saved.endpoint == "https://\(h.server.host)/p/home")
        var edited = h.connection
        edited.baseURL = try DispatchEndpoint.normalise("https://\(h.server.host)/p/work").get()
        #expect(edited.originLabel == h.connection.originLabel, "the origin alone would not have noticed")
        try DispatchConnections.save([edited], to: h.store)

        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .held)
        #expect(r.error == DispatchSend.destinationMessage)
        #expect(r.destinationChanged(edited))
        #expect(r.action(now: h.clock.now, connection: edited) == "Send anyway")
        #expect(h.server.received.isEmpty)
        // A plain retry is refused; nothing leaves.
        await #expect(throws: DispatchError.destinationChanged) { try await h.engine.retry(saved.id) }
        #expect(h.server.received.isEmpty)

        // "Send anyway" binds it to the address the owner now sees, and sends there.
        let sent = try #require(try await h.engine.sendAnyway(saved.id))
        #expect(sent.status == .sent)
        #expect(sent.endpoint == edited.endpoint)
        #expect(h.server.posts.map(\.path) == ["/p/work/v1/runs"])
    }

    @Test func pathEditStopsStatusPolling() async throws {
        let h = try Harness(path: "/p/home")
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Renew the passport")
        _ = await h.engine.send(saved.id)
        var edited = h.connection
        edited.baseURL = try DispatchEndpoint.normalise("https://\(h.server.host)/p/work").get()
        try DispatchConnections.save([edited], to: h.store)
        #expect(await h.engine.checkStatus(saved.id) == nil)
        #expect(!h.server.received.contains { $0.method == "GET" }, "no status request to the other path")
    }

    /// A row written before the full-address binding (origin only) waits for the owner, even if the origin matches.
    @Test func legacyOriginOnlyRowIsHeld() async throws {
        let h = try Harness(path: "/p/home")
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Book the boiler service")
        try await h.store.db.write { try $0.execute(sql: "UPDATE dispatch_send SET endpoint = NULL WHERE id = ?", arguments: [saved.id]) }
        let legacy = try #require(try h.store.dispatchSend(saved.id))
        #expect(legacy.endpoint == nil)
        #expect(legacy.origin == h.connection.originLabel)

        await h.engine.reconcile()
        let r = try #require(try h.store.dispatchSend(saved.id))
        #expect(r.status == .held)
        #expect(r.error == DispatchSend.destinationMessage)
        #expect(h.server.received.isEmpty)

        // Discard keeps it out of every automatic path.
        let gone = try #require(try await h.engine.discard(saved.id))
        #expect(gone.status == .failed)
        await h.engine.pump()
        #expect(h.server.received.isEmpty)
    }

    @Test func legacyRowSendsOnlyAfterSendAnyway() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Order printer paper")
        try await h.store.db.write { try $0.execute(sql: "UPDATE dispatch_send SET endpoint = NULL WHERE id = ?", arguments: [saved.id]) }
        _ = await h.engine.send(saved.id)
        #expect(h.server.posts.isEmpty)
        let sent = try #require(try await h.engine.sendAnyway(saved.id))
        #expect(sent.status == .sent)
        #expect(sent.endpoint == h.connection.endpoint)
        #expect(h.server.posts.count == 1)
    }

    // MARK: Durable transitions

    /// The in-flight mark cannot be written: nothing goes out, and the row stays queued and idle.
    @Test func failedPreSubmitWriteNeverSubmits() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Cancel the gym membership")
        try await h.store.db.write {
            try $0.execute(sql: """
                CREATE TRIGGER no_flight BEFORE UPDATE ON dispatch_send WHEN NEW.in_flight = 1
                BEGIN SELECT RAISE(ABORT, 'disk full'); END
                """)
        }
        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .queued)
        #expect(!r.inFlight)
        #expect(h.server.received.isEmpty)
        let stored = try #require(try h.store.dispatchSend(saved.id))
        #expect(stored.status == .queued && !stored.inFlight && stored.attempts == 0)
        #expect(h.log.all.contains { $0.hasSuffix("not sent (could not record the attempt)") })
    }

    /// A row that another attempt already took (in flight on disk) is not submitted a second time.
    @Test func rowTakenByAnotherAttemptIsNotSubmitted() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Pick up the dry cleaning")
        var taken = saved
        taken.inFlight = true
        try h.store.updateDispatch(taken)
        // The caller still holds the stale, idle copy.
        _ = await h.engine.attempt(saved)
        #expect(h.server.received.isEmpty)
    }

    /// The agent accepted, but the receipt could not be written: "Check", the same key, and no resubmit, in this run or
    /// after a restart.
    @Test func failedReceiptWriteIsUncertainAndNeverResubmitted() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Send the invoice to the accountant")
        try await h.store.db.write {
            try $0.execute(sql: """
                CREATE TRIGGER no_receipt BEFORE UPDATE ON dispatch_send WHEN NEW.status = 'sent'
                BEGIN SELECT RAISE(ABORT, 'disk full'); END
                """)
        }
        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .check)
        #expect(r.error == DispatchSend.uncertainMessage)
        #expect(h.server.posts.count == 1)
        #expect(h.log.all.contains { $0.hasSuffix("uncertain (receipt not saved)") })

        // This run: nothing automatic touches it.
        h.clock.advance(30)
        await h.engine.pump()
        await h.engine.reconcile()
        _ = await h.engine.send(saved.id)
        #expect(h.server.posts.count == 1)

        // After a restart (the disk is fine again): reconciliation makes it "Check" under the same key, not a resend.
        try await h.store.db.write { try $0.execute(sql: "DROP TRIGGER no_receipt") }
        let clock = h.clock, token = h.server.token
        let relaunched = DispatchEngine(store: h.store, now: { clock.now }) { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: FakeHermes.configuration()), token: { token })
        }
        await relaunched.reconcile()
        await relaunched.pump()
        let after = try #require(try h.store.dispatchSend(saved.id))
        #expect(after.status == .check)
        #expect(!after.inFlight)
        #expect(after.id == saved.id, "the idempotency key is kept")
        #expect(after.firstSent != nil)
        #expect(h.server.posts.count == 1)
        // The owner's Retry replays the same key, and the agent returns the original run.
        let resolved = try #require(try await relaunched.retry(saved.id))
        #expect(resolved.status == .sent)
        #expect(resolved.runID == "run_1")
        #expect(h.server.runCount == 1)
    }

    @Test func endpointMigrationIsAppendedLast() throws {
        let ids = CounterphaseSchema.migrator.migrations
        #expect(ids.last == "r8-dispatch-endpoint" || ids.firstIndex(of: "r8-dispatch-endpoint")! > ids.firstIndex(of: "r7-tracker-state")!)
        let store = try CounterphaseStore.inMemory()
        let cols = try store.db.read { try $0.columns(in: "dispatch_send").map(\.name) }
        #expect(cols.contains("endpoint"))
    }

    @Test func idempotencyConflictFails() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Book a table")
        _ = await h.engine.send(saved.id)
        var tampered = try #require(try h.store.dispatchSend(saved.id))
        tampered.body = Data(#"{"input":"something else"}"#.utf8)
        tampered.status = .queued
        try h.store.updateDispatch(tampered)
        let r = try #require(await h.engine.send(saved.id))
        #expect(r.status == .failed)
        #expect(r.error == ConnectorError.idempotencyConflict.message)
    }
}
