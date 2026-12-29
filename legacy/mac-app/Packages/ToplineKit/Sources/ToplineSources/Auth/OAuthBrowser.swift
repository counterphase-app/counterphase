import AuthenticationServices
import Foundation
import Network
import ToplineCore
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

public enum OAuthBrowser {
    /// The caller supplies its active window. Custom schemes use the system authentication
    /// session. Loopback redirects use the default browser and a temporary loopback listener.
    public static func authorizer(
        presentationAnchor: @escaping @MainActor @Sendable () -> ASPresentationAnchor
    ) -> OAuthClient.WebAuth {
        { redirect, authorizationURL in
            if redirect.scheme == "http", redirect.host == "127.0.0.1" {
                return try await OAuthLoopback().run(redirect, authorizationURL: authorizationURL)
            }
            guard let scheme = redirect.scheme, scheme != "http", scheme != "https" else {
                throw SourceError.invalidResponse("Use a custom scheme or an IPv4 loopback OAuth redirect.")
            }
            let callback = try await OAuthAuthenticationSession(anchor: presentationAnchor)
                .run(url: authorizationURL(redirect), scheme: scheme)
            return (redirect, callback)
        }
    }
}

@MainActor
private final class OAuthAuthenticationSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let anchor: @MainActor () -> ASPresentationAnchor
    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, Error>?

    init(anchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.anchor = anchor
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { anchor() }

    func run(url: URL, scheme: String) async throws -> URL {
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                // AuthenticationServices calls this on its own XPC queue, not the main thread. The handler must not
                // inherit this class's main-actor isolation, or Swift's isolation check traps the app.
                let completion: @Sendable (URL?, (any Error)?) -> Void = { [weak self] url, error in
                    let cancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                    let reason = error.map { ($0 as NSError).localizedDescription } ?? "no details"
                    Task { @MainActor in
                        if let url { self?.finish(.success(url)) }
                        else if cancelled { self?.finish(.failure(CancellationError())) }
                        else { self?.finish(.failure(SourceError.transient("The sign-in window failed: \(reason)"))) }
                    }
                }
                let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme, completionHandler: completion)
                self.session = session
                session.presentationContextProvider = self
                if !session.start() {
                    finish(.failure(SourceError.transient("Could not open the OAuth browser session.")))
                }
            }
        } onCancel: {
            Task { @MainActor in self.finish(.failure(CancellationError())) }
        }
    }

    private func finish(_ result: Result<URL, Error>) {
        guard let continuation else { return }
        self.continuation = nil
        session?.cancel()
        session = nil
        continuation.resume(with: result)
    }
}

@MainActor
private final class OAuthLoopback {
    private var listener: NWListener?
    private var connections: [ObjectIdentifier: NWConnection] = [:]
    private var continuation: CheckedContinuation<(URL, URL), Error>?
    private var timeout: Task<Void, Never>?
    private var callbackInProgress = false
    private var redirect: URL?
    private var expectedState: String?

