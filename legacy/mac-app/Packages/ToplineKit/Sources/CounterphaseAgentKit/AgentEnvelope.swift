// Push-first agents (docs/proposals/2026-12-03-agent-setup.md, slice 3; owner, 3 December 2026: "agents should decide
// what to push to Counterphase when they are ready"). One event from an agent is one `counterphase.envelope/1` file:
// a hello (asks to be allowed), a post (an update, question, request for input or a finished job) or a status line
// (a coding agent working, waiting or done). The helper `counterphase-agent` writes it atomically into the inbox;
// Counterphase imports it and deletes the file. No network, no listener.
//
// Signatures: HMAC-SHA256 with the agent's token (32 random bytes as 64 hex characters, minted by Counterphase when
// the owner clicks Allow) over the canonical bytes: the envelope as JSON with `sig` removed, keys sorted by code point,
// no whitespace, strings escaped as Python's `json.dumps(obj, sort_keys=True, separators=(",", ":"),
// ensure_ascii=False)` does, integers only. Base64 (standard, padded). The same rule as `counterphase.post/1`, so a
// remote writer in Python can sign without this library.
//
// This module is the helper's whole world: Foundation and CryptoKit only, so the bundled tool stays small.

import Foundation
import CryptoKit

public enum AgentEnvelopeEvent: String, Codable, Sendable, CaseIterable {
    /// The agent asks to be allowed (sent by `install`, and before the first post of an agent never seen).
    case hello
    case post
    case status
}

/// What a post is, in the agent's words.
public enum AgentPushKind: String, Codable, Sendable, CaseIterable {
    /// Something happened that the owner may want to know.
    case update
    /// A decision only the owner can make; with two or more options it is answered in Counterphase.
    case question
    /// The agent is blocked until the owner does something.
    case needsInput = "needs-input"
    /// Work the owner asked for is finished.
    case done
}

/// What kind of agent sends: a coding agent (sessions in a repository: Claude Code, Codex, T3 Code, Cursor) or a
/// personal agent (an assistant for the owner's life: Hermes). Coding agents' updates are rows under Needs you, Running
/// and Recent; only personal agents get a card under Personal agents (owner, 3 December 2026). A hello says it; the
/// agents `install` knows always have their own kind, whatever a hello says.
public enum AgentKind: String, Codable, Sendable, CaseIterable, Hashable {
    case coding, personal

    /// Coding agents known by id, for agents that never said (and hellos from before `kind` existed).
    public static let codingIDs: Set<String> = ["claude-code", "codex", "t3-code", "t3code", "cursor", "copilot", "github-copilot", "aider",
                                                "gemini-cli", "antigravity", "agy", "opencode", "amp", "windsurf", "cline", "goose", "zed", "devin", "jules"]

    /// The kind of an agent: its profile's for the known ones, else what it said, else coding for a known coding id
    /// and personal for the rest.
    public static func of(agent: String, declared: AgentKind? = nil) -> AgentKind {
        if let p = AgentProfile(agent: agent) { return p.kind }
        return declared ?? (codingIDs.contains(agent) ? .coding : .personal)
    }
}

public enum AgentPushPriority: String, Codable, Sendable, CaseIterable { case high, normal, low }

/// A coding agent's state. `idle` is what hooks send when a turn ends: the agent answered, nobody said it is done.
public enum AgentPushState: String, Codable, Sendable, CaseIterable { case working, waiting, done, idle }

public struct AgentPushOption: Codable, Sendable, Hashable {
    public var id: String
    public var label: String
    public init(id: String, label: String) { self.id = id; self.label = label }
}

public struct AgentEnvelopePost: Codable, Sendable, Hashable {
    public var kind: AgentPushKind
    public var title: String
    /// A small Markdown subset (paragraphs, lists, **bold**, [links](https://…)).
    public var body: String?
    /// https, or one of the coding and notes apps' own schemes.
    public var link: String?
    public var priority: AgentPushPriority?
    public var options: [AgentPushOption]?
    /// The hand-over id Counterphase gave the agent, when this finishes work handed over from it.
    public var handover: String?
    /// `ask`: the session that is waiting, so the question lands on that session's row (with its repository, branch,
    /// worktree folder and the app that hosts it).
    public var session: String?
    public var project: String?
    public var branch: String?
    public var folder: String?
    /// The bundle id of the app the agent runs in (Terminal, Ghostty, T3 Code…), for Open.
    public var host: String?
    /// `ask --if-question`: the question was read from the end of a transcript, not reported by the agent as waiting.
    /// Counterphase shows it as New, not Needs you (owner, 4 December 2026). Absent means confirmed.
    public var guessed: Bool?
    /// A tool step waiting for the owner's approval (a hook's permission prompt), verbatim: what it would do. Its
    /// presence makes the post an approval, not a question (7 December 2026).
    public var approval: AgentEnvelopeApproval?
    /// The model the session runs on, as its id ("claude-opus-5-5"), when the agent knows it.
    public var model: String?

