// R3-C: the built-in connection protocol and the HTTP client shared with source discovery and import.
// Each built-in source turns a page into a `ParsedFeed` for ConnectionRefresher to store.

import Foundation

/// One GET, with the status and Retry-After so sources can back off. The app uses URLSession without cookies or a
/// cache; tests pass a fake.
public protocol ConnectionHTTP: Sendable {
    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse
    /// Any method with a body (Mastodon's app registration, token exchange and revocation). A client that only reads
    /// keeps the default, which serves GET and refuses the rest.
    func send(_ request: ConnectionHTTPRequest) async throws -> ConnectionHTTPResponse
}

extension ConnectionHTTP {
    public func send(_ request: ConnectionHTTPRequest) async throws -> ConnectionHTTPResponse {
        guard request.method == "GET" else { throw ConnectionError.unreadable("this connection only reads") }
        return try await get(request.url, headers: request.headers)
    }
}

/// One request with a method and an optional body.
public struct ConnectionHTTPRequest: Sendable, Equatable {
    public var method: String
    public var url: URL
    public var headers: [String: String]
    public var body: Data?

    public init(method: String = "GET", url: URL, headers: [String: String] = [:], body: Data? = nil) {
        self.method = method; self.url = url; self.headers = headers; self.body = body
    }

    /// A POST of `application/x-www-form-urlencoded` fields, in the order given.
    public static func form(_ url: URL, _ fields: [(String, String)], headers: [String: String] = [:]) -> ConnectionHTTPRequest {
        var h = headers
        h["Content-Type"] = "application/x-www-form-urlencoded"
        h["Accept"] = h["Accept"] ?? "application/json"
        let body = fields.map { formEncode($0.0) + "=" + formEncode($0.1) }.joined(separator: "&")
        return ConnectionHTTPRequest(method: "POST", url: url, headers: h, body: Data(body.utf8))
    }

    /// The body's fields, decoded (for tests and logs that must never show values: callers pick the names).
    public var formFields: [String: String] {
        guard let body else { return [:] }
        var out: [String: String] = [:]
        for pair in String(decoding: body, as: UTF8.self).split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
            let key = kv[0].removingPercentEncoding ?? kv[0]
            out[key] = kv.count > 1 ? (kv[1].replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? kv[1]) : ""
        }
        return out
    }

    static func formEncode(_ value: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }
}

public struct ConnectionHTTPResponse: Sendable {
    public var status: Int
    public var data: Data
    public var retryAfter: TimeInterval?
    /// R3-D: response headers, names lowercased (Mastodon pages through `Link`).
    public var headers: [String: String] = [:]
    public init(status: Int, data: Data, retryAfter: TimeInterval? = nil, headers: [String: String] = [:]) {
        self.status = status; self.data = data; self.retryAfter = retryAfter
        self.headers = Dictionary(headers.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { a, _ in a })
    }
    public func header(_ name: String) -> String? { headers[name.lowercased()] }
}

public enum ConnectionError: Error, Equatable, Sendable {
    /// 403, 429 or a server error: the service is refusing or overloaded; try again later.
    case notResponding(status: Int, retryAfter: TimeInterval?)
    /// The channel does not exist, is private or banned.
    case notFound
    case tooLarge
    case unreadable(String)
}

public protocol ConnectionSource: Sendable {
    var kind: BuiltInConnection { get }
    /// Fetches and parses one stored address. Throws `ConnectionError` or `FeedParseError`.
    func fetch(_ url: URL, name: String, http: any ConnectionHTTP) async throws -> ParsedFeed
}

public enum ConnectionAgent {
    /// Names the app with no personal detail.
    public static let userAgent = "macos:dev.mpuricelli.counterphase:1.0 (Counterphase personal reader)"
    public static let maxBytes = 3 * 1024 * 1024

    static func check(_ r: ConnectionHTTPResponse) throws -> Data {
        switch r.status {
        case 200..<300: break
        case 404, 410: throw ConnectionError.notFound
        case 403, 429, 500...599: throw ConnectionError.notResponding(status: r.status, retryAfter: r.retryAfter)
        default: throw ConnectionError.unreadable("HTTP \(r.status)")
        }
        guard r.data.count <= maxBytes else { throw ConnectionError.tooLarge }
        return r.data
    }
}

/// A host a reader-supplied address may name: a public DNS name of letters, digits, dots and hyphens, with a top-level
/// label of letters (or punycode). IP literals in any notation, localhost, `.local` and other private-network names are
/// refused, so an address from a feed or a paste cannot point Counterphase at this Mac or the LAN.
public enum PublicHost {
    public static func isPublic(_ host: String) -> Bool {
        let host = host.lowercased()
        guard host.contains("."), !host.hasPrefix("."), !host.hasSuffix("."), host.count <= 253, !host.contains(".."),
              host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }),
              let tld = host.split(separator: ".").last else { return false }
        guard tld.hasPrefix("xn--") || (tld.count >= 2 && tld.allSatisfy(\.isLetter)) else { return false }
        return !privateSuffixes.contains(where: { host == $0 || host.hasSuffix("." + $0) })
    }

    /// Names that resolve only on this Mac or a private network.
    static let privateSuffixes = ["localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp",
                                  "private", "home.arpa", "in-addr.arpa", "ip6.arpa"]
}

