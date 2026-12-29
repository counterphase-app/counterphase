// Where envelopes go, and where an agent keeps its token. One folder Counterphase owns, ~/.counterphase:
//
//   inbox/          the helper writes one envelope per event here (a hidden temporary name, then a rename); the app
//                   watches only this folder, imports each file and deletes it
//   held/<agent>/   envelopes from an agent the owner has not allowed yet, kept until Allow or Not now (app only)
//   grants/         <request>.json: the token Counterphase minted on Allow, waiting for the helper to collect it into
//                   the agent's own config; deleted once collected
//   bin/            counterphase-agent, a link to the helper inside the app, so hooks survive the app moving
//
// Why here and not the app's container or an App Group: macOS asks the owner before any other app (Terminal, Claude
// Code, Codex) touches another app's container or group container, and an agent's hook must never wait on a dialog.
// A dot folder in the home folder needs no prompt; the sandboxed app reaches it through one home-relative entitlement.

import Foundation

public struct AgentHome: Sendable, Hashable {
    /// The real home folder (not a sandbox container).
    public var home: URL

    public init(home: URL) { self.home = home }

    public static let folder = ".counterphase"

    public var root: URL { home.appending(path: Self.folder, directoryHint: .isDirectory) }
    public var inbox: URL { root.appending(path: "inbox", directoryHint: .isDirectory) }
    public var held: URL { root.appending(path: "held", directoryHint: .isDirectory) }
    public var grants: URL { root.appending(path: "grants", directoryHint: .isDirectory) }
    public var bin: URL { root.appending(path: "bin", directoryHint: .isDirectory) }
    /// The stable path hooks call.
    public var helperLink: URL { bin.appending(path: AgentCLI.name) }

    public func grant(_ request: String) -> URL { grants.appending(path: request + ".json") }

    /// `COUNTERPHASE_HOME` (tests, a second user) or the account's home folder.
    public static func from(_ env: [String: String]) -> AgentHome {
        if let h = env["COUNTERPHASE_HOME"], !h.isEmpty { return AgentHome(home: URL(fileURLWithPath: h, isDirectory: true)) }
        return AgentHome(home: realHome())
    }

    public static func realHome() -> URL {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return URL(fileURLWithPath: String(cString: dir), isDirectory: true)
        }
        return URL(fileURLWithPath: outsideContainer(NSHomeDirectory()), isDirectory: true)
    }

    /// The home a sandbox container sits in: "/Users/ada/Library/Containers/<app>/Data" → "/Users/ada". Any other path
    /// is returned as it is. Only for the rare case that the user record cannot be read: the container is never
    /// mistaken for the home, where no agent keeps its folder.
    public static func outsideContainer(_ path: String) -> String {
        guard let r = path.range(of: "/Library/Containers/") else { return path }
        let home = String(path[..<r.lowerBound])
        return home.isEmpty ? path : home
    }
}

public enum AgentFiles {
    /// Writes `data` under a hidden temporary name in the same folder, then renames it into place: a reader never
    /// sees half a file, and a watcher sees one new `.json`. Owner-only permissions.
    public static func atomicWrite(_ data: Data, to url: URL) throws {
        let dir = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let tmp = dir.appending(path: ".tmp-" + UUID().uuidString.lowercased())
        guard FileManager.default.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
            throw AgentEnvelopeError("could not write in \(dir.path)")
        }
        if rename(tmp.path, url.path) != 0 {
            try? FileManager.default.removeItem(at: tmp)
            throw AgentEnvelopeError("could not move the file into \(dir.path)")
        }
    }

    /// "20261203T101500-claude-code-1a2b3c4d.json": oldest first when sorted by name.
    public static func envelopeName(_ e: AgentEnvelope, at date: Date) -> String {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        let d = c.dateComponents([.year, .month, .day, .hour, .minute, .second, .nanosecond], from: date)
        let stamp = String(format: "%04d%02d%02dT%02d%02d%02d%03d", d.year!, d.month!, d.day!, d.hour!, d.minute!, d.second!,
                           (d.nanosecond ?? 0) / 1_000_000)
        let short = String(e.id.filter { $0.isLetter || $0.isNumber }.prefix(8))
        return "\(stamp)-\(e.agent)-\(short).json"
    }

    /// Puts one envelope into the inbox. Returns the file written.
    @discardableResult
    public static func deliver(_ e: AgentEnvelope, home: AgentHome, now: Date = Date()) throws -> URL {
        let url = home.inbox.appending(path: envelopeName(e, at: now))
        try atomicWrite(try e.encoded(), to: url)
        return url
    }
}

// MARK: - The grant Counterphase leaves for the helper

public struct AgentGrant: Codable, Sendable, Hashable {
    public static let schemaID = "counterphase.grant/1"
    public var schema: String
    public var agent: String
    public var token: String

    public init(agent: String, token: String) { schema = Self.schemaID; self.agent = agent; self.token = token }

    public static func read(_ url: URL) -> AgentGrant? {
        guard let data = try? Data(contentsOf: url), let g = try? JSONDecoder().decode(AgentGrant.self, from: data),
              g.schema == schemaID, AgentToken.bytes(g.token) != nil else { return nil }
        return g
    }

    public func write(to url: URL) throws {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .prettyPrinted]
        try AgentFiles.atomicWrite(try e.encode(self), to: url)
    }
}

// MARK: - The agent's own config

/// Kept in the agent's own folder (`~/.claude/counterphase-agent.json` and so on), owner-only: who it is, the request
/// it is waiting on, and once allowed, its token. Nothing else.
public struct AgentConfig: Codable, Sendable, Hashable {
    public var agent: String
    public var name: String
    /// The pairing request; kept after the token arrives so a re-install can tell it was allowed.
    public var request: String
    public var token: String?
    /// When `install` last ran (ISO 8601).
    public var installed: String?

    public init(agent: String, name: String, request: String, token: String? = nil, installed: String? = nil) {
        self.agent = agent; self.name = name; self.request = request; self.token = token; self.installed = installed
    }

    public static let fileName = "counterphase-agent.json"

    public static func load(_ url: URL) -> AgentConfig? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(AgentConfig.self, from: data)
    }

    public func save(to url: URL) throws {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes]
        try AgentFiles.atomicWrite(try e.encode(self), to: url)
    }

    public static func newRequest() -> String { "req-" + UUID().uuidString.lowercased().prefix(18).replacingOccurrences(of: "-", with: "") }
}