    func run(_ configured: URL, authorizationURL: @escaping OAuthClient.AuthorizationURL) async throws -> (URL, URL) {
        guard let redirect = URLComponents(url: configured, resolvingAgainstBaseURL: false),
              redirect.user == nil, redirect.password == nil, redirect.query == nil, redirect.fragment == nil,
              let port = UInt16(exactly: redirect.port ?? 0) else {
            throw SourceError.invalidResponse("Invalid loopback OAuth redirect.")
        }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
        let listener: NWListener
        do {
            listener = try NWListener(using: parameters)
        } catch {
            throw SourceError.transient("Could not bind the OAuth loopback listener.")
        }
        self.listener = listener
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                timeout = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(180)) } catch { return }
                    self?.finish(.failure(SourceError.transient("The OAuth callback timed out.")))
                }
                listener.stateUpdateHandler = { [weak self] state in
                    Task { @MainActor in
                        switch state {
                        case .ready:
                            self?.open(redirect, authorizationURL: authorizationURL)
                        case .failed, .cancelled:
                            self?.finish(.failure(SourceError.transient("The OAuth loopback listener stopped.")))
                        default: break
                        }
                    }
                }
                listener.newConnectionHandler = { [weak self] connection in
                    Task { @MainActor in
                        guard let self else { connection.cancel(); return }
                        self.accept(connection)
                    }
                }
                listener.start(queue: .main)
            }
        } onCancel: {
            Task { @MainActor in self.finish(.failure(CancellationError())) }
        }
    }

    private func open(_ configured: URLComponents, authorizationURL: OAuthClient.AuthorizationURL) {
        guard let listener, let port = listener.port else {
            finish(.failure(SourceError.transient("The OAuth loopback listener has no port.")))
            return
        }
        var bound = configured
        bound.port = Int(port.rawValue)
        if bound.path.isEmpty { bound.path = "/" }
        do {
            guard let redirect = bound.url else { throw SourceError.invalidResponse("Invalid loopback OAuth redirect.") }
            let url = try authorizationURL(redirect)
            self.redirect = redirect
            expectedState = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "state" })?.value
            #if os(macOS)
            if !NSWorkspace.shared.open(url) {
                throw SourceError.transient("Could not open the OAuth browser.")
            }
            #elseif os(iOS)
            UIApplication.shared.open(url) { [weak self] opened in
                if !opened { self?.finish(.failure(SourceError.transient("Could not open the OAuth browser."))) }
            }
            #endif
        } catch {
            finish(.failure(error))
        }
    }

    private func accept(_ connection: NWConnection) {
        guard let redirect, connections.count < 8, !callbackInProgress, continuation != nil else {
            connection.cancel()
            return
        }
        connections[ObjectIdentifier(connection)] = connection
        connection.start(queue: .main)
        receive(connection, redirect: redirect, expectedState: expectedState)
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            self?.close(connection)
        }
    }

    private func receive(_ connection: NWConnection, redirect: URL, expectedState: String?, prefix: Data = Data()) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, ended, error in
            Task { @MainActor in
                guard let self, self.connections[ObjectIdentifier(connection)] != nil else { return }
                var request = prefix
                request.append(data ?? Data())
                guard request.count <= 8192, error == nil else { self.close(connection); return }
                if request.range(of: Data("\r\n\r\n".utf8)) == nil {
                    if ended { self.close(connection) }
                    else { self.receive(connection, redirect: redirect, expectedState: expectedState, prefix: request) }
                    return
                }
                self.respond(to: connection, request: request, redirect: redirect, expectedState: expectedState)
            }
        }
    }

    private func respond(to connection: NWConnection, request: Data, redirect: URL, expectedState: String?) {
        let callback = Self.callback(from: request, redirect: redirect, expectedState: expectedState)
        let valid = callback != nil && !callbackInProgress
        if valid { callbackInProgress = true }
        let status = valid ? "200 OK" : "404 Not Found"
        let text = valid ? "Return to Topline to finish signing in. You may close this tab." : "Callback not found."
        let response = "HTTP/1.1 \(status)\r\nContent-Type: text/plain; charset=utf-8\r\n"
            + "Cache-Control: no-store\r\nConnection: close\r\nContent-Length: \(text.utf8.count)\r\n\r\n\(text)"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { [weak self] _ in
            Task { @MainActor in
                self?.close(connection)
                if valid, let callback { self?.finish(.success((redirect, callback))) }
            }
        })
    }

    private func close(_ connection: NWConnection) {
        connections.removeValue(forKey: ObjectIdentifier(connection))?.cancel()
    }

    private func finish(_ result: Result<(URL, URL), Error>) {
        guard let continuation else { return }
        self.continuation = nil
        timeout?.cancel()
        listener?.cancel()
        listener = nil
        for connection in connections.values { connection.cancel() }
        connections.removeAll()
        continuation.resume(with: result)
    }

    private static func callback(from request: Data, redirect: URL, expectedState: String?) -> URL? {
        let line = String(decoding: request, as: UTF8.self).prefix(while: { !$0.isNewline })
        let fields = line.split(separator: " ")
        guard fields.count == 3, fields[0] == "GET", fields[2].hasPrefix("HTTP/1."),
              fields[1].hasPrefix("/"), !fields[1].hasPrefix("//"),
              let target = URLComponents(string: String(fields[1])),
              var bound = URLComponents(url: redirect, resolvingAgainstBaseURL: false),
              target.percentEncodedPath == bound.percentEncodedPath, target.fragment == nil,
              let expectedState, target.queryItems?.filter({ $0.name == "state" }).map(\.value) == [expectedState] else {
            return nil
        }
        bound.percentEncodedQuery = target.percentEncodedQuery
        return bound.url
    }
}