    public init(kind: AgentPushKind, title: String, body: String? = nil, link: String? = nil, priority: AgentPushPriority? = nil,
                options: [AgentPushOption]? = nil, handover: String? = nil, session: String? = nil, project: String? = nil,
                branch: String? = nil, folder: String? = nil, host: String? = nil, guessed: Bool? = nil,
                approval: AgentEnvelopeApproval? = nil, model: String? = nil) {
        self.kind = kind; self.title = title; self.body = body; self.link = link; self.priority = priority
        self.options = options; self.handover = handover
        self.session = session; self.project = project; self.branch = branch; self.folder = folder; self.host = host
        self.guessed = guessed; self.approval = approval; self.model = model
    }
}

/// What a waiting tool step would do: "command" with the command, "file-change" with the path, "file-read", "web",
/// "tool" with the tool's name; `what` empty when the agent did not say.
public struct AgentEnvelopeApproval: Codable, Sendable, Hashable {
    public static let kinds: Set<String> = ["command", "file-change", "file-read", "web", "tool", "permission"]
    public var kind: String
    public var what: String
    public init(kind: String, what: String) { self.kind = kind; self.what = what }
}

public struct AgentEnvelopeStatus: Codable, Sendable, Hashable {
    public var state: AgentPushState
    /// One line the agent chose ("Waiting for approval to run the tests"). Hooks send none; Counterphase then uses a
    /// fixed label, so no prompt or reply text ever leaves the agent.
    public var line: String?
    /// The session or thread id: a later status for the same session replaces the earlier one.
    public var session: String?
    /// The folder's name, never its path.
    public var project: String?
    public var link: String?
    /// The branch, when it is a person's name for it.
    public var branch: String?
    /// The working folder's own name (a worktree's machine name is never shown; it matches a T3 Code thread).
    public var folder: String?
    /// The bundle id of the app the agent runs in, for Open.
    public var host: String?
    /// The model the session runs on, as its id ("claude-opus-5-5"), when the agent knows it.
    public var model: String?

    public init(state: AgentPushState, line: String? = nil, session: String? = nil, project: String? = nil, link: String? = nil,
                branch: String? = nil, folder: String? = nil, host: String? = nil, model: String? = nil) {
        self.state = state; self.line = line; self.session = session; self.project = project; self.link = link
        self.branch = branch; self.folder = folder; self.host = host; self.model = model
    }
}

public struct AgentEnvelope: Codable, Sendable, Hashable {
    public static let schemaID = "counterphase.envelope/1"

    public var schema: String
    /// Lower-case letters, digits and dashes: "claude-code", "codex", "hermes".
    public var agent: String
    /// How the agent calls itself ("Claude Code"). Shown in "Allow … to send you updates?".
    public var name: String?
    public var event: AgentEnvelopeEvent
    /// Unique per envelope (a UUID); a post's id in Counterphase.
    public var id: String
    /// ISO 8601 with a zone.
    public var ts: String
    /// The agent's pairing request. Unsigned envelopes (before the token arrived) are matched by it; signed ones keep
    /// it, so Counterphase can allow an agent again after its data was reset.
    public var request: String?
    /// A hello only: what kind of agent it is ("coding" or "personal"). Absent: decided by its id.
    public var kind: AgentKind?
    public var post: AgentEnvelopePost?
    public var status: AgentEnvelopeStatus?
    public var sig: String?

    public init(agent: String, name: String? = nil, event: AgentEnvelopeEvent, id: String = UUID().uuidString.lowercased(),
                ts: String, request: String? = nil, kind: AgentKind? = nil, post: AgentEnvelopePost? = nil, status: AgentEnvelopeStatus? = nil,
                sig: String? = nil) {
        schema = Self.schemaID
        self.agent = agent; self.name = name; self.event = event; self.id = id; self.ts = ts; self.request = request; self.kind = kind
        self.post = post; self.status = status; self.sig = sig
    }

    public var date: Date? { AgentEnvelopeDates.parse(ts) }
}

// MARK: - Limits and checks

