// Hermes Agent's API server, Runs API, from its documentation (hermes-agent.nousresearch.com, user guide → API server,
// and developer guide → programmatic integration; read 2 December 2026):
//   POST /v1/runs {input, session_id, instructions} → 202 {"run_id", "status": "started"}. `Idempotency-Key` (1–255
//     visible ASCII) is reserved before work starts; an identical retry returns the original run with
//     `Idempotency-Replayed: true`, also after a restart; the same key with another payload is 409
//     `idempotency_key_conflict`; keys are kept 24 hours after their last status update. A session owned by another
//     surface is 409 `permission_denied`. 429 at the concurrency cap; 503 `runtime_draining`/`storage_unavailable`
//     with Retry-After.
//   GET /v1/runs/{id} → {"object": "hermes.run", "run_id", "status", "session_id", "output", …}; terminal statuses
//     completed, failed, cancelled, interrupted.
//   GET /health → {"status": "ok"}; GET /v1/capabilities → {"object", "platform", "model", "auth", "features": {…}}
//     with run_submission, run_status, run_events_sse, run_stop.
//   Authorization: Bearer <API_SERVER_KEY>, required on every deployment, loopback included.
// Requests go through a pinned ephemeral session (no cookies or cache, no redirect off the origin).

import Foundation
import CounterphaseModels

public struct HermesConnector: AgentConnector {
    public let connection: DispatchConnection
    let session: URLSession
    let token: @Sendable () throws -> String?

    /// - Parameters:
    ///   - session: tests pass a pinned session over a fake URLProtocol; the app uses `ModelSessions.session(for:)`.
    ///   - token: read per request from the Keychain account bound to the connection's address.
    public init(connection: DispatchConnection, session: URLSession? = nil, token: @escaping @Sendable () throws -> String?) throws {
        guard case .success(let base) = DispatchEndpoint.normalise(connection.baseURL.absoluteString), base == connection.baseURL else {
            throw ConnectorError.insecureEndpoint
        }
        self.connection = connection
        self.session = session ?? ModelSessions.session(for: base)
        self.token = token
    }

    struct Body: Encodable {
        var input: String
        var instructions: String
        var sessionID: String
        enum CodingKeys: String, CodingKey { case input, instructions, sessionID = "session_id" }
    }

