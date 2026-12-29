// Agent questions, slice 5 (docs/proposals/2026-12-04-agent-questions-fable.md; MEMORY.md 2026-12-04 "Agent questions
// decisions"): answering a T3 Code question from Counterphase. Protocol confirmed by the spike (docs/specs/agent-replies-1.md)
// against T3 Code 0.1.13:
//   1. the port from `~/.t3/userdata/server-runtime.json` (read at send time; it changes when T3 Code restarts);
//   2. POST /api/auth/websocket-ticket/rpc with the owner's scoped bearer token → a short-lived ticket;
//   3. a WebSocket to /ws?orchestrationProtocol=2&wsTicket=… speaking Effect RPC as JSON text frames;
//   4. one `orchestration.dispatchCommand` request carrying `runtime-request.respond` with answers keyed by question id.
// Only loopback is ever contacted. The token never leaves this file except in the Authorization header; it is never
// logged, shown or written anywhere but the Keychain. Approvals and secret requests are never answered from here
// (owner, 4 December 2026): `answers` is the only field this client sends.
// Foundation only.

import Foundation

/// Where T3 Code's local server listens, from its runtime descriptor.
public struct T3Runtime: Sendable, Equatable {
    public var port: Int
    public var serverVersion: String?

    /// The descriptor beside `statev2.sqlite`; nil when it is missing, unreadable or names a port out of range.
    public static func read(userdata folder: URL) -> T3Runtime? {
        guard let data = try? Data(contentsOf: folder.appending(path: "server-runtime.json")) else { return nil }
        return parse(data)
    }

    static func parse(_ data: Data) -> T3Runtime? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let port = (o["port"] as? Int) ?? (o["port"] as? NSNumber)?.intValue ?? 0
        guard (1...65_535).contains(port) else { return nil }
        // Counterphase only talks to this Mac: an origin naming another host is not used.
        if let origin = o["origin"] as? String, let host = URL(string: origin)?.host, !["127.0.0.1", "localhost", "::1"].contains(host) {
            return nil
        }
        return T3Runtime(port: port, serverVersion: o["serverVersion"] as? String)
    }
}

/// One answer to one question: the chosen option labels (several for multi-select), or the owner's own words.
public enum T3Answer: Sendable, Equatable {
    case options([String])
    case text(String)

    var json: Any {
        switch self {
        case .options(let labels): labels.count == 1 ? labels[0] as Any : labels as Any
        case .text(let text): text as Any
        }
    }
}

/// What happened to a reply, in the owner's terms.
public enum T3ReplyOutcome: Sendable, Equatable {
    /// T3 Code took the answer.
    case accepted
    /// The question was already answered or ended: nothing was sent.
    case gone
    /// T3 Code is not running, or its runtime file names no port.
    case notRunning
    /// The token was refused (revoked or expired): ask for Allow replies again.
    case unauthorised
    /// T3 Code refused this answer; the reason is T3 Code's own words, clipped.
    case refused(String)
    /// The connection ended or timed out after the answer may have arrived. Re-read before any retry.
    case unclear
}

/// The pure parts: the RPC frame we send and how T3 Code's replies read.
public enum T3ReplyProtocol {
    public static let method = "orchestration.dispatchCommand"

    /// The `runtime-request.respond` command for a question.
    public static func command(commandID: String, thread: String, request: String, answers: [String: T3Answer]) -> [String: Any] {
        ["type": "runtime-request.respond", "commandId": commandID, "threadId": thread, "requestId": request,
         "answers": answers.mapValues(\.json)]
    }

    /// A follow-up turn for an existing thread, as T3 Code's own `t3 thread send` queues it: a busy thread takes it
    /// as its next turn and nothing running is interrupted. Text only; no attachments, no model or mode changes.
    public static func followUp(commandID: String, messageID: String, thread: String, text: String) -> [String: Any] {
        ["type": "message.dispatch", "commandId": commandID, "threadId": thread, "messageId": messageID, "text": text,
         "attachments": [] as [Any], "dispatchMode": ["type": "queue_after_active"], "createdBy": "user", "creationSource": "web"]
    }

