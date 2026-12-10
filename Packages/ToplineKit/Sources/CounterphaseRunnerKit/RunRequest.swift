// The typed requests the sandboxed app may send to CounterphaseRunner.xpc (agents-pane proposal §3.4, invariant 3).
//
// The app sends JSON `Data`, never a command line. There is no field for an executable path, flags, environment
// variables or a CLI session id: the runner resolves the CLI itself, builds the argv from a fixed template, builds the
// environment from an allowlist and takes resume ids only from its own ledger. Unknown keys are refused rather than
// ignored, so a request cannot smuggle a field a later version might start reading.

import Foundation

/// The CLIs the runner can start.
public enum RunAgent: String, Codable, Sendable, CaseIterable {
    case claudeCode = "claude-code"
    case codex
    case antigravity

    /// The name shown in the runner's own grant dialog.
    public var displayName: String {
        switch self {
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .antigravity: "Antigravity"
        }
    }

    /// The command looked up on the login shell's PATH.
    public var executableName: String {
        switch self {
        case .claudeCode: "claude"
        case .codex: "codex"
        case .antigravity: "agy"
        }
    }
}

/// The hand-over mode. `readOnly` and `proposeOnly` are both "Look only"; `full` is "Can edit".
public enum RunMode: String, Codable, Sendable, CaseIterable {
    case readOnly
    case proposeOnly
    case full

    public var needsEdits: Bool { self == .full }
}

/// A folder grant level, stored by the runner (never by the app).
public enum GrantLevel: String, Codable, Sendable, CaseIterable {
    case lookOnly
    case canEdit

    /// A Look-only grant never authorises a Can-edit run.
    public func authorises(_ mode: RunMode) -> Bool {
        mode.needsEdits ? self == .canEdit : true
    }
}

/// Start a new headless run.
public struct RunRequest: Codable, Sendable, Equatable {
    /// The run's id; also Claude Code's `--session-id` for a new run.
    public var id: UUID
    public var agent: RunAgent
    /// Absolute folder path. The runner canonicalises it and requires a grant for it.
    public var folder: String
    public var mode: RunMode
    /// Goes to the CLI on stdin, never into argv.
    public var prompt: String
    /// Optional model name; must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`.
    public var model: String?
    /// Time limit in minutes; default 20, at most 120.
    public var minutes: Int?

    public init(id: UUID, agent: RunAgent, folder: String, mode: RunMode, prompt: String, model: String? = nil, minutes: Int? = nil) {
        self.id = id
        self.agent = agent
        self.folder = folder
        self.mode = mode
        self.prompt = prompt
        self.model = model
        self.minutes = minutes
    }
}

/// Follow up on an earlier run. The agent, the folder and the CLI's session id all come from the runner's ledger
/// entry for `previous`; the app names only run UUIDs.
public struct RunCommand: Codable, Sendable, Equatable {
    /// The new run's id.
    public var id: UUID
    /// A run this runner started earlier.
    public var previous: UUID
    public var mode: RunMode
    public var prompt: String
    public var model: String?
    public var minutes: Int?

    public init(id: UUID, previous: UUID, mode: RunMode, prompt: String, model: String? = nil, minutes: Int? = nil) {
        self.id = id
        self.previous = previous
        self.mode = mode
        self.prompt = prompt
        self.model = model
        self.minutes = minutes
    }
}

/// Why the runner refused or stopped something. Plain codes; the app words them.
public enum RunProblem: String, Codable, Sendable, Error, CaseIterable {
    case malformed            // not JSON, wrong shape, unknown key
    case tooLarge             // over the request or prompt cap
    case emptyPrompt
    case badModel
    case badLimit
    case badFolder            // not absolute, control characters, too long, missing, not a directory
    case folderRefused        // `/`, home, outside home, ~/Library, a dot-folder, an app-writable root
    case folderChanged        // the folder at that path is no longer the one that was granted
    case notGranted           // no grant, or the user said Don't allow
    case promptLimited        // the grant dialog is rate-limited
    case cliMissing
    case cliUnsafe            // resolved into an app-writable or temporary folder, or writable by others
    case busy                 // two runs already
    case duplicateRun
    case unknownRun
    case noSession            // the earlier run never reported a session id
    case badSession
    case forbiddenFlag        // the argv builder produced a forbidden token (never expected)
    case spawnFailed
    case storeFailed
}