public enum AgentEnvelopeLimits {
    public static let maxBytes = 64 * 1024
    public static let name = 60
    public static let title = 120
    public static let body = 4000
    public static let link = 2000
    public static let line = 200
    public static let session = 120
    public static let project = 60
    public static let branch = 120
    public static let folder = 120
    public static let host = 120
    public static let maxOptions = 6
    public static let optionLabel = 60
    public static let agentPattern = "^[a-z0-9][a-z0-9-]{0,39}$"
    public static let idPattern = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$"
    public static let dateTimePattern = #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$"#
    /// Links an agent may hand over: https, and the coding and notes apps' own schemes (Counterphase's list).
    public static let linkSchemes: Set<String> = ["https", "t3code", "vscode", "cursor", "obsidian"]
}

public struct AgentEnvelopeError: Error, Sendable, Hashable, CustomStringConvertible {
    public var reason: String
    public init(_ reason: String) { self.reason = reason }
    public var description: String { reason }
}

public enum AgentEnvelopeCheck {
    static func matches(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }
    /// Lengths count Unicode code points.
    static func len(_ s: String) -> Int { s.unicodeScalars.count }

    public static func isAgentID(_ s: String) -> Bool { matches(s, AgentEnvelopeLimits.agentPattern) }
    public static func isID(_ s: String) -> Bool { matches(s, AgentEnvelopeLimits.idPattern) }

    /// An allowed agent link, or nil: https with a host, or a shape-allow-listed app scheme; no user/password or hidden chars.
    public static func link(_ s: String) -> URL? {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, len(t) <= AgentEnvelopeLimits.link, !hasUnsafeScalars(t),
              let url = URL(string: t), let scheme = url.scheme?.lowercased(),
              AgentEnvelopeLimits.linkSchemes.contains(scheme), url.user == nil, url.password == nil else { return nil }
        switch scheme {
        case "https":
            return (url.host(percentEncoded: false) ?? "").isEmpty ? nil : url
        case "t3code":
            guard url.host?.lowercased() == "threads", url.query == nil, url.fragment == nil,
                  let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  c.percentEncodedPath.hasPrefix("/") else { return nil }
            let segs = c.percentEncodedPath.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
            guard segs.count == 2 else { return nil }
            for seg in segs {
                guard !seg.isEmpty else { return nil }
                let dec = String(seg).removingPercentEncoding ?? String(seg)
                guard !dec.isEmpty, dec != ".", dec != "..", !dec.contains("?"), !dec.contains("#") else { return nil }
            }
            return url
        case "vscode", "cursor":
            guard url.host?.lowercased() == "file", url.query == nil, url.fragment == nil,
                  let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  c.path.hasPrefix("/"), c.path.count > 1 else { return nil }
            let parts = c.path.split(separator: "/")
            guard !parts.isEmpty, !parts.contains("..") else { return nil }
            return url
        case "obsidian":
            guard url.host?.lowercased() == "open", url.fragment == nil,
                  let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  c.path.isEmpty || c.path == "/",
                  let items = c.queryItems, !items.isEmpty else { return nil }
            let ok: Set<String> = ["vault", "file", "path"]
            guard items.allSatisfy({ ok.contains($0.name) && !($0.value ?? "").isEmpty }) else { return nil }
            return url
        default:
            return nil
        }
    }

    private static func hasUnsafeScalars(_ s: String) -> Bool {
        s.unicodeScalars.contains { u in
            let v = u.value
            if v < 0x20 || (0x7F...0x9F).contains(v) { return true }
            switch v {
            case 0x00AD, 0x034F, 0x061C, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x180B...0x180E, 0x200B...0x200F,
                 0x202A...0x202E, 0x2060...0x206F, 0x3164, 0xFE00...0xFE0F, 0xFEFF, 0xFFA0, 0xFFF9...0xFFFB,
                 0x1D173...0x1D17A, 0xE0000...0xE007F, 0xE0100...0xE01EF:
                return true
            default: return false
            }
        }
    }

