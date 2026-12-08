// The URL sessions every hosted model request goes through: classifier, summary, deep summary and draft. One
// ephemeral session per origin (no cookies, no cache, no stored credentials) whose delegate refuses any redirect that
// leaves that origin, so mail text and an API key can only reach the origin the user consented to. Local model
// detection does not use these: it is a metadata-only GET to 127.0.0.1/localhost (`HTTPLocalServerProber`).

import Foundation

public enum ModelSessions {
    private static let cache = SessionCache()

    /// The shared session for `url`'s origin. Sessions are kept for the life of the app (one per origin in use).
    public static func session(for url: URL) -> URLSession {
        guard let origin = Origin(url) else { return make(origin: nil) }
        return cache.session(for: origin) { make(origin: origin) }
    }

    /// A new pinned session. Tests pass a configuration with a fake `URLProtocol`; the app uses `.ephemeral`.
    public static func make(for url: URL, configuration: URLSessionConfiguration = .ephemeral) -> URLSession {
        make(origin: Origin(url), configuration: configuration)
    }

    static func make(origin: Origin?, configuration: URLSessionConfiguration = .ephemeral) -> URLSession {
        let c = configuration
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        c.urlCredentialStorage = nil
        return URLSession(configuration: c, delegate: SameOriginRedirects(origin: origin), delegateQueue: nil)
    }
}

/// Follows a redirect only when it stays on the pinned origin (scheme, host and port all equal). Anything else is
/// refused: the task ends with the 3xx response, which the providers report as an HTTP error.
final class SameOriginRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    let origin: Origin?
    init(origin: Origin?) { self.origin = origin }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(Self.allows(from: origin, to: request.url) ? request : nil)
    }

    static func allows(from origin: Origin?, to url: URL?) -> Bool {
        guard let origin, let url, let next = Origin(url) else { return false }
        return next == origin
    }
}

private final class SessionCache: @unchecked Sendable {
    private let lock = NSLock()
    private var sessions: [Origin: URLSession] = [:]

    func session(for origin: Origin, make: () -> URLSession) -> URLSession {
        lock.lock(); defer { lock.unlock() }
        if let s = sessions[origin] { return s }
        let s = make()
        sessions[origin] = s
        return s
    }
}