    /// Marks a T3 Code thread settled or unsettled so archive/undo stays in sync with T3 Code's sidebar.
    public static func settle(commandID: String, thread: String, settled: Bool) -> [String: Any] {
        ["type": settled ? "thread.settle" : "thread.unsettle", "commandId": commandID, "threadId": thread]
    }

    /// One Effect RPC request frame.
    public static func frame(id: String, command: [String: Any]) throws -> String {
        let o: [String: Any] = ["_tag": "Request", "id": id, "tag": method, "payload": command, "headers": [] as [Any]]
        let data = try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }

    /// What a server frame says about request `id`: nil when it is about something else (a ping, another request).
    public static func outcome(of text: String, id: String) -> T3ReplyOutcome? {
        guard let parsed = try? JSONSerialization.jsonObject(with: Data(text.utf8)) else { return nil }
        let frames = (parsed as? [[String: Any]]) ?? [(parsed as? [String: Any]) ?? [:]]
        for f in frames {
            let tag = f["_tag"] as? String
            if tag == "Defect" || tag == "ClientProtocolError" { return .refused(clipped(describe(f))) }
            guard tag == "Exit", (f["requestId"] as? String) == id || (f["requestId"] as? NSNumber)?.stringValue == id,
                  let exit = f["exit"] as? [String: Any] else { continue }
            if exit["_tag"] as? String == "Success" { return .accepted }
            let why = describe(exit)
            let lower = why.lowercased()
            if lower.contains("was not found") || lower.contains(" is resolved") || lower.contains(" is cancelled")
                || lower.contains(" is expired") || lower.contains("not_resumable") { return .gone }
            if lower.contains("scope") || lower.contains("unauthori") || lower.contains("forbidden") { return .unauthorised }
            return .refused(clipped(why))
        }
        return nil
    }

    /// Every string in a failure, joined: Effect's causes nest the message a few levels down.
    static func describe(_ v: Any) -> String {
        var out: [String] = []
        func walk(_ v: Any, depth: Int) {
            guard depth < 8, out.count < 12 else { return }
            if let s = v as? String { out.append(s) }
            else if let d = v as? [String: Any] { for k in d.keys.sorted() where k != "_tag" || depth == 0 { walk(d[k]!, depth: depth + 1) } }
            else if let a = v as? [Any] { for x in a { walk(x, depth: depth + 1) } }
        }
        walk(v, depth: 0)
        return out.joined(separator: " ")
    }

    static func clipped(_ s: String) -> String {
        let one = s.split(whereSeparator: \.isNewline).joined(separator: " ")
        return one.count > 160 ? String(one.prefix(159)) + "…" : one
    }
}

/// The live client. One reply per call: ticket, connect, send, wait for the exit, close.
public struct T3ReplyClient: Sendable {
    /// Reads the runtime descriptor at send time (its port changes when T3 Code restarts).
    public var readRuntime: @Sendable () -> T3Runtime?
    public var timeout: TimeInterval

    public init(userdata: URL, timeout: TimeInterval = 10) {
        self.init(runtime: { T3Runtime.read(userdata: userdata) }, timeout: timeout)
    }

    /// For a sandboxed caller: `runtime` reads the descriptor inside its folder grant.
    public init(runtime: @escaping @Sendable () -> T3Runtime?, timeout: TimeInterval = 10) {
        self.readRuntime = runtime; self.timeout = timeout
    }

    /// Checks a key without sending anything: T3 Code issues a connection ticket only for a key it accepts.
    public func check(token: String) async -> T3ReplyOutcome {
        guard let runtime = readRuntime() else { return .notRunning }
        let session = Self.session(timeout)
        defer { session.invalidateAndCancel() }
        switch await ticket(token: token, port: runtime.port, session: session) {
        case .success: return .accepted
        case .failure(let outcome): return outcome.value
        }
    }

    public func respond(token: String, thread: String, request: String, answers: [String: T3Answer]) async -> T3ReplyOutcome {
        let commandID = "counterphase:" + UUID().uuidString.lowercased()
        return await dispatch(token: token, command: T3ReplyProtocol.command(
            commandID: commandID, thread: thread, request: request, answers: answers))
    }