    /// Everything a reader of the envelope relies on. Nil when it is well formed.
    public static func problem(_ e: AgentEnvelope) -> AgentEnvelopeError? {
        let L = AgentEnvelopeLimits.self
        guard e.schema == AgentEnvelope.schemaID else { return .init("schema is not \(AgentEnvelope.schemaID)") }
        guard isAgentID(e.agent) else { return .init("agent is not a valid id (lower-case letters, digits and dashes)") }
        if let n = e.name, n.trimmingCharacters(in: .whitespaces).isEmpty || len(n) > L.name { return .init("name is empty or longer than \(L.name)") }
        guard isID(e.id) else { return .init("id is not a valid id") }
        guard matches(e.ts, L.dateTimePattern), e.date != nil else { return .init("ts is not an ISO 8601 time with a zone") }
        if let r = e.request, !isID(r) { return .init("request is not a valid id") }
        if e.kind != nil, e.event != .hello { return .init("only a hello says what kind of agent it is") }
        switch e.event {
        case .hello:
            guard e.post == nil, e.status == nil else { return .init("a hello carries no post or status") }
        case .post:
            guard let p = e.post, e.status == nil else { return .init("a post needs post and no status") }
            let title = p.title.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { return .init("title is empty") }
            guard len(p.title) <= L.title else { return .init("title is longer than \(L.title) characters") }
            if let b = p.body, len(b) > L.body { return .init("body is longer than \(L.body) characters") }
            if let l = p.link, link(l) == nil { return .init("link is not an https link or an allowed app link") }
            if let h = p.handover, !isID(h) { return .init("handover is not a valid id") }
            if let s = p.session, s.isEmpty || len(s) > L.session { return .init("session is empty or longer than \(L.session)") }
            if let problem = place(project: p.project, branch: p.branch, folder: p.folder, host: p.host) { return problem }
            if let m = p.model, let problem = model(m) { return problem }
            if let a = p.approval {
                guard AgentEnvelopeApproval.kinds.contains(a.kind) else { return .init("approval kind is not one of \(AgentEnvelopeApproval.kinds.sorted().joined(separator: ", "))") }
                guard len(a.what) <= L.body else { return .init("approval is longer than \(L.body) characters") }
            }
            if let options = p.options {
                guard options.count <= L.maxOptions else { return .init("more than \(L.maxOptions) options") }
                var ids = Set<String>()
                for o in options {
                    guard isID(o.id), ids.insert(o.id).inserted else { return .init("option id \(o.id) is not a unique id") }
                    let label = o.label.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !label.isEmpty, len(o.label) <= L.optionLabel else { return .init("option \(o.id) has an empty or long label") }
                }
            }
        case .status:
            guard let s = e.status, e.post == nil else { return .init("a status needs status and no post") }
            if let l = s.line, len(l) > L.line { return .init("line is longer than \(L.line) characters") }
            if let s = s.session, s.isEmpty || len(s) > L.session { return .init("session is empty or longer than \(L.session)") }
            if let p = s.project, len(p) > L.project { return .init("project is longer than \(L.project)") }
            if let l = s.link, link(l) == nil { return .init("link is not an https link or an allowed app link") }
            if let problem = place(project: nil, branch: s.branch, folder: s.folder, host: s.host) { return problem }
            if let m = s.model, let problem = model(m) { return problem }
        }
        return nil
    }

    /// Where the agent works: short names only.
    static func place(project: String?, branch: String?, folder: String?, host: String?) -> AgentEnvelopeError? {
        let L = AgentEnvelopeLimits.self
        if let p = project, len(p) > L.project { return .init("project is longer than \(L.project)") }
        if let b = branch, b.isEmpty || len(b) > L.branch { return .init("branch is empty or longer than \(L.branch)") }
        if let f = folder, f.isEmpty || len(f) > L.folder || f.contains("/") { return .init("folder is a name, not a path") }
        if let h = host, !matches(h, #"^[A-Za-z0-9][A-Za-z0-9.-]{0,119}$"#) { return .init("host is not a bundle id") }
        return nil
    }

    /// A model id: "claude-opus-5-5", "gpt-6.2-sol", "us.anthropic.claude-opus-5-5-v1:0", "claude-opus-5-5[1m]".
    static func model(_ m: String) -> AgentEnvelopeError? {
        matches(m, #"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,79}$"#) ? nil : .init("model is not a model id")
    }

    /// Reads one file's bytes. Unknown fields are refused, so a typo is caught rather than dropped.
    public static func decode(_ data: Data) -> Result<AgentEnvelope, AgentEnvelopeError> {
        guard data.count <= AgentEnvelopeLimits.maxBytes else { return .failure(.init("larger than 64 KB")) }
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return .failure(.init("not a JSON object")) }
        let top: Set<String> = ["schema", "agent", "name", "event", "id", "ts", "request", "kind", "post", "status", "sig"]
        for key in obj.keys where !top.contains(key) { return .failure(.init("unknown field \(key)")) }
        if let n = AgentCanonical.firstFloat(obj) { return .failure(.init("\(n) is not a whole number")) }
        do {
            let e = try JSONDecoder().decode(AgentEnvelope.self, from: data)
            if let p = problem(e) { return .failure(p) }
            return .success(e)
        } catch {
            return .failure(.init("a field is missing or has the wrong type"))
        }
    }
}

// MARK: - Canonical bytes and signatures

/// The bytes a signature covers. See the file's header.
public enum AgentCanonical {
    public static func bytes(_ data: Data) throws -> Data {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw AgentEnvelopeError("not a JSON object") }
        var o = obj
        o.removeValue(forKey: "sig")
        var out = ""
        try write(o, into: &out)
        return Data(out.utf8)
    }

