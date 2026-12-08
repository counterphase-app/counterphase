// Send-only agent dispatch (docs/briefs/counterphase-agent-dispatch.md; Marc, 2 December 2026): Counterphase sends a
// prompt, or an item plus a prompt, to a personal agent over the agent's own documented API and records that it was
// sent. Replies come back through the agent's own channel or as counterphase.post/1 posts. No listener, no chat, no
// approvals: people set their agents' permissions in the agents themselves.
//
// `AgentConnector` is the seam for each agent API. Hermes (Runs API) is the first; Grok (xAI Responses) and A2A
// clients slot in as further conformances with their own `AgentConnectorKind`.

import Foundation
import CounterphaseModels

public enum AgentConnectorKind: String, Codable, Sendable, CaseIterable {
    /// Hermes Agent's API server: POST /v1/runs (Idempotency-Key, session_id), GET /v1/runs/{id}, /health, /v1/capabilities.
    case hermes

    public var label: String {
        switch self {
        case .hermes: "Hermes"
        }
    }

    /// The hover text in Settings.
    public var help: String {
        switch self {
        case .hermes: "Hermes Agent's API server (Runs API). Keep it bound to 127.0.0.1 and reach it over tailscale serve (https)."
        }
    }

    /// The most bytes of hand-over packet this API takes inline in one request. A connector with another real limit
    /// says so here; the app fits each packet to it.
    public var packetBytes: Int {
        switch self {
        case .hermes: DispatchLimits.packetBytes
        }
    }
}

/// One configured agent. The token is in the Keychain under `keyAccount`, bound to the exact base URL.
public struct DispatchConnection: Codable, Sendable, Hashable, Identifiable {
    /// "hermes", "hermes-2"; also the log's agent column.
    public var id: String
    public var kind: AgentConnectorKind
    public var name: String
    /// Normalised base URL: scheme, host, port and path (a Hermes profile lives under /p/<profile>).
    public var baseURL: URL
    /// The API-owned session every request from Counterphase joins, so Desktop and Telegram sessions are never shared.
    public var sessionID: String
    public var created: Date
    /// The last Test result.
    public var lastTest: ConnectorHealth?
    /// Per-agent hand-over mode: read-only, propose-only (default) or full.
    public var mode: HandoverMode

    public init(id: String, kind: AgentConnectorKind = .hermes, name: String, baseURL: URL, sessionID: String? = nil, created: Date,
                lastTest: ConnectorHealth? = nil, mode: HandoverMode = .default) {
        self.id = id; self.kind = kind; self.name = name; self.baseURL = baseURL
        self.sessionID = sessionID ?? "counterphase-" + UUID().uuidString.lowercased().prefix(13).replacingOccurrences(of: "-", with: "")
        self.created = created; self.lastTest = lastTest; self.mode = mode
    }

    enum CodingKeys: String, CodingKey { case id, kind, name, baseURL, sessionID, created, lastTest, mode }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decodeIfPresent(AgentConnectorKind.self, forKey: .kind) ?? .hermes
        name = try c.decode(String.self, forKey: .name)
        baseURL = try c.decode(URL.self, forKey: .baseURL)
        sessionID = try c.decode(String.self, forKey: .sessionID)
        created = try c.decode(Date.self, forKey: .created)
        lastTest = try c.decodeIfPresent(ConnectorHealth.self, forKey: .lastTest)
        mode = (try? c.decodeIfPresent(HandoverMode.self, forKey: .mode)) ?? .default
    }

    /// The Keychain account for this connection's token: a different address is a different account, so a token is
    /// never sent to an address it was not entered for.
    public var keyAccount: String { DispatchEndpoint.keychainAccount(id: id, base: baseURL) }

    /// "https://hermes.example.ts.net" (scheme, host, port), as the window's "This goes to … at …" line shows it.
    public var originLabel: String { Origin(baseURL)?.description ?? baseURL.absoluteString }
}

/// What the agent's API says it supports. Sending needs `runs`.
public struct ConnectorCapabilities: Codable, Sendable, Hashable {
    public var runs: Bool
    public var status: Bool
    public var events: Bool
    public var stop: Bool

    public init(runs: Bool = false, status: Bool = false, events: Bool = false, stop: Bool = false) {
        self.runs = runs; self.status = status; self.events = events; self.stop = stop
    }
}

/// The Test button's result.
public struct ConnectorHealth: Codable, Sendable, Hashable {
    public var ok: Bool
    public var version: String?
    public var model: String?
    public var platform: String?
    public var capabilities: ConnectorCapabilities
    /// Every feature flag the agent reported as on, for the hover text.
    public var features: [String]
    public var checked: Date

