import Foundation
import ToplineCore

/// Internal REST transport shared by OAuth-backed sources. Bodies and endpoints are omitted from errors.
struct OAuthResource: Sendable {
    struct Rejection: Error {
        let status: Int

        var sourceError: SourceError {
            switch status {
            case 403: .permissionDenied("The provider denied access to this operation.")
            case 409, 412, 429, 500...599: .transient("The provider returned HTTP \(status).")
            default: .invalidResponse("The provider returned HTTP \(status).")
            }
        }
    }

    enum RetryPolicy {
        case none, rateLimit, rateLimitAndServerError

        func allows(_ status: Int) -> Bool {
            switch self {
            case .none: false
            case .rateLimit: status == 429
            case .rateLimitAndServerError: status == 429 || (500...599).contains(status)
            }
        }
    }

    let client: OAuthClient
    let baseURL: URL
    var sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }

    func request(
        _ path: [String], query: [URLQueryItem] = [], method: String = "GET",
        body: Data? = nil, etag: String? = nil, headers: [String: String] = [:],
        retry: RetryPolicy = .rateLimitAndServerError
    ) async throws -> Data {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_~")
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              path.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw SourceError.invalidResponse("Invalid provider API URL.")
        }
        let segments = path.compactMap { $0.addingPercentEncoding(withAllowedCharacters: allowed) }
        guard segments.count == path.count else { throw SourceError.invalidResponse("Invalid provider API path.") }
        if !components.percentEncodedPath.hasSuffix("/") { components.percentEncodedPath += "/" }
        components.percentEncodedPath += segments.joined(separator: "/")
        components.queryItems = query.isEmpty ? nil : query
        components.percentEncodedQuery = components.percentEncodedQuery?.replacing("+", with: "%2B")
        guard let url = components.url else { throw SourceError.invalidResponse("Invalid provider API URL.") }
        return try await request(url: url, method: method, body: body, etag: etag, headers: headers, retry: retry)
    }

    /// A continuation link the provider returned (Graph `@odata.nextLink`/`deltaLink`). It must stay on
    /// the base URL's scheme, host and path, so a token is never sent anywhere else.
    func request(
        link: String, method: String = "GET", headers: [String: String] = [:],
        retry: RetryPolicy = .rateLimitAndServerError
    ) async throws -> Data {
        guard let url = URL(string: link), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let base = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.scheme == base.scheme, parts.host?.lowercased() == base.host?.lowercased(),
              parts.port == base.port, parts.user == nil, parts.password == nil, parts.fragment == nil,
              parts.percentEncodedPath.hasPrefix(base.percentEncodedPath) else {
            throw SourceError.invalidResponse("The provider returned an invalid continuation link.")
        }
        return try await request(url: url, method: method, body: nil, etag: nil, headers: headers, retry: retry)
    }

    private func request(url: URL, method: String, body: Data?, etag: String?, headers: [String: String],
                         retry: RetryPolicy) async throws -> Data {
        var request = URLRequest(url: url)
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        request.httpMethod = method
        request.httpBody = body
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-Match") }
        var retriedUnreachable = false
        for attempt in 0...3 {
            let data: Data, response: HTTPURLResponse
            do {
                (data, response) = try await client.data(for: request)
            } catch let error as SourceError where error == Self.unreachable {
                // A dropped connection: retry once on a fresh one, but only where a server-error
                // retry is safe too (never a send, whose lost response may hide a delivery).
                guard retry == .rateLimitAndServerError, !retriedUnreachable else { throw error }
                retriedUnreachable = true
                try await sleep(.seconds(1))
                continue
            }
            if (200...299).contains(response.statusCode) { return data }
            // Google reports some quota errors as 403; treat those exactly like 429.
            let status = response.statusCode == 403 && Self.isRateLimit(data) ? 429 : response.statusCode
            guard attempt < 3, retry.allows(status) else {
                throw Rejection(status: status)
            }
            let baseDelay = Double(1 << attempt)
            let delay = max(baseDelay + Double.random(in: 0...0.25), Self.retryAfter(response) ?? 0)
            // Let the scheduler retry later if the provider asked us to wait a long time.
            guard delay <= 60 else { throw Rejection(status: response.statusCode) }
            try await sleep(.seconds(delay))
        }
        throw SourceError.transient("Provider retry budget exhausted.")
    }

    static let unreachable = SourceError.transient("The provider could not be reached.")

    func decode<Value: Decodable>(_ type: Value.Type = Value.self, from data: Data) throws -> Value {
        guard let result = try? JSONDecoder().decode(type, from: data) else {
            throw SourceError.invalidResponse("The provider returned invalid JSON.")
        }
        return result
    }

    private static func isRateLimit(_ data: Data) -> Bool {
        struct Envelope: Decodable {
            struct Failure: Decodable { let errors: [Reason]? }
            struct Reason: Decodable { let reason: String? }
            let error: Failure?
        }
        let reasons = (try? JSONDecoder().decode(Envelope.self, from: data))?.error?.errors ?? []
        return reasons.contains { ["rateLimitExceeded", "userRateLimitExceeded"].contains($0.reason) }
    }

    private static func retryAfter(_ response: HTTPURLResponse) -> Double? {
        guard let value = response.value(forHTTPHeaderField: "Retry-After") else { return nil }
        if let seconds = Int(value) { return Double(seconds) }
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.timeZone = TimeZone(secondsFromGMT: 0)
        date.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return date.date(from: value)?.timeIntervalSinceNow
    }
}