    static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }

    static func write(_ v: Any, into out: inout String) throws {
        switch v {
        case let s as String: string(s, into: &out)
        case let n as NSNumber:
            if isBool(n) { out += n.boolValue ? "true" : "false" }
            else if CFNumberIsFloatType(n) { throw AgentEnvelopeError("numbers must be integers") }
            else { out += n.stringValue }
        case let a as [Any]:
            out += "["
            for (i, e) in a.enumerated() { if i > 0 { out += "," }; try write(e, into: &out) }
            out += "]"
        case let d as [String: Any]:
            out += "{"
            let keys = d.keys.sorted { Array($0.unicodeScalars.map(\.value)).lexicographicallyPrecedes($1.unicodeScalars.map(\.value)) }
            for (i, k) in keys.enumerated() {
                if i > 0 { out += "," }
                string(k, into: &out)
                out += ":"
                try write(d[k]!, into: &out)
            }
            out += "}"
        case is NSNull: out += "null"
        default: throw AgentEnvelopeError("unsupported JSON value")
        }
    }

    static func string(_ s: String, into out: inout String) {
        out += "\""
        for u in s.unicodeScalars {
            switch u.value {
            case 0x22: out += "\\\""
            case 0x5C: out += "\\\\"
            case 0x08: out += "\\b"
            case 0x0C: out += "\\f"
            case 0x0A: out += "\\n"
            case 0x0D: out += "\\r"
            case 0x09: out += "\\t"
            case 0..<0x20: out += String(format: "\\u%04x", u.value)
            default: out.unicodeScalars.append(u)
            }
        }
        out += "\""
    }

    static func firstFloat(_ v: Any) -> String? {
        switch v {
        case let n as NSNumber: return !isBool(n) && CFNumberIsFloatType(n) ? n.stringValue : nil
        case let a as [Any]: return a.lazy.compactMap(firstFloat).first
        case let d as [String: Any]: return d.values.lazy.compactMap(firstFloat).first
        default: return nil
        }
    }
}

public enum AgentToken {
    /// A new token: 32 random bytes as 64 lower-case hex characters.
    public static func mint() -> String {
        SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined()
    }

    public static func bytes(_ hex: String) -> Data? {
        let h = hex.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard h.count == 64, h.allSatisfy(\.isHexDigit) else { return nil }
        var out = Data(capacity: 32)
        var i = h.startIndex
        while i < h.endIndex {
            let j = h.index(i, offsetBy: 2)
            out.append(UInt8(h[i..<j], radix: 16)!)
            i = j
        }
        return out
    }

    /// Base64 HMAC-SHA256 of the canonical bytes of `data` (its `sig` ignored).
    public static func sign(_ data: Data, token: String) throws -> String {
        guard let key = bytes(token) else { throw AgentEnvelopeError("the token is not 64 hex characters") }
        let mac = HMAC<SHA256>.authenticationCode(for: try AgentCanonical.bytes(data), using: SymmetricKey(data: key))
        return Data(mac).base64EncodedString()
    }

    /// Checks the file's own `sig` against the token, in constant time.
    public static func verify(_ data: Data, token: String) -> Bool {
        guard let key = bytes(token), let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let sig = obj["sig"] as? String, let mac = Data(base64Encoded: sig), let canonical = try? AgentCanonical.bytes(data) else {
            return false
        }
        return HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: canonical, using: SymmetricKey(data: key))
    }
}

extension AgentEnvelope {
    /// The envelope as written: keys sorted, `/` unescaped.
    public func encoded() throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try e.encode(self)
    }

    /// The same envelope with `sig` set from the token.
    public func signed(token: String) throws -> AgentEnvelope {
        var e = self
        e.sig = nil
        e.sig = try AgentToken.sign(try e.encoded(), token: token)
        return e
    }
}

// MARK: - Dates

public enum AgentEnvelopeDates {
    nonisolated(unsafe) static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) static let plain = ISO8601DateFormatter()
    static let lock = NSLock()

    public static func parse(_ s: String) -> Date? {
        lock.withLock { fractional.date(from: s) ?? plain.date(from: s) }
    }

    public static func iso(_ date: Date) -> String { lock.withLock { plain.string(from: date) } }
}