/// The app's HTTP client: an ephemeral URLSession without cookies or a cache. For hosts the reader or a feed named
/// (untrusted), it also caps the body and limits where redirects may go.
public struct URLSessionConnectionHTTP: ConnectionHTTP {
    /// Where a redirect may lead.
    public enum Redirects: Sendable, Equatable {
        /// Anywhere (known, fixed hosts).
        case any
        /// Only the host first asked, over https (or the same scheme).
        case sameHost
        /// Only public hosts (PublicHost), over https (or the same scheme): never this Mac or the LAN.
        case publicHosts

        public func allows(from original: URL?, to next: URL?) -> Bool {
            guard self != .any else { return true }
            guard let original, let next, let to = next.host(percentEncoded: false)?.lowercased(),
                  let scheme = next.scheme?.lowercased() else { return false }
            guard scheme == "https" || scheme == original.scheme?.lowercased() else { return false }
            switch self {
            case .any: return true
            case .sameHost: return to == original.host(percentEncoded: false)?.lowercased()
            case .publicHosts: return PublicHost.isPublic(to)
            }
        }
    }

    /// The most an untrusted host's answer may hold.
    public static let untrustedMaxBytes = 2 * 1024 * 1024
    /// For hosts named by a post or a paste (Mastodon threads, podcast share pages): 2 MB at most, no redirect away.
    public static var untrusted: URLSessionConnectionHTTP { URLSessionConnectionHTTP(maxBytes: untrustedMaxBytes, redirects: .sameHost) }

    let session: URLSession
    /// The most a body may hold; nil reads it all.
    public let maxBytes: Int?
    public let redirects: Redirects

    public init(maxBytes: Int? = nil, redirects: Redirects = .any) {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.timeoutIntervalForRequest = 20
        c.httpAdditionalHeaders = ["User-Agent": ConnectionAgent.userAgent]
        self.maxBytes = maxBytes
        self.redirects = redirects
        session = URLSession(configuration: c, delegate: redirects == .any ? nil : RedirectGuard(redirects), delegateQueue: nil)
    }

    public func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        try await send(ConnectionHTTPRequest(url: url, headers: headers))
    }

    public func send(_ r: ConnectionHTTPRequest) async throws -> ConnectionHTTPResponse {
        var request = URLRequest(url: r.url)
        request.httpMethod = r.method
        request.httpBody = r.body
        for (k, v) in r.headers { request.setValue(v, forHTTPHeaderField: k) }
        let data: Data, response: URLResponse
        if let maxBytes {
            let (bytes, answer) = try await session.bytes(for: request)
            if answer.expectedContentLength > Int64(maxBytes) { bytes.task.cancel(); throw ConnectionError.tooLarge }
            data = try await Self.collect(bytes, max: maxBytes)
            response = answer
        } else {
            (data, response) = try await session.data(for: request)
        }
        guard let http = response as? HTTPURLResponse else { throw ConnectionError.unreadable("no answer") }
        let retry = http.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init)
        var fields: [String: String] = [:]
        for (k, v) in http.allHeaderFields { if let k = k as? String, let v = v as? String { fields[k] = v } }
        return ConnectionHTTPResponse(status: http.statusCode, data: data, retryAfter: retry, headers: fields)
    }

    /// Reads a body, stopping with `.tooLarge` once it passes `max` bytes.
    static func collect<S: AsyncSequence>(_ bytes: S, max: Int) async throws -> Data where S.Element == UInt8 {
        var data = Data()
        for try await byte in bytes {
            data.append(byte)
            if data.count > max { throw ConnectionError.tooLarge }
        }
        return data
    }

    final class RedirectGuard: NSObject, URLSessionTaskDelegate, Sendable {
        let policy: Redirects
        init(_ policy: Redirects) { self.policy = policy }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? {
            policy.allows(from: task.originalRequest?.url, to: request.url) ? request : nil
        }
    }
}

// MARK: - Telegram channels

public struct TelegramChannelSource: ConnectionSource {
    public var kind: BuiltInConnection { .telegramChannel }
    public init() {}

    public func fetch(_ url: URL, name: String, http: any ConnectionHTTP) async throws -> ParsedFeed {
        let r = try await http.get(url, headers: ["Accept": "text/html", "User-Agent": ConnectionAgent.userAgent])
        let data = try ConnectionAgent.check(r)
        do { return try TelegramChannelParser.parse(data, channel: name) } catch FeedParseError.notAFeed { throw ConnectionError.notFound }
    }
}
