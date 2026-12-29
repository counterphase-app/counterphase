// A fake Hermes API server behind a URLProtocol: Runs API with Idempotency-Key semantics as documented (identical
// retry → original run with Idempotency-Replayed: true; different bytes → 409 idempotency_key_conflict), /health and
// /v1/capabilities. One server per host so tests can run in parallel. Synthetic data only; nothing reaches the network.

import Foundation

final class FakeHermes: @unchecked Sendable {
    struct Received: Sendable {
        var method: String
        var path: String
        var headers: [String: String]
        var body: Data
    }

    let host: String
    let token: String
    private let lock = NSLock()
    private var runs: [String: (body: Data, run: String)] = [:]
    private var outputs: [String: (status: String, output: String?)] = [:]
    private(set) var received: [Received] = []
    /// The next POST /v1/runs is accepted (the run is created) but the answer never arrives.
    var dropNextAcknowledgement = false
    /// Every request fails before leaving the Mac.
    var offline = false
    /// Answer every request with a redirect here.
    var redirectTo: URL?

    private static let lock = NSLock()
    nonisolated(unsafe) private static var servers: [String: FakeHermes] = [:]

    init(host: String, token: String = "synthetic-token-7f3a9c") {
        self.host = host
        self.token = token
        Self.lock.withLock { Self.servers[host] = self }
    }

    static func server(_ host: String) -> FakeHermes? { lock.withLock { servers[host] } }

    static func configuration() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [FakeHermesProtocol.self]
        return c
    }

    var runCount: Int { lock.withLock { runs.count } }
    var posts: [Received] { lock.withLock { received.filter { $0.method == "POST" } } }
    func finish(_ run: String, status: String, output: String?) { lock.withLock { outputs[run] = (status, output) } }

    enum Answer {
        case json(Int, Any, [String: String])
        case fail(URLError.Code)
        case redirect(URL)
    }

    func handle(_ r: URLRequest, body: Data) -> Answer {
        lock.lock(); defer { lock.unlock() }
        if offline { return .fail(.notConnectedToInternet) }
        let path = r.url?.path() ?? ""
        received.append(Received(method: r.httpMethod ?? "GET", path: path, headers: r.allHTTPHeaderFields ?? [:], body: body))
        if let redirectTo { return .redirect(redirectTo) }
        if path.hasSuffix("/health") { return .json(200, ["status": "ok"], [:]) }
        guard r.value(forHTTPHeaderField: "Authorization") == "Bearer " + token else {
            return .json(401, ["error": ["code": "unauthorized", "message": "bad key"]], [:])
        }
        if path.hasSuffix("/v1/capabilities") {
            return .json(200, ["object": "hermes.api_server.capabilities", "platform": "hermes-agent", "model": "synthetic-model",
                               "version": "0.0-test", "auth": ["type": "bearer", "required": true],
                               "features": ["run_submission": true, "run_status": true, "run_events_sse": true, "run_stop": true,
                                            "chat_completions": true]], [:])
        }
        if r.httpMethod == "POST", path.hasSuffix("/v1/runs") {
            guard let key = r.value(forHTTPHeaderField: "Idempotency-Key") else {
                let run = "run_\(runs.count + 1)"
                runs[UUID().uuidString] = (body, run)
                return .json(202, ["run_id": run, "status": "started"], [:])
            }
            if let existing = runs[key] {
                guard existing.body == body else { return .json(409, ["error": ["code": "idempotency_key_conflict"]], [:]) }
                return .json(202, ["run_id": existing.run, "status": "started"], ["Idempotency-Replayed": "true"])
            }
            let run = "run_\(runs.count + 1)"
            runs[key] = (body, run)
            outputs[run] = ("running", nil)
            if dropNextAcknowledgement {
                dropNextAcknowledgement = false
                return .fail(.networkConnectionLost)
            }
            return .json(202, ["run_id": run, "status": "started"], [:])
        }
        if r.httpMethod == "GET", let range = path.range(of: "/v1/runs/") {
            let run = String(path[range.upperBound...])
            guard let o = outputs[run] else { return .json(404, ["error": ["code": "not_found"]], [:]) }
            var obj: [String: Any] = ["object": "hermes.run", "run_id": run, "status": o.status]
            if let out = o.output { obj["output"] = out }
            return .json(200, obj, [:])
        }
        return .json(404, ["error": ["code": "not_found"]], [:])
    }
}

final class FakeHermesProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let server = FakeHermes.server(url.host() ?? "") else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }
        switch server.handle(request, body: Self.body(of: request)) {
        case .fail(let code):
            client?.urlProtocol(self, didFailWithError: URLError(code))
        case .redirect(let to):
            let response = HTTPURLResponse(url: url, statusCode: 307, httpVersion: "HTTP/1.1", headerFields: ["Location": to.absoluteString])!
            var next = request
            next.url = to
            client?.urlProtocol(self, wasRedirectedTo: next, redirectResponse: response)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data())
            client?.urlProtocolDidFinishLoading(self)
        case .json(let status, let obj, let headers):
            var h = headers
            h["Content-Type"] = "application/json"
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: h)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: (try? JSONSerialization.data(withJSONObject: obj)) ?? Data())
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    /// URLProtocol sees uploads as a stream.
    static func body(of r: URLRequest) -> Data {
        if let b = r.httpBody { return b }
        guard let stream = r.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var out = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            out.append(buffer, count: n)
        }
        return out
    }
}