    public init(ok: Bool, version: String? = nil, model: String? = nil, platform: String? = nil, capabilities: ConnectorCapabilities,
                features: [String] = [], checked: Date) {
        self.ok = ok; self.version = version; self.model = model; self.platform = platform; self.capabilities = capabilities
        self.features = features; self.checked = checked
    }

    /// "Hermes 0.9 · model x · runs, status" for the Settings line.
    public var summary: String {
        var parts: [String] = []
        if let v = version, !v.isEmpty { parts.append(v) }
        if let m = model, !m.isEmpty { parts.append(m) }
        var caps: [String] = []
        if capabilities.runs { caps.append("runs") }
        if capabilities.status { caps.append("status") }
        if capabilities.events { caps.append("events") }
        if capabilities.stop { caps.append("stop") }
        parts.append(caps.isEmpty ? "no Runs API" : caps.joined(separator: ", "))
        return parts.joined(separator: " · ")
    }
}

/// One request as the connector encodes it.
public struct OutgoingRequest: Sendable, Hashable {
    /// The prompt, or the hand-over packet (prompt on top, the item fenced as untrusted).
    public var input: String
    /// The standing instruction that goes with every request.
    public var instructions: String
    public var sessionID: String

    public init(input: String, instructions: String, sessionID: String) {
        self.input = input; self.instructions = instructions; self.sessionID = sessionID
    }
}

public struct SubmitReceipt: Sendable, Hashable {
    public var runID: String
    /// The agent recognised the Idempotency-Key and returned the original run.
    public var replayed: Bool
}

/// One GET of a run.
public struct RemoteRunStatus: Sendable, Hashable {
    public var status: String
    public var terminal: Bool
    public var output: String?
    public var error: String?
}

/// Failures in plain words. None carries a token or a header.
public enum ConnectorError: Error, Sendable, Hashable {
    case insecureEndpoint
    case missingToken
    case unauthorized
    case notFound
    /// The same Idempotency-Key with different bytes: never resend under a new body.
    case idempotencyConflict
    /// The session belongs to another surface (Desktop, Telegram).
    case sessionRefused
    case rateLimited(retryAfter: Int?)
    case unavailable(retryAfter: Int?)
    case redirectRefused(status: Int)
    case http(status: Int, code: String?)
    /// A URLError code; `maybeDelivered` when the request may have left this Mac.
    case transport(code: Int, maybeDelivered: Bool)
    case unreadable
    case unsupported(String)

    /// Worth trying again by itself, with the same key and bytes, within the automatic window.
    public var retryable: Bool {
        switch self {
        case .rateLimited, .unavailable, .transport: true
        case .http(let status, _): status >= 500
        default: false
        }
    }

    /// The request may have reached the agent (so a later resend must use the same key and bytes, or not happen).
    public var maybeDelivered: Bool {
        switch self {
        case .transport(_, let maybe): maybe
        case .http(let status, _): status >= 500
        case .unreadable, .unavailable, .rateLimited: true
        default: false
        }
    }

    public var retryAfter: Int? {
        switch self {
        case .rateLimited(let s), .unavailable(let s): s
        default: nil
        }
    }

    public var message: String {
        switch self {
        case .insecureEndpoint: "Use https, or http only on this Mac."
        case .missingToken: "No key saved for this agent. Add it in Settings → Agents."
        case .unauthorized: "The agent refused the key."
        case .notFound: "The agent's address has no Runs API here."
        case .idempotencyConflict: "The agent already has a different request under this id."
        case .sessionRefused: "The agent refused the session."
        case .rateLimited: "The agent is busy; trying again shortly."
        case .unavailable: "The agent is not ready; trying again shortly."
        case .redirectRefused(let s): "The agent's address redirected elsewhere (HTTP \(s)); nothing was followed."
        case .http(let s, let code): "The agent answered HTTP \(s)" + (code.map { " (\($0))" } ?? "") + "."
        case .transport(_, let maybe): maybe ? "The connection dropped; it may have arrived." : "Could not reach the agent."
        case .unreadable: "The agent's answer could not be read."
        case .unsupported(let what): what
        }
    }
}

/// An agent API. Implementations never log or return the token.
public protocol AgentConnector: Sendable {
    var connection: DispatchConnection { get }
    /// Health and capabilities, for the Test button.
    func probe() async throws -> ConnectorHealth
    /// The exact request bytes. Called once, before anything is sent; retries replay these bytes.
    func encode(_ request: OutgoingRequest) throws -> Data
    func submit(body: Data, idempotencyKey: String) async throws -> SubmitReceipt
    /// One status check.
    func status(runID: String) async throws -> RemoteRunStatus
}