    /// Sends the owner's follow-up message to an existing thread; T3 Code queues it after any running turn.
    public func send(token: String, thread: String, text: String) async -> T3ReplyOutcome {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .refused("The message is empty.") }
        let id = UUID().uuidString.lowercased()
        return await dispatch(token: token, command: T3ReplyProtocol.followUp(
            commandID: "counterphase:" + id, messageID: "counterphase-msg:" + id, thread: thread, text: trimmed))
    }

    /// Marks an existing T3 Code thread settled (archived) or unsettled (restored).
    public func settle(token: String, thread: String, settled: Bool) async -> T3ReplyOutcome {
        let id = UUID().uuidString.lowercased()
        return await dispatch(token: token, command: T3ReplyProtocol.settle(
            commandID: "counterphase:" + id, thread: thread, settled: settled))
    }

    /// One `orchestration.dispatchCommand`: ticket, connect, send, wait for its exit, close.
    func dispatch(token: String, command: [String: Any]) async -> T3ReplyOutcome {
        guard let runtime = readRuntime() else { return .notRunning }
        let session = Self.session(timeout)
        defer { session.invalidateAndCancel() }

        // 1. A ticket for the RPC route.
        let ticket: String
        switch await self.ticket(token: token, port: runtime.port, session: session) {
        case .success(let t): ticket = t
        case .failure(let outcome): return outcome.value
        }

        // 2. The socket and one request. Nothing was sent before this point, so every failure above is safe to retry.
        var parts = URLComponents(string: "ws://127.0.0.1:\(runtime.port)/ws")!
        parts.queryItems = [URLQueryItem(name: "orchestrationProtocol", value: "2"), URLQueryItem(name: "wsTicket", value: ticket)]
        let socket = session.webSocketTask(with: parts.url!)
        socket.resume()
        defer { socket.cancel(with: .normalClosure, reason: nil) }
        let id = "1"
        guard let frame = try? T3ReplyProtocol.frame(id: id, command: command) else { return .refused("The message couldn't be written.") }
        do {
            try await socket.send(.string(frame))
        } catch {
            // The handshake failed before our frame went out.
            return .notRunning
        }
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let message: URLSessionWebSocketTask.Message
            do { message = try await Self.receive(socket, by: deadline) } catch { return .unclear }
            let text: String
            switch message {
            case .string(let s): text = s
            case .data(let d): text = String(decoding: d, as: UTF8.self)
            @unknown default: continue
            }
            if text.contains("\"Ping\"") { try? await socket.send(.string(#"{"_tag":"Pong"}"#)) }
            if let outcome = T3ReplyProtocol.outcome(of: text, id: id) { return outcome }
        }
        return .unclear
    }

    struct Stop: Error { var value: T3ReplyOutcome }

    static func session(_ timeout: TimeInterval) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.httpCookieStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config)
    }

    /// A short-lived ticket for the RPC socket. Nothing is sent to any chat here, so every failure is safe to retry.
    func ticket(token: String, port: Int, session: URLSession) async -> Result<String, Stop> {
        var ask = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/auth/websocket-ticket/rpc")!)
        ask.httpMethod = "POST"
        ask.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await session.data(for: ask)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if code == 401 || code == 403 { return .failure(Stop(value: .unauthorised)) }
            guard code == 200, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let t = o["ticket"] as? String, !t.isEmpty else {
                return .failure(Stop(value: .refused("T3 Code didn't open a connection (\(code)).")))
            }
            return .success(t)
        } catch {
            return .failure(Stop(value: .notRunning))
        }
    }

    /// One frame, or an error at the deadline. The socket is closed at the deadline so a pending receive ends too
    /// (a socket's receive does not end on task cancellation alone).
    static func receive(_ socket: URLSessionWebSocketTask, by deadline: Date) async throws -> URLSessionWebSocketTask.Message {
        try await withThrowingTaskGroup(of: URLSessionWebSocketTask.Message.self) { group in
            group.addTask { try await socket.receive() }
            group.addTask {
                try? await Task.sleep(for: .seconds(max(0.1, deadline.timeIntervalSinceNow)))
                if !Task.isCancelled { socket.cancel(with: .goingAway, reason: nil) }
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }
}