    public func encode(_ request: OutgoingRequest) throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try e.encode(Body(input: request.input, instructions: request.instructions, sessionID: request.sessionID))
    }

    public func submit(body: Data, idempotencyKey: String) async throws -> SubmitReceipt {
        guard Self.validKey(idempotencyKey) else { throw ConnectorError.unsupported("The request id is not a valid Idempotency-Key.") }
        let (data, response) = try await perform(try request("/v1/runs", method: "POST", body: body, key: idempotencyKey))
        guard let obj = Self.object(data), let run = obj["run_id"] as? String, !run.isEmpty else { throw ConnectorError.unreadable }
        let replayed = (response.value(forHTTPHeaderField: "Idempotency-Replayed") ?? "").lowercased() == "true"
        return SubmitReceipt(runID: run, replayed: replayed)
    }

    public func status(runID: String) async throws -> RemoteRunStatus {
        guard let id = runID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) else {
            throw ConnectorError.unreadable
        }
        let (data, _) = try await perform(try request("/v1/runs/" + id, method: "GET"))
        guard let obj = Self.object(data), let status = obj["status"] as? String else { throw ConnectorError.unreadable }
        let error: String? = (obj["error"] as? String) ?? ((obj["error"] as? [String: Any])?["message"] as? String)
        return RemoteRunStatus(status: status, terminal: Self.terminal.contains(status), output: obj["output"] as? String, error: error)
    }

    public func probe() async throws -> ConnectorHealth {
        let (healthData, _) = try await perform(try request("/health", method: "GET", authorised: false))
        let health = Self.object(healthData)
        let ok = (health?["status"] as? String)?.lowercased() == "ok"
        let (data, _) = try await perform(try request("/v1/capabilities", method: "GET"))
        guard let caps = Self.object(data) else { throw ConnectorError.unreadable }
        let features = (caps["features"] as? [String: Any]) ?? [:]
        let on = features.compactMap { key, value in (value as? Bool) == true ? key : nil }.sorted()
        func flag(_ k: String) -> Bool { (features[k] as? Bool) == true }
        let version = (caps["version"] as? String) ?? (health?["version"] as? String)
        return ConnectorHealth(ok: ok, version: version, model: caps["model"] as? String, platform: caps["platform"] as? String,
                               capabilities: ConnectorCapabilities(runs: flag("run_submission"), status: flag("run_status"),
                                                                   events: flag("run_events_sse"), stop: flag("run_stop")),
                               features: on, checked: Date())
    }

    // MARK: HTTP

    static let terminal: Set<String> = ["completed", "failed", "cancelled", "interrupted"]

    /// 1–255 visible ASCII characters.
    static func validKey(_ key: String) -> Bool {
        !key.isEmpty && key.utf8.count <= 255 && key.utf8.allSatisfy { $0 > 0x20 && $0 < 0x7F }
    }

    func request(_ path: String, method: String, body: Data? = nil, key: String? = nil, authorised: Bool = true) throws -> URLRequest {
        guard let url = URL(string: connection.baseURL.absoluteString + path) else { throw ConnectorError.unreadable }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
        r.httpMethod = method
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        if authorised {
            guard let t = try token(), !t.isEmpty else { throw ConnectorError.missingToken }
            r.setValue("Bearer " + t, forHTTPHeaderField: "Authorization")
        }
        if let body {
            r.httpBody = body
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let key { r.setValue(key, forHTTPHeaderField: "Idempotency-Key") }
        return r
    }

    /// Cap Hermes HTTP responses at 1 MiB so a misbehaving server cannot exhaust memory.
    public static let maxResponseBytes = 1_048_576

    func perform(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let bytes: URLSession.AsyncBytes, response: URLResponse
        do {
            (bytes, response) = try await session.bytes(for: request)
        } catch let e as URLError {
            throw ConnectorError.transport(code: e.code.rawValue, maybeDelivered: !Self.neverLeft.contains(e.code))
        } catch {
            throw ConnectorError.transport(code: URLError.unknown.rawValue, maybeDelivered: true)
        }
        guard let http = response as? HTTPURLResponse else {
            bytes.task.cancel()
            throw ConnectorError.unreadable
        }
        if http.expectedContentLength > Int64(Self.maxResponseBytes) {
            bytes.task.cancel()
            throw ConnectorError.unreadable
        }
        var data = Data()
        if http.expectedContentLength > 0 {
            data.reserveCapacity(min(Int(http.expectedContentLength), Self.maxResponseBytes))
        }
        do {
            for try await byte in bytes {
                if data.count >= Self.maxResponseBytes {
                    bytes.task.cancel()
                    throw ConnectorError.unreadable
                }
                data.append(byte)
            }
        } catch let e as ConnectorError {
            throw e
        } catch let e as URLError {
            throw ConnectorError.transport(code: e.code.rawValue, maybeDelivered: !Self.neverLeft.contains(e.code))
        } catch {
            throw ConnectorError.transport(code: URLError.unknown.rawValue, maybeDelivered: true)
        }
        switch http.statusCode {
        case 200..<300: return (data, http)
        case 300..<400: throw ConnectorError.redirectRefused(status: http.statusCode)
        case 401, 403: throw ConnectorError.unauthorized
        case 404: throw ConnectorError.notFound
        case 409:
            let code = Self.errorCode(data)
            if code == "idempotency_key_conflict" { throw ConnectorError.idempotencyConflict }
            if code == "permission_denied" { throw ConnectorError.sessionRefused }
            throw ConnectorError.http(status: 409, code: code)
        case 429: throw ConnectorError.rateLimited(retryAfter: Self.retryAfter(http))
        case 503: throw ConnectorError.unavailable(retryAfter: Self.retryAfter(http))
        default: throw ConnectorError.http(status: http.statusCode, code: Self.errorCode(data))
        }
    }

    /// Failures where the request never left this Mac.
    static let neverLeft: Set<URLError.Code> = [
        .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .badURL, .unsupportedURL,
        .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
        .serverCertificateHasUnknownRoot, .clientCertificateRejected, .clientCertificateRequired,
        .appTransportSecurityRequiresSecureConnection, .internationalRoamingOff, .dataNotAllowed, .callIsActive,
    ]

    static func object(_ data: Data) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] }

    /// `{"error": {"code": …}}` or `{"code": …}`; letters, digits and underscores only, so nothing odd reaches the UI.
    static func errorCode(_ data: Data) -> String? {
        guard let obj = object(data) else { return nil }
        let raw = ((obj["error"] as? [String: Any])?["code"] as? String) ?? (obj["code"] as? String)
        guard let raw, !raw.isEmpty, raw.count <= 64, raw.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }) else { return nil }
        return raw
    }

    static func retryAfter(_ r: HTTPURLResponse) -> Int? {
        r.value(forHTTPHeaderField: "Retry-After").flatMap { Int($0.trimmingCharacters(in: .whitespaces)) }.map { min(max($0, 1), 3600) }
    }
}
