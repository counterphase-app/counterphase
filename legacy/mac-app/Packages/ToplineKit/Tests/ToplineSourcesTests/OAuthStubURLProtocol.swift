import Foundation

/// Intercepts requests for one test session. Each session gets its own handler key, so suites can run in parallel.
final class OAuthStubURLProtocol: URLProtocol, @unchecked Sendable {
    struct Stub: Sendable {
        var status: Int = 200
        var headers: [String: String] = ["content-type": "application/json"]
        var body: Data

        init(_ json: String = "{}", status: Int = 200, headers: [String: String] = [:]) {
            self.status = status
            self.headers.merge(headers, uniquingKeysWith: { _, value in value })
            body = Data(json.utf8)
        }
    }

    nonisolated(unsafe) private static var handlers: [String: @Sendable (URLRequest) -> Stub] = [:]
    nonisolated(unsafe) private static var captured: [String: [URLRequest]] = [:]
    private static let lock = NSLock()

    static func session(_ handler: @escaping @Sendable (URLRequest) -> Stub) -> (URLSession, String) {
        let key = UUID().uuidString
        lock.withLock { handlers[key] = handler }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [OAuthStubURLProtocol.self]
        config.httpAdditionalHeaders = ["x-stub-key": key]
        return (URLSession(configuration: config), key)
    }

    static func requests(_ key: String) -> [URLRequest] { lock.withLock { captured[key] ?? [] } }

    static func remove(_ key: String) {
        lock.withLock {
            handlers.removeValue(forKey: key)
            captured.removeValue(forKey: key)
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let key = request.value(forHTTPHeaderField: "x-stub-key") ?? ""
        var request = self.request
        if request.httpBody == nil, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                guard count > 0 else { break }
                data.append(contentsOf: buffer.prefix(count))
            }
            request.httpBody = data
        }
        let handler = Self.lock.withLock { () -> (@Sendable (URLRequest) -> Stub)? in
            Self.captured[key, default: []].append(request)
            return Self.handlers[key]
        }
        guard let handler else { client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse)); return }
        let stub = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: stub.status, httpVersion: "HTTP/1.1", headerFields: stub.headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: stub.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

extension URLRequest {
    var oauthQuery: [String: String] {
        let items = url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
        return Dictionary(items.compactMap { item in item.value.map { (item.name, $0) } },
                          uniquingKeysWith: { first, _ in first })
    }

    var oauthJSONBody: [String: Any] {
        (try? JSONSerialization.jsonObject(with: httpBody ?? Data()) as? [String: Any]) ?? [:]
    }
}