/// The reply to every call.
public struct RunReply: Codable, Sendable, Equatable {
    public var accepted: Bool
    public var problem: RunProblem?

    public static let ok = RunReply(accepted: true, problem: nil)
    public static func refused(_ problem: RunProblem) -> RunReply { RunReply(accepted: false, problem: problem) }

    public init(accepted: Bool, problem: RunProblem?) {
        self.accepted = accepted
        self.problem = problem
    }
}

/// Decoding and validation of the wire format.
public enum RunWire {
    /// The prompt cap (UTF-8 bytes).
    public static let maxPromptBytes = 128 * 1024
    /// The whole request cap: the prompt plus room for the other fields and JSON escaping.
    public static let maxRequestBytes = 160 * 1024
    public static let maxFolderBytes = 1024
    public static let defaultMinutes = 20
    public static let maxMinutes = 120

    static let requestKeys: Set<String> = ["id", "agent", "folder", "mode", "prompt", "model", "minutes"]
    static let commandKeys: Set<String> = ["id", "previous", "mode", "prompt", "model", "minutes"]

    public static func decodeRequest(_ data: Data) throws(RunProblem) -> RunRequest {
        let request: RunRequest = try decode(data, keys: requestKeys)
        try validatePrompt(request.prompt)
        try validate(model: request.model)
        _ = try minutes(request.minutes)
        try validateFolderText(request.folder)
        return request
    }

    public static func decodeCommand(_ data: Data) throws(RunProblem) -> RunCommand {
        let command: RunCommand = try decode(data, keys: commandKeys)
        try validatePrompt(command.prompt)
        try validate(model: command.model)
        _ = try minutes(command.minutes)
        return command
    }

    static func decode<T: Decodable>(_ data: Data, keys: Set<String>) throws(RunProblem) -> T {
        guard data.count <= maxRequestBytes else { throw .tooLarge }
        guard let object = try? JSONSerialization.jsonObject(with: data), let dictionary = object as? [String: Any] else { throw .malformed }
        guard Set(dictionary.keys).isSubset(of: keys) else { throw .malformed }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw .malformed
        }
    }

    static func validatePrompt(_ prompt: String) throws(RunProblem) {
        guard prompt.utf8.count <= maxPromptBytes else { throw .tooLarge }
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw .emptyPrompt }
        guard !prompt.utf8.contains(0) else { throw .malformed }
    }

    /// `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`: an alphanumeric first character, so a model can never read as a flag.
    public static func isValidModel(_ model: String) -> Bool {
        let bytes = Array(model.utf8)
        guard (1...64).contains(bytes.count) else { return false }
        func alnum(_ b: UInt8) -> Bool { (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) }
        guard alnum(bytes[0]) else { return false }
        return bytes.dropFirst().allSatisfy { alnum($0) || $0 == UInt8(ascii: ".") || $0 == UInt8(ascii: "_") || $0 == UInt8(ascii: ":") || $0 == UInt8(ascii: "-") }
    }

    static func validate(model: String?) throws(RunProblem) {
        if let model, !isValidModel(model) { throw .badModel }
    }

    /// The effective time limit in minutes.
    public static func minutes(_ value: Int?) throws(RunProblem) -> Int {
        guard let value else { return defaultMinutes }
        guard (1...maxMinutes).contains(value) else { throw .badLimit }
        return value
    }

    static func validateFolderText(_ folder: String) throws(RunProblem) {
        guard folder.hasPrefix("/"), folder.utf8.count <= maxFolderBytes, !TextSafety.hasControlCharacters(folder) else { throw .badFolder }
    }
}

enum TextSafety {
    /// True for any Unicode control (Cc) or format (Cf) character: newlines, NUL, escape, bidi overrides.
    static func hasControlCharacters(_ text: String) -> Bool {
        text.unicodeScalars.contains { CharacterSet.controlCharacters.contains($0) || $0.value == 0x7F }
    }

    /// UUID-shaped: 8-4-4-4-12 hexadecimal digits, nothing else.
    static func isUUIDShaped(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard bytes.count == 36 else { return false }
        for (index, byte) in bytes.enumerated() {
            if [8, 13, 18, 23].contains(index) {
                guard byte == UInt8(ascii: "-") else { return false }
            } else {
                let hex = (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66)
                guard hex else { return false }
            }
        }
        return true
    }
}
